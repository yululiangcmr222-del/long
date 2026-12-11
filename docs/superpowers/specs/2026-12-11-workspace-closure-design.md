# Workspace recovery closure

Approved in conversation: optimize the complete workspace → recovery → execution → presentation flow, review it, then compare with installed Pi Web.

## Approach
Keep Long's registry/check-out identity protection and original session IDs. Unify frontend refresh ordering and backend recovery eligibility. A wholesale rewrite or replacing identity with paths risks historical bindings and is out of scope.

## Requirements
- Backend distinguishes recoverable legacy identities from conflicts, missing paths and unregistered owners; recovery revalidates eligibility.
- Old polling responses cannot overwrite recovery results. Availability, composer and labels update together without resetting active runs or drafts.
- Git context supports arbitrary repository subdirectories and detached HEAD; displayed execution path never changes to the project root.
- Unregistered session owners are visible as read-only history, without invented paths or automatic migration.
- Preserve existing bindings; absent IDs use explicit owning root metadata only.
- No business checkout, worktree deletion, live data migration or service restart.
- Run focused regressions and full checks, review all changes, deploy to main only after verification. Document limitations and Pi Web comparison using installed source/document evidence.
