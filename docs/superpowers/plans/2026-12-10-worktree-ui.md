# Worktree UI refinement

Approved scope: preserve Git backend; draft-only selection, management never navigates existing chats. Reuse Long styling, bounded scrolling, search, clear branch/path/status, visible actions and errors. Work directly on main per user instruction.

- [ ] Add regression tests for selection mode and long-list UI.
- [ ] Update index.html/app.js/styles.css: distinct picker/manager, request locking, local error/status, accessible labels.
- [ ] Run browser checks with many long paths and draft/existing conversation scenarios.
- [ ] Run npm run check and diff check; review cumulative UI changes.
