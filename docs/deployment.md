# 部署与迁移

常规部署请先按 [README](../README.md) 配置设备和 Web 凭据。以下命令均从仓库根目录执行。

## Compose 与独立容器

[Compose](../docker-compose.yml) 固定使用栈内的 MongoDB 7。`IMAGE_TAG` 默认 `latest`，`TZ` 默认 `Asia/Shanghai`。`WEB_BIND_ADDRESS` 和 `WEB_PORT` 控制 Web 的宿主机监听地址与端口，默认 `127.0.0.1:3000`。MongoDB 只发布在宿主机回环地址，未启用数据库认证，请限制宿主机访问权限。

如需单独运行已发布的镜像，先准备两个容器都能访问的 MongoDB，并在当前 shell 用 `export` 导出 `MONGODB_URI`。以下示例沿用 README 中的 `config.toml` 和只包含四项 Web 变量的 `.env`。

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

保持后端端口仅对可信入口可见。使用 HTTPS，设置正确的 `X-Forwarded-Proto`，在入口对 `/api/auth/login` 限流。浏览器登录后会收到 `HttpOnly`、`SameSite=Lax` 的签名 Cookie，HTTPS 下还会设置 `Secure`。脚本可以使用 Basic Auth，以下命令会提示输入密码。

```sh
curl --user operator https://monitor.example.com/api/devices
```

- 返回 `401` 时检查用户名、密码和会话有效期。
- 返回 `503` 且提示认证配置错误时，检查三项必填凭据、占位值、会话时长和代理配置。生产环境缺少认证配置会拒绝访问。
- 登录成功后又回到登录页时，核对浏览器实际使用的协议和代理传入的 `X-Forwarded-Proto`。

### 内网免登录

建议保持 `WEB_AUTH_LAN_BYPASS=off`。确需开启时，只允许可信代理连接入口，并确保代理覆盖或追加真实客户端地址。开放给不可信客户端的直连端口无法保证转发头的真实性。免登录同样开放 `/api/*` 和 `/manage/*`。

[地址判定逻辑](../web/src/lib/trusted-network.ts) 要求 `X-Forwarded-For` 链不超过 16 跳，所有地址都属于允许的内网或可信代理，且至少有一个非代理的内网客户端。其他客户端地址头也必须符合地址限制。出现 `Forwarded`、`Via` 或 Cloudflare 等外部代理标记时仍需登录。

Traefik 会给内网请求也加上 `X-Forwarded-Server`。这个请求头本身不影响免登录判定，仍需满足上述地址和代理检查。

自定义 `WEB_AUTH_TRUSTED_PROXIES` 会替换内置列表。如仍需信任回环代理，显式保留 `127.0.0.0/8`。容器只看到网桥网关时，先检查 Docker 的端口转发和代理传递的地址。不要为了免登录把整个网桥网段加入可信列表。

### Cloudflare Tunnel

同机运行 `cloudflared` 时，将 Tunnel 的源服务指向 `http://127.0.0.1:3000`，无需向公网开放 Web 端口。集群内同命名空间的 Tunnel 可指向 `http://ot-mon-web:3000`。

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
| `WEB_AUTH_USERNAME` | Variable | 登录用户名 |
| `WEB_AUTH_PASSWORD`、`WEB_AUTH_SECRET` | Variable | 分别填写独立的随机值，设为 Masked |
| `WEB_AUTH_SESSION_TTL_SECONDS` | Variable | 默认 `43200` |
| `WEB_AUTH_LAN_BYPASS` | Variable | 部署脚本默认 `off` |
| `WEB_AUTH_TRUSTED_PROXIES` | Variable | 默认 `127.0.0.0/8` |

### 从 Compose 迁移

1. 首次迁移时可用 `git push -o ci.variable=HOLD_DEPLOY=true` 让本次受保护默认分支的生产部署等待手动启动。迁移前确认没有其他流水线会自动部署。
2. 执行 `docker compose stop daemon web`，保留旧 MongoDB 和数据卷。用 `mongodump` 备份 `ot_mon`。
3. 执行 `kubectl -n ot-mon apply --server-side -f k8s/mongodb.yaml`，等待数据库就绪。运行 `kubectl -n ot-mon port-forward pod/ot-mon-mongodb-0 27018:27017`，用 `mongorestore` 将备份恢复到本机 `27018` 端口对应的新实例。核对集合、记录数和最新采样时间。
4. 启动部署任务。用 `kubectl -n ot-mon port-forward svc/ot-mon-web 3000:3000` 验证登录和历史数据，再将 Ingress 或 Tunnel 切换到 `ot-mon-web:3000`。CI 不会自动复制数据或停止旧服务。

[部署脚本](../k8s/deploy.sh) 等待 MongoDB 就绪后更新两个 Deployment 并检查发布状态。守护进程为单副本，采用 Recreate，更新期间会暂停轮询。配置变化会生成带哈希的新 Secret，定期清理超出回滚保留期的旧版本。若发布失败，先检查 Pod 事件，修复后重跑流水线或重新部署已验证的版本。
