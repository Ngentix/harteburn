# HarteBurn in other tools: Cursor, GitHub Copilot, Codex, Gemini and others

HarteBurn can run without Claude Code and without any cloud. **The export** writes it into each tool's own files, from the same sources the plugin uses: the way of working, the role charters, and the product's brief. It's all local files committed to the product's repo.

Read [limitations](limitations.md) first. What survives depends on the tool.

## Why this works

- **AGENTS.md is an open standard** (stewarded by the Agentic AI Foundation under the Linux Foundation) that Cursor, GitHub Copilot, Codex, Windsurf/Devin, Zed, Aider, Jules, Junie, Amp, opencode, Warp and others read at the start of every session. HarteBurn writes the way of working and the full brief into it.
- **Independent subagents now exist** in Cursor (2.4 and later), Copilot in VS Code, Codex and, experimentally, Gemini CLI. The tools control how much context each subagent inherits. Check the tool's isolation settings when a review must exclude the coordinator's earlier conversation.
- **The gate and the Prover's prompt builder are plain Node scripts in the repo.** They work no matter which tool wrote the code.

## What each tool gets

| | Always-on brief + way of working | Roles as independent subagents | Workflow commands | Dispatch ledger | Level |
|---|---|---|---|---|---|
| **Claude Code + plugin** | ✅ hooks | ✅ | ✅ | ✅ | Full |
| **Cursor** | ✅ AGENTS.md | ✅ `.cursor/agents/`, parallel | ✅ `.cursor/commands/` | ❌ | Most |
| **GitHub Copilot (VS Code)** | ✅ AGENTS.md | ✅ `.github/agents/`, called as subagents | ✅ `.github/prompts/` (local VS Code only) | ❌ | Most |
| **Codex CLI** | ✅ AGENTS.md (32 KiB cap) | ✅ `.codex/agents/*.toml`, parallel, when asked | in AGENTS.md | ❌ | Most |
| **Gemini CLI** | ✅ GEMINI.md includes AGENTS.md | ⚠ `.gemini/agents/`, experimental, run without confirmation by default | in AGENTS.md | ❌ | Partial |
| **Windsurf/Devin, Zed, Aider, others** | ✅ AGENTS.md (Windsurf: size cap not confirmed for AGENTS.md) | ❌ separate conversations | in AGENTS.md | ❌ | Knowledge only |
| **claude.ai chat** | via a Project | ❌ separate chats | ❌ | ❌ | Knowledge only ([Projects](projects.md)) |

**Lost everywhere outside Claude Code:**
- **The ledger.** Nothing records which roles ran.
- **Automatic brief injection into subagents.** Each exported role's file tells it to read the brief first; that's an instruction, not a guarantee.
- **The guarantee** that the session started with the brief at all, beyond the tool reading AGENTS.md as it promises to.

Cursor, Copilot and Codex do have session-start and subagent hooks, so these could be added later as per-tool adapters. They are not built yet.

## Install for a product

**Generated in place**, in the product repo (HarteBurn keeps no per-product copies), merging with anything the repo already has. From the product repo's root:

```
node ~/ngentix/harteburn/scripts/export.mjs cursor     # or copilot, codex, gemini, agents-md
node ~/ngentix/harteburn/scripts/export.mjs tools      # every tool at once
```

What it writes:

| Path | For |
|---|---|
| `AGENTS.md` | every tool. HarteBurn's part sits between `<!-- harteburn:start -->` and `<!-- harteburn:end -->`; your own text is kept, and reruns change nothing |
| `.cursor/agents/harteburn-*.md`, `.cursor/commands/harteburn-*.md` | Cursor |
| `.github/agents/harteburn-*.agent.md`, `.github/prompts/harteburn-*.prompt.md` | GitHub Copilot |
| `.codex/agents/harteburn-*.toml` | Codex |
| `GEMINI.md`, `.gemini/agents/harteburn-*.md` | Gemini CLI |
| `scripts/harteburn/` | The `cursor`, `copilot`, `codex`, `gemini` and `tools` targets copy `prove-prompt.mjs`, `walkthrough.mjs`, `paths.mjs` and `prover-dispatch.mjs` together. The `agents-md` target writes instructions only. |

The product repo also needs its own half, the same as for Claude Code: house rules, brief, gate. See [adding a product](adding-a-product.md).

**Codex project trust.** Review the exported files and trust the project in Codex before using its registered agents. An untrusted project can still run the exported Node scripts while its project-local agent configuration is disabled. Trust persists for future sessions and can enable other project configuration, including MCP servers.

## Check the exported Prover helper

From the product repo root, substitute a PRD with a numbered acceptance walkthrough. The first command lists the steps. The second writes a before-build brief and prints its path.

```sh
node scripts/harteburn/prove-prompt.mjs path/to/PRD.md --list-steps
node scripts/harteburn/prove-prompt.mjs path/to/PRD.md --mode before
```

For a CLI with no screens, add `--no-screens "CLI only, no graphical interface"` to the second command. After a build, `--mode after` also writes a dispatch prompt beside the brief as `<brief>.prompt`. It records the base and head commits and identifies changed files. Check that the working tree is clean so the diff and file hashes match the commit under test. See the [reference](reference.md) for evidence requirements.

The exporter’s `--check` option compares files with the expected export. Run the helper itself to check that it loads and generates a brief.

**Dispatch the Prover.** Before a build, send `Read <brief path> and follow it.` After a build, read `<brief path>.prompt` and send its entire contents verbatim to `harteburn-prover`. Add no summary or commentary. If the generator fails or the prompt cannot be read, report the error and stop.

## Keep it in step

The exported files carry a copy of the brief. When the brief changes, they go stale. Two guards:

- `node ~/ngentix/harteburn/scripts/export.mjs tools --check` exits 1 and names every stale file. Run it next to the brief gate in the product repo's pre-push hook, so a recompiled brief can't leave the exports behind. In a repo with a security-domain table, that hook is `.git/hooks/pre-push.local`: HarteBurn's own check is `.git/hooks/pre-push`, and runs yours after it passes.
- Every generated file says on its first lines that it's generated, and from what. Edit the sources, never the output.

## Recompiling the brief outside Claude Code

The `harteburn-brief-compiler` role is exported too. Any tool with subagents can run it, with the `/harteburn-brief` workflow. It needs only to read the pages, write two files and run Node. **Not yet tried outside Claude Code**, so check the result with `node --test scripts/__tests__/brief.test.mjs`. If no rule changed, `node scripts/brief-stamp.mjs --no-rule-change` is enough, and needs no AI at all.

## Status

Standalone checks covered step listing and before-build brief generation for the Codex export on Windows and macOS. On macOS all five targets that include the helper also generated after-build prompts for a documentation change. The Codex export additionally generated a prompt for a code change with mutation evidence. These checks ran the Node scripts directly.

Live Codex trials on macOS used a local Python application. A trusted CLI project invoked the registered Prover and passed the application's 11 tests. The formal verdict was blocked because the generated reader commands required pytest in a project using only unittest. In a separate controlled trial, an instrumented Prover reproduced the complete generated dispatch prompt byte for byte. The underlying plaintext dispatch was unavailable for independent inspection. Cursor, Copilot and Gemini have not been tried live.
