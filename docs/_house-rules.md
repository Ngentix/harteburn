# HarteBurn's house rules

The owner's settled rules for this repo. HarteBurn's own rules for every project are in `ethos.md` and `agents/`.

- Personas: the owner and Hammer, each building their own products with HarteBurn on their own machine (jg 2026-10-28); a design partner's owner, who sets up their team's charter with no help from us, and a design partner's builder, who builds under it (ch 2026-12-08).
- Release cadence: one release per objective: its proven pieces go out together as one version. Each piece is still proven, reviewed and pushed on its own, so there is no extra check of the whole batch before the release (jg 2026-12-30, replacing per slice, 2026-10-28). Nothing holds a push: the builder pushes once the board shows the piece Done (jg 2026-11-05).
- No push gate (jg 2026-11-05): no Bash command reader, no pre-push hook, no review hold on a push. An agent may push code no review covers; the board still records every Security and Prover verdict, and its Done lock still refuses a Done piece without a Security verdict. One exception (jg 2026-12-21, PRD-RC-SECURITY-16; changed jg 2026-12-22, PRD-RC-SECURITY-17b): a piece whose Security reviews Claude Code's transcript cleanup took before the board kept its own copies (0.29.0) closes when a full Security review run after 0.29.0 holds, either on the piece's own range or, if the piece has stored refusals, on today's code (its start to HEAD); otherwise the security owner's Count it click closes it, except a piece for which the board holds its own copy of any Security review on the piece's range, which closes only on such a fresh review. Only reviews lost before 0.29.0 are excused this way; findings those lost reviews never stored are not re-checked. From then on the board keeps a copy of every verdict and owner click it reads, so cleanup never relocks a piece. A low Security finding never holds a piece; a holds that lists a medium, high or critical finding refuses like a does not hold.

## Security-domain paths

A done piece whose diff changes one of these paths needs a `harteburn:security` verdict the board can read (jg 2026-10-28). A verdict on commit A still covers the piece at HEAD when every commit A..HEAD, judged one at a time, touches only `NO_CODE` paths (`scripts/risk-paths.mjs`: retros, review notes, specs, `CHANGELOG.md`, Markdown nothing loads) that this table does not name itself (a `**` row names none); any other commit, a symlink, or a code change among them, even one later reverted, ends that carry (jg 2026-12-30, PRD-RC-FASTER-2).

| code path | what crosses |
|---|---|
| `**` | everything in this repo: HarteBurn is code and instructions the owner's machine and every session run or read, so no file is outside the lock (Security round 16; jg 2026-10-28), except as the line above says |
| `hooks/**` | code that runs on the owner's machine in every session |
| `scripts/**`, `templates/scripts/**` | code the board and each repo run |
| `.claude-plugin/**` | what the plugin installs and runs |
| `agents/**`, `skills/**` | text every session's model reads and acts on |
| `ethos.md`, `bookends.md` | the note pasted into every session, which its model follows (jg 2026-10-28) |
| `.github/**` | CI that runs with the repo's secrets (jg 2026-10-28) |
| `.claude/**`, `CLAUDE.md`, `**/CLAUDE.md` | what Claude Code loads in every session here: its hooks, permissions and instructions (Security round 15; jg 2026-10-28) |

The board's Done lock is held to stopping a rushed or tricked agent (a skipped, narrowed, re-rolled or mis-ranged review, a pasted or typed acceptance). A deliberately hostile agent that forges the board's own records (its stamps, the ledger, Claude Code's transcripts) is stopped by piece 8's sandbox, not by the lock (jg 2026-10-28).
