# Spec: Windows NSIS 安装程序支持单用户/全用户切换、提权与中英文向导

> **状态**：`archived`（已落地于 `v0.1.2`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行交接上下文（供新对话直接承接实现）**
> - **关联文档**：领域术语表 [CONTEXT.md](../../CONTEXT.md) · 模块映射 [codewiki/modules.md](../modules.md) · 决策日志 [codewiki/fork-decisions.md](../fork-decisions.md)（参考 `[Fork-004]`、`[Fork-007]`、`[Fork-009]`、`[Fork-014]`）· 工程与远端规范 [AGENTS.md](../../AGENTS.md) · 审查清单 [REVIEW.md](../../REVIEW.md)
> - **方案拍板（已获用户批准）**：保留 Windows 端 `setup.exe`（NSIS）与 `.msi`（WiX）并行构建（`bundle.targets: "all"`），升级 NSIS 配置：
>   1. 启用 `installMode: "both"`，使 `*-setup.exe` 在安装向导中提供「仅为当前用户安装 / 为此电脑所有用户安装」二选一，并支持自定义安装路径与提权安装至 `Program Files`；
>   2. 启用内置多语言 `languages: ["English", "SimpChinese"]`（不开启 `displayLanguageSelector`，按 Windows 系统语言自动切换简体中文或英文，其他系统语言兜底英文）；
>   3. 保持端内更新器默认 Windows 模式（`passive`）不变，不改动 Release 流水线的 `latest.json` 双格式分发逻辑与任何运行时数据目录。
> - **开发分支与合入路径（`AGENTS.md §8.2`）**：本次改动涉及 `src-tauri/**`（Tauri 打包配置）。新对话启动后先核对 `git status`，从当前本地 `main` 切出短分支 `feat/nsis-install-mode-both` 单阶段完成，并将本 Spec 文档纳入同一分支一起提交；本地完成验证（`npm run lint`、`npm run build`、`cargo check --manifest-path src-tauri/Cargo.toml`、`cargo test --manifest-path src-tauri/Cargo.toml`，以及可选的本机 NSIS 打包手工验收）后，待用户明确授权再推送至 `origin` 并在 `Pathto1804/skills-master` 创建 PR（显式 `--repo Pathto1804/skills-master`）验证双平台 CI。**严禁在 `main` 上直接开发，严禁向 `upstream`（`xingkongliang/skills-manager`）推送或提 PR，未获用户明确授权不得执行 `git push`。**
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：必须在同一分支/提交内同步更新 `codewiki/fork-decisions.md`（追加 `[Fork-015]` 记录本次 NSIS `both` + 中英文向导决策、UAC 权衡、旧版 `HKCU` → `HKLM` 切换提示并回链本 Spec，不篡改历史 Spec 原文）。

---

## Problem Statement

当前 **Skills Master** 的 Windows `*-setup.exe`（NSIS）安装包未显式配置 `bundle.windows.nsis`，导致面向 Windows 用户的安装体验存在两项限制：

1. **安装作用域被锁定在当前用户目录**：NSIS 默认采用 `currentUser` 模式，固定安装到 `%LOCALAPPDATA%\skills-master`（注册表写入 `HKCU`），用户无法在 `setup.exe` 向导中自由选择「为此电脑所有用户安装」并提权安装到 `C:\Program Files\skills-master`（`HKLM`）或其他系统级路径。
2. **安装向导仅支持英文**：中文 Windows 用户运行 `*-setup.exe` 时只能看到全英文向导界面，缺少简体中文安装体验。

---

## Solution

采用 Tauri v2 官方内置的 Windows NSIS 打包能力，零自定义 `.nsi` 脚本、零 Rust/前端运行时改动，完成以下升级：

1. **双模式安装与自动提权**：
   - 将 Windows NSIS `installMode` 配置为 `"both"`。
   - 安装向导自动新增安装作用域选择页，允许用户自由选择「仅为当前用户安装」（默认 `%LOCALAPPDATA%\skills-master`、`HKCU`）或「为此电脑所有用户安装」（默认 `C:\Program Files\skills-master`、`HKLM`），并继续支持自定义安装目录/盘符。
   - 安装包启动时触发 Windows UAC 提权以具备全用户写入能力。
2. **单包内置中英文向导**：
   - 将 Windows NSIS `languages` 配置为 `["English", "SimpChinese"]`，复用 Tauri Bundler 内置的 `English.nsh` 与 `SimpChinese.nsh`。
   - 保持 `displayLanguageSelector` 为默认关闭（`false`），避免启动前多弹一个语言选择对话框：简体中文 Windows 自动显示简体中文向导，英文及其他语言 Windows 自动显示英文向导。
3. **保持更新链路、多格式隔离与运行时只读目录兼容**：
   - 保持全目标打包（同时产出 NSIS `*-setup.exe` 与 WiX `*.msi`）与签名更新产物生成不变；线上 `latest.json` 已通过 `windows-x86_64-nsis` 与 `windows-x86_64-msi` 将两类安装来源的端内自动更新完全隔离，互不串线。
   - 保持端内更新器在 Windows 下的默认 `passive` 执行模式（绝不改为 `quiet`），确保更新阶段能正常弹出 UAC 完成覆盖安装。
   - 保持所有运行时可写数据（SQLite 数据库、配置、中央技能库、日志、CLI 桥接副本）全部位于用户目录，安装目录保持只读访问，普通用户权限运行 `Program Files` 下的程序零权限冲突。

---

## User Stories

### 安装作用域与提权
1. As a Windows administrator user, I want the `setup.exe` installer to let me choose between "Only for me" and "Anyone who uses this computer", so that I can decide whether to install Skills Master per-user or machine-wide from a single installer.
2. As a Windows user installing for all users, I want the `setup.exe` installer to request UAC elevation and default to `Program Files` (writing `HKLM` metadata), so that every user account on the machine can launch Skills Master cleanly.
3. As a Windows user installing only for myself, I want to be able to choose "Only for me" inside the `setup.exe` wizard (defaulting to `%LOCALAPPDATA%` and writing `HKCU` metadata), so that I can keep a user-scoped installation when desired.
4. As a Windows user who does not want applications on the C drive, I want to customize the installation directory inside the `setup.exe` wizard, so that I can place the application binaries on another drive or folder.

### 多语言安装向导
5. As a Simplified Chinese Windows user, I want the `setup.exe` wizard to automatically display in Simplified Chinese without an extra language-picker popup, so that the installation steps and scope choices are immediately readable in my system language.
6. As an English Windows user, I want the `setup.exe` wizard to automatically display in English without an extra language-picker popup, so that the installation experience remains clean and native.
7. As a Windows user running an OS language other than Simplified Chinese or English, I want the `setup.exe` wizard to fall back cleanly to English, so that the installer remains universally understandable.

### 运行时只读目录兼容与多用户隔离
8. As a standard (non-admin) Windows user launching Skills Master from `Program Files`, I want the app, SQLite database, Central Library, and settings to work normally without admin rights, so that machine-wide installation does not require running the app elevated.
9. As a Windows user running Skills Master from `Program Files`, I want the CLI bridge to copy `skills-master-cli` from the read-only install directory into my user home bin directory and stamp its version cleanly, so that AI agents can invoke the CLI without permission errors.

### 端内自动更新与格式隔离
10. As a Windows user who installed Skills Master via `setup.exe`, I want in-app auto-updates to fetch the NSIS `setup.exe` artifact (via the NSIS platform entry in `latest.json`) rather than the `.msi` artifact, so that upgrades overwrite my existing installation instead of creating duplicate entries.
11. As a Windows user who installed Skills Master via the `both`-mode `setup.exe`, I want clicking "Install Update" in Settings to prompt for UAC and complete the passive upgrade in place, so that I can stay up to date without manually downloading releases.
12. As a Windows user who cancels the UAC prompt or lacks admin privileges during an in-app update, I want the app to surface the existing update failure feedback and fall back to opening the release download page, so that the failure is transparent and recoverable.
13. As a Windows user who installed Skills Master via `.msi`, I want the release pipeline to continue shipping `.msi` and its separate MSI updater entry in `latest.json`, so that existing MSI users are unaffected.

### 历史单用户升级兼容
14. As a Windows user upgrading from an earlier `currentUser`-only `setup.exe` installation (`v0.1.0`/`v0.1.1`) via the new `both`-mode `setup.exe` while selecting "Only for me", I want the installer to upgrade my existing `HKCU` installation cleanly.
15. As a Windows user switching from an earlier `currentUser` installation (`HKCU`) to an "All users" installation (`HKLM`), I want clear documentation/ADR guidance noting that the previous `HKCU` installation should be uninstalled first to avoid two co-existing entries in Windows Apps & Features.

---

## Implementation Decisions

### 1. 打包配置变更
- 在 Tauri 应用打包配置的 Windows NSIS 节中新增两项官方配置：
  - 安装模式设为 `"both"`（双模式：支持当前用户与所有用户二选一并启用提权）。
  - 语言列表设为 `["English", "SimpChinese"]`（英文置首作为其他系统语言兜底，简体中文系统自动匹配 `SimpChinese`），保持语言选择弹窗为默认关闭状态，不引入自定义语言文件或自定义 NSIS 模板。
- 保持既有打包目标策略（全目标，保留 WiX `.msi`）与更新器签名产物配置不变，不修改版本号与变更日志。

### 2. 更新器与运行时边界
- 保持 Tauri Updater 插件在 Windows 下的默认 `passive` 更新模式，**严禁**配置为 `quiet`。
- 不改动 Release 流水线的产物上传、`latest.json` 生成及平台签名门禁（`windows-x86_64-nsis` 与 `windows-x86_64-msi` 保持双轨并存）。
- 零 Rust 业务代码改动、零前端改动、零依赖变更、零 SQLite Schema 或 `.skills-manager/` 元数据变更（此前已确认运行时所有 `current_exe` 使用均为只读访问，无需权限适配）。

### 3. 严格执行流程（供新对话按序执行）
1. **环境与分支检查**：核对 `git status` 与 `git branch --show-current`，确认本 Spec 文件存在且工作区无无关改动；从 `main` 切出短分支 `feat/nsis-install-mode-both`。
2. **最小实现**：更新 Tauri 配置中的 Windows NSIS 节，仅加入上述 `installMode` 与 `languages` 配置。
3. **CodeWiki 同步**：在 Fork 决策日志中追加 `[Fork-015]`，记录背景、配置决策、UAC 权衡（安装与端内更新均触发 UAC）、旧版 `HKCU` → `HKLM` 切换前需先卸载旧版的说明、回滚方式及影响文件，并回链本 Spec。
4. **本地自动化验证**：依次执行前端 lint/配置校验、前端生产构建、Rust 编译检查与测试套件，全部通过且无临时文件残留。
5. **可选 Windows 本地打包实测**：若本机具备 NSIS 打包条件，可执行单目标 NSIS 打包并按下方手工验收清单抽查（若缺少工具链或用户跳过，须在汇报中如实标注为未本地打包实测，交由 Windows CI/发版阶段验收）。
6. **原子提交与远端红线**：按 `AGENTS.md` 与 Git 协议审查 `git diff` 与 `git status`，在 `feat/nsis-install-mode-both` 分支完成本地原子提交（纳入配置改动、本 Spec 文档与决策日志）；**不擅自 `git push`**，在最终汇报中给出 `commit hash`、验证结果，等待用户明确授权后再推送至 `origin` 并在 `Pathto1804/skills-master` 创建 PR。

---

## Testing Decisions

本变更仅涉及 Tauri 打包配置与治理文档，**不新增人造单元测试或 mock 层**，全部使用最高层的真实配置 Schema 校验与安装包行为验收接缝：

### 1. 自动化配置与构建校验接缝（必跑）
- **前端与发布配置一致性门禁**：运行项目既有 lint 与版本/配置校验链及前端生产构建，确认未破坏项目一致性门禁。
- **Tauri / Rust 编译期 Schema 校验**：运行 Rust 编译检查与既有测试套件，利用 `tauri-build` 在编译期对 Tauri 打包配置执行完整 Schema 解析验证（确保 `windows.nsis.installMode` 与 `windows.nsis.languages` 键值合法）。

### 2. Windows 真实安装包行为验收接缝（手工 / 发版前）
- **中文向导与双模式界面**：在简体中文 Windows 上运行构建产出的 `*-setup.exe`，确认弹出 UAC、向导自动以简体中文展示（无多余语言选择框），且包含「仅为当前用户 / 为此电脑所有用户」选择页与自定义目录页。
- **全用户安装与普通权限运行**：选择「为此电脑所有用户安装」至 `C:\Program Files\skills-master`，以普通用户权限启动 Skills Master，验证主界面加载、中央库读写、CLI 桥接复制到用户主目录并写入 `.version` 均正常。
- **单用户安装路径**：选择「仅为当前用户安装」，验证默认路径指向 `%LOCALAPPDATA%\skills-master` 且注册表写入 `HKCU`。
- **端内自动更新闭环（发版后）**：从 `setup.exe` 安装的版本在设置页触发更新，验证更新器拉取 `windows-x86_64-nsis` 对应的 `*-setup.exe`、弹出 UAC 并完成被动覆盖升级；取消 UAC 时正确展示更新失败提示并回退打开下载页。

---

## Out of Scope

- 不编写自定义 `.nsi` 模板，不定制安装向导侧边图/页眉图或安装钩子。
- 不修改 WiX `.msi` 配置（不启用 `enableElevatedUpdateTask`，不新增多语言 `.msi`）。
- 不引入常驻后台 Windows 更新服务以绕过 UAC。
- 不更改应用运行时数据存储路径（数据库、配置、中央库仍按用户隔离）。
- 不调整应用版本号或 `CHANGELOG`（发版时按 `AGENTS.md §4.8` 独立走 `chore/release-vX.Y.Z` 流程）。

---

## Further Notes

- **已知 UAC 行为**：NSIS `installMode: "both"` 会在安装包启动时统一请求管理员权限，因此即使安装时选择「仅为当前用户」，首次安装与后续端内自动更新均会触发一次 UAC 确认。
- **旧版切换提醒**：已通过 `v0.1.0`/`v0.1.1`（`currentUser` / `HKCU`）安装的用户，若希望改用「所有用户（`HKLM`）」安装，应先卸载旧版再运行新版 `*-setup.exe`，避免 Windows 应用列表与开始菜单中出现两份并存条目；若继续选择「仅为当前用户」或通过端内自动更新，则会直接覆盖原 `HKCU` 安装。
- **回滚策略**：如需恢复零 UAC 无感自动更新，仅需移除 Tauri 配置中的 `bundle.windows.nsis.installMode`（回归默认 `currentUser`），零数据迁移、零破坏性影响。
