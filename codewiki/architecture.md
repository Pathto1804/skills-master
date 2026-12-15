# 系统架构与运行生命周期

## 1. 整体分层

Skills Master 采用 **单核双端（Desktop GUI + Shared-Core CLI）** 架构，共享同一份 Rust `app_lib` 核心库与本地持久化状态：

```text
+-----------------------------------+     +-----------------------------------+
| React 19 + TS Frontend (src/)     |     | skills-master-cli (bin/)          |
| Views / Context / i18n / Tailwind |     | clap subcommands + --json / --root|
+-----------------+-----------------+     +-----------------+-----------------+
                  | Tauri invoke(...)                       | Rust direct call
                  v                                         v
+-----------------------------------------------------------------------------+
| Commands Layer (src-tauri/src/commands/)                                    |
| skills / sync / presets / projects / tools / agent_workspace / scan / ...   |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
| Shared Core (src-tauri/src/core/)                                           |
| app_state | skill_store | sync_metadata | sync_engine | scenario_service    |
| installer | tool_adapters | git_backup / auto_backup / merge | file_watcher |
+--------------------------------------+--------------------------------------+
                                       |
                                       v
+-----------------------------------------------------------------------------+
| Local Persistence (~/.skills-master or relocated base_dir)                  |
| skills-master.db | skills/ | .skills-manager/ (metadata) | bin/ (CLI bridge)|
+-----------------------------------------------------------------------------+
```

## 2. 桌面端启动生命周期（`src-tauri/src/lib.rs`）

1. **存储与状态初始化（Builder 之前）**：
   - 调用 `core::app_state::initialize_store()` 完成仓库路径解析；若存在旧版 `Skills Manager` 迁移暂存文件（`skills-master.db.migrated` / `.secret.key.migrated`），在打开 `SkillStore` 前原子替换并清理 `-wal`/`-shm`；随后完成 SQLite 打开与迁移、旧 tool key 迁移、仓库迁移或旧版导入路径重指（`rebase_db_paths`、`repoint_symlinks`、强制关闭 `auto_backup_enabled`）、`.skills-manager/` 元数据重索引；最后执行 `cleanup_dangling_active_scenario` 与 `resync_targets_to_sync_mode`（**不自动创建 `"Default"` Preset，也不做启动期隐式磁盘部署**）。
   - 此时 `tauri_plugin_log` 尚未安装，耗时统计保存在 `StartupTimings`，关键错误暂存于 `central_repo::record_startup_error`，待 `setup` 阶段再统一写入日志。
2. **Tauri Builder 与插件注册**：
   - 管理 `Arc<SkillStore>` 与 `InstallCancelRegistry` 状态。
   - 注册 `single-instance`、`dialog`、`shell`、`opener`、`clipboard-manager`、`updater`、`window-state`。
3. **`setup()` 后台与窗口初始化**：
   - 安装 `tauri_plugin_log` 与 `panic_log` 钩子，刷新启动计时和 `take_startup_errors()`。
   - 异步 `spawn_blocking` 执行：
     - `backfill_stranded_agent_targets`：补全历史孤立部署记录。
     - `cli_bridge::ensure_bridge`：将随包 `skills-master-cli` 复制到 `~/.skills-master/bin/`，验证 `--version` 后写入 `.version` 校验文件。
     - `merge::recover_on_startup`：恢复中断的三方对象合并状态。
     - `migrate_embedded_credentials`：将备份远端 URL 中嵌入的凭据迁移至 OS Keychain。
   - 按配置创建系统托盘（支持预设快捷切换——移除时跳过被其他完全激活 Preset 保护的共享技能、更新检查、打开目录、退出），并注册 `CloseRequested` 拦截（交由前端决策隐藏到托盘或退出）。
   - 启动长驻后台服务：`file_watcher::start_file_watcher`、`skill_auto_updater::start`、`auto_backup::start`。
   - 恢复窗口位置/大小并显示主窗口。

## 3. 前端启动与事件联动（`src/context/AppContext.tsx`）

1. 初始化并行拉取 `presets`、`tools`（按 SQLite `tool_order` 排序，并通过 `reorderTools` 写回同一真相源）、`managedSkills`、`projects`，并在加载就绪及工具/技能变化后异步刷新共享 `agentDiskCounts`（供侧边栏与全局工作区共用），应用已保存的 `text_size`（语言由 `src/i18n/index.ts` 在 `i18nReady` 中解析）；Preset 浏览上下文由路由参数 `/presets/:presetId` 驱动，全局状态不再维护 `viewedPreset` 与隐式 `activePreset`。
2. 订阅后端 Tauri 事件：
   - `app-files-changed`：经 500ms 防抖后全量刷新 `refreshAppData()`。
   - `skills-auto-updated`：刷新 `managedSkills` 并更新可用更新提示 Toast。
   - `tray-open-updates`：关闭详情抽屉并导航至 `/my-skills`。
3. 首次加载完成 3 秒后非阻塞执行：
   - 应用自身更新检查（仅提示，不自动下载/安装）。
   - Git / skills.sh 技能更新检查（仅在用户开启 `auto_update_apply === "on"` 时自动批量更新，且若涉及 `held_back_removals` 则保留旧版并提示）。
