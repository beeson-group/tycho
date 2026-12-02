# Agents

TyCHO ships a skill for coding agents, such as Claude Code and Codex, in the [Agent Skills](https://agentskills.io) format.
The skill is one page of instructions on writing scenes, read by an agent when a task calls for it.
It instructs the agent to take the channels that a frame reads, e.g. the true anomaly, from the library that computed the trajectory rather than from a formula.
It also instructs the agent to fix a scene by the rule of a failing check, rather than edit the written document.

## Install

In Claude Code, add the repository as a plugin marketplace and install the skill.

```sh
claude plugin marketplace add beeson-group/tycho
claude plugin install tycho@beeson-group
```

For Codex, Cursor, Copilot, Gemini CLI, OpenCode, and other agents, use the `skills` tool.

```sh
npx skills add beeson-group/tycho
```

## The skill

The skill below is [`skills/tycho/SKILL.md`](https://github.com/beeson-group/tycho/blob/main/skills/tycho/SKILL.md) as it ships.

```{literalinclude} ../skills/tycho/SKILL.md
:language: markdown
```

## llms.txt

For agents and documentation servers, [`llms.txt`](site:llms.txt) indexes the pages of this site, and [`llms-full.txt`](site:llms-full.txt) holds the text of every page.

## Contributing with an agent

An agent that works on pytycho or the runtime reads `AGENTS.md` at the root of the repository instead of the skill.
