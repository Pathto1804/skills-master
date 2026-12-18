use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use git2::{DiffOptions, Patch};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use walkdir::WalkDir;

use crate::commands::skills::{
    cleanup_skill_directory_backup, git_source_from_skill, library_dir, managed_skill_by_id,
    resolve_skill_dir, restore_skill_directory_backup, resync_copy_targets, staged_path_for,
    swap_skill_directory_retaining_backup, upstream_absence_is_certain, GitSkillSource,
    ManagedSkillDto,
};
use crate::core::content_hash::ContentEntry;
use crate::core::error::AppError;
use crate::core::git_command::git_command;
use crate::core::proxy::ProxyConfig;
use crate::core::repo_lock::RepoLock;
use crate::core::skill_editor::{
    apply_line_ending, atomic_write_file, detect_line_ending, is_root_skill_marker,
    normalize_to_lf, validate_create_relative_path, LineEnding, MAX_EDITABLE_BYTES,
};
use crate::core::skill_store::{SkillRecord, SkillStore};
use crate::core::{
    baseline, content_hash, file_watcher, git_fetcher, installer, path_guard, skill_metadata,
    sync_metadata,
};

pub const MERGE_TEMP_PREFIX: &str = "skills-master-merge-";
pub const MERGE_PLAN_STALE: &str = "MERGE_PLAN_STALE";
pub const MERGE_CONFLICTS_UNRESOLVED: &str = "MERGE_CONFLICTS_UNRESOLVED";
pub const MERGE_SOURCE_GONE: &str = "MERGE_SOURCE_GONE";
pub const MERGE_PATH_CONFLICT: &str = "MERGE_PATH_CONFLICT";
pub const MERGE_LOCAL_PATH_CONFLICT: &str = "MERGE_LOCAL_PATH_CONFLICT";

const LOCAL_MARKER_LABEL: &str = "__SM_LOCAL__";
const BASE_MARKER_LABEL: &str = "__SM_BASE__";
const UPSTREAM_MARKER_LABEL: &str = "__SM_UPSTREAM__";
const STALE_TEMP_MAX_AGE: Duration = Duration::from_secs(60 * 60);
const MERGE_FILE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MergeFileKind {
    UpstreamOnly,
    LocalOnly,
    LocalAdded,
    UpstreamDeleted,
    AutoMerged,
    TextConflict,
    ModifyDeleteConflict,
    BinaryConflict,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum MergeHunkKind {
    Context,
    LocalOnly,
    UpstreamOnly,
    Conflict,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MergeHunkDto {
    pub id: String,
    pub kind: MergeHunkKind,
    pub base_lines: Vec<String>,
    pub local_lines: Vec<String>,
    pub upstream_lines: Vec<String>,
    pub merged_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergeFileEntryDto {
    pub relative_path: String,
    pub kind: MergeFileKind,
    pub hunks: Vec<MergeHunkDto>,
    pub local_text: Option<String>,
    pub upstream_text: Option<String>,
    pub merged_text: Option<String>,
    pub default_resolution: Option<String>,
    pub is_binary: bool,
    pub base_exists: bool,
    pub local_exists: bool,
    pub upstream_exists: bool,
    pub has_trailing_newline: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MergePlanDto {
    pub plan_token: String,
    pub skill_id: String,
    pub skill_name: String,
    pub upstream_revision: String,
    pub conflict_count: usize,
    pub files: Vec<MergeFileEntryDto>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FileResolutionInput {
    pub relative_path: String,
    pub action: String,
    pub custom_text: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ApplyMergeResultDto {
    pub skill: ManagedSkillDto,
    pub applied_files: usize,
}

#[derive(Debug, Clone)]
struct MergeSessionFile {
    kind: MergeFileKind,
    is_binary: bool,
    local_line_ending: Option<LineEnding>,
    upstream_line_ending: Option<LineEnding>,
    #[cfg_attr(not(unix), allow(dead_code))]
    local_exec: bool,
    #[cfg_attr(not(unix), allow(dead_code))]
    upstream_exec: bool,
    local_exists: bool,
    upstream_exists: bool,
    has_trailing_newline: bool,
}

#[derive(Debug)]
struct MergeSession {
    skill_id: String,
    local_hash: String,
    local_tree_fingerprint: String,
    source_type: String,
    source_ref: Option<String>,
    source_ref_resolved: Option<String>,
    source_identity_subpath: Option<String>,
    source_identity_branch: Option<String>,
    source_revision: Option<String>,
    upstream_revision: String,
    source_clone_url: String,
    source_subpath: Option<String>,
    source_branch: Option<String>,
    upstream_temp_dir: PathBuf,
    upstream_skill_dir: PathBuf,
    files: HashMap<String, MergeSessionFile>,
    all_plan_paths: Vec<String>,
    applying: bool,
    cancel_pending: bool,
}

struct TempDirGuard {
    path: PathBuf,
    armed: bool,
}

impl TempDirGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn release(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if self.armed {
            if let Err(error) = remove_any_path(&self.path) {
                log::warn!(
                    "Failed to clean merge temporary path {}: {}",
                    self.path.display(),
                    error
                );
            }
        }
    }
}

static MERGE_SESSIONS: OnceLock<Mutex<HashMap<String, MergeSession>>> = OnceLock::new();
static PREPARE_CANCELLATIONS: OnceLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = OnceLock::new();

fn merge_sessions() -> &'static Mutex<HashMap<String, MergeSession>> {
    MERGE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn prepare_cancellations() -> &'static Mutex<HashMap<String, Arc<AtomicBool>>> {
    PREPARE_CANCELLATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn register_prepare_cancellation(request_id: &str) -> Result<Arc<AtomicBool>, AppError> {
    let mut requests = prepare_cancellations()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if requests.contains_key(request_id) {
        return Err(AppError::invalid_input(
            "Merge preparation request already exists",
        ));
    }
    let cancel = Arc::new(AtomicBool::new(false));
    requests.insert(request_id.to_string(), cancel.clone());
    Ok(cancel)
}

pub(crate) fn finish_prepare_cancellation(request_id: &str) {
    prepare_cancellations()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(request_id);
}

fn create_merge_temp_root() -> Result<PathBuf, AppError> {
    for _ in 0..5 {
        let path =
            std::env::temp_dir().join(format!("{MERGE_TEMP_PREFIX}{}", uuid::Uuid::new_v4()));
        #[allow(unused_mut)]
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        match builder.create(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(AppError::io(error)),
        }
    }
    Err(AppError::internal(
        "Could not allocate a unique merge temp directory",
    ))
}

/// Best-effort startup sweep of abandoned `skills-master-merge-*` temp dirs.
pub fn cleanup_stale_merge_temp_dirs() {
    cleanup_stale_merge_temp_dirs_in(&std::env::temp_dir(), STALE_TEMP_MAX_AGE);
}

pub(crate) fn cleanup_stale_merge_temp_dirs_in(root: &Path, max_age: Duration) {
    let active_dirs: HashSet<PathBuf> = merge_sessions()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .values()
        .map(|s| s.upstream_temp_dir.clone())
        .collect();

    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if !name_str.starts_with(MERGE_TEMP_PREFIX) {
            continue;
        }
        let path = entry.path();
        if active_dirs.contains(&path) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let stale = meta
            .modified()
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .map(|age| age >= max_age)
            .unwrap_or(max_age.is_zero());
        if stale {
            if let Err(err) = fs::remove_dir_all(&path) {
                log::warn!(
                    "Failed to clean stale merge temp dir {}: {err}",
                    path.display()
                );
            }
        }
    }
}

pub fn cancel_skill_update_merge(plan_token: &str) -> Result<(), AppError> {
    cancel_skill_update_merge_request(Some(plan_token), None)
}

pub fn cancel_skill_update_merge_request(
    plan_token: Option<&str>,
    request_id: Option<&str>,
) -> Result<(), AppError> {
    if let Some(request_id) = request_id {
        if let Some(cancel) = prepare_cancellations()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(request_id)
        {
            cancel.store(true, Ordering::SeqCst);
        }
    }

    let removed = if let Some(plan_token) = plan_token {
        let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
        match sessions.get_mut(plan_token) {
            Some(session) if session.applying => {
                session.cancel_pending = true;
                None
            }
            Some(_) => sessions.remove(plan_token),
            None => None,
        }
    } else {
        None
    };
    if let Some(session) = removed {
        remove_any_path(&session.upstream_temp_dir)?;
    }
    Ok(())
}

struct RetainedPath {
    target: PathBuf,
    backup: Option<PathBuf>,
    armed: bool,
}

impl RetainedPath {
    fn retain(target: PathBuf) -> Result<Self, AppError> {
        let backup = if merge_path_exists(&target)? {
            let name = target
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "merge-state".to_string());
            let backup =
                target.with_file_name(format!(".{name}.merge-backup-{}", uuid::Uuid::new_v4()));
            fs::rename(&target, &backup).map_err(AppError::io)?;
            Some(backup)
        } else {
            None
        };
        Ok(Self {
            target,
            backup,
            armed: true,
        })
    }

    fn restore(&mut self) -> Result<(), AppError> {
        let Some(backup) = self.backup.as_ref() else {
            remove_any_path(&self.target)?;
            self.armed = false;
            return Ok(());
        };
        let displaced = self.target.with_file_name(format!(
            ".{}.rollback-{}",
            self.target
                .file_name()
                .map(|name| name.to_string_lossy().to_string())
                .unwrap_or_else(|| "merge-state".to_string()),
            uuid::Uuid::new_v4()
        ));
        let moved_target = if merge_path_exists(&self.target)? {
            fs::rename(&self.target, &displaced).map_err(AppError::io)?;
            true
        } else {
            false
        };
        if let Err(restore_error) = fs::rename(backup, &self.target) {
            let recover_target_error = if moved_target {
                fs::rename(&displaced, &self.target).err()
            } else {
                None
            };
            return match recover_target_error {
                Some(recover_target_error) => Err(AppError::internal(format!(
                    "Failed to restore {}: {restore_error}; failed to restore the replacement: {recover_target_error}",
                    self.target.display()
                ))),
                None => Err(AppError::internal(format!(
                    "Failed to restore {}: {restore_error}",
                    self.target.display()
                ))),
            };
        }
        self.armed = false;
        if moved_target {
            remove_any_path(&displaced)?;
        }
        Ok(())
    }

    fn commit_cleanup(&mut self) -> Result<(), AppError> {
        self.armed = false;
        if let Some(backup) = self.backup.as_ref() {
            remove_any_path(backup)?;
        }
        Ok(())
    }
}

impl Drop for RetainedPath {
    fn drop(&mut self) {
        if self.armed {
            if let Err(error) = self.restore() {
                log::error!(
                    "Failed to restore merge state path {} during cleanup: {}",
                    self.target.display(),
                    error
                );
            }
        }
    }
}

fn remove_any_path(path: &Path) -> Result<(), AppError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(AppError::io(error)),
    };
    if meta.file_type().is_symlink() {
        #[cfg(windows)]
        {
            use std::os::windows::fs::FileTypeExt;
            if meta.file_type().is_symlink_dir() {
                fs::remove_dir(path).map_err(AppError::io)
            } else {
                fs::remove_file(path).map_err(AppError::io)
            }
        }
        #[cfg(not(windows))]
        {
            fs::remove_file(path).map_err(AppError::io)
        }
    } else if meta.is_dir() {
        fs::remove_dir_all(path).map_err(AppError::io)
    } else {
        fs::remove_file(path).map_err(AppError::io)
    }
}

fn merge_path_exists(path: &Path) -> Result<bool, AppError> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(AppError::io(error)),
    }
}

#[derive(Clone)]
struct ApplySessionSnapshot {
    local_hash: String,
    local_tree_fingerprint: String,
    source_type: String,
    source_ref: Option<String>,
    source_ref_resolved: Option<String>,
    source_identity_subpath: Option<String>,
    source_identity_branch: Option<String>,
    source_revision: Option<String>,
    upstream_revision: String,
    source_clone_url: String,
    source_subpath: Option<String>,
    source_branch: Option<String>,
    upstream_temp_dir: PathBuf,
    upstream_skill_dir: PathBuf,
    files: HashMap<String, MergeSessionFile>,
    all_plan_paths: Vec<String>,
}

struct ApplyingSessionGuard {
    plan_token: String,
    active: bool,
}

impl ApplyingSessionGuard {
    fn begin(plan_token: &str, skill_id: &str) -> Result<(Self, ApplySessionSnapshot), AppError> {
        let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
        let session = sessions.get_mut(plan_token).ok_or_else(|| {
            AppError::not_found(format!(
                "{MERGE_PLAN_STALE}: Merge session not found or expired"
            ))
        })?;
        if session.skill_id != skill_id {
            return Err(AppError::invalid_input(
                "Merge session does not match target skill",
            ));
        }
        if session.applying {
            return Err(AppError::invalid_input(
                "Merge session is already being applied",
            ));
        }
        session.applying = true;
        let snapshot = ApplySessionSnapshot {
            local_hash: session.local_hash.clone(),
            local_tree_fingerprint: session.local_tree_fingerprint.clone(),
            source_type: session.source_type.clone(),
            source_ref: session.source_ref.clone(),
            source_ref_resolved: session.source_ref_resolved.clone(),
            source_identity_subpath: session.source_identity_subpath.clone(),
            source_identity_branch: session.source_identity_branch.clone(),
            source_revision: session.source_revision.clone(),
            upstream_revision: session.upstream_revision.clone(),
            source_clone_url: session.source_clone_url.clone(),
            source_subpath: session.source_subpath.clone(),
            source_branch: session.source_branch.clone(),
            upstream_temp_dir: session.upstream_temp_dir.clone(),
            upstream_skill_dir: session.upstream_skill_dir.clone(),
            files: session.files.clone(),
            all_plan_paths: session.all_plan_paths.clone(),
        };
        Ok((
            Self {
                plan_token: plan_token.to_string(),
                active: true,
            },
            snapshot,
        ))
    }

    fn finish_success(&mut self) {
        let removed = merge_sessions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.plan_token);
        self.active = false;
        if let Some(session) = removed {
            if let Err(error) = remove_any_path(&session.upstream_temp_dir) {
                log::warn!(
                    "Failed to remove applied merge temp directory {}: {error}",
                    session.upstream_temp_dir.display()
                );
            }
        }
    }

    fn finish_failure(&mut self) -> Result<(), AppError> {
        let removed = {
            let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
            match sessions.get_mut(&self.plan_token) {
                Some(session) if session.cancel_pending => sessions.remove(&self.plan_token),
                Some(session) => {
                    session.applying = false;
                    None
                }
                None => None,
            }
        };
        self.active = false;
        if let Some(session) = removed {
            remove_any_path(&session.upstream_temp_dir)?;
        }
        Ok(())
    }

    fn discard(&mut self) -> Result<(), AppError> {
        let removed = merge_sessions()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.plan_token);
        self.active = false;
        if let Some(session) = removed {
            remove_any_path(&session.upstream_temp_dir)?;
        }
        Ok(())
    }
}

impl Drop for ApplyingSessionGuard {
    fn drop(&mut self) {
        if !self.active {
            return;
        }
        let removed = {
            let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
            match sessions.get_mut(&self.plan_token) {
                Some(session) if session.cancel_pending => sessions.remove(&self.plan_token),
                Some(session) => {
                    session.applying = false;
                    None
                }
                None => None,
            }
        };
        if let Some(session) = removed {
            if let Err(error) = remove_any_path(&session.upstream_temp_dir) {
                log::warn!(
                    "Failed to clean canceled merge temp directory {}: {}",
                    session.upstream_temp_dir.display(),
                    error
                );
            }
        }
    }
}

#[derive(Debug, Clone)]
enum FileContent {
    Text {
        lf: String,
        ending: LineEnding,
        trailing_newline: bool,
        exec: bool,
    },
    Binary {
        exec: bool,
        oversized: bool,
    },
}

fn read_merge_file(entry: &ContentEntry) -> Result<FileContent, AppError> {
    let exec = entry.is_executable();
    let meta = fs::metadata(&entry.path).map_err(AppError::io)?;
    if meta.len() > MAX_EDITABLE_BYTES as u64 {
        return Ok(FileContent::Binary {
            exec,
            oversized: true,
        });
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(&entry.path)
        .and_then(|f| f.take(MAX_EDITABLE_BYTES as u64 + 1).read_to_end(&mut bytes))
        .map_err(AppError::io)?;
    if bytes.len() > MAX_EDITABLE_BYTES {
        return Ok(FileContent::Binary {
            exec,
            oversized: true,
        });
    }
    if bytes.contains(&0) {
        return Ok(FileContent::Binary {
            exec,
            oversized: false,
        });
    }
    let Ok(text) = String::from_utf8(bytes) else {
        return Ok(FileContent::Binary {
            exec,
            oversized: false,
        });
    };
    let ending = detect_line_ending(&text);
    let lf = normalize_to_lf(&text);
    let trailing_newline = lf.ends_with('\n');
    Ok(FileContent::Text {
        lf,
        ending,
        trailing_newline,
        exec,
    })
}

fn files_equivalent(a: &FileContent, b: &FileContent, a_path: &Path, b_path: &Path) -> bool {
    match (a, b) {
        (
            FileContent::Text {
                lf: a_lf,
                exec: a_exec,
                ..
            },
            FileContent::Text {
                lf: b_lf,
                exec: b_exec,
                ..
            },
        ) => a_exec == b_exec && a_lf == b_lf,
        (
            FileContent::Binary {
                exec: a_exec,
                oversized: a_over,
            },
            FileContent::Binary {
                exec: b_exec,
                oversized: b_over,
            },
        ) => {
            if a_exec != b_exec || a_over != b_over {
                return false;
            }
            files_byte_equal(a_path, b_path)
        }
        _ => false,
    }
}

fn files_byte_equal(a: &Path, b: &Path) -> bool {
    let (Ok(mut fa), Ok(mut fb)) = (fs::File::open(a), fs::File::open(b)) else {
        return false;
    };
    let (Ok(ma), Ok(mb)) = (fa.metadata(), fb.metadata()) else {
        return false;
    };
    if ma.len() != mb.len() {
        return false;
    }
    let mut ba = [0u8; 64 * 1024];
    let mut bb = [0u8; 64 * 1024];
    loop {
        let Ok(na) = fa.read(&mut ba) else {
            return false;
        };
        let Ok(nb) = fb.read(&mut bb) else {
            return false;
        };
        if na != nb || ba[..na] != bb[..nb] {
            return false;
        }
        if na == 0 {
            return true;
        }
    }
}

fn split_lf_lines(text: &str) -> Vec<String> {
    if text.is_empty() {
        return Vec::new();
    }
    let trimmed = text.strip_suffix('\n').unwrap_or(text);
    if trimmed.is_empty() && text == "\n" {
        return vec![String::new()];
    }
    trimmed.split('\n').map(str::to_string).collect()
}

fn join_lf_lines(lines: &[String], trailing_newline: bool) -> String {
    if lines.is_empty() {
        return String::new();
    }
    let mut out = lines.join("\n");
    if trailing_newline {
        out.push('\n');
    }
    out
}

#[derive(Debug, Clone)]
struct EditSpan {
    base_start: usize,
    base_end: usize,
    target_start: usize,
    target_end: usize,
}

fn hunk_range(start_1_based: u32, count: u32) -> (usize, usize) {
    if count == 0 {
        let idx = start_1_based as usize;
        (idx, idx)
    } else {
        let start = (start_1_based as usize).saturating_sub(1);
        (start, start + count as usize)
    }
}

fn compute_edit_spans(base: &str, target: &str) -> Result<Vec<EditSpan>, AppError> {
    let mut opts = DiffOptions::new();
    opts.context_lines(0);
    let patch = Patch::from_buffers(
        base.as_bytes(),
        None,
        target.as_bytes(),
        None,
        Some(&mut opts),
    )
    .map_err(|e| AppError::internal(format!("Failed to diff buffers: {e}")))?;

    let mut spans = Vec::with_capacity(patch.num_hunks());
    for idx in 0..patch.num_hunks() {
        let (hunk, _) = patch
            .hunk(idx)
            .map_err(|e| AppError::internal(format!("Failed to read diff hunk: {e}")))?;
        let (base_start, base_end) = hunk_range(hunk.old_start(), hunk.old_lines());
        let (target_start, target_end) = hunk_range(hunk.new_start(), hunk.new_lines());
        spans.push(EditSpan {
            base_start,
            base_end,
            target_start,
            target_end,
        });
    }
    Ok(spans)
}

/// Run system `git merge-file --diff3 -p` on LF-normalized inputs and return `(output_lf, conflict_count)`.
fn run_diff3_merge(
    local_lf: &str,
    base_lf: &str,
    upstream_lf: &str,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<(String, usize), AppError> {
    let dir = tempfile::tempdir().map_err(AppError::io)?;
    let local_path = dir.path().join("local");
    let base_path = dir.path().join("base");
    let upstream_path = dir.path().join("upstream");

    fs::write(&local_path, local_lf.as_bytes()).map_err(AppError::io)?;
    fs::write(&base_path, base_lf.as_bytes()).map_err(AppError::io)?;
    fs::write(&upstream_path, upstream_lf.as_bytes()).map_err(AppError::io)?;

    let mut command = git_command();
    command
        .args([
            "merge-file",
            "--diff3",
            "-p",
            "-L",
            LOCAL_MARKER_LABEL,
            "-L",
            BASE_MARKER_LABEL,
            "-L",
            UPSTREAM_MARKER_LABEL,
        ])
        .arg(&local_path)
        .arg(&base_path)
        .arg(&upstream_path);
    let (status, stdout, stderr) = run_merge_subprocess(command, cancel, MERGE_FILE_TIMEOUT)?;

    let code = status.code().unwrap_or(255);
    if !(0..=127).contains(&code) {
        let stderr = String::from_utf8_lossy(&stderr).trim().to_string();
        return Err(AppError::git(format!(
            "git merge-file failed with exit code {code}: {stderr}"
        )));
    }

    let merged = String::from_utf8(stdout).map_err(|e| {
        AppError::internal(format!("git merge-file produced non-UTF-8 output: {e}"))
    })?;
    Ok((merged, code as usize))
}

fn run_merge_subprocess(
    mut command: Command,
    cancel: Option<&Arc<AtomicBool>>,
    timeout: Duration,
) -> Result<(std::process::ExitStatus, Vec<u8>, Vec<u8>), AppError> {
    if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
        return Err(AppError::git("Merge operation cancelled"));
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::git(format!("Failed to execute git merge-file: {e}")))?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let stdout_thread = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut stream) = stdout {
            let _ = stream.read_to_end(&mut bytes);
        }
        bytes
    });
    let stderr_thread = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        if let Some(mut stream) = stderr {
            let _ = stream.read_to_end(&mut bytes);
        }
        bytes
    });
    let deadline = std::time::Instant::now() + timeout;

    loop {
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_thread.join();
            let _ = stderr_thread.join();
            return Err(AppError::git("Merge operation cancelled"));
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                return Ok((
                    status,
                    stdout_thread.join().unwrap_or_default(),
                    stderr_thread.join().unwrap_or_default(),
                ));
            }
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(AppError::git(format!(
                    "git merge-file timed out after {} seconds",
                    timeout.as_secs()
                )));
            }
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_thread.join();
                let _ = stderr_thread.join();
                return Err(AppError::git(format!(
                    "Failed to wait for git merge-file: {error}"
                )));
            }
        }
    }
}
fn parse_diff3_output_hunks(diff3_text: &str, id_prefix: &str) -> Vec<MergeHunkDto> {
    let lines = split_lf_lines(diff3_text);
    let mut hunks = Vec::new();
    let mut context_buf: Vec<String> = Vec::new();
    let mut i = 0usize;
    let mut next_id = 0usize;

    let flush_context = |hunks: &mut Vec<MergeHunkDto>, buf: &mut Vec<String>, id_gen: &mut usize| {
        if !buf.is_empty() {
            let taken = std::mem::take(buf);
            let id = format!("{id_prefix}-{id_gen}");
            *id_gen += 1;
            hunks.push(MergeHunkDto {
                id,
                kind: MergeHunkKind::Context,
                base_lines: taken.clone(),
                local_lines: taken.clone(),
                upstream_lines: taken.clone(),
                merged_lines: taken,
            });
        }
    };

    let local_header = format!("<<<<<<< {LOCAL_MARKER_LABEL}");
    let base_header = format!("||||||| {BASE_MARKER_LABEL}");
    let upstream_header = format!(">>>>>>> {UPSTREAM_MARKER_LABEL}");

    while i < lines.len() {
        if lines[i] == local_header {
            let mut local_lines = Vec::new();
            let mut base_lines = Vec::new();
            let mut upstream_lines = Vec::new();
            let mut j = i + 1;
            while j < lines.len() && lines[j] != base_header {
                local_lines.push(lines[j].clone());
                j += 1;
            }
            if j < lines.len() && lines[j] == base_header {
                j += 1;
                while j < lines.len() && lines[j] != "=======" {
                    base_lines.push(lines[j].clone());
                    j += 1;
                }
                if j < lines.len() && lines[j] == "=======" {
                    j += 1;
                    while j < lines.len() && lines[j] != upstream_header {
                        upstream_lines.push(lines[j].clone());
                        j += 1;
                    }
                    if j < lines.len() && lines[j] == upstream_header {
                        flush_context(&mut hunks, &mut context_buf, &mut next_id);
                        let id = format!("{id_prefix}-{next_id}");
                        next_id += 1;
                        hunks.push(MergeHunkDto {
                            id,
                            kind: MergeHunkKind::Conflict,
                            base_lines,
                            local_lines,
                            upstream_lines,
                            merged_lines: Vec::new(),
                        });
                        i = j + 1;
                        continue;
                    }
                }
            }
        }
        context_buf.push(lines[i].clone());
        i += 1;
    }

    flush_context(&mut hunks, &mut context_buf, &mut next_id);
    hunks
}

fn build_two_way_hunks(
    base_lf: &str,
    target_lf: &str,
    change_kind: MergeHunkKind,
    local_changed: bool,
) -> Result<Vec<MergeHunkDto>, AppError> {
    let base_lines = split_lf_lines(base_lf);
    let target_lines = split_lf_lines(target_lf);
    let spans = compute_edit_spans(base_lf, target_lf)?;
    let mut hunks = Vec::new();
    let mut cursor = 0usize;
    let mut idx = 0usize;

    for span in spans {
        if span.base_start > cursor {
            let ctx = base_lines[cursor..span.base_start].to_vec();
            hunks.push(MergeHunkDto {
                id: format!("hunk-{idx}"),
                kind: MergeHunkKind::Context,
                base_lines: ctx.clone(),
                local_lines: ctx.clone(),
                upstream_lines: ctx.clone(),
                merged_lines: ctx,
            });
            idx += 1;
        }
        let b_slice = base_lines[span.base_start..span.base_end].to_vec();
        let t_slice = target_lines[span.target_start..span.target_end].to_vec();
        let (l_slice, u_slice) = if local_changed {
            (t_slice.clone(), b_slice.clone())
        } else {
            (b_slice.clone(), t_slice.clone())
        };
        hunks.push(MergeHunkDto {
            id: format!("hunk-{idx}"),
            kind: change_kind,
            base_lines: b_slice,
            local_lines: l_slice,
            upstream_lines: u_slice,
            merged_lines: t_slice,
        });
        idx += 1;
        cursor = span.base_end;
    }

    if cursor < base_lines.len() {
        let ctx = base_lines[cursor..].to_vec();
        hunks.push(MergeHunkDto {
            id: format!("hunk-{idx}"),
            kind: MergeHunkKind::Context,
            base_lines: ctx.clone(),
            local_lines: ctx.clone(),
            upstream_lines: ctx.clone(),
            merged_lines: ctx,
        });
    }

    Ok(hunks)
}

#[derive(Debug)]
struct MergedIntervalGroup {
    base_start: usize,
    base_end: usize,
    local_spans: Vec<EditSpan>,
    upstream_spans: Vec<EditSpan>,
}

fn build_three_way_hunks(
    base_lf: &str,
    local_lf: &str,
    upstream_lf: &str,
    whole_diff3: &str,
    whole_conflicts: usize,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<Vec<MergeHunkDto>, AppError> {
    let base_lines = split_lf_lines(base_lf);
    let local_lines = split_lf_lines(local_lf);
    let upstream_lines = split_lf_lines(upstream_lf);

    let local_spans = compute_edit_spans(base_lf, local_lf)?;
    let upstream_spans = compute_edit_spans(base_lf, upstream_lf)?;

    #[derive(Clone)]
    enum TaggedSpan {
        Local(EditSpan),
        Upstream(EditSpan),
    }
    impl TaggedSpan {
        fn base_start(&self) -> usize {
            match self {
                Self::Local(s) | Self::Upstream(s) => s.base_start,
            }
        }
        fn base_end(&self) -> usize {
            match self {
                Self::Local(s) | Self::Upstream(s) => s.base_end,
            }
        }
    }

    let mut tagged: Vec<TaggedSpan> = local_spans
        .into_iter()
        .map(TaggedSpan::Local)
        .chain(upstream_spans.into_iter().map(TaggedSpan::Upstream))
        .collect();
    tagged.sort_by_key(|s| (s.base_start(), s.base_end()));

    let mut groups: Vec<MergedIntervalGroup> = Vec::new();
    for item in tagged {
        let s_start = item.base_start();
        let s_end = item.base_end();
        if let Some(last) = groups.last_mut() {
            if s_start <= last.base_end {
                last.base_end = last.base_end.max(s_end);
                match item {
                    TaggedSpan::Local(sp) => last.local_spans.push(sp),
                    TaggedSpan::Upstream(sp) => last.upstream_spans.push(sp),
                }
                continue;
            }
        }
        let mut group = MergedIntervalGroup {
            base_start: s_start,
            base_end: s_end,
            local_spans: Vec::new(),
            upstream_spans: Vec::new(),
        };
        match item {
            TaggedSpan::Local(sp) => group.local_spans.push(sp),
            TaggedSpan::Upstream(sp) => group.upstream_spans.push(sp),
        }
        groups.push(group);
    }

    let mut hunks = Vec::new();
    let mut base_cursor = 0usize;
    let mut local_cursor = 0usize;
    let mut upstream_cursor = 0usize;
    let mut hunk_idx = 0usize;

    fn push_hunk(
        hunks: &mut Vec<MergeHunkDto>,
        hunk_idx: &mut usize,
        kind: MergeHunkKind,
        b: Vec<String>,
        l: Vec<String>,
        u: Vec<String>,
        m: Vec<String>,
    ) {
        let id = format!("hunk-{}", *hunk_idx);
        *hunk_idx += 1;
        hunks.push(MergeHunkDto {
            id,
            kind,
            base_lines: b,
            local_lines: l,
            upstream_lines: u,
            merged_lines: m,
        });
    }

    for group in groups {
        if group.base_start > base_cursor {
            let delta = group.base_start - base_cursor;
            let ctx = base_lines[base_cursor..group.base_start].to_vec();
            push_hunk(
                &mut hunks,
                &mut hunk_idx,
                MergeHunkKind::Context,
                ctx.clone(),
                ctx.clone(),
                ctx.clone(),
                ctx,
            );
            local_cursor += delta;
            upstream_cursor += delta;
        }

        let b_slice = base_lines[group.base_start..group.base_end].to_vec();
        let l_start = local_cursor;
        let l_end = if let Some(last) = group.local_spans.last() {
            last.target_end + (group.base_end - last.base_end)
        } else {
            l_start + (group.base_end - group.base_start)
        };
        let u_start = upstream_cursor;
        let u_end = if let Some(last) = group.upstream_spans.last() {
            last.target_end + (group.base_end - last.base_end)
        } else {
            u_start + (group.base_end - group.base_start)
        };

        let l_slice = local_lines[l_start..l_end].to_vec();
        let u_slice = upstream_lines[u_start..u_end].to_vec();

        if !group.local_spans.is_empty() && group.upstream_spans.is_empty() {
            push_hunk(
                &mut hunks,
                &mut hunk_idx,
                MergeHunkKind::LocalOnly,
                b_slice,
                l_slice.clone(),
                u_slice,
                l_slice,
            );
        } else if group.local_spans.is_empty() && !group.upstream_spans.is_empty() {
            push_hunk(
                &mut hunks,
                &mut hunk_idx,
                MergeHunkKind::UpstreamOnly,
                b_slice,
                l_slice,
                u_slice.clone(),
                u_slice,
            );
        } else if l_slice == u_slice {
            push_hunk(
                &mut hunks,
                &mut hunk_idx,
                MergeHunkKind::UpstreamOnly,
                b_slice,
                l_slice,
                u_slice.clone(),
                u_slice,
            );
        } else {
            let b_str = join_lf_lines(&b_slice, !b_slice.is_empty());
            let l_str = join_lf_lines(&l_slice, !l_slice.is_empty());
            let u_str = join_lf_lines(&u_slice, !u_slice.is_empty());
            let (slice_diff3, slice_conflicts) = run_diff3_merge(&l_str, &b_str, &u_str, cancel)?;
            if slice_conflicts == 0 {
                let merged_slice = split_lf_lines(&slice_diff3);
                let kind = if merged_slice == l_slice {
                    MergeHunkKind::LocalOnly
                } else {
                    MergeHunkKind::UpstreamOnly
                };
                push_hunk(
                    &mut hunks,
                    &mut hunk_idx,
                    kind,
                    b_slice,
                    l_slice,
                    u_slice,
                    merged_slice,
                );
            } else {
                for mut sub in parse_diff3_output_hunks(&slice_diff3, "hunk") {
                    sub.id = format!("hunk-{hunk_idx}");
                    hunk_idx += 1;
                    hunks.push(sub);
                }
            }
        }

        base_cursor = group.base_end;
        local_cursor = l_end;
        upstream_cursor = u_end;
    }

    if base_cursor < base_lines.len() {
        let ctx = base_lines[base_cursor..].to_vec();
        push_hunk(
            &mut hunks,
            &mut hunk_idx,
            MergeHunkKind::Context,
            ctx.clone(),
            ctx.clone(),
            ctx.clone(),
            ctx,
        );
    }

    let hunk_conflicts = hunks
        .iter()
        .filter(|h| h.kind == MergeHunkKind::Conflict)
        .count();

    if hunk_conflicts != whole_conflicts {
        return Ok(parse_diff3_output_hunks(whole_diff3, "hunk"));
    }

    if whole_conflicts == 0 {
        let reconstructed = hunks
            .iter()
            .flat_map(|h| h.merged_lines.iter().cloned())
            .collect::<Vec<_>>();
        let expected = split_lf_lines(whole_diff3);
        if reconstructed != expected {
            return Ok(parse_diff3_output_hunks(whole_diff3, "hunk"));
        }
    }

    Ok(hunks)
}

fn index_entries(dir: &Path) -> BTreeMap<String, ContentEntry> {
    content_hash::list_content_files(dir)
        .into_iter()
        .map(|entry| (entry.relative_path.clone(), entry))
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LocalTreeEntryKind {
    Directory,
    File,
    Link,
}

#[derive(Debug)]
struct LocalTreeEntry {
    relative_path: String,
    relative_path_os: PathBuf,
    path: PathBuf,
    kind: LocalTreeEntryKind,
}

fn relative_path_for_merge(root: &Path, path: &Path) -> Result<String, AppError> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| AppError::invalid_input("Local skill entry escaped its root"))?
        .to_string_lossy()
        .into_owned();
    #[cfg(windows)]
    let relative = relative.replace('\\', "/");
    Ok(relative)
}

fn hash_os_str(hasher: &mut Sha256, value: &OsStr) {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let bytes = value.as_bytes();
        hasher.update((bytes.len() as u64).to_le_bytes());
        hasher.update(bytes);
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let encoded: Vec<u16> = value.encode_wide().collect();
        hasher.update((encoded.len() as u64).to_le_bytes());
        for unit in encoded {
            hasher.update(unit.to_le_bytes());
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let text = value.to_string_lossy();
        hasher.update((text.len() as u64).to_le_bytes());
        hasher.update(text.as_bytes());
    }
}

fn is_reparse_link(path: &Path, file_type: &fs::FileType) -> bool {
    if file_type.is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        return fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.file_attributes() & 0x400 != 0);
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

fn collect_local_tree_entries(root: &Path) -> Result<Vec<LocalTreeEntry>, AppError> {
    let root_meta = fs::symlink_metadata(root).map_err(AppError::io)?;
    if is_reparse_link(root, &root_meta.file_type()) {
        return Err(AppError::invalid_input(
            "Refusing to merge through a linked skill root",
        ));
    }
    let mut entries = Vec::new();
    for item in WalkDir::new(root)
        .follow_links(false)
        .sort_by_file_name()
        .into_iter()
        .skip(1)
    {
        let entry = item.map_err(|e| {
            AppError::io(std::io::Error::other(format!(
                "Failed to enumerate local skill tree: {e}"
            )))
        })?;
        let metadata = fs::symlink_metadata(entry.path()).map_err(AppError::io)?;
        let kind = if is_reparse_link(entry.path(), &metadata.file_type()) {
            LocalTreeEntryKind::Link
        } else if metadata.is_dir() {
            LocalTreeEntryKind::Directory
        } else if metadata.is_file() {
            LocalTreeEntryKind::File
        } else {
            continue;
        };
        entries.push(LocalTreeEntry {
            relative_path: relative_path_for_merge(root, entry.path())?,
            relative_path_os: entry
                .path()
                .strip_prefix(root)
                .map_err(|_| AppError::invalid_input("Local skill entry escaped its root"))?
                .to_path_buf(),
            path: entry.into_path(),
            kind,
        });
    }
    Ok(entries)
}

fn local_tree_fingerprint(root: &Path) -> Result<String, AppError> {
    let entries = collect_local_tree_entries(root)?;
    let mut hasher = Sha256::new();
    hasher.update(b"merge-tree-root");
    let root_metadata = fs::symlink_metadata(root).map_err(AppError::io)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        hasher.update((root_metadata.permissions().mode() & 0o7777).to_le_bytes());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        hasher.update(root_metadata.file_attributes().to_le_bytes());
    }
    for entry in entries {
        hash_os_str(&mut hasher, entry.relative_path_os.as_os_str());
        hasher.update([match entry.kind {
            LocalTreeEntryKind::Directory => 1,
            LocalTreeEntryKind::File => 2,
            LocalTreeEntryKind::Link => 3,
        }]);
        match entry.kind {
            LocalTreeEntryKind::Directory => {
                let metadata = fs::symlink_metadata(&entry.path).map_err(AppError::io)?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    hasher.update((metadata.permissions().mode() & 0o7777).to_le_bytes());
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    hasher.update(metadata.file_attributes().to_le_bytes());
                }
            }
            LocalTreeEntryKind::File => {
                let metadata = fs::symlink_metadata(&entry.path).map_err(AppError::io)?;
                hasher.update(metadata.len().to_le_bytes());
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    hasher.update((metadata.permissions().mode() & 0o7777).to_le_bytes());
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    hasher.update(metadata.file_attributes().to_le_bytes());
                }
                let mut file = fs::File::open(&entry.path).map_err(AppError::io)?;
                let mut buffer = [0u8; 64 * 1024];
                loop {
                    let read = file.read(&mut buffer).map_err(AppError::io)?;
                    if read == 0 {
                        break;
                    }
                    hasher.update(&buffer[..read]);
                }
            }
            LocalTreeEntryKind::Link => {
                let target = fs::read_link(&entry.path).map_err(AppError::io)?;
                hash_os_str(&mut hasher, target.as_os_str());
            }
        }
    }
    Ok(hex::encode(hasher.finalize()))
}

fn path_prefix_conflict(left: &str, right: &str) -> bool {
    left == right
        || left
            .strip_prefix(right)
            .is_some_and(|tail| tail.starts_with('/'))
        || right
            .strip_prefix(left)
            .is_some_and(|tail| tail.starts_with('/'))
}

fn validate_no_file_directory_conflicts(paths: &[String]) -> Result<(), AppError> {
    let mut sorted = paths.to_vec();
    sorted.sort();
    sorted.dedup();
    for (index, left) in sorted.iter().enumerate() {
        if let Some(right) = sorted[index + 1..]
            .iter()
            .find(|right| right.starts_with(&format!("{left}/")))
        {
            return Err(AppError::invalid_input(format!(
                "{MERGE_PATH_CONFLICT}: file path '{left}' conflicts with descendant '{right}'"
            )));
        }
    }
    Ok(())
}

fn ensure_untracked_tree_does_not_conflict(
    entries: &[LocalTreeEntry],
    local_content: &BTreeMap<String, ContentEntry>,
    plan_paths: &[String],
) -> Result<(), AppError> {
    for entry in entries {
        for planned in plan_paths {
            if !path_prefix_conflict(&entry.relative_path, planned) {
                continue;
            }
            let is_exact_managed_file = entry.relative_path == *planned
                && entry.kind == LocalTreeEntryKind::File
                && local_content.contains_key(planned);
            if is_exact_managed_file {
                continue;
            }
            let is_parent_directory = entry.kind == LocalTreeEntryKind::Directory
                && planned
                    .strip_prefix(&entry.relative_path)
                    .is_some_and(|tail| tail.starts_with('/'));
            if is_parent_directory {
                continue;
            }
            return Err(AppError::invalid_input(format!(
                "{MERGE_LOCAL_PATH_CONFLICT}: local path '{}' conflicts with merge target '{}'",
                entry.relative_path, planned
            )));
        }
    }
    Ok(())
}

fn copy_local_tree_entries(
    local_root: &Path,
    entries: &[LocalTreeEntry],
    local_content: &BTreeMap<String, ContentEntry>,
    plan_paths: &[String],
    staged_root: &Path,
) -> Result<(), AppError> {
    let _ = local_root;
    ensure_untracked_tree_does_not_conflict(entries, local_content, plan_paths)?;
    let plan_set: HashSet<&str> = plan_paths.iter().map(String::as_str).collect();
    let mut directories = Vec::new();
    for entry in entries {
        let exact_plan_target = plan_set.contains(entry.relative_path.as_str());
        if exact_plan_target {
            continue;
        }
        let destination = staged_root.join(&entry.relative_path_os);
        if !path_guard::is_path_safe(staged_root, &destination) {
            return Err(AppError::invalid_input(format!(
                "Unsafe staged path '{}'",
                entry.relative_path
            )));
        }
        match entry.kind {
            LocalTreeEntryKind::Directory => {
                fs::create_dir_all(&destination).map_err(AppError::io)?;
                directories.push((entry.path.clone(), destination));
            }
            LocalTreeEntryKind::File => {
                if local_content.contains_key(&entry.relative_path) && exact_plan_target {
                    continue;
                }
                if let Some(parent) = destination.parent() {
                    fs::create_dir_all(parent).map_err(AppError::io)?;
                }
                copy_file_preserving_mode(&entry.path, &destination)?;
            }
            LocalTreeEntryKind::Link => {
                if let Some(parent) = destination.parent() {
                    fs::create_dir_all(parent).map_err(AppError::io)?;
                }
                let target = fs::read_link(&entry.path).map_err(AppError::io)?;
                #[cfg(unix)]
                std::os::unix::fs::symlink(target, &destination).map_err(AppError::io)?;
                #[cfg(windows)]
                {
                    if fs::metadata(&entry.path).is_ok_and(|meta| meta.is_dir()) {
                        let target = if target.is_absolute() {
                            target
                        } else {
                            entry.path.parent().unwrap_or(Path::new("")).join(target)
                        };
                        junction::create(&target, &destination).map_err(AppError::io)?;
                    } else {
                        std::os::windows::fs::symlink_file(&target, &destination)
                            .map_err(AppError::io)?;
                    }
                }
            }
        }
    }
    for (source, destination) in directories.into_iter().rev() {
        let permissions = fs::symlink_metadata(source)
            .map_err(AppError::io)?
            .permissions();
        fs::set_permissions(destination, permissions).map_err(AppError::io)?;
    }
    #[cfg(unix)]
    {
        let permissions = fs::symlink_metadata(local_root)
            .map_err(AppError::io)?
            .permissions();
        fs::set_permissions(staged_root, permissions).map_err(AppError::io)?;
    }
    Ok(())
}

fn classify_file_entry(
    rel: &str,
    base_entry: Option<&ContentEntry>,
    local_entry: Option<&ContentEntry>,
    upstream_entry: Option<&ContentEntry>,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<Option<(MergeFileEntryDto, MergeSessionFile)>, AppError> {
    let base_content = base_entry.map(read_merge_file).transpose()?;
    let local_content = local_entry.map(read_merge_file).transpose()?;
    let upstream_content = upstream_entry.map(read_merge_file).transpose()?;

    let local_line_ending = match &local_content {
        Some(FileContent::Text { ending, .. }) => Some(*ending),
        _ => None,
    };
    let upstream_line_ending = match &upstream_content {
        Some(FileContent::Text { ending, .. }) => Some(*ending),
        _ => None,
    };
    let local_exec = local_entry.is_some_and(ContentEntry::is_executable);
    let upstream_exec = upstream_entry.is_some_and(ContentEntry::is_executable);

    let trailing_newline = match (&local_content, &upstream_content, &base_content) {
        (
            Some(FileContent::Text {
                trailing_newline, ..
            }),
            _,
            _,
        ) => *trailing_newline,
        (
            _,
            Some(FileContent::Text {
                trailing_newline, ..
            }),
            _,
        ) => *trailing_newline,
        (
            _,
            _,
            Some(FileContent::Text {
                trailing_newline, ..
            }),
        ) => *trailing_newline,
        _ => true,
    };

    let make_session_file = |kind: MergeFileKind, is_binary: bool| MergeSessionFile {
        kind,
        is_binary,
        local_line_ending,
        upstream_line_ending,
        local_exec,
        upstream_exec,
        local_exists: local_entry.is_some(),
        upstream_exists: upstream_entry.is_some(),
        has_trailing_newline: trailing_newline,
    };

    match (
        base_entry.zip(base_content.as_ref()),
        local_entry.zip(local_content.as_ref()),
        upstream_entry.zip(upstream_content.as_ref()),
    ) {
        (None, None, None) => Ok(None),
        (Some(_), None, None) => Ok(None),
        (None, Some((_, l_c)), None) => {
            let (is_binary, local_text, hunks) = match l_c {
                FileContent::Text { lf, .. } => {
                    let lines = split_lf_lines(lf);
                    (
                        false,
                        Some(lf.clone()),
                        vec![MergeHunkDto {
                            id: "hunk-0".to_string(),
                            kind: MergeHunkKind::LocalOnly,
                            base_lines: Vec::new(),
                            local_lines: lines.clone(),
                            upstream_lines: Vec::new(),
                            merged_lines: lines,
                        }],
                    )
                }
                FileContent::Binary { .. } => (true, None, Vec::new()),
            };
            let entry = MergeFileEntryDto {
                relative_path: rel.to_string(),
                kind: MergeFileKind::LocalAdded,
                hunks,
                local_text: local_text.clone(),
                upstream_text: None,
                merged_text: local_text,
                default_resolution: Some("keep_local".to_string()),
                is_binary,
                base_exists: false,
                local_exists: true,
                upstream_exists: false,
                has_trailing_newline: trailing_newline,
            };
            Ok(Some((
                entry,
                make_session_file(MergeFileKind::LocalAdded, is_binary),
            )))
        }
        (None, None, Some((_, u_c))) => {
            let (is_binary, upstream_text, hunks) = match u_c {
                FileContent::Text { lf, .. } => {
                    let lines = split_lf_lines(lf);
                    (
                        false,
                        Some(lf.clone()),
                        vec![MergeHunkDto {
                            id: "hunk-0".to_string(),
                            kind: MergeHunkKind::UpstreamOnly,
                            base_lines: Vec::new(),
                            local_lines: Vec::new(),
                            upstream_lines: lines.clone(),
                            merged_lines: lines,
                        }],
                    )
                }
                FileContent::Binary { .. } => (true, None, Vec::new()),
            };
            let entry = MergeFileEntryDto {
                relative_path: rel.to_string(),
                kind: MergeFileKind::UpstreamOnly,
                hunks,
                local_text: None,
                upstream_text: upstream_text.clone(),
                merged_text: upstream_text,
                default_resolution: Some("use_upstream".to_string()),
                is_binary,
                base_exists: false,
                local_exists: false,
                upstream_exists: true,
                has_trailing_newline: trailing_newline,
            };
            Ok(Some((
                entry,
                make_session_file(MergeFileKind::UpstreamOnly, is_binary),
            )))
        }
        (Some((b_e, b_c)), Some((l_e, l_c)), None) => {
            let local_matches_base = files_equivalent(b_c, l_c, &b_e.path, &l_e.path);
            let (is_binary, local_text, base_lines) = match l_c {
                FileContent::Text { lf, .. } => {
                    let base_l = match b_c {
                        FileContent::Text { lf: b_lf, .. } => split_lf_lines(b_lf),
                        _ => Vec::new(),
                    };
                    (false, Some(lf.clone()), base_l)
                }
                FileContent::Binary { .. } => (true, None, Vec::new()),
            };
            if local_matches_base {
                let hunks = if is_binary {
                    Vec::new()
                } else {
                    vec![MergeHunkDto {
                        id: "hunk-0".to_string(),
                        kind: MergeHunkKind::UpstreamOnly,
                        base_lines: base_lines.clone(),
                        local_lines: base_lines,
                        upstream_lines: Vec::new(),
                        merged_lines: Vec::new(),
                    }]
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::UpstreamDeleted,
                    hunks,
                    local_text,
                    upstream_text: None,
                    merged_text: None,
                    default_resolution: Some("delete".to_string()),
                    is_binary,
                    base_exists: true,
                    local_exists: true,
                    upstream_exists: false,
                    has_trailing_newline: trailing_newline,
                };
                Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::UpstreamDeleted, is_binary),
                )))
            } else {
                let l_lines = local_text
                    .as_deref()
                    .map(split_lf_lines)
                    .unwrap_or_default();
                let hunks = if is_binary {
                    Vec::new()
                } else {
                    vec![MergeHunkDto {
                        id: "hunk-0".to_string(),
                        kind: MergeHunkKind::Conflict,
                        base_lines,
                        local_lines: l_lines,
                        upstream_lines: Vec::new(),
                        merged_lines: Vec::new(),
                    }]
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::ModifyDeleteConflict,
                    hunks,
                    local_text,
                    upstream_text: None,
                    merged_text: None,
                    default_resolution: None,
                    is_binary,
                    base_exists: true,
                    local_exists: true,
                    upstream_exists: false,
                    has_trailing_newline: trailing_newline,
                };
                Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::ModifyDeleteConflict, is_binary),
                )))
            }
        }
        (Some((b_e, b_c)), None, Some((u_e, u_c))) => {
            let upstream_matches_base = files_equivalent(b_c, u_c, &b_e.path, &u_e.path);
            let (is_binary, upstream_text, base_lines) = match u_c {
                FileContent::Text { lf, .. } => {
                    let base_l = match b_c {
                        FileContent::Text { lf: b_lf, .. } => split_lf_lines(b_lf),
                        _ => Vec::new(),
                    };
                    (false, Some(lf.clone()), base_l)
                }
                FileContent::Binary { .. } => (true, None, Vec::new()),
            };
            if upstream_matches_base {
                let hunks = if is_binary {
                    Vec::new()
                } else {
                    vec![MergeHunkDto {
                        id: "hunk-0".to_string(),
                        kind: MergeHunkKind::LocalOnly,
                        base_lines: base_lines.clone(),
                        local_lines: Vec::new(),
                        upstream_lines: base_lines,
                        merged_lines: Vec::new(),
                    }]
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::LocalOnly,
                    hunks,
                    local_text: None,
                    upstream_text,
                    merged_text: None,
                    default_resolution: Some("delete".to_string()),
                    is_binary,
                    base_exists: true,
                    local_exists: false,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::LocalOnly, is_binary),
                )))
            } else {
                let u_lines = upstream_text
                    .as_deref()
                    .map(split_lf_lines)
                    .unwrap_or_default();
                let hunks = if is_binary {
                    Vec::new()
                } else {
                    vec![MergeHunkDto {
                        id: "hunk-0".to_string(),
                        kind: MergeHunkKind::Conflict,
                        base_lines,
                        local_lines: Vec::new(),
                        upstream_lines: u_lines,
                        merged_lines: Vec::new(),
                    }]
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::ModifyDeleteConflict,
                    hunks,
                    local_text: None,
                    upstream_text,
                    merged_text: None,
                    default_resolution: None,
                    is_binary,
                    base_exists: true,
                    local_exists: false,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::ModifyDeleteConflict, is_binary),
                )))
            }
        }
        (None, Some((l_e, l_c)), Some((u_e, u_c))) => {
            if files_equivalent(l_c, u_c, &l_e.path, &u_e.path) {
                let (is_binary, l_text, u_text, hunks) = match (l_c, u_c) {
                    (FileContent::Text { lf: l_lf, .. }, FileContent::Text { lf: u_lf, .. }) => {
                        let lines = split_lf_lines(u_lf);
                        (
                            false,
                            Some(l_lf.clone()),
                            Some(u_lf.clone()),
                            vec![MergeHunkDto {
                                id: "hunk-0".to_string(),
                                kind: MergeHunkKind::UpstreamOnly,
                                base_lines: Vec::new(),
                                local_lines: lines.clone(),
                                upstream_lines: lines.clone(),
                                merged_lines: lines,
                            }],
                        )
                    }
                    _ => (true, None, None, Vec::new()),
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::AutoMerged,
                    hunks,
                    local_text: l_text,
                    upstream_text: u_text.clone(),
                    merged_text: u_text,
                    default_resolution: Some("use_upstream".to_string()),
                    is_binary,
                    base_exists: false,
                    local_exists: true,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                return Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::AutoMerged, is_binary),
                )));
            }
            classify_three_way_text_or_binary(
                rel,
                "",
                false,
                l_c,
                u_c,
                trailing_newline,
                cancel,
                make_session_file,
            )
        }
        (Some((b_e, b_c)), Some((l_e, l_c)), Some((u_e, u_c))) => {
            let l_eq_u = files_equivalent(l_c, u_c, &l_e.path, &u_e.path);
            let l_eq_b = files_equivalent(l_c, b_c, &l_e.path, &b_e.path);
            let u_eq_b = files_equivalent(u_c, b_c, &u_e.path, &b_e.path);

            if l_eq_b && u_eq_b {
                return Ok(None);
            }
            if l_eq_u {
                let (is_binary, l_text, u_text, hunks) = match (l_c, u_c, b_c) {
                    (
                        FileContent::Text { lf: l_lf, .. },
                        FileContent::Text { lf: u_lf, .. },
                        FileContent::Text { lf: b_lf, .. },
                    ) => {
                        let hunks =
                            build_two_way_hunks(b_lf, u_lf, MergeHunkKind::UpstreamOnly, false)?;
                        (false, Some(l_lf.clone()), Some(u_lf.clone()), hunks)
                    }
                    _ => (true, None, None, Vec::new()),
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::AutoMerged,
                    hunks,
                    local_text: l_text,
                    upstream_text: u_text.clone(),
                    merged_text: u_text,
                    default_resolution: Some("use_upstream".to_string()),
                    is_binary,
                    base_exists: true,
                    local_exists: true,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                return Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::AutoMerged, is_binary),
                )));
            }
            if l_eq_b {
                let (is_binary, l_text, u_text, hunks) = match (l_c, u_c, b_c) {
                    (
                        FileContent::Text { lf: l_lf, .. },
                        FileContent::Text { lf: u_lf, .. },
                        FileContent::Text { lf: b_lf, .. },
                    ) => {
                        let hunks =
                            build_two_way_hunks(b_lf, u_lf, MergeHunkKind::UpstreamOnly, false)?;
                        (false, Some(l_lf.clone()), Some(u_lf.clone()), hunks)
                    }
                    _ => (true, None, None, Vec::new()),
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::UpstreamOnly,
                    hunks,
                    local_text: l_text,
                    upstream_text: u_text.clone(),
                    merged_text: u_text,
                    default_resolution: Some("use_upstream".to_string()),
                    is_binary,
                    base_exists: true,
                    local_exists: true,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                return Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::UpstreamOnly, is_binary),
                )));
            }
            if u_eq_b {
                let (is_binary, l_text, u_text, hunks) = match (l_c, u_c, b_c) {
                    (
                        FileContent::Text { lf: l_lf, .. },
                        FileContent::Text { lf: u_lf, .. },
                        FileContent::Text { lf: b_lf, .. },
                    ) => {
                        let hunks =
                            build_two_way_hunks(b_lf, l_lf, MergeHunkKind::LocalOnly, true)?;
                        (false, Some(l_lf.clone()), Some(u_lf.clone()), hunks)
                    }
                    _ => (true, None, None, Vec::new()),
                };
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::LocalOnly,
                    hunks,
                    local_text: l_text.clone(),
                    upstream_text: u_text,
                    merged_text: l_text,
                    default_resolution: Some("keep_local".to_string()),
                    is_binary,
                    base_exists: true,
                    local_exists: true,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                return Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::LocalOnly, is_binary),
                )));
            }

            let base_lf = match b_c {
                FileContent::Text { lf, .. } => lf.as_str(),
                FileContent::Binary { .. } => {
                    let entry = MergeFileEntryDto {
                        relative_path: rel.to_string(),
                        kind: MergeFileKind::BinaryConflict,
                        hunks: Vec::new(),
                        local_text: None,
                        upstream_text: None,
                        merged_text: None,
                        default_resolution: None,
                        is_binary: true,
                        base_exists: true,
                        local_exists: true,
                        upstream_exists: true,
                        has_trailing_newline: false,
                    };
                    return Ok(Some((
                        entry,
                        make_session_file(MergeFileKind::BinaryConflict, true),
                    )));
                }
            };

            classify_three_way_text_or_binary(
                rel,
                base_lf,
                true,
                l_c,
                u_c,
                trailing_newline,
                cancel,
                make_session_file,
            )
        }
    }
}

fn classify_three_way_text_or_binary(
    rel: &str,
    base_lf: &str,
    base_exists: bool,
    l_c: &FileContent,
    u_c: &FileContent,
    trailing_newline: bool,
    cancel: Option<&Arc<AtomicBool>>,
    make_session_file: impl Fn(MergeFileKind, bool) -> MergeSessionFile,
) -> Result<Option<(MergeFileEntryDto, MergeSessionFile)>, AppError> {
    match (l_c, u_c) {
        (FileContent::Text { lf: l_lf, .. }, FileContent::Text { lf: u_lf, .. }) => {
            let (whole_diff3, conflicts) = run_diff3_merge(l_lf, base_lf, u_lf, cancel)?;
            let hunks =
                build_three_way_hunks(base_lf, l_lf, u_lf, &whole_diff3, conflicts, cancel)?;
            if conflicts == 0 {
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::AutoMerged,
                    hunks,
                    local_text: Some(l_lf.clone()),
                    upstream_text: Some(u_lf.clone()),
                    merged_text: Some(whole_diff3),
                    default_resolution: Some("custom_text".to_string()),
                    is_binary: false,
                    base_exists,
                    local_exists: true,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::AutoMerged, false),
                )))
            } else {
                let entry = MergeFileEntryDto {
                    relative_path: rel.to_string(),
                    kind: MergeFileKind::TextConflict,
                    hunks,
                    local_text: Some(l_lf.clone()),
                    upstream_text: Some(u_lf.clone()),
                    merged_text: None,
                    default_resolution: None,
                    is_binary: false,
                    base_exists,
                    local_exists: true,
                    upstream_exists: true,
                    has_trailing_newline: trailing_newline,
                };
                Ok(Some((
                    entry,
                    make_session_file(MergeFileKind::TextConflict, false),
                )))
            }
        }
        _ => {
            let entry = MergeFileEntryDto {
                relative_path: rel.to_string(),
                kind: MergeFileKind::BinaryConflict,
                hunks: Vec::new(),
                local_text: None,
                upstream_text: None,
                merged_text: None,
                default_resolution: None,
                is_binary: true,
                base_exists,
                local_exists: true,
                upstream_exists: true,
                has_trailing_newline: false,
            };
            Ok(Some((
                entry,
                make_session_file(MergeFileKind::BinaryConflict, true),
            )))
        }
    }
}

pub fn prepare_skill_update_merge(
    store: &SkillStore,
    skill_id: &str,
    proxy_config: &ProxyConfig,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<MergePlanDto, AppError> {
    let skill = store
        .get_skill_by_id(skill_id)
        .map_err(AppError::db)?
        .ok_or_else(|| AppError::not_found("Skill not found"))?;

    if !matches!(skill.source_type.as_str(), "git" | "skillssh") {
        return Err(AppError::invalid_input(
            "Three-way merge update is only supported for git and skillssh skills",
        ));
    }
    if !baseline::has_baseline(&skill.id) {
        return Err(AppError::not_found(
            "No local baseline found for this skill",
        ));
    }

    let git_source = git_source_from_skill(&skill)?;
    git_fetcher::validate_git_url(&git_source.clone_url).map_err(AppError::git)?;
    let remote_revision = match git_fetcher::resolve_remote_revision_cancellable(
        &git_source.clone_url,
        git_source.branch.as_deref(),
        proxy_config,
        cancel,
    ) {
        Ok(revision) => revision,
        Err(error)
            if error.to_string().contains("cancelled")
                || error.to_string().contains("canceled") =>
        {
            return Err(AppError::classify_git_error(error));
        }
        Err(error) => {
            let message = error.to_string();
            let _ = store.update_skill_check_state(
                skill_id,
                skill.remote_revision.as_deref(),
                "error",
                Some(&message),
            );
            return Err(AppError::git(message));
        }
    };

    let clone_temp_dir = git_fetcher::clone_repo_ref_scoped(
        &git_source.clone_url,
        git_source.branch.as_deref(),
        git_source.subpath.as_deref(),
        cancel,
        proxy_config,
        None,
    )
    .map_err(AppError::classify_git_error)?;

    let merge_temp_root = match create_merge_temp_root() {
        Ok(path) => path,
        Err(error) => {
            git_fetcher::cleanup_temp(&clone_temp_dir);
            return Err(error);
        }
    };
    let mut temp_guard = TempDirGuard::new(merge_temp_root.clone());
    let upstream_clean_dir = merge_temp_root.join("upstream");

    let resolved_res = (|| -> Result<Option<String>, AppError> {
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            return Err(AppError::git("Merge preparation cancelled"));
        }
        git_fetcher::checkout_revision(&clone_temp_dir, &remote_revision).map_err(AppError::git)?;
        let skill_dir = match resolve_skill_dir(
            &clone_temp_dir,
            git_source.subpath.as_deref(),
            git_source.locator_skill_id.as_deref(),
        ) {
            Ok(dir) => dir,
            Err(err) if upstream_absence_is_certain(&clone_temp_dir, &git_source, &err) => {
                let _lock =
                    RepoLock::acquire_foreground("record removed source").map_err(AppError::db)?;
                store
                    .update_skill_check_state(skill_id, Some(&remote_revision), "source_gone", None)
                    .map_err(AppError::db)?;
                return Err(AppError::not_found(format!(
                    "{MERGE_SOURCE_GONE}: Upstream skill directory no longer exists"
                )));
            }
            Err(err) => return Err(err),
        };
        let subpath = git_fetcher::relative_subpath(&clone_temp_dir, &skill_dir);
        installer::install_skill_dir_to_destination(&skill_dir, &skill.name, &upstream_clean_dir)
            .map_err(AppError::io)?;
        Ok(subpath)
    })();

    git_fetcher::cleanup_temp(&clone_temp_dir);
    let resolved_subpath = resolved_res?;

    let mut effective_source = git_source;
    if resolved_subpath.is_some() {
        effective_source.subpath = resolved_subpath;
    }

    let plan = prepare_merge_plan_with_upstream_dir_and_root(
        store,
        &skill,
        &effective_source,
        &remote_revision,
        upstream_clean_dir,
        merge_temp_root,
        cancel,
    )?;
    temp_guard.release();
    Ok(plan)
}

#[cfg(test)]
pub(crate) fn prepare_merge_plan_with_upstream_dir(
    store: &SkillStore,
    skill: &SkillRecord,
    git_source: &GitSkillSource,
    upstream_revision: &str,
    upstream_clean_dir: PathBuf,
) -> Result<MergePlanDto, AppError> {
    let temp_root = upstream_clean_dir.clone();
    prepare_merge_plan_with_upstream_dir_and_root(
        store,
        skill,
        git_source,
        upstream_revision,
        upstream_clean_dir,
        temp_root,
        None,
    )
}

fn prepare_merge_plan_with_upstream_dir_and_root(
    store: &SkillStore,
    skill: &SkillRecord,
    git_source: &GitSkillSource,
    upstream_revision: &str,
    upstream_clean_dir: PathBuf,
    temp_root: PathBuf,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<MergePlanDto, AppError> {
    let mut temp_guard = TempDirGuard::new(temp_root.clone());
    let central_dir = library_dir(&skill.central_path)?;
    if !baseline::has_baseline(&skill.id) {
        return Err(AppError::not_found(
            "No local baseline found for this skill",
        ));
    }
    let base_dir = baseline::baseline_dir(&skill.id);
    let local_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    let local_tree_fingerprint = local_tree_fingerprint(&central_dir)?;

    let base_map = index_entries(&base_dir);
    let local_map = index_entries(&central_dir);
    let upstream_map = index_entries(&upstream_clean_dir);

    let mut all_paths: Vec<String> = base_map
        .keys()
        .chain(local_map.keys())
        .chain(upstream_map.keys())
        .cloned()
        .collect();
    all_paths.sort();
    all_paths.dedup();
    validate_no_file_directory_conflicts(&all_paths)?;
    let local_tree_entries = collect_local_tree_entries(&central_dir)?;
    ensure_untracked_tree_does_not_conflict(&local_tree_entries, &local_map, &all_paths)?;

    let mut files = Vec::new();
    let mut session_files = HashMap::new();
    let mut all_plan_paths = Vec::new();
    let mut conflict_count = 0usize;

    for rel in all_paths {
        if cancel.is_some_and(|flag| flag.load(Ordering::SeqCst)) {
            return Err(AppError::git("Merge preparation cancelled"));
        }
        if let Some((entry, session_file)) = classify_file_entry(
            &rel,
            base_map.get(&rel),
            local_map.get(&rel),
            upstream_map.get(&rel),
            cancel,
        )? {
            if matches!(
                entry.kind,
                MergeFileKind::TextConflict
                    | MergeFileKind::ModifyDeleteConflict
                    | MergeFileKind::BinaryConflict
            ) {
                conflict_count += 1;
            }
            all_plan_paths.push(rel.clone());
            session_files.insert(rel, session_file);
            files.push(entry);
        }
    }

    // Sort priority: conflicts first, then auto_merged, local_only/local_added, upstream changes.
    files.sort_by_key(|f| match f.kind {
        MergeFileKind::TextConflict => (0u8, f.relative_path.clone()),
        MergeFileKind::ModifyDeleteConflict => (1u8, f.relative_path.clone()),
        MergeFileKind::BinaryConflict => (2u8, f.relative_path.clone()),
        MergeFileKind::AutoMerged => (3u8, f.relative_path.clone()),
        MergeFileKind::LocalOnly => (4u8, f.relative_path.clone()),
        MergeFileKind::LocalAdded => (5u8, f.relative_path.clone()),
        MergeFileKind::UpstreamOnly => (6u8, f.relative_path.clone()),
        MergeFileKind::UpstreamDeleted => (7u8, f.relative_path.clone()),
    });

    let plan_token = uuid::Uuid::new_v4().to_string();
    let session = MergeSession {
        skill_id: skill.id.clone(),
        local_hash,
        local_tree_fingerprint,
        source_type: skill.source_type.clone(),
        source_ref: skill.source_ref.clone(),
        source_ref_resolved: skill.source_ref_resolved.clone(),
        source_identity_subpath: skill.source_subpath.clone(),
        source_identity_branch: skill.source_branch.clone(),
        source_revision: skill.source_revision.clone(),
        upstream_revision: upstream_revision.to_string(),
        source_clone_url: git_source.clone_url.clone(),
        source_subpath: git_source.subpath.clone(),
        source_branch: git_source.branch.clone(),
        upstream_temp_dir: temp_root,
        upstream_skill_dir: upstream_clean_dir,
        files: session_files,
        all_plan_paths,
        applying: false,
        cancel_pending: false,
    };

    let stale_dirs: Vec<PathBuf> = {
        let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
        let old_tokens: Vec<String> = sessions
            .iter()
            .filter(|(_, s)| s.skill_id == skill.id && !s.applying)
            .map(|(k, _)| k.clone())
            .collect();
        for session in sessions
            .values_mut()
            .filter(|s| s.skill_id == skill.id && s.applying)
        {
            session.cancel_pending = true;
        }
        let mut dirs = Vec::new();
        for tok in old_tokens {
            if let Some(old) = sessions.remove(&tok) {
                dirs.push(old.upstream_temp_dir);
            }
        }
        sessions.insert(plan_token.clone(), session);
        dirs
    };
    temp_guard.release();

    for old_dir in stale_dirs {
        if old_dir.exists() {
            let _ = fs::remove_dir_all(&old_dir);
        }
    }

    // Keep store untouched during prepare; only ensure caller gets up-to-date metadata.
    let _ = store;

    Ok(MergePlanDto {
        plan_token,
        skill_id: skill.id.clone(),
        skill_name: skill.name.clone(),
        upstream_revision: upstream_revision.to_string(),
        conflict_count,
        files,
    })
}

fn contains_conflict_markers(text: &str) -> bool {
    let lf = normalize_to_lf(text);
    let mut saw_start = false;
    let mut saw_mid = false;
    for line in lf.split('\n') {
        if line.starts_with("<<<<<<< ") {
            saw_start = true;
            saw_mid = false;
        } else if saw_start && line == "=======" {
            saw_mid = true;
        } else if saw_start && saw_mid && line.starts_with(">>>>>>> ") {
            return true;
        }
    }
    false
}

fn copy_file_preserving_mode(src: &Path, dst: &Path) -> Result<(), AppError> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(AppError::io)?;
    }
    fs::copy(src, dst).map_err(AppError::io)?;
    #[cfg(unix)]
    if let Ok(meta) = fs::metadata(src) {
        let _ = fs::set_permissions(dst, meta.permissions());
    }
    Ok(())
}

#[cfg(test)]
static TEST_COMMIT_FAILURE: Mutex<Option<&'static str>> = Mutex::new(None);
#[cfg(test)]
static TEST_POST_STAGE_MUTATION: Mutex<Option<(PathBuf, PathBuf, String)>> = Mutex::new(None);
#[cfg(test)]
static TEST_BACKUP_CLEANUP_FAILURE: AtomicBool = AtomicBool::new(false);

fn maybe_inject_commit_failure(step: &'static str) -> Result<(), AppError> {
    #[cfg(test)]
    {
        let mut failure = TEST_COMMIT_FAILURE
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *failure == Some(step) {
            *failure = None;
            return Err(AppError::internal(format!(
                "Injected merge commit failure at {step}"
            )));
        }
    }
    let _ = step;
    Ok(())
}

fn run_after_stage_test_hook() -> Result<(), AppError> {
    #[cfg(test)]
    if let Some((directory, relative_path, contents)) = TEST_POST_STAGE_MUTATION
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .take()
    {
        fs::write(directory.join(relative_path), contents).map_err(AppError::io)?;
    }
    Ok(())
}

fn cleanup_committed_skill_backup(path: &Path) -> Result<(), AppError> {
    #[cfg(test)]
    if TEST_BACKUP_CLEANUP_FAILURE.swap(false, Ordering::SeqCst) {
        return Err(AppError::io("Injected committed backup cleanup failure"));
    }
    cleanup_skill_directory_backup(path)
}

pub fn apply_skill_update_merge(
    store: &SkillStore,
    skill_id: &str,
    plan_token: &str,
    resolutions: Vec<FileResolutionInput>,
) -> Result<ApplyMergeResultDto, AppError> {
    let _lock = RepoLock::acquire_foreground("apply skill merge").map_err(AppError::db)?;

    let skill = store
        .get_skill_by_id(skill_id)
        .map_err(AppError::db)?
        .ok_or_else(|| AppError::not_found("Skill not found"))?;
    let central_dir = library_dir(&skill.central_path)?;
    let (mut session_guard, session) = ApplyingSessionGuard::begin(plan_token, skill_id)?;
    let result = (|| -> Result<ApplyMergeResultDto, AppError> {
        if skill.source_type != session.source_type
            || skill.source_ref != session.source_ref
            || skill.source_ref_resolved != session.source_ref_resolved
            || skill.source_subpath != session.source_identity_subpath
            || skill.source_branch != session.source_identity_branch
            || skill.source_revision != session.source_revision
        {
            session_guard.discard()?;
            return Err(AppError::invalid_input(format!(
                "{MERGE_PLAN_STALE}: Skill source changed since merge review was prepared"
            )));
        }
        let current_source = match git_source_from_skill(&skill) {
            Ok(source) => source,
            Err(_) => {
                session_guard.discard()?;
                return Err(AppError::invalid_input(format!(
                    "{MERGE_PLAN_STALE}: Skill source changed since merge review was prepared"
                )));
            }
        };
        if current_source.clone_url != session.source_clone_url {
            session_guard.discard()?;
            return Err(AppError::invalid_input(format!(
                "{MERGE_PLAN_STALE}: Skill source changed since merge review was prepared"
            )));
        }

        let current_local_hash =
            content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
        let current_tree_fingerprint = local_tree_fingerprint(&central_dir)?;
        if current_local_hash != session.local_hash
            || current_tree_fingerprint != session.local_tree_fingerprint
        {
            session_guard.discard()?;
            return Err(AppError::invalid_input(format!(
                "{MERGE_PLAN_STALE}: Local skill tree changed since merge review was prepared"
            )));
        }
        if !session.upstream_temp_dir.is_dir() || !session.upstream_skill_dir.is_dir() {
            session_guard.discard()?;
            return Err(AppError::not_found(format!(
                "{MERGE_PLAN_STALE}: Upstream temporary directory missing"
            )));
        }
        validate_no_file_directory_conflicts(&session.all_plan_paths)?;

        let mut res_map: HashMap<String, FileResolutionInput> = HashMap::new();
        for item in resolutions {
            res_map.insert(item.relative_path.clone(), item);
        }

        for rel in &session.all_plan_paths {
            let Some(meta) = session.files.get(rel) else {
                continue;
            };
            let Some(res) = res_map.get(rel) else {
                return Err(AppError::invalid_input(format!(
                    "{MERGE_CONFLICTS_UNRESOLVED}: Missing resolution for '{rel}'"
                )));
            };

            validate_create_relative_path(rel)?;
            match res.action.as_str() {
                "keep_local" => {
                    if !meta.local_exists {
                        return Err(AppError::invalid_input(format!(
                            "Cannot keep missing local file '{rel}'"
                        )));
                    }
                }
                "use_upstream" => {
                    if !meta.upstream_exists {
                        return Err(AppError::invalid_input(format!(
                            "Cannot use missing upstream file '{rel}'"
                        )));
                    }
                }
                "delete" => {
                    if is_root_skill_marker(rel) {
                        return Err(AppError::invalid_input(
                            "Cannot delete root SKILL.md during merge",
                        ));
                    }
                }
                "custom_text" => {
                    if meta.is_binary {
                        return Err(AppError::invalid_input(format!(
                            "Cannot write custom_text to binary file '{rel}'"
                        )));
                    }
                    let Some(text) = res.custom_text.as_deref() else {
                        return Err(AppError::invalid_input(format!(
                            "Missing custom_text for '{rel}'"
                        )));
                    };
                    if matches!(
                        meta.kind,
                        MergeFileKind::TextConflict | MergeFileKind::ModifyDeleteConflict
                    ) && contains_conflict_markers(text)
                    {
                        return Err(AppError::invalid_input(format!(
                            "{MERGE_CONFLICTS_UNRESOLVED}: Unresolved conflict markers remain in '{rel}'"
                        )));
                    }
                }
                other => {
                    return Err(AppError::invalid_input(format!(
                        "Unsupported merge resolution action '{other}' for '{rel}'"
                    )));
                }
            }
        }

        let staged_path = staged_path_for(&skill.central_path)?;
        let mut staged_guard = TempDirGuard::new(staged_path.clone());
        fs::create_dir_all(&staged_path).map_err(AppError::io)?;
        let local_entries = index_entries(&central_dir);
        let local_tree_entries = collect_local_tree_entries(&central_dir)?;
        copy_local_tree_entries(
            &central_dir,
            &local_tree_entries,
            &local_entries,
            &session.all_plan_paths,
            &staged_path,
        )?;
        let upstream_entries = index_entries(&session.upstream_skill_dir);

        let mut applied_files = 0usize;
        for rel in &session.all_plan_paths {
            let res = &res_map[rel];
            let meta = &session.files[rel];
            let dst = resolve_safe_stage_target(&staged_path, rel)?;
            match res.action.as_str() {
                "delete" => applied_files += 1,
                "keep_local" => {
                    let src = local_entries
                        .get(rel)
                        .map(|entry| entry.path.clone())
                        .ok_or_else(|| {
                            AppError::not_found(format!("Missing local file '{rel}'"))
                        })?;
                    copy_file_preserving_mode(&src, &dst)?;
                    applied_files += 1;
                }
                "use_upstream" => {
                    let src = upstream_entries
                        .get(rel)
                        .map(|entry| entry.path.clone())
                        .ok_or_else(|| {
                            AppError::not_found(format!("Missing upstream file '{rel}'"))
                        })?;
                    copy_file_preserving_mode(&src, &dst)?;
                    applied_files += 1;
                }
                "custom_text" => {
                    let raw_lf = res.custom_text.as_deref().unwrap_or_default();
                    let mut normalized = normalize_to_lf(raw_lf);
                    if meta.has_trailing_newline
                        && !normalized.is_empty()
                        && !normalized.ends_with('\n')
                    {
                        normalized.push('\n');
                    }
                    let ending = meta
                        .local_line_ending
                        .or(meta.upstream_line_ending)
                        .unwrap_or(LineEnding::Lf);
                    let out_str = apply_line_ending(&normalized, ending);

                    #[cfg(unix)]
                    let preserve_perms = {
                        use std::os::unix::fs::PermissionsExt;
                        let mode = if meta.local_exec || meta.upstream_exec {
                            0o755
                        } else {
                            0o644
                        };
                        Some(fs::Permissions::from_mode(mode))
                    };

                    atomic_write_file(
                        &dst,
                        out_str.as_bytes(),
                        #[cfg(unix)]
                        preserve_perms,
                    )?;
                    applied_files += 1;
                }
                _ => unreachable!(),
            }
        }

        if !staged_path.join("SKILL.md").is_file() && !staged_path.join("skill.md").is_file() {
            return Err(AppError::invalid_input(
                "Merged skill directory is missing SKILL.md",
            ));
        }
        let new_hash = content_hash::hash_directory(&staged_path).map_err(AppError::io)?;
        let next_description = skill_metadata::parse_skill_md(&staged_path).description;
        run_after_stage_test_hook()?;
        let pre_swap_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
        let pre_swap_fingerprint = local_tree_fingerprint(&central_dir)?;
        if pre_swap_hash != session.local_hash
            || pre_swap_fingerprint != session.local_tree_fingerprint
        {
            session_guard.discard()?;
            return Err(AppError::invalid_input(format!(
                "{MERGE_PLAN_STALE}: Local skill tree changed while the merge was being staged"
            )));
        }

        file_watcher::mute_self_writes(&central_dir);
        let central_backup = swap_skill_directory_retaining_backup(&staged_path, &central_dir)?;
        staged_guard.release();

        let mut baseline_dir_backup: Option<RetainedPath> = None;
        let mut baseline_hash_backup: Option<RetainedPath> = None;
        let mut metadata_backup: Option<RetainedPath> = None;
        let commit_result = (|| -> Result<ManagedSkillDto, AppError> {
            baseline_dir_backup = Some(RetainedPath::retain(baseline::baseline_dir(&skill.id))?);
            baseline_hash_backup = Some(RetainedPath::retain(baseline::baseline_hash_path(
                &skill.id,
            ))?);
            baseline::invalidate_local_cache(&central_dir);
            baseline::write_baseline_from_dir(&skill.id, &session.upstream_skill_dir)
                .map_err(AppError::io)?;

            store
                .update_skill_after_merge(
                    &skill.id,
                    Some(&session.source_clone_url),
                    session.source_subpath.as_deref(),
                    session.source_branch.as_deref(),
                    &session.upstream_revision,
                    &skill.name,
                    next_description.as_deref(),
                    &new_hash,
                )
                .map_err(AppError::db)?;
            maybe_inject_commit_failure("copy_resync")?;
            resync_copy_targets(store, &skill.id)?;

            metadata_backup = Some(RetainedPath::retain(sync_metadata::metadata_dir())?);
            maybe_inject_commit_failure("metadata_write")?;
            sync_metadata::write_all_from_db_unlocked(store).map_err(AppError::db)?;
            maybe_inject_commit_failure("managed_skill_read")?;
            managed_skill_by_id(store, &skill.id)
        })();

        let updated_skill = match commit_result {
            Ok(updated_skill) => updated_skill,
            Err(commit_error) => {
                let mut rollback_errors = Vec::new();
                if let Err(error) = restore_skill_directory_backup(&central_backup, &central_dir) {
                    rollback_errors.push(format!("skill directory: {}", error.message));
                }
                if let Some(backup) = baseline_dir_backup.as_mut() {
                    if let Err(error) = backup.restore() {
                        rollback_errors.push(format!("baseline directory: {}", error.message));
                    }
                }
                if let Some(backup) = baseline_hash_backup.as_mut() {
                    if let Err(error) = backup.restore() {
                        rollback_errors.push(format!("baseline hash: {}", error.message));
                    }
                }
                if let Err(error) = store.restore_skill_merge_state(&skill) {
                    rollback_errors.push(format!("SQLite skill record: {error}"));
                }
                let restored_hash = content_hash::hash_directory(&central_dir)
                    .map(|hash| hash == session.local_hash)
                    .unwrap_or(false);
                if restored_hash {
                    if let Err(error) = resync_copy_targets(store, &skill.id) {
                        rollback_errors.push(format!("copy targets: {}", error.message));
                    }
                } else {
                    rollback_errors.push(
                        "copy targets were not resynchronized because the old skill tree could not be verified"
                            .to_string(),
                    );
                }
                if let Some(backup) = metadata_backup.as_mut() {
                    if let Err(error) = backup.restore() {
                        rollback_errors
                            .push(format!(".skills-manager metadata: {}", error.message));
                    }
                }
                baseline::invalidate_local_cache(&central_dir);
                file_watcher::mute_self_writes(&central_dir);
                let message = if rollback_errors.is_empty() {
                    commit_error.message
                } else {
                    format!(
                        "{}; rollback failures: {}",
                        commit_error.message,
                        rollback_errors.join("; ")
                    )
                };
                return Err(AppError::internal(message));
            }
        };

        if let Err(error) = cleanup_committed_skill_backup(&central_backup) {
            log::warn!(
                "Merge committed, but old skill backup {} could not be removed: {}",
                central_backup.display(),
                error.message
            );
        }
        for (label, backup) in [
            ("baseline directory", baseline_dir_backup.as_mut()),
            ("baseline hash", baseline_hash_backup.as_mut()),
            (".skills-manager metadata", metadata_backup.as_mut()),
        ] {
            if let Some(backup) = backup {
                if let Err(error) = backup.commit_cleanup() {
                    log::warn!(
                        "Merge committed, but old {label} at {} could not be removed: {}",
                        backup.target.display(),
                        error.message
                    );
                }
            }
        }
        file_watcher::mute_self_writes(&central_dir);
        Ok(ApplyMergeResultDto {
            skill: updated_skill,
            applied_files,
        })
    })();

    match result {
        Ok(applied) => {
            session_guard.finish_success();
            Ok(applied)
        }
        Err(error) => match session_guard.finish_failure() {
            Ok(()) => Err(error),
            Err(cleanup_error) => Err(AppError::internal(format!(
                "{}; failed to clean the canceled merge session: {}",
                error.message, cleanup_error.message
            ))),
        },
    }
}

fn resolve_safe_stage_target(staged_root: &Path, relative_path: &str) -> Result<PathBuf, AppError> {
    let mut dst = staged_root.to_path_buf();
    for seg in relative_path.split('/') {
        dst.push(seg);
    }
    if !path_guard::is_path_safe(staged_root, &dst) {
        return Err(AppError::invalid_input(format!(
            "Unsafe target path '{relative_path}'"
        )));
    }
    Ok(dst)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::central_repo;
    use tempfile::{tempdir, TempDir};

    struct MergeTestEnv {
        _guard: std::sync::MutexGuard<'static, ()>,
        _tmp: TempDir,
        skills_dir: PathBuf,
        store: SkillStore,
    }

    impl MergeTestEnv {
        fn new() -> Self {
            let guard = central_repo::test_base_dir_lock();
            let tmp = tempdir().unwrap();
            let base_dir = tmp.path().join("base");
            let skills_dir = base_dir.join("skills");
            fs::create_dir_all(&skills_dir).unwrap();
            central_repo::set_test_base_dir_override(Some(base_dir.clone()));
            let store = SkillStore::new(&base_dir.join("skills-master.db")).unwrap();
            Self {
                _guard: guard,
                _tmp: tmp,
                skills_dir,
                store,
            }
        }
    }

    impl Drop for MergeTestEnv {
        fn drop(&mut self) {
            central_repo::set_test_base_dir_override(None);
        }
    }

    fn insert_git_skill(store: &SkillStore, id: &str, central_dir: &Path) -> SkillRecord {
        let now = chrono::Utc::now().timestamp_millis();
        let rec = SkillRecord {
            id: id.to_string(),
            name: id.to_string(),
            description: Some("Initial".to_string()),
            source_type: "git".to_string(),
            source_ref: Some("https://github.com/example/repo.git".to_string()),
            source_ref_resolved: Some("https://github.com/example/repo.git".to_string()),
            source_subpath: None,
            source_branch: Some("main".to_string()),
            source_revision: Some("rev-base".to_string()),
            remote_revision: Some("rev-upstream".to_string()),
            central_path: central_dir.to_string_lossy().to_string(),
            content_hash: Some(content_hash::hash_directory(central_dir).unwrap()),
            enabled: true,
            created_at: now,
            updated_at: now,
            status: "ok".to_string(),
            update_status: "update_available".to_string(),
            last_checked_at: Some(now),
            last_check_error: None,
        };
        store.insert_skill(&rec).unwrap();
        rec
    }

    fn prepare_simple_merge(
        env: &MergeTestEnv,
        id: &str,
        add_local_entries: impl FnOnce(&Path),
    ) -> (
        SkillRecord,
        PathBuf,
        PathBuf,
        MergePlanDto,
        Vec<FileResolutionInput>,
    ) {
        let central_dir = env.skills_dir.join(id);
        fs::create_dir_all(&central_dir).unwrap();
        let base_dir = env._tmp.path().join(format!("{id}-base"));
        fs::create_dir_all(&base_dir).unwrap();
        let original =
            format!("---\nname: {id}\n---\nline one\nline two\nline three\nline four\nline five\n");
        fs::write(base_dir.join("SKILL.md"), &original).unwrap();
        baseline::write_baseline_from_dir(id, &base_dir).unwrap();
        let local = original.replacen("line one", "local one", 1);
        fs::write(central_dir.join("SKILL.md"), local).unwrap();
        add_local_entries(&central_dir);

        let upstream_dir = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}{id}"));
        fs::create_dir_all(&upstream_dir).unwrap();
        let upstream = original.replacen("line five", "upstream five", 1);
        fs::write(upstream_dir.join("SKILL.md"), upstream).unwrap();

        let skill = insert_git_skill(&env.store, id, &central_dir);
        let source = git_source_from_skill(&skill).unwrap();
        let plan = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-merge-next",
            upstream_dir.clone(),
        )
        .unwrap();
        let resolutions = plan
            .files
            .iter()
            .map(|file| FileResolutionInput {
                relative_path: file.relative_path.clone(),
                action: file.default_resolution.clone().unwrap(),
                custom_text: file.merged_text.clone(),
            })
            .collect();
        (skill, central_dir, upstream_dir, plan, resolutions)
    }

    #[cfg(unix)]
    #[test]
    fn merge_temp_root_is_private_on_unix() {
        let path = create_merge_temp_root().unwrap();
        use std::os::unix::fs::PermissionsExt;
        let metadata = fs::metadata(&path).unwrap();
        assert_eq!(metadata.permissions().mode() & 0o777, 0o700);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn cancel_prepare_request_sets_network_cancel_signal() {
        let request_id = format!("merge-request-{}", uuid::Uuid::new_v4());
        let cancel = register_prepare_cancellation(&request_id).unwrap();
        assert!(!cancel.load(Ordering::SeqCst));
        cancel_skill_update_merge_request(None, Some(&request_id)).unwrap();
        assert!(cancel.load(Ordering::SeqCst));
        finish_prepare_cancellation(&request_id);
        assert!(!prepare_cancellations()
            .lock()
            .unwrap()
            .contains_key(&request_id));
    }

    #[test]
    fn canceled_plan_preparation_cleans_its_temporary_root() {
        let env = MergeTestEnv::new();
        let (skill, central_dir, _upstream_dir, plan, _) =
            prepare_simple_merge(&env, "cancel-plan-cleanup", |_| {});
        cancel_skill_update_merge(&plan.plan_token).unwrap();

        let temp_root = env._tmp.path().join("merge-cancel-cleanup-root");
        let upstream_skill_dir = temp_root.join("upstream");
        fs::create_dir_all(&upstream_skill_dir).unwrap();
        fs::write(
            upstream_skill_dir.join("SKILL.md"),
            "---\nname: cancel-plan-cleanup\n---\nupstream\n",
        )
        .unwrap();
        let source = git_source_from_skill(&skill).unwrap();
        let cancel = Arc::new(AtomicBool::new(true));

        let error = prepare_merge_plan_with_upstream_dir_and_root(
            &env.store,
            &skill,
            &source,
            "rev-cancelled",
            upstream_skill_dir,
            temp_root.clone(),
            Some(&cancel),
        )
        .unwrap_err();

        assert!(error.message.contains("cancelled"));
        assert!(!temp_root.exists());
        assert!(central_dir.is_dir());
    }

    #[test]
    fn cancel_during_apply_defers_temp_cleanup_until_apply_guard_finishes() {
        let env = MergeTestEnv::new();
        let (skill, _central, upstream_dir, plan, _resolutions) =
            prepare_simple_merge(&env, "cancel-applying", |_| {});
        let (guard, _) = ApplyingSessionGuard::begin(&plan.plan_token, &skill.id).unwrap();

        cancel_skill_update_merge_request(Some(&plan.plan_token), None).unwrap();
        assert!(upstream_dir.exists());
        assert!(merge_sessions()
            .lock()
            .unwrap()
            .get(&plan.plan_token)
            .is_some_and(|session| session.applying && session.cancel_pending));

        drop(guard);
        assert!(!upstream_dir.exists());
        assert!(!merge_sessions()
            .lock()
            .unwrap()
            .contains_key(&plan.plan_token));
    }

    #[test]
    fn apply_preserves_ignored_files_directories_and_local_links() {
        let env = MergeTestEnv::new();
        let outside = env._tmp.path().join("outside-link-target");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("private.txt"), "outside content").unwrap();
        let (skill, central_dir, _upstream, plan, resolutions) =
            prepare_simple_merge(&env, "ignored-tree", |central| {
                fs::write(central.join(".gitignore"), "*.local\n").unwrap();
                fs::write(central.join(".DS_Store"), "mac metadata").unwrap();
                fs::write(central.join("Thumbs.db"), "windows metadata").unwrap();
                fs::write(central.join("cache.pyc"), "compiled bytes").unwrap();
                fs::create_dir_all(central.join("__pycache__")).unwrap();
                fs::write(central.join("__pycache__/generated.pyc"), "cache").unwrap();
                fs::create_dir_all(central.join("empty-local-dir")).unwrap();
                #[cfg(unix)]
                std::os::unix::fs::symlink(&outside, central.join("outside-link")).unwrap();
                #[cfg(windows)]
                junction::create(&outside, &central.join("outside-junction")).unwrap();
            });

        apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, resolutions).unwrap();

        assert_eq!(
            fs::read_to_string(central_dir.join(".gitignore")).unwrap(),
            "*.local\n"
        );
        assert_eq!(
            fs::read_to_string(central_dir.join(".DS_Store")).unwrap(),
            "mac metadata"
        );
        assert_eq!(
            fs::read_to_string(central_dir.join("Thumbs.db")).unwrap(),
            "windows metadata"
        );
        assert_eq!(
            fs::read_to_string(central_dir.join("cache.pyc")).unwrap(),
            "compiled bytes"
        );
        assert_eq!(
            fs::read_to_string(central_dir.join("__pycache__/generated.pyc")).unwrap(),
            "cache"
        );
        assert!(central_dir.join("empty-local-dir").is_dir());
        assert_eq!(
            fs::read_to_string(outside.join("private.txt")).unwrap(),
            "outside content"
        );
        #[cfg(unix)]
        {
            assert!(fs::symlink_metadata(central_dir.join("outside-link"))
                .unwrap()
                .file_type()
                .is_symlink());
            assert_eq!(
                fs::read_link(central_dir.join("outside-link")).unwrap(),
                outside
            );
        }
        #[cfg(windows)]
        {
            assert!(fs::symlink_metadata(central_dir.join("outside-junction"))
                .unwrap()
                .file_type()
                .is_symlink());
            assert!(central_dir.join("outside-junction/private.txt").is_file());
        }
    }

    #[test]
    fn rejects_file_directory_prefix_conflicts_during_plan_creation() {
        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("path-conflict");
        fs::create_dir_all(&central_dir).unwrap();
        let base_dir = env._tmp.path().join("path-conflict-base");
        fs::create_dir_all(&base_dir).unwrap();
        fs::write(
            base_dir.join("SKILL.md"),
            "---\nname: path-conflict\n---\nbase\n",
        )
        .unwrap();
        fs::write(base_dir.join("guide.md"), "base file\n").unwrap();
        baseline::write_baseline_from_dir("path-conflict", &base_dir).unwrap();
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: path-conflict\n---\nlocal\n",
        )
        .unwrap();
        fs::write(central_dir.join("guide.md"), "local file\n").unwrap();
        let upstream_dir = env
            ._tmp
            .path()
            .join(format!("{MERGE_TEMP_PREFIX}path-conflict"));
        fs::create_dir_all(upstream_dir.join("guide.md")).unwrap();
        fs::write(
            upstream_dir.join("SKILL.md"),
            "---\nname: path-conflict\n---\nupstream\n",
        )
        .unwrap();
        fs::write(
            upstream_dir.join("guide.md/child.md"),
            "nested upstream file\n",
        )
        .unwrap();
        let skill = insert_git_skill(&env.store, "path-conflict", &central_dir);
        let source = git_source_from_skill(&skill).unwrap();

        let error = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-path-conflict",
            upstream_dir.clone(),
        )
        .unwrap_err();

        assert!(error.message.contains(MERGE_PATH_CONFLICT));
        assert!(error.message.contains("guide.md"));
        assert!(error.message.contains("guide.md/child.md"));
        assert!(!upstream_dir.exists());
        assert_eq!(
            fs::read_to_string(central_dir.join("guide.md")).unwrap(),
            "local file\n"
        );
    }

    #[test]
    fn rejects_plan_after_skill_source_is_relinked() {
        let env = MergeTestEnv::new();
        let (skill, central_dir, upstream_dir, plan, resolutions) =
            prepare_simple_merge(&env, "source-relinked", |_| {});
        env.store
            .update_skill_source_ref(&skill.id, "https://github.com/other/repo.git")
            .unwrap();

        let error = apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, resolutions)
            .unwrap_err();

        assert!(error.message.contains(MERGE_PLAN_STALE));
        assert!(error.message.contains("source changed"));
        assert!(!upstream_dir.exists());
        assert!(fs::read_to_string(central_dir.join("SKILL.md"))
            .unwrap()
            .contains("local one"));
    }

    #[test]
    fn rejects_local_edit_after_staging_before_directory_swap() {
        let env = MergeTestEnv::new();
        let (skill, central_dir, upstream_dir, plan, resolutions) =
            prepare_simple_merge(&env, "post-stage-edit", |_| {});
        *TEST_POST_STAGE_MUTATION
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some((
            central_dir.clone(),
            PathBuf::from(".gitignore"),
            "external edit after staging\n".to_string(),
        ));

        let error = apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, resolutions)
            .unwrap_err();

        assert!(error.message.contains(MERGE_PLAN_STALE));
        assert!(error.message.contains("while the merge was being staged"));
        assert_eq!(
            fs::read_to_string(central_dir.join(".gitignore")).unwrap(),
            "external edit after staging\n"
        );
        assert!(fs::read_to_string(central_dir.join("SKILL.md"))
            .unwrap()
            .contains("local one"));
        assert!(!upstream_dir.exists());
    }

    #[test]
    fn metadata_commit_failure_rolls_back_skill_baseline_database_and_copy_target() {
        use crate::core::skill_store::SkillTargetRecord;

        let env = MergeTestEnv::new();
        let (skill, central_dir, _upstream_dir, plan, resolutions) =
            prepare_simple_merge(&env, "rollback-merge", |_| {});
        let copy_target = env._tmp.path().join("agent-copy").join(&skill.id);
        fs::create_dir_all(&copy_target).unwrap();
        fs::copy(central_dir.join("SKILL.md"), copy_target.join("SKILL.md")).unwrap();
        env.store
            .insert_target(&SkillTargetRecord {
                id: "rollback-copy-target".to_string(),
                skill_id: skill.id.clone(),
                tool: "cursor".to_string(),
                target_path: copy_target.to_string_lossy().to_string(),
                mode: "copy".to_string(),
                status: "ok".to_string(),
                synced_at: None,
                last_error: None,
                source_hash: skill.content_hash.clone(),
            })
            .unwrap();
        sync_metadata::write_all_from_db_unlocked(&env.store).unwrap();
        let metadata_path = sync_metadata::metadata_dir()
            .join("skills")
            .join(format!("{}.json", skill.id));
        let old_metadata = fs::read(&metadata_path).unwrap();
        let old_baseline = fs::read(baseline::baseline_dir(&skill.id).join("SKILL.md")).unwrap();
        let old_baseline_hash = fs::read(baseline::baseline_hash_path(&skill.id)).unwrap();

        *TEST_COMMIT_FAILURE
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some("metadata_write");
        let error = apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, resolutions)
            .unwrap_err();

        assert!(error.message.contains("Injected merge commit failure"));
        assert_eq!(
            fs::read_to_string(central_dir.join("SKILL.md")).unwrap(),
            fs::read_to_string(copy_target.join("SKILL.md")).unwrap()
        );
        assert_eq!(
            fs::read(baseline::baseline_dir(&skill.id).join("SKILL.md")).unwrap(),
            old_baseline
        );
        assert_eq!(
            fs::read(baseline::baseline_hash_path(&skill.id)).unwrap(),
            old_baseline_hash
        );
        assert_eq!(fs::read(&metadata_path).unwrap(), old_metadata);
        let restored = env.store.get_skill_by_id(&skill.id).unwrap().unwrap();
        assert_eq!(restored.source_revision, skill.source_revision);
        assert_eq!(restored.remote_revision, skill.remote_revision);
        assert_eq!(restored.content_hash, skill.content_hash);
        assert_eq!(restored.update_status, skill.update_status);
    }

    #[test]
    fn old_skill_backup_cleanup_failure_does_not_fail_committed_merge() {
        let env = MergeTestEnv::new();
        let (skill, central_dir, _upstream_dir, plan, resolutions) =
            prepare_simple_merge(&env, "cleanup-warning", |_| {});
        let old_local = fs::read(central_dir.join("SKILL.md")).unwrap();
        TEST_BACKUP_CLEANUP_FAILURE.store(true, Ordering::SeqCst);

        let applied =
            apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, resolutions).unwrap();

        assert_eq!(
            applied.skill.source_revision.as_deref(),
            Some("rev-merge-next")
        );
        assert!(fs::read_to_string(central_dir.join("SKILL.md"))
            .unwrap()
            .contains("upstream five"));
        let backup = fs::read_dir(&env.skills_dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .find(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with(".cleanup-warning.backup-"))
            })
            .expect("old tree remains when backup cleanup fails");
        assert_eq!(fs::read(backup.join("SKILL.md")).unwrap(), old_local);
    }

    fn long_running_command() -> Command {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let mut command = Command::new("ping");
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
            command.args(["-n", "8", "127.0.0.1"]);
            command
        }
        #[cfg(unix)]
        {
            let mut command = Command::new("sleep");
            command.arg("8");
            command
        }
    }

    #[test]
    fn merge_file_subprocess_times_out_and_reaps_child() {
        let started = std::time::Instant::now();
        let error = run_merge_subprocess(long_running_command(), None, Duration::from_millis(100))
            .unwrap_err();

        assert!(error.message.contains("timed out"));
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn merge_file_subprocess_kills_and_reaps_canceled_child() {
        let cancel = Arc::new(AtomicBool::new(false));
        let signal = cancel.clone();
        let trigger = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            signal.store(true, Ordering::SeqCst);
        });
        let started = std::time::Instant::now();
        let error = run_merge_subprocess(
            long_running_command(),
            Some(&cancel),
            Duration::from_secs(5),
        )
        .unwrap_err();
        trigger.join().unwrap();

        assert!(error.message.contains("cancelled"));
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn eight_file_kind_matrix_and_zero_conflict_merge() {
        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("demo-skill");
        fs::create_dir_all(central_dir.join("sub")).unwrap();

        // 1. Write Base snapshot
        let base_src = env._tmp.path().join("base-src");
        fs::create_dir_all(base_src.join("sub")).unwrap();
        fs::write(base_src.join("SKILL.md"), "---\nname: demo-skill\ndescription: Initial\n---\nline 1\nline 2\nline 3\nline 4\nline 5\n").unwrap();
        fs::write(base_src.join("upstream-only.txt"), "base u\n").unwrap();
        fs::write(base_src.join("local-only.txt"), "base l\n").unwrap();
        fs::write(base_src.join("upstream-del.txt"), "to be deleted\n").unwrap();
        fs::write(base_src.join("mod-del.txt"), "modified vs deleted\n").unwrap();
        fs::write(base_src.join("bin.dat"), b"\x00\x01\x02").unwrap();
        baseline::write_baseline_from_dir("demo-skill", &base_src).unwrap();

        // 2. Write Local (edited) files
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: demo-skill\ndescription: Local Desc\n---\nlocal top edit\nline 2\nline 3\nline 4\nline 5\n",
        )
        .unwrap();
        fs::write(central_dir.join("upstream-only.txt"), "base u\n").unwrap();
        fs::write(central_dir.join("local-only.txt"), "local edit\n").unwrap();
        fs::write(central_dir.join("local-added.md"), "# Added locally\n").unwrap();
        fs::write(central_dir.join("upstream-del.txt"), "to be deleted\n").unwrap();
        fs::write(central_dir.join("mod-del.txt"), "user kept and edited\n").unwrap();
        fs::write(central_dir.join("bin.dat"), b"\x00\x09\x09").unwrap();
        fs::write(central_dir.join("conflict.txt"), "a\nlocal line\nc\n").unwrap();
        fs::write(base_src.join("conflict.txt"), "a\nbase line\nc\n").unwrap();
        baseline::write_baseline_from_dir("demo-skill", &base_src).unwrap();

        // 3. Prepare Upstream directory inside MERGE_TEMP_PREFIX
        let upstream_dir = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}unit1"));
        fs::create_dir_all(&upstream_dir).unwrap();
        fs::write(
            upstream_dir.join("SKILL.md"),
            "---\nname: demo-skill\ndescription: Initial\n---\nline 1\nline 2\nline 3\nline 4\nupstream bottom edit\n",
        )
        .unwrap();
        fs::write(upstream_dir.join("upstream-only.txt"), "upstream updated\n").unwrap();
        fs::write(upstream_dir.join("local-only.txt"), "base l\n").unwrap();
        fs::write(upstream_dir.join("bin.dat"), b"\x00\x07\x07").unwrap();
        fs::write(upstream_dir.join("conflict.txt"), "a\nupstream line\nc\n").unwrap();

        let skill = insert_git_skill(&env.store, "demo-skill", &central_dir);
        let source = git_source_from_skill(&skill).unwrap();

        let plan = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-upstream-2",
            upstream_dir.clone(),
        )
        .unwrap();

        assert_eq!(plan.conflict_count, 3);
        let by_path: HashMap<String, &MergeFileEntryDto> = plan
            .files
            .iter()
            .map(|f| (f.relative_path.clone(), f))
            .collect();

        assert_eq!(by_path["SKILL.md"].kind, MergeFileKind::AutoMerged);
        assert!(by_path["SKILL.md"]
            .merged_text
            .as_deref()
            .unwrap()
            .contains("local top edit"));
        assert!(by_path["SKILL.md"]
            .merged_text
            .as_deref()
            .unwrap()
            .contains("upstream bottom edit"));
        assert_eq!(
            by_path["upstream-only.txt"].kind,
            MergeFileKind::UpstreamOnly
        );
        assert_eq!(by_path["local-only.txt"].kind, MergeFileKind::LocalOnly);
        assert_eq!(by_path["local-added.md"].kind, MergeFileKind::LocalAdded);
        assert_eq!(
            by_path["upstream-del.txt"].kind,
            MergeFileKind::UpstreamDeleted
        );
        assert_eq!(by_path["conflict.txt"].kind, MergeFileKind::TextConflict);
        assert_eq!(
            by_path["mod-del.txt"].kind,
            MergeFileKind::ModifyDeleteConflict
        );
        assert_eq!(by_path["bin.dat"].kind, MergeFileKind::BinaryConflict);

        // Apply while conflict resolution is missing -> fails with MERGE_CONFLICTS_UNRESOLVED
        let missing_err =
            apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, vec![]).unwrap_err();
        assert!(missing_err.message.contains(MERGE_CONFLICTS_UNRESOLVED));

        // Resolve all files explicitly
        let resolutions: Vec<FileResolutionInput> = plan
            .files
            .iter()
            .map(|f| match f.relative_path.as_str() {
                "conflict.txt" => FileResolutionInput {
                    relative_path: f.relative_path.clone(),
                    action: "custom_text".to_string(),
                    custom_text: Some("a\nboth lines\nc\n".to_string()),
                },
                "mod-del.txt" => FileResolutionInput {
                    relative_path: f.relative_path.clone(),
                    action: "keep_local".to_string(),
                    custom_text: None,
                },
                "bin.dat" => FileResolutionInput {
                    relative_path: f.relative_path.clone(),
                    action: "use_upstream".to_string(),
                    custom_text: None,
                },
                _ => FileResolutionInput {
                    relative_path: f.relative_path.clone(),
                    action: f.default_resolution.clone().unwrap(),
                    custom_text: if f.default_resolution.as_deref() == Some("custom_text") {
                        f.merged_text.clone()
                    } else {
                        None
                    },
                },
            })
            .collect();

        let applied =
            apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, resolutions).unwrap();
        assert_eq!(
            applied.skill.source_revision.as_deref(),
            Some("rev-upstream-2")
        );
        assert_eq!(applied.skill.update_status, "up_to_date");
        assert!(applied.skill.customized); // Local still keeps local-added / local-only / resolved edits vs new upstream baseline!
        assert!(
            !upstream_dir.exists(),
            "upstream temp dir should be removed after apply"
        );

        // Verify Baseline advanced to Upstream!
        let new_base_skill_md =
            fs::read_to_string(baseline::baseline_dir(&skill.id).join("SKILL.md")).unwrap();
        assert!(new_base_skill_md.contains("upstream bottom edit"));
        assert!(!new_base_skill_md.contains("local top edit"));

        // Verify Local has merged content
        let local_skill_md = fs::read_to_string(central_dir.join("SKILL.md")).unwrap();
        assert!(local_skill_md.contains("local top edit"));
        assert!(local_skill_md.contains("upstream bottom edit"));
        assert!(!central_dir.join("upstream-del.txt").exists());
        assert_eq!(
            fs::read_to_string(central_dir.join("conflict.txt")).unwrap(),
            "a\nboth lines\nc\n"
        );
        assert_eq!(
            fs::read(central_dir.join("bin.dat")).unwrap(),
            b"\x00\x07\x07"
        );
    }

    #[test]
    fn rejects_stale_local_hash_and_conflict_markers_and_cleans_up() {
        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("stale-skill");
        fs::create_dir_all(&central_dir).unwrap();
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: stale-skill\n---\nbase\n",
        )
        .unwrap();
        baseline::write_baseline_from_dir("stale-skill", &central_dir).unwrap();
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: stale-skill\n---\nlocal edit\n",
        )
        .unwrap();

        let upstream_dir = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}unit2"));
        fs::create_dir_all(&upstream_dir).unwrap();
        fs::write(
            upstream_dir.join("SKILL.md"),
            "---\nname: stale-skill\n---\nupstream edit\n",
        )
        .unwrap();

        let skill = insert_git_skill(&env.store, "stale-skill", &central_dir);
        let source = git_source_from_skill(&skill).unwrap();
        let plan = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-2",
            upstream_dir.clone(),
        )
        .unwrap();

        // Reject writing conflict markers
        let marker_err = apply_skill_update_merge(
            &env.store,
            &skill.id,
            &plan.plan_token,
            vec![FileResolutionInput {
                relative_path: "SKILL.md".to_string(),
                action: "custom_text".to_string(),
                custom_text: Some("<<<<<<< local\na\n=======\nb\n>>>>>>> upstream\n".to_string()),
            }],
        )
        .unwrap_err();
        assert!(marker_err.message.contains(MERGE_CONFLICTS_UNRESOLVED));

        // Mutate local disk after plan preparation -> triggers MERGE_PLAN_STALE and cleans temp dir
        fs::write(central_dir.join("extra.txt"), "changed on disk\n").unwrap();
        let stale_err = apply_skill_update_merge(
            &env.store,
            &skill.id,
            &plan.plan_token,
            vec![FileResolutionInput {
                relative_path: "SKILL.md".to_string(),
                action: "use_upstream".to_string(),
                custom_text: None,
            }],
        )
        .unwrap_err();
        assert!(stale_err.message.contains(MERGE_PLAN_STALE));
        assert!(!upstream_dir.exists());
    }

    #[test]
    fn cleanup_stale_merge_temp_dirs_sweeps_only_merge_prefix() {
        let tmp = tempdir().unwrap();
        let stale_merge = tmp.path().join(format!("{MERGE_TEMP_PREFIX}old"));
        let other_dir = tmp.path().join("unrelated-dir");
        fs::create_dir_all(&stale_merge).unwrap();
        fs::create_dir_all(&other_dir).unwrap();
        fs::write(stale_merge.join("SKILL.md"), "stale").unwrap();

        cleanup_stale_merge_temp_dirs_in(tmp.path(), Duration::ZERO);
        assert!(!stale_merge.exists());
        assert!(other_dir.exists());
    }

    #[test]
    fn crlf_and_lf_only_differences_do_not_conflict() {
        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("eol-skill");
        fs::create_dir_all(&central_dir).unwrap();
        let base_src = env._tmp.path().join("eol-base");
        fs::create_dir_all(&base_src).unwrap();

        fs::write(
            base_src.join("SKILL.md"),
            "---\nname: eol-skill\n---\nl1\nl2\nl3\nl4\nl5\n",
        )
        .unwrap();
        baseline::write_baseline_from_dir("eol-skill", &base_src).unwrap();
        // Local uses CRLF and edits line 1
        fs::write(
            central_dir.join("SKILL.md"),
            "---\r\nname: eol-skill\r\n---\r\nlocal l1\r\nl2\r\nl3\r\nl4\r\nl5\r\n",
        )
        .unwrap();

        let upstream_dir = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}eol"));
        fs::create_dir_all(&upstream_dir).unwrap();
        // Upstream uses LF and edits line 5
        fs::write(
            upstream_dir.join("SKILL.md"),
            "---\nname: eol-skill\n---\nl1\nl2\nl3\nl4\nupstream l5\n",
        )
        .unwrap();

        let skill = insert_git_skill(&env.store, "eol-skill", &central_dir);
        let source = git_source_from_skill(&skill).unwrap();
        let plan = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-eol",
            upstream_dir,
        )
        .unwrap();

        assert_eq!(plan.conflict_count, 0);
        assert_eq!(plan.files[0].kind, MergeFileKind::AutoMerged);
        let merged_text = plan.files[0].merged_text.clone().unwrap();
        assert!(merged_text.contains("local l1"));
        assert!(merged_text.contains("upstream l5"));

        apply_skill_update_merge(
            &env.store,
            &skill.id,
            &plan.plan_token,
            vec![FileResolutionInput {
                relative_path: "SKILL.md".to_string(),
                action: "custom_text".to_string(),
                custom_text: Some(merged_text),
            }],
        )
        .unwrap();

        let written = fs::read_to_string(central_dir.join("SKILL.md")).unwrap();
        assert!(
            written.contains("\r\n"),
            "local CRLF line endings must be preserved"
        );
    }

    #[test]
    fn cancel_cleans_temp_dir_and_copy_targets_resync_after_apply() {
        use crate::core::skill_store::SkillTargetRecord;

        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("sync-skill");
        fs::create_dir_all(&central_dir).unwrap();
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: sync-skill\n---\nl1\nl2\nl3\nl4\nl5\n",
        )
        .unwrap();
        baseline::write_baseline_from_dir("sync-skill", &central_dir).unwrap();
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: sync-skill\n---\nlocal l1\nl2\nl3\nl4\nl5\n",
        )
        .unwrap();

        let skill = insert_git_skill(&env.store, "sync-skill", &central_dir);
        let copy_target = env._tmp.path().join("agent-copy").join("sync-skill");
        fs::create_dir_all(&copy_target).unwrap();
        fs::write(copy_target.join("SKILL.md"), "stale copy").unwrap();
        env.store
            .insert_target(&SkillTargetRecord {
                id: "t-copy".to_string(),
                skill_id: skill.id.clone(),
                tool: "cursor".to_string(),
                target_path: copy_target.to_string_lossy().to_string(),
                mode: "copy".to_string(),
                status: "ok".to_string(),
                synced_at: None,
                last_error: None,
                source_hash: Some("old-hash".to_string()),
            })
            .unwrap();

        // Cancel flow cleans upstream_temp_dir
        let canceled_upstream = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}cancel"));
        fs::create_dir_all(&canceled_upstream).unwrap();
        fs::write(
            canceled_upstream.join("SKILL.md"),
            "---\nname: sync-skill\n---\nl1\nl2\nl3\nl4\nup\n",
        )
        .unwrap();
        let source = git_source_from_skill(&skill).unwrap();
        let canceled_plan = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-cancel",
            canceled_upstream.clone(),
        )
        .unwrap();
        assert!(canceled_upstream.exists());
        cancel_skill_update_merge(&canceled_plan.plan_token).unwrap();
        assert!(!canceled_upstream.exists());

        // Real apply updates copy target
        let upstream_dir = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}resync"));
        fs::create_dir_all(&upstream_dir).unwrap();
        fs::write(
            upstream_dir.join("SKILL.md"),
            "---\nname: sync-skill\n---\nl1\nl2\nl3\nl4\nupstream l5\n",
        )
        .unwrap();
        let plan = prepare_merge_plan_with_upstream_dir(
            &env.store,
            &skill,
            &source,
            "rev-resync",
            upstream_dir,
        )
        .unwrap();
        assert_eq!(plan.conflict_count, 0);
        apply_skill_update_merge(
            &env.store,
            &skill.id,
            &plan.plan_token,
            vec![FileResolutionInput {
                relative_path: "SKILL.md".to_string(),
                action: "custom_text".to_string(),
                custom_text: plan.files[0].merged_text.clone(),
            }],
        )
        .unwrap();

        let copied = fs::read_to_string(copy_target.join("SKILL.md")).unwrap();
        assert!(copied.contains("local l1"));
        assert!(copied.contains("upstream l5"));
    }

    #[test]
    fn rejects_prepare_for_local_skill() {
        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("local-only-skill");
        fs::create_dir_all(&central_dir).unwrap();
        fs::write(
            central_dir.join("SKILL.md"),
            "---\nname: local-only-skill\n---\nhi\n",
        )
        .unwrap();
        let mut rec = insert_git_skill(&env.store, "local-only-skill", &central_dir);
        rec.source_type = "local".to_string();
        env.store.upsert_skill(&rec).unwrap();

        let err = prepare_skill_update_merge(&env.store, &rec.id, &ProxyConfig::default(), None)
            .unwrap_err();
        assert!(err.message.contains("only supported for git"));
    }
}
