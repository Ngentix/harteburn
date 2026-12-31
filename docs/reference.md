# Reference

## Commands

Plugin commands are namespaced: `/harteburn:<name>` always works, and `/<name>` works when no other plugin uses the name.

| Command | Does |
|---|---|
| `/harteburn:brief` | Recompiles the repo's brief if a rule changed, re-stamps if none did, runs the gate test, scores against the answer key. Never commits |
| `/harteburn:brief score` | Scores only: with the brief, without it, and a separate judge. Pass is 19+ with, 5 or fewer without |
| `/harteburn:prd-panel <prd or id>` | Product, Architect and Prover in parallel and blind, then the Architecture Lead. Writes `docs/reviews/<id>-<date>-{product,architect,prover,reconciled}.md`, records cost, and puts the panel table at the top of the PRD |
| `/harteburn:prove <prd> [before\|after]` | Builds the Prover's brief from the walkthrough (and, after, the diff; on a `PER_PIECE` diff, the builder's mutation log too) and dispatches `harteburn:prover`. Before a build the whole prompt is "Read <brief> and follow it."; after, it is the whole text of `<brief>.prompt`, which names the commits and each changed file's hash. A Prover run dispatched any other way never counts for a push. After a build: the Architect in the same message when the diff touches a load-bearing path; one Prover does one blind review; only a `PER_PIECE` diff with 4+ steps gets a swarm of 2–3, one of which builds |
| `/harteburn:frame <objective>` | Frame and Ready: Product states the objective with numbers, the Tech Lead gathers what a guess would miss and cuts the slices. Opens the live checklist page |
| `/harteburn:done <objective>` | Product's Done review in production, against the Frame's numbers: done, or not done and why |
| `/harteburn:retro <project> <objective>` | The retro: numbers, what was found late, each role's runs, Keep/Change; the owner ratifies each Change |
| `/harteburn:handoff` | Brings the board and memory current and writes `.harteburn/handoff.md` (shown in chat too); type `/clear`, then `go`, and the next session loads it |

## Agents

| Agent | Tools | Model |
|---|---|---|
| `harteburn:prover` | all, including the browser when available | opus |
| `harteburn:architect` | Read, Grep, Glob, Bash, Write | opus |
| `harteburn:product` | Read, Grep, Glob, Bash, Write | opus |
| `harteburn:designer` | Read, Grep, Glob, Bash, Write | opus |
| `harteburn:security` | Read, Grep, Glob, Bash, Write | opus |
| `harteburn:architecture-lead` | Read, Grep, Glob, Bash, Write | opus |
| `harteburn:brief-compiler` | Read, Grep, Glob, Bash, Write, Edit | opus |
| `harteburn:attacker` | Read, Grep, Glob, Bash (the request script only, by the `attack-guard` hook); started only by `/attack`; never exported to another tool | opus |

Charters: [`agents/`](../agents/). Roles explained: [The roles](roles.md). The roles have **no per-agent memory**: Claude Code keeps it in a folder inside each repo, which would leave untracked files in every working tree.

## Hooks

[`hooks/hooks.json`](../hooks/hooks.json) is the list; one script runs them all, [`hooks/harteburn-hook.mjs`](../hooks/harteburn-hook.mjs), whose header names each mode. The main ones:

| Event | Mode | Adds |
|---|---|---|
| SessionStart (startup, resume, clear, compact) | `ethos` | the way of working, [`ethos.md`](../ethos.md) (its limit is held by `tests/plugin.test.mjs`) |
| SessionStart | `handoff` | the handoff `/handoff` wrote (`.harteburn/handoff.md`), once: the file is renamed `.harteburn/handoff.loaded.md` as it loads |
| SessionStart | `brief-session 1 of 5` … `5 of 5` | the repo's brief, in up to five parts; nothing if the repo has none. A bare part number (hooks registered before 0.13.0) sends two, the second carrying the rest |
| SubagentStart | `brief-subagent 1 of 5` … `5 of 5` | the same brief, in every agent |
| UserPromptSubmit | `reminder` | one line: name convened and excused roles; the handoff threshold when context is past it; that the board refuses its record, when the last `board.md` did |
| PostToolUse, matcher `Agent` | `ledger` | one JSON line in `<repo>/.git/harteburn/ledger.jsonl`, with its own `id` and tagged `board: <id>` with the open objective of the session's own tree (`sessionTree` in the hook: a worktree the session worked in is kept until ExitWorktree) |
| SubagentStop | `ledger-stop` | the run's end beside its dispatch row: `event: "stop"`, its minutes and tokens, its transcript |
| PostToolUse, matcher `ExitWorktree` | `session-clear` | forgets the worktree the session kept |
| PostToolUse, matcher `Edit\|Write\|NotebookEdit\|Bash` | `touch` | one `touch` ledger row the first time the session edits, or `cd`s or `git -C`s into, another repo, so the steward sweeps that repo too |
| PreToolUse, matcher `ArtifactData` | (inline) | always allowed: the board page is written at every beat |
| PostToolUse, matcher `Agent`; SubagentStop | `steward prover` | after a `harteburn:prover` run, the repo's `scripts/disk-sweep.sh --steward`, if it is executable, in the background (at most one start a minute). SubagentStop because a background Prover's PostToolUse fires when it is launched |
| PreToolUse, matcher `Bash` | `steward gate` | before a command containing `verify.sh`, the same script, waited for up to 120 s. About 50 ms on every other Bash call |
| PreToolUse, matcher `Bash` | `release-tag` | **denies** a command that creates (`git tag [-a] vX.Y.Z`) or pushes (`git push <remote> vX.Y.Z`, `refs/tags/vX.Y.Z`) a release tag while the open record, opened from 2026-12-18, has no Done line naming that version, or has a line naming an earlier released version still open (Done lines follow releases, [below](#done-lines-follow-releases)). Deleting, listing, `git push --tags`, `--follow-tags` and a tag made outside Claude are not seen; the board's render still refuses the earlier lines |
| PreToolUse, matcher `Bash` | `no-verify` | **denies** a `git push` that skips the pre-push checks (`--no-verify`, or `core.hooksPath` set for that one command). Not seen: a push inside a script or `bash -c` |
| PreToolUse, matcher `Bash`; `Write\|Edit\|NotebookEdit\|Read\|Grep\|Glob` | `attack-guard` | **denies** every call of the attacker agent (`harteburn:attacker`) except Read, Grep and Glob inside this repo's claimed run's worktree (`<state>/attack-runs/<claimed run>/wt`, neither a link; the target's real path inside) and the Bash command `node "<plugin>/scripts/attack-net.mjs" <…/attack-runs/<sha12>-<ms>> <base64url request>` (the request script at the plugin's own path, no `.` or `..` segment); an error denies too. For every other caller it denies only a Write, Edit or Bash call naming `attack-approved` or `attack-approve` (only the owner's Yes writes it) (rc-security piece 18) |
| PostToolUse, matcher `AskUserQuestion` | `attack-approve` | the owner's Yes to `/attack`'s question (header `Start command`, its text holding the house rules' exact start command, nothing pre-filled, main session only) writes the command's sha256 and where the answer is (transcript, tool_use_id) to `.git/harteburn/attack-approved.json`. `start` reads the answer again from that transcript (`board-security.mjs` `ownerAnswered`, as the board reads Unlock clicks) and runs nothing without it; a changed command asks again |
| SessionStart | `prepush-remove` | takes out what the push gate (removed in 0.27.0) installed, in the session's repo and every repo on `~/.claude/harteburn/held-repos` (read only from the account home): see [The push gate](#the-push-gate) |
| git's pre-push hook, through an old shim | `pre-push` | while any old shim is left: no check; runs the repo's own `pre-push.local` with git's arguments and input, and its exit is the push's; with none, the push goes on |

The modes `push` and `prepush-install` are no-ops, for a session whose hooks.json was read before 0.27.0. Every hook exits 0 on any error, except `pre-push`, which passes on the exit of the repo's own hook. A broken hook adds nothing; it never stops a session, and the hooks that deny a tool call are `design-ask`, `prover-before`, `release-tag` and `attack-guard`. The steward never blocks, denies or fails a tool call: it prints nothing, and a failing or slow script is logged to stderr and the call goes ahead. Strings are cut at the 10,000-character limit by the hook itself, with a note, rather than silently by Claude Code.

**Ledger line:** the fields of the ledger hook's `row` (in `hooks/harteburn-hook.mjs`, mode `ledger`); a run's end (mode `ledger-stop`) adds `event: "stop"`, `agent_id`, `dispatch`, its minutes and tokens, and `transcript`, the path of the run's transcript, which the board reads a Security verdict from. No line the owner types is recorded (0.29.0, PRD-RC-SECURITY-19, jg 2026-12-28/29: "I absolutely do not want the 'type it' concept"): `go piece <n>:`, `accept piece <n>: <the finding>` and `test account <provider>: <account>` write no row and clear nothing. Each is a click (below). An `accept` row written before 0.29.0 still counts when its transcript shows the owner typed that line before `TYPED_UNTIL` (2026-11-07T00:00Z, `scripts/board-security.mjs`); no other typed row counts.

An agent's words never count. The ledger lives inside `.git`, so it is never committed and never dirties the tree.

Five questions the owner answers by a click are recorded by mode `unlock` (PostToolUse on AskUserQuestion) with `id`, `ts`, `session`, `transcript`, `tool_use_id` and `board`; the row only points, and the board counts the click only as Claude Code wrote it in the main transcript, or, once Claude Code's cleanup has deleted that transcript, from the board's copy (`stamps.clicks`) kept the first time it read the click (`clicked` in `scripts/board-security.mjs`: exactly that one question, its fixed header, options and descriptions, nothing filled in, answered by the person):

| Question | Row |
|---|---|
| `recordQuestion({ piece, board, run, said, answer })`, or any question that starts with its first sentence (the old `unlockQuestion` does) | `event: "unlock"`, `piece`, `run`, and on a license with seats, `seats` |
| `acceptQuestion(piece, board, finding)` | `event: "accept"`, `via: "dialog"`, `piece`, and on a license with seats, `seats`; the finding is read from the question in the transcript, never from the row |
| `accountQuestion(board, provider, account)` | `event: "account"`, `via: "dialog"`, `board`, `provider`, `account`; the account is named only by the click (`namedAccounts`) |
| The Go question (`scripts/seats.mjs`): `slicesQuestion` (every sliced piece starts: one Go per objective, asked once at Slices), `startQuestion` (an added piece starts), `changeQuestion` (Done lines and scope), `archQuestion` (architecture pages); header `Go`, answers `Go` / `Not yet`, each ending ` Ref <12 hex>.` | `event: "go"`, `via: "dialog"`, `piece` (or, for the Slices question, `kind: "slices"` and no piece) and `board` taken from the question, `seats` (always; `[]` with no license) |
| `lostQuestion({ piece, board, returned, stopped, findings, end, ended, text })` (`returned` and `stopped` are counts; `ended` and `text` are the piece's stamped end time and text), or any question that starts with its first sentence (new or pre-0.29.0) | `event: "lost"`, `piece`, `board` taken from the question, and on a license with seats, `seats` (0.29.0) |

On a Team license each Unlock, Accept or Count it click counts only with a verified security-owner seat; another seat's click is taken out before the latest answer is read.

**The Go question.** A Go counts only while its question is exactly the one the board shows now: the Ref is the first 12 hex of sha256 over what the question showed, so an edit after the Go changes the question and the board asks again ("changed again after the product owner's Go"). The latest Go or Not yet on that question stands. On a Team license a change counts only from the seat it needs (Done lines and scope: the product owner; `docs/architecture`: the architecture owner); a builder's Go is shown as "signed off by its builder", any other seat's is refused aloud. Under every question the board prints everything the Go agrees to, whole, as escaped JSON. The board keeps the shown questions' hashes (`stamps.asked`) and the clicks it read (`stamps.clicks`). **One Go per objective** (PRD-RC-FASTER-1): at Slices the owner answers one Slices question that names every sliced piece; its Ref hashes the record id and each sliced piece's number, text and check, and its Go starts pieces 1..N. In a record opened on or after `SLICES_GO_FROM` (2026-12-31T00:00Z, `scripts/board-schema.mjs`) a sliced piece set doing with no Go on the Slices question as the pieces stand now is refused, and the refusal prints the question; only the move to doing is judged (the board stamps `slices_go` on the piece), and older records keep their old behaviour. `node <plugin>/scripts/board-security.mjs --slices-question` prints it. A piece added after Slices needs its own Start Go click when it started (or, not started, is judged) on or after `ADDED_GO_UNTIL` (`scripts/board-schema.mjs`); one started before keeps its hand-written dated `go`. `node <plugin>/scripts/board-security.mjs --start-question <n>` prints the Start question for piece `n` of this repo's board.

**A stopped Security review.** A Security review the builder stopped before its verdict (Claude Code's record says killed) keeps its piece locked. One per piece can clear, in this order; the board's refusal names each next step and its command:

1. A new full review, started after the stop, says "holds".
2. A record review says "holds": a second `harteburn:security` run, on exactly the prompt `node <plugin>/scripts/board-security.mjs --record-prompt <run> <later run>` prints, reads every page of what the stopped review wrote and saw (`--record <run> <page>`) and checks it against the code.
Then the piece clears by itself: no owner click (PRD-RC-SECURITY-20, the owner's Go 2026-12-29). Before 0.29.1 the owner also clicked Unlock; `--unlock-question` still prints that old question, and the board never asks it.

A stopped review whose prompt's `--head` was mistyped (no object in git) is read only when its ledger row is dated before `STOPPED_TYPO_UNTIL` (2026-12-29) and was written within 5 s of the run's prompt with no `minutes` or `tokens` (a background launch), only one row has its id, and the row's short head names exactly one object (never a ref): a commit after the piece's start and on HEAD's history. The record review then names that full commit. Any other mistyped head keeps the piece locked (PRD-RC-SECURITY-19 part a).

**A Security dispatch with a bad commit id never starts.** PreToolUse(Agent) on a `harteburn:security` run denies a prompt that carries `--base` or `--head` unless it has exactly one of each, spelled `--base <id>` and `--head <id>` with ASCII hyphens, each a full id git resolves to itself as a commit (the base may be the empty tree): "Security review not started: <id> is not a commit in this repo. Paste the prompt the board printed, and never type a commit id." A git error or a check past its 6 s budget also denies: "Security review not started: git could not check <id> in this repo. Fix git, then paste the prompt the board printed." A prompt with neither flag starts as before. Claude Code lets a hook that runs past its 10 s timeout through, so the lock above still fails closed.

The piece's line then reads `security: review <id> stopped by the builder <time>; record review <id> holds; cleared <time>`: the record review's end, or, for a stop cleared by an Unlock click in 0.29.0 or earlier, that click's time. A stop cleared by a click on the old short question (before `SHORT_UNTIL`) reads `owner unlocked <time>`.

- **The record review does not hold:** that stands. Fix the code, commit, and get a new full review that names it, then a new record review. The owner's Accept never stands in for it.
- **A "holds" that skipped a page, started before the full review ended, had its context compacted or has a first line over 300 characters** counts for nothing; run another.
- **The piece stays locked for good** when a second review on it is stopped or cannot be read (a record review counts), or when the stopped review had named a finding or handed back a report, was sent a message, was shown an image, wrote over 1,000 characters of sentences, has a record over 10 pages, or its transcript or a commit it judged is missing.
- **An owner's Keep locked stands.** A Keep locked on the old Unlock question (also with its other text altered) keeps the piece locked whatever review comes after it; only a later Unlock click undoes it.
- A click on the older short question counts only when made before `SHORT_UNTIL` (`scripts/board-security.mjs`), under the rules of that time.

A Security run counts only when nothing but its own prompt reached it, apart from the coordinator lines Claude Code forwards ahead of that prompt (exactly its shape, and restated word for word in its request; jg 2026-12-21, 0.29.0). A line Claude Code marks unattributed counts only as the owner's answer to a question, as one of Claude Code's own two notices, or when the same message, sent by a person, is in the coordinator session's transcript (jg 2026-12-30); the board keeps that match for every review, so a later cleanup of that transcript changes nothing. A run that any other message reached is no verdict, and another review does not replace it: the piece stays locked. A forwarded line after the prompt voids it, as does anything else. A Monitor event, another agent's result or any other message mid-run voids it. Claude Code's notice that the run's own background command finished still counts, also when it quotes a command of several lines or shortens a long one (0.28.12).

### Done lines follow releases

Retro 2026-12-17 (connector-cloud, a client go-live, owner ratified Change 1), for records opened from 2026-12-18 (`RELEASE_RULES_FROM` in `scripts/board-schema.mjs`; older records keep their rules). A Done line **names a release** by carrying its tag, `vX.Y.Z`, in its `text` (no other key; `v1.2.3-rc1` or `v1.2.3.4` names none).

- **At the tag** (hook `release-tag`): refused unless at least one Done line names the version being tagged, and refused while a line naming an earlier version, already tagged, is `todo`, `doing` or `blocked`.
- **At the board's render** (`board-md.mjs`, which lists the repo's `v*` tags): once a later version is tagged, a line naming an earlier released version that is still open is refused. The latest tag's lines wait for their Done review.
- **Moving a line** clears it: state `dropped`, its `evidence` naming where it went ("moved to v0.125.0", "moved to record X"), and a `scope` entry whose `change`, `what` or `why` names "Done line <n>". A line proven is `done`.

### The push gate

**Removed in 0.27.0** (jg 2026-11-05: "completely overreaching"). Nothing holds a push for a review, and no typed sentence is needed to push; since retro 2026-12-17 one hook, `release-tag`, reads Bash commands for a release tag only. The board still records every Security and Prover run, and its Done lock still refuses a Done piece without a Security verdict ([board-md.mjs](#scripts)).

**What a new session takes out** (`prepush-remove`), in the session's repo and every repo on `~/.claude/harteburn/held-repos`, in this order:
1. `<git dir>/hooks/pre-push`, only when it is a regular file whose second line is the old shim's marker line and git runs hooks from that folder: the repo's own `pre-push.local` is renamed over it in one step, or, with none, it is removed.
2. `<git dir>/harteburn/plugin-root`.
3. The repo's line in `held-repos`; the file goes when it is empty.

A `pre-push` that is not the shim is never touched. A symlinked `pre-push`, or hooks run from elsewhere (`core.hooksPath`), may still be the shim, which refuses every push once its pointer is gone: the pointer and line stay, and the session prints one line naming the hook to check and the pointer to remove after it. It never refuses anything; a second run changes nothing. By hand: `mv .git/hooks/pre-push.local .git/hooks/pre-push` (or `rm .git/hooks/pre-push` when there is no `.local`), then `rm .git/harteburn/plugin-root`.

## Scripts

| Script | Where it runs | Does |
|---|---|---|
| `templates/scripts/brief-stamp.mjs` | copied into each repo's `scripts/` | `--check [<a>..<b> ...]` (default; with ranges, the brief as committed at each tip), `--stamp` / `--no-rule-change`, `--list-rules`, `--pages [<a>..<b> ...]` (code on the page map changed → one of its pages changed too; a commit saying `Pages-unchanged: <why>` excuses only its own files; an unreadable range fails) |
| `templates/scripts/__tests__/brief.test.mjs` | copied into each repo | the gate test (brief current; pages follow the code, over `HARTEBURN_PAGES_RANGE` or the branch since `origin/main`), plus checks on throwaway repos that prove the checks bite |
| `scripts/score-brief.mjs` | the plugin, via `/brief score` | the faithfulness score; `HARTEBURN_MODEL` overrides the model |
| `scripts/board-md.mjs` | the plugin, after every board edit | renders `.harteburn/board.md` from `board.json`: the Done checklist first (open lines first, each with where it is proven), the numbered pieces ("piece n of N"), Yours, beats, open work; moves `done`/`dropped` items to the log, except a dropped regression of this diff (`regression: "y"` or a `mistake`), which stays on the record, refused, from records opened 2026-10-31; from then also refuses `docs/triage.md` without the `regression of this diff?` column or with a `y` row; keeps the board's own stamps (`<git dir>/harteburn/stamps-<id>.json`) and one open record per tree; adds the ledger's runs tagged with this record's id (the hook tags a run with the board nearest the session's folder, walking up to the git top, so a project in a subfolder of a bigger repo gets its runs); rewrites earlier spellings; reads the repo's release tags (`git tag --list v*`) for [Done lines follow releases](#done-lines-follow-releases). **Refuses** (exit 1, each problem at the board's top and on stderr) every problem that `normalize()`, `refusals()` and `applyStamps()` in `scripts/board-schema.mjs`, `securityCheck()` in `scripts/board-security.mjs` (a done piece that changed a security-domain path with no Security verdict covering it, or a **does not hold** the owner has not accepted), `seatGate()` in `scripts/seat-gate.mjs` (Team only, below), and `openRecordPointer()` and the unreadable or untitled record in this script, name. On a Team license `seatGate()` refuses a Done-line change that lacks the product owner's Go click on the Go question (a scope change the same; an architecture-doc change needs the architecture owner's), and "Piece n: a risk accept needs the security owner (docs/roles.md#team-seats)"; a builder's go is shown as "signed off by its builder" and clears neither |
| `scripts/board-security.mjs` | the plugin, imported by `board-md.mjs`; `--prompt` by hand | the Security verdict check (`securityCheck`), and the one Security prompt a verdict is counted from: `node <plugin>/scripts/board-security.mjs --prompt <the piece's start commit> <HEAD> [<record id> <piece>]` (both commits in this repo; with the record and piece, the prompt names that piece's open refusals). The board's refusal prints the exact command. Copy it as printed. A **does not hold** on a Done piece whose range ends where a later piece starts prints the start..HEAD prompt with record and piece (`--prompt <start> HEAD <record> <piece>`), never the Accept question: a holds on today's code that names every open refusal clears them when the code changed from each refusal's head to the holds' head and nothing changed from the holds' head to HEAD (PRD-RC-SECURITY-17b, reopening the 2026-12-04 ruling). The clear stores the clearing holds' id (`cleared`) and is then frozen: a later commit never reopens a past-end clear, which stands while that holds, or the board's copy of it, is readable (the owner's "Warn the reviewer", 2026-12-23). Instead, a later piece whose range touches a file the fix changed has its Security prompt name that refusal, from the board's stored text, under "Earlier fixes this change touches: say whether each still stands; holds only if every one does:" (the `--prompt` command with record and piece prints it); a holds whose prompt does not name every warned refusal does not count for that piece. A change to prose, pictures or HarteBurn's own folder alone (what `isCode` calls not code) does not count as touching a fix that changed code; a file the house rules' Security table names by its own row (not `**`), such as an agent's charter, and the house rules and the architecture brief, count like code, by the union of the tables at the refusal, the clear and the range's two ends, and a fix with no code, or a table that cannot be read, counts whole (PRD-RC-SECURITY-17c, the owner's "Small trim", 2026-12-23). A verdict whose first line says `holds` but which lists a finding labelled medium, high or critical at the start of a line (`F1 (medium): …`, bold, bulleted, numbered or in a table cell, `Finding 1, medium:`, `SEC-1 (high)`, `F1 — high:`, or `Severity: high` anywhere; not on a line saying it is fixed, right after the label or after the run it re-checks (`F1 (medium), from toolu_…: fixed`); "fixed? no" is still open) is read as `does not hold` on that finding, for runs ending after 2026-11-06 01:00 UTC; a low under a holds still holds. A stored refusal whose own run the board can still read, with its prompt hash, now reads as holds is dropped at the next render. A piece that started before the repo's first commit (no head stamp, no `opened_head`, started before every root commit's committer date) starts at the empty tree: its prompt is `--prompt 4b825dc642cb HEAD …` and its range is everything committed. A piece whose previous end is off its head's history (squash-merged) starts at its head only when at least one earlier piece's range runs open to HEAD and every such piece has a stored pass (a holds, or a does-not-hold the owner accepted) on that head's tree; otherwise at their merge-base. Decided once, when the start is stamped. A verdict covers a piece only from a commit on HEAD's history, with one exception: a Done piece whose range ends at the next piece's start counts a verdict on exactly that range (`--head` the end the refusal prints) even when that end is no longer on HEAD's history (its branch was squash-merged), so a holds there passes and an accepted **does not hold** there shows as the owner's accepted risk; a verdict on any other commit off HEAD's history covers nothing. When a holds covers HEAD's commits and only files on disk are new to it, the refusal names those files A Done piece whose stamped commits were later rewritten or pruned (a history rewrite, then gc) keeps only the pass the board stored while it was Done and its range was readable, while the code that pass judged is unchanged as far as git can still tell, no stored refusal is open, and no other Security run on it is unseen or unreadable; a piece whose end is lost keeps it only while the next piece keeps its own; otherwise it stays refused until the commits are put back. A rewrite before Done refuses. **Copies (0.29.0, PRD-RC-SECURITY-16).** The board keeps its own copy of each Security verdict (`stamps.verdicts`) and each owner click (`stamps.clicks`: Accept, Unlock, Count it, Keep locked) the first time it reads one, at most 50 new verdict copies per render. A copy stands in only once Claude Code has deleted the transcript, while the ledger still has its rows naming that same file under the projects dir. A present transcript is always read afresh, and one seen present but no longer readable as a verdict voids its copy for good; a resumed run (two stop rows) gets none. **Count it.** A Done piece whose Security runs were all lost at the board's first render with copies (`lost_before`), with every run named since readable, closes on a fresh full Security review: an honest holds on its code that began after copies began (`copies_since`), on its own range, or start..HEAD when it has open refusals; a run lost after the snapshot keeps the lock. Until then its refusal prints that dispatch command and asks the owner nothing (PRD-RC-SECURITY-17b). The security owner's Count it click still closes it, on one fixed question in plain words (built by `lostQuestion`; shown on the board page as a note for the security owner, never in the refusal, and never asked unasked): why the piece is locked, the date it finished (the stamps' `ended_at`, UTC) and its 12-character end commit, how many runs came back or stopped, up to three stored findings worst first (each one line of printable ASCII, cut at 160 characters; every finding in full under the question on the board), then the piece's text from the stamps, labelled as its builder's words; no review id. The descriptions name the piece. The security owner's Count it click (recorded by mode `unlock` as `event: "lost"`) clears the piece and those findings until its code changes; Keep locked, even on an altered question or on the wording before the plain question, undoes it; a Count it counts only on the exact current text, so a new end commit voids it. Whether a piece changed code (`codeChanged`, for the Prover-before rule) reads only the project folder's files, by paths relative to it (`git diff --relative`), so a project in a subfolder of a bigger repo never counts a sibling folder's commit as code, and its own `.harteburn/` files are never code; the Security check still reads the whole repo, so a subfolder piece that commits the repo top's `.github/` is still held. A done piece does not end while the project folder holds uncommitted code (`uncommittedCode`): the board refuses "Piece n is marked done with code not yet committed (<files>)", and the piece ends at the first render after the commit, so its end commit carries its work and the next piece starts after it (until then its range runs open, over any piece started meanwhile). |
| `scripts/keep-current.mjs` | the plugin's hook: spawned detached at SessionStart, once in 24 h per repo; `currentLines` on each prompt | keeping current (PRD-RC-SECURITY-17): reads the repo's tracked `package-lock.json` (v2, v3) and `Cargo.lock` from git's index (a link is not read), sends only public packages (`resolved` on registry.npmjs.org; `source` on crates.io) as `{ name, version, ecosystem }` to OSV's querybatch (1000 a batch, 3 batches), reads up to 50 advisories for their CVE aliases and, only when one has a CVE, CISA's KEV catalog; one 60 s deadline, bodies capped. A match is one line on the next prompt (at most 5, then a count), in plain words for Claude to tell the user; a lockfile it cannot read gets a "not checked" line; the first read gives a one-time notice. Every field is held to a fixed shape when written and when shown. The URLs are constants; no argument or environment variable changes them |
| `scripts/attack.mjs`, `scripts/attack-net.mjs` | `/attack` (skills/attack); `boardLine` by `board-md.mjs`; `startLine`/`yesTo` by the hook's `attack-approve` | the attacker run (PRD-SEC-ATTACKER, rc-security 18), only on the owner's ask. `attack.mjs plan\|start <repo>`, `stop <run folder>`, `report <run folder> <file>`: the start line `` Run locally: `<command>` on port <n> `` from `docs/_house-rules.md`; off with `"attack": "off"` in `.harteburn/settings.json` or the account home's; `start` needs the owner's recorded yes and the claim `.git/harteburn/attack.claim` (stale after 35 min), adds a detached worktree at HEAD and runs the command in its own process group with PATH, a throwaway HOME, PORT and NODE_ENV=test only; deadline 30 min. `attack-net.mjs <run folder> <base64url request>`: only a run folder the claim names (`<state>/attack-runs/<sha12>-<ms>`, no link; anything else is refused and nothing is written), the run's own app port only (from `state.json`; none refuses), loopback only (127.0.0.0/8, ::1; `localhost` as 127.0.0.1; any other host name refused before any lookup, so no DNS leaves the machine), connects to the checked address, re-checks each redirect (at most 5), http/https only, body cut at 64 KB, at most 5 requests a second and 2000 a run, counted per hop under a lock, each request cut at the time left; every call logged to `requests.jsonl` as `{at, method, url, status | refused | error}` only (no headers or bodies, mode 0600). The start line must be printable ASCII; the worktree is added with no checkout, then checked out with every filter driver its config names switched off (an empty-named driver refuses the start); `stop` and `report` take only a run folder (`…/attack-runs/<sha12>-<ms>`, no link) and `stop` frees only its own run's claim. The report is held to `{findings:[{title,severity,request,evidence,test}]}` (50, 200/2000 chars, control characters stripped) |
| `scripts/prove-prompt.mjs` | the plugin, via `/prove` | builds the Prover's brief, `.git/harteburn/prove-<ts>.md`, and after a build its dispatch prompt `<brief>.prompt`. `--mode before\|after` (default after). `--base <ref>` sets the diff's base (default the merge-base with `origin/main`, else `HEAD~1`). Refuses a PRD with no walkthrough; before a build, steps that name no screen without `--no-screens "<why>"`; a first after-pass with neither or both of `--readers <file>` (one row per view that counts or shows a new outcome) and `--no-new-outcome "<why>"`, or, on a diff that touches a `PER_PIECE` path (`scripts/risk-paths.mjs`; a rename counts by both its paths; a path the project's own `## Security-domain paths` table names counts as one, by the table now or at the piece's base, so it too makes the after pass a guard sweep; so does a change to which paths that table names, a row taken out included), with no guard break logged in `mutations.jsonl` for its code without `--no-guards "<why>"`; `--role` on any other diff; lines removed from a loaded file without `--removed <ledger>`; a `--ruling <file>` (the Architect's design) with no "Stored values changed:" line, or a stored value with no "Readers:" line. Before a build, when the repo's `docs/_house-rules.md` holds the client-deletes rule (a ⛔ line naming both "delete" and "merge", or one carrying the marker `harteburn:client-deletes`), the brief quotes it and asks the Prover for one `Deletes and merges:` line per written record, or `Deletes and merges: none written: <why>` (retro 2026-12-17, Change 2; the board does not check the report). `--steps <a-b>` keeps only those steps, `--role builds\|reads` marks a swarm member, `--list-steps` counts the steps. Every brief says its `Round:`; `--repass <earlier brief> --verdict <file>` makes the next round, carrying that verdict and diffing only from the commit it tested (it refuses `--base`); round 3 is refused (exit 3) without `--lead-ruling <file>` |
| `scripts/prover-dispatch.mjs` | the plugin and standalone exports, via `prove-prompt.mjs` | formats the Prover's after-build dispatch prompt with the brief path, base and head commits, optional step range and changed-file hashes. Re-exported by `board-security.mjs` for compatibility. |
| `scripts/piece-pack.mjs` | the plugin, via `/prove` | `<prd> --steps <a-b> [--base <ref>] [--ready <file>]... [--max-kb <n>]`: one pack per piece (the brief, those steps, the Ready ruling, a diff stat), refused over 120 KB; every role prompt of the piece names only it and the files to cite |
| `scripts/done-evidence.mjs` | the plugin, via `/done` | `init <board.json> <evidence.md>` writes one `## D<n>` section per Done line, with one bullet per part of a line that has several (split at `;` and `, and`; 0.28.13); `check` exits 1 naming each line or part with no evidence, before Product is dispatched |
| `scripts/export.mjs` | anywhere, `node` only | writes HarteBurn into other tools' files (`tools`, `cursor`, `copilot`, `codex`, `gemini`, `agents-md`) or a claude.ai Project kit (`project`); `--check` names stale output. See [Other tools](other-tools.md), [Projects](projects.md) |
| `scripts/login.mjs` | the plugin, by hand | `node scripts/login.mjs --key sy_…` stores a harteburn license in `~/.claude/harteburn` (the account's home, never `HOME` or a home variable, which a repo's settings could set; `--home <absolute>` is for tests) and checks it at the address typed with `--url` (default `https://harteburn.ngentix.ai`; https only, plain http only to localhost, 127.0.0.1 or [::1]), stored as `url`; no environment variable sets it. Run with no `--key` to re-check the saved key. `--sync-here`, run inside a repo, turns that repo's board and ledger sync on (off until then). A failed check still passes for 24 hours after the last good one, never for a Team write. A good check caches the rules bundle. Each check sends this machine's `device-id`. A refusal prints the service's reason, such as "that is the owner key: log in with the seat key (docs/roles.md#team-seats)", "this key is on too many devices (docs/roles.md#team-seats)" or "update HarteBurn: this version sends no device id (docs/roles.md#team-seats)" |
| `scripts/risk-paths.mjs` | the plugin, imported by `board-security.mjs`, `publish.mjs` and `prove-prompt.mjs`; copied by the Codex export | two named-path lists. `NO_CODE` is an allow-list: retros, review notes, specs and `CHANGELOG.md`, Markdown only; a file someone loads (a `CLAUDE.md`, the retro template, anything in a dot folder) is never on it, and neither is a path the project's own security table names (a `**` row names none). A Security verdict, and the full test pass, still stand while every commit since touches only `NO_CODE` paths. Each commit is judged alone, a rename by its old and new path; a symlink, or a code change a later commit takes back, ends it. `PER_PIECE` names what always needs a Security review on its own piece: the Done lock's scripts, publishing, hooks, seats, login, the service, the attack tools, Security's charter, and the script and charter that decide which after pass a change gets; it also decides, with the project's own Security-domain table, whether the Prover's after pass is a guard sweep |
| `scripts/suite.mjs` | the private repo, by hand | runs the full test suite on the committed tree (refuses uncommitted files) and records the pass in `<git dir>/harteburn/suite.json`; `publish.mjs` refuses a tree with no pass (0.28.13), unless only no-code commits (`scripts/risk-paths.mjs`) came after one that passed |
| `scripts/publish.mjs` | the private repo, by hand | `--out <dir> [--check]`: builds the public tree from the allow-list of HEAD as one commit in `<dir>`, never pushing; `--check` writes nothing and prints every refusal (exit 1 on any) |
| `scripts/layers.mjs` | the plugin, via `/retro` | `--route "<where>"` prints `core`, `project` or `user`. `--place <file>` writes the Change to that layer. A core Change is an override on this machine |
| `scripts/redact.mjs` | the plugin, via `/retro` | prints Problem, Cause, Change and How we'll know, and every identifier it stripped. It does not send |
| `scripts/phone.mjs` | the plugin, by hand | `change <file> --yes` sends the redacted Change. Without `--yes`, or without a license file, it sends nothing |
| `scripts/rules-fetch.mjs` | the plugin, at session start when a license file exists | caches the rules bundle and the newest version. The session hook only reads the cache and, when the cached version is newer, adds one line |

## Files HarteBurn writes in a repo

**Names (0.25.0).** `scripts/paths.mjs` owns every path and name: the repo folder `.harteburn/`, the state folder `<git common dir>/harteburn/`, the home `$HARTEBURN_HOME` (else `~/.claude/harteburn`), the variables `HARTEBURN_*` and the role prefix `harteburn:`. A repo set up before 0.25.0 keeps every record: the first read of each folder (any script, the session-start hook) moves the old folders to the new names as they are, byte for byte, and the hook prints one `HarteBurn: moved <old> → <new>` line per folder; when both names exist nothing moves, and the one thing that merges is the ledger: each `ledger.jsonl` row of the old state folder the new one lacks is appended once, in order, the old folder left as it is, and the hook prints `HarteBurn: merged <n> ledger rows from <old> → <new>` with the skipped folder (0.28.11); a symbolic link is never followed or moved. The old variables and the old role prefix in old ledger rows are still read; `paths.mjs` (`LEGACY`) is the one file that spells the old names. A product's tracked `.harteburn/board.url` moves with the folder, so its next commit records the rename; its `.gitignore` lines naming the old folder are rewritten to `.harteburn/…` in the same move, so the board and handoff files stay ignored. The template `templates/scripts/brief-stamp.mjs` reads only `HARTEBURN_PAGES_RANGE`: a product that copies the new template renames that variable in its CI at the same time.

| Path | Committed | Written by | Retention |
|---|---|---|---|
| `docs/_house-rules.md` | yes | people | kept (git) |
| `docs/architecture/BRIEF.md`, `BRIEF-coverage.md` | yes | the compiler, the stamp | kept (git) |
| `docs/architecture/BRIEF-questions.md` | yes | people | kept (git) |
| `docs/reviews/<id>-<date>-*.md` | yes | `/prd-panel` | kept (git) |
| `<git dir>/hooks/pre-push`, `pre-push.local`, `<git dir>/harteburn/plugin-root` | no | before 0.27.0, the push gate's install | removed by `prepush-remove` at the next session (the repo's own `pre-push.local` back in its place) |
| `.harteburn/board.json`, `board.md`, `board.ok.json`, `board.url` | `board.url` only | the Tech Lead writes `board.json` (the record; its keys in `scripts/board-schema.mjs`); `board-md.mjs` renders `board.md`, moves finished items out, and copies an accepted record to `board.ok.json`, the only file the live page is fed (a refused one never reaches it) | kept, overwritten at the next `/frame` |
| `.git/harteburn/log-<id>.jsonl` | never | `board-md.mjs`: each finished work item, once, as `{ts, id, beat, state, text, note, kind, regression}` (`ts: null, migrated: true` for items finished before the log); read by `/retro` | kept (`log-*.jsonl`) |
| `.git/harteburn/ledger.jsonl` | never | the ledger hook | kept (`ledger.jsonl`) |
| `.git/harteburn/stamps-<id>.json`, `open-record.json` | never | `board-md.mjs`: the board's stamps (each piece's start and end commit and time, the commit its range starts from, and the hashes of the files Claude Code and git load that git ignores, and of ignored files the security table matches (except `.harteburn/` and `node_modules/`) (`opened_local`, `from_local`, `end_local`), the Security verdicts it saw, its copies of Security verdicts and owner clicks (`verdicts`, `clicks`, 0.29.0) and the lost-review markers (`copies_since`, `seen_runs`, `lost_before`, `lost_counted`), and the commit HEAD was at when the board first saw the record), and this tree's open record | kept (`stamps-*.json`, `open-record.json`) |
| `.git/harteburn/rounds.jsonl`, `ci-releases.jsonl`, `legs.jsonl` | never | the Prover's round chain, the gate's released versions, a run's measured legs | kept |
| `.git/harteburn/prove-<ts>.md`, `prove-<ts>.md.prompt` | never | `/prove`: the Prover's brief, and after a build its whole dispatch prompt (the commits and each changed file's hash) | scratch: proposed for removal once its objective is past |
| `.harteburn/settings.json` | your choice | people: `{"mode": "bookends"}` turns on bookends mode (below); any other value, or no file, is full mode | kept |
| `.harteburn/handoff.md`, `handoff.loaded.md` | no (ignored) | `/handoff` writes `handoff.md`; the next session's `handoff` hook loads it once and renames it `handoff.loaded.md` | overwritten at the next handoff |
| `~/.claude/harteburn/held-repos` | never (outside every repo) | before 0.27.0, the push gate's install: one line per repo it was installed in | read only from the account home; each repo's line goes as `prepush-remove` cleans it, and the file when empty. 0.26.x wrote it under `$CLAUDE_CONFIG_DIR/harteburn/` when that was set: that copy is never read, so remove it by hand (each of its repos is still cleaned when a session starts there) |
| `~/.claude/harteburn/device-id` | never (outside every repo) | `scripts/login.mjs`: this machine's id, sent with each license check (3 devices per key in 60 minutes) | kept, mode 0600 |
| `.git/harteburn/mutations.jsonl` | never | the builder, on a `PER_PIECE` diff, one line per guard it broke (`guard`, `file`, `break`, `test`, `result`); `/prove` moves it aside after a proven verdict | scratch: proposed for removal once its objective is past |
| `.git/harteburn/prover-wt/` | never | the Prover: its warm worktree, created once and reused (never `cargo clean` it) | kept: never proposed, its build folder never touched |
| `.git/harteburn/steward.last`, `steward.jsonl` | never | `scripts/steward.mjs --stamp`: the latest sweep's result (`at`, `free_gb` in decimal GB as `df -H`, `proposed_bytes`, `proposed`, `listed`, `removed_bytes`: free space the repo's own script freed, approximate; `repo_script`, `trim_attempted`), and every sweep's, one line each | kept (`steward.last`, `steward.jsonl`) |
| `.git/harteburn/steward-ask.json`, `.git/harteburn/steward-always.json` | never | `scripts/steward.mjs`: what is asked (each kind's count, bytes, a sample) and declined; the owner's "always here" answers | kept |
| `~/.claude/harteburn/steward-always.json` | never (outside every repo) | `scripts/steward.mjs --answer <kind> always-everywhere`: the owner's answers for every repo (a home variable moves it) | kept |
| `~/.claude/harteburn/harteburn.json` | never (outside every repo) | `scripts/login.mjs`: the license key, its address, the last good check (`grace_until`), `tier`, `org_id`, on Team the `person` and the signed `seats`, and the repos with sync on (nothing moves it) | kept, mode 0600 |
| `~/.claude/harteburn/changes.json` | never (outside every repo) | `scripts/layers.mjs`: user-layer Changes (a home variable moves it) | kept |
| `~/.claude/harteburn/overrides.json` | never (outside every repo) | `scripts/layers.mjs`: a core Change built on this machine until it is submitted | kept |
| `.git/harteburn/security.last`, `security-current.json`, `security-shown` | never | `scripts/keep-current.mjs`: the hook stamps `security.last` and starts the daily advisory read at SessionStart (once in 24 h); the read writes its result whole (`at`, `files`, `packages`, `not_asked`, `partial`, `match_count`, `matches`, `unread`), or nothing when offline; `security-shown` holds the `at` last shown, so each read's lines show once, and `noticed`: no read starts in a repo until its one-time notice has been shown. Off: `"keep_current": "off"` in `.harteburn/settings.json` or `~/.claude/harteburn/settings.json` | kept |
| `.git/harteburn/attack-approved.json`, `attack.claim`, `attack-runs/<sha12>-<ms>/` (`state.json`, `requests.jsonl`, `wt/`, `home/`), `attack-<head>.json` | never | `scripts/attack.mjs`: the owner's yes (the start command's sha256); the one-run claim; each run's folder (its worktree and HOME removed by `stop`); each kept report, read by the board's `Attacker:` line | kept |
| `~/.claude/harteburn/rules.json` | never (outside every repo) | `scripts/rules-fetch.mjs`: cached rules and the newest version (nothing moves it) | kept |
| `.harteburn/changes.json` | the repo | `scripts/layers.mjs`: project-layer Changes | kept |
| `.git/harteburn/brief-score.json`, `ide-board-opened` | never | `/brief score`; the board preview hook | kept |
| any other file under `.git/harteburn/` | never | each is named by the script or skill that writes it (a session's kept tree in the hook, verdicts and rulings in `/prove`, notes and walkthroughs) | scratch: proposed for removal once its objective is past (newer than the oldest open record: kept) |
| any other worktree under `.git/harteburn/` | never | a builder or a role, for one objective | proposed for removal once its objective is past; listed, never removed, while it has uncommitted or unpushed work |
| any other directory under `.git/harteburn/` | never | a role's scratch | proposed for removal once its objective is past |
| a symbolic link under `.git/harteburn/` | never | a person or a role | listed, never followed or removed (it may point at another repo) |

**Other repos (security review, 2026-10-28):** the steward sweeps another repo an objective changed only when it has its own `.git/harteburn` folder, and there it runs none of that repo's code: never its `scripts/disk-sweep.sh`, never `git status` (a filter driver would run), so its worktrees are listed "other repo: not checked", not proposed; its loose scratch is proposed as usual. Every git command the steward runs carries `core.fsmonitor=false` and `core.hooksPath=/dev/null`. Every git command the board's security check runs carries the same two settings and turns off every filter driver the repo's config names; a filtered file on the table (Git LFS) then reads as changed, so it refuses.

The steward asks before it removes anything. `scripts/retention.mjs` holds the kept names (`KEEP`) and sorts every other entry (`classify`); this table shows the same list.

## The steward

After every Prover pass and before every gate, the steward sweeps each repo HarteBurn works in (and each repo the objective changed) and records the result in `.git/harteburn/steward.last` and `steward.jsonl`: free space (`free_gb`, as `df -H`), what it proposes, what it removed (`removed_bytes`, its own removals only) and, under 40 GB, the repo's own trim (`trim_attempted`, `script_freed_approx`).

**It removes nothing without your answer.** What is past its objective is grouped by kind: `scratch` (old scratch files), `dir` (old scratch folders), `worktree` (old worktrees HarteBurn made), `build` (a Rust repo's build output, only under 40 GB). The per-prompt reminder names each kind with its count, size and examples, and asks:

- **yes**: remove these now; ask again next time.
- **no**: keep them; not asked again until a new one of that kind appears.
- **always here**: remove now, and at every sweep in this repo without asking.
- **always in every repo**: the same in every repo on this machine (`~/.claude/harteburn/steward-always.json`).

When a sweep removes something under always, the reminder says "Steward removed under always: <kind> (always in this repo / every repo) <size>". Say **ask again: <kind>** to take it off always (wherever it was set) and be asked again. Never removed, whatever the answer: kept files, the warm Prover worktree, a link, a worktree with uncommitted or unpushed work.

## Where releases are announced

Each HarteBurn version that reaches `main` is announced in the **#dev** Slack channel: a push that bumps the version (`.claude-plugin/plugin.json`) runs `.github/workflows/release-notes.yml`, which posts the `CHANGELOG.md` notes. The workflow is published with the plugin, so it runs in both repos. In the private development repo each version posts once, "HarteBurn 0.x.y built (not yet public)", with no update line, because nobody can install it yet. In the public repo (Ngentix/harteburn) a publish posts once, "HarteBurn 0.x.y published", with every version since the last publish (newest first) and how to update (`claude plugin update harteburn@ngentix`, then reload). A push that changes no version posts nothing. The webhook is each repo's secret `CI_SLACK_WEBHOOK`; a refused post shows in the run's log only. `node scripts/release-notes.mjs <version> --dry-run` prints the private post; add `--public` for the public one.

## What a fresh session shows

A new session (and `/clear`) shows **HarteBurn <version> on (full mode)** (or `bookends mode`), from the session hook's `systemMessage`, with the version read from `.claude-plugin/plugin.json`; the first reply opens with the same "HarteBurn <version> on". A resumed or compacted session shows nothing new. If `plugin.json` cannot be read, the line says "HarteBurn on" and the session carries on.

**Bookends mode.** A repo whose `.harteburn/settings.json` is `{"mode": "bookends"}` runs roles only at a piece's start and end: the session hook adds `bookends.md` to the way of working, the per-prompt reminder uses its bookends line, and the session line says `bookends mode`. Any other value, an unreadable file or none is full mode. Change it, then start a new session.

## The board, first time (`/frame` step 1)

When the repo has no `.harteburn/board.url`, `/frame` creates the live checklist page once:

- copy the plugin's `templates/board/board.html` to your scratchpad;
- publish it with `capabilities: {db: {}}`, `icon: "checklist"` and `pin: true`;
- write its URL to `.harteburn/board.url` in the repo and commit it, so every user and session
  finds it;
- add `.harteburn/board.json`, `.harteburn/board.ok.json`, `.harteburn/board.md` and `.harteburn/handoff*.md` to `.gitignore`
  (local files);
- in `.vscode/settings.json`, map `"workbench.editorAssociations": {"**/.harteburn/board.md":
  "vscode.markdown.preview.editor"}`, so the board opens as a live preview in VS Code (the
  session hook opens it at every start).

**A code piece needs its Prover run before the build** (records opened from 2026-12-08). The board refuses a done
piece that changed code unless `runs` has a Prover run, dispatched before the piece ended, whose purpose starts
"Before" and names the piece ("Before: piece 3", "Before: pieces 3 and 4"). To go without, the owner's dated call
goes on the piece, which shows it: `"prover_before": "skipped: <owner, YYYY-MM-DD>"`. Every changed file counts as
code (SVG too) except prose (`.md`, `.markdown`, `.txt`, `.rst`, `.adoc`), `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`,
`.ico`, `.pdf`, `LICENSE`, `NOTICE`, `.gitignore` and `.harteburn/`; `requirements*.txt` and `CMakeLists.txt` are
code. A piece's files are its commits; while no later piece has started after it ended, also later commits and
uncommitted or untracked files, until the record closes. Files git ignores don't count. A folder with no git, or no commit yet, is not held.

What the board refuses, each with its reason, is in `normalize()`, `refusals()` and `applyStamps()`
in `scripts/board-schema.mjs`, and `openRecordPointer()` and the unreadable or untitled record in
`scripts/board-md.mjs`. The board keeps its own stamps (N, each piece's start and finish, the opened
date): for these it never trusts a value an ordinary edit can change; a deliberate edit is shown,
not stopped. A new objective takes a new `id`, after the last one is closed. Each run's identity is
`ledgerId` in `scripts/board-schema.mjs`. The board shows an unpriced scope entry as unpriced.

`/frame` republishes the page on every objective because the page holds no data, its db does, so a
page from an older plugin shows the record's keys. A record's `log_count: 0` marks it born with the
log, so an item finished before its first render keeps its time. The board shows the Done checklist
first, open lines first, then Yours, the beats (time used against the timebox, `← here`) and the open
work.

## Limits

| Limit | Value | Why |
|---|---|---|
| Brief size | 48,000 characters | five hook strings under Claude Code's 10,000-character cap |
| Way of working | the limit `tests/plugin.test.mjs` holds (the ethos plus the board line) | it rides every session |
| Session cost | about 4,400 input tokens | measured on Connector Cloud; cached after the first turn |
| PRD panel | about 250,000 tokens, about 5 minutes | the first run, on FEA-CC-426 |
| Surfaces | terminal, desktop Code tab, VS Code, JetBrains, Agent SDK | not plain claude.ai chat; the web only through managed settings |
| A newly installed or updated plugin | loads in new sessions | restart, or `/reload-plugins` |
| Session files the board hashes | 200 files, 1 MB each | every ignored file a security-table row covers counts, except `.harteburn/` and the top `node_modules/`; an installed nested package folder (`service/node_modules/`, found 2026-10-30) refuses every render until it is removed or the table narrows |

**Recording a run by hand.** `node <plugin>/hooks/harteburn-hook.mjs ledger-stop --manual <role> "<purpose>" <tokens> <ms> [--model <m>]` waits on stdin while stdin is open and not a terminal: run it with `</dev/null` from a script or an agent shell (found 2026-10-30). A Security verdict counts for the board only from a Claude Code transcript (a dispatch row joined to its stop row); a run recorded by hand is counted as a run, never as the verdict.

## Word budgets and the tidy pass

Every file a run loads (`agents/*.md`, `skills/*/SKILL.md`, `ethos.md`, `bookends.md`) has a word budget in `budgets.json`; `node scripts/budgets.mjs` prints each count against it, and `tests/budgets.test.mjs` is red when a file is over. The first answer is a trim; when an addition is worth its words, record a raise: `{"date": "YYYY-MM-DD", "words": N, "why": "…", "approved": "<owner>"}`. A rule's story (where it came from, the numbers that justified it) lives in `docs/history.md`, never in the loaded file. `/retro` step 10 runs the tidy pass when a budget trips or every 3rd retro.

## Release cadence

Each project picks one, as a line in its house rules: `Release cadence: train 3h` (the default),
`per slice`, `one release per objective`, or `bundle`. `/frame` asks once if the line is missing.

- **Train** (default): a production fix or a quick win leaves at once. Otherwise nothing proven
  waits longer than the limit (default 3 h): when the oldest proven slice reaches it, the train
  leaves with everything proven at that moment, and unfinished work never holds it. About 3 trains
  a day at most. While the gate runs, the Tech Lead does non-code work (PRD, docs, the next plan).
- **Per slice**: each proven slice releases alone. Fastest to production, most release waits.
- **One release per objective**: each piece is proven, reviewed and pushed on its own; the proven
  pieces go out together as one version at Gates.
- **Bundle**: release when the owner says. Every hold is priced ("holds <fix> back ~N h").

Why (Connector Cloud, 2026-10-16): a proven fix waited ~9 h for a bundle to save one release, about
10 minutes of gate and $0.30 of Actions. A train would have shipped it 8.5 h sooner for 2 extra
releases (~20 min, ~$0.60).

## Changing HarteBurn

The test for where a change belongs: **would it be true in every product?** If yes, it goes here. If it's one product's rule, it goes in that repo's house rules or architecture pages.

This repository is the release. A version published here is what `claude plugin update harteburn@ngentix` installs. Development and the tests stay in the private repo. To try a checkout of this release without installing: `claude --plugin-dir ~/ngentix/harteburn`.

Two traps, found 2026-11-01:
- **A directory marketplace runs hook code from the folder it points at, live.** Sessions took the hook list from the cached install and each hook's code from the clone, so an uncommitted edit ran in every session at once. Point the `ngentix` marketplace at a clean checkout that moves only on a release (for example `git worktree add a separate clean release checkout origin/main`), never at the clone you edit.
- **Mutate guards in a worktree, never in the clone the marketplace runs.** A mutation script that rewrites `hooks/harteburn-hook.mjs` in place puts the broken guard live for every session until it is restored.

## Repository layout

```
.claude-plugin/plugin.json        the plugin: name, version
.claude-plugin/marketplace.json   this repo as the "ngentix" marketplace
ethos.md                          the way of working, put into every session
hooks/hooks.json                  the hook entries
hooks/harteburn-hook.mjs            the one hook script
agents/*.md                       the role charters
skills/{brief,done,frame,handoff,prd-panel,prove,retro}/   the commands
scripts/                          the seat check, the board, the steward,
                                  the Prover's brief builder, the scorer, login, the export, publish
templates/scripts/                what each product repo copies
docs/                             this documentation
```
