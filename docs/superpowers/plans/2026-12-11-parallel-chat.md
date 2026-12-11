# Parallel chat admission implementation plan

> Use superpowers:executing-plans for inline execution.

**Goal:** Allow independent chats in the same execution directory.

**Architecture:** Change only active-peer admission, not session identity or recovery ownership.

**Tech Stack:** TypeScript, node:test.

**Spec:** `docs/superpowers/specs/2026-12-11-parallel-chat-design.md`

## Global constraints
No SDK changes, new dependencies, or exceptions based on tool or prompt type.

## Review focus
Concurrent peer chat; duplicate prompt in the running session; status before launch; unrelated workspace; unresolved side effects.

### Task: chat admission
- [ ] Update the gated admission test in `test/chat-server.test.ts`: while A is held, A rejects duplicate chat (409), B reports no start conflict and finishes (200), C in another workspace still finishes. Release A last.
- [ ] Run `node --test --test-name-pattern="chat admission" test/chat-server.test.ts`; verify the same-directory peer assertion fails against current code.
- [ ] In `examples/chat-server.ts` remove only the active-peer busyWorkspace return from `startConflict`. Retain the per-session guard and blocked owner logic. Remove the unused `busyWorkspace` locale entry if unreferenced.
- [ ] Run `node --test test/chat-server.test.ts` and `npm test`; inspect recovery tests and results before reporting. Commit the scoped change after verification.
