// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { mount, cleanup } from "../test-utils/mount";
import type { ManagedSkill } from "../lib/tauri";
import { FilterMenu } from "./FilterMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

const skill = (id: string, source_type: string, source_ref: string | null = null) =>
  ({ id, name: id, source_type, source_ref, tags: [], targets: [], preset_ids: [] } as unknown as ManagedSkill);

const click = (el: Element | null) => act(() => (el as HTMLElement).click());

it("counts checked channels and sources on the button and clears both", () => {
  const onChange = vi.fn();
  const node = mount(
    <FilterMenu
      skills={[
        skill("a", "git", "https://github.com/acme/repo"),
        skill("b", "local"),
      ]}
      channels={new Set(["git"])}
      sources={new Set(["repo:github.com/acme/repo"])}
      onChange={onChange}
    />
  );
  const trigger = node.querySelector("button")!;
  expect(trigger.textContent).toContain("2");
  click(trigger);
  const clearBtn = [...node.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("mySkills.filterMenu.clear")
  )!;
  click(clearBtn);
  expect(onChange).toHaveBeenCalledWith(new Set(), new Set());
});

it("toggles a channel while keeping selected sources", () => {
  const onChange = vi.fn();
  const node = mount(
    <FilterMenu
      skills={[skill("a", "git", "https://github.com/acme/repo"), skill("b", "local")]}
      channels={new Set()}
      sources={new Set(["repo:github.com/acme/repo"])}
      onChange={onChange}
    />
  );
  click(node.querySelector("button")!);
  const localBtn = [...node.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("mySkills.sourceFilter.local")
  )!;
  click(localBtn);
  expect(onChange).toHaveBeenCalledWith(new Set(["local"]), new Set(["repo:github.com/acme/repo"]));
});
