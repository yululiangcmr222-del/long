# Repository architecture

This document describes current code ownership and import boundaries.

```text
apps/
  web/       React/Vite browser client; output in apps/web/dist during build
  cli/       terminal entrypoint and CLI presentation
  server/    standalone HTTP service entrypoint
  desktop/   Electron shell, separate desktop host entrypoint, packaging and platform assets
packages/
  ai/ agent-core/ agent-runtime/ coding-agent/   reusable agent primitives
  shared/    cross-platform locale, history pagination and presentation helpers
  host/      product host: HTTP API, sessions, persistence, tools, integrations
examples/    only runnable SDK/API samples (ai, agent, demo, live)
test/        cross-workspace behavioral and integration tests
scripts/     build, browser checks and release tooling
```

## Dependency direction

```text
apps/web ───────────────→ @long/shared
apps/cli ───────────────→ @long/host ─→ @long/shared + agent packages
apps/server ────────────→ @long/host
apps/desktop ───────────→ @long/host + @long/shared
@long/host ─────────────→ agent packages + @long/shared
agent packages ─────────→ lower-level agent packages only
```

Applications may consume package public exports; packages must not depend on application source. `examples/` is for demonstrations, not production modules. Shared browser-only behavior remains in `apps/web`; `@long/shared` must not depend on DOM APIs. Existing package internals are being moved without intended behavior changes; large host modules can be decomposed separately after this structural migration.

The desktop Electron main process only owns the window and native lifecycle. It forks `apps/desktop/host.mjs` using Electron's Node mode; that child owns `createChatServer()`, the data-directory lock, and the token-authenticated loopback endpoint. Main and host exchange only start/ready/shutdown/error IPC messages. The renderer still uses the web UI over HTTP.

## Build and validation

The root npm workspace orchestrates independent package builds. `npm run build` builds shared and agent packages, the host, then the web UI. Electron bundling is run from `apps/desktop`; portable release packaging uses built host/shared output. Run `npm run check` and `git diff --check` after changes. Node >=22.18, ESM and TypeScript.
