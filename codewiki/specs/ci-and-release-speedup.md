# Spec: PR CI 与 Release 流水线提速优化（缓存修复、编译去重与发版缓存穿透）

> **状态**：`archived`（已落地于 `v0.1.3`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：领域术语表 [CONTEXT.md](../../CONTEXT.md) · 架构总览 [codewiki/architecture.md](../architecture.md) · 模块映射 [codewiki/modules.md](../modules.md) · 决策日志 [codewiki/fork-decisions.md](../fork-decisions.md)（重点参考 `[Fork-007]`、`[Fork-009]`、`[Fork-010]`、`[Fork-015]`）· 工程与远端规范 [AGENTS.md](../../AGENTS.md) · 审查清单 [REVIEW.md](../../REVIEW.md)
> - **方案拍板（完整推荐方案：Phase 1 + Phase 2，两阶段均零外部服务/零新增密钥/零破坏现有流程）**：
>   - **Phase 1（必做：缓存修复、编译去重、桌面构建瘦身与 `macOS` 分流）**：
>     1. 将 Rust 依赖缓存动作升级并固定到 `v2.9.2`（提交 SHA `6323deb102c322ba6fcbdcafc7e3dddab59af2b6`），修复 Cargo V2 build-dir 布局下缓存 0% 命中的硬伤，并刻意避开 `v2.9.3` 的 7 天局部匹配清缓存回归；
>     2. 移除 Release 流水线中历史遗留的 Windows 冒烟检查与前置独立 CLI 编译步骤，利用 Tauri 构建内置的 `--features tauri/custom-protocol --bins` 一次产出桌面端与 CLI 双二进制，并在上传 CLI 前补齐存在性与 `--version` 强校验守卫；
>     3. 将核心 Rust 库的构建产物类型精简为桌面专属 `rlib`（移除移动端用的 `staticlib`/`cdylib`）；
>     4. 为 Windows Runner 增加容错的 Windows Defender 目录排除（工作区、临时目录与 Cargo 目录），Linux 系统依赖安装启用 `--no-install-recommends`，前端依赖安装启用 `--prefer-offline --no-audit --no-fund`；
>     5. 将 `macos-tests` 移出每次 `push: main` 自动运行，改为仅 `workflow_dispatch` 或 PR 携带 `run-macos` 标签时触发（同步更新治理文档）。
>   - **Phase 2（一并落地且向后兼容：打通发版跨版本 Release 缓存）**：
>     6. 增强 Release 流水线的 `workflow_dispatch` 模式，支持在 `main` 分支上以 `refs/heads/main` 缓存作用域执行「不发版干跑预热缓存」或「正式发版（校验版本与变更日志 → 构建签发 Draft → 验签 → 自动创建 annotated tag `vX.Y.Z` → 公开 Release）」，同时配合 Windows `vctip.exe` 清理与 `save-if: ${{ github.ref == 'refs/heads/main' }}` 将 Release 缓存持久化到 `main`；原有 `push: tags: ['v*']` 触发路径保持 100% 兼容并可只读命中 `main` 预热缓存。
> - **开发分支与合入路径（`AGENTS.md §8.2`）**：本次改动涉及 `.github/workflows/**` 与 `src-tauri/Cargo.toml`。新对话启动后先核对 `git status`，确认本 Spec 文件位于工作区且无其他无关修改，从当前本地 `main` 切出短分支 `chore/ci-and-release-speedup` 实施，并将本 Spec 文档纳入同一分支原子提交；完成本地验证后，待用户明确授权再推送至 `origin` 并在 `Pathto1804/skills-master` 创建 PR（显式 `--repo Pathto1804/skills-master`）实测双平台 CI 缓存命中率，合入 `main` 后再执行一次 `workflow_dispatch` 干跑验收。**严禁在 `main` 上直接开发，严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR，未获用户明确授权不得执行 `git push`。**
> - **CodeWiki 与治理文档同步硬约束（`AGENTS.md §2.2`）**：必须在同一分支/提交内同步更新 `AGENTS.md`（§8.2 中关于 `macos-tests` 触发条件及新增 `workflow_dispatch` 发版方式的说明）与 `codewiki/fork-decisions.md`（追加 `[Fork-016]` 记录实测数据、决策依据、风险边界并回链本 Spec，不篡改历史 Spec 原文）。

---

## Problem Statement

当前 **Skills Master** 的 GitHub Actions PR 验证与发版流程耗时过长且伴随无效标红，严重拖慢个人 Fork 的高频迭代体验（基于最近真实运行日志实测）：

1. **PR 阶段 Rust 依赖缓存实质失效（命中率 0%）**：
   - 在 `Test` 流水线中，虽然缓存步骤每次报告下载并解压 651MB（Windows）/ 731MB（Linux）且显示 `full match: true`，但紧接着 Cargo 依然全量重编 **272/272 个 crate（Windows）** 与 **365/366 个 crate（Linux）**（含 `libsqlite3-sys`、`libgit2-sys`、`libdbus-sys`、`openssl-sys`、`tauri`、`tokio`、`reqwest`、`serde`、`clap`、`keyring`）。
   - 根因是流水线锁定的 `swatinem/rust-cache` 版本（`v2.9.1`，2026-03）早于 Cargo V2 build-dir 目录布局变更（当前稳定版工具链 `rustc 1.100.1` 已启用），导致保存/清理逻辑破坏依赖产物，PR 仅等待 Windows Rust 测试就需要 `6m15s – 7m06s`（编译 `3m17s – 4m12s` + 执行 `2m09s`）。
2. **Release 流水线存在三重重复 Rust 编译与零缓存**：
   - 实测 `v0.1.1` 发布耗时 **17m37s（Windows）/ 9m04s（Linux）**，`v0.1.2` 发布耗时 **13m10s（Windows）/ 12m53s（Linux）**。
   - Windows 发版先跑历史遗留的 `Windows smoke check`（`dev` profile 全量 `cargo check`，耗时 `2m21s – 3m39s`），再跑无 `tauri/custom-protocol` 特性的 `Build CLI binary`（release 全量编译，耗时 `6m22s – 8m14s`），最后 `Build with Tauri` 因特性与参数差异再次重编 `tauri`、全部 8 个 Tauri 插件、`app_lib` 与 CLI（耗时 `2m46s`）。
   - Release 流水线将 Rust 缓存设为 `save-if: false`，且受 GitHub Actions `refs/tags/*` 缓存作用域隔离限制，每次新版本 tag 都从零下载并编译全部约 500 个 release 依赖 crate。
3. **非目标平台与次要开销放大排队与构建时间**：
   - 本 Fork 已裁剪 macOS 发布产物，但每次合入 `main` 仍自动触发 `macos-tests`，频繁因 GitHub 免费层 macOS arm64 队列拥堵在 15 分钟左右超时取消，导致 `main` 构建历史长期标红，并在发版合入瞬间与 Release 流水线竞争免费层并发额度。
   - 桌面专属核心库仍声明移动端用的 `staticlib`/`cdylib` 产物类型，每次构建/测试额外产生两份完整链接开销；Windows Runner 缺少 Defender 目录排除，导致 `git.exe` 子进程密集型单测在 Windows 耗时 `129s`（Linux 仅 `25s`）。

---

## Solution

在不引入外部云缓存服务、不新增任何密钥/第三方依赖、不牺牲跨平台验证覆盖率的前提下，通过以下组合方案系统性消除上述瓶颈：

1. **修复 Rust 依赖缓存并规避新版本回归**：
   - 将所有工作流中的 `swatinem/rust-cache` 统一升级至经过验证的固定版本 `v2.9.2`（支持 Cargo V2 布局与多 crate-type 清理，同时避开 `v2.9.3` 对超 7 天局部匹配缓存的误清回归）。
2. **消除 Release 流水线的三重冗余编译**：
   - 删除历史遗留的 Windows `cargo check` 冒烟步骤与独立前置 `Build CLI binary` 步骤，完全交由 Tauri 构建在单次 release 编译中通过内置 `--features tauri/custom-protocol --bins` 同步产出桌面主程序与 `skills-master-cli` 二进制。
   - 在 CLI 上传步骤前新增显式产物存在性与 `--version` 一致性守卫，确保产物完整且版本号与当前发布版本严格一致。
3. **精简构建与运行期系统开销**：
   - 核心 Rust 库收敛为纯桌面 `rlib` 产物类型，免除无意义的静态库与动态库链接。
   - Windows CI/Release Job 增加容错的 Windows Defender 目录排除（工作区、临时目录与 Cargo 缓存目录）；Linux 依赖安装启用 `--no-install-recommends`；前端依赖安装启用 `--prefer-offline --no-audit --no-fund`。
4. **收口 `macos-tests` 触发策略**：
   - 将 `macos-tests` 移出每次 `push: main` 自动触发，保留 `workflow_dispatch` 手动按需验证与 PR `run-macos` 标签触发，彻底消除 `main` 合并后的排队标红与并发争抢。
5. **打通 `main`-scoped 跨版本 Release 缓存（向后兼容旧 tag 流程）**：
   - 升级 Release 流水线的 `workflow_dispatch` 能力：在 `main` 分支上支持「干跑并预热 `main` release 缓存」及「一键校验并发布指定版本（自动打 annotated tag 并公开 Release）」，借助 `refs/heads/main` 缓存作用域 + Windows `vctip.exe` 清理实现跨版本热缓存复用；同时 100% 保留原有 `push: tags: ['v*']` 触发链路（并可只读命中 `main` 上的预热缓存）。

---

## User Stories

### PR 验证提速与缓存可靠性
1. As a maintainer opening a PR with Rust changes, I want the CI Rust dependency cache to genuinely reuse compiled third-party crates under Cargo's V2 build-dir layout, so that PR builds only recompile the workspace crate instead of rebuilding hundreds of dependencies from scratch.
2. As a maintainer opening a PR after more than a week without lockfile changes, I want the pinned cache action version to avoid pruning valid week-old dependency artifacts on a partial lockfile match, so that minor dependency bumps do not trigger surprise full rebuilds.
3. As a maintainer waiting on Windows PR checks, I want Windows Runner antivirus scanning excluded from the workspace, Cargo home, and temp directories (with graceful fallback if restricted), so that git-heavy integration tests run as fast as the runner allows without failing the job.
4. As a maintainer merging PRs to `main`, I want `linux-tests` and `windows-tests` to continue running on `push: main`, so that the default branch continuously refreshes the Rust dependency cache for subsequent PRs.
5. As a maintainer merging PRs to `main`, I want `macos-tests` not to run automatically on every `push: main`, so that `main` status badges do not repeatedly fail due to macOS runner queue timeouts and release jobs are not delayed by macOS queue contention.
6. As a maintainer touching Apple-specific paths, I want to still be able to run `macos-tests` on demand via the `run-macos` PR label or manual `workflow_dispatch`, so that macOS compatibility remains verifiable when needed.
7. As a maintainer iterating on frontend changes, I want `npm ci` in CI to skip redundant audit/funding network overhead and prefer cached tarballs, so that frontend checks finish consistently fast.

### Release 流水线去重与产物完整性
8. As a maintainer cutting a Windows release, I want the release workflow to skip the redundant `dev`-profile `cargo check` smoke step, so that Windows release builds do not waste 2–4 minutes compiling a throwaway profile already tested on the PR.
9. As a maintainer cutting a Windows or Linux release, I want Tauri's release build to compile both the desktop binary and `skills-master-cli` in a single Cargo invocation with `tauri/custom-protocol`, so that `tauri`, its plugins, and `app_lib` are never compiled twice in the same release job.
10. As a maintainer relying on the bundled and standalone CLI artifacts, I want the release workflow to explicitly verify that `skills-master-cli` exists and reports the exact expected `--version` before uploading it to the draft release, so that a missing or mismatched CLI binary immediately halts the draft release.
11. As a maintainer running a desktop-only Tauri application, I want `app_lib` to build only as an `rlib` rather than also linking unused mobile `staticlib` and `cdylib` artifacts, so that every local build, PR test, and release build avoids unnecessary linking work.
12. As a Linux user installing Skills Master, I want the release workflow to keep producing `.deb`, `.rpm`, `.AppImage`, updater signatures, `latest.json`, and `skills-master-cli-Linux-x64` without regressions, so that existing installation and auto-update paths remain unchanged.
13. As a Windows user installing Skills Master, I want the release workflow to keep producing NSIS `*-setup.exe` (with `both` mode and Chinese/English wizard), WiX `*.msi`, updater signatures, `latest.json`, and `skills-master-cli-Windows-x64.exe` without regressions, so that existing installation and auto-update paths remain unchanged.

### 跨版本 Release 缓存与双发版入口
14. As a maintainer cutting frequent patch or minor releases, I want to trigger the release workflow from `main` via `workflow_dispatch` with a target version tag, so that the build runs under `refs/heads/main`, reads and saves the release Rust/npm cache across versions, and finishes in a few minutes instead of 13–18 minutes.
15. As a maintainer triggering a release via `workflow_dispatch` on `main`, I want the workflow to enforce all release gates (must run on `refs/heads/main`, `release:check --tag` passes, tag does not already exist) before building or publishing, so that accidental releases from feature branches or duplicate tags are impossible.
16. As a maintainer testing changes to the release workflow, I want to run `workflow_dispatch` on `main` without providing a release tag (dry-run mode), so that I can verify both platforms build and package cleanly and warm the `main` release cache without creating a tag or GitHub Release.
17. As a maintainer triggering a release via `workflow_dispatch` with a release tag, I want the annotated tag `vX.Y.Z` to be created on the verified commit only after all platform builds and updater asset verifications succeed (or safely before/with draft release per Tauri Action requirements) and the draft published atomically, so that failed builds never leave broken public releases behind.
18. As a maintainer who prefers the traditional git tag workflow, I want `git push origin vX.Y.Z` to remain fully supported as a fallback release trigger and to read any warm release cache saved on `main`, so that my existing muscle memory never breaks.
19. As a maintainer running Windows release builds with cache saving enabled on `main`, I want lingering `vctip.exe` processes to be terminated before the post-job cache save runs, so that Windows cache saves succeed reliably without marking green release runs red.

### 治理与知识库同步
20. As a future contributor or AI agent maintaining this fork, I want `AGENTS.md` and `codewiki/fork-decisions.md` updated in the same change with the new `macos-tests` trigger rule, the `workflow_dispatch` release path, and the empirical root-cause record (`[Fork-016]`), so that repository docs always match live CI behavior.

---

## Implementation Decisions

### 1. Rust 依赖缓存统一升级与防回归策略
- 所有使用 `swatinem/rust-cache` 的工作流（测试工作流与发布工作流）统一升级至 **`v2.9.2`**，并沿用仓库既有的全长度提交 SHA 锁定规范（`6323deb102c322ba6fcbdcafc7e3dddab59af2b6`），不采用浮动 tag。
- 明确拒绝升级至 `v2.9.3`，以规避其对超过 7 天的局部匹配缓存整批误删的上游回归（`Swatinem/rust-cache#408`）。
- 在发布工作流中，为 `swatinem/rust-cache` 配置独立于 `job_id` 的跨触发共享键（如按平台区分的 release 缓存键）并设置仅在 `refs/heads/main` 保存缓存（`save-if: ${{ github.ref == 'refs/heads/main' }}`），同时在 Windows Job 末尾复用测试工作流已验证的 `vctip.exe` 终止步骤（`continue-on-error: true`），防止 Windows 文件句柄占用导致缓存保存失败。

### 2. Release 流水线编译去重与 CLI 产物强校验
- 从发布工作流的构建矩阵中移除两处冗余步骤：
  - 删除仅在 Windows 运行的 `cargo check` 冒烟步骤；
  - 删除位于 Tauri 构建之前、单独执行 `cargo build --release --bin skills-master-cli` 的前置步骤。
- 依赖 Tauri 构建在执行桌面打包时自动注入 `--features tauri/custom-protocol --bins` 的官方机制，在单次 Cargo release 编译内同步产出桌面主程序与 CLI 二进制，并将 CLI 随桌面安装包一同打入。
- 在构建完成后（无论干跑还是正式发版）新增统一的 **CLI 产物与版本校验步骤**：检查对应 target release 目录下的 `skills-master-cli`（Windows 为 `.exe`）存在、可执行，且 `--version` 输出包含当前 `package.json` 版本号；校验失败直接阻断后续上传与发布。

### 3. 桌面库产物类型精简
- 在核心 Rust 包配置中将库目标的 `crate-type` 从 `["staticlib", "cdylib", "rlib"]` 精简为 `["rlib"]`，保留库名 `app_lib` 及双可执行入口（桌面主程序与 CLI）不变，不改动任何 Rust 源码逻辑与依赖项。

### 4. Runner 系统开销优化
- **Windows Defender 排除**：在测试工作流与发布工作流的 Windows Job 中，于检出代码后、依赖安装与编译前增加 PowerShell 容错步骤（`continue-on-error: true`），排除工作区目录、Runner 临时目录与 Cargo 目录，避免杀毒实时扫描阻塞编译及密集 `git.exe` 测试。
- **Linux 系统依赖**：在测试与发布工作流的 Ubuntu Job 中为 `apt-get install` 增加 `--no-install-recommends`，减少无关推荐包下载与解压时间（保留既有必需开发库与 `xdg-utils`）。
- **前端依赖安装**：在前端工作流与发布工作流中将 `npm ci` 调整为 `npm ci --prefer-offline --no-audit --no-fund`。

### 5. `macos-tests` 触发条件收口
- 将测试工作流中 `macos-tests` 的运行条件收口为仅在 `workflow_dispatch` 或 PR 带有 `run-macos` 标签时执行，不再随每次 `push: main` 自动触发。
- `windows-tests` 与 `linux-tests` 维持在 `pull_request`、`push: main` 与 `workflow_dispatch` 上运行，持续为 `main` 刷新双平台依赖缓存。

### 6. Release 流水线 `workflow_dispatch` 增强与双模式兼容（Phase 2）
- 发布工作流同时支持两类触发路径，共享同一套构建与验签逻辑：
  - **路径 A（推荐日常发版：`workflow_dispatch` 运行于 `main`）**：
    - 提供可选输入参数 `release_tag`（默认空字符串，格式 `vX.Y.Z`）。
    - **当 `release_tag` 为空（干跑 + 预热缓存模式）**：允许运行于 `main` 或任意分支；执行完整版本一致性检查、前端构建、Tauri 双平台打包与 CLI 存在性/`--version` 校验，但不创建 tag、不创建/上传 GitHub Release，并在 `main` 上保存热缓存。
    - **当 `release_tag` 非空（正式发版模式）**：
      1. **前置门禁 Job（轻量 Ubuntu Job，先于双平台重构建执行，快速失败）**：强制校验触发分支必须为 `refs/heads/main`、工作区提交与 `release_tag` 通过 `npm run release:check -- --tag <release_tag>`（5 文件版本一致 + 双语 CHANGELOG 非空）、且远端尚不存在同名 tag；校验通过后在当前 `GITHUB_SHA` 上创建并推送 annotated tag `vX.Y.Z`（指向该已验证提交，使用仓库自带 `GITHUB_TOKEN` 与 `contents: write` 权限，且为防触发重复的 `push: tags` 流水线，注意 GitHub Actions 使用默认 `GITHUB_TOKEN` 推送的 tag 本身不会递归触发 `on: push: tags`，仍需在构建 Job 中以统一的有效 tag 变量驱动发布）。
      2. **双平台构建 Job（仍在 `refs/heads/main` 缓存作用域下执行）**：复用前置门禁解析出的有效 tag、版本与变更日志提取逻辑，执行 Tauri 构建、上传 Draft Release 产物与独立 CLI 二进制，并在构建完成后将 release Rust 缓存与 npm 缓存写回 `refs/heads/main`。
      3. **验签与公开 Job**：沿用既有 `verify-updater-assets` 与 `publish-release`，针对有效 tag 校验 `latest.json`、`*.sig`、双平台更新条目及双平台 CLI 资产全部齐备后，将 Draft Release 公开；若任一平台构建或验签失败，公开步骤不执行，且在失败处理说明中明确回滚方式（删除未公开的 Draft 与对应未发布 tag，或在修复后按版本规范递增补丁号）。
  - **路径 B（向后兼容：`push: tags: ['v*']`）**：
    - 保持原有本地打 annotated tag 并 `git push origin vX.Y.Z` 的发版链路完全可用；有效 tag 直接取 `github.ref_name`，跳过 tag 创建，只读复用 `main` 上已预热的 release 缓存，执行完全一致的构建、CLI 校验、上传、验签与公开流程。

### 7. 严格执行流程（供新对话按序执行）
1. **环境核对与切分支**：
   - 运行 `git status`、`git branch --show-current` 与 `git remote -v`，确认当前位于 `main`、工作区仅有本 Spec 文档（无其他未提交修改）、`origin` 指向 `Pathto1804/skills-master`、`upstream` 推送已禁用。
   - 从 `main` 切出短分支 `chore/ci-and-release-speedup`。
2. **实施配置与工作流修改**：
   - 修改核心 Rust 包的 `crate-type`；
   - 按本 Spec 更新测试工作流、前端工作流与发布工作流（含 Phase 1 全部项与 Phase 2 `workflow_dispatch` 双模式能力）；
   - 核对所有 YAML 语法、条件表达式、环境变量引用（特别是 `effective_tag` / `is_release` 在 `push: tags`、`workflow_dispatch` 有 tag、`workflow_dispatch` 无 tag 三种上下文中的行为一致性，以及 `PREV_TAG` 计算在 `main` 上尚未打 tag vs 已打 tag 时的边界）。
3. **同步治理文档与 CodeWiki**：
   - 更新 `AGENTS.md` §8.2（说明 `macos-tests` 触发调整，以及 `workflow_dispatch` 预热/发版与 `push: tags` 兼容的发版规则）；
   - 在 `codewiki/fork-decisions.md` 追加 `[Fork-016]`，记录实测基线数据、各项改造决策、`v2.9.2` 选型理由、脆性假设与回滚路径，并回链本 Spec 文档。
4. **本地自动化验证**：
   - 依次运行 `npm run lint`、`npm test`、`npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml`，全部通过且确认无临时文件残留。
5. **代码自检与本地原子提交**：
   - 审查完整 `git diff` 与 `git status`，确认仅包含本次变更文件与本 Spec 文档；
   - 在 `chore/ci-and-release-speedup` 分支执行本地原子 `git commit`（沿用 `chore(ci): ...` 风格）。
   - **暂停推送**：在汇报中给出 `commit hash`、变更清单与本地验证结果，等待用户明确授权 `git push` 与创建 PR。
6. **远端 CI 实测与验收（获用户授权后执行）**：
   - 推送分支至 `origin` 并在 `Pathto1804/skills-master` 创建 PR（显式 `--repo Pathto1804/skills-master`）；
   - **缓存命中率实测**：待首次 PR CI 通过（或合入 `main` 写入 `v2.9.2` 缓存）后，在后续一次运行日志中核对 `Compiling` crate 数量是否从 `272 / 365` 骤降至 `< 15`，并记录 Windows Defender 排除前后的测试执行时间对比；
   - **Release 干跑验收**：合入 `main` 后，在 `main` 上触发一次不带 `release_tag` 的 `workflow_dispatch` 干跑，核对双平台 `tauri build` 自动产出 `skills-master-cli[.exe]`、CLI `--version` 校验通过、未产生多余 tag/Release、Windows 缓存保存成功，并向用户汇报前后实测耗时对比。

---

## Testing Decisions

本次改造作用域完全限定于 CI/Release 工作流与 Rust 包构建配置，**不新增人造单元测试或业务 Mock 层**，全部采用最高层的真实构建、真实 CI 日志与真实干跑验收接缝：

### 1. 本地构建与测试接缝（提交前必跑）
- **前端与版本一致性门禁**：执行 `npm run lint`、`npm test`、`npm run build`，验证前端与版本校验脚本不受影响。
- **Rust 全量编译与单测**：执行 `cargo test --manifest-path src-tauri/Cargo.toml`，验证将 `app_lib` 精简为 `rlib` 后，桌面主程序、`skills-master-cli` 与全部 700+ 单测编译、链接和执行均 100% 通过。

### 2. PR CI 实测验收接缝（推送 PR 后必查）
- **缓存有效性断言**：对比改进前基线（Windows 重编 272 crates / Linux 重编 365 crates）与改进后二次缓存命中日志，要求第三方依赖重编数为 0（总 `Compiling` 数仅剩 workspace crate 及极少数直接受影响目标），否则启用 `CARGO_TERM_VERBOSE=true` 定位具体 `Dirty` 原因。
- **Windows 测试耗时对比**：记录 Defender 排除后 `cargo test` 执行阶段耗时与基线 `129s` 的差值，如实记录生效或被 Runner 策略忽略的结果。
- **`macos-tests` 条件验证**：确认普通 PR 与合并 `main` 后 `macos-tests` 被正确跳过，`main` 不再因 macOS 排队标红。

### 3. Release 流水线干跑与发布接缝（合入 `main` 后必查）
- **无 tag 干跑（`workflow_dispatch`, `release_tag=""`）**：验证双平台在不执行 `Windows smoke check` 与前置 `Build CLI binary` 的情况下，由 `tauri build` 单次编译产出完整安装包与 `skills-master-cli[.exe]`，CLI `--version` 校验通过，且不触发 Draft 创建、上传、验签与公开步骤，同时在 `main` 上成功保存双平台 release 缓存。
- **二次干跑或下一次正式发版**：验证 `main` 上第二次运行时 `swatinem/rust-cache` 命中 `release-*` 缓存，且总耗时达到预期压降目标；正式发版时验证既有 `verify-updater-assets` 门禁全绿（`latest.json`、`*.sig`、双平台更新条目与双平台 CLI 资产齐备）。

---

## Out of Scope

- 不引入第三方远端构建缓存服务（如 `sccache` + Cloudflare R2 / AWS S3 / Magic Cache）或自建 Self-Hosted Runner。
- 不修改 Rust 业务代码、不裁剪或重构现有 700+ 单元测试用例（如后续 Windows `129s` 测试耗时仍需压降，另开独立优化任务）。
- 不裁剪现有桌面安装包格式（保留 Windows NSIS + WiX `.msi` 与 Linux `.deb` + `.rpm` + `.AppImage`）。
- 不调整 SQLite Schema（`LATEST_VERSION = 9`）、`.skills-manager/` 同步元数据协议、版本号或 `CHANGELOG` 条目。
- 不恢复 macOS 打包、签名或公证流程（沿用 `[Fork-007]` 决议）。

---

## Further Notes

### 关键实测基线（用于验收前后对比）
- **PR `Test`（缓存失效态）**：Windows `6m15s – 7m06s`（编译 `3m17s – 4m12s`，测试 `2m09s`）；Linux `2m58s – 4m11s`（编译 `1m45s – 2m43s`，测试 `25s`）。
- **PR `Frontend`**：`1m53s`（其中 `npm ci` `57s`）。
- **Release `v0.1.1`**：Windows `17m37s`（`cargo check` `3m39s` + CLI release `8m14s` + Tauri 重编与打包 `3m50s`）；Linux `9m04s`（CLI release `4m23s` + Tauri 重编与打包 `3m31s`）。
- **Release `v0.1.2`**：Windows `13m10s`；Linux `12m53s`。

### 风险边界与回滚方案
1. **单步可逆**：本 Spec 全部改动均位于工作流 YAML、1 行 `Cargo.toml` 配置与文档，无外部数据迁移；任一优化若实测异常，可精确 `git revert` 对应提交恢复。
2. **CLI 打包兜底**：若某个未来版本的 `@tauri-apps/cli` 不再默认传 `--bins` 导致未生成 `skills-master-cli`，新增的 CLI 存在性与 `--version` 守卫会在上传与公开之前立即中止流水线，避免发布残缺版本。
3. **发版 tag 边界（Phase 2）**：在 `workflow_dispatch` 正式发版模式下，需特别注意 `Extract changelog` 计算 `PREV_TAG` 时已将 `CUR_TAG` 纳入已合入 tag 排序逻辑（或排除自身）；前置门禁打完 tag 后，构建 Job 应使用 `ref: ${{ needs.prepare.outputs.sha }}` 或 `fetch-depth: 0` 拉取最新 tag 引用，确保 `PREV_TAG...CUR_TAG` 对比区间与历史 `push: tags` 行为 100% 一致。
4. **远端安全红线**：所有 `gh workflow run`、`gh pr create`、`git push` 操作必须显式指向 `Pathto1804/skills-master` / `origin`，严禁触碰 `upstream`。
