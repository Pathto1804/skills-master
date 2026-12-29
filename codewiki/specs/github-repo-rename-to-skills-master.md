# Spec: GitHub 远端仓库更名为 Pathto1804/skills-master

> **状态**：`archived`（已落地于 `v0.1.0`；本文件仅作历史设计留档，当前实现以 `codewiki/` 核心文档与源码为准）

> **执行上下文与交付纪律（供新对话直接交接执行）**
> - **目标变更**：将个人 Fork GitHub 仓库从 `Pathto1804/skills-manager` 重命名为 `Pathto1804/skills-master`，同步切换本地 `origin` 与 `gh` 默认仓库，并通过短分支 PR 更新仓库内所有代码、配置与文档指向。
> - **远端安全红线（`AGENTS.md §8.1`）**：**严禁**向 `upstream`（`xingkongliang/skills-manager`）执行任何 `git push` 或创建 PR；必须始终保留 `remote.upstream.pushurl = no_push`。
> - **分支与合入流程（`AGENTS.md §8.2`）**：在唯一短生命周期分支 `chore/rename-github-repo` 完成全部改动 → 推送至 `origin` → 在 `Pathto1804/skills-master` 创建 PR → 等待跨平台 CI（`Frontend` + Linux/Windows/macOS `Rust tests`）全部通过 → `Squash and Merge` 合入 `main` → 拉回 `main` 并删除本地及远端短分支。**禁止打 `v*` 发版 tag（暂不发版）。**
> - **CodeWiki 同步硬约束（`AGENTS.md §2.2`）**：本变更调整了工程基础设施与仓库指向，必须在同一次变更中更新 `AGENTS.md`、追加 `[Fork-006]` ADR 到 `codewiki/fork-decisions.md`，并在 `codewiki/specs/skills-master-rename-and-migration.md` 顶部补充历史注记。

---

## Problem Statement

**Skills Master** 的应用品牌、运行期目录（`~/.skills-master`、`<config_dir>/skills-master/`、`skills-master.db`）、CLI（`skills-master-cli`）以及旧版非破坏性迁移功能均已落地并合入 `main`，但个人 Fork 的 GitHub 仓库名称仍停留在 `Pathto1804/skills-manager`，由此带来两类实际问题：

1. **仓库身份与更新链接不一致**：Tauri updater 端点、应用内检查更新 API、Releases 页面链接、`manage-skills` GitHub URL、Settings 链接及 Issue 模板仍指向 `Pathto1804/skills-manager`，与上游 `xingkongliang/skills-manager` 同名，人工查看与工具引用易混淆。
2. **依赖隐式重定向的脆弱性**：虽然 GitHub 改名后会暂时保留旧路径重定向，但若后续在 `Pathto1804` 名下误建同名 `skills-manager` 仓库，重定向会立刻失效；且部分 API/updater 客户端对 301 重定向的处理并不稳定。

同时，由于历史上的本地开发源码文件夹仍名为 `d:\Workspace\Fork\skills-manager`，需要在远端与仓库引用全部切齐后，由维护者关闭占用窗口并完成最终的本地文件夹重命名收口。

---

## Solution

在当前个人 Fork 处于 **0 个未关闭 PR、0 个已发布 Release** 的干净窗口期，采用单阶段 5 步原子切换方案，一次性将远端仓库、本地 Git/CLI 配置与仓库内全部引用统一迁移到 `Pathto1804/skills-master`：

1. **执行前预检**：确认工作区位于最新 `main`、无其他脏改动（除本 Spec 文件外）、`gh` 权限正常且 `Pathto1804/skills-master` 可用。
2. **远端更名与本地指向切换**：先通过 `gh repo rename` 将远端改为 `Pathto1804/skills-master`（保留与 `xingkongliang/skills-manager` 的 Fork 血缘），立即更新本地 `origin` URL 与 `gh repo set-default`，并核查 `upstream` 的 `no_push` 保护未受影响。
3. **短分支代码与文档同步**：基于 `main` 切出 `chore/rename-github-repo`，精确替换全部 9 个受影响文件（6 个代码/配置 + 3 个文档）中的 `Pathto1804/skills-manager` 引用，并将本 Spec 文档一并纳入分支提交。
4. **本地验证 + 端到端 PR / CI 验证 + 合入清理**：执行零残留检索、前端全套检查/单测/构建及 `cargo check --tests`；推送至新 `origin` 并在 `Pathto1804/skills-master` 提交 PR，待 4 项 CI 全绿后 Squash 合并并清理分支。
5. **本地开发目录手动改名交接**：全部仓库操作完成后，由用户在关闭 IDE 与终端句柄后将本地开发目录重命名为 `skills-master` 并重新打开复核。

---

## User Stories

1. As a fork maintainer, I want to rename my GitHub repository from `Pathto1804/skills-manager` to `Pathto1804/skills-master` while preserving its fork relationship with `xingkongliang/skills-manager`, so that I can continue syncing upstream updates via `git fetch upstream` without recreating the repo.
2. As a developer using this workstation, I want my local `origin` remote and `gh` default repository switched immediately to `Pathto1804/skills-master`, so that subsequent pushes and `gh pr` commands target the renamed repo explicitly without relying on HTTP redirects.
3. As a safety-conscious maintainer, I want the `upstream` remote URL and `remote.upstream.pushurl = no_push` verified before and after switching remotes, so that accidental pushes or PRs to `xingkongliang/skills-manager` remain strictly blocked.
4. As a `Skills Master` desktop user, I want the Tauri updater endpoint and in-app release checker updated directly to `Pathto1804/skills-master`, so that future update checks and release links resolve cleanly without stale repository names or redirect fragility.
5. As an AI agent user reading `AgentControlSetupCard`, `WhatsNewDialog`, `Settings`, and GitHub Issue templates, I want every fork repository link updated to `https://github.com/Pathto1804/skills-master`, so that documentation, downloads, and discussions all lead to the right project page.
6. As an AI agent reading `AGENTS.md` and `codewiki/fork-decisions.md`, I want all `--repo` examples, `origin` URLs, and `[Fork-006]` ADR entries updated synchronously with the code change, so that future automated tasks never issue commands against the retired repo name.
7. As a reviewer, I want the repository-reference update tested in a real PR against `Pathto1804/skills-master` running full `Frontend` and multi-OS `Rust tests` CI, so that remote push, Actions triggers, and build integrity are verified end-to-end.
8. As a maintainer with an existing `Skills Manager` legacy codebase and remote backup protocol compatibility requirements, I want protocol markers (`skills/.skills-manager/`, `refs/skills-manager/*`, `scenarios*` tables) and legacy migration fixtures left untouched, so that renaming the GitHub repo never breaks backward compatibility.
9. As a maintainer wanting a clean rollback path, I want a concrete reversible sequence (`gh repo rename` back + `git remote set-url` + `git revert`), so that any unexpected issue can be reverted without losing Git history or data.
10. As a user finishing the rename on Windows, I want explicit instructions to rename `D:\Workspace\Fork\skills-manager` to `D:\Workspace\Fork\skills-master` after closing the IDE/terminal, so that no file-lock errors occur mid-session.

---

## Implementation Decisions

### 1. 已验证的基线状态与执行前提

在制定本 Spec 时，以下基线已通过实际工具探测确认（执行阶段开始前仍须运行 Step 0 复核是否漂移）：

- **GitHub 账号与权限**：`gh auth status` 已登录账号 `Pathto1804`，Token scopes 包含 `'gist'`, `'read:org'`, `'repo'`, `'workflow'`，具备仓库改名与创建/合并 PR 权限。
- **目标名称可用**：查询 `Pathto1804/skills-master` 返回不存在，可直接作为改名目标。
- **当前远端与 PR/Release 状态**：
  - `origin`：`https://github.com/Pathto1804/skills-manager.git`（`remote.origin.gh-resolved=base`）
  - `upstream`：`https://github.com/xingkongliang/skills-manager.git`（`remote.upstream.pushurl=no_push`）
  - Fork 血缘：`isFork = true`，`parent = xingkongliang/skills-manager`
  - 在途变更：0 个打开的 PR，0 个已发布 Release
- **先改远端再提 PR 的原因**：利用当前 0 PR / 0 Release 的零包袱窗口先完成远端改名，随后立即在新仓库 `Pathto1804/skills-master` 上推送分支与运行 PR CI，可一次性端到端实测新 `origin` 推送、`gh pr create --repo Pathto1804/skills-master` 与 GitHub Actions 触发链路，避免 PR 进行中改名造成的链接跳变。
- **执行前待向用户确认的可选项（唯一未决项）**：
  - 当前 GitHub 仓库元数据继承了上游的 `homepageUrl`（`https://skillsmanager.dev`）。**默认保持不动**；若用户确认要一并清理，可在 Step 1 中追加一条：`gh repo edit Pathto1804/skills-master --homepage ""`（执行前请与用户一句话确认即可，不要自行决定）。

### 2. 完整分步执行清单

#### Step 0：执行前状态与漂移复检

1. 确认当前分支在 `main` 且已同步远端，同时核查没有意外新增的打开 PR 或工作区脏改动（预期仅存在本文件 `?? codewiki/specs/github-repo-rename-to-skills-master.md`）：
   ```powershell
   git checkout main
   git status -s
   git remote -v
   gh pr list --repo Pathto1804/skills-manager --state open
   gh release list --repo Pathto1804/skills-manager
   ```
2. 若以上状态与基线不一致（例如已有人手动提前改过远端名、工作区存在未提交业务修改、或存在打开的 PR），先暂停并核对后再继续。

#### Step 1：重命名 GitHub 远端并切换本地 `origin` / `gh` 指向

1. 执行 GitHub 远端仓库重命名（自动保留 Fork 关系与历史重定向）：
   ```powershell
   gh repo rename skills-master --repo Pathto1804/skills-manager --yes
   ```
   - *(可选，仅当用户明确要求清空时执行)*：`gh repo edit Pathto1804/skills-master --homepage ""`
2. 立即切换本地 `origin` 与 `gh` 默认仓库，并拉取确认连通性：
   ```powershell
   git remote set-url origin https://github.com/Pathto1804/skills-master.git
   gh repo set-default Pathto1804/skills-master
   git pull origin main
   ```
3. 核查本地远端与防误推保护完整性：
   ```powershell
   git remote -v
   git config --list --local | Select-String "remote\.(origin|upstream)"
   gh repo view Pathto1804/skills-master --json name,url,isFork,parent
   ```
   - **验收标准**：
     - `origin` fetch & push 均为 `https://github.com/Pathto1804/skills-master.git`；
     - `remote.origin.gh-resolved=base` 指向新默认仓库；
     - `upstream` 仍为 `https://github.com/xingkongliang/skills-manager.git` 且 `remote.upstream.pushurl=no_push`；
     - `isFork: true` 且 `parent.owner.login = "xingkongliang"` 保持完整。

#### Step 2：切出短分支并精确更新 9 个受影响文件（+ 纳入本 Spec）

从最新 `main` 创建并切换到短生命周期分支：

```powershell
git checkout -b chore/rename-github-repo
```

将以下 **9 个已有文件** 中的 `Pathto1804/skills-manager` 精确替换为 `Pathto1804/skills-master`：

**A. 代码与配置（6 个文件）：**

| # | 文件 | 位置（供定位用） | 改造内容 |
|---|---|---|---|
| 1 | `src-tauri/tauri.conf.json` | line 36 (`plugins.updater.endpoints`) | 将更新清单 URL 改为 `https://github.com/Pathto1804/skills-master/releases/latest/download/latest.json` |
| 2 | `src-tauri/src/commands/settings.rs` | lines 191 & 203 (`check_app_update`) | 将 GitHub Releases latest API URL 与回退 `releases` 页面 URL 改为 `Pathto1804/skills-master` |
| 3 | `src/components/AgentControlSetupCard.tsx` | line 16 (`MANAGE_SKILLS_GITHUB_URL`) | 改为 `https://github.com/Pathto1804/skills-master/tree/main/skills/manage-skills` |
| 4 | `src/components/WhatsNewDialog.tsx` | line 16 (`RELEASES_URL`) | 改为 `https://github.com/Pathto1804/skills-master/releases` |
| 5 | `src/views/Settings.tsx` | line 217 (`GITHUB_URL`) | 改为 `https://github.com/Pathto1804/skills-master` |
| 6 | `.github/ISSUE_TEMPLATE/config.yml` | line 4 (`contact_links[].url`) | 将 Discussions 链接改为 `https://github.com/Pathto1804/skills-master/discussions` |

**B. 治理文档与 CodeWiki（3 个文件）：**

| # | 文件 | 位置 | 改造内容 |
|---|---|---|---|
| 7 | `AGENTS.md` | lines 5, 168, 172, 176, 194（顶部警示与 `§8.1` / `§8.2`） | 将个人 Fork 仓库名、Git URL、`--repo` 参数与 `gh repo set-default` 命令示例全部更新为 `Pathto1804/skills-master`；**保留所有 `upstream` = `xingkongliang/skills-manager` 描述不变** |
| 8 | `codewiki/fork-decisions.md` | `[Fork-003]`、`[Fork-004]` 及文末 | 更新 `[Fork-003]`（防误触说明中的现行 `--repo` / `gh repo set-default` 命令）与 `[Fork-004]`（现行仓库指向 `Pathto1804/skills-master`），并追加 `[Fork-006]` ADR 记录本次远端更名原因、变更点与兼容说明 |
| 9 | `codewiki/specs/skills-master-rename-and-migration.md` | 文件顶部注释块 | **不重写历史 Spec 正文**，仅在顶部追加一行注记：说明个人 Fork 仓库已按后续变更进一步更名为 `Pathto1804/skills-master`（详见 `[Fork-006]` 与本 Spec） |

> 注：本 Spec 文件（`codewiki/specs/github-repo-rename-to-skills-master.md`）也在同一次提交中一并暂存提交，作为正式规格文档留档在 `codewiki/specs/`。

#### Step 3：本地零残留检索与构建验证

1. **零残留精确检查**（确认代码、配置、脚本、工作流与治理规则中不再残存旧 Fork URL）：
   ```powershell
   git grep -n -i "Pathto1804/skills-manager" -- ':!codewiki/specs/**' ':!codewiki/fork-decisions.md'
   ```
   - 预期：输出完全为空。
2. **前端全套验证**（注意本机 Node `v26+` 环境需携带 `NODE_OPTIONS="--no-experimental-webstorage"` 运行 Vitest）：
   ```powershell
   $env:NODE_OPTIONS="--no-experimental-webstorage"
   npx eslint . && node scripts/check-ui-spec.mjs && node scripts/check-i18n.mjs && npx vitest run && npx tsc -b && npx vite build
   ```
3. **Rust 编译与测试目标校验**：
   ```powershell
   cargo check --manifest-path src-tauri/Cargo.toml --tests
   ```
   （若本机需快速校验 `commands::settings` 相关测试，也可按需加跑对应单元测试；完整多平台 `cargo test` 将由 Step 4 GitHub Actions 执行。）

#### Step 4：提交、PR、CI 全绿合入与分支清理（暂不发版）

1. **精确暂存与原子提交**：
   ```powershell
   git add -- .github/ISSUE_TEMPLATE/config.yml AGENTS.md codewiki/fork-decisions.md codewiki/specs/skills-master-rename-and-migration.md codewiki/specs/github-repo-rename-to-skills-master.md src-tauri/src/commands/settings.rs src-tauri/tauri.conf.json src/components/AgentControlSetupCard.tsx src/components/WhatsNewDialog.tsx src/views/Settings.tsx
   git diff --cached --stat
   git commit -m "chore(repo): update GitHub repository references to Pathto1804/skills-master"
   ```
2. **推送并在新仓库创建 PR**（推前再次确认 `git remote -v`）：
   ```powershell
   git remote -v
   git push -u origin chore/rename-github-repo
   gh pr create --repo Pathto1804/skills-master --base main --head chore/rename-github-repo --title "chore(repo): update GitHub repository references to Pathto1804/skills-master" --body "Sync all repository URLs, updater/release endpoints, and fork docs after renaming Pathto1804/skills-manager to Pathto1804/skills-master (Fork-006)."
   ```
3. **监控 4 项 CI 全绿**：
   ```powershell
   gh pr checks <PR_NUM> --repo Pathto1804/skills-master --watch --interval 15
   ```
   - 必须等待 `Lint, test and build`、`Rust tests (Linux)`、`Rust tests (Windows)`、`Rust tests (macOS)` 全部 `pass`。
4. **Squash 合并与清理（严禁打 tag / 发版）**：
   ```powershell
   gh pr merge <PR_NUM> --repo Pathto1804/skills-master --squash --delete-branch
   git checkout main && git pull origin main && git branch -D chore/rename-github-repo
   git fetch upstream --dry-run
   git status -s && git branch -vv && git tag --points-at HEAD
   ```
   - **验收标准**：工作区干净、`main` 同步最新、短分支已在本地与远端删除、`git fetch upstream --dry-run` 正常连通、`git tag --points-at HEAD` 为空（未发版）。

#### Step 5：本地开发文件夹手动重命名（交接给用户收尾）

Step 4 全部完成并汇报后，提示用户按以下步骤完成本地物理目录改名（Agent 不可在会话内自行重命名正在使用的工作区根目录）：

1. 关闭占用 `D:\Workspace\Fork\skills-manager` 的 IDE、终端及其他进程；
2. 在文件管理器或外部终端中将 `D:\Workspace\Fork\skills-manager` 重命名为 `D:\Workspace\Fork\skills-master`；
3. 重新用 IDE 打开 `D:\Workspace\Fork\skills-master`，运行 `git status` 和 `git remote -v` 确认工作正常。

### 3. 核心风险与前提失效边界（Premise Collapse）

- **前提条件**：GitHub 账号 `Pathto1804` 后续**不能再创建**名为 `skills-manager` 的新仓库；否则 GitHub 为历史 `Pathto1804/skills-manager` 地址保留的自动重定向会立刻被新仓库接管并失效。

---

## Testing Decisions

1. **零残留静态扫描**：`git grep -n -i "Pathto1804/skills-manager"`（排除历史 Spec 与历史 ADR 条目正文）作为外边界不变量，验证所有运行时配置、代码常量、模板与操作指南均已指向 `Pathto1804/skills-master`。
2. **前端既有校验链**：沿用项目现有的 `eslint` + `scripts/check-ui-spec.mjs` + `scripts/check-i18n.mjs` + `vitest run` + `tsc -b && vite build` 验证无回归（不新增多余测试夹具）。
3. **Rust 编译与跨平台 CI**：通过 `cargo check --tests` 与 GitHub Actions `.github/workflows/frontend.yml` + `.github/workflows/test.yml`（Linux / Windows / macOS）验证工程可完整编译与通过既有测试，同时实测改名后仓库的 Actions 运行与 PR/合并流程。
4. **上游血缘连通性验证**：通过 `git fetch upstream --dry-run`（仅读拉取验证）证明 Fork 更名未切断从 `xingkongliang/skills-manager` 同步上游更新的能力。

---

## Out of Scope

以下内容**明确不在本次变更范围内，执行时严禁误改**：

1. **`upstream` 指向与上游归属说明**：不修改 `upstream` remote URL（`xingkongliang/skills-manager`），不修改 `README.md`、`.github/FUNDING.yml` 与 `scripts/gen-star-history.py` 中指向上游作者原仓库的链接。
2. **跨版本协议级兼容命名**：不修改 `skills/.skills-manager/` 元数据目录名、`refs/skills-manager/*` 隐藏引用前缀、`# skills-manager: oversized skills...` 注释标记、SQLite `scenarios*` 表名及 `created_by: "skills-manager"`。
3. **旧版迁移读取逻辑与测试夹具**：不修改 `src-tauri/src/core/legacy_migration.rs` 中读取老版 `skills-manager` 目录/数据库及单元测试 fixture URL（如测试里的 `Pathto1804/my-skills-backup.git`）。
4. **应用发版与更新签名公钥**：不替换 `src-tauri/tauri.conf.json` 中的 `plugins.updater.pubkey`，不执行 `npm run release:prepare`，不打任何 `v*` tag 或创建 GitHub Release。
5. **会话内修改当前工作区目录名**：不在执行 Agent 自身会话中移动或重命名 `D:\Workspace\Fork\skills-manager`。
6. **其他已有本地分支**：不删除或重写用户既有分支（例如 `feat/system-git-and-fork-readme`）；`git remote set-url origin` 生效后，所有分支的 `origin` 远端指向都会自动指向新仓库地址，无需逐分支重建。

---

## Further Notes

### 回滚方案（任意阶段可无损回退）

若需要撤销本次改名：

1. 将 GitHub 仓库改回原名：`gh repo rename skills-manager --repo Pathto1804/skills-master --yes`；
2. 切回本地配置：
   ```powershell
   git remote set-url origin https://github.com/Pathto1804/skills-manager.git
   gh repo set-default Pathto1804/skills-manager
   ```
3. 若 Step 4 的 Squash commit 已合入 `main`，基于 `main` 开一个回退 PR 或执行 `git revert <commit>` 即可无损恢复全部 9 个文件，零数据丢失。

### 新对话启动提示词参考

转交新对话执行时，可直接发送：

> 请阅读 `AGENTS.md` 和 `codewiki/specs/github-repo-rename-to-skills-master.md`，按文档步骤执行（确认 `homepageUrl` 保持不动 / 或一并清空）。
