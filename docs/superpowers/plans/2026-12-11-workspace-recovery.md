# Workspace Recovery and Picker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore explicitly confirmed legacy workspace bindings and expose a Pi Web-style checkout picker without rebinding existing conversations.

**Architecture:** Keep SessionStore's workspaceId association and WorkspaceRegistry's checkout identity protection. Add explicit legacy recovery, structured availability reasons, and a persistent project/checkout selector using the existing worktree API. Never execute branch checkout in a conversation's directory as a side effect of selection.

**Tech Stack:** TypeScript, Node.js test runner, existing browser JavaScript and HTML/CSS; no new dependencies.

**Spec:** docs/superpowers/specs/2026-12-11-workspace-recovery-design.md; user-approved Pi Web interaction clarification in conversation.

## Global Constraints
- Preserve session IDs, workspace IDs and messages during confirmed legacy recovery.
- Only smart-ops and 1210gttest have user confirmation for local data recovery.
- Back up the actual service data directory before changing persisted user data.
- Do not weaken checkout verification, delete worktrees, or modify business repository branches.
- Switching selection affects new work only; opening history follows its recorded workspace.

## Review Focus
- Windows path case/separators must not create false identity changes (Task 1/2).
- Missing marker versus mismatched identity must not permit replacement checkout recovery (Task 2).
- A stale picker response must not change the currently opened session (Task 3).
- Draft/image reading and target draft conflicts must preserve user input (Task 3).
- Service restart and failed persistence must not produce false recovery success (Task 2/4).

---

### Task 1: Establish deployment facts and accurate availability
**Files:** Modify examples/chat-store.ts, examples/chat-server.ts, examples/worktrees.ts; test test/chat-store.test.ts, test/worktrees.test.ts, test/chat-server.test.ts.
**Interfaces:** Add WorkspaceRegistry.status(id: string): Promise<{available: boolean; reason?: 'missing-directory' | 'legacy-unverified' | 'identity-mismatch' | 'identity-unreadable' | 'retired'}>; retain available(id) as a boolean wrapper. API responses add unavailableReason without removing unavailable.
- [ ] Identify the process serving port 3210, its source/build version, data directory, and startup command. Compare the running worktree response with current source. Reproduce why newly created checkouts have no marker; record evidence before choosing a fix.
- [ ] Add tests for each unavailable reason, identity read failures, and equivalent Windows paths where applicable. Assert existing callers still receive correct available booleans.
- [ ] Run `node --test test/chat-store.test.ts test/worktrees.test.ts test/chat-server.test.ts`; confirm the new assertions fail for the expected reason.
- [ ] Implement status classification and propagate it in workspace list and session responses; preserve diagnostic errors instead of silently equating all failures with missing directories. Fix the reproduced registration defect only if source changes are warranted.
- [ ] Rerun the focused tests; inspect the diff and commit only task files.

### Task 2: Explicit legacy workspace recovery
**Files:** Modify examples/chat-store.ts, examples/chat-server.ts; test test/chat-store.test.ts, test/chat-server.test.ts.
**Interfaces:** Add WorkspaceRegistry.recoverLegacy(id: string): Promise<WorkspaceInfo>. Add POST /api/workspaces/:id/recover accepting {confirmExistingDirectory:true}, protected by the local same-origin/settings token checks used for worktree mutations; returns {workspace}.
- [ ] Add tests: a retired legacy record with no previously known identity recovers under its original ID; associated session workspaceId remains unchanged; reload preserves availability; missing directories, known changed identities and ambiguous replacement owners are rejected; persistence failure leaves no active recovered record.
- [ ] Run the focused registry/server tests and confirm failure before implementation.
- [ ] Implement recovery through the registry's serialized mutation mechanism. Validate directory and Git metadata, reject existing conflicting owners, register or verify checkout identity, persist original binding, and return success only after persistence. Do not reuse generic add(), which can create a new owner ID.
- [ ] Return actionable structured failures; require explicit confirmation rather than automatic startup migration.
- [ ] Rerun tests, review recovery and rollback behavior, then commit task files.

### Task 3: Persistent checkout context and recovery UI
**Files:** Modify examples/web/app.js, examples/web/index.html and the existing web stylesheet; test test/home-workspace-ui.test.ts, test/worktree-dialog-ui.test.ts, test/session-open-ui.test.ts, test/session-navigation-ui.test.ts.
**Interfaces:** Consume unavailableReason and the recovery endpoint from Tasks 1/2; reuse /api/worktrees and newSession(workspaceId, true). Introduce renderWorkspaceContext() to render project name, checkout branch and full path from the current view without mutating session ownership.
- [ ] Add UI tests: empty-chat selector changes new-session target while preserving draft/images/model choice; existing session retains its workspaceId; opening history restores the displayed checkout; stale async results are ignored; unavailable reasons show distinct messages and recovery is offered only for legacy-unverified entries.
- [ ] Add tests for attachment reading and existing target drafts, per-project last-selected checkout, detached HEAD, non-Git directories, unavailable Git and same branch labels in different repositories.
- [ ] Run `node --test test/home-workspace-ui.test.ts test/worktree-dialog-ui.test.ts test/session-open-ui.test.ts test/session-navigation-ui.test.ts`; confirm new tests fail.
- [ ] Add a persistent project/branch context bar with visible directory information. In empty chat, allow selection and worktree creation; in existing chat, show binding and offer an explicit new-chat action rather than silently changing the conversation. Preserve existing worktree management removal safeguards.
- [ ] Remember the last usable checkout per project, falling back to the main checkout when invalid. Label the menu as branch/worktree selection and distinguish creation from direct branch checkout.
- [ ] Replace the unconditional missing-directory message with accurate text and confirmed legacy recovery UI; refresh availability and the current history view after success.
- [ ] Rerun focused UI tests; review and commit task files.

### Task 4: Verification and controlled local restoration
**Files:** Update this plan with actual verification results; no business repository code changes.
- [ ] Run `npm run check`; investigate failures rather than treating them as pre-existing without evidence.
- [ ] Verify backup contents and service restart procedure. Before stopping/restarting, check for active tasks and avoid interrupting them.
- [ ] Back up actual workspace configuration and session data outside the repository; retain the backup location in the execution report.
- [ ] Deploy the verified service version and use explicit recovery only for the two confirmed workspace IDs. Do not manually overwrite live registry state.
- [ ] Confirm workspace APIs report both as available, old sessions retain their original IDs and bindings, and restart preserves the result.
- [ ] Verify the UI context selector and recovery hints in a browser if available; explicitly report any unperformed visual/manual verification. Do not send a model prompt merely to test availability.
- [ ] Review the complete diff and report test evidence, restored IDs, backup path and outstanding limitations.
