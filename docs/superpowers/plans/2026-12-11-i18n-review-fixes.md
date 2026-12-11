# i18n review fixes

**Goal:** Preserve structured localization while fixing safety and bounded-output regressions, then document contributor rules.

**Architecture:** Keep Error-based semantic diagnostics. Serialization/display failures must never short-circuit outcome checks. Bound metadata independently of model text. Preserve structured tool display content across truncation. Translate UI-local errors at render time.

- [x] Add regression tests for serialization safety, bounded metadata and long shell diagnostics.
- [x] Fix ToolRegistry serialization flow and bounded diagnostic/display payloads; persist display payloads.
- [x] Fix Web/CLI rendering and UI-local errors; test actual card rendering and locale refresh.
- [x] Document source-based translation, payload contracts, bounds, compatibility and review checklist in docs/i18n.md; link README and AGENTS.md.
- [x] Run npm run check and git diff --check; review final diff.

Existing working tree contains the implementation under review; preserve it and work inline. No automatic commits or pushes.
