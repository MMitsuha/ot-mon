#!/bin/sh
set -eu
umask 077

case "${1:-}" in
  check)
    OT_MON_CONFIG_FILE=config.example.toml
    WEB_AUTH_USERNAME=operator
    WEB_AUTH_PASSWORD=check-password
    WEB_AUTH_SECRET=check-signing-secret-for-offline-render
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
cp k8s/apps.yaml "$workdir/"
cp "$OT_MON_CONFIG_FILE" "$workdir/config.toml"
printf '%s' "${WEB_AUTH_USERNAME:?}" > "$workdir/WEB_AUTH_USERNAME"
printf '%s' "${WEB_AUTH_PASSWORD:?}" > "$workdir/WEB_AUTH_PASSWORD"
printf '%s' "${WEB_AUTH_SECRET:?}" > "$workdir/WEB_AUTH_SECRET"
printf '%s' "${WEB_AUTH_SESSION_TTL_SECONDS:-43200}" > "$workdir/WEB_AUTH_SESSION_TTL_SECONDS"
printf '%s' "${WEB_AUTH_LAN_BYPASS:-off}" > "$workdir/WEB_AUTH_LAN_BYPASS"
printf '%s' "${WEB_AUTH_TRUSTED_PROXIES:-127.0.0.0/8}" > "$workdir/WEB_AUTH_TRUSTED_PROXIES"
sed -e "s|REGISTRY_IMAGE|${CI_REGISTRY_IMAGE:?}|g" -e "s|COMMIT_SHA|${CI_COMMIT_SHA:?}|g" \
  k8s/kustomization.yaml > "$workdir/kustomization.yaml"
kubectl kustomize "$workdir" > "$workdir/rendered.yaml"
for image in daemon web; do
  grep -Fq "image: $CI_REGISTRY_IMAGE/$image:$CI_COMMIT_SHA" "$workdir/rendered.yaml"
done

if [ "$1" = check ]; then
  grep -Eq 'secretName: ot-mon-config-[a-z0-9]+$' "$workdir/rendered.yaml"
  grep -Eq 'name: ot-mon-auth-[a-z0-9]+$' "$workdir/rendered.yaml"
  test "$(grep -Ec 'name: ot-mon-db-[a-z0-9]+$' "$workdir/rendered.yaml")" -eq 3
  cp k8s/mongodb.yaml "$workdir/"
  printf 'resources: [mongodb.yaml]\n' > "$workdir/kustomization.yaml"
  kubectl kustomize "$workdir" >/dev/null
  exit 0
fi

cluster() {
  kubectl --namespace "${KUBE_NAMESPACE:-ot-mon}" "$@"
}

cluster get secret ot-mon-registry -o name
cluster apply --server-side -f k8s/mongodb.yaml
cluster rollout status statefulset/ot-mon-mongodb --timeout=5m
cluster apply --server-side -f "$workdir/rendered.yaml"
cluster rollout status deployment/ot-mon-daemon --timeout=4m
cluster rollout status deployment/ot-mon-web --timeout=4m
