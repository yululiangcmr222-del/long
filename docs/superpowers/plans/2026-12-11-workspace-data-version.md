# Workspace data versioning implementation plan

## Approved design
Scope: workspaces.json only. Legacy arrays are version 0; version 1 is an envelope {schemaVersion:1, workspaces:[], migration?:{fromVersion:0, backup:string}}. Session files never change. Reject future versions before writing. Trust existing legacy active paths after existing recovery validation, but do not automatically revive explicit retiredId or hiddenId records. Old releases already persisted some ambiguous records as retiredId; these remain manual rather than risking revival of deleted checkouts.

Before modifying registry or Git markers, save exact original index to a unique sibling backup. Build migration in memory and atomically commit envelope only at the end. A failed commit leaves v0 and permits retry. Backup covers index; migration may create additive Git identity markers, which are not deleted on retry/rollback. Reuse markers safely on retry. Missing/conflicting records remain unavailable. Version 1 never performs legacy adoption again.

## Tasks
- [x] Add failing tests: auto migrate legacy active Git root; keep explicit retirement; original bytes backed up; restart preserves ID; reject future version untouched.
- [x] Implement version reader, backup and startup migration, atomic envelope persistence.
- [x] Update legacy expectation/format tests and test failed write retry and strict v1 behavior.
- [x] Run full check and self-review diff; document restore steps and limitations. 472 tests: 469 passed, 3 skipped, 0 failed. No independent reviewer or live service restart. Verified failed final commit retry and missing-marker rejection in v1. Commit and fast-forward main after this check.

## Follow-up review corrections

- [x] Persist `migrationPending:true` on failed legacy adoption records; startup retries only that explicit set, not ordinary retired IDs. This is an additive optional v1 field: older v1 readers keep such records retired, not executable.
- [x] Migration candidates without recorded project metadata may derive project ownership using Git context for their original execution subdirectory. Explicit manual recovery retains its stricter rule. Recorded project conflicts are still rejected on every retry.
- [x] Cover transient failure then restart, original subdirectory path/ID preservation, unchanged backup reference, and existing explicitly retired directory not reactivated.

Pending attempts reuse full validation, including conflicts; unsuccessful attempts remain read-only. A pending flag does not override identity checks. Already-written ambiguous retired records without this flag are not inferred to be migration candidates. Missing non-Git directories and unknown owners are not automatically adopted by this mechanism.

## Recovery
Stop service first; preserve current index; copy migration.backup over workspaces.json to restore v0 registry. Session files are unaffected. Old code may not understand v1; restore backup before downgrade. A restored v0 will migrate again under new code. This is not automatic deletion of newly created markers or rollback of later user changes.
