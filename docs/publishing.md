# Project publishing and discoverability

## 1. GitHub repository settings

These settings are managed on GitHub, not through `package.json`.

Suggested **About description**:

> Local-first AI coding agent with terminal, web and desktop clients. Built with TypeScript. Supports OpenAI-compatible models.

Suggested **Topics**:

```text
ai-agent coding-assistant agent-harness local-first typescript
openai-compatible cli electron developer-tools
```

Use the same project positioning in the README, social posts and demos. Avoid unsupported claims about benchmark performance, adoption or security.

## 2. Deploy the static project website

1. Commit and push `site/` and `.github/workflows/pages.yml` to the GitHub default branch.
2. In **Settings → Pages → Build and deployment**, select **GitHub Actions**.
3. Under **Actions → Deploy project website**, choose **Run workflow** on the default branch.
4. Wait for a successful deployment and verify the URL reported by the workflow. The expected address is `https://yululiangcmr222-del.github.io/long/`.
5. Only after verifying the live page, add that URL to the repository's **About → Website** and README.

The workflow uploads **only `site/`**. Never publish `.env`, session data, the whole repository or the local chat server. Pages hosts the project introduction, not a public instance of Long. Subsequent website updates require another manual workflow run.

The HTML includes a description, canonical URL and social metadata. The sitemap lists the landing page. If the site address changes, update the URLs in `site/index.html`, `site/sitemap.xml` and `site/robots.txt` together. On GitHub project Pages, `/long/robots.txt` is not the host-root `/robots.txt` used by crawlers; submit the sitemap directly to a search console where site ownership can be verified. These files do not guarantee indexing or rankings.

## 3. Add real visual evidence

Record a short demo against a disposable, non-sensitive project:

1. Open the project and ask where the tests are configured.
2. Request a small change with a regression test.
3. Show the actual file edits and test result, including any failures.

Keep it around 20–40 seconds where practical. Hide API keys, account details, private paths and unrelated windows. Add the resulting real screenshot/video to the README and landing page with useful alternative text. Do not substitute mock UI for evidence of a working feature.

In **Settings → General → Social preview**, upload a project image; GitHub recommends 1280 × 640 pixels. Include “Long — Local-first AI Coding Agent”, the logo and a readable real UI crop. GitHub's repository social preview is separate from website Open Graph metadata.

## 4. Make trying Long easier

Use the existing desktop workflow to build Windows and macOS installers. Test artifacts on the target platforms before attaching them to a versioned GitHub Release. Explain unsigned-build warnings, supported systems, configuration, known limitations and changes. Do not advertise downloads before the release exists.

## 5. Share a concrete use case and measure

Publish a short walkthrough in relevant communities, respecting their promotion rules. Lead with a task Long can demonstrably perform, not a generic announcement or unverified comparison.

Suggested Chinese introduction:

> 我做了 Long，一个本地优先、TypeScript 编写的开源 AI 编程助手。支持终端、Web 和桌面客户端，可以连接兼容 OpenAI 的工具调用模型。这次用它在一个示例项目里定位测试入口并补一个回归测试，下面是实际过程和目前的限制。

Include the repository URL, real demo and setup instructions. Invite specific compatibility feedback. Review GitHub **Insights → Traffic** for views, unique visitors, clones and referring sites; GitHub typically exposes a short recent window, so record weekly observations. Distinguish reach from successful setup and repeat use. Avoid fake stars, mass unsolicited posting or keyword stuffing.
