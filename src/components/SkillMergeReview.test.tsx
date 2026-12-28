// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplyMergeResult, ManagedSkill, MergePlan } from "../lib/tauri";
import * as api from "../lib/tauri";
import { SkillMergeReview } from "./SkillMergeReview";

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}${JSON.stringify(opts)}` : key,
  }),
}));

vi.mock("sonner", () => ({ toast: toastMocks }));

vi.mock("./SkillCodeEditor", () => ({
  SkillCodeEditor: ({
    value,
    onChange,
  }: {
    value: string;
    onChange: (next: string) => void;
  }) => (
    <textarea
      data-testid="mock-merge-code-editor"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}));

vi.mock("../lib/tauri", () => ({
  prepareSkillUpdateMerge: vi.fn(),
  cancelSkillUpdateMerge: vi.fn(async () => {}),
  applySkillUpdateMerge: vi.fn(),
}));

const skill: ManagedSkill = {
  id: "demo",
  name: "Demo Skill",
  description: null,
  source_type: "git",
  source_ref: "https://github.com/example/repo.git",
  source_ref_resolved: "https://github.com/example/repo.git",
  source_subpath: null,
  source_branch: "main",
  source_revision: "rev-old",
  remote_revision: "rev-new",
  update_status: "update_available",
  last_checked_at: 0,
  last_check_error: null,
  central_path: "/tmp/demo",
  enabled: true,
  created_at: 0,
  updated_at: 0,
  status: "ok",
  targets: [],
  preset_ids: [],
  tags: [],
  note: "",
  customized: true,
  has_baseline: true,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe("SkillMergeReview", () => {
  it("cancels a late plan token after unmount without updating removed state", async () => {
    let resolvePrepare!: (plan: MergePlan) => void;
    vi.mocked(api.prepareSkillUpdateMerge).mockReturnValueOnce(
      new Promise<MergePlan>((resolve) => {
        resolvePrepare = resolve;
      })
    );

    await act(async () => {
      root.render(<SkillMergeReview skill={skill} onClose={() => {}} onApplied={() => {}} />);
    });
    const requestId = vi.mocked(api.prepareSkillUpdateMerge).mock.calls[0][1];
    const latePlan: MergePlan = {
      plan_token: "tok-late",
      skill_id: "demo",
      skill_name: "Demo Skill",
      upstream_revision: "rev-late",
      conflict_count: 0,
      files: [],
    };

    await act(async () => root.unmount());
    await act(async () => {
      resolvePrepare(latePlan);
      await Promise.resolve();
    });

    expect(api.cancelSkillUpdateMerge).toHaveBeenCalledWith("tok-late", requestId);
    expect(document.body.textContent).not.toContain("Demo Skill");
  });

  it("does not cancel a merge session when unmounted during apply", async () => {
    const plan: MergePlan = {
      plan_token: "tok-applying",
      skill_id: "demo",
      skill_name: "Demo Skill",
      upstream_revision: "rev-applying",
      conflict_count: 0,
      files: [],
    };
    let resolveApply!: (result: ApplyMergeResult) => void;
    vi.mocked(api.prepareSkillUpdateMerge).mockResolvedValueOnce(plan);
    vi.mocked(api.applySkillUpdateMerge).mockReturnValueOnce(
      new Promise<ApplyMergeResult>((resolve) => {
        resolveApply = resolve;
      })
    );

    await act(async () => {
      root.render(<SkillMergeReview skill={skill} onClose={() => {}} onApplied={() => {}} />);
    });
    const applyButton = document.body.querySelector<HTMLButtonElement>(
      "[data-testid=apply-merge-btn]"
    )!;
    await act(async () => applyButton.click());
    expect(document.body.textContent).toContain("mySkills.mergeReview.applying");

    await act(async () => root.unmount());
    expect(api.cancelSkillUpdateMerge).not.toHaveBeenCalled();
    resolveApply({ skill, applied_files: 0 });
    await act(async () => Promise.resolve());
    expect(api.cancelSkillUpdateMerge).not.toHaveBeenCalled();
  });

  it("groups files, tracks unresolved conflict count, allows hunk & manual resolution, and applies merge", async () => {
    const plan: MergePlan = {
      plan_token: "tok-1",
      skill_id: "demo",
      skill_name: "Demo Skill",
      upstream_revision: "abcdef123456",
      conflict_count: 1,
      files: [
        {
          relative_path: "SKILL.md",
          kind: "text_conflict",
          hunks: [
            {
              id: "hunk-0",
              kind: "context",
              base_lines: ["# Title"],
              local_lines: ["# Title"],
              upstream_lines: ["# Title"],
              merged_lines: ["# Title"],
            },
            {
              id: "hunk-1",
              kind: "conflict",
              base_lines: ["base line"],
              local_lines: ["local line"],
              upstream_lines: ["upstream line"],
              merged_lines: [],
            },
          ],
          local_text: "# Title\nlocal line\n",
          upstream_text: "# Title\nupstream line\n",
          merged_text: null,
          default_resolution: null,
          is_binary: false,
          base_exists: true,
          local_exists: true,
          upstream_exists: true,
          has_trailing_newline: true,
        },
        {
          relative_path: "notes.md",
          kind: "local_added",
          hunks: [
            {
              id: "hunk-0",
              kind: "local_only",
              base_lines: [],
              local_lines: ["my notes"],
              upstream_lines: [],
              merged_lines: ["my notes"],
            },
          ],
          local_text: "my notes\n",
          upstream_text: null,
          merged_text: "my notes\n",
          default_resolution: "keep_local",
          is_binary: false,
          base_exists: false,
          local_exists: true,
          upstream_exists: false,
          has_trailing_newline: true,
        },
        {
          relative_path: "upstream.md",
          kind: "upstream_only",
          hunks: [],
          local_text: null,
          upstream_text: "new doc\n",
          merged_text: "new doc\n",
          default_resolution: "use_upstream",
          is_binary: false,
          base_exists: false,
          local_exists: false,
          upstream_exists: true,
          has_trailing_newline: true,
        },
      ],
    };

    vi.mocked(api.prepareSkillUpdateMerge).mockResolvedValue(plan);
    vi.mocked(api.applySkillUpdateMerge).mockResolvedValue({
      skill: { ...skill, update_status: "up_to_date" },
      applied_files: 3,
    });

    const onApplied = vi.fn();
    await act(async () => {
      root.render(
        <SkillMergeReview skill={skill} onClose={() => {}} onApplied={onApplied} />
      );
    });

    // Upstream Updates group is collapsed by default; expand it on click.
    expect(document.body.textContent).not.toContain("upstream.md");
    const upstreamHeader = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("mySkills.mergeReview.groups.upstream")
    )!;
    await act(async () => upstreamHeader.click());
    expect(document.body.textContent).toContain("upstream.md");

    // Apply button disabled while conflict unresolved
    const applyBtn = document.body.querySelector<HTMLButtonElement>(
      "[data-testid=apply-merge-btn]"
    )!;
    expect(applyBtn.disabled).toBe(true);

    // Toggle Split layout
    const splitBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("mySkills.mergeReview.split")
    )!;
    await act(async () => splitBtn.click());

    // Choose Keep Both on hunk-1
    const keepBothBtn = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "mySkills.mergeReview.hunkActions.keepBoth"
    )!;
    await act(async () => keepBothBtn.click());
    expect(applyBtn.disabled).toBe(false);

    await act(async () => applyBtn.click());
    expect(api.applySkillUpdateMerge).toHaveBeenCalledWith("demo", "tok-1", [
      {
        relative_path: "SKILL.md",
        action: "custom_text",
        custom_text: "# Title\nlocal line\nupstream line\n",
      },
      {
        relative_path: "notes.md",
        action: "keep_local",
        custom_text: null,
      },
      {
        relative_path: "upstream.md",
        action: "use_upstream",
        custom_text: null,
      },
    ]);
    expect(onApplied).toHaveBeenCalledTimes(1);
  });

  it("enables Apply immediately for 0-conflict auto-merge and cancels temp session on close", async () => {
    const cleanPlan: MergePlan = {
      plan_token: "tok-clean",
      skill_id: "demo",
      skill_name: "Demo Skill",
      upstream_revision: "12345678",
      conflict_count: 0,
      files: [
        {
          relative_path: "SKILL.md",
          kind: "auto_merged",
          hunks: [
            {
              id: "hunk-0",
              kind: "upstream_only",
              base_lines: ["old"],
              local_lines: ["old"],
              upstream_lines: ["new"],
              merged_lines: ["new"],
            },
          ],
          local_text: "old\n",
          upstream_text: "new\n",
          merged_text: "new\n",
          default_resolution: "custom_text",
          is_binary: false,
          base_exists: true,
          local_exists: true,
          upstream_exists: true,
          has_trailing_newline: true,
        },
      ],
    };

    vi.mocked(api.prepareSkillUpdateMerge).mockResolvedValue(cleanPlan);
    const onClose = vi.fn();

    await act(async () => {
      root.render(
        <SkillMergeReview skill={skill} onClose={onClose} onApplied={() => {}} />
      );
    });

    expect(document.body.textContent).toContain("mySkills.mergeReview.zeroConflictsBanner");
    const applyBtn = document.body.querySelector<HTMLButtonElement>(
      "[data-testid=apply-merge-btn]"
    )!;
    expect(applyBtn.disabled).toBe(false);

    // Switch to manual editor & edit content
    const editBtn = [...document.body.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("mySkills.mergeReview.editManually")
    )!;
    await act(async () => editBtn.click());
    expect(
      document.body.querySelector("[data-testid=mock-merge-code-editor]")
    ).not.toBeNull();

    // Cancel cleans up backend temp session
    const cancelBtn = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "mySkills.mergeReview.cancel"
    )!;
    await act(async () => cancelBtn.click());
    expect(api.cancelSkillUpdateMerge).toHaveBeenCalledWith("tok-clean");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
