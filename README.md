# ot-mon

PPPoE 多拨监控守护进程。它会定时轮询设备线路和硬件状态，在断线达到阈值后调用 [srun-auto-dial](https://github.com/MMitsuha/srun-auto-dial) 重新拨号，把状态和事件写入 MongoDB，并通过 Telegram 推送通知。仓库还包含一个 Bun + Next.js Web 仪表盘，用于查看速度、硬件、磁盘和设备管理页面。

## 功能

- **状态轮询**：定时轮询设备 PPPoE 多拨状态，以及 CPU、内存、磁盘、IO 等硬件状态。
- **断线阈值**：同一线路连续断线达到 `monitor.disconnect_threshold` 后才触发重拨，减少网络抖动误操作。
- **自动重拨**：断线重拨只替换离线线路 MAC；每日定时重拨可按配置全量替换非 dry 设备的线路 MAC。
- **设备不可达告警**：设备从可达到不可达时只通知一次，恢复后发送恢复通知和断连时长。
- **Telegram Bot**：发送断线、重拨、每日任务和恢复通知，支持 `/status`、`/relogin`、`/reloginall`。
- **MongoDB 持久化**：写入 `pppoe_status`、`hardware_status`、`relogin_events`；状态集合有 30 天 TTL 索引。
- **Dry 模式**：可按设备配置为仅监控，不执行实际重拨。
- **Web 仪表盘**：查看下载/上传速度、昨日流量估算、在线线路数、CPU、内存、磁盘容量和磁盘 IO；支持设备切换、时间范围、图表全屏和 60 秒自动刷新。
- **设备管理反代**：Web 端 `/manage/:deviceIp` 会为已记录设备生成 `site_cookie` 并反代到设备 `:8080` 管理页面。

## 依赖

- Rust toolchain：支持 edition 2024；CI 使用 nightly 或 Rust 1.89 镜像。
- Bun：用于 `web/` 仪表盘开发和构建。
- MongoDB 5.0+：daemon 写入状态，Web 使用聚合查询读取图表数据；推荐 MongoDB 7。
- [srun-auto-dial](https://github.com/MMitsuha/srun-auto-dial)：随机 MAC 登录/登出服务。
- Telegram Bot Token 和 Chat ID：用于通知和命令。
- 目标设备 HTTP API：PPPoE 状态、硬件状态和加密配置上传。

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

默认访问地址是 `http://localhost:3000`。Web 需要能访问同一个 MongoDB；使用设备管理反代时，Web 服务还需要能直接访问设备 `http://<device-ip>:8080`。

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
  -v /path/to/config.toml:/etc/ot-mon/config.toml:ro \
  ghcr.io/mmitsuha/ot-mon:latest

# Web 仪表盘
docker pull ghcr.io/mmitsuha/ot-mon-web:latest
docker run --rm -p 3000:3000 \
  -e MONGODB_URI=mongodb://your-mongo-host:27017 \
  -e MONGODB_DATABASE=ot_mon \
  ghcr.io/mmitsuha/ot-mon-web:latest
```

### 使用仓库 Compose 文件

仓库内 `docker-compose.yml` 面向外部 MongoDB 和 CI/CD 部署场景，不会自动启动 MongoDB。先准备 `.env`：

```env
MONGODB_URI=mongodb://your-mongo-host:27017
MONGODB_DATABASE=ot_mon
WEB_PORT=3000
IMAGE_TAG=latest
```

然后启动：

```bash
docker compose up -d --build
```

Compose 会挂载当前目录的 `config.toml` 到 daemon 容器，并把 `MONGODB_URI` 暴露给 Web 容器。GitLab CI 部署时还会写入 `CI_REGISTRY_IMAGE` 和提交短 SHA 对应的 `IMAGE_TAG`。

## 守护进程配置

`config.example.toml` 包含完整模板：

```toml
[monitor]
poll_interval_secs = 60
daily_relogin_time = "04:00"    # 省略该项可禁用每日重拨调度器
log_level = "info"
disconnect_threshold = 3

[srun]
url = "http://192.168.1.100:3000"
parent_interface = "eth0"
# api_key = "replace-with-a-long-random-secret"

[mongodb]
uri = "mongodb://localhost:27017"
database = "ot_mon"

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
```

关键字段：

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `monitor.poll_interval_secs` | `60` | 轮询间隔，单位秒，必须大于 `0` |
| `monitor.daily_relogin_time` | 未启用 | 每日全量重拨时间，格式 `HH:MM` |
| `monitor.log_level` | `info` | `tracing` 日志级别，也可用 `RUST_LOG` 覆盖 |
| `monitor.disconnect_threshold` | `1` | 同一线路连续断线多少次后触发重拨，必须大于 `0` |
| `srun.url` | 必填 | srun-auto-dial 的 HTTP(S) 服务根地址；不能包含额外路径、查询参数或片段 |
| `srun.parent_interface` | 必填 | srun-auto-dial 使用的 Linux 父接口名 |
| `srun.api_key` | 未设置 | srun-auto-dial 启用 `server.api_key` 时使用的非空 API Key；daemon 通过 `X-API-Key` 请求头发送 |
| `mongodb.uri` | `mongodb://localhost:27017` | MongoDB 连接字符串 |
| `mongodb.database` | `ot_mon` | 数据库名 |
| `devices[].dry` | `false` | `true` 时只监控，不执行重拨 |
| `devices[].userinfo_path` | 未设置 | 传给 srun-auto-dial `/api/login/random` 的凭据 JSON 路径 |

`devices[].userinfo_path` 用于区分不同线路的拨号凭据，例如电信和联通各自一份。不要把不同线路的凭据文件混用；省略时由 srun-auto-dial 使用自身默认配置。

## Web 配置

Web 只通过环境变量配置：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `MONGODB_URI` | `mongodb://localhost:27017` | MongoDB 连接字符串 |
| `MONGODB_DATABASE` | `ot_mon` | 数据库名 |

示例文件在 `web/.env.local.example`。本地开发时复制为 `web/.env.local`。

## Telegram 命令

| 命令 | 说明 |
|------|------|
| `/help` | 显示帮助信息 |
| `/status` | 查看所有设备当前 PPPoE 状态 |
| `/relogin <设备名>` | 手动重拨指定设备的断线线路 |
| `/reloginall` | 手动触发所有非 dry 设备全量重拨 |

## 数据集合

| 集合 | 写入方 | 用途 |
|------|--------|------|
| `pppoe_status` | daemon poller | PPPoE 线路状态、速度、在线线路数；Web 速度图和设备列表读取该集合 |
| `hardware_status` | daemon poller | CPU、内存、磁盘、IO；Web 硬件和磁盘图读取该集合 |
| `relogin_events` | relogin workflow | 自动、每日和手动重拨事件 |

`pppoe_status` 和 `hardware_status` 当前创建 30 天 TTL 索引。修改保留策略或 schema 时，请同步更新代码、配置说明和部署说明。

## CI/CD

GitHub Actions 执行 Rust check/lint/format、daemon Docker 构建、Web test/lint/typecheck/build、Web Docker 构建。GitLab CI 会对分支、Merge Request 和 tag 执行完整的 Rust/Web 验证；默认分支和 tag 验证通过后，将 daemon/web 镜像发布到项目 registry。默认分支会自动部署到 production，受保护的 tag 也可触发自动部署；部署使用提交短 SHA 对应的提交专用镜像，并通过 GitLab resource group 串行执行。

GitLab 部署需要配置以下 CI/CD 变量：

| 变量 | 类型 | 说明 |
|------|------|------|
| `OT_MON_CONFIG_FILE` | File | 生产 daemon `config.toml`；应设为 Protected |
| `MONGODB_URI` | Variable | Web 容器使用的 MongoDB URI；应设为 Protected 和 Masked |
| `MONGODB_DATABASE` | Variable | MongoDB 数据库名，默认 `ot_mon` |
| `WEB_PORT` | Variable | Web 宿主机端口，默认 `3000` |

GitLab Runner 需要提供两组 tag：`docker, arm64` 用于容器化验证和镜像构建（镜像任务还需访问 Docker daemon），`deploy, arm64` 用于生产部署并需安装 Docker Compose v2。

当部署变量设为 Protected 时，默认分支和用于生产部署的 tag 也必须配置为受保护的 ref；未受保护的 tag 只会验证并发布镜像，不会部署到 production。

## 安全注意事项

不要提交真实 `config.toml`、`.env`、`.env.local`、srun API Key、Telegram token、MongoDB URI、设备清单、PPPoE 凭据、`userinfo_path` 指向的文件、私钥或设备固件相关密钥。配置字段变化时，同步更新 `config.example.toml`、`web/.env.local.example` 和本 README。

## License

MIT
