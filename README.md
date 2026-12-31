<p align="center">
  <img src="docs/banner.svg" alt="ot-mon — 多设备 PPPoE 线路监控、自动重拨与运维仪表盘" width="100%" />
</p>

<p align="center">
  监控多台设备的 PPPoE 多拨线路，在断线或假连接时通过 <a href="https://github.com/MMitsuha/srun-auto-dial">srun-auto-dial</a> 申请新 MAC 并下发配置。
</p>

<p align="center">
  <a href="#架构与特性">架构与特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#重拨与探测">重拨与探测</a> ·
  <a href="#telegram-命令">Telegram 命令</a> ·
  <a href="#仪表盘与访问控制">仪表盘与访问控制</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="docs/deployment.md">部署与迁移</a>
</p>

---

**ot-mon** 的 **Rust 守护进程**负责状态轮询、自动/手动重拨、可选 SSH 出网探测与 Telegram 通知。**Next.js 仪表盘**从 MongoDB 聚合展示线路速率、硬件负载、磁盘 IO 与重拨事件，并提供设备管理反向代理。

> [!WARNING]
> **首次运行建议只监控一台设备。** 配置模板 [`config.example.toml`](config.example.toml) 中有两台设备（`设备2`、`设备3`）允许实际重拨，并启用了每天 `04:00` 的全量重拨。请先按下文设置 `dry = true` 并注释 `daily_relogin_time`，确认设备和线路均正确后再开启重拨。

---

## 架构与特性

```mermaid
flowchart LR
    User["浏览器 / 反向代理"] -->|"HTTP(S) :3000"| Web["ot-mon web (Next.js)"]
    Web -->|"聚合查询"| Mongo[("MongoDB 7 (ot_mon)")]
    Web -.->|"/manage/IP[:port]"| Devices["监控设备 (HTTP :8080 / SSH :22)"]

    Daemon["ot-mon daemon (Rust)"] -->|"定时轮询 / 上传配置"| Devices
    Daemon -.->|"可选出网探测 (SSH)"| Devices
    Daemon -->|"申请新 MAC"| Srun["srun-auto-dial"]
    Daemon -->|"告警与运维命令"| TG["Telegram Bot"]
    Daemon -->|"写入采样与事件"| Mongo
```

| 能力 | 说明 |
| --- | --- |
| **多线监控与自愈** | 连续断线阈值判定、可选低速假连接 SSH 探测、重拨冷却限流；设备不可达时仅告警一次，恢复后汇报中断时长 |
| **Telegram 运维** | 仅响应指定会话并自动注册命令菜单；支持 `/status`、`/relogin`、`/reloginall`，接口异常时自动退避重试 |
| **Classical 仪表盘** | `All devices` 聚合视图、`1H`–`30D` 时间范围、`MB/s` 与 `Mbps` 切换、中英双语切换、浅色/深色主题、磁盘 IO 多维图表与事件筛选 |
| **访问控制与部署** | 指定内网免登录，其他来源使用同一个 Web 令牌，权限相同。内置 Docker Compose（自带 MongoDB 7）与 Kubernetes 清单 |

---

## 快速开始

### 环境要求

- Docker Compose
- 可从容器访问的设备 HTTP API（`8080` 端口）
- 可用的 [srun-auto-dial](https://github.com/MMitsuha/srun-auto-dial) 服务与 Telegram Bot
- 构建 Web 镜像时需要能够下载 Google Fonts

仓库的 [`docker-compose.yml`](docker-compose.yml) 已自带 MongoDB 7，无需额外准备数据库。

### 1. 配置设备

在仓库根目录复制配置模板（已有 `config.toml` 时直接编辑原文件）：

```sh
cp config.example.toml config.toml
```

| 配置段 | 首次运行要改的内容 |
| --- | --- |
| `[monitor]` | 注释掉 `daily_relogin_time`，保留模板中的 `disconnect_threshold = 3` |
| `[srun]` | 填写拨号后端根地址 `url`、Linux 父接口 `parent_interface` 和与上游 `server.api_key` 一致的 `api_key`。私有 HTTPS 证书见下文 |
| `[telegram]` | 填写 `bot_token` 和**用引号包裹的非零整数** `chat_id`，该会话用于接收通知并执行命令 |
| `[[devices]]` | 只保留一个设备段，填入真实的 `name` 和 IPv4 地址 `ip`，设置 `dry = true`；每台设备的名称和地址须唯一 |

#### 对接新版 srun-auto-dial

- **地址和证书**　`url` 填后端根地址，守护进程会追加 `/api/login/random`，不会跟随重定向。若后端已改为本机监听 HTTP `8080`，跨主机访问请填 HTTPS 代理地址，例如 `https://srun-api.example.com:8443`。主机名或 IP 必须与证书匹配。使用私有 CA 或自签名证书时，按[模板](config.example.toml)将受信任的公开 PEM 证书完整写入 `srun.ca_pem`。支持同时放入新旧证书以便轮换，仅对拨号客户端生效。公有 CA 签发时通常可省略。切勿填写私钥。
- **认证**　新版后端要求每个请求携带密钥。`srun.api_key` 仅允许无空格的可见 ASCII 字符，守护进程通过 `X-API-Key` 发送。旧配置缺少密钥时仍能监控，启用重拨时会记录警告。出现 `unauthorized` 时核对服务密钥。
- **凭据池**　`devices[].userinfo_path` 沿用原字段名，值为区分大小写的已登记池 ID，例如 `userinfo-ltdb.json`。旧配置中的 `/etc/srun/userinfo-ltdb.json` 等文件路径需改为对应 ID。省略时使用默认池 `userinfo.json`，不同运营商请分别选择对应的池。

上线前可从守护进程所在网络，使用同一证书和密钥请求 `GET /api/health` 和 `GET /api/credential-pools`，确认健康状态和可用池 ID。这两个请求不会触发拨号。GitLab 部署时更新受保护的 `OT_MON_CONFIG_FILE` 并重新部署守护进程，详见[部署说明](docs/deployment.md#拨号服务升级)。

### 2. 配置 Web 访问

默认通过 `localhost` 访问，需要设置 `WEB_API_TOKEN`。建议用以下命令生成随机令牌。在仓库根目录创建或编辑 `.env`，写入 `WEB_API_TOKEN=` 并在等号后粘贴完整输出。

```sh
openssl rand -hex 32
```

仅供[指定内网](#访问控制与管理代理)使用且入口能可靠识别真实客户端 IP 时，可省略令牌。升级前请先核对[迁移步骤](docs/deployment.md#迁移到单一-web-令牌)，旧配置中的 `off` 已无法要求内网用户登录。

> [!CAUTION]
> 请妥善保管 `config.toml`、`.env` 和 `web/.env.local`。切勿提交真实设备清单、拨号凭据、数据库连接串、令牌或密钥。

### 3. 启动并检查

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f daemon
```

1. 日志出现 `设备列表已同步到 MongoDB` 和 `状态轮询启动` 后，在 [`http://localhost:3000`](http://localhost:3000) 输入令牌**打开仪表盘**。仅限内网且未配令牌时，请通过可信内网入口访问。设备列表在启动时写入，**第一次采样需等待一个轮询间隔**（默认 60 秒）。
2. **核对机器人**：在配置的 Telegram 会话发送 `/status`，确认设备名和在线线路数。
3. **开启实际重拨**：确认无误后，对允许重拨的设备设置 `dry = false`：
   - 修改 `config.toml` 后执行 `docker compose up -d --force-recreate daemon` 重新加载
   - 修改 `.env` 后执行 `docker compose up -d --force-recreate web` 更新 Web 容器

> [!NOTE]
> Compose 默认将 Web 和 MongoDB 分别绑定到 `127.0.0.1:3000` 和 `127.0.0.1:27017`，两个应用固定使用 `mongodb://mongodb:27017` 的 `ot_mon` 数据库，数据保存在 `mongo-data` 卷中。`docker compose down` 会保留数据，**加 `-v` 会删除数据卷**。

---

## 重拨与探测

### 设备模式

| 模式 | 状态轮询 | SSH 探测 | 自动 / 手动重拨 | 仪表盘展示 |
| --- | :---: | :---: | :---: | :---: |
| 默认 | 是 | 按配置 | 是 | 正常展示与管理入口 |
| `dry = true` | 是 | 跳过 | 跳过 | 标记「仅采样 · 不重拨」，管理页仍可修改配置 |
| `disable = true` | 跳过 | 跳过 | 跳过 | 仍显示在列表中，可查历史，隐藏管理入口 |

`disable = true` 优先级高于 `dry = true`，在 `/status` 中仅列出设备名而不发起查询。

### 重拨触发方式

| 触发方式 | 处理范围 | 受冷却限制 |
| --- | --- | :---: |
| 自动断线重拨 | 同一线路连续断线达到 `disconnect_threshold` 次后，重新读取设备状态，只替换仍需重拨的线路 | 是 |
| 低速线路探测 | 启用 SSH 探测后，持续低速且探测确认没有公网 IPv4 的已连接线路也会被重拨 | 是 |
| 每日定时重拨 | 到达 `daily_relogin_time` 时，对所有允许重拨且未在冷却中的设备执行全量重拨 | 是 |
| Telegram 手动重拨 | 按命令选择断线线路或全部线路，跳过 `dry` 和已禁用设备 | 否 |

### 轮询与冷却参数

下表列出 `[monitor]` 中**省略字段时**的默认值。模板 [`config.example.toml`](config.example.toml) 另外设置了 `disconnect_threshold = 3`、`daily_relogin_time = "04:00"`、`relogin_limit = 5`。

| 字段 | 省略默认值 | 模板值 | 作用 |
| --- | --- | --- | --- |
| `poll_interval_secs` | `60` | `60` | 每轮逐台查询前等待的秒数 |
| `disconnect_threshold` | `1` | `3` | 连续断线次数；设备查询失败或线路消失会中断计数 |
| `daily_relogin_time` | 关闭 | `"04:00"` | 格式 `HH:MM`，按进程本地时区执行（Compose `TZ` 默认 `Asia/Shanghai`） |
| `dead_line_upspeed_bytes_per_sec` | `10240` | `10240` | 低速上行阈值（字节/秒）；设为 `0` 可关闭低速检查 |
| `dead_line_low_speed_secs` | `600` | `600` | 触发自动 SSH 探测所需的连续低速时长（秒） |
| `relogin_limit` | 不限 | `5` | 单台设备在统计窗口内触发冷却的自动重拨次数 |
| `relogin_window_secs` | `3600` | `3600` | 冷却统计窗口（秒） |
| `relogin_cooldown_secs` | `3600` | `3600` | 达到上限后暂停自动重拨的时长（秒） |
| `log_level` | `"info"` | `"info"` | 日志级别，可用 `RUST_LOG` 环境变量覆盖 |

- 达到上限的那次重拨照常执行；自动重拨一旦开始拨号就计数（失败也计数）。
- 没有可替换线路的检查和 Telegram 手动命令不计数。
- 冷却期间仍会告警，冷却结束后首轮轮询会处理仍达断线阈值的线路；重启守护进程会清空冷却记录。

### 可选：SSH 出网探测

低速线路可能只是暂时空闲。只有已连接线路的上行速率连续低于 `dead_line_upspeed_bytes_per_sec` 达 `dead_line_low_speed_secs` 后，守护进程才会通过 SSH 在设备上绑定线路接口查询公网 IPv4。

```toml
[monitor.probe]
enabled = true
port = 22
username = "xyuser"
password = "replace-with-the-device-ssh-password"
timeout_secs = 30
# echo_services = ["http://myip.ipip.net", "http://cip.cc"]
```

- 默认关闭。设备端需要 `bash`、`curl`、`awk` 和 `ip`，设备没有上报 `upspeed` 时跳过判定。
- 同一设备的两次自动探测至少间隔一个低速窗口；手动 `/relogin` 会立即探测当前低速的已连接线路。
- `echo_services` 默认按顺序尝试 `http://myip.ipip.net` 和 `http://cip.cc`。所有服务都未返回有效公网 IP 时线路可能被重拨；**SSH 连接失败或超时本身不会触发重拨**。

> [!WARNING]
> **SSH 客户端不校验设备主机密钥**，密码以明文保存在 `config.toml` 中。请仅在可信网络启用，并建议使用权限受限的账户。

---

## Telegram 命令

| 命令 | 作用 |
| --- | --- |
| `/help` | 显示命令列表 |
| `/status` | 查询所有设备当前线路状态与冷却剩余时间；已禁用设备只列出名称 |
| `/relogin [设备名]` | 重拨断线线路；启用探测时立即检查当前低速的已连接线路，无需等待低速窗口 |
| `/reloginall [设备名]` | 全量重拨，包括正常在线的线路 |

- **省略设备名会操作所有允许重拨的设备**，例如只处理「设备1」的断线线路请发送 `/relogin 设备1`。
- 机器人仅接受 `telegram.chat_id` 对应会话的命令；Telegram 暂时不可用时，命令处理与菜单注册会自动退避重试。
- 发送或编辑通知时，如果建立连接失败，守护进程会分别等待 1 秒、5 秒后重试，最多尝试 3 次。发送后未收到有效响应时不会自动重发同一请求。发送成功会记录 Telegram 返回的消息 ID。

---

## 仪表盘与访问控制

### 功能与数据说明

- **实时与分享**　默认打开[全部设备近 24 小时](http://localhost:3000/?device=all&range=24h)，主要指标每 60 秒刷新。切换设备或时间范围（`1H` / `6H` / `24H` / `7D` / `30D`）会更新 URL，可通过浏览器前进、后退。链接中的设备不在清单时，仪表盘会提示重新选择。
- **个性化视图**：网速支持 `MB/s` 与 `Mbps` 切换，界面支持中文 / English 多语言切换（首次自动匹配浏览器语言），主题（浅色/深色）、语言与单位均保存在浏览器本地。
- **汇总口径**　当前速率、在线线路数只计入近 5 分钟上报的在监控设备。历史设备仍可查阅，已移除和已禁用设备不计入当前上报分母。时段在线率按已连接线路读数占全部线路读数的比例计算，采样覆盖率单独显示。CPU 使用率与磁盘 IO 利用率按设备或磁盘相加，可能超过 100%。内存和磁盘容量使用率按合计容量计算。
- **巡检与排障**　点击缺报设备或未连接线路即可定位。单机线路可按异常优先排列，切换时段时保留排序与展开状态。速率曲线取时段均值，在线线路取区间末次读数。点击重拨标记可查看同期事件，再点线路查看后续速率。配置「已上传」只代表下发完成，仍需核对后续采样。
- **磁盘与事件**　磁盘图默认展示吞吐，可切换延迟、利用率和空间。事件可按设备与线路、触发方式、失败结果或图表区间筛选。服务端先筛选再分页，页面每页 10 条，可查阅第 1000 条之后的记录。接口 `/api/relogin-events` 的 `limit` 默认及上限为 1000，`page` 从 1 开始。翻页时用上次响应的 `asOf` 转成 Unix 毫秒固定查询窗口。线路选择器最多列出 1000 个最频繁的设备与线路组合。
- **兼容性**　自动重拨事件新增可选 `reason`，区分断线（`disconnect`）和探测未获取公网 IP（`no_public_ip`）。旧记录统一标为自动异常重拨。新采样保留上行或下行缺测，单线统计中对应方向无有效读数时接口返回 `null`，页面显示「—」。以往已按零写入的速率无法区分缺测与实测零，历史值保持原样。以上变更无需迁移数据库。
- **昨日流量**：按浏览器本地日期估算，每个采样速率乘以到下一次采样的间隔（最多计 120 秒），最后一条最多计 60 秒，截止到当天结束。
- **数据保留**：`pppoe_status` 与 `hardware_status` 均配置 **30 天 TTL 索引**；`relogin_events` 按尝试重拨的线路记录且不设 TTL；`devices` 集合在守护进程启动时同步。

### 访问控制与管理代理

> [!WARNING]
> **远程访问使用 HTTPS，并限制 Web 后端的访问来源。** 如果通过反向代理访问，请把 Web 实际看到的代理地址填入 `WEB_AUTH_TRUSTED_PROXIES`，让代理用真实客户端 IP 覆盖 `X-Forwarded-For` 并清理客户端自带的其他转发头。
> `/manage/<IPv4>[:端口]` 校验可路由的 IPv4 地址和端口（默认 `8080`），目标无需列入监控清单。仪表盘会隐藏已禁用设备的管理入口，但 `dry` 和 `disable` 都不会阻止直接访问管理地址。

**内网和通过认证的非内网用户拥有相同的完整权限**，包括仪表盘、数据 API 和设备管理代理的读写操作。Web 不区分角色，也不要求多因素认证（MFA）。

| 请求来源 | 访问方式 |
| --- | --- |
| 可信入口确认客户端来自 `192.168.0.0/24`、`192.168.1.0/24`、`192.168.5.0/24` 或 `192.168.201.0/24` | 无需凭据，直接访问。即使服务端令牌缺失或无效也不受影响 |
| 其他来源，包括 `localhost`、Cloudflare Tunnel 和无法确认真实 IP 的请求 | 需要有效令牌或登录会话。未认证时，浏览器打开受保护页面会跳转到 `/auth`，受保护的 API 请求和写请求返回 `401`。服务端令牌缺失或无效时，受保护的请求返回 `503` |

内网免登录不签发会话，切到外网后需要令牌。浏览器输入一次令牌即可建立默认 **12 小时**的会话。脚本通过请求头 `Authorization: Bearer <token>` 发送同一令牌。退出登录只清除当前浏览器的会话 Cookie。要使旧令牌和所有旧会话失效，请轮换令牌并让**全部 Web 实例**加载新值。

| Web 环境变量 | 约束与默认值 |
| --- | --- |
| `WEB_API_TOKEN` | 仅限上述内网访问时可省略。长度为 32–4096 个 ASCII 字符，符合 Bearer `b64token` 语法，允许英文字母、数字和 `-._~+/`，`=` 只能出现在末尾。空白和 `replace-with-*` 等占位值无效 |
| `WEB_AUTH_SESSION_TTL_SECONDS` | 可选，浏览器会话有效期，默认 `43200` 秒，取值为 `300`–`604800` 的整数 |
| `WEB_AUTH_TRUSTED_PROXIES` | 可选，默认 `127.0.0.0/8`。自定义列表**替换**默认值，最多 16 个 IPv4 或 CIDR，逗号分隔。这里只填可信代理，不会增加免登录网段 |

Docker 网桥、Kubernetes Ingress 和 Cloudflare Tunnel 可能改变后端看到的来源。有关真实 IP 传递、内外网分离解析和令牌轮换，见[部署与迁移指南](docs/deployment.md)。

---

## 本地开发

准备 **Rust 1.89**、**Node.js 22** 和 **Bun**。按上文准备好 `config.toml` 后，在仓库根目录启动依赖与守护进程（若已运行整套 Compose，先执行 `docker compose stop daemon web` 以免重复轮询和端口冲突）：

```sh
docker compose up -d mongodb
cargo run -- config.toml
```

首次开发可将 [`web/.env.local.example`](web/.env.local.example) 复制为 `web/.env.local`，取消 `WEB_API_TOKEN=` 所在行的注释，填入用 `openssl rand -hex 32` 生成的开发令牌。在另一个终端启动 Web 仪表盘后，访问 [`http://localhost:3000`](http://localhost:3000) 并输入该令牌。开发环境沿用相同的访问规则。

```sh
cd web
bun install --frozen-lockfile
bun run dev --hostname 127.0.0.1
```

本机两个进程默认使用 `MONGODB_URI=mongodb://localhost:27017` 和 `MONGODB_DATABASE=ot_mon`（`config.toml` 不包含 MongoDB 配置）。如需覆盖，请为守护进程设置环境变量并在 `web/.env.local` 中填写相同值。

### 提交前检查

```sh
# Rust 守护进程与 Kubernetes 清单
cargo check --all-targets
cargo test --all-targets
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
sh k8s/deploy.sh check

# Next.js 仪表盘
cd web
bun run test
bun run lint
bunx tsc --noEmit
bun run build
```

<details>
<summary><b>项目结构</b></summary>

```text
ot-mon/
├── src/
│   ├── main.rs              # 守护进程入口与任务监管
│   ├── config.rs            # TOML 配置与环境变量校验
│   ├── context.rs           # 共享 AppContext
│   ├── crypto.rs            # 设备配置加密
│   ├── api/                 # 设备 HTTP API、srun-auto-dial、SSH 探测客户端
│   ├── monitor/             # 轮询、重拨流程、每日调度、冷却策略
│   ├── db/                  # MongoDB 连接、索引、集合模型
│   └── notify/              # 通知事件、消息模板与 Telegram Bot
├── web/
│   └── src/
│       ├── app/             # Next.js App Router、API 路由与 /manage 反代
│       ├── components/      # 仪表盘组件与 CSS Modules
│       ├── hooks/           # SWR 数据与速率单位 Hooks
│       ├── lib/             # 聚合管道、图表计算、鉴权与代理校验
│       └── proxy.ts         # 请求鉴权中间件
├── k8s/                     # Kubernetes 清单与部署脚本
├── docs/
│   ├── banner.svg           # README 头图
│   └── deployment.md        # 反向代理、容器、Cloudflare Tunnel 与 K8s 指南
├── config.example.toml      # 守护进程配置模板
└── docker-compose.yml       # 含 MongoDB 7 的一键编排
```

</details>

---

## 相关文档

- [部署与迁移指南（反向代理 / Cloudflare Tunnel / Kubernetes / GitLab CI）](docs/deployment.md)
- [守护进程配置模板 `config.example.toml`](config.example.toml)
- [Web 环境变量模板 `web/.env.local.example`](web/.env.local.example)
- [Docker Compose 编排 `docker-compose.yml`](docker-compose.yml)

## 许可证

MIT
