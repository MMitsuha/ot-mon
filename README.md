# ot-mon

PPPoE 多拨监控守护进程。它会定时轮询设备线路和硬件状态，在断线达到阈值后调用 [srun-auto-dial](https://github.com/MMitsuha/srun-auto-dial) 重新拨号，把状态和事件写入 MongoDB，并通过 Telegram 推送通知。仓库还包含一个 Bun + Next.js Web 仪表盘，用于查看速度、硬件、磁盘和设备管理页面。

## 功能

- **状态轮询**：定时轮询设备 PPPoE 多拨状态，以及 CPU、内存、磁盘、IO 等硬件状态。
- **断线阈值**：同一线路连续断线达到 `monitor.disconnect_threshold` 后才触发重拨，减少网络抖动误操作。
- **假连接判定**：已连接线路的实时上行低于 `monitor.dead_line_upspeed_bytes_per_sec`（默认 10 KiB/s）且持续 `monitor.dead_line_low_speed_secs`（默认 10 分钟）后，daemon 才通过 SSH（`[monitor.probe]`）登录设备，用 curl 绑定该线路接口访问公网 IP 查询服务。查不到公网 IP 的线路按断线处理并重拨；仍能查到公网 IP 的线路视为暂时没跑量，不做处理。低速只是探测的触发条件，避免把空闲线路误判为断线。同一设备两次探测至少间隔一个低速窗口，不会频繁连接设备。未启用探测时只累计低速，不会自动重拨。手动 `/relogin` 也会先看当前速率：已连接且当前上行低于阈值的线路立即探测，查不到公网 IP 的一起重拨；速度正常的已连接线路不探测。
- **自动重拨**：断线重拨只替换离线线路 MAC；每日定时重拨可按配置全量替换非 dry、未禁用设备的线路 MAC。
- **重拨冷却**：同一设备在 `monitor.relogin_window_secs` 内自动重拨（断线重拨、每日重拨）达到 `monitor.relogin_limit` 次后，暂停该设备的自动重拨 `monitor.relogin_cooldown_secs` 秒，并在触发冷却的那次重拨通知中说明。每次真正开始拨号的自动重拨都计数，无论成功与否；没有可替换线路的检查不计数。冷却期间断线仍会告警，但每条线路只在达到阈值时告警一次，且不重拨；冷却结束后的首轮轮询会重拨仍断线的线路；冷却中的设备会跳过每日重拨，并在汇总中标出。`/status` 显示冷却剩余时间。手动命令既不计数，也不受冷却限制。冷却状态只保存在内存中，daemon 重启后清零。
- **设备不可达告警**：设备从可达到不可达时只通知一次，恢复后发送恢复通知和断连时长。
- **Telegram Bot**：发送断线、重拨、每日任务和恢复通知，支持 `/status`、`/relogin`、`/reloginall`。
- **MongoDB 持久化**：启动时把配置中的设备写入 `devices`，运行中写入 `pppoe_status`、`hardware_status`、`relogin_events`；状态集合有 30 天 TTL 索引。
- **Dry 模式**：可按设备配置为仅监控，不执行实际重拨。
- **禁用设备**：`disable = true` 的设备不轮询状态，也不执行任何自动（断线、每日）或手动（Telegram 命令）重拨；`/status` 只列出、不查询它。Web 仪表盘和 Telegram 中均显示为已禁用，Web 不为它提供 Manage 入口，仍可查看它禁用前的历史数据。
- **Web 仪表盘**：查看下载/上传速度、昨日流量估算、在线线路数、CPU、内存、磁盘容量和磁盘 IO（读写吞吐、等待时间、利用率曲线可逐条开关），以及重拨事件记录；支持设备切换、时间范围、速度图全屏、浅色/深色主题和 60 秒自动刷新，所选设备与时间范围会写入链接，便于收藏和分享。网速单位可在 MB/s（按 1024 进位）与 Mbps（按线路速率的惯例以 1000 进位，1 Mbps = 1,000,000 bit/s）之间切换，选择和主题一样保存在浏览器中；磁盘吞吐与流量总量始终以字节显示。
- **全部设备合计**：设备列表的 “All devices” 把当前列表中各设备的参数直接相加（每个时间桶先对单台设备求平均，再把各设备的值相加），包括速率、线路数、CPU、内存、磁盘容量与 IO、昨日流量；CPU 和磁盘利用率这类百分比也直接相加，可能超过 100%。设备是逐台轮询的，某台设备在某个时间桶里没有采样时，沿用它 5 分钟内最近一个桶的值，总和不会因此出现假性下跌；重拨事件只汇总列表内的设备并标出设备名。
- **设备管理反代**：Web 端 `/manage/:deviceIp` 会为目标设备生成 `site_cookie` 并反代到设备管理页面；目标不必出现在配置文件或监控数据中，只需是合法的 IPv4 地址和端口（默认 `8080`）。
- **Web 身份认证**：可用同一组凭据通过标准 HTTP Basic Auth 或简洁的网页登录框访问；签名会话覆盖仪表盘、API 和设备管理反代；来自四个内网网段的客户端可免登录直接访问。

## 依赖

- Rust toolchain：支持 edition 2024；CI 与 Docker 镜像均使用 Rust 1.89。
- Bun：用于 `web/` 仪表盘开发和构建。
- MongoDB 5.0+：daemon 写入状态，Web 使用聚合查询读取图表数据；推荐 MongoDB 7。使用仓库 Compose 部署时无需单独准备，栈内自带 MongoDB 7。
- [srun-auto-dial](https://github.com/MMitsuha/srun-auto-dial)：随机 MAC 登录/登出服务。
- Telegram Bot Token 和 Chat ID：用于通知和命令。
- 目标设备 HTTP API：PPPoE 状态、硬件状态和加密配置上传。
- 目标设备 SSH（可选）：启用假连接判定时，daemon 登录设备并从每条线路接口查询公网 IP；设备端需要 `bash`、`curl`、`awk`、`ip`。

## 快速开始

### 守护进程

复制配置模板并编辑真实地址和密钥：

```bash
cp config.example.toml config.toml
cargo run -- config.toml
```

常用开发命令：

```bash
cargo check --all-targets
cargo test --all-targets
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo build --release
```

### Web 仪表盘

```bash
cd web
cp .env.local.example .env.local
bun install --frozen-lockfile
bun run dev
```

默认访问地址是 `http://localhost:3000`。Web 需要能访问同一个 MongoDB；使用设备管理反代时，Web 服务还需要能直接访问设备 `http://<device-ip>:8080`。`/manage/<ip>` 与 `/manage/<ip>:<port>` 都可用，省略端口时默认 `8080`；目标只做 IPv4 与端口的合法性校验（拒绝主机名和 `0.0.0.0/8`、`127.0.0.0/8`、`169.254.0.0/16`、`224.0.0.0/4`、`240.0.0.0/4` 等不可路由地址），不再要求设备已被监控，因此该路径可以反代到 Web 容器能访问的任意地址，请勿开放给不受信任的用户。

设备列表顶部的 “All devices” 展示当前列表内各设备参数的合计（所有参数直接相加），链接为 `?device=all`；重拨事件只汇总列表内的设备。

常用检查命令：

```bash
cd web
bun run test
bun run lint
bunx tsc --noEmit
bun run build
```

## Docker

### 单独运行

```bash
# 守护进程
docker pull ghcr.io/mmitsuha/ot-mon:latest
docker run --rm \
  -e TZ=Asia/Shanghai \
  -e MONGODB_URI=mongodb://your-mongo-host:27017 \
  -e MONGODB_DATABASE=ot_mon \
  -v /path/to/config.toml:/etc/ot-mon/config.toml:ro \
  ghcr.io/mmitsuha/ot-mon:latest

# Web 仪表盘（示例凭据仅用于展示，请自行生成）
docker pull ghcr.io/mmitsuha/ot-mon-web:latest
export WEB_AUTH_PASSWORD="$(openssl rand -base64 24)"
export WEB_AUTH_SECRET="$(openssl rand -base64 32)"
docker run --rm -p 127.0.0.1:3000:3000 \
  -e MONGODB_URI=mongodb://your-mongo-host:27017 \
  -e MONGODB_DATABASE=ot_mon \
  -e WEB_AUTH_USERNAME=operator \
  -e WEB_AUTH_PASSWORD \
  -e WEB_AUTH_SECRET \
  ghcr.io/mmitsuha/ot-mon-web:latest
```

### 使用仓库 Compose 文件

仓库内 `docker-compose.yml` 是一套自包含的部署：除 daemon 和 Web 仪表盘外，还会启动栈内唯一的 MongoDB 7。数据保存在命名卷 `mongo-data` 中，并发布在宿主机回环地址 `127.0.0.1:27017`，本机开发（`cargo run`、`bun run dev`）和 `mongosh` 等宿主机工具直接连它即可。先准备 `.env`：

```env
WEB_AUTH_USERNAME=operator
WEB_AUTH_PASSWORD=replace-with-a-random-password-at-least-12-bytes
WEB_AUTH_SECRET=replace-with-a-random-secret-at-least-32-bytes
# WEB_AUTH_SESSION_TTL_SECONDS=43200
# WEB_BIND_ADDRESS=127.0.0.1
# WEB_PORT=3000
# IMAGE_TAG=latest
# TZ=Asia/Shanghai
```

然后启动：

```bash
docker compose up -d --build
```

Compose 会挂载当前目录的 `config.toml` 到 daemon 容器，并把认证配置传给 Web 容器。MongoDB 连接是固定的：Compose 给两个容器写入 `MONGODB_URI=mongodb://mongodb:27017` 和 `MONGODB_DATABASE=ot_mon`，指向栈内服务；`config.toml` 不再有 `[mongodb]` 段，脱离 Compose 直接运行 daemon 时使用默认值 `mongodb://localhost:27017` / `ot_mon`。之前用过外部 MongoDB 的部署，切换后栈内数据库是空的，需要自行 `mongodump` / `mongorestore` 迁移。`daily_relogin_time` 使用 daemon 进程的本地时区；Compose 通过 `TZ` 配置该时区，默认是 `Asia/Shanghai`。Web 端口默认只绑定宿主机回环地址，适合由同机 `cloudflared` 转发且避免绕过 Tunnel；确需从局域网直接访问时可显式设置 `WEB_BIND_ADDRESS=0.0.0.0`。内网免登录要求容器能看到客户端真实 IP，而 Docker 默认的 userland-proxy 会把来源改写成网桥网关；如需在局域网直连下启用免登录，请在宿主机 `/etc/docker/daemon.json` 设置 `{"userland-proxy": false}` 并重启 Docker，详见下文“内网免登录”。

## 守护进程配置

`config.example.toml` 包含完整模板：

```toml
[monitor]
poll_interval_secs = 60
daily_relogin_time = "04:00"    # daemon 本地时区；省略该项可禁用每日重拨调度器
log_level = "info"
disconnect_threshold = 3
dead_line_upspeed_bytes_per_sec = 10240   # 持续低于该上行速率（字节/秒）才触发探测；0 关闭
dead_line_low_speed_secs = 600            # 连续低速多久（秒）后出网探测，也是两次探测的最小间隔
relogin_limit = 5               # 省略该项则不限制自动重拨次数
relogin_window_secs = 3600
relogin_cooldown_secs = 3600

[monitor.probe]                 # 假连接判定：SSH 到设备查每条线路的公网 IP
enabled = false                 # 填写用户名/密码后改为 true
port = 22
username = "xyuser"
password = "REPLACE_WITH_DEVICE_SSH_PASSWORD"
# echo_services = ["http://myip.ipip.net", "http://cip.cc"]
timeout_secs = 30

[srun]
url = "http://192.168.1.100:3000"
parent_interface = "eth0"
# api_key = "replace-with-a-long-random-secret"

[telegram]
bot_token = "YOUR_BOT_TOKEN"
chat_id = "YOUR_CHAT_ID"

[[devices]]
name = "设备1"
ip = "192.168.1.101"
dry = true

[[devices]]
name = "设备2"
ip = "192.168.1.102"
userinfo_path = "/etc/srun/userinfo-dxdb.json"

[[devices]]
name = "设备4"
ip = "192.168.1.104"
disable = true
```

关键字段：

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `monitor.poll_interval_secs` | `60` | 轮询间隔，单位秒，必须大于 `0` |
| `monitor.daily_relogin_time` | 未启用 | 每日全量重拨时间，格式 `HH:MM`，使用 daemon 进程的本地时区 |
| `monitor.log_level` | `info` | `tracing` 日志级别，也可用 `RUST_LOG` 覆盖 |
| `monitor.disconnect_threshold` | `1` | 同一线路连续断线多少次后触发重拨，必须大于 `0` |
| `monitor.dead_line_upspeed_bytes_per_sec` | `10240` | 已连接线路的上行速率低于该值（字节/秒）时开始累计低速时长；`0` 关闭该检查。设备未上报 `upspeed` 时不判定 |
| `monitor.dead_line_low_speed_secs` | `600` | 连续低速多久（秒）后才 SSH 上机做出网探测，也是同一设备两次探测的最小间隔，必须大于 `0` |
| `monitor.probe.enabled` | `false` | 启用 SSH 出网探测。未启用时只累计低速，不会自动重拨 |
| `monitor.probe.port` | `22` | 设备 SSH 端口 |
| `monitor.probe.username` / `password` | 必填（启用时） | 设备 SSH 凭据；密码明文保存在 gitignored 的 `config.toml` 中。与 `pcdn_check.py` 一致，不校验设备 SSH 主机密钥 |
| `monitor.probe.echo_services` | `myip.ipip.net`、`cip.cc` | 公网 IP 查询服务，按顺序尝试；必须是 http(s) URL |
| `monitor.probe.timeout_secs` | `30` | 单台设备的探测超时（秒），包含 SSH 连接与远端命令 |
| `monitor.relogin_limit` | 不限制 | 同一设备在 `relogin_window_secs` 内最多自动重拨（断线重拨、每日重拨）的次数，配置后必须大于 `0`；达到该次数的那次重拨照常执行，之后暂停该设备的自动重拨 `relogin_cooldown_secs` 秒，冷却结束后重新计数。手动重拨不计数也不受限制 |
| `monitor.relogin_window_secs` | `3600` | 统计自动重拨次数的时间窗口，单位秒，必须大于 `0` |
| `monitor.relogin_cooldown_secs` | `3600` | 达到 `relogin_limit` 后暂停自动重拨的时长，单位秒，必须大于 `0` |
| `srun.url` | 必填 | srun-auto-dial 的 HTTP(S) 服务根地址；不能包含额外路径、查询参数或片段 |
| `srun.parent_interface` | 必填 | srun-auto-dial 使用的 Linux 父接口名 |
| `srun.api_key` | 未设置 | srun-auto-dial 启用 `server.api_key` 时使用的非空 API Key；daemon 通过 `X-API-Key` 请求头发送 |
| `telegram.chat_id` | 必填 | 接收通知并获准执行 Bot 命令的非零 Telegram chat ID |
| `devices[].name` | 必填 | 唯一且不含首尾空白的设备名 |
| `devices[].ip` | 必填 | 唯一的 IPv4 地址；守护进程固定连接该地址的 `8080` 端口 |
| `devices[].dry` | `false` | `true` 时只监控，不执行重拨 |
| `devices[].disable` | `false` | `true` 时禁用该设备：不监控，不执行任何自动或手动重拨，Web 和 Telegram 显示为已禁用；优先于 `dry` |
| `devices[].userinfo_path` | 未设置 | 传给 srun-auto-dial `/api/login/random` 的凭据 JSON 路径 |

`devices[].userinfo_path` 用于区分不同线路的拨号凭据，例如电信和联通各自一份。不要把不同线路的凭据文件混用；省略时由 srun-auto-dial 使用自身默认配置。

MongoDB 连接不是配置项：Compose 栈通过 `MONGODB_URI` / `MONGODB_DATABASE` 环境变量把它固定到栈内自带的服务（`ot_mon` 数据库），脱离 Compose 单独运行 daemon 时使用默认值 `mongodb://localhost:27017` / `ot_mon`。

## Web 配置

Web 只通过环境变量配置：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `MONGODB_URI` | `mongodb://localhost:27017` | MongoDB 连接字符串 |
| `MONGODB_DATABASE` | `ot_mon` | 数据库名 |
| `WEB_AUTH_USERNAME` | 生产环境必填 | Basic Auth 与网页登录共用的用户名；不能包含冒号 |
| `WEB_AUTH_PASSWORD` | 生产环境必填 | 共用密码；至少 12 字节，建议使用随机值 |
| `WEB_AUTH_SECRET` | 生产环境必填 | 浏览器会话 HMAC 签名密钥；至少 32 字节且必须与密码不同 |
| `WEB_AUTH_SESSION_TTL_SECONDS` | `43200` | 浏览器会话有效期，允许 `300`–`604800` 秒 |
| `WEB_AUTH_LAN_BYPASS` | `on` | 内网免登录开关，只接受 `on` 或 `off` |
| `WEB_AUTH_TRUSTED_PROXIES` | `127.0.0.0/8` | 额外可信反代的 IPv4 地址或 CIDR，逗号分隔，最多 16 条 |

示例文件在 `web/.env.local.example`。本地开发时复制为 `web/.env.local`。

### Web 身份认证

公开 Web 服务时必须同时设置 `WEB_AUTH_USERNAME`、`WEB_AUTH_PASSWORD` 和 `WEB_AUTH_SECRET`。三项全部留空只会在非生产的本地开发模式下关闭认证；`next start` 和 Docker 生产环境缺少凭据时会返回 `503`。只设置其中一部分、密码过短、密码与签名密钥相同，或仍使用示例中的 `replace-with-*` 占位值时同样失败关闭，不会降级为匿名访问。可以这样生成两个相互独立的随机值：

```bash
openssl rand -base64 24  # WEB_AUTH_PASSWORD
openssl rand -base64 32  # WEB_AUTH_SECRET
```

启用后，除 `/auth`、登录/退出端点和 Next.js 静态资源外，整个 Web 表面都需要认证，包括首页、所有 `/api/*` 与 `/manage/*`；来自内网网段的请求例外，见下文“内网免登录”。浏览器会被引导到登录对话框；验证成功后获得 `HttpOnly`、`SameSite=Lax`、生产环境带 `Secure` 的签名 Cookie。密码或签名密钥轮换后，已有会话立即失效。页面右上角的“退出”会清除该会话。

脚本和监控工具可直接使用标准 Basic Auth，不需要先获取 Cookie：

```bash
curl --user "$WEB_AUTH_USERNAME:$WEB_AUTH_PASSWORD" \
  https://monitor.example.com/api/devices
```

Basic Auth 的凭据只是 Base64 编码而非加密，公网访问必须经过 HTTPS。不要把凭据写入 URL、仓库或可被其他用户读取的 shell 历史；对 `/api/auth/login` 建议再配置 Cloudflare 速率限制。若需要多用户、一次性密码或身份提供商登录，可在应用认证外再叠加 Cloudflare Access。

### 内网免登录

启用认证后，来自 `192.168.0.0/24`、`192.168.1.0/24`、`192.168.5.0/24`、`192.168.201.0/24` 四个网段的客户端不需要登录即可访问全部页面、`/api/*` 和 `/manage/*`。其余地址（包括其他 RFC 1918 网段和所有 IPv6 地址）仍需 Basic Auth 或网页登录。`WEB_AUTH_LAN_BYPASS=off` 可关闭该豁免。

客户端地址取自 `x-forwarded-for`：该请求头缺失时 Next.js 用 TCP 对端地址填充，存在反代时由反代追加。判定失败关闭，同时满足以下全部条件才免登录：

- 请求不带 `forwarded`、`via`、`cdn-loop`、`cf-connecting-ip`、`cf-ipcountry`、`cf-ray`、`cf-worker` 中的任何一个；出现其一即说明请求经过了 CDN 或隧道。`x-forwarded-server` 不在此列，因为 Traefik 等反代会给所有经它转发的请求加上这个头。
- `x-forwarded-for` 链上每一跳都是上述内网地址或可信反代（默认 `127.0.0.0/8`，可用 `WEB_AUTH_TRUSTED_PROXIES` 追加），且不超过 16 跳。
- 链上最靠近本服务的非反代跳落在内网网段内。
- 同时出现的 `x-real-ip`、`true-client-ip`、`x-client-ip`、`x-cluster-client-ip`、`fastly-client-ip`、`fly-client-ip` 也都指向内网地址。

因此公网客户端伪造 `X-Forwarded-For: 192.168.1.20` 不能绕过登录：Cloudflare 会把真实地址追加到链尾并覆盖 `CF-Connecting-IP`，伪造的那一跳不再是最后一跳，请求本身也带着 Cloudflare 标记。伪造只会把原本免登录的内网客户端退回登录页，不会扩大权限。

这一保证的前提是公网入口必须是会追加或覆盖 `X-Forwarded-For` 的反向代理（`cloudflared` 满足）。不要把 Web 端口直接暴露到公网：那种拓扑下没有任何可信来源可以校验请求头，伪造的地址会被当成内网地址。

内网直连时 Web 容器必须能看到真实客户端地址。仓库 Compose 用网桥发布端口（`WEB_BIND_ADDRESS:WEB_PORT`），局域网直连需要把 `WEB_BIND_ADDRESS` 设为 `0.0.0.0`。但 Docker 默认的 userland-proxy 会把来源地址改写成网桥网关（例如 `172.18.0.1`），既非内网也非可信反代，导致免登录对所有客户端都不生效；在宿主机 `/etc/docker/daemon.json` 设置 `{"userland-proxy": false}` 并重启 Docker 后，DNAT 会保留来源 IP，免登录才会对内网客户端生效。若前面另有一层自建反代，改为把它的地址写入 `WEB_AUTH_TRUSTED_PROXIES` 并确认它会设置 `X-Forwarded-For`。

### Cloudflare Tunnel

[Cloudflare 当前建议多数场景使用 remotely-managed tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/)。如果采用 locally-managed tunnel，可在安装 `cloudflared` 的宿主机上创建 Tunnel 和 DNS 路由：

```bash
cloudflared tunnel login
cloudflared tunnel create ot-mon
cloudflared tunnel route dns ot-mon monitor.example.com
```

将命令输出的 UUID 和凭据文件路径写入 `~/.cloudflared/config.yml`：

```yaml
tunnel: <TUNNEL-UUID>
credentials-file: /home/<user>/.cloudflared/<TUNNEL-UUID>.json

ingress:
  - hostname: monitor.example.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

Ingress 规则必须以 catch-all 结尾。启动前先验证配置，再运行或按 Cloudflare 文档安装为系统服务：

```bash
cloudflared tunnel ingress validate
cloudflared tunnel ingress rule https://monitor.example.com
cloudflared tunnel run ot-mon
```

完整字段和验证方法见 [Cloudflare Tunnel configuration file](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/configuration-file/)。Tunnel 使用出站连接，无需向公网开放 Web 入站端口；防火墙可阻止所有入站，并仅允许 `cloudflared` 所需的出站流量，具体目标与端口以 [Cloudflare 的 Tunnel firewall 文档](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/) 为准。

## Telegram 命令

| 命令 | 说明 |
|------|------|
| `/help` | 显示帮助信息 |
| `/status` | 查看所有设备当前 PPPoE 状态；已禁用的设备只列出、不查询；处于重拨冷却的设备标出剩余时间 |
| `/relogin [设备名]` | 手动重拨指定设备的断线线路；同时对当前上行低于阈值的已连接线路做出网探测，查不到公网 IP 的线路一并重拨；省略设备名时处理所有非 dry、未禁用设备；指定已禁用的设备会被拒绝；不受重拨冷却限制，也不计入次数 |
| `/reloginall [设备名]` | 手动全量重拨指定设备；省略设备名时全量重拨所有非 dry、未禁用设备；指定已禁用的设备会被拒绝；不受重拨冷却限制，也不计入次数 |

daemon 启动后会把这些命令注册到 Telegram 客户端的命令菜单（输入框旁的 “/” 按钮），只在 `telegram.chat_id` 对应的会话中显示。Telegram 暂时不可达时会在后台退避重试，直到注册成功；客户端可能需要重新打开会话才能看到更新后的菜单。命令处理同样如此：daemon 启动时连不上 Telegram 或 token 暂时被拒绝，会每 30 秒重试一次，恢复后命令自动可用，无需重启。

## 数据集合

| 集合 | 写入方 | 用途 |
|------|--------|------|
| `devices` | daemon 启动时 | 配置中的设备及其 dry、disable 设置，每次启动按配置整体替换；Web 设备列表读取该集合，因此不写入状态的已禁用设备也会显示，且以这里的设置为准 |
| `pppoe_status` | daemon poller | PPPoE 线路状态、速度、在线线路数和设备的 dry 设置；Web 速度图和设备列表读取该集合 |
| `hardware_status` | daemon poller | CPU、内存、磁盘、IO；Web 硬件和磁盘图读取该集合 |
| `relogin_events` | relogin workflow | 自动、每日和手动重拨事件；Web 重拨事件表读取该集合 |

`pppoe_status` 和 `hardware_status` 当前创建 30 天 TTL 索引。修改保留策略或 schema 时，请同步更新代码、配置说明和部署说明。

## CI/CD

GitHub Actions 和 GitLab CI 并行检查 Rust 1.89、Web 和 Kubernetes 清单。可在仓库根目录运行 `sh k8s/deploy.sh check`，用示例配置离线渲染并检查镜像引用。GitHub 在 PR 中试构建，推送时发布到 GHCR。GitLab 在默认分支和 tag 上并行构建并推送 daemon、web 两个镜像。只有受保护的默认分支和受保护的 tag 会自动部署到 Kubernetes，使用完整提交 SHA 和 `production` 资源组串行发布。

### Kubernetes 生产部署

验证和构建使用 `docker, amd64` Runner，镜像构建需要 Docker daemon。部署使用 `deploy, arm64` Shell Runner，需要安装带 Kustomize 的 `kubectl` 并能访问集群 API。应用镜像使用 AMD64，调度到能拉取私有镜像的 `r540-1-debian-k8s` 节点。更换集群时同步调整 `k8s/apps.yaml` 和 `k8s/mongodb.yaml` 的节点选择器。确认 Pod 网络能访问设备、拨号服务和 Telegram。首次迁移可用 `git push -o ci.variable=HOLD_DEPLOY=true` 让该次默认分支流水线等待手动发布。

1. 创建专用命名空间 `ot-mon`，准备默认 StorageClass 和支持 NetworkPolicy 的网络插件。MongoDB 7 使用单副本 StatefulSet 和 10Gi PVC，未启用数据库认证，依赖网络策略仅允许同命名空间的两个应用访问。限制该命名空间的工作负载创建权限。
2. 在该命名空间创建名为 `ot-mon-registry` 的 `kubernetes.io/dockerconfigjson` Secret，使用具有 `read_registry` 权限的 GitLab Deploy Token，避免使用随任务结束失效的 CI 密码。
3. 管理员执行 `kubectl -n ot-mon apply -f k8s/ci-access.yaml` 创建专用身份和命名空间角色。使用 `ot-mon-ci` 的凭据生成 kubeconfig，定期轮换。在 GitLab 设置下列 Protected 变量，环境范围限定为 `production`。

| 变量 | 类型 | 用途 |
|------|------|------|
| `KUBE_CONFIG_FILE` | File | 生产 kubeconfig，使用文件内当前上下文 |
| `KUBE_NAMESPACE` | Variable | 可选，默认 `ot-mon` |
| `OT_MON_CONFIG_FILE` | File | 完整的 daemon `config.toml` |
| `WEB_AUTH_USERNAME` | Variable | Web 用户名 |
| `WEB_AUTH_PASSWORD` | Variable | 随机密码，至少 12 字节，设为 Masked |
| `WEB_AUTH_SECRET` | Variable | 独立的随机签名密钥，至少 32 字节，设为 Masked |
| `WEB_AUTH_SESSION_TTL_SECONDS` | Variable | 可选，默认 `43200` |
| `WEB_AUTH_LAN_BYPASS` | Variable | 默认 `off`，确认代理正确传递客户端地址后再按需开启 |
| `WEB_AUTH_TRUSTED_PROXIES` | Variable | 可信代理 IPv4 或 CIDR 列表，默认 `127.0.0.0/8` |

**首次从 Compose 迁移**时，在触发自动部署前停止旧 daemon 和 Web，保留旧 MongoDB 和数据卷。用 `mongodump` 备份 `ot_mon`，在目标集群执行 `kubectl -n ot-mon apply --server-side -f k8s/mongodb.yaml`，等待数据库就绪，通过 `kubectl -n ot-mon port-forward pod/ot-mon-mongodb-0 27018:27017` 和 `mongorestore` 恢复到新实例并核对数据。CI 不会复制旧卷或停止旧服务。

部署任务先等待 MongoDB 就绪，再应用配置并检查两个 Deployment 的发布状态。daemon 使用单副本 Recreate，更新时会短暂停止轮询。配置变化会生成带哈希的新 Secret 并触发更新，定期清理超出回滚保留期的旧 Secret。发布失败时检查 Pod 事件，修复后重跑流水线，或重新部署已验证的版本。Web 仅提供 ClusterIP 服务 `ot-mon-web:3000`，需将集群内 Ingress 或 Tunnel 指向该服务。可用 `kubectl -n ot-mon port-forward svc/ot-mon-web 3000:3000` 验证登录和历史数据。

## 安全注意事项

不要提交真实 `config.toml`、`.env`、`.env.local`、Web 认证密码或签名密钥、Cloudflare Tunnel token/凭据 JSON、srun API Key、Telegram token、MongoDB URI、设备清单、PPPoE 凭据、`userinfo_path` 指向的文件、私钥或设备固件相关密钥。配置字段变化时，同步更新 `config.example.toml`、`web/.env.local.example` 和本 README。

## License

MIT
