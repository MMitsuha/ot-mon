#!/bin/sh
set +x
set -eu
umask 077

case "${1:-}" in
  check)
    OT_MON_CONFIG_FILE=config.example.toml
    unset WEB_API_TOKEN WEB_AUTH_SESSION_TTL_SECONDS WEB_AUTH_TRUSTED_PROXIES
    unset OT_MON_LOCAL_DNS_IP KUBE_NAMESPACE
    CI_REGISTRY_IMAGE=registry.example.org/project
    CI_COMMIT_SHA=0123456789abcdef0123456789abcdef01234567
    ;;
  deploy)
    if [ -n "${KUBE_CONTEXT:-}" ]; then
      kubectl config use-context "$KUBE_CONTEXT"
      if [ -n "${HOMELAB_CA:-}" ] && [ -s "$HOMELAB_CA" ]; then
        cluster=$(kubectl config view --minify -o jsonpath='{.clusters[0].name}')
        kubectl config set-cluster "$cluster" --certificate-authority="$HOMELAB_CA"
      fi
    else
      : "${KUBE_CONFIG_FILE:?Missing production KUBE_CONTEXT or KUBE_CONFIG_FILE variable}"
      test -s "$KUBE_CONFIG_FILE"
      export KUBECONFIG="$KUBE_CONFIG_FILE"
    fi
    ;;
  *) echo 'Usage: sh k8s/deploy.sh check|deploy' >&2; exit 2 ;;
esac

test -s "${OT_MON_CONFIG_FILE:?Missing daemon configuration}"
workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT
rendered="$workdir/rendered.yaml"
cp k8s/apps.yaml "$workdir/"
cp "$OT_MON_CONFIG_FILE" "$workdir/config.toml"
printf '%s' "${WEB_AUTH_SESSION_TTL_SECONDS:-43200}" > "$workdir/WEB_AUTH_SESSION_TTL_SECONDS"
printf '%s' "${WEB_AUTH_TRUSTED_PROXIES:-127.0.0.0/8}" > "$workdir/WEB_AUTH_TRUSTED_PROXIES"

configure_dns() {
  [ -n "${OT_MON_LOCAL_DNS_IP:-}" ] || return 0
  namespace=${KUBE_NAMESPACE:-ot-mon}
  case "$namespace" in *[!a-z0-9-]*) echo 'Invalid KUBE_NAMESPACE' >&2; exit 1 ;; esac
  if ! awk -v ip="$OT_MON_LOCAL_DNS_IP" 'BEGIN {
    if (split(ip, octets, "[.]") != 4) exit 1
    for (i = 1; i <= 4; i++)
      if (octets[i] !~ /^(0|[1-9][0-9]?[0-9]?)$/ || octets[i] > 255) exit 1
  }'; then
    echo 'OT_MON_LOCAL_DNS_IP must be an IPv4 Service address' >&2
    exit 1
  fi
  # ClusterFirst would retain kube-dns, which may select a different Fake-IP pool.
  cat >> "$workdir/kustomization.yaml" <<EOF
patches:
  - target:
      kind: Deployment
      name: ot-mon-(daemon|web)
    patch: |-
      - op: add
        path: /spec/template/spec/dnsPolicy
        value: None
      - op: add
        path: /spec/template/spec/dnsConfig
        value:
          nameservers: ["$OT_MON_LOCAL_DNS_IP"]
          searches: [$namespace.svc.cluster.local, svc.cluster.local, cluster.local]
          options: [{name: ndots, value: "5"}]
EOF
}

render_apps() {
  sed -e "s|REGISTRY_IMAGE|${CI_REGISTRY_IMAGE:?}|g" -e "s|COMMIT_SHA|${CI_COMMIT_SHA:?}|g" \
    k8s/kustomization.yaml > "$workdir/kustomization.yaml"
  configure_dns
  printf '%s' "${WEB_API_TOKEN:-}" > "$workdir/WEB_API_TOKEN"
  kubectl kustomize "$workdir" > "$rendered"
  for image in daemon web; do
    grep -Fq "image: $CI_REGISTRY_IMAGE/$image:$CI_COMMIT_SHA" "$rendered"
  done
}

check_apps() {
  render_apps
  grep -Fqx "  WEB_API_TOKEN: $1" "$rendered"
  grep -Eq 'secretName: ot-mon-config-[a-z0-9]+$' "$rendered"
  test "$(grep -Ec 'name: ot-mon-db-[a-z0-9]+$' "$rendered")" -eq 3
  # The auth Secret should appear only in its definition and the web Deployment.
  test "$(grep -Ec 'name: ot-mon-auth-[a-z0-9]+$' "$rendered")" -eq 2
  sed -n '/^  name: ot-mon-web$/,/^---$/p' "$rendered" | grep -Eq 'name: ot-mon-auth-[a-z0-9]+$'
}

if [ "$1" = check ]; then
  # Kustomize renders an empty Secret value as "" and a supplied token as base64.
  check_apps '""'
  if grep -Eq 'dnsPolicy:|dnsConfig:' "$rendered"; then
    echo 'Unexpected DNS override without OT_MON_LOCAL_DNS_IP' >&2
    exit 1
  fi
  WEB_API_TOKEN=offline-render-fixture-for-web-only
  OT_MON_LOCAL_DNS_IP=192.0.2.53
  KUBE_NAMESPACE=test-monitor
  check_apps "$(printf '%s' "$WEB_API_TOKEN" | base64)"
  # Test the effective Pod DNS settings, including short MongoDB service names.
  for app in daemon web; do
    sed -n "/^  name: ot-mon-$app\$/,/^---\$/p" "$rendered" > "$workdir/$app.yaml"
    grep -q 'dnsPolicy: None$' "$workdir/$app.yaml"
    grep -Fq -- '- 192.0.2.53' "$workdir/$app.yaml"
    grep -Fq -- '- test-monitor.svc.cluster.local' "$workdir/$app.yaml"
  done
  cp k8s/mongodb.yaml k8s/local-dns.yaml "$workdir/"
  printf 'resources: [mongodb.yaml, local-dns.yaml]\n' > "$workdir/kustomization.yaml"
  kubectl kustomize "$workdir" > "$rendered"
  grep -q 'internalTrafficPolicy: Local$' "$rendered"
  exit 0
fi

render_apps

cluster() {
  kubectl --namespace "${KUBE_NAMESPACE:-ot-mon}" "$@"
}

cluster get secret ot-mon-registry -o name
cluster apply --server-side -f k8s/mongodb.yaml
cluster rollout status statefulset/ot-mon-mongodb --timeout=5m
cluster apply --server-side -f "$rendered"
cluster rollout status deployment/ot-mon-daemon --timeout=4m
cluster rollout status deployment/ot-mon-web --timeout=4m
