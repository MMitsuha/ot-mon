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
# Set WEB_API_TOKEN in .env.local before starting. Generate it with openssl rand -hex 32.
bun run dev --hostname 127.0.0.1   # http://localhost:3000
bun run lint
bunx tsc --noEmit
bun run build

# Containers
docker build -t ot-mon .
docker build -t ot-mon-web ./web
docker compose up -d --build   # self-contained stack: daemon + web + a bundled MongoDB service
```

The daemon needs MongoDB, target device API access, srun-auto-dial, and Telegram credentials. The web dashboard needs MongoDB read access and, for `/manage/:deviceIp`, network access to the target port (default `8080`). The checked-in `docker-compose.yml` is self-contained: it starts the stack's only MongoDB, a `mongo:7` service (named volume `mongo-data`, published on `127.0.0.1:27017` for local development and host tooling), and pins both containers to it with fixed `MONGODB_URI`/`MONGODB_DATABASE` environment variables. There is no external-MongoDB option.

## Architecture

ot-mon is a PPPoE multi-dial monitoring daemon plus an operational dashboard. The daemon watches network devices for disconnected lines, automatically re-dials them through srun-auto-dial, persists time-series status to MongoDB, and sends notifications through Telegram.

`src/main.rs` builds one shared `AppContext` (`src/context.rs`: config, `DeviceClient`, `SrunClient`, `MongoStore`, and the `ReloginCooldown`), replaces the `devices` collection with the configured devices and their `dry`/`disable` flags (`MongoStore::sync_devices`), and runs three concurrent Tokio tasks. A device with `disable = true` is left out of all of them: it is never polled, relogged, or queried, and only listed as disabled.

1. **Poller** (`src/monitor/poller.rs`) polls each `Config::monitored_devices()` device's PPPoE and hardware status and writes `pppoe_status` and `hardware_status`. A per-device `DeviceState` tracks consecutive disconnects per line key and the unreachable/recovered transitions, so device alerts are edge-triggered. Lines that reach the configured threshold are relogged with `ReloginScope::Selected`. While the device is in relogin cooldown, a line is instead alerted once, on the poll that takes it to the threshold, and not relogged; its streak carries on, so the first poll after the cooldown relogins the lines still down. A connected line whose reported `upspeed` stays below `monitor.dead_line_upspeed_bytes_per_sec` for `monitor.dead_line_low_speed_secs` is then checked by the outbound probe (`src/api/probe.rs`), which SSHes into the device and curls public-IP echo services bound to that line's interface. Only a line that cannot obtain a public IP joins the relogin candidates; a low-speed line that still has a public IP is left alone. Probes are spaced at least one slow window apart per device, and a failed probe never relogs anything.
2. **Daily Scheduler** (`src/monitor/scheduler.rs`) uses `tokio-cron-scheduler` to run `relogin_fleet` with `ReloginScope::All` at `monitor.daily_relogin_time`. If that field is omitted, the scheduler waits for cancellation and does no work. Devices with `dry = true` or `disable = true` are skipped, and a device in relogin cooldown shows up in the summary as skipped.
3. **Telegram Bot** (`src/notify/telegram/`) handles `/status`, `/relogin [device]`, and `/reloginall [device]`, and delivers `NotifyMessage` events from the `Notifier` channel through the chat feed (`feed.rs`), which keeps one live message per incident: it renders each event with `notify::messages::render` and edits the incident's open message in place — a disconnect alert becomes its relogin summary (or 🟢 when the lines reconnected before the relogin ran), an outage alert becomes the recovery, the daily report replaces its own start message, and a command's start message becomes its result, which the command handler emits as `ManualReloginComplete`. A device's latest failed relogin message stays as its unresolved failure until the device next succeeds or recovers, and a daily report that was not a full success stays until one fully succeeds; both are then deleted, and an edit Telegram rejects (a message the operator deleted) falls back to a new message. Which messages are open is tracked in memory only, like the relogin cooldown. `/status` lists disabled devices without querying them and shows the cooldown left on paused devices, and the relogin commands refuse a disabled device by name. On startup it publishes those commands as the configured chat's command menu (`setMyCommands` scoped to `telegram.chat_id`), retrying in the background until Telegram accepts it. Commands are answered by `serve_commands`, which rebuilds the teloxide dispatcher every 30 s while Telegram is unreachable or rejects the token; it calls `Dispatcher::try_dispatch_with_listener`, because `Dispatcher::dispatch` panics when its startup `getMe` fails.

### Relogin Flow (`src/monitor/relogin.rs`)

`relogin_device` runs one workflow for every caller and refuses `disable` and `dry` devices before contacting anything; `relogin_fleet` runs it for each `Config::relogin_devices()` device, i.e. neither dry nor disabled. A `ReloginScope` picks the lines to replace:

- `Disconnected`: offline lines with non-empty MAC addresses (`DialStatus::needs_relogin`). Used by `/relogin`, which also probes connected lines currently below the speed threshold and adds those without a public IP.
- `Selected`: the lines the poller selected — offline lines over their threshold, plus connected lines the outbound probe confirmed have no public IP. The scope also carries that confirmed set, so a line that reconnects before the relogin is skipped.
- `All`: every line on the device. Used by the daily schedule and `/reloginall`.

Lines that receive a new MAC are uploaded as minimal entries; all other lines are uploaded as full entries to preserve existing config. The workflow calls `SrunClient::login_random_until_success`, forwarding `devices[].userinfo_path` to srun-auto-dial when configured, encrypts the network-line payload with `crypto::encrypt_request`, uploads it through `DeviceClient::set_network_config`, and writes `ReloginEventDoc` records to MongoDB. The whole read/login/upload sequence holds the srun client's relogin workflow lock. A failed relogin records a `ReloginError` naming the step that failed and keeping the underlying `OtMonError`.

### Relogin Cooldown (`src/monitor/cooldown.rs`)

`ReloginCooldown` keeps, per device IP and in memory only, the start times of recent automatic relogins (`ReloginTrigger::AutoDisconnect` and `DailySchedule`, see `ReloginTrigger::is_automatic`). Under the workflow lock, `relogin_device` refuses an automatic relogin of a paused device with `ReloginError::CoolingDown`, before contacting anything, and counts every automatic relogin that goes on to log in, whether it then succeeds or not. The one that reaches `monitor.relogin_limit` within `relogin_window_secs` still runs, pauses the device for `relogin_cooldown_secs`, and sets `ReloginSummary::started_cooldown`, which its Telegram summary announces; the count then starts over. Manual relogins neither count nor wait. Without `relogin_limit` no device is ever paused, and a restart clears every cooldown.

### Crypto (`src/crypto.rs`)

Implements the target device API's encryption protocol:

- AES-256-CBC with CryptoJS-compatible OpenSSL format (`Salted__` + salt + ciphertext), deriving the key with `EVP_BytesToKey` and MD5.
- RSA-OAEP with SHA-1 to encrypt the random AES passphrase.
- MD5 signature over sorted parameters with a static signing key.
- Hardcoded RSA public key and signing key are specific to the target device firmware.

### Device Authentication

Rust hardware status authentication lives in `src/api/device.rs`. The web device-management proxy uses `web/src/lib/device-auth.ts`. Both fetch `/v1.0/login_info`, derive `esn = MD5(SN)[:8]`, generate an HS256 `site_cookie`, and use it against `/v1.0/devices/status` or proxied device routes.

### Logging

Daemon logs mirror the Telegram messages: each `tracing` message starts with a status emoji matched to its level (ℹ️ lifecycle, 🔄 operation starting, ✅ success, 🟢 recovery, ⚠️ degraded or skipped, 🔴 device or line fault, ❌ failure) followed by the Telegram wording for the same event, with variable data in structured fields. A finished relogin logs `ReloginSummary::status_icon()`, the same icon its Telegram summary shows, at the matching level. Errors stay structured until they are rendered: logs print their technical `Display` text, while `notify::messages` phrases them for Telegram (cause in Chinese, codes in `<code>`).

### Key Data Flow

```text
DeviceClient (HTTP :8080) <-> devices (PPPoE status / hardware status / config upload)
OutboundProbe (SSH)       -> devices (curl per line interface -> public IP echo services)
SrunClient   (HTTP)       <-> srun-auto-dial (random MAC login/logout)
MongoStore                <-> MongoDB (devices + pppoe_status + hardware_status + relogin_events)
NotifyMessage channel      -> Telegram chat feed (one live message per incident)
Next.js dashboard          -> MongoDB read APIs + /manage/:deviceIp device reverse proxy
```

### Module Layout

- `src/api/` - `DeviceClient`, `SrunClient`, the SSH `OutboundProbe` for per-line public-IP checks, and request/response structs in `types.rs`.
- `src/config.rs` - TOML config deserialization, per-section validation, defaults for monitor, MongoDB, the per-device `dry`/`disable` flags, and `userinfo_path`, plus the `monitored_devices()` and `relogin_devices()` filters.
- `src/context.rs` - `AppContext`, the config, clients, and relogin cooldown shared by all tasks.
- `src/crypto.rs` - AES/RSA encryption and request signing for device config upload.
- `src/db/` - MongoDB storage, document schemas and their constructors, indexes, and inserts.
- `src/monitor/` - poller, scheduler, relogin workflows, and the per-device relogin cooldown.
- `src/notify/events.rs` - cross-module notification events and the best-effort `Notifier` sender.
- `src/notify/messages.rs` - Telegram HTML rendering for notifications, relogin summaries, and `/status`, including the operator-facing wording for errors.
- `src/notify/telegram/` - bot state, commands, and the chat feed that keeps one live message per incident.
- `src/error.rs` - `OtMonError` and the project-wide `Result` alias.
- `src/test_support.rs` - test-only HTTP fixture server plus fake device and srun-auto-dial APIs for workflow tests.

### Web Dashboard (`web/`)

The dashboard uses Bun, Next.js App Router, TypeScript, SWR, and plain CSS, with no CSS framework or chart library. It follows the "Classical" design system: its tokens (light and dark), base styles, and shared component classes (`.btn`, `.input`, `.seg`, `.tag`, `.table`) live in `web/src/app/globals.css`, and each component styles its own layout in a CSS Module. Numbers that stand on their own (readings, serials, MAC addresses) use `--font-figures` (EB Garamond), and those set at about 11px (chart labels, device IPs) use `--font-figures-small` (Newsreader), whose optical sizes keep them sturdy. Both have lining figures, which keep to cap height; Cormorant's default figures are old-style, so the page turns on `lining-nums`. `next.config.ts` enables standalone output for the Docker image.

Motion is a token-driven garnish, never information: `--ease-out` and the `--motion-*` durations in `globals.css` set a staggered rise on first load, an ink wipe on the charts, figure and meter changes, and the dialog's fade; the theme toggle cross-fades through a view transition (`web/src/lib/motion.ts`). Components animate opacity and a few pixels of transform only, never layout, and `prefers-reduced-motion: reduce` turns all of it off.

- `web/src/app/api/devices/route.ts` - every device in `pppoe_status` or the daemon's `devices` collection, with its name and `dry`/`disable` flags; the configured entry wins over the latest sample, so disabled devices, which write no status, are listed too. The dashboard marks them disabled, opens on a monitored device by default, and offers no Manage link for them.
- `web/src/lib/all-devices.ts` - the `all` sentinel and label for the dashboard's fleet view. The speed, hardware, disk, yesterday, and event routes accept `?device=all`; `parseDeviceTarget` still rejects it, so the manage proxy cannot use it.
- `web/src/app/api/speed/route.ts` - time-bucketed upload/download speed aggregation; `device=all` adds up each device's own bucket value (mean speeds, latest line counts).
- `web/src/app/api/yesterday-total/route.ts` - yesterday traffic estimate from sampled speeds; `device=all` returns the fleet's total traffic.
- `web/src/app/api/hardware/route.ts` - CPU, memory, aggregate disk, and IO aggregation; `device=all` adds up every device's own bucket value, including the CPU and IO utilization percentages, which can exceed 100.
- `web/src/app/api/disks/route.ts` - per-disk capacity and IO series; `device=all` returns one `All disks` series that adds up every device's disk field, including waits and utilization.
- `web/src/app/api/relogin-events/route.ts` - a device's `relogin_events` in the selected range, newest first, capped at 1000 with a `truncated` flag. With `device=all` it first reads the device list and only returns events for those devices, naming each one.
- `web/src/lib/pipelines.ts` - the MongoDB aggregation pipelines behind those routes, including their fleet-total variants, built from `mongo-aggregation.ts` expression helpers; route handlers only parse the query and run them. The daemon polls devices one after another and a round can outlast a bucket, so a device with no sample in a fleet bucket counts with its latest bucket from the previous `FLEET_LOOKBACK_MS` (five minutes); carried values never make a bucket on their own.
- `web/src/lib/time-range.ts` - dashboard time ranges, their `?range=` values, and the hours-to-bucket mapping shared by the API and the charts.
- `web/src/app/manage/[deviceIp]/[[...path]]/route.ts` - reverse proxy to a routable IPv4 address with an optional port (default `8080`). The target can be outside the monitored fleet. Neither `dry` nor `disable` blocks direct access to a valid target. The dashboard hides the Manage link for disabled devices.
- `web/src/proxy.ts` - checks LAN access before requiring a Web token or session and rewrites relative assets back into the managed device route.
- `web/src/app/layout.tsx` - loads Cormorant Garamond (headings), Lora (text), EB Garamond (figures), and Newsreader (small figures) through `next/font` and runs `web/src/lib/theme.ts`'s inline script, which applies the stored or system light/dark theme before the first paint.
- `web/src/app/page.tsx` - passes `?device=`, `?range=`, whether a session cookie exists, and the device list to `Dashboard`, which keeps the URL in sync with `history.replaceState`. The list (waited for up to a second, else left to the browser) lets the first render and the page title show the device's name instead of its IP. `?device=all` selects the fleet view and titles it `All devices`.
- `web/src/hooks/use-dashboard-data.ts` - SWR loading and refresh cadence. Every response is a snapshot of the query it answers and its fetch time, and charts end at the fetch time. While another device or range loads, sections hold the previous snapshot and change together once all of the new one has arrived; they dim only if that takes longer than `--wait-delay` (500 ms), and the header keeps its line status while only the range changes. A 401 sends the browser to `/auth`.
- `web/src/components/Dashboard.tsx` - derives the figures and chart models and composes `TopNav`, `DeviceHeader`, `StatFigures`, `SpeedSection` (its fullscreen view is a native modal `<dialog>`), `UsageSections`, `DisksSection`, and `EventsSection`; the `ALL_DEVICES` selection renders their fleet totals. CPU totals can exceed 100%, so that chart drops its fixed scale for the fleet view.
- `web/src/components/TimeChart.tsx` - the SVG time chart with average lines, hatched sampling gaps, a crosshair tooltip, and arrow-key reading. Its model comes from `web/src/lib/chart.ts`: pure, tested code that positions samples by time, finds gaps, and rounds the scale.
- `web/src/lib/disk-charts.ts` - the disk series grouped by unit: throughput (read, write), latency (r/w await, svctm), and utilization (used space, util), each listed gold, ink, then blue. Every unit gets a chart of its own instead of a second axis, and only while one of its series is shown; the Disks section toggles a series for all disks at once, starting with read and write.
- `web/src/lib/speed-unit.ts` - the unit network speeds are read in: bytes (`MB/s`, counted in 1024s, the default) or bits (`Mbps`, counted in 1000s, as line rates are quoted, so 1 Mbps is 125,000 bytes/s). The Speed section's switch, also in its fullscreen view, changes the Download and Upload figures and the speed chart's scale and labels; the samples stay in bytes/s, and disk throughput and traffic totals stay in bytes. `web/src/hooks/use-speed-unit.ts` keeps the choice in `localStorage`, like the theme, and follows a change made in another tab; the server renders the default, and a stored choice takes over on hydration, before any speed has loaded.
- `web/src/lib/mongodb.ts` - HMR-safe MongoDB client singleton, the collection names (`devices`, `pppoe_status`, `hardware_status`, `relogin_events`), and a typed `aggregate` helper. It is server-only, so pipelines that reach another collection take its name as a parameter.
- `web/src/lib/device-auth.ts` - server-only device target validation and `site_cookie` generation.
- `web/src/lib/device-target.ts` - IPv4 and port validation for `/manage/:deviceIp`; the dashboard's `device=all` is handled before this check, so it never reaches the manage proxy.
- `web/src/lib/ipv4.ts` - IPv4 address and CIDR parsing shared by the target and network checks.
- `web/src/lib/trusted-network.ts` - checks the client IP and proxy chain against the four fixed LAN networks and configured proxy hops.
- `web/src/instrumentation.ts` registers the Node HTTP hook in `web/src/lib/client-address.ts` to check the socket peer before accepting a forwarded client address.
- `web/src/lib/web-auth.ts` - Web token validation and browser sessions. Keep this separate from device authentication and the Rust daemon's Telegram chat authorization.

### Web access rules

Clients verified as coming from `192.168.0.0/24`, `192.168.1.0/24`, `192.168.5.0/24` or `192.168.201.0/24` have full access without credentials even if the server token is missing or invalid. Authenticated non-LAN clients have the same permissions across the dashboard, APIs and `/manage/*`, including writes. There are no roles or MFA.

All other sources, including localhost, Cloudflare Tunnel and unknown client IPs, require a token or a valid session. With a valid server token, redirect unauthenticated browser page requests to `/auth` and return `401` for unauthenticated protected API requests and writes. A missing or invalid server token returns `503` for protected non-LAN requests. Development follows the same rules.

The browser login form has a single token field. Scripts send `Authorization: Bearer <token>`. Logout clears only the current browser's session cookie. To invalidate the old token and all existing sessions, rotate `WEB_API_TOKEN` and reload it on every Web instance.

Require HTTPS for remote access. Keep the original `Host` and client-facing protocol at the ingress, overwrite `X-Forwarded-For` with the verified client IP, and preserve external tunnel markers. Include the immediate proxy's address as seen by Node in `WEB_AUTH_TRUSTED_PROXIES`. Docker bridge gateways and Kubernetes Ingress hops can obscure the client IP. See [deployment guidance](docs/deployment.md) for both paths.

## Configuration

Copy `config.example.toml` to `config.toml`. Sections are `[monitor]`, `[srun]`, `[telegram]`, and `[[devices]]`. `config.toml` is gitignored. The MongoDB connection is not a config item: the daemon defaults to `mongodb://localhost:27017` / `ot_mon`, and `MONGODB_URI`/`MONGODB_DATABASE` override them (empty values count as unset); the Compose stack sets fixed values pointing at its bundled service.

Key daemon options:

- `monitor.poll_interval_secs` - poll interval in seconds, default `60`.
- `monitor.daily_relogin_time` - optional `HH:MM`; omit to disable daily full relogin.
- `monitor.disconnect_threshold` - consecutive disconnect polls before relogin, default `1`.
- `monitor.dead_line_upspeed_bytes_per_sec` - connected lines below this real-time upstream speed (bytes/s) start the slow-speed timer; `0` disables the check. Default `10240`.
- `monitor.dead_line_low_speed_secs` - how long a line must stay slow before the SSH public-IP probe, and the minimum gap between probes of one device. Default `600`.
- `monitor.probe.*` - SSH credentials, port, echo services, and timeout for the outbound probe; disabled unless `enabled = true`.
- `monitor.relogin_limit` - optional; automatic relogins of one device allowed within `monitor.relogin_window_secs` (default `3600`) before its automatic relogins pause for `monitor.relogin_cooldown_secs` (default `3600`). Omit to never pause.
- `devices[].dry` - monitor-only when `true`.
- `devices[].disable` - when `true`, never polled or relogged, automatically or by command; Telegram and the dashboard show it as disabled. Takes precedence over `dry`.
- `devices[].userinfo_path` - optional credentials JSON path forwarded to srun-auto-dial `/api/login/random`; do not mix provider-specific files.

Web environment:

- `MONGODB_URI` - MongoDB connection string, default `mongodb://localhost:27017`.
- `MONGODB_DATABASE` - database name, default `ot_mon`.
- `WEB_API_TOKEN` - shared Web credential, optional for LAN-only access. Use `openssl rand -hex 32`. Require 32–4096 ASCII characters in Bearer `b64token` syntax (letters, digits, `-._~+/` and optional trailing `=`). Reject whitespace and placeholders such as `replace-with-*`.
- `WEB_AUTH_SESSION_TTL_SECONDS` - optional browser session lifetime in whole seconds, `300`–`604800`, default `43200` (12 hours).
- `WEB_AUTH_TRUSTED_PROXIES` - optional comma-separated list of up to 16 proxy IPv4 addresses or CIDRs. A custom list replaces the default `127.0.0.0/8`. It does not expand the LAN ranges.

Use `web/.env.local.example` for local dashboard configuration and sign in at `http://localhost:3000` with the development token. Compose reads the repository root `.env`. When upgrading, remove the old username, password, signing secret and LAN switch. A previous `off` setting no longer forces LAN clients to sign in.

## CI/CD

GitHub Actions and GitLab CI run the same gates on the same Rust toolchain. The daemon gate runs `cargo fmt --all -- --check`, `cargo clippy --all-targets --locked -- -D warnings`, and `cargo test --all-targets --locked`; the dashboard gate runs `bun run test`, `bun run lint`, `bunx tsc --noEmit`, and `bun run build`. Images are built only after both gates pass. The toolchain is Rust 1.89, set by `RUST_VERSION` in both CI files and by the Dockerfile's `FROM` line; change all three together.

GitHub Actions builds both images on pull requests without pushing them, and on pushes to the default branch publishes `ghcr.io/<owner>/<repo>` (daemon) and `ghcr.io/<owner>/<repo>-web` (dashboard), tagged with the commit SHA and `latest`.

GitLab CI publishes `CI_REGISTRY_IMAGE/daemon` and `CI_REGISTRY_IMAGE/web` from the default branch and tags. The production job uses `k8s/deploy.sh` to deploy to Kubernetes. It reads the daemon TOML from the `OT_MON_CONFIG_FILE` file variable and supplies the Web authentication settings through a Kubernetes Secret. For non-LAN access, set `WEB_API_TOKEN` as a protected, masked GitLab variable scoped to production. See [deployment variables and migration](docs/deployment.md).

## Rust Edition

The crate uses Rust edition 2024. CI and the Docker image build with Rust 1.89 (`rust:1.89-bookworm`); newer stable toolchains work locally, but the code must keep building on 1.89.
