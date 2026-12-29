# CodeWiki — Skills Master Fork

本目录为 **Skills Master**（原 **Skills Manager** Fork）项目的长期维护知识库，用于沉淀系统架构、模块边界、核心数据流与本 Fork 的痛点改造决策，避免只靠口头上下文或旧文档导致误改。

## 目录索引

| 文档 | 内容范围 | 何时必须同步 |
|---|---|---|
| [architecture.md](./architecture.md) | 整体分层、GUI 与 CLI 共享内核、启动与后台任务生命周期 | 新增子系统、修改启动顺序、新增后台调度器或托盘/生命周期行为 |
| [modules.md](./modules.md) | 前端路由/视图/上下文与 Rust `commands/`、`core/` 模块职责表 | 新增/拆分/删除文件、调整模块边界、新增 IPC 命令或 CLI 命令 |
| [data-and-sync-flows.md](./data-and-sync-flows.md) | SQLite 表结构、`.skills-manager/` 元数据双写、部署安全与 Git 合并流 | 修改 DB Schema、新增持久化字段、调整同步/删除/冲突合并/备份逻辑 |
| [releasing.md](./releasing.md) | 版本边界、分级发布模型（含 Beta/RC 策略）、发版 Checklist 与回滚纪律（SSOT） | 调整版本策略、发版流水线、签名/更新通道或发布平台矩阵 |
| [fork-decisions.md](./fork-decisions.md) | 本 Fork 的痛点优化记录、版本治理与设计取舍（ADR） | 每次落地痛点改造、调整默认行为或变更兼容/版本策略 |
| [`specs/`](./specs/) | **历史设计规格归档**（记录各阶段需求背景与落地前评审方案） | 新大型改造可在此留档；落地后标为“已归档”，日常现状以上述 5 份核心文档为准 |

## 同步规范（每次变更必查）

1. **变更前**：先检索本目录对应章节，确认涉及的跨层约束（如 DB 与 `sync_metadata` 双写、共享目录引用检查、`RepoLock` 边界）。
2. **变更中**：若代码改动影响了模块职责、IPC/CLI 接口、Schema、同步规则或用户可见行为，同步修改对应 CodeWiki 文档。
3. **完成前检查**：核对 `git diff`，确认代码变更与 `codewiki/` 更新处于同一原子提交/变更集内。
