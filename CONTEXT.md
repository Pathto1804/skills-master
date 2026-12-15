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
A user-named curation set of Skills that can be edited without touching agent directories and stacked with other Presets to deploy or remove a whole set at once.
_Avoid_: Scenario (legacy internal name only), pack, collection, profile, active environment

### Workflows & Actions

**Deploy**:
The explicit act of placing a Skill (or every Skill in a Preset) into one or more global Agent or Project directories via link or copy.
_Avoid_: Enable (ambiguous between adding to a Preset and writing to an Agent), install-to-agent, activate-globally

**Batch Import**:
Bringing multiple Skills into the Central Library in a single operation (from a multi-skill Git repository or a local parent folder), with explicit, opt-in Tag, Preset, and Deploy choices.
_Avoid_: Auto-grouping, auto-sync import
