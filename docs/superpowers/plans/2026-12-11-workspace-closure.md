# Workspace Closure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Track progress here.

**Goal:** Complete safe recovery presentation and document differences from Pi Web.
**Architecture:** Extend current registry and Git helpers; share frontend version guards. Unknown owners remain read-only synthetic history entries.
**Tech Stack:** TypeScript, Node tests, browser JavaScript.
**Spec:** docs/superpowers/specs/2026-12-11-workspace-closure-design.md

## Global Constraints
Preserve IDs/messages. No live data migration, business branch changes, worktree deletion or restart. No automatic path guessing.

## Review Focus
- Recovery races with polling and navigation.
- Retired conflicts versus genuinely recoverable history.
- Git subdirectories and detached HEAD.
- Unknown-owner history must be readable but never executable.
- Refresh must not clear active-run state or drafts.

## Tasks
1. Recovery eligibility (`examples/chat-store.ts`, server, store/API tests): add read-only eligibility result reused by recovery; test conflict/missing/known identity paths and eligibility API. Run focused tests before/after implementation.
2. Git context (`examples/worktrees.ts`, server, tests): query checkout root, project root and branch for subdirectories and detached HEAD; preserve execution path. Add failing API regressions then implement and run.
3. Frontend ordering (`examples/web/app.js`, VM tests): share request invalidation between recovery and polling; atomically render availability/composer without setBusy side effects. Test delayed poll, navigation and drafts before implementation.
4. Orphan history (server, UI, API tests): include synthetic read-only owner records for sessions without registry entries; do not invent execution paths. Test visibility and send rejection.
5. Run npm run check and git diff --check; review complete diff. Inspect installed Pi Web docs/runtime and write mechanism comparison with source pointers and limits. Commit scoped changes and fast-forward main.

## Progress
- [x] Approved design and clean existing isolated worktree confirmed.
- [x] Recovery eligibility
- [x] Git context
- [x] Frontend ordering
- [x] Orphan history
- [x] Full verification and comparison; deployment follows verified commit

## Review record
Self-review (no independent subagent tool): checked recovery validation reuse and no marker writes from eligibility, rollback, original owner preservation, orphan send rejection, frontend request invalidation and active-run preservation. No remaining blocking issue identified in this pass. Full check: 468 tests, 465 pass, 3 skipped, 0 failed; diff whitespace check passed. Browser E2E and real business recovery were not performed.

Deferred: large-library polling performance measurement; marker disappearance root-cause investigation; manual ownership recovery for unknown paths. Ruling: retain unknown-owner sessions read-only rather than invent a migration UI without trustworthy ownership evidence.
