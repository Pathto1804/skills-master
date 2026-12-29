# Spec: 网络代理三态模式与「沿用系统代理」支持

> **状态**：`archived`（已落地于 `v0.1.1`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：架构总览 [codewiki/architecture.md](../architecture.md) · 模块映射 [codewiki/modules.md](../modules.md) · 数据与同步流 [codewiki/data-and-sync-flows.md](../data-and-sync-flows.md) · 决策日志 [codewiki/fork-decisions.md](../fork-decisions.md) · 工程与远端规范 [AGENTS.md](../../AGENTS.md)
> - **开发分支与合入路径（`AGENTS.md §8.2`）**：从最新 `main` 切出短分支 `feat/system-proxy` 单阶段完整落地；因涉及 `src-tauri/**`，本地全量验证通过后推送至 `origin` 并在 `Pathto1804/skills-master` 创建 PR（显式 `--repo Pathto1804/skills-master`），待 Linux + Windows Rust CI 与 Frontend CI 全绿后再合并。**严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR。**
> - **依赖变更预授权**：本 Spec 已获得用户明确批准以下两项 `Cargo.toml` 变更，实施时无需再次征询：
>   1. `[target.'cfg(windows)'.dependencies]` 中直接声明 `windows-registry = "0.6"`（复用 `Cargo.lock` 中 `hyper-util` 已锁定的同版本 crate，零新增外部包）；
>   2. `reqwest` 增加 `"socks"` feature（使 HTTP 与 Git 统一支持 `socks5://` / `socks5h://`）。
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：必须在同一分支/提交内同步更新 `codewiki/modules.md`、`codewiki/data-and-sync-flows.md` 及 `codewiki/fork-decisions.md`（追加 `[Fork-012]`）。

---

## Problem Statement

当前 **Skills Master** 的「网络代理」设置仅提供一个单一的「代理地址」输入框，并标注“留空则直连”，但在实际使用中存在四类明显的行为割裂与隐藏缺陷：

1. **系统 `git` 无法跟随操作系统代理**：使用 Clash / Mihomo / V2RayN / Surge 等桌面代理工具并开启「系统代理」的用户，若未额外配置 `~/.gitconfig` 或手动复制端口到 Skills Master，技能 Git 安装、更新检查与 Git 备份均会联网失败；一旦切换端口或关闭系统代理，手动填写的静态地址又会立刻失效并报错。
2. **「留空则直连」名不副实，HTTP 与 Git 行为相反**：留空时，内置 `reqwest` HTTP 客户端因默认启用 `system-proxy` 且从未调用 `no_proxy()`，实际上仍在走 OS 系统代理和环境变量；而系统 `git` 则既不读 OS 系统代理也不屏蔽 `~/.gitconfig`，用户既无法一键“沿用系统代理”，也无法真正“强制直连”。
3. **Git 缓存仓库残留历史代理**：技能拉取时把 `-c http.proxy=...` 放在 `git clone` 之后，会将当时的代理永久写入应用私有缓存仓库的 `.git/config`。用户日后清空代理或切换网络后，对已缓存仓库的后续拉取仍会命中失效旧代理。
4. **SOCKS5 支持断层**：设置页校验允许填写 `socks5://`，但后端 `reqwest` 未启用 `socks` 特性，导致 HTTP 请求（市场浏览、GitHub 备份授权、版本检查、站点型技能下载）会静默丢弃 `socks5://` 代理。

---

## Solution

将「网络代理」升级为清晰、统一的 **三态代理模式**——**沿用系统代理（`system`）**、**手动代理（`manual`）**、**直连（`direct`）**，并在 Rust 共享核心层建立单一事实源的动态代理解析模块，统一接管 HTTP 客户端、系统 `git` 子进程、端内更新器与 CLI 四条网络出口：

1. **零配置开箱即用**：新安装用户与原留空用户默认处于「沿用系统代理」模式；原有已填写 `proxy_url` 的老用户（含旧版 `Skills Manager` 迁移用户）自动推导为「手动代理」模式，零破坏性升级。
2. **动态探测、无需重启**：每次发起网络请求或拉起 `git` 子进程前实时读取当前代理配置与系统代理状态，用户在托盘常驻期间随时开关系统代理即可即时生效。
3. **严格隔离，绝不污染用户 Git 环境**：所有对 `git` 的代理注入均采用子命令前 `-c` 内存级参数与子进程局部环境变量，绝不修改用户 `~/.gitconfig`、系统 gitconfig、用户项目仓库或宿主环境变量；历史缓存残留清理仅限应用私有 `cache/` 目录且带路径守卫与 `--local` 限制。
4. **清晰可观测的设置体验**：设置页复用既有三段式分段控件，在「沿用系统代理」下实时展示当前探测到的代理地址与来源并提供手动刷新按钮，仅在检测到 PAC 自动配置脚本时给出明确提示；切换模式保留已保存的手动代理地址。

---

## User Stories

### 代理模式切换与默认兼容
1. As a new Skills Master user, I want Network Proxy to default to「沿用系统代理」(`system`), so that skills installation, marketplace browsing, update checks, and Git backup work automatically with my OS proxy tool (e.g., Clash / V2RayN / Surge) without manual port copy-pasting.
2. As an existing user (or a user migrated from legacy Skills Manager) who already configured a non-empty `proxy_url`, I want my app to automatically infer「手动代理」(`manual`) mode on upgrade, so that my existing working proxy configuration is never silently broken.
3. As a user switching between「沿用系统代理」,「手动代理」, and「直连」, I want my previously saved manual `proxy_url` to be preserved across mode switches, so that I do not have to re-type it when temporarily testing direct connection or system proxy.
4. As a user clicking「手动代理」when no manual URL has been saved yet, I want the URL input to expand without immediately persisting an empty manual mode, and I want saving an empty URL in manual mode to be blocked with a clear hint to enter a valid URL or choose「直连」, so that I never end up in an ambiguous broken state.
5. As a user clicking「手动代理」when a valid manual URL is already saved, I want the mode to take effect and persist immediately, while still allowing me to edit and re-save the URL.
6. As a user choosing「沿用系统代理」or「直连」, I want the mode switch to persist and take effect immediately on click (matching Theme and Close Action controls), without needing a separate Save button.

### 动态系统代理探测与跨平台支持
7. As a Windows user running a desktop proxy tool with OS System Proxy enabled, I want Skills Master to dynamically read the current Windows system proxy (`ProxyEnable`, `ProxyServer`, `ProxyOverride`) without spawning a console window or requiring an app restart when I toggle the proxy tool on/off.
8. As a Windows user whose `ProxyServer` uses either single-endpoint format (`127.0.0.1:7890` or `http://127.0.0.1:7890`) or protocol-mapped format (`http=...;https=...;socks=...`), I want both formats to be parsed accurately into protocol-appropriate proxy URLs.
9. As a macOS user with System Proxy enabled in System Settings, I want Skills Master to dynamically read HTTP, HTTPS, SOCKS proxies and `ExceptionsList` via system proxy configuration without restarting the app.
10. As a Linux user, I want Skills Master to respect standard proxy environment variables first and fall back to GNOME desktop manual proxy settings (`gsettings`) when environment variables are absent.
11. As a CLI or terminal power user running `skills-master-cli` with `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` set in my shell, I want process environment variables to take precedence over OS system proxy in「沿用系统代理」mode.
12. As a user whose OS is configured with a PAC auto-config script (`AutoConfigURL` / `ProxyAutoConfigEnable`) rather than a fixed proxy server, I want Settings to explicitly detect and warn me that PAC scripts are not executed by Git or built-in HTTP requests and recommend switching to a fixed system proxy or manual proxy.

### 全链路一致路由与安全边界
13. As a user in「沿用系统代理」mode with OS system proxy enabled, I want all built-in HTTP requests (`skills.sh` marketplace, GitHub backup OAuth/API, app update check, well-known site skill downloads), system `git` operations (skill clone/fetch/update checks and Git backup push/fetch), the in-app updater, and `skills-master-cli` to route through the active system proxy.
14. As a user in「沿用系统代理」mode with OS system proxy turned OFF and no proxy environment variables set, I want HTTP requests to connect directly while system `git` still respects my own `~/.gitconfig` if I configured one, so that my native Git workflow is respected.
15. As a user in「手动代理」mode with an `http://`, `https://`, `socks5://`, or `socks5h://` URL, I want both HTTP requests (`reqwest`) and system `git` operations—as well as in-app updater checks—to strictly use that manual URL and ignore OS/environment proxies.
16. As a user in「直连」mode, I want both HTTP requests and system `git` operations to completely bypass OS system proxies, proxy environment variables, and `~/.gitconfig` proxy settings, so that I have a reliable escape hatch when a system or shell proxy is broken.
17. As a developer using `git` daily in my terminal, I want Skills Master to never modify my `~/.gitconfig`, system gitconfig, shell/OS environment variables, or any of my own project repositories' `.git/config`.
18. As an existing user who previously cloned skills while a manual proxy was configured, I want Skills Master to clean up stale proxy entries baked into its own private `cache/` repositories and never bake proxies into future cache clones, so that switching to「沿用系统代理」or「直连」immediately stops hitting dead old proxies.

### 设置页可观测性与多语言
19. As a user viewing Settings in「沿用系统代理」mode, I want to see a live status line showing the currently detected proxy address (and whether it came from environment variables or OS settings) or a clear "no system proxy detected" state, along with a「刷新检测」button, so that I can immediately confirm whether Skills Master sees my proxy tool.
20. As a user using Chinese or English (or other supported locales), I want all new proxy mode labels, descriptions, status indicators, PAC warnings, and validation errors to be cleanly localized and aligned with the app's UI specification (including dark mode).

---

## Implementation Decisions

### 1. 持久化契约与零 Schema 迁移
- **零数据库版本变更**：保持 SQLite `LATEST_VERSION = 9`、`sync_metadata` `SCHEMA_VERSION = 1` 及合并协议 `MERGE_PROTOCOL_VERSION = 2` 原样不动，确保历史 Git 备份、旧版 `Skills Manager` 迁移与上游同步基线 100% 兼容。
- **配置键约定**（复用现有 `settings` KV 表）：
  - 新增非敏感键 `proxy_mode`，合法值为 `"system"` | `"manual"` | `"direct"`。
  - 保留敏感键 `proxy_url`（维持在 `SENSITIVE_KEYS` 中 AES-256-GCM 加密存储）。
- **缺省推导规则**（统一收敛在 `SkillStore` 的代理配置读取方法中）：
  - 若 `proxy_mode` 有效，直接使用；
  - 若 `proxy_mode` 缺失或非法：当 `proxy_url` 非空时推导为 `Manual`，否则推导为 `System`。
- **统一调用收口**：所有后端命令（包括技能安装/预览/更新、市场浏览、Git 备份、自动更新检查、应用更新检查、托盘检查及 `skills-master-cli`）均通过统一的 `SkillStore` 代理配置入口读取，不再出现直接读取原始 `get_setting("proxy_url")` 的旁路调用。

### 2. 核心代理解析模块（新增独立核心模块 `core/proxy`）
- **职责边界**：单一事实源，负责定义 `ProxyMode`、`ProxyConfig`、`SystemProxySnapshot`、`ProxySource`（`Env` / `Os` / `None`）及 `ProxyStatus`（用于前端 IPC 展示），并提供动态探测与向 `reqwest` / `git` 注入配置的纯函数与适配方法。
- **动态探测策略（无持久化陈旧缓存）**：每次调用 `resolve_system_proxy()` 实时探测，确保托盘常驻期间切换系统代理即时生效。
- **探测优先级（`System` 模式）**：
  1. **环境变量优先**：按标准惯例读取 `HTTPS_PROXY`/`https_proxy`、`HTTP_PROXY`/`http_proxy`、`ALL_PROXY`/`all_proxy`、`NO_PROXY`/`no_proxy`；任意有效代理变量命中即标记来源为 `Env`。
  2. **OS 系统代理回退**：
     - **Windows**：通过 `[target.'cfg(windows)'.dependencies]` 引入的 `windows-registry = "0.6"` 直接读取 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`：
       - 读取 `AutoConfigURL`（非空则记录 `pac_url` 供 UI 提示）；
       - 仅当 `ProxyEnable == 1` 且 `ProxyServer` 非空时解析：支持无协议头单地址（默认补全 `http://` 同时用于 HTTP/HTTPS）、带协议头单地址，以及分号分隔的多协议映射（`http=...;https=...;socks=...`，其中 `socks=` 规范化为 `socks5://`）；
       - 读取 `ProxyOverride` 并将分号列表与 `<local>` 转换为逗号分隔的 `NO_PROXY` 规则（`<local>` 展开为 `localhost,127.0.0.1,::1`）。
     - **macOS**：执行系统内置 `/usr/sbin/scutil --proxy` 解析 `HTTPEnable`/`HTTPProxy`/`HTTPPort`、`HTTPSEnable`/`HTTPSProxy`/`HTTPSPort`、`SOCKSEnable`/`SOCKSProxy`/`SOCKSPort`、`ExceptionsList` 及 `ProxyAutoConfigEnable`/`ProxyAutoConfigURLString`。
     - **Linux**：环境变量未命中时，若 `gsettings` 可执行且 `org.gnome.system.proxy mode` 为 `'manual'`，读取 `http`/`https`/`socks` 主机与端口及 `ignore-hosts`。
  3. **无命中**：返回 `ProxySource::None`。

### 3. 四条网络出口的统一接入规范
- **HTTP 客户端（`reqwest 0.12`，启用 `socks` feature）**：
  - 统一通过 `core/proxy` 的 builder 适配函数配置 `skillssh_api`（同时服务 `github_api` 与 `check_app_update`）及 `well_known` 的 `ClientBuilder`：
    - `Direct`：显式调用 `.no_proxy()`；
    - `Manual`：若 URL 非空，先 `.no_proxy()` 再 `.proxy(Proxy::all(url))`（若为空则退化为 `.no_proxy()`）；
    - `System`：优先依赖 `reqwest` 原生 `system-proxy` 处理环境/Windows/macOS HTTP(S) 与 `NO_PROXY`；若动态探测命中了原生未覆盖的来源（如 Linux `gsettings` 或仅配置了 SOCKS 系统代理），则显式注入解析出的代理与 `NoProxy` 规则。
- **系统 `git` 子进程（`git_backup` 与 `git_fetcher`）**：
  - `git_backup` 将原有静态 `PROXY_URL` 升级为保存 `ProxyConfig`，并在每次构造联网命令时动态调用 `core/proxy` 注入，避免备份状态陈旧。
  - 统一通过 `core/proxy` 的 Git 命令适配函数在 **git 子命令之前** 注入参数（确保仅当次子进程内存生效，绝不落盘）：
    - `Direct`：前置 `-c http.proxy= -c https.proxy=` 并对子进程移除 `HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`http_proxy`、`https_proxy`、`all_proxy`；
    - `Manual`：若 URL 非空，前置 `-c http.proxy=<url> -c https.proxy=<url>`；
    - `System`：动态调用 `resolve_system_proxy()`；若命中，按协议前置 `-c http.proxy=<http_or_socks>` / `-c https.proxy=<https_or_http_or_socks>`，并在存在 bypass 列表时为子进程设置 `NO_PROXY` 与 `no_proxy`；若未命中（`None`），不注入任何代理参数（保留用户 `~/.gitconfig` 生效）。
  - **Git 缓存污染修复与绝对隔离守卫**：
    - `git_fetcher` 所有 `clone` 命令将代理 `-c` 参数移至 `clone` 子命令**之前**，杜绝新缓存写入 `.git/config`；
    - 在复用既有缓存目录执行更新前，增加路径守卫（严格校验目标目录规范路径位于中央库私有 `cache/` 目录之内），仅对通过守卫的缓存目录执行 `git -C <cache_dir> config --local --unset-all http.proxy` 与 `https.proxy`（键不存在时忽略返回码），绝不触碰中央库主目录、用户项目目录或 `~/.gitconfig`。
- **端内更新器（`tauri-plugin-updater`）**：
  - 前端在触发更新安装前调用 `get_proxy_status` 获取生效代理建议：
    - `manual`：向 `checkUpdater({ proxy })` 传递手动代理；
    - `system`：常规 OS/环境变量场景省略 `proxy` 沿用插件内置 `reqwest 0.13` 的 `system-proxy`；若后端指示当前为插件原生未覆盖来源（如 Linux `gsettings`），透传解析出的代理地址；
    - `direct`：省略 `proxy`（见 Out of Scope 平台边界说明）。
- **CLI（`skills-master-cli`）**：
  - 自动共享 `SkillStore` 的 `proxy_config()` 与 `sync_proxy_pref`，无需新增 CLI 子命令或参数。

### 4. 前后端 IPC 契约与设置页交互
- **新增 IPC 命令**：`get_proxy_status`（注册到 Tauri 命令列表并在前端 `tauri.ts` 暴露类型化封装），返回结构包含：
  - `mode`: `"system" | "manual" | "direct"`
  - `manual_url`: 当前已保存的手动代理地址（明文字符串或空）
  - `system_http`: 探测到的 HTTP 代理（可选）
  - `system_https`: 探测到的 HTTPS 代理（可选）
  - `system_socks`: 探测到的 SOCKS 代理（可选）
  - `system_source`: `"env" | "os" | "none"`
  - `pac_url`: 探测到的 PAC 自动配置 URL（可选）
  - `updater_proxy`: 建议传给端内更新器的显式代理（可选）
- **设置页交互（遵循 `AGENTS.md §5` UI 规范与 `§6` i18n 规范）**：
  - 复用 `app-segmented` 三态按钮组：`沿用系统代理` / `手动代理` / `直连`。
  - 切到 `system` 或 `direct`：立即调用 `set_settings("proxy_mode", ...)` 并刷新状态提示。
  - 切到 `manual`：若已存在非空已保存地址，立即保存 `proxy_mode = "manual"` 并展开输入框；若已保存地址为空，仅在前端展开输入框与保存按钮，待用户输入合法 URL（匹配 `^(https?|socks5h?):\/\/`）点击「保存」时原子写入 `proxy_url` 与 `proxy_mode = "manual"`；点击保存时输入为空则报错提示并拒绝保存。
  - `system` 态下方展示只读状态行：显示当前命中的代理地址（优先展示 HTTPS/HTTP/SOCKS 汇总）与来源徽标（系统代理 / 环境变量），或「当前未检测到系统代理（将直连或沿用 Git 配置）」，右侧附带「刷新检测」小按钮；仅当 `pac_url` 非空且未命中固定代理时，额外展示一条语义化提示说明 PAC 不受支持。
  - 同步更新 `en.json`、`zh.json`（全键对齐）及 `zh-TW.json`、`es.json`、`ko.json`（清理过期含义、保证占位符一致）。

### 5. 文档同步要求
- 在同一变更中更新：
  - `codewiki/modules.md`（新增 `core/proxy.rs`、更新 `Settings.tsx` / `commands/settings.rs` / `git_backup.rs` / `git_fetcher.rs` 说明）；
  - `codewiki/data-and-sync-flows.md`（更新 `settings` 表代理键说明与 Git/HTTP 统一代理流）；
  - `codewiki/fork-decisions.md`（追加 `[Fork-012]` 记录三态代理与系统代理设计决策、依赖变更及 PAC/Updater 边界）。

---

## Testing Decisions

### 测试原则与接缝（Test Seams）
- **只测外部可观测行为，不测私有实现细节**；优先在最高层纯逻辑接缝编写确定性单测，**绝不读写宿主真实注册表、真实 `~/.gitconfig` 或发起真实外网请求**。
- **最高测试接缝划分**：
  1. **系统代理解析接缝（Rust `core/proxy`）**：将 OS 原始数据采集（读注册表 / 调 `scutil` / 调 `gsettings` / 读进程 env）与纯解析逻辑分离，通过纯输入字符串/键值结构测试所有跨平台格式与优先级；
  2. **配置推导与命令构造接缝（Rust `core/proxy` + `core/skill_store` + `core/git_backup` + `core/git_fetcher`）**：验证模式推导、Git `Command` 参数顺序（`-c` 位于子命令之前）、环境变量增删行为，以及仅针对临时 `cache/` 目录的 `--local` 残留清理与越界路径拒绝；
  3. **前端交互与校验接缝（Vitest）**：抽取/测试代理 URL 校验与三态切换逻辑，保证空地址不可保存为 `manual`、支持 `socks5h://` 及模式切换保留旧地址。

### 必测用例矩阵
- **模式推导**：`proxy_mode` 缺失 + 空 `proxy_url` → `System`；`proxy_mode` 缺失 + 非空 `proxy_url` → `Manual`；显式 `direct`/`system`/`manual` 正常读取；切换模式后 `proxy_url` 仍可无损读出。
- **Windows 解析**：`ProxyEnable=0` 忽略；`127.0.0.1:7890` 自动补全 `http://`；`http://127.0.0.1:7890` 原样保留；`http=127.0.0.1:7890;https=127.0.0.1:7891;socks=127.0.0.1:7892` 分协议解析；`ProxyOverride` 含 `<local>` 与分号转换为标准 `NO_PROXY`；`AutoConfigURL` 单独存在时正确上报 `pac_url`。
- **macOS / Linux 解析**：`scutil --proxy` 标准输出（HTTP/HTTPS/SOCKS/ExceptionsList/PAC）解析；Linux 环境变量大小写及优先级（`Env` > `Os`）；`gsettings` `manual` 与 `none` 模式解析。
- **Git 命令与安全守卫**：`Direct` 前置空 `-c http.proxy=`/`https.proxy=` 并移除 6 个代理环境变量；`Manual` 前置 `-c`；`System` 命中时前置 `-c` + `NO_PROXY`，未命中时不注入任何 `-c`；缓存清理在 `cache/` 内成功清除本地 `http.proxy`，在 `cache/` 外明确拒绝执行。
- **既有测试参照（Prior Art）**：参照 `git_command.rs` 的子进程环境隔离测试、`git_backup.rs` 的 `proxy_config_args` 测试与 `legacy_migration.rs` 的加密 `proxy_url` 迁移测试。

### 必跑验证命令
- `npm run lint`（ESLint + UI Spec + i18n + 版本一致性）
- `npm test`
- `npm run build`
- `cargo test --manifest-path src-tauri/Cargo.toml`
- 开发态手工验收（Windows）：开启/关闭系统代理不重启应用验证「沿用系统代理」实时刷新、市场浏览、Git 安装与备份；验证「手动代理」含 `socks5://` 与「直连」模式；运行 `git config --global --list` 确认用户 `~/.gitconfig` 零变更。

---

## Out of Scope

- **PAC 脚本执行**：不内置 JS 引擎执行 `AutoConfigURL` 返回的 `FindProxyForURL` 脚本。
- **端内更新器 `direct` 强制无代理**：`@tauri-apps/plugin-updater` 2.10.0 前端 `CheckOptions` 无 `noProxy` 字段，不在本次改动中重写 Rust 端自定义更新下载器。
- **WebView 内嵌图片代理接管**：市场页作者头像（`<img>`）由系统 WebView2/WKWebView 加载，天然跟随系统代理，不受应用内代理设置接管。
- **连通性测试按钮**：不新增「测试代理连接」按钮。
- **数据库 Schema 或同步元数据格式变更**：不触碰 `migrations.rs` 与 `.skills-manager/` 格式。

---

## Further Notes

- **已知平台细节**：`git_backup` 在旧版本曾将 `proxy_url` 缓存在静态变量中并在命令入口调用 `sync_proxy_pref`；改造后静态变量改为存储 `ProxyConfig`，从而保证即使在长耗时或后台自动备份任务中，`System` 模式依然按实际发起联网时的系统代理状态动态解析。
- **安全红线提醒**：实现过程中若涉及任何 `git config` 写入/删除操作，必须只针对 `cache/` 下的私有缓存目录并使用 `--local`，严禁使用 `--global` 或 `--system`。
