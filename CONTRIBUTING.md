# Contributing to Long

Thanks for helping improve Long! Bug reports, model compatibility feedback, documentation and code contributions are welcome.

## Before opening an issue

- Search [existing issues](https://github.com/yululiangcmr222-del/long/issues) first.
- Include your OS, Node.js version, Long version or commit, and client (CLI, web or desktop).
- For provider issues, include the model ID and protocol, but **never API keys**.
- Share minimal reproduction steps. Redact private code, prompts, paths and session logs.

## Local development

Use Node.js 22.18+, npm and Bash (Git for Windows on Windows).

```sh
npm ci
npm run check
```

`npm run check` builds the workspaces, checks TypeScript and runs tests. The [CI workflow](https://github.com/yululiangcmr222-del/long/actions/workflows/ci.yml) runs on pull requests and pushes to `main`, covering Node.js 24 on Linux, Windows and macOS, plus the minimum supported Node.js 22.18 on Linux. Check the actual run results before claiming platform compatibility; a successful CI run does not replace desktop installer testing.

See the [architecture overview](docs/architecture.md) and [README](README.md) for runtime details.

## Pull requests

1. Keep changes focused on one problem.
2. Add regression tests for behavior changes.
3. Update relevant documentation; keep English and Chinese introductory instructions consistent.
4. Run `npm run check` and describe anything you could not verify.
5. Explain the change, its motivation, and affected platforms or model providers. Link the issue if one exists.

Do not commit `.env`, credentials, local session data, generated installers or private project content. Do not use untrusted projects to test host-executing tools.

## Project website

The public introduction is plain HTML in `site/`. It is separate from the local coding agent and has no model connection or chat backend. To preview it:

```sh
python -m http.server 8080 --bind 127.0.0.1 --directory site
```

Open `http://127.0.0.1:8080`. Deployment instructions and repository discovery settings are in [the publishing checklist](docs/publishing.md).

## 中文说明

欢迎提交问题、模型兼容性反馈、文档和代码改进。请先搜索已有 Issue，提供环境信息和最小复现步骤，删除密钥及敏感内容。行为改动应附回归测试，提交前运行 `npm run check`，并说明未能验证的部分。
