# Repository architecture

This document describes current code ownership and import boundaries.

```text
apps/
  web/       React/Vite browser client; output in apps/web/dist during build
  cli/       terminal entrypoint and CLI presentation
  server/    resident local daemon entrypoint and manifest/token lifecycle
  desktop/   Electron client shell, packaging and platform assets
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

`apps/server/src/main.ts` is the single resident Long daemon for a data directory. It owns `createChatServer()`, the data-directory lock, and the token-authenticated loopback endpoint. After binding, it atomically publishes `daemon.json` under the data directory with the actual port, PID and a per-start token. The standalone server, CLI and desktop all discover that daemon through this manifest; `ensureLocalDaemon()` starts a detached one only when no healthy instance exists. CLI and ACP clients attach with the manifest token. A browser loaded directly from the loopback origin is accepted only for same-origin, non-cross-site requests.

The Electron main process is only a client window and native lifecycle owner: it ensures the daemon is running, then loads the existing web UI from its loopback origin with the manifest token. Closing the desktop window does not stop the daemon or its running tasks. `npm run chat` runs the daemon in the foreground, while a daemon auto-started by the CLI or desktop stays detached until `npm run daemon:stop` (or an explicit shutdown signal).

## Build and validation

The root npm workspace orchestrates independent package builds. `npm run build` builds shared and agent packages, the host, then the web UI. Electron bundling is run from `apps/desktop`; portable release packaging uses built host/shared output. Run `npm run check` and `git diff --check` after changes. Node >=22.18, ESM and TypeScript.
