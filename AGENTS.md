# Repository Guidelines

## Project Structure & Module Organization
`src/main.rs` wires the Rust daemon together and starts the long-running tasks: the poller, daily scheduler, and Telegram bot. Keep daemon code in the existing modules by responsibility: `src/api/` for HTTP clients and request/response types, `src/monitor/` for polling, relogin, and scheduling workflows, `src/db/` for MongoDB access and `*Doc` models, and `src/notify/` for Telegram delivery, command handling, notification events, and message formatting. Shared infrastructure lives in `src/config.rs`, `src/context.rs` (the `AppContext` every task receives), `src/crypto.rs`, and `src/error.rs`.

`web/` contains the Bun + Next.js dashboard. Keep route handlers under `web/src/app/api/`, the device management reverse proxy under `web/src/app/manage/[deviceIp]/[[...path]]/route.ts` plus `web/src/proxy.ts`, shared browser/server utilities under `web/src/lib/` (including `web/src/lib/utils.ts` and MongoDB aggregation pipelines in `web/src/lib/pipelines.ts`), SWR hooks under `web/src/hooks/`, shadcn/ui primitives under `web/src/components/ui/`, feature components under `web/src/components/`, and Tailwind CSS v4 theme tokens and base styles in `web/src/app/globals.css`.

CI exists in both `.github/workflows/ci.yml` and `.gitlab-ci.yml`. Keep both in mind when changing build, lint, Docker, or deployment behavior. Use `config.example.toml` as the daemon template; the real `config.toml` is gitignored. Use `web/.env.local.example` as the dashboard environment template.

## Build, Test, and Development Commands
Use a current Rust toolchain that supports edition 2024. Both CI pipelines and the Docker image build with Rust 1.89, so keep the code compiling there; the version is `RUST_VERSION` in `.gitlab-ci.yml` and `.github/workflows/ci.yml` plus the Dockerfile `FROM` line.

- `cargo check --all-targets` validates the daemon quickly without producing a release binary.
- `cargo test --all-targets` runs module tests.
- `cargo fmt --all -- --check` verifies formatting; run `cargo fmt --all` before committing if it fails.
- `cargo clippy --all-targets -- -D warnings` matches the lint gate and treats warnings as errors.
- `cargo build --release` produces the production daemon binary.
- `cargo run -- config.toml` starts the daemon with an explicit config file.
- `docker build -t ot-mon .` builds the daemon image.
- `cd web && bun install --frozen-lockfile` installs dashboard dependencies.
- `cd web && bun run dev` starts the dashboard at `http://localhost:3000`.
- `cd web && bun run test`, `cd web && bun run lint`, `cd web && bunx tsc --noEmit`, and `cd web && bun run build` match the web CI checks.
- `docker build -t ot-mon-web ./web` builds the dashboard image.
- `docker compose up -d --build` starts the repository Compose stack, which is self-contained: it runs the stack's only MongoDB 7 service (named volume, published on `127.0.0.1:27017` for local development and host tooling). There is no external-MongoDB option.

## Coding Style & Naming Conventions
Follow rustfmt defaults and keep Rust idiomatic: `snake_case` for modules, files, and functions; `PascalCase` for structs and enums. Mirror existing names such as `DeviceClient`, `SrunClient`, `MongoStore`, and `ReloginEventDoc`. Prefer small async functions, explicit error propagation with `?`, and structured `tracing` fields instead of ad hoc string logs. Log messages follow the Telegram notification style: a status emoji that matches the level, then a short Chinese phrase that reuses the Telegram wording for the same event (`🔴 设备不可达`, `🟢 设备已恢复`, `🔄 开始全量重拨...`). Use ℹ️ for lifecycle, 🔄 for an operation starting, ✅ for success, 🟢 for recovery, ⚠️ for degraded or skipped work, 🔴 for a device or line fault, and ❌ for a failure; keep variable data in fields.

For the dashboard, follow the existing Next.js App Router, TypeScript, and SWR patterns, and style UI with Tailwind CSS v4, shadcn/ui (`web/src/components/ui/`), and `lucide-react` on top of the theme tokens in `globals.css`, while keeping custom SVG chart math in `web/src/lib/chart.ts` instead of adding a heavy chart library. Keep server-only MongoDB/device-auth logic out of client components. API routes should return compact JSON DTOs defined in `web/src/lib/types.ts`; UI formatting belongs in `web/src/lib/format.ts` or components.

## Testing Guidelines
The daemon is a binary crate, so its tests live beside the code in `#[cfg(test)]` modules. Add focused unit tests next to the Rust module you change. For behavior that crosses module boundaries, such as polling, relogin, or HTTP client contracts, use `src/test_support.rs`: it provides a fixture HTTP server, fake device and srun-auto-dial APIs, and an `AppContext` wired to them with an unreachable MongoDB. For dashboard changes, prefer type checks and focused component/API validation; add tests if a change introduces non-trivial data shaping or boundary behavior.

Before opening a PR, run `cargo check --all-targets`, `cargo test --all-targets`, `cargo fmt --all -- --check`, `cargo clippy --all-targets -- -D warnings`, `cd web && bun run test`, `cd web && bun run lint`, `cd web && bunx tsc --noEmit`, and `cd web && bun run build` when the relevant area changes. For changes that touch polling, relogin, device management proxying, or notifications, also do a manual smoke test against non-production device, MongoDB, srun-auto-dial, and Telegram endpoints.

## Commit & Pull Request Guidelines
Recent history uses Conventional Commit prefixes such as `feat:`, `fix:`, `docs:`, and `style:`. Keep subjects imperative and specific, for example `fix: handle partial relogin failures in scheduler`. PRs should describe behavior changes, config or schema impacts, deployment impacts, and manual verification steps. Include logs, dashboard screenshots, or Telegram message samples when changing notification formatting, relogin flows, dashboard charts, or the device management proxy. Link the related issue when one exists.

## Security & Configuration Tips
Do not commit real `config.toml`, `.env`, `.env.local`, bot tokens, MongoDB URIs, device IP inventories, PPPoE credentials, `userinfo_path` files, private keys, or device-specific secrets. When daemon configuration changes, update both `config.example.toml` and `README.md`. When dashboard environment variables change, update `web/.env.local.example` and `README.md`. Validate device identifiers accepted by the management proxy and keep proxy/auth code server-side.
