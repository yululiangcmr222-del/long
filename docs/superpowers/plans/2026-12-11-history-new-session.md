# History workspace new-session flow

Approved design: new work in an existing directory is independent from continuing its historical owner. Keep original sessions and IDs intact. Reuse POST /api/workspaces registration, then enter a new draft with the returned owner. No automatic legacy recovery. Missing/unknown directories give an actionable error, not a disabled unexplained menu.

- [x] Regression tests for unavailable history registration, no old-owner mutation, abandoned navigation, failure, duplicate requests.
- [x] Shared entry handler for project menu, top new-session button and keyboard shortcut; preserve existing draft/run navigation semantics.
- [x] Full checks and self-review: 480 tests, 477 pass, 3 skip, no failures; whitespace check passed. Commit and fast-forward follow verification. No live registration of business directories or prompts.

Verified backend registration -> new session -> send -> restart; original history file bytes unchanged and original owner remains unavailable. VM tests cover available/unknown workspace, registration success/failure, duplicate clicks, abandoned navigation. No independent review or browser E2E approval claimed.

Scope: directory picker already registers user-selected paths through the same backend. Existing-session cwd remains fixed. Browser E2E unavailable; VM and backend tests are not browser acceptance.
