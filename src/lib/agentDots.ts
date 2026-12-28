import type { ManagedSkill, ProjectAgentTarget, ToolInfo } from "./tauri";

export interface AgentDot {
  key: string;
  displayName: string;
  deployed: boolean;
  /** It has the skill, but is no longer installed or enabled. */
  unavailable?: boolean;
}

export function skillAgentDots(skill: ManagedSkill, tools: ToolInfo[]): AgentDot[] {
  const syncedKeys = new Set(skill.targets.map((t) => t.tool));
  const activeTools = tools.filter((t) => t.installed && t.enabled);
  const activeKeys = new Set(activeTools.map((t) => t.key));

  const dots: AgentDot[] = activeTools.map((tool) => ({
    key: tool.key,
    displayName: tool.display_name,
    deployed: syncedKeys.has(tool.key),
  }));

  for (const target of skill.targets) {
    if (activeKeys.has(target.tool)) continue;
    const known = tools.find((t) => t.key === target.tool);
    dots.push({
      key: target.tool,
      displayName: known?.display_name || target.tool,
      deployed: true,
      unavailable: true,
    });
  }

  return dots;
}

export function projectAgentDots(
  assignedAgents: string[],
  targets: ProjectAgentTarget[],
  agentDisplayNames: Record<string, string> = {},
): AgentDot[] {
  const assignedSet = new Set(assignedAgents);
  const availableKeys = new Set(
    targets.filter((t) => t.installed && t.enabled).map((t) => t.key),
  );

  const dots: AgentDot[] = targets
    .filter((target) => target.installed && target.enabled)
    .map((target) => ({
      key: target.key,
      displayName: target.display_name,
      deployed: assignedSet.has(target.key),
    }));

  for (const agentKey of assignedAgents) {
    if (availableKeys.has(agentKey)) continue;
    const known = targets.find((t) => t.key === agentKey);
    dots.push({
      key: agentKey,
      displayName: known?.display_name || agentDisplayNames[agentKey] || agentKey,
      deployed: true,
      unavailable: true,
    });
  }

  return dots;
}
