# 部署与迁移

首次部署请按 [README](../README.md) 配置设备和 Web 访问。以下命令均从仓库根目录执行。

## 拨号服务升级

如果 srun-auto-dial 的 Web 已能正常访问后端，可按下表将相同的后端连接设置写入守护进程的 `[srun]` 段。Compose 使用 `config.toml`，GitLab 部署使用受保护的文件变量 `OT_MON_CONFIG_FILE`。保留现有 `parent_interface` 和其他配置。

| 守护进程字段 | 取值来源 |
| --- | --- |
| `url` | srun-auto-dial Web 的 `API_URL`，例如 `https://srun-api.example.com:8443`。无需附加 `/api` 或 `/api/backend` |
| `api_key` | 拨号后端的 `server.api_key`，与 srun-auto-dial Web 的 `API_KEY` 一致。请勿使用 ot-mon 的 `WEB_API_TOKEN` |
| `ca_pem` | 如已配置 `API_CA_PEM`，将该文件中的公开证书按[配置模板](../config.example.toml)写成 TOML 多行字符串。文件路径无法代替证书内容 |

使用默认池的设备可以继续省略 `userinfo_path`。使用独立凭据的设备须填 `GET /api/credential-pools` 返回的对应 ID。升级时同步更新守护进程镜像和配置，旧镜像不会加载 `ca_pem`。如果连接被重置或未收到 HTTP 响应，先核对协议、外部监听端口和来源访问规则。未收到响应时，上游操作结果可能未知，手动重试前请先核对线路状态。

## 迁移到单一 Web 令牌

> [!WARNING]
> **升级前先检查入口和网络隔离。** 旧版内网免登录开关即使设为 `off`，升级后也无法再强制内网登录。可信入口确认真实客户端 IP 属于 `192.168.0.0/24`、`192.168.1.0/24`、`192.168.5.0/24` 或 `192.168.201.0/24` 时，无论服务端令牌是否配置正确，都直接授予完整权限。若需限制这些客户端，请在防火墙或入口执行访问控制。

1. 确认 Web 镜像和所用部署配置均已支持新令牌。按下文[核对真实客户端 IP](#真实客户端-ip)，只允许可信入口连接 Web 后端。
2. 用 `openssl rand -hex 32` 生成令牌，将完整输出设为 `WEB_API_TOKEN` 的值。Compose 使用仓库根目录的 `.env`，本地开发使用 `web/.env.local`，GitLab 部署使用受保护的 CI 变量。仅供上述内网访问时可省略令牌。
3. 从环境文件、CI 变量和自管 Secret 中移除旧的 `WEB_AUTH_USERNAME`、`WEB_AUTH_PASSWORD`、`WEB_AUTH_SECRET` 和 `WEB_AUTH_LAN_BYPASS`。更新脚本以发送 Bearer 令牌，重新部署全部 Web 实例。非内网用户需用新令牌重新登录。
4. 分别从内网入口和远程入口验证权限。在没有登录会话时打开仪表盘并请求 `/api/devices`，对照[访问结果](#反向代理与登录)检查响应。仅从 `localhost` 检查无法验证内网免登录。

令牌须为 32–4096 个 ASCII 字符，符合 Bearer `b64token` 语法（英文字母、数字和 `-._~+/`，仅末尾可有 `=`）。令牌区分大小写，空白和 `replace-with-*` 等占位值无效。Web 认证迁移不影响 Rust 守护进程、设备的 `dry` / `disable` 行为或 Telegram 命令授权。

## Compose 与独立容器

[Compose](../docker-compose.yml) 固定使用栈内的 MongoDB 7。`IMAGE_TAG` 默认 `latest`，`TZ` 默认 `Asia/Shanghai`。`WEB_BIND_ADDRESS` 和 `WEB_PORT` 控制 Web 的宿主机监听地址与端口，默认 `127.0.0.1:3000`。MongoDB 只发布在宿主机回环地址，未启用数据库认证，请限制宿主机访问权限。

如需单独运行已发布的镜像，先准备两个容器都能访问的 MongoDB，并在当前 shell 用 `export` 导出 `MONGODB_URI`。以下示例沿用 README 中的 `config.toml` 和 Web 环境文件 `.env`。仅供内网访问且没有该文件时，省略 `--env-file .env`。

```sh
docker run --rm \
  -e TZ=Asia/Shanghai -e MONGODB_URI -e MONGODB_DATABASE=ot_mon \
  -v "$PWD/config.toml:/etc/ot-mon/config.toml:ro" \
  ghcr.io/mmitsuha/ot-mon:latest
```

在另一个同样设置了 `MONGODB_URI` 的终端启动 Web 容器。

```sh
docker run --rm -p 127.0.0.1:3000:3000 \
  --env-file .env -e MONGODB_URI -e MONGODB_DATABASE=ot_mon \
  ghcr.io/mmitsuha/ot-mon-web:latest
```

切换到新的 MongoDB 实例前请备份 `ot_mon` 并迁移历史数据。启动应用只会创建索引和同步设备清单。

## 反向代理与登录

内网客户端与认证通过的非内网客户端对仪表盘、API 和 `/manage/*` 拥有相同的完整读写权限。没有角色分级或多因素认证（MFA）。管理代理支持可路由的 `IPv4[:端口]`，默认端口 `8080`，目标无需在监控清单中。隐藏管理入口不会阻止直接访问管理地址。

| 访问条件 | 受保护的浏览器页面 | 受保护的 API 或写请求 |
| --- | --- | --- |
| 已确认来自上述内网 | 直接访问 | 无需凭据 |
| 非内网，服务端令牌有效，客户端提供有效令牌或会话 | 直接访问 | 与内网权限相同 |
| 非内网，服务端令牌有效，客户端未提供有效令牌或会话 | 跳转到 `/auth` | `401` |
| 非内网，服务端令牌缺失或无效 | `503` | `503` |

**远程访问必须使用 HTTPS。** 入口保留浏览器使用的 `Host`（含非默认端口），按实际协议设置 `X-Forwarded-Proto`，对 `/api/auth/login` 限流。浏览器写请求须同源。如果登录后反复跳转，或写入返回 `403`，先核对主机名、端口和协议。

- 使用**浏览器**时，在登录页的唯一输入框中填入令牌，即可获得默认有效 12 小时的签名 Cookie（`HttpOnly`、`SameSite=Lax`，HTTPS 下设置 `Secure`）。退出只清除当前浏览器的会话 Cookie，其他会话和令牌仍有效，内网仍可直接访问。
- **脚本**在每次请求中发送 `Authorization: Bearer <token>`，将 `<token>` 替换为同一个令牌。不要把令牌放入 URL 或日志。
- **轮换**时更新 `WEB_API_TOKEN` 和脚本使用的令牌。Compose 执行 `docker compose up -d --force-recreate web`，独立容器需重建，Kubernetes 需更新 Secret 并完成 Web Deployment 滚动发布。确认所有实例都加载了新值，旧令牌和旧会话才在所有入口失效。

### 真实客户端 IP

Web 在 [Node HTTP 入口](../web/src/lib/client-address.ts) 读取实际连接地址。直连且没有 `X-Forwarded-For` 时使用此地址。带有该头时，**直接连接 Web 的代理必须在 `WEB_AUTH_TRUSTED_PROXIES` 内**，否则按外网处理。仅有代理地址无法证明客户端来自内网。

在最外层入口丢弃客户端自带的转发信息，用核实的真实来源覆盖 `X-Forwarded-For`，清理或重写 `X-Real-IP` 等地址头。后续代理仅接受可信上游传来的地址链，保留真实的外部代理或隧道标记。用监听地址、防火墙或 NetworkPolicy 防止其他来源直连 Web 端口。

[地址判定逻辑](../web/src/lib/trusted-network.ts) 要求 `X-Forwarded-For` 链最多 16 跳，所有地址均属于指定内网或可信代理，且至少有一个非代理的内网客户端。其他客户端地址头也必须符合地址限制。出现 `Forwarded`、`Via` 或 Cloudflare 等外部代理标记时按非内网处理。Traefik 添加的 `X-Forwarded-Server` 本身不影响判定。来源未知、无法核实、仅有代理地址或仅有回环地址时都需要令牌。

`WEB_AUTH_TRUSTED_PROXIES` 只标识代理跳点，不能扩展内网范围。自定义列表**替换**默认的 `127.0.0.0/8`，如需保留回环代理请明确列出。不要信任整个容器网桥、Pod 网段或节点网段来弥补真实 IP 丢失。

| 部署方式 | 如何确认来源 |
| --- | --- |
| Docker / Compose | 同机反代可连接默认的 `127.0.0.1:3000`。容器内看到的连接地址可能是网桥网关。仅在确认该路径只有可信反代能使用时，将其确切地址列入可信代理 |
| Kubernetes | 限制 Web Service 和 Pod 的访问来源，并将 Web 实际看到的内网 Ingress 地址列入可信代理。检查负载均衡器到 Ingress 的源地址保留及转发头处理。`kubectl port-forward` 无法证明内网来源 |
| 内外网分离解析（split DNS） | 同一域名在内网解析到可信内网反代，在外网解析到远程入口。内网路径保留真实 IP 时可直接访问。即使身在内网，经公网或 Tunnel 访问仍须认证 |

### Cloudflare Tunnel

**所有经 Cloudflare Tunnel 的请求均按非内网处理**，必须为 Web 配置有效令牌。保留 Cloudflare 的外部请求标记，避免将 `cloudflared` 的本地地址当作客户端 IP。同机运行时，将 Tunnel 的源服务指向 `http://127.0.0.1:3000`，无需向公网开放 Web 端口。集群内同命名空间的 Tunnel 可指向 `http://ot-mon-web:3000`。

若采用 [本地管理的 Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/)，先创建 Tunnel 并绑定自己的域名。

```sh
cloudflared tunnel login
cloudflared tunnel create ot-mon
cloudflared tunnel route dns ot-mon monitor.example.com
```

把实际的 UUID、凭据路径和域名写入 `~/.cloudflared/config.yml`，最后一条规则用于拒绝未匹配的请求。

```yaml
tunnel: <TUNNEL-UUID>
credentials-file: /home/<user>/.cloudflared/<TUNNEL-UUID>.json
ingress:
  - hostname: monitor.example.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

```sh
cloudflared tunnel ingress validate
cloudflared tunnel ingress rule https://monitor.example.com
cloudflared tunnel run ot-mon
```

## Kubernetes 与 GitLab CI

[GitHub Actions](../.github/workflows/ci.yml) 和 [GitLab CI](../.gitlab-ci.yml) 都支持手动触发，会检查 Rust、Web 和 Kubernetes 清单。GitHub 仅在推送时发布到 GHCR。GitLab 在默认分支和标签流水线中发布两个镜像。**手动运行受保护的默认分支或标签流水线也可能触发生产部署。** 发布使用完整提交 SHA，按 `production` 资源组串行执行。

### 首次部署

1. 用 `sh k8s/deploy.sh check` 离线检查清单。构建与部署均使用 `docker, amd64` Runner（部署阶段使用 `alpine/kubectl` 镜像并通过 GitLab Agent for Kubernetes 连接集群）。
2. 检查 [应用](../k8s/apps.yaml) 和 [MongoDB](../k8s/mongodb.yaml) 的节点选择器。当前固定在 `r540-1-debian-k8s`，应用镜像为 AMD64。确认节点可拉取私有镜像，Pod 能访问设备、拨号服务和 Telegram。
3. 准备 `ot-mon` 命名空间、默认 StorageClass 和支持 NetworkPolicy 的网络插件。MongoDB 7 采用单副本 StatefulSet 和 10 GiB PVC。数据库未启用认证，依靠 NetworkPolicy 仅允许同命名空间内带指定应用标签的 Pod 访问。限制该命名空间的工作负载创建权限。
4. 创建名为 `ot-mon-registry`、类型为 `kubernetes.io/dockerconfigjson` 的 Secret。使用带 `read_registry` 权限的 GitLab Deploy Token，避免使用任务结束即失效的 CI 密码。
5. 管理员执行 `kubectl -n ot-mon apply -f k8s/ci-access.yaml` 创建最小权限 `Role/ot-mon-ci`，推荐通过 GitLab Agent for Kubernetes 绑定该 Role 并设置受保护变量 `KUBE_CONTEXT`（如 `<agent-project>:<agent-name>`，免静态 kubeconfig 与轮换）；未启用 Agent 时仍可使用 `KUBE_CONFIG_FILE`。将下表中的 GitLab 变量设为 Protected，环境范围限定为 `production`（`HOMELAB_CA` 可设为 `*`）。

| 变量 | 类型 | 内容 |
| --- | --- | --- |
| `KUBE_CONTEXT` | Variable | GitLab Agent 上下文（推荐，与 `KUBE_CONFIG_FILE` 二选一） |
| `KUBE_CONFIG_FILE` | File | 仅在未使用 GitLab Agent 时提供的静态 kubeconfig |
| `HOMELAB_CA` | File | 可选，内网自签根证书 PEM（使用自签证书的 GitLab 实例时用于信任代理 TLS） |
| `OT_MON_CONFIG_FILE` | File | 完整的守护进程配置 |
| `KUBE_NAMESPACE` | Variable | 默认 `ot-mon` |
| `OT_MON_LOCAL_DNS_IP` | Variable | 可选，[同节点 DNS](#同节点-dns) 服务的 IPv4 ClusterIP。留空使用集群默认 DNS |
| `WEB_API_TOKEN` | Variable | 非内网访问必填，设为 Masked。仅限指定内网时可省略 |
| `WEB_AUTH_SESSION_TTL_SECONDS` | Variable | 可选，浏览器会话有效期，默认 `43200` 秒，取值为 `300`–`604800` 的整数 |
| `WEB_AUTH_TRUSTED_PROXIES` | Variable | 可选，默认 `127.0.0.0/8`。自定义值替换默认值，最多 16 个 IPv4 或 CIDR，逗号分隔 |

### 同节点 DNS

当各节点经独立的 Fake-IP 网关出网时，其他节点解析出的地址可能指向错误的站点，导致 Telegram 报 `hostname mismatch`。如果节点上的 CoreDNS 使用该节点的上游 DNS，可让守护进程和 Web 只查询本节点的副本。此设置保持 MongoDB 的短服务名解析，适用于集群域名为 `cluster.local` 的环境。

1. 管理员确认每个应用节点都有就绪的 CoreDNS 副本，标签为 `k8s-app=kube-dns`。创建[独立 Service](../k8s/local-dns.yaml)，无需给部署任务增加跨命名空间权限。

   ```sh
   kubectl -n kube-system get pods -l k8s-app=kube-dns -o wide
   kubectl apply -f k8s/local-dns.yaml
   kubectl -n kube-system get service ot-mon-local-dns -o jsonpath='{.spec.clusterIP}'
   ```

2. 把输出的 Service 地址设为 GitLab 受保护的 `production` 变量 `OT_MON_LOCAL_DNS_IP`，重新部署。若重建了该 Service，需核对地址。切勿填写 CoreDNS Pod IP 或 Telegram 的临时地址。
3. 在新守护进程中检查 `/etc/resolv.conf`，确认只有该 Service 地址。验证 `getent hosts ot-mon-mongodb` 和 Telegram 的 TLS 主机名校验，并核对日志中的发送成功记录。

该 Service 使用 [`internalTrafficPolicy: Local`](https://kubernetes.io/docs/concepts/services-networking/service-traffic-policy/)。本节点没有就绪副本时 DNS 将暂时不可用。回退时先清空变量并重新部署，确认应用恢复集群默认 DNS 后再移除专用 Service。共享的 `kube-dns` 和 MongoDB Pod 配置保持不变。

### 从 Compose 迁移

1. 首次迁移时可用 `git push -o ci.variable=HOLD_DEPLOY=true` 让本次受保护默认分支的生产部署等待手动启动。迁移前确认没有其他流水线会自动部署。
2. 执行 `docker compose stop daemon web`，保留旧 MongoDB 和数据卷。用 `mongodump` 备份 `ot_mon`。
3. 执行 `kubectl -n ot-mon apply --server-side -f k8s/mongodb.yaml`，等待数据库就绪。运行 `kubectl -n ot-mon port-forward pod/ot-mon-mongodb-0 27018:27017`，用 `mongorestore` 将备份恢复到本机 `27018` 端口对应的新实例。核对集合、记录数和最新采样时间。
4. 启动部署任务。已配置令牌时，可用 `kubectl -n ot-mon port-forward svc/ot-mon-web 3000:3000` 在本机登录并验证历史数据。仅限内网时，通过可信内网入口验证。核对访问规则后将 Ingress 或 Tunnel 切换到 `ot-mon-web:3000`。CI 不会自动复制数据或停止旧服务。

[部署脚本](../k8s/deploy.sh) 等待 MongoDB 就绪后更新两个 Deployment 并检查发布状态。守护进程为单副本，采用 Recreate，更新期间会暂停轮询。配置变化会生成带哈希的新 Secret，定期清理超出回滚保留期的旧版本。若发布失败，先检查 Pod 事件，修复后重跑流水线或重新部署已验证的版本。
