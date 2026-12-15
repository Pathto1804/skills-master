# 更新日志

**Skills Master** 的所有显著变更都将记录在此文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

> `0.1.0` 之前的版本属于上游 [Skills Manager](https://github.com/xingkongliang/skills-manager) 项目（基于 [`v1.45.0`](https://github.com/xingkongliang/skills-manager/blob/v1.45.0/CHANGELOG-zh.md) 分叉）。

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
