# Spec: 应用更新检查双源防限流、错误提示解耦与端内更新器系统代理修复

> **状态**：`archived`（已落地于 `v0.1.1`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：领域术语表 [CONTEXT.md](../../CONTEXT.md) · 模块映射 [codewiki/modules.md](../modules.md) · 数据与同步流 [codewiki/data-and-sync-flows.md](../data-and-sync-flows.md) · 决策日志 [codewiki/fork-decisions.md](../fork-decisions.md)（参考 `[Fork-007]`、`[Fork-012]`）· 工程与远端规范 [AGENTS.md](../../AGENTS.md) · 审查清单 [REVIEW.md](../../REVIEW.md)
> - **方案拍板（已获用户批准）**：采用完整推荐方案，一次性修复三处耦合缺陷：
>   1. 后端 `check_app_update` 改以 `releases/latest/download/latest.json` 为主源（零 `api.github.com` 限流），失败时回退 GitHub Releases REST API 并显式校验 HTTP 状态码与限流错误；
>   2. 前端设置页「检查更新」失败路径与「自动更新安装」彻底解耦，新增独立 `settings.checkUpdateError` 文案并通过 Sonner `description` 透出可读错误，不再误报“自动更新失败，正在跳转下载页…”；
>   3. 修复 `core::proxy` 中 `updater_proxy_for_system` 在 `ProxyMode::System` 下漏传系统代理的问题（补偿 `tauri-plugin-updater v2.10.0` 内置 `reqwest v0.13.2` 未启用 `system-proxy` 的事实）。
> - **开发分支与合入路径（`AGENTS.md §8.2`）**：本次改动涉及 `src-tauri/**`。新对话启动后先核对 `git status`，从当前本地 `main`（或按用户指定基准）切出短分支 `fix/app-update-check-and-updater-proxy` 单阶段完成，并将本 Spec 文档纳入同一分支一起提交；本地四项全量验证（`npm run lint`、`npm test`、`npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml`）全绿后，待用户授权再推送至 `origin` 并在 `Pathto1804/skills-master` 创建 PR（显式 `--repo Pathto1804/skills-master`）验证双平台 Rust CI 与 Frontend CI。**严禁在 `main` 上直接开发，严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR，未获用户明确授权不得执行 `git push`。**
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：必须在同一分支/提交内同步更新 `codewiki/data-and-sync-flows.md` 与 `codewiki/fork-decisions.md`（追加 `[Fork-014]` 记录本决策并回链本 Spec，不篡改历史 Spec 原文）。

---

## Problem Statement

在 **Skills Master** 的「设置 → 关于」中点击「检查更新」时，用户（尤其是开启了桌面代理工具并使用共享代理节点的用户）会频繁甚至持续遇到报错提示：`自动更新失败，正在跳转下载页…`。经实测复现，该现象由三处相互叠加的缺陷导致：

1. **检查更新仅依赖匿名 GitHub REST API，在共享代理下极易触发 403 限流**：
   - 应用更新检查直接请求 `https://api.github.com/repos/Pathto1804/skills-master/releases/latest`（未携带 Token，GitHub 按出口 IP 严格限制 60 次/小时）。
   - 在共享代理出口 IP 下，配额极易在几分钟内耗尽并返回 `HTTP 403 rate limit exceeded`。后端既不校验 HTTP 状态码，也没有非 API 回退源，直接解析 `tag_name` 失败并抛出难以理解的 `No tag_name in response`。
   - 事实上，仓库每次发版均经 Release CI 强制校验并发布了 `https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json`，即使同一代理节点 `api.github.com` 已限流归零，访问 `latest.json` 仍可稳定返回 `200 OK`。
2. **前端检查更新失败文案误导且吞掉了真实原因**：
   - 设置页「检查更新」的异常处理直接复用了端内安装更新的错误文案（`自动更新失败，正在跳转下载页…`），但检查更新既未执行自动更新，也不会跳转下载页；同时直接吞掉了后端返回的错误对象（无日志、无详情展示），用户既被虚假跳转提示误导，又无法判断是代理、限流还是断网。
3. **端内自动更新器在「沿用系统代理」模式下实际拿不到系统代理（关联隐患）**：
   - 既有的三态代理设计（`[Fork-012]`）假设 `tauri-plugin-updater` 内置的 `reqwest 0.13` 启用了 `system-proxy` 特性，因此仅在 Linux 或纯 SOCKS 场景才向端内更新器显式传 `updater_proxy`。
   - 经依赖树核实，`tauri-plugin-updater v2.10.0` 编译的 `reqwest v0.13.2` 仅启用了 `json`、`rustls-no-provider`、`stream`，并未启用 `system-proxy`。因此 Windows/macOS 用户处于「沿用系统代理」模式并点击「安装更新」时，端内更新器无法读取系统代理，在需要代理的网络环境下将直接下载失败。

---

## Solution

通过三项低侵入、零协议破坏的精准修复，彻底解决检查更新限流报错、提示失真与端内更新器代理透传缺失：

1. **后端检查更新升级为「`latest.json` 主源 + Releases REST API 回退」双源模式**：
   - 优先请求 `https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json`（与 Tauri Updater 端点和 Release CI 门禁完全同源），完全绕开 `api.github.com` 匿名 IP 限流；成功解析 `version` 后构造标准版本页 `https://github.com/Pathto1804/skills-master/releases/tag/v{version}`。
   - 仅当主源失败（如非 `2xx`、网络异常或缺少有效版本号）时记录告警日志并回退请求 `https://api.github.com/repos/Pathto1804/skills-master/releases/latest`，且显式校验 HTTP 状态码，将 `403`/`429` 限流与一般 HTTP/网络错误清晰区分，不再抛出失真的 `No tag_name in response`。
2. **前端拆分检查更新错误文案并透出真实错误详情**：
   - 为「检查更新」新增独立文案键 `settings.checkUpdateError`（中文 `检查更新失败。` / 英文 `Failed to check for updates.`），将原有 `settings.updateError` 保留专供「安装更新」失败并跳转下载页使用。
   - 检查更新失败时打印错误日志，并将后端返回的可读错误原因展示在 Toast 的 `description` 中，不触发任何浏览器跳转。
3. **补齐端内更新器在「沿用系统代理」模式下的代理透传**：
   - 当代理模式为 `system` 且动态探测命中任意固定代理（无论是环境变量还是 OS 系统代理，覆盖 Windows / macOS / Linux）时，`updater_proxy` 统一返回解析出的代理地址（按 `https → http → socks` 优先级），确保 `tauri-plugin-updater` 在需要代理的环境下也能完成端内检查与下载安装。

---

## User Stories

### 检查更新主源与防限流
1. As a user running Skills Master behind a shared system proxy whose exit IP has exhausted GitHub REST API's 60 req/hr unauthenticated limit, I want clicking "Check for Updates" to query `releases/latest/download/latest.json` first, so that checking for updates succeeds reliably without hitting API rate limits.
2. As a user launching Skills Master behind a shared proxy, I want the silent startup update check to use the same rate-limit-free primary source, so that new release notifications still appear reliably on startup.
3. As a user running Skills Master in Direct mode or Manual Proxy mode, I want clicking "Check for Updates" to honor my configured proxy mode through the unified HTTP client and accurately report whether a newer version is available or I am already up to date.
4. As a user on any platform (Windows, Linux AppImage/`.deb`/`.rpm`, or macOS), I want "Check for Updates" to return version comparison and the release tag URL without requiring platform-specific updater signatures, so that non-in-app-updatable installs still see the "Download" button when a new release ships.

### 回退策略与清晰错误诊断
5. As a user checking for updates when a release temporarily lacks `latest.json` (HTTP 404) or serves malformed JSON, I want the backend to log a warning and automatically fall back to the GitHub Releases REST API, so that update checking remains resilient.
6. As a user checking for updates when the fallback GitHub REST API returns HTTP 403/429 due to rate limiting, I want the backend to report an explicit rate-limit error rather than `"No tag_name in response"`, so that the failure reason is immediately understandable.
7. As a user checking for updates while completely offline or using an unreachable manual proxy (causing the primary source to fail with a network error and the fallback to fail or hit a rate limit), I want the reported error to preserve the primary network failure when the fallback only fails due to rate limiting, so that an offline/proxy problem is not misdiagnosed as a GitHub rate limit.
8. As a user checking for updates when the primary source fails with HTTP 404 and the fallback also returns an HTTP error, I want the fallback's explicit HTTP status error to be surfaced so that the failure is actionable.

### 前端错误反馈与交互准确性
9. As a user who clicks "Check for Updates" and encounters a real network failure, I want the error Toast to state that checking for updates failed (with the underlying error reason as description) instead of claiming "Auto-update failed. Opening download page…", so that the UI accurately reflects what happened.
10. As a user whose "Check for Updates" request fails, I want the app not to open a browser download page unexpectedly, so that a failed version check does not disrupt my workflow.
11. As a user who clicks "Install Update" when a newer version is available and the in-app updater fails, I want the existing "Auto-update failed. Opening download page…" Toast and automatic browser fallback to the release page to remain intact, so that I still have a one-step manual recovery path.
12. As a developer or user troubleshooting an update check failure, I want failed "Check for Updates" calls to log the raw error to the console, so that diagnostics are never silently swallowed.

### 端内更新器系统代理透传
13. As a Windows or macOS user with Network Proxy set to "Use System Proxy" and an active OS HTTP/HTTPS proxy, I want `get_proxy_status` to populate `updater_proxy` with the resolved system proxy URL, so that clicking "Install Update" succeeds even though `tauri-plugin-updater`'s embedded `reqwest` does not enable `system-proxy`.
14. As a user with Network Proxy set to "Use System Proxy" whose proxy is provided via process environment variables (`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`), I want `updater_proxy` to populate from the detected environment proxy, so that the in-app updater uses the same proxy as the rest of the app.
15. As a user with Network Proxy set to "Use System Proxy" and no system or environment proxy detected, I want `updater_proxy` to remain empty (`null`), so that the in-app updater connects directly with no override.
16. As a user with Network Proxy set to "Manual Proxy" or "Direct", I want `updater_proxy` to preserve its existing behavior (returning the saved manual URL in Manual mode and `null` in Direct mode), with zero regression to existing proxy switching and Git proxy behavior.

### 协议与版本治理边界
17. As a fork maintainer, I want this fix to make zero changes to SQLite Schema (`LATEST_VERSION = 9`), `.skills-manager/` metadata, IPC command signatures, or dependencies, and to keep `codewiki/` synchronized in the same branch, so that Git Backup compatibility and fork governance invariants remain unbroken.

---

## Implementation Decisions

### 1. 应用更新检查后端服务（Settings 命令模块）
- **保持现有 IPC 契约不变**：`check_app_update` 的命令名、入参与返回结构 `AppUpdateInfo { has_update, current_version, latest_version, release_url }` 保持 100% 兼容，不新增或变更任何前端调用签名。
- **双源获取顺序与规则**：
  - 复用 `SkillStore::proxy_config()` 与 `skillssh_api::build_http_client(&proxy_config, 15)` 构造单一阻塞 HTTP 客户端，统一遵守三态代理与 15 秒超时。
  - **主源（`latest.json`）**：请求 `https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json`。
    - 仅接受 `2xx` 响应；解析 JSON 中的 `version` 字符串，去除首尾空白与可选前缀 `v`（或 `V`），拒绝空字符串。
    - 构造 `release_url` 为 `https://github.com/Pathto1804/skills-master/releases/tag/v{latest_version}`。
  - **回退源（GitHub Releases REST API）**：仅当主源请求失败、返回非 `2xx` 或无法解析出有效 `version` 时触发，先通过 `log::warn!` 记录主源失败原因，再请求 `https://api.github.com/repos/Pathto1804/skills-master/releases/latest`（携带 `Accept: application/vnd.github+json` 与 `X-GitHub-Api-Version: 2022-11-28` 请求头）。
    - 在解析 JSON 前显式检查 HTTP 状态码：
      - 若状态码为 `403` 或 `429`，且 `x-ratelimit-remaining` 为 `"0"` 或响应文本包含 `rate limit`（不区分大小写），归类为明确的限流错误（`GitHub API rate limit exceeded`）；
      - 其他非 `2xx` 状态码返回带具体状态码的网络错误（不尝试将非 `2xx` 当作正常 Release 解析）；
      - `2xx` 响应解析 `tag_name`（去空白与可选前缀 `v`）及 `html_url`（缺失时回退至仓库 Releases 列表页）。
  - **双源均失败时的错误归并优先级**：
    - 当主源因传输/网络层失败（例如断网、DNS 失败、超时、代理不可达）而回退源因限流失败时，优先返回主源的传输错误，避免误导排障；
    - 当主源返回 HTTP `404`（或 JSON 缺少有效版本号）而回退源也失败时，优先返回回退源的具体错误；
    - 其他双源均失败场景返回可读且不含凭据的网络错误（确保不泄露代理 URL 中的认证信息）。
  - 版本比较继续复用既有 `version_gt(&latest_version, &current_version)`（SemVer 优先，回退数字分段比较）。
- **纯逻辑接缝**：将 `latest.json` 解析、Releases API 响应解析、HTTP 状态/限流分类以及双源错误归并逻辑抽为无网络副作用的纯函数，便于确定性单元测试覆盖。

### 2. 端内更新器系统代理透传（Proxy 核心模块）
- **修正 `updater_proxy_for_system` 语义**：
  - 由于 `tauri-plugin-updater v2.10.0` 编译的 `reqwest v0.13.2` 未启用 `system-proxy` 特性，不能再依赖插件自身读取环境变量或 OS 系统代理。
  - 将 `ProxyMode::System` 下的 `updater_proxy` 解析改为：只要动态探测得到的 `SystemProxySnapshot` 命中了任意固定代理（不论来源是 `ProxySource::Env` 还是 `ProxySource::Os`，不论平台是 Windows、macOS 还是 Linux），均按 `https → http → socks` 顺序返回代理 URL；未命中固定代理时返回 `None`。
  - **保持 HTTP `reqwest 0.12` 逻辑不变**：主应用内置 `reqwest 0.12.28` 已启用 `system-proxy` 与 `socks`，`should_inject_http_proxy_explicitly` 与 `configure_blocking_client_builder` 行为维持 `[Fork-012]` 既有设计不变。
  - **边界说明**：`tauri-plugin-updater` 依赖的 `reqwest v0.13.2` 亦未启用 `socks` 特性；若系统仅配置了纯 SOCKS 代理，端内安装更新会由前端既有的失败回退路径打开浏览器下载页，不引入新依赖或覆写上游 crate 特性。

### 3. 设置页错误处理与多语言（Settings 视图与 i18n）
- **错误提示语义彻底解耦**：
  - 在英文与简体中文语言包中新增 `settings.checkUpdateError`（英文：`"Failed to check for updates."`；中文：`"检查更新失败。"`）。
  - 其余语言包（`zh-TW`、`es`、`ko`）允许按仓库 i18n 规则自然回退，不删改已有键或占位符，确保 `scripts/check-i18n.mjs` 通过。
  - 保留 `settings.updateError`（`自动更新失败，正在跳转下载页…`）专供端内安装更新（`handleAutoUpdate`）使用。
- **前端捕获与展示**：
  - 设置页「检查更新」处理函数捕获错误对象后：
    1. 使用 `console.error` 输出诊断日志；
    2. 通过既有错误提取辅助函数 `getErrorMessage` 获取可读详情；
    3. 调用 Sonner `toast.error(t("settings.checkUpdateError"), { description: detail || undefined })` 展示主提示与具体原因；
    4. 绝不调用 `openUrl` 跳转下载页。
  - 前端 `handleAutoUpdate` 已有读取 `proxyStatus.updater_proxy` 并传入 `checkUpdater(proxy ? { proxy } : undefined)` 的完整链路，无需修改前端调用代码。

### 4. 文档与治理同步
- 同步更新数据与同步流文档：补充应用更新检查「`latest.json` 主源 + Releases API 回退」机制，并修正 `updater_proxy` 在 `system` 模式下的透传说明。
- 在 Fork 决策日志中追加 `[Fork-014]`，记录本次根因实证（共享代理下 `api.github.com` 匿名限流 + `reqwest 0.13.2` 无 `system-proxy`）、双源检查与文案拆分决策、SOCKS-only 端内安装边界及涉及文件清单，并回链本 Spec 文档。

---

## Testing Decisions

### 测试原则与接缝（Test Seams）
- **仅测外部可观测行为，不测私有实现细节**；所有自动化单测必须在纯逻辑接缝上确定性执行，**绝不发起真实外网请求、不读取宿主真实注册表或用户本地数据库**。
- **最高测试接缝划分**：
  1. **Rust 更新检查解析与回退接缝（Settings 命令模块单测）**：
     - **先例（Prior Art）**：沿用该模块既有的 `#[cfg(test)] mod tests` 风格（纯函数输入/输出断言）。
     - **必测用例**：
       - `latest.json` 正常解析（`version: "0.1.0"` 与带前缀 `version: "v0.2.0"`），生成正确的 `latest_version`、`has_update` 与 `release_url`（`.../releases/tag/v{version}`）；
       - `latest.json` 缺失 `version`、空白字符串或非字符串字段时返回错误；
       - Releases REST API `200 OK` 正常解析 `tag_name` 与 `html_url`（以及 `html_url` 缺失时的默认回退 URL）；
       - Releases REST API 返回 `403`/`429` 且 `x-ratelimit-remaining == "0"` 或正文含 `rate limit` 时返回明确限流错误（而非 `"No tag_name in response"`）；
       - Releases REST API 返回其他非 `2xx`（如 `502`、`404`）时返回包含状态码的明确错误；
       - 双源归并/回退决策：主源 `404` + 回退成功 → 返回回退结果；主源网络传输失败 + 回退限流 → 上报主源网络错误；主源 `404` + 回退限流/HTTP 错误 → 上报回退错误。
  2. **Rust 代理状态与更新器代理接缝（Proxy 核心模块单测）**：
     - **先例（Prior Art）**：沿用 `proxy` 模块既有的 `proxy_status_manual_and_direct_updater_proxy` 与 `git_plan_system_*` 纯结构测试。
     - **必测用例**：
       - `ProxyMode::System` 命中 `ProxySource::Os`（仅 HTTP、HTTP+HTTPS、仅 SOCKS）时，`updater_proxy` 均按 `https → http → socks` 返回对应 URL（覆盖 Windows/macOS/Linux）；
       - `ProxyMode::System` 命中 `ProxySource::Env` 时，`updater_proxy` 同样按 `https → http → socks` 返回对应 URL；
       - `ProxyMode::System` 无固定代理命中（`ProxySource::None` 或仅含 `pac_url`）时，`updater_proxy` 返回 `None`；
       - `ProxyMode::Manual` 与 `ProxyMode::Direct` 既有行为无回归。
  3. **前端规则与回归校验**：
     - 借助 `scripts/check-i18n.mjs` 校验新增 `settings.checkUpdateError` 在 `en.json` 与 `zh.json` 完整对齐且不破坏任何占位符；
     - 借助 `npm run lint`、`npm test`、`npm run build` 校验 TypeScript 类型、ESLint、UI 规范与既有前端单测无回归。

### 必跑验证命令
1. `npm run lint`
2. `npm test`
3. `npm run build`
4. `cargo test --manifest-path src-tauri/Cargo.toml`

---

## Out of Scope

- 不修改 SQLite Schema（`LATEST_VERSION = 9`）、`.skills-manager/` 元数据格式、对象级三方合并协议（`MERGE_PROTOCOL_VERSION = 2`）或任何应用版本号。
- 不新增任何 Cargo 或 npm 第三方依赖，不修改 `tauri.conf.json` 中的 `endpoints` 或 `pubkey`。
- 不为 `check_app_update` 引入 GitHub OAuth / PAT 认证请求头或用户 Token 配置项。
- 不把「检查更新」替换为 `@tauri-apps/plugin-updater` 的 `check()`（避免破坏 macOS 与 Linux `.deb`/`.rpm` 用户的更新提示与下载入口）。
- 不强行改造 `tauri-plugin-updater` 的 `reqwest 0.13` 依赖以启用 `socks` feature（纯 SOCKS 端内安装失败继续由既有浏览器下载页兜底）。
- 不改动 `CHANGELOG.md` / `CHANGELOG-zh.md` 或触发发版/打 tag。

---

## Further Notes

- **当前工作区与分支基线说明**：生成本 Spec 时，本文件位于本地 `main` 分支工作区（未提交），且本地 `main` 当前领先 `origin/main` 1 个提交（`efb5789`）。新对话开始实施前请先执行 `git status --short --branch` 确认状态，从本地 `main` 切出短分支 `fix/app-update-check-and-updater-proxy` 并将本 Spec 纳入该分支一起提交（避免在 `main` 上直接提交）。
- **端内人工验收清单**：
  1. 在「沿用系统代理」模式（尤其是共享代理节点导致 `api.github.com` 限流时）进入「设置 → 关于」点击「检查更新」→ 正常提示「当前已是最新版本。」（不报错、不弹浏览器）；
  2. 切换「直连」与「手动代理（有效地址）」点击「检查更新」→ 均正常完成检查；
  3. 在「手动代理」填入不可达地址（如 `http://127.0.0.1:1`）并点击「检查更新」→ 弹出「检查更新失败。」且附带底层错误说明，不出现“自动更新失败，正在跳转下载页…”，不打开浏览器；
  4. Windows 开启系统代理且处于「沿用系统代理」模式时，确认 `get_proxy_status` 返回的 `updater_proxy` 为当前系统代理地址（非 `null`）。
- **回滚成本**：全部改动集中于应用检查逻辑、代理建议函数、前端错误提示与文档，零数据结构变更，单次 `git revert` 即可完整无损回滚。
