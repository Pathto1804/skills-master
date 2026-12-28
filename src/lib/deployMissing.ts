import { toast } from "sonner";
import type { TFunction } from "i18next";
import * as api from "./tauri";
import type { ManagedSkill, ToolInfo } from "./tauri";
import { getErrorMessage } from "./error";

/** Whether the skill is deployed to the given agent. */
export function isDeployedTo(skill: ManagedSkill, agentKey: string): boolean {
  return skill.targets.some((target) => target.tool === agentKey);
}

/** Deploy only missing (skill, agent) pairs and report a summary toast. */
export async function deployMissing(
  skills: ManagedSkill[],
  agents: ToolInfo[],
  t: TFunction
): Promise<void> {
  let synced = 0;
  const failures: string[] = [];
  for (const skill of skills) {
    for (const agent of agents) {
      if (isDeployedTo(skill, agent.key)) continue;
      try {
        await api.syncSkillToTool(skill.id, agent.key);
        synced++;
      } catch (error) {
        failures.push(getErrorMessage(error, t("common.error")));
      }
    }
  }
  if (synced > 0) {
    toast.success(t("mySkills.batchSynced", { count: synced }));
  }
  if (failures.length > 0) {
    toast.error(`${t("mySkills.batchSyncFailed", { count: failures.length })} — ${failures[0]}`);
  }
}
