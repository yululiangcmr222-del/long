# Remaining internationalization ledger

User requests continuous execution and no partial-completion notifications. Branch feat/ui-locale only; do not merge.

Completed in current uncommitted work:
- Diagnostics buttons bound to translations; outline redaction placeholders translated with secrets preserved.
- Continue-task prompt translated; desktop startup/shutdown errors use persisted locale and update in memory via IPC.
- Chinese hardcoding scan for top-level web modules and desktop entry point; only recognition regexes/comments exempt.
- Added request-local server translation context using AsyncLocalStorage. UI API and streaming requests send x-long-locale. Initial server error paths migrated.
- Full check passed after initial server migration (470 tests; see /tmp/server-locale-check.log). Stream request header added afterward; rerun before commit.

Outstanding (not complete):
- Most Chinese API errors in chat-server, model-settings, file-upload, worktrees, session-title, context-compaction and chat-store migrated. Skill-manager errors partially migrated. Skills.ts, project-instructions.ts and skill-manager registry warnings now migrated too. Remaining: English application errors in chat-server; generated default titles and desktop data-lock errors need explicit treatment. Also audit MCP errors exposed through startup.
- Tests using default Chinese now assert translated skill failures; project-instructions test explicitly runs in English. Latest full run caught registry-warning assertion; updated test/skill-context.test.ts to Chinese. Rerun required.
- Last full check: 471 tests, 468 passed, 3 skipped, zero failed (/tmp/locale-verified.log); both browser scripts passed. file-mentions truncated label bound afterward, so rerun.
- Desktop npm ci --ignore-scripts completed; node bundle.mjs now succeeds. Dependencies report 12 audit vulnerabilities (11 moderate, 1 high); no unrelated upgrades performed.
- Preserve external error details, user content, demo/model outputs, identifiers and security recognition regexes. Do not use reverse lookup of translated text.
- All showStatus(t(...)) calls in app.js now retain rendering closures; refreshLocale re-evaluates current status without replacing DOM. External error strings preserved. API error messages still arrive as rendered strings and need structured localization metadata for retranslation after switching.
- Fresh verification /tmp/status-verified.log: 471 tests, 468 pass, 3 skip, zero fail; both Chrome regressions and desktop bundle passed. No commit yet.
- Audit other already-rendered transient labels/attributes and add explicit status locale regression.
- Add server HTTP integration tests in both languages and concurrency tests (unit concurrency test exists).
- Full Electron restart remains unverified; desktop bundle now passes. Desktop server creation now inherits persisted locale; data directory lock error translated without altering lock behavior.
- HTTP concurrent locale regression added: en/zh-CN/invalid headers produce correct localized errors and fallback. Last run /tmp/locale-height-check.log: 472 tests, 469 pass, 3 skip.
- Short-height overview regression reproduced at 390×320 (input intercepted). Fixed popover max height to available space above composer, recalculated on opening/resize. Browser regression passes desktop, narrow and short viewports. No layout reflow.
- Remaining app/backend error metadata and broad final review still needed. User explicitly requires continuous execution, no partial-delivery claims.
- Latest continuation: all chat-server literal error payloads migrated; MCP diagnostics translated; saved-compaction error caught by new semantic-key regression and migrated. Static audit now checks API payload literals and throw/super literals in major server dependencies, in addition to web Chinese scan.
- Added status-locale regression for render closures preserving external details. Bound folder loading/empty, directory picker, worktree title/status, blocked-run button, copy result and steering notices in place; adjusted VM harness dependencies without weakening behavior assertions.
- Latest /tmp/dynamic-verified.log: 473 total, 470 pass, 3 skip; both browser scripts pass, including 390×320 overview. Still uncommitted; no claim of exhaustive completion.
- Structured error retranslation implemented end to end:
  - server-locale.ts adds LocalizedError/localizedError/errorPayload; every JSON error body now carries errorKey/errorOptions; nested localized options stay structured; external error text preserved.
  - AgentRuntime exposes startConflictCode; chat-server maps codes to keys instead of matching rendered text.
  - Skill issues carry messageKey/messageOptions; skill-manager passes issue arrays structurally.
  - web/error-locale.js centralizes apiError/errorMessage/resolveErrorOptions; app.js, model-settings.js and skill-settings.js display errors through rendered bindings that refresh on locale change.
  - tool-locale.js adds bindRenderedText/bindRenderedAttribute with ownership guards; notices, worktree rows, folder errors and status use them.
  - Tests added: server-error-payload, server-error-http-contract, runtime-conflict-code, client-error-message; tool-locale closure test; Chrome regression now proves a structured 502 retranslate in place with exactly one request.
- Ruling: packages/* tool and agent-library error literals (19 sites) remain verbatim. They are tool-protocol text consumed by the model and by traces, not UI copy; changing them alters model-visible behavior. Cost if wrong: a library error shown raw in a trace stays in the request language.
- Latest verified state /tmp/final-metadata.log: 481 tests, 478 pass, 3 skip, zero fail. Browser scripts and desktop bundle pass. Remaining: final whole-branch self-review (no independent reviewer tool), Electron full restart verification unavailable.
- Final review: self-review (no subagent tool). Important finding: 13 chat-server throws still wrapped serverText in plain Error, losing metadata. Fixed by converting to localizedError (suite RED via async-ui-state harness, then GREEN) and added a static audit so rendered-only errors cannot return. /tmp/review-final.log: 481 tests, 478 pass, 3 skip; browser scripts and desktop bundle pass.
- Integrated origin/main (4d4f76a) into feat/ui-locale: retained project-root vs. checkout semantics, workspace migration and recovery checks; localized checkout controls, history-only reasons and workspace storage errors.
- Integration verification: npm run check — 523 tests, 520 passed, 3 skipped, 0 failed. Chrome settings/error, folder/worktree dialog and three-viewport overview regressions passed against the isolated preview. Desktop bundle passed; a full Electron restart was not tested.
