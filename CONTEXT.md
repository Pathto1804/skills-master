# Skills Master

Skills Master manages reusable AI agent skills in a single central library and deploys them cleanly across global agents and project workspaces.

## Language

### Core Objects

**Skill**:
A standalone capability directory marked by `SKILL.md` (or legacy `skill.md`) and stored in the Central Library.
_Avoid_: Plugin, prompt, tool, extension

**Central Library**:
The canonical local repository that owns managed Skills, their Tags, and Preset memberships.
_Avoid_: Cache, staging folder, global workspace

**Source**:
The read-only upstream origin from which a Skill was installed (a Git repository, website domain, or local directory), inferred automatically for grouping and updates.
_Avoid_: Pack, channel, provider

**Tag**:
A lightweight, many-to-many classification label attached to a Skill for filtering and tag-grouped browsing; Tags carry no deployment state.
_Avoid_: Group, category, folder

**Preset**:
A user-named curation set of Skills with no implicit global active state; editing membership never touches disk, and Presets stack independently to deploy or remove sets at once (preserving shared Skills still held by another fully deployed Preset).
_Avoid_: Scenario (legacy internal name only), pack, collection, profile, active environment, active preset, active scenario

**Workspace**:
The actual on-disk skills directory of a global Agent or a linked Project, which may contain both tracked Deployments from the Central Library and unmanaged local-only Skills.
_Avoid_: Central Library, preset view

**Deployment**:
A tracked on-disk placement of a Central Library Skill inside a global Agent or Project Workspace via link or copy, changed only by explicit user action—never implicitly at startup or when enabling an Agent.
_Avoid_: Enabled-in-preset, implicit startup sync

### Workflows & Actions

**Deploy**:
The explicit act of placing a Skill (or every Skill in a Preset) into one or more global Agent or Project Workspaces via link or copy.
_Avoid_: Enable (ambiguous between adding to a Preset and writing to an Agent), install-to-agent, activate-globally

**Batch Import**:
Bringing multiple Skills into the Central Library in a single operation (from a multi-skill Git repository or a local parent folder), with explicit, opt-in Tag, Preset, and Deploy choices.
_Avoid_: Auto-grouping, auto-sync import
