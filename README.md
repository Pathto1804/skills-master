# Skills Master

> [!CAUTION]
> **个人自用 Fork · AI 辅助生成 / Personal Fork · AI-Assisted**
>
> 本仓库是基于上游 [Skills Manager](https://github.com/xingkongliang/skills-manager) 的个人定制 Fork（应用更名为 **Skills Master**，包名 `skills-master`，可与原版共存）。仓库中的功能改造、脚本与文档（含 `codewiki/`）主要由 AI 编程助手辅助生成，仅面向作者个人环境按需维护，**不承诺长期支持、跨平台真机实测或响应 Issue / PR**，依据 [LICENSE](./LICENSE) 按「原样（AS IS）」提供。
>
> - **Skills Master 发布与端内更新源**：[Pathto1804/skills-master/releases](https://github.com/Pathto1804/skills-master/releases)
> - **原版 Skills Manager 官方仓库**：[xingkongliang/skills-manager](https://github.com/xingkongliang/skills-manager)

---

## 项目简介 / Overview

**Skills Master** 是一款跨平台桌面应用（Tauri 2 + React 19 + Rust）与共享核心 CLI（`skills-master-cli`），用于从单一中央库（默认 `~/.skills-master`）统一管理 AI 编程/助手 Agent 的 Skills，并显式部署到全局 Agent 或项目工作区。

### 与上游的主要差异

- **完整共存与非破坏性迁移**：独立应用标识（`com.skillsmaster.desktop`）、独立中央库/数据库/Keychain/单实例锁，支持与原版 `Skills Manager` 双开共存，并提供只读在线快照一键迁移。
- **统一系统 Git 传输与三态网络代理**：移除 `git2` 内置 OpenSSL 与联网引擎，统一走系统 `git` + OS 凭据库；支持「沿用系统代理 / 手动代理 / 直连」三态网络代理并透传至 Git、HTTP 与端内更新器。
- **解耦的技能库、Preset 与显式部署**：分离中央技能库、纯编组 Preset 页与全局/项目工作区，消除隐式启动写盘，提供重叠 Preset 卸载保护。
- **本地编辑、基线快照与三方合并工作台**：内置 CodeMirror 6 编辑器、纯本机基线快照、统一/分屏 Diff 预览以及 `git`/`skillssh` 技能的 Hunk 级三方 Merge Review。
- **独立构建与发版管线**：独立 minisign 更新签名与 `Windows-x64`（NSIS 单/全用户双模式 + MSI）/ `Linux-x64` 自动化发布。

---

## 本地开发 / Development

前置环境：Node.js 22+、Rust `1.77.2+`（Windows 需 MSVC 工具链，无需 Perl / NASM）、系统 `git`。

```bash
# 安装前端依赖
npm ci

# 启动桌面端开发模式
npm run tauri:dev

# 从源码运行 CLI
npm run cli -- --help

# 本地完整校验（与 CI 对齐）
npm run lint                                    # ESLint + UI 规范 + i18n + 版本一致性
npm test                                        # Vitest 单元测试
npm run build                                   # tsc -b && vite build（勿用裸 tsc --noEmit）
cargo test --manifest-path src-tauri/Cargo.toml # Rust 后端与 CLI 测试
```

---

## 版本管理与更新日志 / Versioning & Releases

- **独立版本序列**：自原始分叉基线 `v1.45.0` 起重建独立 SemVer（`0.1.0+`），最近选择性同步上游至 `v1.46.0–v1.51.0`。
- **发版与预发布规范**：统一采用「单稳定更新通道 + 分级发布（Dry-run / 按需 GitHub Pre-release / 正式版 `vX.Y.Z`）」模型，完整规则与发版 Checklist 见 [`codewiki/releasing.md`](./codewiki/releasing.md)。
- **更新日志**：[`CHANGELOG-zh.md`](./CHANGELOG-zh.md)（中文） · [`CHANGELOG.md`](./CHANGELOG.md)（English）。

---

## 文档导航 / Documentation

| 文档 | 用途 |
|---|---|
| [`AGENTS.md`](./AGENTS.md) | 工程维护约束、核心不变量、UI/i18n 规范与 Fork Git 安全红线 |
| [`CONTEXT.md`](./CONTEXT.md) | 领域术语表（Skill / Central Library / Preset / Deployment / Baseline / Merge Review） |
| [`REVIEW.md`](./REVIEW.md) | 缺陷驱动的代码审查清单 |
| [`codewiki/README.md`](./codewiki/README.md) | 项目知识库总索引（架构、模块映射、数据流、发版规范、ADR 决策日志与历史 Specs） |
| [`codewiki/releasing.md`](./codewiki/releasing.md) | 版本边界、预发布（Beta/RC）策略、发版操作流程与回滚纪律 |
| [`skills/manage-skills/SKILL.md`](./skills/manage-skills/SKILL.md) | 供 AI Agent 调用 `skills-master-cli` 的技能说明 |
| [`LICENSE`](./LICENSE) | MIT 开源许可协议 |
