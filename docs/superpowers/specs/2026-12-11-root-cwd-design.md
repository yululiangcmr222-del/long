# Root workspace ownership and optional execution cwd

## Approved direction
Ordinary projects work without checkout-marker verification or recovery confirmations. A project is identified by its registered root; a session has an execution cwd, defaulting to that root. Explicit linked worktrees keep their own cwd. Branch is display state, not identity. Trust a saved path even if it was recreated; this is an intentional change from marker-based protection, not equivalent security.

## Compatibility contract
Preserve all historical session IDs and messages. Do not rewrite historical session JSON just to group it under a root. Resolve old workspace IDs through persisted aliases that retain their original execution path. New sessions record root owner and explicit cwd. Unknown owner/path remains read-only; never fall back to the currently selected project. Explicitly hidden project metadata stays hidden. Missing execution directories stay readable but not executable; no implicit root fallback. A previously recorded path becoming available can be used under the new path-trust policy.

## Data version 2
Use a versioned registry separating project roots from historical ID-to-cwd aliases. Back up exact v0/v1 index before mutation. Preserve old IDs and paths, including generations. Multiple historical IDs for the same directory resolve to one execution location; they do not create parallel execution locks. Reject unsupported versions without writes. Atomic final commit; retry after failure. Keep raw migration provenance so downgrade recovery is possible. No session-wide rewrite or marker creation during migration.

## Execution and UI
One resolver returns project root and actual cwd for both old and new sessions. Tools, system prompt, context budget, file mentions and availability checks must use that resolved execution path consistently. Locks and blocked-run safety must key by canonical execution path rather than only owner ID. Project-root grouping and directory selection are presentation; opening an existing session never changes its cwd. Sidebar new-session defaults to root; explicit checkout selection creates a draft at that checkout. Existing-session branch changes do not change ownership.

Remove ordinary restore/generation UI paths once v2 is active. Keep checkout verification only where useful for explicit destructive worktree operations, independent of normal chat availability. Missing/unknown directories get actionable errors; history remains accessible.

## Acceptance
Fresh install; v0 and v1 upgrades; multiple old IDs at same path; linked checkout and subdirectory; missing directory; detached HEAD; absent marker; hidden roots; malformed/future schema; interrupted migration; active/blocked run locks; frontend delayed requests/drafts; new chat/send/old chat/send/restart.

No live business data changes, worktree checkout/deletion, automatic prompts or service restart during implementation. Isolated development at long-workspace-recovery. No independent review/browser E2E claims without actual tools/evidence.
