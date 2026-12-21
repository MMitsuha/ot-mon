# ot-mon

ot-mon 监控多台设备的 PPPoE 线路，在断线时通过 [srun-auto-dial](https://github.com/MMitsuha/srun-auto-dial) 申请新 MAC 并更新设备配置。Rust 守护进程负责轮询、重拨和 Telegram 通知，Next.js 仪表盘从 MongoDB 读取线路、硬件、磁盘和重拨记录。

**首次运行建议只监控一台设备。** 模板中有两台设备允许实际重拨，还启用了每天 04:00 的全量重拨。先按下文设置 `dry = true`，确认设备和线路都正确后再开启重拨。

## 用 Docker Compose 启动

需要 Docker Compose、可访问的设备 HTTP API（`8080` 端口）、srun-auto-dial 服务和 Telegram Bot。仓库的 [Compose 配置](docker-compose.yml) 自带 MongoDB 7。构建 Web 镜像时需要能下载 Google Fonts。

### 1. 配置设备

在仓库根目录复制 [配置模板](config.example.toml)。已有 `config.toml` 时直接编辑原文件。

```sh
cp config.example.toml config.toml
```

| 配置段 | 首次运行要改的内容 |
| --- | --- |
| `[monitor]` | 注释掉 `daily_relogin_time`，保留模板的 `disconnect_threshold = 3` |
| `[srun]` | 填写 HTTP(S) 根地址 `url` 和 Linux 父接口 `parent_interface`。上游启用认证时填写 `api_key`，请求会携带 `X-API-Key` |
| `[telegram]` | 填写 `bot_token` 和用引号包裹的非零整数 `chat_id`。该会话能接收通知并执行命令 |
| `[[devices]]` | 只保留一个设备段，填入真实的 `name` 和 IPv4 地址 `ip`，设置 `dry = true`。每台设备的名称和地址都须唯一 |

只有在拨号服务需要按设备选择凭据时才填写 `userinfo_path`。路径由 **srun-auto-dial 所在环境** 解析，省略时使用其默认凭据。不同运营商的凭据应分开存放。

### 2. 配置网页登录

在仓库根目录新建 `.env`。用下面两条命令分别生成密码和会话签名密钥，将输出填入对应位置。示例占位值会被拒绝。

```sh
openssl rand -base64 24
openssl rand -base64 32
```

```dotenv
WEB_AUTH_USERNAME=operator
WEB_AUTH_PASSWORD=replace-with-first-output
WEB_AUTH_SECRET=replace-with-second-output
WEB_AUTH_LAN_BYPASS=off
```

请妥善保管 `config.toml`、`.env` 和 `web/.env.local`。不要提交真实设备清单、拨号凭据、数据库连接串、令牌或密钥。

### 3. 启动并检查

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f daemon
```

- 日志出现 `设备列表已同步到 MongoDB` 和 `状态轮询启动` 后，打开 [本机仪表盘](http://localhost:3000) 登录。设备列表在启动时写入，**第一次采样要等一个轮询间隔**，默认 60 秒。
- 在配置的 Telegram 会话发送 `/status`，核对设备名和在线线路数。设备不可达时只告警一次，恢复后会报告中断时长。
- 确认无误后，对允许重拨的设备设置 `dry = false`。修改 `config.toml` 后运行 `docker compose up -d --force-recreate daemon` 重新加载。修改 `.env` 后运行 `docker compose up -d web` 更新 Web 容器。

Compose 将 Web 和 MongoDB 分别绑定到 `127.0.0.1:3000` 和 `127.0.0.1:27017`。两个应用固定使用 `mongodb://mongodb:27017` 的 `ot_mon` 数据库，数据保存在 `mongo-data` 卷中。`docker compose down` 保留数据，**加 `-v` 会删除数据卷**。

## 哪些线路会重拨

设备默认允许重拨。`dry = true` 保留状态采集，跳过 SSH 探测和所有重拨。`disable = true` 优先级更高，同时停止轮询和状态查询。禁用的设备仍会显示在列表中，可以查看历史数据。

| 触发方式 | 处理范围 |
| --- | --- |
| 自动断线重拨 | 同一线路连续断线达到 `disconnect_threshold` 次后，重新读取设备状态，只替换仍需重拨的线路 |
| 低速线路探测 | 启用 SSH 探测后，持续低速且探测结果显示没有公网 IPv4 的已连接线路也会被重拨 |
| 每日定时重拨 | 到达 `daily_relogin_time` 时，对允许重拨且未在冷却中的设备执行全量重拨 |
| Telegram 手动重拨 | 按命令选择断线线路或全部线路，跳过 `dry` 和已禁用设备，不受自动重拨冷却限制 |

### 轮询和冷却

以下是 `[monitor]` 中**省略字段时**的默认值。模板另外设置了连续断线 3 次、每日 04:00 全量重拨，以及每小时自动重拨 5 次后冷却 1 小时。

| 字段 | 默认值 | 作用 |
| --- | --- | --- |
| `poll_interval_secs` | `60` | 每轮逐台查询前等待的秒数 |
| `disconnect_threshold` | `1` | 连续断线次数。设备查询失败或线路消失会中断计数 |
| `daily_relogin_time` | 关闭 | 格式 `HH:MM`，按进程本地时区执行。Compose 的 `TZ` 默认是 `Asia/Shanghai` |
| `relogin_limit` | 不限 | 单台设备在统计窗口内触发冷却的自动重拨次数 |
| `relogin_window_secs` | `3600` | 统计窗口，单位为秒 |
| `relogin_cooldown_secs` | `3600` | 达到上限后暂停自动重拨的秒数 |
| `log_level` | `info` | 日志级别，可用 `RUST_LOG` 覆盖 |

达到上限的那次重拨照常执行。自动重拨一旦开始拨号就计数，失败也计数。没有可替换线路的检查和手动命令不计数。冷却期间仍会告警，结束后首轮轮询会处理仍达断线阈值的线路。重启守护进程会清空冷却记录。

### 可选的 SSH 出网探测

低速线路可能只是空闲。上行连续低于 `monitor.dead_line_upspeed_bytes_per_sec`（默认 10240 字节/秒）达 `monitor.dead_line_low_speed_secs`（默认 600 秒）后，守护进程才会通过 SSH 在设备上绑定线路接口查询公网 IPv4。同一设备的两次自动探测至少间隔一个低速窗口。

- 在 `[monitor.probe]` 设置 `enabled = true`，填写 `username`、`password`。设备需要 `bash`、`curl`、`awk` 和 `ip`。默认端口 `22`，单台设备的 `timeout_secs` 默认 `30`。
- `echo_services` 默认依次尝试 `http://myip.ipip.net` 和 `http://cip.cc`。所有服务都未返回有效公网 IP 时，线路可能被重拨。SSH 连接失败或探测超时本身不会触发重拨。
- 默认关闭探测。将速率阈值设为 `0` 也可关闭低速检查。设备没有上报 `upspeed` 时跳过判定。
- **SSH 客户端不校验设备主机密钥**，密码以明文保存在配置文件中。仅在可信网络启用，建议使用权限受限的账户。

### Telegram 命令

| 命令 | 作用 |
| --- | --- |
| `/help` | 显示命令列表 |
| `/status` | 查询当前线路状态和冷却剩余时间，已禁用设备只列出名称 |
| `/relogin [设备名]` | 重拨断线线路。启用探测时立即检查当前低速的已连接线路，无需等待低速窗口 |
| `/reloginall [设备名]` | 全量重拨，包括正常在线的线路 |

**省略设备名会操作所有允许重拨的设备。** 例如只处理“设备1”的断线线路时，发送 `/relogin 设备1`。机器人只接受 `telegram.chat_id` 对应会话的命令。Telegram 暂时不可用时，命令处理和菜单注册会自动重试。

## 仪表盘与访问控制

仪表盘每 60 秒刷新主要指标。设备和时间范围保存在链接中，例如 [所有设备最近 24 小时](http://localhost:3000/?device=all&range=24h)。网速可切换 MB/s 和 Mbps，主题和单位保存在浏览器本地。

- **All devices** 先按时间段汇总每台设备或每块磁盘，再相加。CPU 和磁盘 IO 利用率之和可能超过 100%。内存和磁盘容量使用率按合计容量计算。部分设备缺样时，最多回看 5 分钟，所有设备都缺样的时间段留空。
- **昨日流量** 按浏览器本地日期估算。每个采样速率乘以到下一次采样的间隔，最多计 120 秒。最后一条最多计 60 秒，截止到当天结束。
- **历史数据** 来自 `pppoe_status` 和 `hardware_status`，两者都有 30 天 TTL 索引。设备列表合并历史采样和 `devices`，以启动时同步的配置为准。`relogin_events` 按尝试重拨的线路记录，未设置 TTL。列表每次最多返回最近 1000 条事件。

**仅向可信用户开放仪表盘。** `/manage/<IPv4>[:端口]` 可代理到 Web 服务能访问的设备，默认端口 `8080`。它校验 IPv4 和端口，但不要求目标在监控清单中。禁用设备会隐藏管理入口，无法阻止通过地址直接访问。

网页登录与 HTTP Basic Auth 共用凭据，保护仪表盘、数据 API 和管理代理。远程访问请使用 HTTPS。更换密码或签名密钥会使已有会话失效。

| Web 环境变量 | 约束与默认值 |
| --- | --- |
| `WEB_AUTH_USERNAME` | 生产必填，不能包含冒号、控制字符或首尾空白 |
| `WEB_AUTH_PASSWORD` | 生产必填，至少 12 字节 |
| `WEB_AUTH_SECRET` | 生产必填，至少 32 字节，必须与密码不同 |
| `WEB_AUTH_SESSION_TTL_SECONDS` | 默认 `43200`，允许 `300` 至 `604800` 秒 |
| `WEB_AUTH_LAN_BYPASS` | `on` 或 `off`。应用默认 `on`，上面的示例和 Kubernetes 脚本设为 `off` |
| `WEB_AUTH_TRUSTED_PROXIES` | 默认 `127.0.0.0/8`。自定义列表会替换默认值，最多 16 个 IPv4 或 CIDR，用逗号分隔 |

启用内网免登录后，`192.168.0.0/24`、`192.168.1.0/24`、`192.168.5.0/24` 和 `192.168.201.0/24` 中符合代理检查的客户端也能直接使用管理代理。**不要将 Web 端口直接暴露到公网。** 代理必须覆盖或可靠追加 `X-Forwarded-For`，无法保证时请关闭免登录。详见 [反向代理、容器和 Kubernetes 部署](docs/deployment.md)。

## 本地开发

准备 Rust 1.89、Node.js 22 和 Bun。按上文准备 `config.toml`，然后在仓库根目录运行以下命令。如果已启动整套 Compose 服务，先执行 `docker compose stop daemon web`，避免重复轮询和端口冲突。

```sh
docker compose up -d mongodb
cargo run -- config.toml
```

在另一个终端启动仪表盘。只在本机开发时，可以让三项 Web 凭据和会话有效期全部留空，这会关闭认证。

```sh
cd web
cp .env.local.example .env.local
bun install --frozen-lockfile
bun run dev --hostname 127.0.0.1
```

本机两个进程默认使用 `MONGODB_URI=mongodb://localhost:27017` 和 `MONGODB_DATABASE=ot_mon`。需要覆盖时，为守护进程设置环境变量，并在 [Web 环境文件](web/.env.local.example) 的本地副本中填写相同值。`config.toml` 不包含 MongoDB 配置。

### 提交前检查

```sh
cargo check --all-targets
cargo test --all-targets
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
sh k8s/deploy.sh check

cd web
bun run test
bun run lint
bunx tsc --noEmit
bun run build
```

## 许可证

MIT
