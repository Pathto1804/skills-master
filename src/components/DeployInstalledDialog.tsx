import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApp } from "../context/AppContext";
import { deployMissing, isDeployedTo } from "../lib/deployMissing";
import { lastAgents, rememberAgents } from "../lib/lastAgents";
import type { ManagedSkill } from "../lib/tauri";
import { BatchSyncAgentDialog } from "./BatchSyncAgentDialog";

/**
 * Lets the user add skills they just installed to agents without leaving
 * the Install page. Mounted once from `App.tsx`, driven by `skillsToDeploy`.
 */
export function DeployInstalledDialog() {
  const { managedSkills, loading, skillsToDeploy, setSkillsToDeploy } = useApp();
  const ids = skillsToDeploy ?? [];
  const skills = managedSkills.filter((skill) => ids.includes(skill.id));

  // Wait for the library to load before forgetting ids that are no longer there.
  useEffect(() => {
    if (!loading && skillsToDeploy && skillsToDeploy.length > 0 && skills.length === 0) {
      setSkillsToDeploy(null);
    }
  }, [loading, skillsToDeploy, skills.length, setSkillsToDeploy]);

  // Mounted per opening: what starts checked is decided once.
  return skills.length > 0 ? <PickAgents key={ids.join()} skills={skills} /> : null;
}

function PickAgents({ skills }: { skills: ManagedSkill[] }) {
  const { t } = useTranslation();
  const { tools, setSkillsToDeploy, refreshManagedSkills, refreshTools } = useApp();
  const [initialAgents] = useState(() => {
    const last = lastAgents();
    return tools
      .filter((tool) => last.includes(tool.key) && tool.installed && tool.enabled)
      .map((tool) => tool.key)
      .filter((key) => skills.some((skill) => !isDeployedTo(skill, key)));
  });

  return (
    <BatchSyncAgentDialog
      open
      deployOnly
      skills={skills}
      tools={tools}
      initialAgents={initialAgents}
      title={
        skills.length === 1
          ? t("install.addToAgents.titleSingle", { name: skills[0].name })
          : t("install.addToAgents.title", { count: skills.length })
      }
      description={t(
        initialAgents.length > 0
          ? "install.addToAgents.lastUsed"
          : "install.addToAgents.description"
      )}
      applyLabel={t("install.addToAgents.apply")}
      onClose={() => setSkillsToDeploy(null)}
      onApply={async (agentKeys) => {
        rememberAgents(agentKeys);
        await deployMissing(
          skills,
          tools.filter((tool) => agentKeys.includes(tool.key)),
          t
        );
        await Promise.all([refreshManagedSkills(), refreshTools()]);
      }}
    />
  );
}
