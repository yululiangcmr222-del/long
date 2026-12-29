# Skills and MCP

Web, desktop and CLI use the same chat-server integration. There is no approval layer: only install trusted skills and configure trusted MCP servers. Workspace-restricted mode disables both integrations; loading a skill never changes file-tool restrictions.

## Skills

### Select a skill in a message

In the Web or desktop composer, use the book button to search enabled skills, or type `/` for commands and skills. `/skill` narrows the menu to skills. Use arrows and Enter to choose, Esc to dismiss. Selection adds a removable label without sending the draft. Remove the label for automatic selection. The CLI supports `/skills` to list workflows, `/skill` to pick interactively and `/skill:smart-devops run the offline self-test` to select one directly. The space-separated `/skill smart-devops ...` form also works.

All clients send a normal chat message. The server looks up the enabled skill in the current workspace and expands the command into a `<skill>` block followed by the task, without requiring a `load_skill` call. The original command is used for display. The expanded user message, including skill instructions and local source path, is saved in history and can remain in subsequent model context until compacted. Do not put secrets in skill files. New messages do not automatically repeat the command. Unknown or disabled skills, restricted mode and mid-run steering cannot start an explicit skill turn. Selection is not authorization to execute scripts.

### Install from the UI

Open **Settings → Skills**, choose **Global** or **Current project**. Search skills.sh and install a result, or enter a GitHub `owner/repository` to install its entire `skills/` collection. For Superpowers enter **`obra/superpowers`** and click **Install package**. No command line or junction setup is required. Git must be installed on the server host.

The panel groups skills by installed package, lets you read instructions, enable/disable whole packages or individual skills, and update installed packages. Package disable preserves individual choices; re-enabling restores those choices. Package updates preserve the package switch. Disabled packages remain inspectable but are excluded from runtime discovery. Tool rows show the loaded skill name beside `load_skill`. Changes apply on the next turn. Search queries are sent to skills.sh; installation downloads from GitHub. Search ranking is not a trust endorsement.

This is Long's own package storage, not Pi's `npx skills add --agent pi` installation. Only GitHub repositories with `skills/<directory>/SKILL.md` are supported in this version. A search result using another layout reports an installation error rather than claiming success. Packages are cloned without running install scripts; there is no npm plugin execution.

Package revisions live in `<skill root>/.packages/<id>/`; `.packages.json` atomically selects the active revisions and enabled names. Updates preserve old revisions so active runs retain resource paths; automatic garbage collection and update-availability checking are not implemented. When discovery reports broken files, the management panel shows their paths and offers package removal (unregister only; retained files are not deleted). Local files must be repaired at the reported path. The Update button downloads the current upstream revision. Existing same-name local skills are not overwritten. Before committing an install/update, the complete candidate root is checked for collisions, repository escape, missing skills and the 100-skill limit; failure preserves the old registry and removes the new candidate. Updates retain the previously selected names. Avoid manually editing managed directories.

Writes acquire the per-user `~/.long/locks/skills.lock`, shared by Long instances regardless of their data directory or skill root. This deliberately serializes skill transactions without creating lock files or directories inside unrelated workspaces. A competing writer waits up to five seconds, then reports busy. A crash can leave a lock: stop all Long instances before manually removing it. The host never guesses that a lock is stale. Management lists report individual broken files without hiding healthy entries; runtime discovery remains strict, including malformed disabled files. Install/update/enable requests validate the effective global-plus-project set for every affected registered workspace before committing; the per-user transaction lock covers validation and commit. Global and project skills together must fit the 100-skill runtime limit. External manual file changes remain subject to runtime validation.

New package records store selected skill directory paths. Single-skill installs ignore malformed unselected files; whole-package installs remain strict. Older package records without paths retain legacy scanning until updated. A damaged registry is reported separately with its path and repair instructions; local skills remain inspectable, but writes are blocked rather than replacing the damaged registry.

Superpowers skill content is supported, not its platform-specific plugins/hooks. `package:skill-name` references are mapped by model guidance to bare tool names. Missing subagent tools are not emulated; use the skill's sequential fallback where available.

Discovery runs before each chat turn (and context-budget inspection). Direct child directories containing `SKILL.md` are discovered in:

1. `~/.long/skills/` (override with `HARNESS_SKILLS_DIR`)
2. `<workspace>/.long/skills/`

Project skills override user skills with the same name. Duplicate names within one directory, invalid YAML, unreadable files and oversized files fail loading rather than silently omitting instructions. Maximum 100 skills, 40 KiB per file. Names use lowercase letters, digits and hyphens, up to 64 characters; descriptions are nonempty, up to 2,000 characters. Symlinked skill directories are supported in this trusted-local mode.

```markdown
---
name: code-review
description: Review a code change for correctness and missing regression tests.
---
Read the connected callers before reviewing the diff.
Use scripts/check.sh relative to this skill directory when appropriate.
```

Only names, descriptions and source paths enter the initial prompt. The `load_skill` tool reads the selected file on demand and returns the full text and its absolute source path. It does not execute scripts. Referenced resources remain ordinary files; the model can use existing tools to inspect them. User-level resources outside the workspace are not exempted from file-tool path checks (in trusted open mode Bash can read them). A custom system prompt replaces default skill guidance, but tool descriptions still include available skill descriptions.

## MCP

Default configuration: `<dataDir>/mcp.json` (`~/.harness-chat/mcp.json` with the default data directory). Override with `HARNESS_MCP_CONFIG` pointing to a JSON file. **Project files are not automatically used as MCP configuration.** Restart Long after editing the configuration or changing server tool definitions. ACP clients can instead pass per-session MCP servers at session creation; see the next section.

```json
{
  "mcpServers": {
    "local": {
      "command": "node",
      "args": ["/absolute/path/to/server.mjs"],
      "env": { "SERVICE_TOKEN": "${SERVICE_TOKEN}" }
    },
    "remote": {
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer ${SERVICE_TOKEN}" },
      "timeoutMs": 60000
    },
    "unused": { "disabled": true }
  }
}
```

- Supports stdio and Streamable HTTP, using the official MCP TypeScript SDK.
- Server names: 1–24 ASCII letters/digits/underscores/hyphens. Exposed names are `mcp_<server>_<tool>` and must fit the provider-compatible 64-character naming limit; invalid/colliding names fail startup.
- `${VAR}` substitution is supported in `env` and `headers`; missing variables fail startup. Prefer this over storing secrets. Commands and arguments are passed directly, not evaluated by a shell. Use absolute script paths; executable lookup uses PATH. On Windows prefer executable commands such as `node` over shell-only `.cmd` wrappers.
- Stdio children receive the SDK's platform-default environment plus only the explicitly listed `env` entries. List each additional variable the server requires; unrelated host credentials are not implicitly inherited.
- File-configured connections initialize at server startup; tool-list discovery is bounded to 64 pages per server, 256 total tools and a total discovery deadline equal to that server's timeout (maximum 32 servers). Configured server failures fail startup visibly, not silently remove capabilities.
- ACP `session/new` and `session/resume` may supply per-session MCP servers. Long connects them lazily on that session's first prompt and exposes their tools only to that session; they are not persisted or included in `/api/info`. Stdio and Streamable HTTP are supported; SSE is rejected and `${VAR}` substitution is not applied to ACP-supplied values. A changed configuration closes the previous connections for that session; reconnecting after a Long server restart requires the ACP client to resume the session and supply them again. Closing Long closes these clients too.
- Requests support cancellation and a per-server timeout (default 60 seconds). The entire initialization, including the initialized notification, has an outer deadline; expiry closes the transport and aborts pending HTTP requests. MCP `isError` results remain tool failures. A missing response after dispatch is conservatively marked outcome-unknown, so the existing runtime blocks further execution until reviewed. Calls are never automatically replayed. An unclassified call failure closes that server's shared transport to abort pending HTTP requests. Other in-flight calls on that server also become outcome-unknown; later calls are rejected without dispatch until Long restarts. Closing a connection does not prove remote side effects stopped.
- Closing Long closes MCP clients and their child processes. A disconnected server requires restarting Long; automatic reconnection and dynamic tool-list refresh are not implemented in this first version.
- MCP resources, prompt templates, sampling, elicitation and OAuth login flows are not implemented. Authentication uses configured headers or process environment. HTTP redirects are rejected to avoid forwarding credentials to another endpoint.
- Confirmed MCP invalid-request/method/parameter errors are ordinary tool errors, not outcome-unknown blocks. Disconnects/timeouts and other unclassified failures remain conservatively blocked. Errors identify the server and phase. Call diagnostics contain only host-generated categories or numeric protocol codes, never third-party exception text or stderr. Stdio stderr is discarded; run the configured server separately when deeper local diagnostics are needed. This deliberately prevents private server logs from entering model context.
- MCP results currently use the existing JSON tool-result channel: text and structured data work; returned image/audio blocks are not promoted into native model vision/audio messages. Do not assume the model has seen those media.

Tool names appear in the existing `/api/info` tool list. Skills are discovered for each workspace when its context is loaded, so newly discovered skills appear there after that workspace has been used. Skill installation and enablement are available in Settings → Skills; MCP configuration remains file-based.

## Verification

`test/skill-install.test.ts` covers installation candidate validation, rollback, old revision retention, independent writers and broken-package recovery using a download fixture. `test/mcp-failures.test.ts` covers endless pagination and diagnostic credential redaction with real stdio processes.

`test/mcp-call-cleanup.test.ts` verifies that HTTP timeout/cancellation actually closes hanging requests, conservatively interrupts concurrent calls and prevents dispatch through a closed client.

`test/extensions.test.ts`, `test/mcp-http.test.ts` and `test/extension-server.test.ts` cover discovery/overrides, lazy body loading, configuration rejection, real local stdio/HTTP protocol exchanges, pagination, tool failures, cancellation and actual server request integration/restricted-mode exclusion.
