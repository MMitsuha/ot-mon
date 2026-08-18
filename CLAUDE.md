# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Run

```bash
# Daemon (Rust)
cargo check --all-targets
cargo test --all-targets
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
cargo build --release
cargo run -- config.toml
cargo run -- path/to/config.toml

# Web dashboard (Bun + Next.js)
cd web && bun install --frozen-lockfile
bun run dev              # http://localhost:3000
bun run lint
bunx tsc --noEmit
bun run build

# Containers
docker build -t ot-mon .
docker build -t ot-mon-web ./web
docker compose up -d --build
```

The daemon needs MongoDB, target device API access, srun-auto-dial, and Telegram credentials. The web dashboard needs MongoDB read access and, for `/manage/:deviceIp`, network access to each device on port `8080`.

## Architecture

ot-mon is a PPPoE multi-dial monitoring daemon plus an operational dashboard. The daemon watches network devices for disconnected lines, automatically re-dials them through srun-auto-dial, persists time-series status to MongoDB, and sends notifications through Telegram.

Three concurrent Tokio tasks run in `src/main.rs`:

1. **Poller** (`src/monitor/poller.rs`) polls each device's PPPoE and hardware status, writes `pppoe_status` and `hardware_status`, tracks consecutive disconnects per `(device_ip, line_tag)`, emits edge-triggered device unreachable/recovered notifications, and calls `relogin_disconnected` once the configured threshold is reached.
2. **Daily Scheduler** (`src/monitor/scheduler.rs`) uses `tokio-cron-scheduler` to run `relogin_all` at `monitor.daily_relogin_time`. If that field is omitted, the scheduler waits for cancellation and does no work. Devices with `dry = true` are skipped.
3. **Telegram Bot** (`src/notify/telegram/`) consumes `NotifyMessage` events from an `mpsc` channel, sends formatted HTML messages, and handles `/status`, `/relogin <device>`, and `/reloginall`.

### Relogin Flow (`src/monitor/relogin.rs`)

There are two modes:

- `relogin_disconnected`: replace only offline lines with non-empty MAC addresses. Replaced lines are uploaded as minimal entries; online or unreplaced lines are uploaded as full entries to preserve existing config.
- `relogin_all`: replace every line on the target device. All new entries use the minimal upload format.

Both modes call `SrunClient::login_random_until_success`, forwarding `devices[].userinfo_path` to srun-auto-dial when configured. They then encrypt the network-line payload with `crypto::encrypt_request`, upload it through `DeviceClient::set_network_config`, and write `ReloginEventDoc` records to MongoDB.

### Crypto (`src/crypto.rs`)

Implements the target device API's encryption protocol:

- AES-256-CBC with CryptoJS-compatible OpenSSL format (`Salted__` + salt + ciphertext), deriving the key with `EVP_BytesToKey` and MD5.
- RSA-OAEP with SHA-1 to encrypt the random AES passphrase.
- MD5 signature over sorted parameters with a static signing key.
- Hardcoded RSA public key and signing key are specific to the target device firmware.

### Device Authentication

Rust hardware status authentication lives in `src/api/device.rs`. The web device-management proxy uses `web/src/lib/device-auth.ts`. Both fetch `/v1.0/login_info`, derive `esn = MD5(SN)[:8]`, generate an HS256 `site_cookie`, and use it against `/v1.0/devices/status` or proxied device routes.

### Key Data Flow

```text
DeviceClient (HTTP :8080) <-> devices (PPPoE status / hardware status / config upload)
SrunClient   (HTTP)       <-> srun-auto-dial (random MAC login/logout)
MongoStore                <-> MongoDB (pppoe_status + hardware_status + relogin_events)
NotifyMessage channel      -> Telegram sender and command handlers
Next.js dashboard          -> MongoDB read APIs + /manage/:deviceIp device reverse proxy
```

### Module Layout

- `src/api/` - HTTP clients: `DeviceClient`, `SrunClient`, and request/response structs in `types.rs`.
- `src/config.rs` - TOML config deserialization and defaults for monitor, MongoDB, dry mode, and per-device `userinfo_path`.
- `src/crypto.rs` - AES/RSA encryption and request signing for device config upload.
- `src/db/` - MongoDB storage, document schemas, indexes, and inserts.
- `src/monitor/` - poller, scheduler, and relogin workflows.
- `src/notify/events.rs` - cross-module notification event enum.
- `src/notify/messages.rs` - Telegram HTML message formatting.
- `src/notify/telegram/` - bot state, commands, and sender loop.
- `src/error.rs` - `OtMonError` and the project-wide `Result` alias.

### Web Dashboard (`web/`)

The dashboard uses Bun, Next.js App Router, TypeScript, Tailwind CSS, SWR, and Recharts. `next.config.ts` enables standalone output for the Docker image.

- `web/src/app/api/devices/route.ts` - latest distinct devices from `pppoe_status`.
- `web/src/app/api/speed/route.ts` - time-bucketed upload/download speed aggregation.
- `web/src/app/api/yesterday-total/route.ts` - yesterday traffic estimate from sampled speeds.
- `web/src/app/api/hardware/route.ts` - CPU, memory, aggregate disk, and IO aggregation.
- `web/src/app/api/disks/route.ts` - per-disk capacity and IO series.
- `web/src/app/manage/[deviceIp]/[[...path]]/route.ts` - reverse proxy to any device UI; the target only has to be a routable IPv4 address plus port, not a monitored device.
- `web/src/proxy.ts` - enforces web authentication, exempts internal-network clients, and rewrites relative assets back into the managed device route.
- `web/src/hooks/use-dashboard-data.ts` - SWR data loading and refresh cadence.
- `web/src/components/Dashboard.tsx` - main dashboard controls, stats, charts, and manage link.
- `web/src/components/charts/` - speed, usage, and disk chart components.
- `web/src/lib/mongodb.ts` - HMR-safe MongoDB client singleton.
- `web/src/lib/device-auth.ts` - server-only device target validation and `site_cookie` generation.
- `web/src/lib/device-target.ts` - IPv4 and port validation for `/manage/:deviceIp` and the `device` query parameter.
- `web/src/lib/ipv4.ts` - IPv4 address and CIDR parsing shared by the target and network checks.
- `web/src/lib/trusted-network.ts` - fail-closed check for the four LAN networks that may skip login, plus its trusted-proxy configuration.

## Configuration

Copy `config.example.toml` to `config.toml`. Sections are `[monitor]`, `[srun]`, `[mongodb]`, `[telegram]`, and `[[devices]]`. `config.toml` is gitignored.

Key daemon options:

- `monitor.poll_interval_secs` - poll interval in seconds, default `60`.
- `monitor.daily_relogin_time` - optional `HH:MM`; omit to disable daily full relogin.
- `monitor.disconnect_threshold` - consecutive disconnect polls before relogin, default `1`.
- `devices[].dry` - monitor-only when `true`.
- `devices[].userinfo_path` - optional credentials JSON path forwarded to srun-auto-dial `/api/login/random`; do not mix provider-specific files.

Web environment:

- `MONGODB_URI` - MongoDB connection string, default `mongodb://localhost:27017`.
- `MONGODB_DATABASE` - database name, default `ot_mon`.
- `WEB_AUTH_USERNAME`, `WEB_AUTH_PASSWORD`, `WEB_AUTH_SECRET` - required together in production; leaving all three unset only disables authentication in local development.
- `WEB_AUTH_SESSION_TTL_SECONDS` - browser session lifetime, default `43200`.
- `WEB_AUTH_LAN_BYPASS` - `on` (default) or `off`; `off` makes the four internal networks log in like everyone else.
- `WEB_AUTH_TRUSTED_PROXIES` - extra reverse-proxy IPv4 addresses or CIDRs allowed to report the client address, on top of `127.0.0.0/8`.

Use `web/.env.local.example` for local dashboard configuration.

## CI/CD

GitHub Actions runs Rust check/lint/format, daemon Docker build, web lint/typecheck/build, and web Docker build. GitHub image names are `ghcr.io/<owner>/<repo>` for the daemon and `ghcr.io/<owner>/<repo>-web` for the dashboard.

GitLab CI runs Rust and web quality gates, builds `CI_REGISTRY_IMAGE/daemon` and `CI_REGISTRY_IMAGE/web`, and has a manual deploy job that writes `config.toml` from `OT_MON_CONFIG_FILE` and `.env` from Mongo/Web variables before running Docker Compose.

Required GitLab deployment variables:

- `OT_MON_CONFIG_FILE` (File): full daemon TOML config.
- `MONGODB_URI`: MongoDB URI exposed to the web container.
- `MONGODB_DATABASE`: optional database name, default `ot_mon`.
- `WEB_PORT`: optional host port, default `3000`.

## Rust Edition

The crate uses Rust edition 2024. Use a recent stable or nightly toolchain; the Dockerfile currently builds with `rust:1.89-bookworm`.
