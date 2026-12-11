# Session overview overlay

Approved design: replace the in-flow overview with a non-modal card anchored below the header at the right edge. It overlays messages without changing message/composer geometry or scroll position. Narrow screens constrain width and scroll inside the card. Toggle button, outside pointer and Escape dismiss it; Escape returns focus to the trigger. No content or locale changes.

Implementation plan:
1. Add a repeatable Chrome regression script with mocked session data. Verify unchanged message/composer bounds and scroll offset, toggle/outside/Escape dismissal and narrow viewport bounds. Run it against the existing layout to establish failure.
2. Place the section inside the positioned header; use absolute positioning, constrained width/height, border and shadow. Add outside pointer and Escape handlers alongside the existing toggle in app.js.
3. Run the browser script at desktop/mobile widths, npm run check and git diff --check. Review diff and commit on feat/ui-locale only.
