# 更新日志

**Skills Master** 的所有显著变更都将记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

> `0.1.0` 之前的版本属于上游 [Skills Manager](https://github.com/xingkongliang/skills-manager) 项目（基于 [`v1.45.0`](https://github.com/xingkongliang/skills-manager/blob/v1.45.0/CHANGELOG-zh.md) 分叉）。

## [0.1.3] - 2026-12-28

### 发布概览
- 重大功能与上游对齐版本：落地本地技能基线快照、应用内 CodeMirror 6 编辑与统一 Diff / 三方 Merge Review 工作台，并选择性跟进上游 Skills Manager `v1.46.0`–`v1.51.0` 的 P0/P1/P2 能力（SQLite `v10` `skill_notes`、3 个新 Agent、共享目录展示、历史 Git 仓库、装完即添加 Agent、`⌘K` 搜 Agent/备份页、`AgentDots`、单行 `FilterMenu`、`HeldBackDialog` 以及 `PresetBar`/`PresetMenu` 升级）。

### 用户可见更新
- **本地编辑、基线快照与三方合并工作台** — 支持应用内 CodeMirror 6 编辑（源码/分屏切换不丢光标与撤销栈）、单滚动统一/并排 Diff 预览与来源差异一键编辑，并提供无缝三方 Merge Review 工作台；本地自定义技能在自动更新与批量更新中受保护，不再被静默覆盖。
- **新 Agent 与解析兼容修复** — 新增 Freebuff CLI、CodeArts Doer、Rovo CLI 适配器（无默认项目目录不再误指项目根）；Cursor / `grok` 显示名更新为 Grok Build / Grok Build CLI；支持仅 CLI 安装的 Antigravity 检测；修复 `SKILL.md` frontmatter 值内含 `---` 截断与 UTF-8 BOM 解析失败；恢复 macOS 标题栏双击最大化并修复西里尔字母字距。
- **Skill 本地备注** — 支持从卡片菜单、列表或详情页为技能添加单行本地备注（支持搜索，仅存本机数据库，不写入 `SKILL.md` 或 Git 备份）。
- **共享目录与仓库新增提示** — Agent 页面展示额外读取的共享目录（含 OpenCode 读取 `~/.agents/skills`）并提供只读徽章与来源筛选，设置页卡片展示只读 `read_by` 提示；技能库提示已追踪 Git 仓库的新增技能（`new_in_repo`），并修复启动自动更新重复触发问题。
- **安装与添加 Agent 提速** — 「Git 安装」页列出安装过的仓库胶囊，一键预览且绝不向输入框或标题泄露内嵌凭据；`BatchImportDialog` 改为满 4 项即显示搜索、未安装项置顶且防误重装全选。安装完成后提供「添加到 Agent」一键操作（排行榜已安装项提供 `+ Agent` 按钮），并记忆上次选中的 Agent。
- **界面降噪与 Preset 防误触** — `⌘K`/`Ctrl+K` 命令面板支持搜索已启用 Agent 与备份页，侧边栏新增搜索按钮；工作区与项目页隐藏正常已托管 `in_sync` 胶囊，托管移除图标区分改为 `Unlink`。卡片改用 `AgentDots` + `+` 弹窗切换 Agent；技能库将 Channel/Source 收拢为 `FilterMenu`（保留独立 `PresetPicker` 与 `customizedOnly`），支持运行期筛选记忆、新增 `updatesOnly` 与 `HeldBackDialog` 汇总被拦更新，描述改为两行。`PresetBar` 改为逻辑计数与点击展开菜单防误触，总览页收拢为轻量 `PresetMenu`。手动备份现会为自动备份已推送的 `HEAD` 补打版本标签。

### 开发者与治理更新
- 选择性同步上游 Skills Manager `v1.46.0`–`v1.51.0`（`#14`–`#20`）；暂缓 `@tauri-apps/cli ^2.13.1`（`#748`）与 Linux AppImage `open = "5"`（`#750`）。
- **SQLite Schema `v9 → v10`**：新增 `skill_notes` 表（无外键以跨越 reindex/restore 保留记录），保持与上游 `v1.46+` 兼容（`legacy_migration.rs` 校验 `user_version <= LATEST_VERSION`）。
- **CLI 变更（`skills-master-cli`）**：`list`/`show`/`status` 对多 Skill bundle 暴露 `children` 并在 `--query` 中匹配；新增 `skills note <skill> [text] [--dry-run]` 并在 `skills show` 输出 `note`；`skills check` 新增 `new_in_repo`、`agents list` 新增 `also_reads`/`read_by`；修正 `--help` 中 `deployed_to` 契约描述；`BatchUpdateSkillsResult.held_back` 升级为 `held_back_ids` 并保留 `skipped_customized`。
- **CI 与治理**：提速 PR CI 与 Release 工作流（`#14`），新增每周定时 macOS 兼容性巡检（`#15`）；同步记录 `[Fork-018]`–`[Fork-032]` 至 `codewiki/fork-decisions.md`。

## [0.1.2] - 2026-12-17

### 发布概览
- 补丁版本：升级 Windows NSIS 安装程序（`*-setup.exe`）为单用户 / 全用户双模式并启用 UAC 提权与简体中文/英文自动向导，同时修复安装至 `Program Files` 后端内自动更新因未提权导致的写入失败问题。

### 用户可见更新
- **Windows NSIS 单用户 / 全用户切换与提权更新** — `*-setup.exe` 启用 `installMode: "both"`，安装向导支持自由选择「仅为当前用户安装」（`%LOCALAPPDATA%\skills-master`、`HKCU`）或「为此电脑所有用户安装」（`C:\Program Files\skills-master`、`HKLM`）及自定义安装目录；全新安装与端内 `passive` 自动更新均会弹出 UAC 提权，解决全用户安装至 `Program Files` 后更新报 `Error opening file for writing` 的问题。
- **简体中文与英文安装向导** — 内置 `English` 与 `SimpChinese` 安装向导语言且不弹额外语言选择框，简体中文 Windows 自动显示简体中文向导，英文及其他系统语言自动兜底英文。
- **旧版单用户（`HKCU`）迁移提醒** — 若此前已通过 `v0.1.0`/`v0.1.1`（`HKCU`）安装并希望改为「为此电脑所有用户（`HKLM`）」安装，建议先卸载旧版再运行新版 `*-setup.exe`，避免 Windows 应用列表中出现两份并存条目。

### 开发者与治理更新
- 在 `src-tauri/tauri.conf.json` 的 `bundle.windows.nsis` 配置 `installMode: "both"` 与 `languages: ["English", "SimpChinese"]`，保持 `bundle.targets: "all"`、`latest.json` 双格式隔离（`windows-x86_64-nsis` / `windows-x86_64-msi`）及 Windows 更新器 `passive` 模式不变（`[Fork-015]`）。
- 已在 `codewiki/fork-decisions.md` 记录 `[Fork-015]` 及关联规格文档（`codewiki/specs/windows-nsis-install-mode-both.md`）；SQLite `LATEST_VERSION = 9`、元数据 `SCHEMA_VERSION = 1` 与 `MERGE_PROTOCOL_VERSION = 2` 保持不变。

## [0.1.1] - 2026-12-16

### 发布概览
- 补丁版本：新增三态网络代理（「沿用系统代理」/「手动代理」/「直连」）并将系统代理透传至 Git、HTTP 请求与端内更新器；更新检查改用免限流主源并提供准确错误反馈；Preset 部署弹层按入口精确预选。

### 用户可见更新
- **三态网络代理与系统代理支持** — 设置页提供「沿用系统代理」「手动代理」「直连」三种模式。系统代理模式每次请求实时探测，优先环境变量，其次读取 OS 系统代理（Windows 注册表、macOS `scutil`、Linux `gsettings`），统一作用于 skills.sh、GitHub、站点型技能下载、系统 Git 与端内更新器；仅配置 PAC 时不执行脚本并提示暂不支持。
- **共享代理下的稳定更新检查** — 「检查更新」优先请求 `releases/latest/download/latest.json`（不受 GitHub 匿名 API 每小时 60 次限流约束），仅在失败时回退 Releases API，并明确区分 `403`/`429` 限流与 HTTP 状态错误，不再抛出失真的解析错误。
- **准确的检查更新错误提示** — 「检查更新」失败时提示「检查更新失败。」并在 Toast 描述中附带底层错误原因，同时将原始错误输出到控制台，不再误报自动更新失败或打开下载页；「安装更新」失败仍保留原有的浏览器下载页回退。
- **端内更新器使用系统代理** — 处于「沿用系统代理」模式时，Windows、macOS、Linux 的端内更新器都会收到解析出的 HTTP/HTTPS/SOCKS 代理，系统级代理环境下也能完成端内下载安装。
- **Preset 部署弹层精确预选** — 从 Agent 胶囊打开 Preset 部署弹层时会预选该 Agent；从头部按钮打开时默认不选任何 Agent，保持显式部署。

### 开发者与治理更新
- 新增 `core::proxy` 三态代理模块与非敏感配置键 `settings.proxy_mode`，零 Schema 变更（`[Fork-012]`）。
- 更新检查双源、更新器代理透传与 Preset 部署预选已同步记录至 `codewiki/`（`[Fork-012]`、`[Fork-013]`、`[Fork-014]`）；SQLite `LATEST_VERSION = 9`、元数据 `SCHEMA_VERSION = 1` 与 `MERGE_PROTOCOL_VERSION = 2` 保持不变。

## [0.1.0] - 2026-12-15

### 发布概览
- **Skills Master** 首个独立版本（基于 Skills Manager `v1.45.0` 分叉），完成与原版的共存隔离、非破坏性快照迁移、统一系统 Git 传输引擎、独立签名更新链路、显式成组编排工作台，以及「技能库 / Preset / 显式部署」解耦重构。

### 用户可见更新
- **独立品牌与完整共存隔离** — 使用独立的应用标识（`com.skillsmaster.desktop`）、中央仓库（`~/.skills-master`）、数据库（`skills-master.db`）、CLI（`skills-master-cli`）、Keychain 服务与单实例锁，可与原版 Skills Manager 并存互不覆盖。
- **从旧版 Skills Manager 非破坏性迁移** — 自动探测原版安装，通过只读 `VACUUM INTO` 在线快照迁移技能库、预设、标签、项目、加密配置及 OS Keychain 凭据，并支持可选的符号链接切流。
- **统一系统 Git 传输与 Windows 路径修复** — 所有联网 Git 操作收敛至系统 `git` 命令（完整支持代理与超时控制），并统一 Windows 子路径分隔符。
- **独立「技能库」与专属 Preset 页** — 将 My Skills 独立为按真实部署状态、来源、渠道、标签与 Preset（含“未归入任何 Preset”）筛选的全量资产库；新增 `/presets/:presetId` 专属 Preset 策展页，支持成员排序、批量添减与轻量部署。
- **统一技能详情抽屉与显式部署** — 从技能库、Preset 页与全局工作区打开同一详情抽屉，直接控制全局 Agent 真实部署、Preset 归属与工作区本地差异对比；彻底退场 GUI 启动、Agent 启停、路径变更与备份恢复中的隐式 `active_scenario` 静默写盘。
- **工作区一致性、重叠保护与批量操作** — 在 Preset 栏、部署弹层与系统托盘卸载重叠 Preset 时自动保护其他激活 Preset 共享的技能并提示；将 Agent 排序收敛至 SQLite 且统一侧边栏与工作区磁盘计数；补齐批量归入 Preset 与显式部署/卸载双模式弹窗，以及 CLI `--tag`、`--preset`、`--create-preset` 参数。

### 开发者与治理更新
- 从上游 `xingkongliang/skills-manager` `v1.45.0` 分叉后重建独立 SemVer 版本管理，自 `0.1.0` 起步（`[Fork-009]`）。
- 完成三阶段 Skills 管理逻辑解耦重构（`[Fork-011]`，PR `#8`、`#9`），保持 SQLite `LATEST_VERSION = 9`、元数据 `SCHEMA_VERSION = 1` 与 `MERGE_PROTOCOL_VERSION = 2` 不变。
- 移除内置 OpenSSL 与 `git2` 联网传输，统一由系统 `git` 执行网络操作（`[Fork-002]`）。
- 将 Tauri Updater 签名公钥与发布流水线（`Windows-x64` / `Linux-x64`）切换至 `Pathto1804/skills-master`（`[Fork-006]`、`[Fork-007]`）。
- 引入 `AGENTS.md`、`CONTEXT.md`、`codewiki/` 与 `scripts/check-version.mjs` 版本一致性校验，移除上游 `star-history` 生成器与 `prepare-release.yml`。
