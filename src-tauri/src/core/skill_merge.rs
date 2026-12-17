use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use git2::{DiffOptions, Patch};
use serde::{Deserialize, Serialize};

use crate::commands::skills::{
    git_source_from_skill, library_dir, managed_skill_by_id, resolve_skill_dir,
    resync_copy_targets, staged_path_for, swap_skill_directory, upstream_absence_is_certain,
    GitSkillSource, ManagedSkillDto,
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

const LOCAL_MARKER_LABEL: &str = "__SM_LOCAL__";
const BASE_MARKER_LABEL: &str = "__SM_BASE__";
const UPSTREAM_MARKER_LABEL: &str = "__SM_UPSTREAM__";
const STALE_TEMP_MAX_AGE: Duration = Duration::from_secs(60 * 60);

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
    upstream_revision: String,
    source_clone_url: String,
    source_subpath: Option<String>,
    source_branch: Option<String>,
    upstream_temp_dir: PathBuf,
    files: HashMap<String, MergeSessionFile>,
    all_plan_paths: Vec<String>,
    created_at_ms: i64,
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
        if self.armed && self.path.exists() {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}

static MERGE_SESSIONS: OnceLock<Mutex<HashMap<String, MergeSession>>> = OnceLock::new();

fn merge_sessions() -> &'static Mutex<HashMap<String, MergeSession>> {
    MERGE_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn allocate_merge_temp_dir() -> PathBuf {
    std::env::temp_dir().join(format!("{MERGE_TEMP_PREFIX}{}", uuid::Uuid::new_v4()))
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
    let removed = {
        let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
        sessions.remove(plan_token)
    };
    if let Some(session) = removed {
        if session.upstream_temp_dir.exists() {
            fs::remove_dir_all(&session.upstream_temp_dir).map_err(AppError::io)?;
        }
    }
    Ok(())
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
) -> Result<(String, usize), AppError> {
    let dir = tempfile::tempdir().map_err(AppError::io)?;
    let local_path = dir.path().join("local");
    let base_path = dir.path().join("base");
    let upstream_path = dir.path().join("upstream");

    fs::write(&local_path, local_lf.as_bytes()).map_err(AppError::io)?;
    fs::write(&base_path, base_lf.as_bytes()).map_err(AppError::io)?;
    fs::write(&upstream_path, upstream_lf.as_bytes()).map_err(AppError::io)?;

    let out = git_command()
        .args(["merge-file", "--diff3", "-p", "-L", LOCAL_MARKER_LABEL, "-L", BASE_MARKER_LABEL, "-L", UPSTREAM_MARKER_LABEL])
        .arg(&local_path)
        .arg(&base_path)
        .arg(&upstream_path)
        .output()
        .map_err(|e| AppError::git(format!("Failed to execute git merge-file: {e}")))?;

    let code = out.status.code().unwrap_or(255);
    if !(0..=127).contains(&code) {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(AppError::git(format!(
            "git merge-file failed with exit code {code}: {stderr}"
        )));
    }

    let merged = String::from_utf8(out.stdout)
        .map_err(|e| AppError::internal(format!("git merge-file produced non-UTF-8 output: {e}")))?;
    Ok((merged, code as usize))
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
            let (slice_diff3, slice_conflicts) = run_diff3_merge(&l_str, &b_str, &u_str)?;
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

fn classify_file_entry(
    rel: &str,
    base_entry: Option<&ContentEntry>,
    local_entry: Option<&ContentEntry>,
    upstream_entry: Option<&ContentEntry>,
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
        (Some(FileContent::Text { trailing_newline, .. }), _, _) => *trailing_newline,
        (_, Some(FileContent::Text { trailing_newline, .. }), _) => *trailing_newline,
        (_, _, Some(FileContent::Text { trailing_newline, .. })) => *trailing_newline,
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
            Ok(Some((entry, make_session_file(MergeFileKind::LocalAdded, is_binary))))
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
            Ok(Some((entry, make_session_file(MergeFileKind::UpstreamOnly, is_binary))))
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
                let l_lines = local_text.as_deref().map(split_lf_lines).unwrap_or_default();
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
    make_session_file: impl Fn(MergeFileKind, bool) -> MergeSessionFile,
) -> Result<Option<(MergeFileEntryDto, MergeSessionFile)>, AppError> {
    match (l_c, u_c) {
        (FileContent::Text { lf: l_lf, .. }, FileContent::Text { lf: u_lf, .. }) => {
            let (whole_diff3, conflicts) = run_diff3_merge(l_lf, base_lf, u_lf)?;
            let hunks = build_three_way_hunks(base_lf, l_lf, u_lf, &whole_diff3, conflicts)?;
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
    let remote_revision = git_fetcher::resolve_remote_revision(
        &git_source.clone_url,
        git_source.branch.as_deref(),
        proxy_config,
    )
    .map_err(|e| {
        let message = e.to_string();
        let _ = store.update_skill_check_state(
            skill_id,
            skill.remote_revision.as_deref(),
            "error",
            Some(&message),
        );
        AppError::git(message)
    })?;

    let clone_temp_dir = git_fetcher::clone_repo_ref_scoped(
        &git_source.clone_url,
        git_source.branch.as_deref(),
        git_source.subpath.as_deref(),
        cancel,
        proxy_config,
        None,
    )
    .map_err(AppError::classify_git_error)?;

    let upstream_clean_dir = allocate_merge_temp_dir();
    let mut temp_guard = TempDirGuard::new(upstream_clean_dir.clone());

    let resolved_res = (|| -> Result<Option<String>, AppError> {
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

    let plan = prepare_merge_plan_with_upstream_dir(
        store,
        &skill,
        &effective_source,
        &remote_revision,
        upstream_clean_dir,
    )?;
    temp_guard.release();
    Ok(plan)
}

pub(crate) fn prepare_merge_plan_with_upstream_dir(
    store: &SkillStore,
    skill: &SkillRecord,
    git_source: &GitSkillSource,
    upstream_revision: &str,
    upstream_clean_dir: PathBuf,
) -> Result<MergePlanDto, AppError> {
    let mut temp_guard = TempDirGuard::new(upstream_clean_dir.clone());
    let central_dir = library_dir(&skill.central_path)?;
    if !baseline::has_baseline(&skill.id) {
        return Err(AppError::not_found(
            "No local baseline found for this skill",
        ));
    }
    let base_dir = baseline::baseline_dir(&skill.id);
    let local_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;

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

    let mut files = Vec::new();
    let mut session_files = HashMap::new();
    let mut all_plan_paths = Vec::new();
    let mut conflict_count = 0usize;

    for rel in all_paths {
        if let Some((entry, session_file)) = classify_file_entry(
            &rel,
            base_map.get(&rel),
            local_map.get(&rel),
            upstream_map.get(&rel),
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
        upstream_revision: upstream_revision.to_string(),
        source_clone_url: git_source.clone_url.clone(),
        source_subpath: git_source.subpath.clone(),
        source_branch: git_source.branch.clone(),
        upstream_temp_dir: upstream_clean_dir,
        files: session_files,
        all_plan_paths,
        created_at_ms: chrono::Utc::now().timestamp_millis(),
    };

    let stale_dirs: Vec<PathBuf> = {
        let mut sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
        let old_tokens: Vec<String> = sessions
            .iter()
            .filter(|(_, s)| s.skill_id == skill.id)
            .map(|(k, _)| k.clone())
            .collect();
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

    let session_snapshot = {
        let sessions = merge_sessions().lock().unwrap_or_else(|e| e.into_inner());
        let s = sessions
            .get(plan_token)
            .ok_or_else(|| AppError::not_found(format!("{MERGE_PLAN_STALE}: Merge session not found or expired")))?;
        if s.skill_id != skill_id {
            return Err(AppError::invalid_input("Merge session does not match target skill"));
        }
        let _ = s.created_at_ms;
        (
            s.local_hash.clone(),
            s.upstream_revision.clone(),
            s.source_clone_url.clone(),
            s.source_subpath.clone(),
            s.source_branch.clone(),
            s.upstream_temp_dir.clone(),
            s.files.clone(),
            s.all_plan_paths.clone(),
        )
    };

    let (
        expected_local_hash,
        upstream_revision,
        source_clone_url,
        source_subpath,
        source_branch,
        upstream_temp_dir,
        session_files,
        all_plan_paths,
    ) = session_snapshot;

    let current_local_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    if current_local_hash != expected_local_hash {
        let _ = cancel_skill_update_merge(plan_token);
        return Err(AppError::invalid_input(format!(
            "{MERGE_PLAN_STALE}: Local skill files changed since merge review was prepared"
        )));
    }

    if !upstream_temp_dir.is_dir() {
        let _ = cancel_skill_update_merge(plan_token);
        return Err(AppError::not_found(format!(
            "{MERGE_PLAN_STALE}: Upstream temporary directory missing"
        )));
    }

    let mut res_map: HashMap<String, FileResolutionInput> = HashMap::new();
    for item in resolutions {
        res_map.insert(item.relative_path.clone(), item);
    }

    // Validate all plan files have valid resolutions and no unresolved conflicts or conflict markers.
    for rel in &all_plan_paths {
        let Some(meta) = session_files.get(rel) else {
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

    // Build complete merged tree in staged_path:
    // 1. Copy all files not in the diff plan (unchanged files, preserving local CRLF/LF).
    let local_entries = index_entries(&central_dir);
    let upstream_entries = index_entries(&upstream_temp_dir);
    let plan_set: HashSet<&str> = all_plan_paths.iter().map(String::as_str).collect();

    for (rel, entry) in &local_entries {
        if plan_set.contains(rel.as_str()) {
            continue;
        }
        let dst = staged_path.join(Path::new(&rel.replace('/', &std::path::MAIN_SEPARATOR.to_string())));
        if !path_guard::is_path_safe(&staged_path, &dst) {
            return Err(AppError::invalid_input(format!("Unsafe staged path '{rel}'")));
        }
        copy_file_preserving_mode(&entry.path, &dst)?;
    }

    let mut applied_files = 0usize;
    for rel in &all_plan_paths {
        let res = &res_map[rel];
        let meta = &session_files[rel];
        let dst = resolve_safe_stage_target(&staged_path, rel)?;

        match res.action.as_str() {
            "delete" => {
                applied_files += 1;
            }
            "keep_local" => {
                let src = local_entries
                    .get(rel)
                    .map(|e| e.path.clone())
                    .ok_or_else(|| AppError::not_found(format!("Missing local file '{rel}'")))?;
                copy_file_preserving_mode(&src, &dst)?;
                applied_files += 1;
            }
            "use_upstream" => {
                let src = upstream_entries
                    .get(rel)
                    .map(|e| e.path.clone())
                    .ok_or_else(|| AppError::not_found(format!("Missing upstream file '{rel}'")))?;
                copy_file_preserving_mode(&src, &dst)?;
                applied_files += 1;
            }
            "custom_text" => {
                let raw_lf = res.custom_text.as_deref().unwrap_or_default();
                let mut normalized = normalize_to_lf(raw_lf);
                if meta.has_trailing_newline && !normalized.is_empty() && !normalized.ends_with('\n') {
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

    // Sanity check: merged skill directory must still carry SKILL.md / skill.md.
    if !staged_path.join("SKILL.md").is_file() && !staged_path.join("skill.md").is_file() {
        return Err(AppError::invalid_input(
            "Merged skill directory is missing SKILL.md",
        ));
    }

    file_watcher::mute_self_writes(&central_dir);
    swap_skill_directory(&staged_path, &central_dir)?;
    staged_guard.release();

    baseline::invalidate_local_cache(&central_dir);
    baseline::write_baseline_from_dir(&skill.id, &upstream_temp_dir).map_err(AppError::io)?;

    let new_hash = content_hash::hash_directory(&central_dir).map_err(AppError::io)?;
    let next_description = skill_metadata::parse_skill_md(&central_dir).description;

    store
        .update_skill_source_metadata(
            &skill.id,
            Some(&source_clone_url),
            source_subpath.as_deref(),
            source_branch.as_deref(),
            Some(&upstream_revision),
        )
        .map_err(AppError::db)?;
    store
        .update_skill_after_install(
            &skill.id,
            &skill.name,
            next_description.as_deref(),
            Some(&upstream_revision),
            Some(&upstream_revision),
            Some(&new_hash),
            "up_to_date",
        )
        .map_err(AppError::db)?;

    resync_copy_targets(store, &skill.id)?;
    sync_metadata::write_all_from_db_unlocked(store).map_err(AppError::db)?;
    file_watcher::mute_self_writes(&central_dir);

    let _ = cancel_skill_update_merge(plan_token);

    let updated_skill = managed_skill_by_id(store, &skill.id)?;
    Ok(ApplyMergeResultDto {
        skill: updated_skill,
        applied_files,
    })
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
        assert_eq!(by_path["upstream-only.txt"].kind, MergeFileKind::UpstreamOnly);
        assert_eq!(by_path["local-only.txt"].kind, MergeFileKind::LocalOnly);
        assert_eq!(by_path["local-added.md"].kind, MergeFileKind::LocalAdded);
        assert_eq!(by_path["upstream-del.txt"].kind, MergeFileKind::UpstreamDeleted);
        assert_eq!(by_path["conflict.txt"].kind, MergeFileKind::TextConflict);
        assert_eq!(
            by_path["mod-del.txt"].kind,
            MergeFileKind::ModifyDeleteConflict
        );
        assert_eq!(by_path["bin.dat"].kind, MergeFileKind::BinaryConflict);

        // Apply while conflict resolution is missing -> fails with MERGE_CONFLICTS_UNRESOLVED
        let missing_err = apply_skill_update_merge(&env.store, &skill.id, &plan.plan_token, vec![])
            .unwrap_err();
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
        assert_eq!(applied.skill.source_revision.as_deref(), Some("rev-upstream-2"));
        assert_eq!(applied.skill.update_status, "up_to_date");
        assert!(applied.skill.customized); // Local still keeps local-added / local-only / resolved edits vs new upstream baseline!
        assert!(!upstream_dir.exists(), "upstream temp dir should be removed after apply");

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
        assert_eq!(fs::read_to_string(central_dir.join("conflict.txt")).unwrap(), "a\nboth lines\nc\n");
        assert_eq!(fs::read(central_dir.join("bin.dat")).unwrap(), b"\x00\x07\x07");
    }

    #[test]
    fn rejects_stale_local_hash_and_conflict_markers_and_cleans_up() {
        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("stale-skill");
        fs::create_dir_all(&central_dir).unwrap();
        fs::write(central_dir.join("SKILL.md"), "---\nname: stale-skill\n---\nbase\n").unwrap();
        baseline::write_baseline_from_dir("stale-skill", &central_dir).unwrap();
        fs::write(central_dir.join("SKILL.md"), "---\nname: stale-skill\n---\nlocal edit\n").unwrap();

        let upstream_dir = env._tmp.path().join(format!("{MERGE_TEMP_PREFIX}unit2"));
        fs::create_dir_all(&upstream_dir).unwrap();
        fs::write(upstream_dir.join("SKILL.md"), "---\nname: stale-skill\n---\nupstream edit\n").unwrap();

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

        fs::write(base_src.join("SKILL.md"), "---\nname: eol-skill\n---\nl1\nl2\nl3\nl4\nl5\n").unwrap();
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
        assert!(written.contains("\r\n"), "local CRLF line endings must be preserved");
    }

    #[test]
    fn cancel_cleans_temp_dir_and_copy_targets_resync_after_apply() {
        use crate::core::skill_store::SkillTargetRecord;

        let env = MergeTestEnv::new();
        let central_dir = env.skills_dir.join("sync-skill");
        fs::create_dir_all(&central_dir).unwrap();
        fs::write(central_dir.join("SKILL.md"), "---\nname: sync-skill\n---\nl1\nl2\nl3\nl4\nl5\n").unwrap();
        baseline::write_baseline_from_dir("sync-skill", &central_dir).unwrap();
        fs::write(central_dir.join("SKILL.md"), "---\nname: sync-skill\n---\nlocal l1\nl2\nl3\nl4\nl5\n").unwrap();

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
        fs::write(canceled_upstream.join("SKILL.md"), "---\nname: sync-skill\n---\nl1\nl2\nl3\nl4\nup\n").unwrap();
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
        fs::write(central_dir.join("SKILL.md"), "---\nname: local-only-skill\n---\nhi\n").unwrap();
        let mut rec = insert_git_skill(&env.store, "local-only-skill", &central_dir);
        rec.source_type = "local".to_string();
        env.store.upsert_skill(&rec).unwrap();

        let err = prepare_skill_update_merge(
            &env.store,
            &rec.id,
            &ProxyConfig::default(),
            None,
        )
        .unwrap_err();
        assert!(err.message.contains("only supported for git"));
    }
}
