#!/usr/bin/env node
// HarteBurn hook entry point. One script, one mode per hook entry:
//   ethos           SessionStart  -> the HarteBurn way of working, as context
//   brief-session N of M   SessionStart  -> part N of this repo's docs/architecture/BRIEF.md, as context
//   brief-subagent N of M  SubagentStart -> the same part, into every subagent
//   (a brief over one context string's room is sent in up to MAX_PARTS parts, one hook entry each;
//   M is how many entries hooks.json registers. A bare N is a session that read hooks.json before
//   0.13.0, which registered two: its part 2 carries the rest, never dropped silently)
//   reminder        UserPromptSubmit -> one line: name convened/excused roles (bookends: roles at a piece's ends only)
//   ledger          PostToolUse(Agent) -> append the dispatch to <git dir>/harteburn/ledger.jsonl
//   ledger-stop     SubagentStop -> append the run's end, minutes and tokens (from its transcript)
//   ledger-stop --manual <role> <purpose> <tokens> <ms> [--model <m>]
//                   by hand, where the hooks don't run (retro 2026-10-28, ch ratified Change 1): one run row
//   (ethos also appends a `session` row: the proof, for the board, that this session's hooks are live)
//   session-clear   PostToolUse(ExitWorktree) -> forget the worktree this session kept (sessionTree)
//   steward prover  PostToolUse(Agent), SubagentStop -> after a Prover pass, the repo's disk steward
//                   (`scripts/disk-sweep.sh --steward`), in the background
//   steward gate    PreToolUse(Bash) -> before a command running verify.sh, the same, waited for (120 s)
//   push, prepush-install  the push gate's modes, removed in 0.27.0 (jg 2026-11-05): no-ops, for a
//                   session whose hooks.json was read before
//   design          PostToolUse(Edit|Write|NotebookEdit) -> a design or PRD written: a `design` row + the rule
//   release-tag     PreToolUse(Bash) -> a command that creates or pushes a release tag (vX.Y.Z) is refused
//                   while the open record breaks "Done lines follow releases" (retro 2026-12-17, Change 1)
//   no-verify       PreToolUse(Bash) -> a git push that skips the pre-push checks is refused
//   design-ask      PreToolUse(AskUserQuestion) -> refused while this session's design has no reviewer run
//                   after it (jg ratified 2026-11-29)
//   attack-guard    PreToolUse(Bash) -> the attacker agent (harteburn:attacker) may run only the request script
//                   (scripts/attack-net.mjs) in its one fixed form; any other command it tries is refused (piece 18)
//   attack-approve  PostToolUse(AskUserQuestion) -> the owner's Yes to /attack's "Start command" question records
//                   the start command's hash; never an agent's own answer (piece 18)
//   prepush-remove  SessionStart -> takes out the old pre-push shim, its pointer and the held-repos line
//   pre-push <hook> <remote> <url>  run by an old shim, inside git (0.27.x): no check; the repo's own
//                   pre-push.local, whose exit is the push's
//
// Rules: never fail a session. Every path exits 0; any error means "add nothing", except pre-push,
// run by git, which passes the repo's own hook's exit on.
// Each string stays under Claude Code's 10,000-character context cap (above it the
// harness silently swaps the text for a file path), so oversize input is cut here,
// loudly, instead of there, silently.

import { readFileSync, existsSync, mkdirSync, appendFileSync, renameSync, statSync, lstatSync, openSync, readSync, closeSync, accessSync, writeFileSync, constants, realpathSync, rmSync, utimesSync, statfsSync } from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { GIT, gitEnv } from "../scripts/git-safe.mjs";
import { SAFE_ARGS, protocolResetEnv, GIT_TIMEOUT_MS, commitStatus, emptyTreeId } from "../scripts/git-safe.mjs";
import { createHash, randomBytes } from "node:crypto";
import { join, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { reminderLines } from "../scripts/steward.mjs";
import { currentLines, keepCurrentOff } from "../scripts/keep-current.mjs";
import { behindNotice } from "../scripts/rules-fetch.mjs";
import { modelPinNoticeAt } from "../scripts/model-pin.mjs";
import { BOARD_DIR, boardDir, env, homeDir, isRole, migrate, readBoardFile, readNoFollow, roleOf, stateDir, STATE_DIR } from "../scripts/paths.mjs";
import { licenseHome, licensePath, readLicense } from "../scripts/login.mjs";
import { SEAT_PUBLIC_KEY, actorSeats, goForm } from "../scripts/seats.mjs";
import { releaseRefusals, isReleaseTag } from "../scripts/board-schema.mjs";

export const CAP = 10000;
// Brief parts hooks.json sends, to sessions and agents alike (jg 2026-10-19: two parts → three;
// 2026-10-30: four, when a project's brief outgrew three; 2026-11-06: five, when a project's
// brief reached 37,998 of 38,000).
export const MAX_PARTS = 5;
// The parts a session sends when its hook entries name no count: hooks.json before 0.13.0. A running
// session reads hooks.json once, at its start, but runs this script as it is now (the Prover, 2026-10-19).
export const OLD_CONFIG_PARTS = 2;
export const BRIEF_PATH = "docs/architecture/BRIEF.md";
/** Where a Security prompt's list of local files begins (board-security.mjs securityPrompt). */
export const LOCAL_FILES_HEAD = "\n\nAlso judge these files, which git does not show but Claude Code or git loads, changed in this piece: read each from disk (its sha256 follows the path; \"removed\" means it is gone):";
const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = process.env.CLAUDE_PLUGIN_ROOT || join(HERE, "..");

function readStdin() {
  try {
    const raw = readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// A repo's config never runs code from a hook (security review, 2026-10-28): no fsmonitor, no hooks.
/** Appends one row to <git dir>/harteburn/ledger.jsonl of `tree`; "" tree or no git dir: nothing. */
function appendLedger(tree, row) {
  if (!tree) return false;
  let gitDir = git(tree, ["rev-parse", "--git-common-dir"]);
  if (!gitDir) return false;
  if (!isAbsolute(gitDir)) gitDir = join(tree, gitDir);
  const dir = stateDir(gitDir);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "ledger.jsonl"), JSON.stringify(row) + "\n");
  return true;
}

/** A manual run row: `ledger-stop --manual <role> <purpose> <tokens> <ms> [--model <m>]`. */
export function manualRunRow(args, now = new Date()) {
  const rest = [...args];
  let model = "inherit";
  const mi = rest.indexOf("--model");
  if (mi >= 0) { model = rest[mi + 1] || "inherit"; rest.splice(mi, 2); }
  const [role, purpose, tokens, ms] = rest;
  if (!role || !purpose) return null;
  const t = Number(tokens), m = Number(ms);
  return {
    id: `manual-${randomBytes(6).toString("hex")}`,
    ts: now.toISOString(),
    session: "manual",
    role,
    description: purpose,
    model,
    manual: true,
    ...(Number.isFinite(t) && t > 0 && { tokens: Math.round(t) }),
    ...(Number.isFinite(m) && m > 0 && { minutes: Math.round(m / 6000) / 10 }),
  };
}

const resetCache = new Map();
function git(cwd, args) {
  try {
    // No network, ever: a read-only query in a planted repo (a promisor remote, a missing object) would
    // otherwise lazily fetch and run that repo's core.sshCommand (Security F5, 2026-11-12). GIT_NO_LAZY_FETCH
    // is board-security.mjs's guard; SAFE_ARGS (every transport named, since a repo's protocol.<name>.allow
    // beats protocol.allow) also covers a git older than 2.44.
    // A repo's own protocol.<custom>.allow goes back to never too (automated review of 6c19ea8); a config
    // git cannot read, or a git that ignores the reset, throws here and the hook stays silent.
    // A failed reset is remembered as null, so a repo that stalls git (a FIFO include, Security F2) costs
    // one timeout, not one per call.
    if (!resetCache.has(cwd)) {
      resetCache.set(cwd, null);
      resetCache.set(cwd, protocolResetEnv(cwd, process.env));
    }
    const env = resetCache.get(cwd);
    if (!env) return "";
    return execFileSync(GIT, [...SAFE_ARGS, ...args], { cwd, env: { ...gitEnv(env), GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: GIT_TIMEOUT_MS }).trim();
  } catch {
    return "";
  }
}

export function repoRoot(cwd) {
  return git(cwd, ["rev-parse", "--show-toplevel"]) || "";
}

/** The model a HarteBurn role's charter names (`model:` in agents/<role>.md), or "". */
export function agentModel(subagentType) {
  const m = roleOf(subagentType) ? [null, roleOf(subagentType)] : null;
  if (!m) return "";
  try {
    const head = readFileSync(join(PLUGIN_ROOT, "agents", m[1] + ".md"), "utf8").split("---")[1] || "";
    return (/^model:\s*(\S+)/m.exec(head) || [])[1] || "";
  } catch {
    return "";
  }
}

/** The conversation's current context size: the newest assistant turn's input + cache tokens, read
 * from the transcript's tail. 0 when unknown (never an error). */
/** Tokens and minutes from an Agent result, if it carries them; {} otherwise. */
export function agentUsage(resp) {
  const text = typeof resp === "string" ? resp : JSON.stringify(resp ?? "");
  const num = (re) => { const m = text.match(re); return m ? Number(m[1]) : null; };
  const tokens = num(/"?total_?[tT]okens"?\s*[:=]\s*(\d+)/) ?? num(/subagent_tokens:\s*(\d+)/);
  const ms = num(/"?total_?[dD]uration_?[mM]s"?\s*[:=]\s*(\d+)/) ?? num(/duration_ms:\s*(\d+)/);
  return { ...(tokens != null && { tokens }), ...(ms != null && { minutes: Math.round(ms / 6000) / 10 }) };
}

/** A finished subagent's own minutes and tokens, read from its transcript (one JSON object per line):
 * minutes from its first to its last timestamp. Retro 2026-10-23 (jg ratified Change 2): KIT-001's 81
 * role runs left no duration in the ledger, because a background run's usage arrives after the dispatch row.
 * Tokens as the task notification counts them (retro 2026-10-28, jg ratified Change 3): the final
 * reply's input + output + cache-creation + cache-read tokens, i.e. its whole context plus its output.
 * Within ~0.3% of 18 runs' notifications (2026-10-28; the notification also counts the hand-back's
 * result), not exactly; summing every reply re-counts the cached prompt once
 * per call (29 M against 258 k), and dropping the final cache read leaves only the last reply (~2 k). */
export function transcriptUsage(text) {
  let first = null, last = null, final = null;
  for (const line of String(text || "").split("\n")) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const t = Date.parse(o.timestamp ?? "");
    if (Number.isFinite(t)) { if (first == null || t < first) first = t; if (last == null || t > last) last = t; }
    if (o.message?.usage) final = o.message.usage;
  }
  const u = final || {};
  return {
    ...(first != null && last != null && { minutes: Math.round((last - first) / 6000) / 10 }),
    ...(final && { tokens: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) }),
  };
}

/** The subagent's id in an Agent call's result (`agentId`), so its SubagentStop row (`agent_id`) joins it. */
export function responseAgentId(resp) {
  if (resp && typeof resp === "object" && typeof resp.agentId === "string") return resp.agentId;
  const m = (typeof resp === "string" ? resp : JSON.stringify(resp ?? "")).match(/"?agentId"?\s*[:=]\s*"?([A-Za-z0-9_-]+)/);
  return m ? m[1] : "";
}

/** The dispatch (`tool_use_id`) of a subagent, from the `<agent>.meta.json` Claude Code writes beside
 * its transcript (`toolUseId`); "" when there is none. */
export function transcriptDispatch(transcriptPath) {
  try {
    return String(JSON.parse(readFileSync(String(transcriptPath).replace(/\.jsonl$/, ".meta.json"), "utf8")).toolUseId || "");
  } catch { return ""; }
}

/**
 * A subagent's final reply, from its transcript's tail (rc-security piece 3): the last assistant
 * line's SubagentHandback message, else its last text block. Every finished transcript ends in a
 * SubagentHandback call with no text block (checked 2026-10-28). `*` and leading `#` are stripped,
 * and a leading "Verdict…:" label, so the first line starts with the verdict word. "" when none.
 */
export function finalReply(transcriptPath, tailBytes = 262144) {
  let text = "";
  try {
    const fd = openSync(String(transcriptPath), "r");
    try {
      const size = statSync(String(transcriptPath)).size;
      const len = Math.min(size, tailBytes);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      text = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return "";
  }
  // The SubagentHandback message is what the caller got, so it is the reply even when the run wrote again
  // after it (its own background command ended and woke it: Security r1 and r3 on piece 14, 2026-11-06).
  // With no handback, the last text.
  let said = "";
  for (const row of text.split("\n").reverse()) {
    let o;
    try { o = JSON.parse(row); } catch { continue; }
    if (o?.message?.role !== "assistant" || !Array.isArray(o.message.content)) continue;
    const c = o.message.content;
    const back = c.find((b) => b?.type === "tool_use" && b.name === "SubagentHandback" && typeof b.input?.message === "string");
    if (back) { said = back.input.message; break; }
    said ||= [...c].reverse().find((b) => b?.type === "text" && String(b.text || "").trim())?.text || "";
  }
  if (!said) return "";
  return String(said).replace(/\*/g, "").split("\n").map((l) => l.replace(/^\s*#+\s*/, "")).join("\n").trim()
    .replace(/^verdict[^:\n]{0,40}:\s*/i, "");
}

/** The signed seats this license's person holds. Another person's seat on the file is left out.
 * The key is the pinned one, never the environment's (F2, Security on 4edfbd9..0558cd5). */
function licenseSeats(opts = {}) {
  let license = null;
  try { license = readLicense(opts.home || licenseHome()); } catch { license = null; }
  const publicKey = opts.publicKey ?? SEAT_PUBLIC_KEY;
  return actorSeats(license, publicKey).map(({ person, role, exp, sig }) => ({ person, role, exp, sig }));
}

// No typed line writes a row any more (PRD-RC-SECURITY-19, jg 2026-12-28/29): not "go piece <n>:", not
// "accept piece <n>: <finding>", not "test account <provider>: <account>". Each is a click (the Go, Accept and
// Test account questions below); typed accepts from before 2026-11-07 are still read (TYPED_UNTIL).

/**
 * The one question that unlocks a Security run the builder stopped (PRD-RC-SECURITY-11, jg 2026-11-04:
 * asked, never typed), with exactly these options; board-security.mjs reads the click from the transcript.
 */
// Every text in the dialog is fixed, so the builder writes none of what the owner reads (Security F2, Product on 9067d3a).
export const UNLOCK_HEADER = "Unlock";
export const UNLOCK_OPTIONS = ["Unlock", "Keep locked"];
export const UNLOCK_DESCRIPTIONS = ["Count the later review for this piece.", "The piece stays locked until you choose Unlock."];
export const unlockQuestion = (piece, run, board) =>
  `Security review ${run} on ${board} piece ${piece} was stopped by the builder before its verdict. A later full review of the same code says "holds". Unlock piece ${piece} so that review counts?`;
/**
 * The question that unlocks a stopped review from PRD-STOPPED-REVIEW on: what the stopped review wrote
 * (`said`, its text blocks) and the record review's first line (`answer`), both escaped, never cut.
 */
const unlockLead = (piece, run, board) => `Security review ${run} on ${board} piece ${piece} was stopped by the builder before its verdict.`;
export { unlockLead };
// Anything a dialog could hide, join or turn into a link shows as an escape: what is not printable ASCII,
// quotes, backslashes, Markdown's characters, runs of spaces, and the start of a URL.
const hex = (c) => `\\u{${c.codePointAt(0).toString(16)}}`;
export const dialogText = (t) => String(t)
  .replace(/:(?=\/\/)|(?<=www)\.|[^\x20-\x7e\n]|["\\`*_{}[\]<>#|~&@]/giu, hex)
  .replace(/ {2,}/g, (m) => `\\u{20 x${m.length}}`)
  .replace(/\n/g, "\\n");
export const recordQuestion = ({ piece, board, run, said = [], answer }) => [
  unlockLead(piece, run, board),
  said.length ? `It had written: "${dialogText(said.join("\n"))}"` : "It had written no sentences.",
  `A later full review of piece ${piece} says "holds".`,
  `A second Security run read everything the stopped review did. Its answer: "${dialogText(answer)}"`,
  `Unlock piece ${piece}?`,
].join("\n");
// Either question, by its first sentence: the row only points, and the board reads the whole question. An
// altered one is recorded too, so the owner's Keep locked on it counts (Security F10 on a193c05).
const UNLOCK_FORM = /^Security review (toolu_[A-Za-z0-9_]+) on [A-Za-z0-9._-]+ piece (\d+) was stopped by the builder before its verdict\./;

/**
 * The one question that accepts an open Security finding (PRD-RC-SECURITY-14, jg 2026-11-05: a click,
 * never a typed line). The finding is the board's own text, one line; header and options are fixed,
 * the header being the yes-option, as Unlock's.
 */
export const ACCEPT_HEADER = "Accept";
export const ACCEPT_OPTIONS = ["Accept", "Fix it first"];
export const ACCEPT_DESCRIPTIONS = ["Count this finding as an accepted risk, so the piece can be Done with it open.", "The piece stays refused until the finding is fixed and Security holds."];
export const acceptQuestion = (piece, board, finding) => `Security found this on ${board} piece ${piece}:\n${finding}\nAccept the risk?`;
// A finding holding any line break never matches, so no finding can carry a second question's tail.
export const ACCEPT_FORM = /^Security found this on ([A-Za-z0-9._-]+) piece (\d+):\n([^\n\r\u2028\u2029\u0085]+)\nAccept the risk\?$/;

/**
 * The one question that counts a piece whose Security reviews Claude Code's transcript cleanup took before
 * the board kept copies (PRD-RC-SECURITY-16 B, jg 2026-12-21), in plain words (PRD-RC-SECURITY-17a, jg
 * 2026-12-21 "Readable, build it"): every line fixed board text or a value the board holds, the builder's
 * piece text last and labelled (Security F1), no review id, the end commit beside the date (Security F2).
 * Header the yes-option, as Accept's.
 */
export const LOST_HEADER = "Count it";
export const LOST_OPTIONS = ["Count it", "Keep locked"];
export const LOST_DESCRIPTIONS = (piece) => [`Close piece ${piece} on the reviews done back then. If its code changes later, it is reviewed as usual.`, `Piece ${piece} stays locked until Security reviews it again in full.`];
export const lostLead = (piece, board) => `${board} piece ${piece} is locked because its Security reviews were lost.`;
// The first sentence before 0.29.0's plain question: a Keep locked on it still counts (Architect 2).
export const lostLeadOld = (piece, board) => `Security reviews on ${board} piece ${piece} were lost to Claude Code's transcript cleanup before the board kept copies.`;
export const LOST_CLEANUP = "Claude Code deletes old chat history after a while. It deleted this piece's Security reviews before the board began keeping its own copies.";
/**
 * Builder or finding text made safe for one line of a consent question (Security F3): backticks dropped, " as '
 * so no text closes its quoted label (Security F1 on f4e7f27..8f93187, reversing F3's "quotes stay"),
 * anything outside printable ASCII a "?", runs of spaces one, brackets parentheses, a URL start broken,
 * a review id "an earlier review" (the question names none: Prover on a0af7ce), cut at `max` code points with "…".
 */
export const plainText = (t, max = 160) => {
  const s = [...String(t ?? "").replace(/`/g, "").replace(/"/g, "'").replace(/toolu_[A-Za-z0-9_]*/g, "an earlier review")].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : "?")).join("")
    .replace(/ {2,}/g, " ").replace(/\[/g, "(").replace(/\]/g, ")").replace(/:\/\//g, ": //");
  return max && s.length > max ? `${s.slice(0, max)}…` : s;
};
const SEVERITIES = ["critical", "high", "medium", "low"];
/** A finding's severity (Security F4): its "(medium)" label first, else the first severity word it names
 * (Security F1 on a0af7ce: "a low-privilege ... (critical)" is critical); "" when it names none. */
export const severityOf = (t) => (/\((critical|high|medium|low)\)/i.exec(String(t ?? ""))?.[1] || /\b(critical|high|medium|low)\b/i.exec(String(t ?? ""))?.[1] || "").toLowerCase();
const rank = (t) => { const i = SEVERITIES.indexOf(severityOf(t)); return i < 0 ? SEVERITIES.length : i; };
const sevLabel = (t) => { const v = severityOf(t); return v ? v[0].toUpperCase() + v.slice(1) : "Not rated"; };
/** Findings worst first, stable within a level. */
export const worstFirst = (findings) => findings.map((f, i) => [f, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([f]) => f);
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** `D Mon YYYY` in UTC, or "an unrecorded date". */
export const dayOf = (iso) => { const d = new Date(Date.parse(String(iso ?? ""))); return Number.isNaN(d.getTime()) ? "an unrecorded date" : `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const n_ = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
export const lostQuestion = ({ piece, board, returned = 0, stopped = 0, findings = [], end = "", ended = "", text = "" }) => {
  const at = `${dayOf(ended)} (commit ${String(end).slice(0, 12)})`;
  const sorted = worstFirst(findings), k = sorted.length;
  const more = sorted.slice(3), counts = [...SEVERITIES, ""].map((v) => [v, more.filter((f) => severityOf(f) === v).length]).filter(([, c]) => c)
    .map(([v, c]) => `${c} ${v || "not rated"}`).join(", ");
  return [
    lostLead(piece, board),
    LOST_CLEANUP,
    `Finished ${at}. ${n_(returned, "review")} came back${stopped ? `, ${stopped} stopped before finishing` : ""}.`,
    ...(k ? [`Security raised ${n_(k, "problem")} at the time. Nothing shows which were later fixed:`,
      ...sorted.slice(0, 3).map((f) => ` - ${sevLabel(f)}: "${plainText(f)}"`),
      ...(more.length ? [`…and ${more.length} more (${counts}), listed in full under this question on the board.`] : [])]
      : ["The board has no problems stored from those reviews."]),
    `What the piece was, in its builder's words: "${plainText(text)}"`,
    `Count piece ${piece} as reviewed, as it stood on ${at}? Nobody will check its code again${k ? ", and these problems leave the board" : ""}.`,
  ].join("\n");
};
// By its first sentence, anchored, old or new: the row only points, and the board reads the whole question.
// The new one opens with the board's id, so a new-form row needs the id to be this repo's board, or the cleanup
// sentence after it: a bare prefixed id ("x" + board) names no board, and a Keep locked on this board's
// question with any later line altered is still recorded (security-guidance review on 185c19f).
export const LOST_FORM = /^(?:Security reviews on ([A-Za-z0-9._-]+) piece (\d+) were lost to Claude Code's transcript cleanup before the board kept copies\.|([A-Za-z0-9._-]+) piece (\d+) is locked because its Security reviews were lost\.)/;
const lostForm = (q, own) => { const m = LOST_FORM.exec(q); return m && (m[3] == null || m[3] === own || q.startsWith(`\n${LOST_CLEANUP}`, m[0].length)) ? m : null; };

/**
 * The one question that names a provider's test or sandbox account for a live write (retro 2026-11-15
 * a customer website's gated-updates, Change 1; jg 2026-11-16): a plain yes by a click, never a retyped
 * line. Header and options fixed, the header being the yes-option, as Accept's. A typed line no longer counts (PRD-RC-SECURITY-19).
 */
export const ACCOUNT_HEADER = "Test account";
export const ACCOUNT_OPTIONS = ["Test account", "Not a test account"];
export const ACCOUNT_DESCRIPTIONS = ["Live writes for this objective may go to this account.", "Live writes stay refused until you name a test or sandbox account."];
export const accountQuestion = (board, provider, account) => `For ${board}: is "${account}" a test or sandbox account for ${provider}, never a customer's or production account?`;
// The agent writes both names the owner reads (Security F2 on Change 1), so each is a plain name, never a
// sentence: the account one ASCII token, as real bucket, project and account ids are (no blank-looking
// U+3164 or U+2800, curly quote or combining mark: Security F2-r2), the provider a short name of letters,
// digits, spaces, "." and "-" ("Cloudflare R2").
export const ACCOUNT_NAME = /^[A-Za-z0-9._:@\/+=-]{1,100}$/;
export const PROVIDER_NAME = /^(?=.{1,40}$)[A-Za-z0-9](?:[A-Za-z0-9 .-]*[A-Za-z0-9])?$/;
export const ACCOUNT_FORM = /^For ([A-Za-z0-9._-]+): is "([A-Za-z0-9._:@\/+=-]{1,100})" a test or sandbox account for ((?=[^,]{1,40},)[A-Za-z0-9](?:[A-Za-z0-9 .-]*[A-Za-z0-9])?), never a customer's or production account\?$/u;

/**
 * One ledger row per unlock, accept, Count it, test account or Go question in an AskUserQuestion call (PostToolUse), with the
 * session's transcript and the call's id. The row only points: the board counts the click it finds there.
 * The mode keeps its name, `unlock`, though it records both (docs/triage.md).
 */
export function recordUnlocks(input, root, opts = {}) {
  const qs = Array.isArray(input?.tool_input?.questions) ? input.tool_input.questions : [];
  const asked = qs.map((q) => UNLOCK_FORM.exec(String(q?.question ?? ""))).filter(Boolean);
  const accepts = qs.map((q) => ACCEPT_FORM.exec(String(q?.question ?? ""))).filter(Boolean);
  const accounts = qs.map((q) => ACCOUNT_FORM.exec(String(q?.question ?? ""))).filter(Boolean);
  const own = qs.some((q) => LOST_FORM.test(String(q?.question ?? ""))) ? boardId(root).board : undefined;
  const losts = qs.map((q) => lostForm(String(q?.question ?? ""), own)).filter(Boolean);
  // The Go question (PRD-RC-SECURITY-19 part c): the board and piece it names, read by its first sentence.
  const gos = qs.map((q) => goForm(q?.question)).filter(Boolean);
  if ((!asked.length && !accepts.length && !accounts.length && !losts.length && !gos.length) || !root) return;
  let gitDir = git(root, ["rev-parse", "--git-common-dir"]);
  if (!gitDir) return;
  if (!isAbsolute(gitDir)) gitDir = join(root, gitDir);
  const dir = stateDir(gitDir);
  mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString();
  // The clicker's seats, as on an accept: on a Team only the security owner's click unlocks (Security F1 on ace613a).
  const seats = licenseSeats(opts);
  const point = { ts, session: input.session_id || "", transcript: String(input.transcript_path || ""), tool_use_id: String(input.tool_use_id || "") };
  appendFileSync(join(dir, "ledger.jsonl"), [
    ...asked.map((m) => ({ event: "unlock", id: randomBytes(6).toString("hex"), ...point, piece: Number(m[2]), run: m[1], ...(seats.length && { seats }), ...boardId(root) })),
    ...accepts.map((m) => ({ event: "accept", via: "dialog", id: randomBytes(6).toString("hex"), ...point, piece: Number(m[2]), ...(seats.length && { seats }), ...boardId(root) })),
    // The board named in the question, as an account's: the click counts only on that board's piece.
    ...losts.map((m) => ({ event: "lost", id: randomBytes(6).toString("hex"), ...point, piece: Number(m[2] ?? m[4]), ...(seats.length && { seats }), board: m[1] ?? m[3] })),
    // The board named in the question, not the repo's current one: a row for another board names nothing there.
    ...accounts.map((m) => ({ event: "account", via: "dialog", id: randomBytes(6).toString("hex"), ...point, board: m[1], provider: m[3], account: m[2] })),
    // Seats always written, [] off a Team license: the row says whose machine the click came from.
    // A Slices click is the whole record's (PRD-RC-FASTER-1): stored as kind "slices", with no piece number.
    ...gos.map((f) => ({ event: "go", via: "dialog", id: randomBytes(6).toString("hex"), ...point, ...(f.kind === "slices" ? { kind: "slices" } : { piece: f.piece }), board: f.board, seats })),
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");
}

// The (b) refusals: the builder's screen, Product's words (PRD-RC-SECURITY-19); neither says "type" a go.
const SECURITY_NOT_COMMIT = (id) => `Security review not started: ${id} is not a commit in this repo. Paste the prompt the board printed, and never type a commit id.`;
const SECURITY_GIT_ERROR = (id) => `Security review not started: git could not check ${id} in this repo. Fix git, then paste the prompt the board printed.`;
// A flag spelled with any dash, ASCII or a lookalike, so a lookalike cannot hide a flag from the board's own
// regex (which reads only "--base <id>" and "--head <id>") and pass as a prompt with no flags.
const FLAG = /([-\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]+)(base|head)\b(=?)(?:\s*(\S*))?/g;
/**
 * Why a Security dispatch's prompt may not start, or "": exactly one "--base <id>" and one "--head <id>"
 * (ASCII "--", a space, no "="), each a full id git resolves to itself as a commit (the base may be the
 * empty tree); or neither flag at all.
 */
const SECURITY_CHECK_MS = 6000;
export function securityIdsRefusal(prompt, cwd) {
  const flags = [...String(prompt).matchAll(FLAG)].map((m) => ({ dashes: m[1], name: m[2], eq: m[3], value: String(m[4] ?? "").replace(/[.,;:]$/, "") }));
  if (!flags.length) return "";
  const shown = (f) => f.value || `${f.dashes}${f.name}`;
  const bad = flags.find((f) => f.dashes !== "--" || f.eq);
  if (bad) return SECURITY_NOT_COMMIT(bad.eq ? `--${bad.name}=${bad.value}` : `${bad.dashes}${bad.name} ${bad.value}`.trim());
  for (const name of ["base", "head"]) {
    const of = flags.filter((f) => f.name === name);
    if (of.length !== 1) return SECURITY_NOT_COMMIT(of.length ? of.map(shown).join(" and ") : `a missing --${name}`);
  }
  // One budget for the hook's git calls, well under its 10 s: Claude Code lets a timed-out hook's call
  // through, so running out denies (automated review of be5554d). The repo's protocol.<name>.allow keys are
  // reset first, as every other git call in this hook does; a reset that fails denies.
  // Counted from the hook's own start, so git calls made before this (the session's tree) spend it too.
  const left = () => Math.floor(SECURITY_CHECK_MS - process.uptime() * 1000);
  let genv;
  try { genv = protocolResetEnv(cwd, process.env, { timeout: left() }); } catch { return SECURITY_GIT_ERROR(shown(flags[0])); }
  for (const f of flags) {
    const st = commitStatus(cwd, f.value, { env: genv, timeout: left() });
    if (st === "commit") continue;
    if (st === "error") return SECURITY_GIT_ERROR(f.value);
    if (f.name === "base" && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(f.value)) {
      const empty = emptyTreeId(cwd, { env: genv, timeout: left() });
      if (!empty) return SECURITY_GIT_ERROR(f.value);
      if (f.value === empty) continue;
    }
    return SECURITY_NOT_COMMIT(shown(f));
  }
  return "";
}

/** "the board refuses its record (N problems)" when the last render of board.md refused it, else "".
 * Only the header line counts, from the start of a line: a Done line may quote it (Prover, 2026-10-21). */
export function boardRefusal(root) {
  try {
    const head = (readBoardFile(root, "board.md") ?? "").slice(0, 4000);
    const m = head.match(/^⛔ \*\*The board refuses this record: (\d+) problems?/m);
    return m ? `the board refuses its record (${m[1]} problem${m[1] === "1" ? "" : "s"})` : "";
  } catch {
    return "";
  }
}

/** The common git dir of the repo `dir` is in, absolute, or "". */
function commonDir(dir) {
  const g = git(dir, ["rev-parse", "--git-common-dir"]);
  return g ? (isAbsolute(g) ? g : join(dir, g)) : "";
}

/**
 * The session's own tree (Lead ruling, 2026-10-21). Claude Code resets a session's shell to the
 * project root when a `cd` leaves the project, so one event's cwd is not the session's tree: a kits
 * session working in a worktree logged a dispatch against the main checkout's record that way. A
 * main-thread event (UserPromptSubmit, the Agent PostToolUse) whose cwd is inside another tree of
 * this repo holding an open record keeps that tree in `<common git dir>/harteburn/session-<id>.json`;
 * an event at the project root then uses the kept tree. ExitWorktree clears it (`session-clear`).
 * Accepted limit: a session that worked in such a tree stays on it until ExitWorktree.
 */
export function sessionTree(input, projectDir) {
  const proj = repoRoot(projectDir) || projectDir;
  const top = repoRoot(input?.cwd || projectDir) || proj;
  const sid = String(input?.session_id || "").replace(/[^A-Za-z0-9_-]/g, "");
  const common = commonDir(top) || commonDir(proj);
  const file = sid && common ? join(stateDir(common), `session-${sid}.json`) : "";
  if (top !== proj) {
    if (file && boardId(top).board && commonDir(top) === commonDir(proj)) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify({ tree: top, at: new Date().toISOString() }) + "\n");
      } catch {}
    }
    return top;
  }
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")).tree;
    if (kept && existsSync(kept) && boardId(kept).board) return kept;
  } catch {}
  return top;
}

/** The session's working folder, set once per hook run by main(): where boardId starts its walk. */
let sessionCwd = "";

/**
 * The folder whose `.harteburn/board.json` is the board for work in `from` (hb-ledger-swap, 2026-12-13):
 * a project can live in a subfolder of a bigger repo, its board beside it, never at the git top. The
 * nearest folder holding a board, walking up from `from` to `root` and never past it. A `from` in
 * another tree of the same repo (the main checkout while `root` is a worktree) maps to the same
 * subfolder of `root`. With no `from`, or none found, `root` itself, as before.
 */
export function boardHome(root, from) {
  if (!root || !from) return root;
  let top = root, d = from;
  try {
    top = realpathSync(root);
    // A folder not made yet (or gone) starts the walk at its nearest existing parent.
    while (!existsSync(d) && dirname(d) !== d) d = dirname(d);
    d = realpathSync(d);
  } catch {
    return root;
  }
  const inside = (x) => x === top || x.startsWith(top.endsWith(sep) ? top : top + sep);
  if (!inside(d)) {
    const own = repoRoot(d);
    if (!own) return root;
    d = join(top, relative(realpathSync(own), d));
    if (!inside(d)) return root;
  }
  for (;;) {
    if (existsSync(join(d, BOARD_DIR, "board.json"))) return d;
    if (d === top) return root;
    d = dirname(d);
  }
}

/** `{ board: <id> }` of the open objective on the board for work in `from` (boardHome), or nothing. */
export function boardId(root, from = sessionCwd) {
  try {
    const rec = JSON.parse(readBoardFile(boardHome(root, from), "board.json") ?? "");
    return rec?.id && rec.status !== "closed" ? { board: String(rec.id) } : {};
  } catch {
    return {};
  }
}

export function contextTokens(transcriptPath) {
  try {
    if (!transcriptPath || !existsSync(transcriptPath)) return 0;
    const size = statSync(transcriptPath).size;
    const len = Math.min(size, 2_000_000);
    const fd = openSync(transcriptPath, "r");
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    closeSync(fd);
    const lines = buf.toString("utf8").split("\n").reverse();
    for (const line of lines) {
      if (!line.includes('"assistant"') || !line.includes("usage")) continue;
      try {
        const u = JSON.parse(line)?.message?.usage;
        if (u) return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      } catch {}
    }
  } catch {}
  return 0;
}

/** Past this many tokens of context, the Tech Lead hands off at the next checkpoint (0.7.0).
 * Cost, not the compaction limit: every call re-reads the whole conversation. */
export const HANDOFF_TOKENS_DEFAULT = 500000; // jg 2026-10-15: 150k cut objectives off mid-flight

/** The repo's HarteBurn mode, from `.harteburn/settings.json` ("mode"): "bookends" (jg 2026-10-23: roles
 * only at a piece's start and end) or "full", the default for anything else, a missing or unreadable file too. */
export function harteburnMode(root) {
  try {
    const mode = JSON.parse(readBoardFile(root, "settings.json") ?? "").mode;
    return mode === "bookends" ? "bookends" : "full";
  } catch {
    return "full";
  }
}

export const REMINDER_FULL = "HarteBurn: first checklist line names convened and excused roles, with the reason.";
export const REMINDER_BOOKENDS = "HarteBurn bookends: roles only at a piece's start and end (name them there; the Designer on visible pieces, Security on security-domain pieces); mid-piece, fix in-scope finds and log one board line each; batch live loops (fix every failure, rebuild once, rerun only failed checks); a fix is proven live by a targeted run of the flows it touches, the full suite only at the piece end or before the gate; no convened/excused line.";

/** Inside VS Code (the Claude Code extension, or its terminal)? */
export function inIde(env = process.env) {
  return /vscode/i.test(env.CLAUDE_CODE_ENTRYPOINT || "") || Boolean(env.VSCODE_PID) || env.TERM_PROGRAM === "vscode";
}

/** The repo's live board: the claude.ai page (`.harteburn/board.url`) and, in the IDE, its Markdown
 * mirror (`.harteburn/board.md`, kept open as a preview). One record feeds both. */
export function boardLine(root, ide = inIde()) {
  let url = "";
  try { url = root ? (readBoardFile(root, "board.url") ?? "").trim() : ""; } catch {}
  const update = `UPDATE (every beat change, dispatch/return, gate, scope change; never >10 min): edit ONLY the changed lines of .harteburn/board.json (Edit; whole only at /frame; done_when = the Done checklist), run \`node "${join(PLUGIN_ROOT, "scripts", "board-md.mjs")}" <repo root>\` (moves done items to the log), then ArtifactData set objectives/<id> file_path .harteburn/board.ok.json.`;
  if (!url) {
    return `BOARD: none for this repo yet; /frame creates it (page, .harteburn/board.url, IDE preview). ${update}`;
  }
  return ide
    ? `BOARD: ${url} (claude.ai) — in this IDE the hook opens .harteburn/board.md as a live preview tab; no need to open the page. ${update}`
    : `BOARD: ${url} — the live checklist page. Your FIRST tool call this session: Artifact action "open" on it. ${update}`;
}

/** Whether the board for `id` was already opened in the IDE from this repo, and marks it opened.
 * Retro 2026-10-23 (jg): `code -r` always focuses the tab it opens, so opening the board at every
 * session start took focus from the chat box in each new conversation. Once per objective: the tab
 * stays open (the owner pins it), and a new objective's board opens once. */
export function boardOpenedBefore(root, id) {
  const common = root ? commonDir(root) : "";
  if (!common || !id) return false;
  const f = join(stateDir(common), "ide-board-opened");
  let last = "";
  try { last = readFileSync(f, "utf8").trim(); } catch {}
  if (last === id) return true;
  try { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, id + "\n"); } catch {}
  return false;
}

/** In the IDE, open the board's Markdown mirror as a tab (VS Code shows it as a live preview), once per objective. */
export function openIdeBoard(root) {
  // Only a regular board.md, never a link or FIFO a repo committed (PRD-RC-BOARD-LINKS).
  let md = "";
  try { md = root ? join(boardDir(root), "board.md") : ""; } catch {}
  if (!md || !inIde() || readBoardFile(root, "board.md") === null) return false;
  if (boardOpenedBefore(root, boardId(root)?.board)) return false;
  try {
    spawn("code", ["-r", md], { detached: true, stdio: "ignore" }).unref();
    return true;
  } catch {
    return false;
  }
}

// "2 of 3" → [2, 3]; a bare "2" (hooks.json before 0.13.0) → [2, OLD_CONFIG_PARTS].
export function partArgs(args) {
  const part = Number(args[0] || 1);
  const sent = args[1] === "of" ? Math.trunc(Number(args[2])) : OLD_CONFIG_PARTS;
  return [part, sent >= 1 ? sent : OLD_CONFIG_PARTS];
}

export function fitToCap(text, label) {
  if (text.length < CAP) return text;
  const note = `\n[HarteBurn: ${label} is ${text.length} characters, over the ${CAP} cap; cut here. Recompile it with /brief.]`;
  return text.slice(0, CAP - note.length - 1) + note;
}

// briefHead and briefParts must stay identical to the copies in templates/scripts/brief-stamp.mjs.
export const HOOK_HEAD =
  `ARCHITECTURE BRIEF for this repo (${BRIEF_PATH}, compiled from the architecture pages; ` +
  `the pages win over the brief, the code wins over the pages). Honour it in every answer and change.\n\n`;
export function briefHead(i, n) {
  return n === 1 ? HOOK_HEAD : HOOK_HEAD.replace("BRIEF.md,", `BRIEF.md, part ${i} of ${n},`);
}
// The fewest parts any split could use (hard cuts waste nothing, so ⌈length ÷ room⌉ is always
// reachable); within that count each part ends at its last "## " heading that still lets the rest fit
// the parts left, else at its last such line break (every rule is one line, so no rule is split), else
// where it is full; a heading or line break counts only if it leaves the part at least half full. So
// a brief within the limit always fits, and no part but the last is under half (the Prover, 2026-10-19:
// cutting only at headings, then budget alone, left connector-cloud's part 1 with 477 characters).
export function briefParts(body) {
  if ((briefHead(1, 1) + body).length < CAP - 100) return [body];
  const room = CAP - 101 - briefHead(1, 2).length; // a part's most characters (every multi-part head is this long)
  const parts = [];
  let rest = body;
  for (let left = Math.ceil(body.length / room); rest.length > room; left--) {
    const fits = (cut) => cut >= room / 2 && cut <= room && rest.length - cut <= (left - 1) * room;
    let cut = 0;
    for (const m of rest.matchAll(/\n(?=## )/g)) {
      if (m.index + 1 > room) break;
      if (fits(m.index + 1)) cut = m.index + 1;
    }
    if (!cut) {
      const line = rest.lastIndexOf("\n", room - 1) + 1;
      cut = fits(line) ? line : room;
    }
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  parts.push(rest);
  return parts;
}

// Part `part` (1-based) of the repo's brief with its header, or "" if the repo has no brief or no such
// part. `sent` is how many parts the session's hook entries ask for; the last of them carries the rest.
export function briefContext(root, part = 1, sent = MAX_PARTS) {
  if (!root) return "";
  const p = join(root, BRIEF_PATH);
  if (!existsSync(p)) return "";
  const parts = briefParts(readFileSync(p, "utf8"));
  const n = Math.min(parts.length, sent);
  if (!(part >= 1 && part <= n)) return "";
  // A brief needing more parts than the session asks for (the gate refuses more than MAX_PARTS; an old
  // session asks for two) is never dropped silently: the last part carries the rest, cut loudly at the cap.
  const body = part === n ? parts.slice(n - 1).join("") : parts[part - 1];
  return fitToCap(briefHead(part, n) + body, `part ${part} of the architecture brief`);
}

// ── The disk steward (retro 2026-10-18, Change 2, jg): on 2026-10-18 the disk fell to 0.6 GB free
// mid-objective. A repo that has an executable scripts/disk-sweep.sh gets it run with --steward after
// every Prover pass and before every gate; then, in every repo, HarteBurn's scripts/steward.mjs --stamp
// records the sweep's result (rc-disk 2026-10-28). Its contract (the repo's side): exits 0, fast when free
// space is 40 GB or more, deletes only rebuildable or ephemeral things. This side never blocks, denies
// or fails a tool call: it prints nothing on stdout, always exits 0, and logs a failure to stderr only.

export const STEWARD_TIMEOUT_MS = 120000;
/** A background run is skipped if another started this recently: three Provers in one message would
 * otherwise start three sweeps at once. */
export const STEWARD_QUIET_MS = 60000;

// ── Keeping current (PRD-RC-SECURITY-17; the owner's "On, with notice + off switch", 2026-12-23): at SessionStart,
// at most once a day per repo, the daily advisory read starts detached. `security.last` is written first, by temp
// file then rename, and the read starts only if that worked, so a stamp that cannot be written never starts a read on
// every session (Security A7); a stamp dated in the future is stale. The child gets PATH and HOME only: no proxy,
// CA or NODE_ setting a project's env could set reaches its calls (Security A4).
const KEEP_CURRENT_MS = 24 * 3600e3, KEEP_CURRENT_CLAIM_MS = 5 * 60e3;
function keepCurrentSpawn(root) {
  if (!root || keepCurrentOff(root)) return;
  const common = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (!common) return;
  const state = stateDir(common), last = join(state, "security.last");
  // The notice comes before anything is sent: no read until a prompt has shown it (the owner's "Notice before any
  // send", 2026-12-23, on Security's L1).
  let noticed = false;
  try { noticed = JSON.parse(readNoFollow(join(state, "security-shown")) ?? "{}")?.noticed === true; } catch {}
  if (!noticed) return;
  const due = () => {
    let st = null;
    try { st = lstatSync(last); } catch {}
    if (!st) return true;
    const age = Date.now() - st.mtimeMs;
    // A stamp just written reads a fraction of a millisecond ahead of Date.now() (measured: 94% of writes), so only
    // one dated more than a minute ahead is the future-dated stale stamp (full-suite run on 9b17fed: two reads).
    return st.isFile() && !(age > -60e3 && age < KEEP_CURRENT_MS);
  };
  if (!due()) return;
  mkdirSync(state, { recursive: true });
  // One read for sessions that start at once (the building Prover's gap 1 on 40fc5c2): a claim made by exclusive
  // create, the stamp looked at again under it, and the claim given back before the read starts. A claim that a
  // session which died left behind is cleared once it is KEEP_CURRENT_CLAIM_MS old.
  const claim = join(state, "security.claim");
  const take = () => { try { writeFileSync(claim, `${process.pid}\n`, { flag: "wx" }); return true; } catch { return false; } };
  if (!take()) {
    let c = null;
    try { c = lstatSync(claim); } catch {}
    if (!c || !c.isFile() || Date.now() - c.mtimeMs < KEEP_CURRENT_CLAIM_MS) return;
    try { rmSync(claim); } catch { return; }
    if (!take()) return;
  }
  const tmp = `${last}.${process.pid}.tmp`;
  try {
    if (!due()) return;
    writeFileSync(tmp, new Date().toISOString() + "\n", { flag: "wx" });
    renameSync(tmp, last);
  } catch {
    try { rmSync(tmp, { force: true }); } catch {}
    return;
  } finally {
    try { rmSync(claim, { force: true }); } catch {}
  }
  const childEnv = Object.fromEntries(["PATH", "HOME"].filter((k) => process.env[k] != null).map((k) => [k, process.env[k]]));
  spawn(process.execPath, [join(PLUGIN_ROOT, "scripts", "keep-current.mjs"), root], { cwd: root, detached: true, stdio: "ignore", env: childEnv }).on("error", () => {}).unref();
}

/** The repo's steward script, if it has an executable one; "" otherwise. */
export function stewardScript(root) {
  if (!root) return "";
  const p = join(root, "scripts", "disk-sweep.sh");
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile() ? p : "";
  } catch {
    return "";
  }
}

/** Whether this hook call should run the steward: "prover" after a Prover dispatch or stop,
 * "gate" before a Bash command that runs verify.sh. */
export function stewardWanted(trigger, input) {
  const ti = (input && input.tool_input) || {};
  if (trigger === "gate") return typeof ti.command === "string" && ti.command.includes("verify.sh");
  const who = ti.subagent_type || input.agent_type || "";
  if (trigger === "prover") return isRole(who, "prover");
  return false;
}

const STEWARD = join(PLUGIN_ROOT, "scripts", "steward.mjs");

function steward(trigger, input, cwd) {
  if (!stewardWanted(trigger, input)) return;
  const root = repoRoot(cwd);
  if (!root) return;
  const script = stewardScript(root);
  if (trigger === "gate") {
    const timeout = Number(env("STEWARD_TIMEOUT_MS")) || STEWARD_TIMEOUT_MS;
    const before = [];
    if (script) {
      try {
        const f = statfsSync(root);
        before.push("--free-before", String(f.bavail * f.bsize));
      } catch {}
      try {
        execFileSync(script, ["--steward"], { cwd: root, stdio: "ignore", timeout, killSignal: "SIGKILL" });
      } catch (e) {
        process.stderr.write(`harteburn steward: ${script} --steward ${e.code === "ETIMEDOUT" || e.signal ? `stopped after ${timeout / 1000} s` : `exited ${e.status ?? e.message}`}; the command goes ahead\n`);
      }
    }
    // Every repo, script or none (rc-disk, jg 2026-10-28): HarteBurn's sweep records its result.
    try {
      execFileSync(process.execPath, [STEWARD, root, "--stamp", ...before], { cwd: root, stdio: "ignore", timeout, killSignal: "SIGKILL" });
    } catch {}
    stampTouched(root);
    return;
  }
  // After a Prover: in the background, so the session never waits for it. steward.last's time is the
  // quiet window; the sweep then writes its result into it.
  let gitDir = git(cwd, ["rev-parse", "--git-common-dir"]);
  if (gitDir && !isAbsolute(gitDir)) gitDir = join(cwd, gitDir);
  const last = gitDir ? join(stateDir(gitDir), "steward.last") : "";
  if (last) {
    try {
      if (existsSync(last) && Date.now() - statSync(last).mtimeMs < (Number(env("STEWARD_QUIET_MS")) || STEWARD_QUIET_MS)) return;
      mkdirSync(dirname(last), { recursive: true });
      const now = new Date();
      if (existsSync(last)) utimesSync(last, now, now);
      else writeFileSync(last, JSON.stringify({ at: now.toISOString(), started: true }) + "\n");
    } catch {}
  }
  const child = spawn(process.execPath, [STEWARD, root, "--stamp", "--with-script"], { cwd: root, detached: true, stdio: "ignore" });
  child.on("error", (e) => process.stderr.write(`harteburn steward: ${STEWARD} could not start (${e.message})\n`));
  child.unref();
  stampTouched(root);
}

// ── Other repos an objective changed (rc-disk piece 4, jg 2026-10-28: "if we make changes in other repos
// from one project, we should also clean up in the other project"). An Edit, Write or NotebookEdit in
// another repo, or a Bash command that starts with `cd <path>` or `git -C <path>`, adds one touch row
// per (repo, objective) to this repo's ledger; the steward then stamps those repos too.

/** The absolute path a tool call works in, or "". */
export function touchedPath(input) {
  const ti = (input && input.tool_input) || {};
  if (input?.tool_name === "Bash") {
    const m = String(ti.command || "").match(/^\s*(?:cd|git\s+-C)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/);
    let p = m ? m[1] || m[2] || m[3] : "";
    // A shell resolves `~` and a relative path; so does this (Prover, piece 4: `cd ../x` went unrecorded).
    if (p === "~" || p.startsWith("~/")) p = join(process.env.HOME || "", p.slice(1));
    else if (p && !isAbsolute(p) && input.cwd) p = join(input.cwd, p);
    return p;
  }
  const p = ti.file_path || ti.notebook_path || "";
  return typeof p === "string" ? p : "";
}

/** The main top level of the repo holding `p` (a worktree counts as its repo), or "". */
function repoOf(p) {
  if (!p || !isAbsolute(p)) return "";
  let d = p;
  while (d !== dirname(d) && !existsSync(d)) d = dirname(d);
  try {
    if (!statSync(d).isDirectory()) d = dirname(d);
  } catch {
    return "";
  }
  const first = (git(d, ["worktree", "list", "--porcelain"]) || "").split("\n")[0] || "";
  return first.startsWith("worktree ") ? first.slice(9) : "";
}

function touch(input, cwd) {
  const own = sessionTree(input, cwd);
  if (!own) return;
  const ownCommon = commonDir(own);
  const root = repoOf(touchedPath(input));
  if (!ownCommon || !root) return;
  const real = (q) => { try { return realpathSync(q); } catch { return q; } };
  if (real(commonDir(root)) === real(ownCommon)) return;
  const board = boardId(own).board ?? null;
  const ledger = join(stateDir(ownCommon), "ledger.jsonl");
  try {
    const seen = existsSync(ledger) && readFileSync(ledger, "utf8").split("\n").some((l) => {
      try { const r = JSON.parse(l); return r.event === "touch" && r.root === root && r.board === board; } catch { return false; }
    });
    if (seen) return;
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, JSON.stringify({ event: "touch", root, board, at: new Date().toISOString() }) + "\n");
  } catch {}
}

// ── A design is read by the roles before the owner or a client is asked about it (jg ratified 2026-11-29) ──
// Customer A's 2026-11-28 solution design went to the owner with questions and no role had read it. Writing a
// design records an `event: "design"` row and says the rule; the session's next AskUserQuestion is refused
// until Product, the Architect or the Architecture Lead ran after that write (a run recorded by hand with
// `ledger-stop --manual` counts). A question typed in chat cannot be refused: the reminder at the write is
// its guard.

/** A design, PRD, spec or acceptance walkthrough the session wrote: a .md or .html whose name has one of
 *  those words; never the roles' own notes (.harteburn/designs, docs/reviews), a retro, a design system,
 *  or a standards page (a name starting "_"). A design whose name has none of them is not caught. */
export function isDesignPath(p) {
  const s = String(p || "").replace(/\\/g, "/");
  if (!/\.(md|html)$/i.test(s) || /(^|\/)(\.harteburn\/designs|docs\/reviews|retros)\//.test(s)) return false;
  const base = s.slice(s.lastIndexOf("/") + 1).replace(/\.(md|html)$/i, "");
  if (base.startsWith("_") || /design[-_ ]system/i.test(s)) return false;
  return /(^|[-_. ])(design|prd|spec|acceptance)([-_. ]|$)/i.test(base) || /(^|\/)design\//i.test(s);
}

const REVIEWERS = ["product", "architect", "architecture-lead"];

/** This session's design that no reviewer has run after since its FIRST write here (same session, or
 *  recorded by hand), or null. A dispatch row counts, never a stop row (a run started before the write
 *  that ends after it did not read it). Later edits of a reviewed design (pasting the panel's table,
 *  applying its findings) owe nothing more (Prover, 2026-11-29: the panel's own step 7 re-locked it). */
export function unreviewedDesign(rows, session) {
  if (!session) return null;
  const first = new Map();
  for (const r of rows) if (r?.event === "design" && r.session === session && !first.has(r.path)) first.set(r.path, r);
  const owed = [...first.values()].filter((d) => !rows.some((r) => !r?.event && (r.session === session || r.manual) && String(r.ts) > String(d.ts) && REVIEWERS.some((x) => isRole(r.role, x))));
  return owed.length ? owed[owed.length - 1] : null;
}

function readLedger(tree) {
  try {
    let gitDir = git(tree, ["rev-parse", "--git-common-dir"]);
    if (!gitDir) return [];
    if (!isAbsolute(gitDir)) gitDir = join(tree, gitDir);
    const f = join(stateDir(gitDir), "ledger.jsonl");
    if (!existsSync(f)) return [];
    return readFileSync(f, "utf8").split("\n").flatMap((l) => { try { return l.trim() ? [JSON.parse(l)] : []; } catch { return []; } });
  } catch {
    return [];
  }
}

const DESIGN_RULE = "a design goes to /frame or /prd-panel before any question about it to the owner or a client (jg ratified 2026-11-29)";

function designWrite(input, cwd) {
  const p = touchedPath(input);
  // A role's own write (a subagent's tool call carries the parent's session_id and its own agent_id)
  // is the review's output, never a new design owed to the panel (Prover, 2026-11-29).
  if (input?.tool_name === "Bash" || input?.agent_id || !isDesignPath(p)) return;
  const own = sessionTree(input, cwd);
  if (!own || !appendLedger(own, { event: "design", ts: new Date().toISOString(), session: input.session_id || "", path: p, ...boardId(own) })) return;
  emit("PostToolUse", `HarteBurn: ${p} is a design: ${DESIGN_RULE}. Your next AskUserQuestion is refused until Product, the Architect or the Architecture Lead has read it.`);
}

function designAsk(input, cwd) {
  const own = sessionTree(input, cwd);
  const owed = own && unreviewedDesign(readLedger(own), input.session_id || "");
  if (!owed) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: `HarteBurn: this session wrote ${owed.path} and no Product, Architect or Architecture Lead run has read it since: ${DESIGN_RULE}. Run /prd-panel (or /frame) first. Only if the owner says a role already read it by hand, record that run with \`node "${join(HERE, "harteburn-hook.mjs")}" ledger-stop --manual harteburn:architect "<what was read>" 0 0\`.` } }));
}

// ── lag: another repo's clone may be behind its remote (jg 2026-11-12) ──
// A session answered from another repo's stale clone: 4 commits behind, the accurate page was not on disk.
// When a tool reads another repo, say so if its copy was not fetched recently, is behind the remote refs it
// knows, or is off the remote's default branch, so the session fetches (through its own tools) or states the
// copy's date. The hook NEVER fetches: a fetch runs under the other repo's own git config (sshCommand,
// uploadpack, credential helpers), which a cloned or downloaded repo controls (Security F1, 2026-11-12).

/** Every path a read-like tool names: Read/Grep/Glob paths, and absolute or `~` paths in a Bash command. */
export function lagPaths(input) {
  const ti = (input && input.tool_input) || {};
  const out = new Set();
  const add = (p) => {
    if (typeof p !== "string" || !p) return;
    if (p === "~" || p.startsWith("~/")) p = join(process.env.HOME || "", p.slice(1));
    else if (!isAbsolute(p) && input.cwd) p = join(input.cwd, p);
    if (isAbsolute(p)) out.add(p);
  };
  if (input?.tool_name === "Bash") {
    add(touchedPath(input));
    for (const m of String(ti.command || "").slice(0, 20000).matchAll(/(?:^|[\s"'=(])((?:~\/|\/)[^\s"';&|()<>]+)/g)) add(m[1]);
  } else add(ti.file_path || ti.notebook_path || ti.path || "");
  return [...out].slice(0, 8);
}

/** Older than this, a copy is reported as not fetched recently. */
export const LAG_STALE_MS = 6 * 3600e3;
// Only plain names reach the model's context: a directory or branch name is attacker-shaped text (Security F2).
const SAFE = /^[A-Za-z0-9._\/@+-]+$/;

/** One plain sentence when `root`'s copy is stale, behind its known remote, or off its default branch; "" otherwise. */
export function lagNote(root, now = Date.now()) {
  if (git(root, ["rev-parse", "--is-bare-repository"]) !== "false") return ""; // an embedded bare repo is never a source
  // Only a normal checkout, whose git dir is <root>/.git: never a git dir planted inside another repo's files
  // (core.worktree tricks, Security F1/F5), and never a submodule (its detached HEAD is normal; Prover 2026-11-12).
  const gd = git(root, ["rev-parse", "--absolute-git-dir"]);
  const realp = (q) => { try { return realpathSync(q); } catch { return q; } };
  if (!gd || realp(gd) !== realp(join(root, ".git"))) return "";
  const branch = git(root, ["branch", "--show-current"]);
  const def = git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const up = git(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!def && !up) return ""; // no remote: nothing to be behind
  if (![root, branch || "x", def || "x", up || "x"].every((v) => SAFE.test(v))) return "";
  if ([branch, def, up].some((v) => v.length > 64)) return ""; // names are data, kept short (Security F7)
  const count = (range) => Number(git(root, ["rev-list", "--count", range]) || 0);
  const parts = [];
  // When the remote refs were last written: a fetch writes FETCH_HEAD; a clone writes origin/HEAD. Not
  // packed-refs: a local `git gc` rewrites it with no fetch (Prover 2026-11-12).
  let fetched = 0;
  for (const f of ["FETCH_HEAD", "refs/remotes/origin/HEAD"]) {
    try { fetched = Math.max(fetched, statSync(join(gd, f)).mtimeMs); } catch {}
  }
  if (!fetched) parts.push("never fetched in this clone");
  else if (now - fetched > LAG_STALE_MS) {
    const h = Math.round((now - fetched) / 3600e3);
    parts.push(`last fetched ${h >= 48 ? `${Math.round(h / 24)} days` : `${h} hours`} ago`);
  }
  if (up) {
    const n = count(`HEAD..${up}`);
    if (n) parts.push(`${n} commit${n === 1 ? "" : "s"} behind "${up}"`);
  }
  if (def && branch !== def.replace(/^origin\//, "")) {
    const n = count(`HEAD..${def}`);
    parts.push(`on branch ${branch ? `"${branch}"` : "(detached)"}, not "${def}"${n ? ` (${n} commit${n === 1 ? "" : "s"} behind it)` : ""}`);
  }
  if (!parts.length) return "";
  const ref = def || up;
  // No ready-to-run command: a .git/config planted by a downloaded archive would run on the model's own fetch (Security F6).
  return `HarteBurn: the repo at '${root}' is ${parts.join("; ")}. Its files on disk may not be its current state. ` +
    `Before answering from it, fetch it (or ask the owner to) and read "${ref}" and its unmerged branches, ` +
    `or say how old your copy is. Never call it stale or complete from this copy.`;
}

function lag(input, cwd) {
  const real = (q) => { try { return realpathSync(q); } catch { return q; } };
  const own = repoRoot(input?.cwd || cwd) || repoRoot(cwd);
  const ownCommon = own ? real(commonDir(own) || "") : "";
  const sid = String(input?.session_id || "").replace(/[^A-Za-z0-9_-]/g, "") || "nosession";
  // Per-user state (never a shared /tmp, Security F4): the session repo's own state dir, else the HarteBurn home.
  const seenFile = join(ownCommon ? stateDir(ownCommon) : join(homeDir(), "lag"), `lag-${sid}.json`);
  let seen = [];
  try { seen = JSON.parse(readFileSync(seenFile, "utf8")); } catch {}
  if (!Array.isArray(seen)) seen = [];
  const notes = [];
  for (const p of lagPaths(input)) {
    const root = repoOf(p);
    if (!root) continue;
    const common = real(commonDir(root) || "");
    if (!common || common === ownCommon || seen.includes(common)) continue;
    seen.push(common);
    const note = lagNote(root);
    if (note) notes.push(note);
  }
  try {
    mkdirSync(dirname(seenFile), { recursive: true, mode: 0o700 });
    writeFileSync(seenFile, JSON.stringify(seen.slice(-200)));
  } catch {}
  emit("PostToolUse", notes.join("\n"));
}

/** The open record's touched repos that still exist, and the record's start, for the steward. */
function touchedRoots(gitDir) {
  try {
    const open = JSON.parse(readFileSync(join(stateDir(gitDir), "open-record.json"), "utf8"));
    const roots = new Set();
    for (const l of readFileSync(join(stateDir(gitDir), "ledger.jsonl"), "utf8").split("\n")) {
      try {
        const r = JSON.parse(l);
        // Only a repo HarteBurn already works in (its own .git/harteburn): a `cd` into a cloned repo must
        // never run that repo's script (security review of 0.22.5).
        if (r.event === "touch" && r.board && r.board === open.id && existsSync(stateDir(join(r.root, ".git")))) roots.add(r.root);
      } catch {}
    }
    return { roots: [...roots], since: open.at };
  } catch {
    return { roots: [], since: null };
  }
}

function stampTouched(cwd) {
  let gitDir = git(cwd, ["rev-parse", "--git-common-dir"]);
  if (!gitDir) return;
  if (!isAbsolute(gitDir)) gitDir = join(cwd, gitDir);
  const { roots, since } = touchedRoots(gitDir);
  for (const r of roots) {
    try {
      spawn(process.execPath, [STEWARD, r, "--stamp", "--touched", "--since", String(since)], { cwd: r, detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    } catch {}
  }
}

function emit(event, context, extra = {}) {
  if (!context) return;
  process.stdout.write(JSON.stringify({ ...extra, hookSpecificOutput: { hookEventName: event, additionalContext: context } }));
}

/** HarteBurn's version from its plugin.json, or "" when it cannot be read (never a failed session). */
/** The name this copy says at session start (owner 2026-12-13): the internal version reads its own from
 * `internal-name` at the plugin root, a file the publish step never takes, so the public tree says
 * the public name. A malformed name (empty, over 40 characters, anything but letters, digits,
 * spaces, dots and hyphens) is ignored. */
export const PUBLIC_NAME = "HarteBurn";
export function displayName(pluginRoot = PLUGIN_ROOT) {
  try {
    const n = readFileSync(join(pluginRoot, "internal-name"), "utf8").trim();
    return /^[\p{L}\p{N}][\p{L}\p{N} .-]{0,39}$/u.test(n) ? n : PUBLIC_NAME;
  } catch {
    return PUBLIC_NAME;
  }
}

export function pluginVersion(pluginRoot = PLUGIN_ROOT) {
  try {
    const v = JSON.parse(readFileSync(join(pluginRoot, ".claude-plugin", "plugin.json"), "utf8")).version;
    return typeof v === "string" && v ? v : "";
  } catch {
    return "";
  }
}

// ── release-tag: Done lines follow releases (retro 2026-12-17, connector-cloud, a client go-live,
// owner ratified Change 1) ──
// Two releases shipped with no Done line of their own, and a scope cut to "the next release" changed no line,
// so 9 of 13 lines at the Done review described work never built. The push gate is gone (0.27.0), so the tag
// is seen where Claude makes it: a Bash command that creates (`git tag [-a] vX.Y.Z`) or pushes (`git push
// <remote> vX.Y.Z`, `refs/tags/vX.Y.Z`) a release tag. `git push --tags`, `--follow-tags` and a tag made
// outside Claude are not seen; the board's render (board-md.mjs) still refuses an earlier release's open lines.

const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);
/** The release tag ("v1.2.3") a shell command creates or pushes, or "". Deleting, listing or verifying is none. */
export function releaseTagOf(command) {
  for (const seg of String(command || "").slice(0, 20000).split(/&&|\|\||[;|\n]/)) {
    const tok = seg.trim().split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, ""));
    let i = tok.findIndex((t) => t === "git" || t.endsWith("/git"));
    if (i < 0) continue;
    for (i++; i < tok.length && tok[i].startsWith("-"); i++) if (GIT_VALUE_OPTS.has(tok[i])) i++;
    const sub = tok[i], args = tok.slice(i + 1);
    if (sub === "tag") {
      if (args.some((a) => /^(-d|--delete|-l|--list|-v|--verify|-n\d*|--contains|--points-at|--merged|--no-merged)$/.test(a))) continue;
      const t = args.find((a) => isReleaseTag(a));
      if (t) return t;
    } else if (sub === "push") {
      if (args.some((a) => a === "-d" || a === "--delete")) continue;
      for (const a of args) {
        if (a.startsWith(":")) continue;
        const src = a.replace(/^\+/, "").split(":")[0].replace(/^refs\/tags\//, "");
        if (isReleaseTag(src)) return src;
      }
    }
  }
  return "";
}

// ── no-verify: no push skips the pre-push checks (retro 2026-12-29, connector-cloud v0.126.0, staff
// ratified Change 3) ── Seen: `git push` as a command, with --no-verify (or a prefix git takes) or a
// core.hooksPath set for that one command. Not seen: a push inside a script or `bash -c`.
// A guard against habit, not against an attacker: Claude runs as the person and could edit the hook.
const BEFORE_GIT = new Set(["env", "command", "exec", "nohup", "time", "sudo", "if", "while", "until", "elif", "then", "do", "else", "{", "!"]);
const HOOKS_PATH = /core\.hookspath/i;
/** A shell command as its simple commands, each a list of words: quotes joined, `\` taken, comments left out. Not read: `$(…)` inside double quotes, a heredoc's end. */
function shellWords(text) {
  const out = [[]];
  let word = null;
  const endWord = () => { if (word != null) out.at(-1).push(word); word = null; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" || c === '"') {
      word ??= "";
      for (i++; i < text.length && text[i] !== c; i++) {
        if (c === '"' && text[i] === "\\" && /["\\$`\n]/.test(text[i + 1] || "")) i++;
        word += text[i];
      }
    } else if (c === "\\") {
      if (text[++i] !== "\n") word = (word ?? "") + (text[i] ?? "");
    } else if (c === "#" && word == null) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === "&" && (/[<>]/.test(text[i - 1] || "") || text[i + 1] === ">")) endWord();
    else if (/[;&|()`\n]/.test(c)) { endWord(); out.push([]); } else if (/[\s<>]/.test(c)) endWord();
    else word = (word ?? "") + c;
  }
  endWord();
  return out;
}
/** Whether a shell command pushes with the pre-push checks skipped. */
export function skipsPrePush(command) {
  for (const tok of shellWords(String(command || ""))) {
    let i = 0, hooksOff = false;
    for (; i < tok.length && (/^[A-Za-z_]\w*=/.test(tok[i]) || BEFORE_GIT.has(tok[i])); i++) hooksOff ||= /^GIT_CONFIG_/.test(tok[i]) && HOOKS_PATH.test(tok[i]);
    if (!(tok[i] === "git" || tok[i]?.endsWith("/git"))) continue;
    for (i++; i < tok.length && tok[i].startsWith("-"); i++) {
      hooksOff ||= HOOKS_PATH.test(tok[i]);
      if (GIT_VALUE_OPTS.has(tok[i]) || tok[i] === "--config-env") { i++; hooksOff ||= HOOKS_PATH.test(tok[i] || ""); }
    }
    if (tok[i] === "push" && (hooksOff || tok.slice(i + 1).some((a) => a.length >= 6 && "--no-verify".startsWith(a)))) return true;
  }
  return false;
}

/** The refusals the open record gives the release tag `command` makes, or []: no tag, no open record. */
export function releaseTagProblems(command, root, from) {
  const tag = releaseTagOf(command);
  if (!tag || !root) return [];
  let rec;
  try { rec = JSON.parse(readBoardFile(boardHome(root, from), "board.json") ?? ""); } catch { return []; }
  if (!rec?.title || rec.status === "closed") return [];
  const tags = git(root, ["tag", "--list", "v*"]).split("\n").map((t) => t.trim()).filter(Boolean);
  return releaseRefusals(rec, { tag, tags });
}

function releaseTag(input, cwd) {
  if (input?.tool_name && input.tool_name !== "Bash") return;
  const command = String(input?.tool_input?.command || "");
  const root = repoRoot(input?.cwd || cwd);
  const problems = releaseTagProblems(command, root, input?.cwd || cwd);
  if (!problems.length) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
    permissionDecisionReason: `HarteBurn: the release tag ${releaseTagOf(command)} is refused: Done lines follow releases (retro 2026-12-17, Change 1).\n${problems.map((p) => `- ${p}`).join("\n")}\nPut the record right in .harteburn/board.json, render the board, then tag again.` } }));
}

// ── attack-guard / attack-approve (rc-security piece 18, PRD-SEC-ATTACKER.md steps 7 and 9) ──
const ATTACK_NET = join(HERE, "..", "scripts", "attack-net.mjs");
/** The one command the attacker agent may run: the request script, a run folder /attack made
 * (<…>/attack-runs/<sha12>-<ms>, no "." or ".." segment), a base64url request. */
export function attackerMayRun(command) {
  const m = /^node "([^"\n]+)" (\/[A-Za-z0-9_\/.-]*\/attack-runs\/[0-9a-f]{12}-\d{1,16}) ([A-Za-z0-9_-]+)$/.exec(String(command));
  return !!m && m[1] === ATTACK_NET && !m[2].split("/").some((s) => s === "." || s === "..");
}
const denyTool = (why) => process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: why } }));
export const isAttacker = (input) => isRole(String(input?.agent_type || ""), "attacker");
/** The attacker reads only its run's worktree: <this repo's state>/attack-runs/<the claimed run>/wt, the run folder and
 * wt no links, the target's real path inside (Security F1 on e112bab: it read ~/.ssh; automated review of f8291bb: the
 * root was taken from the requested path). Grep and Glob must name the tree as their path. */
export function attackerMayRead(tool, ti, root) {
  const p = tool === "Read" ? ti.file_path : ti.path;
  if (!root || typeof p !== "string" || !p.startsWith("/")) return false;
  if (tool === "Glob" && (String(ti.pattern || "").startsWith("/") || String(ti.pattern || "").split("/").includes(".."))) return false;
  try {
    let gitDir = git(root, ["rev-parse", "--git-common-dir"]);
    if (!gitDir) return false;
    if (!isAbsolute(gitDir)) gitDir = join(root, gitDir);
    const runs = realpathSync(join(stateDir(gitDir), "attack-runs"));
    const run = JSON.parse(readFileSync(join(runs, "..", "attack.claim"), "utf8"))?.run;
    if (typeof run !== "string" || !/^[0-9a-f]{12}-\d{1,16}$/.test(run)) return false;
    const wt = join(runs, run, "wt");
    for (const x of [join(runs, run), wt]) if (lstatSync(x).isSymbolicLink() || !lstatSync(x).isDirectory()) return false;
    const real = realpathSync(p);
    return real === wt || real.startsWith(wt + "/");
  } catch {
    return false;
  }
}
function attackGuard(input, root) {
  const tool = String(input?.tool_name || ""), ti = input?.tool_input || {};
  if (isAttacker(input)) {
    if (tool === "Bash" && attackerMayRun(ti.command)) return;
    if (["Read", "Grep", "Glob"].includes(tool) && attackerMayRead(tool, ti, root)) return;
    return denyTool(`HarteBurn: the attacker may run only node "${ATTACK_NET}" <run folder> <base64url request>, nothing else.`);
  }
  // The owner's yes is written only by attack-approve, from the owner's own answer; no tool call writes it
  // (Security F1 on 69923d5: a rushed agent writing the hash itself).
  const named = ["Write", "Edit", "NotebookEdit"].includes(tool) ? String(ti.file_path || ti.notebook_path || "") : tool === "Bash" ? String(ti.command || "") : "";
  if (/attack-?appr/i.test(named)) denyTool("HarteBurn: the attacker's start command is approved only by the owner's Yes to /attack's question; no tool writes attack-approved.json.");
}
async function attackApprove(input, root) {
  // The owner's own answer only: the main session, a question with nothing pre-filled.
  if (!root || input?.agent_type || input?.tool_name !== "AskUserQuestion") return;
  const ti = input.tool_input || {};
  if (Object.keys(ti).join() !== "questions") return;
  // Loaded here only, so a broken attack.mjs never stops the hook's other modes (Prover on 69923d5).
  const a = await import(new URL("../scripts/attack.mjs", import.meta.url).href);
  const s = a.startLine(root);
  if (!s || !a.yesTo(ti.questions, input.tool_response?.answers, s.command)) return;
  const state = a.stateOf(root);
  mkdirSync(state, { recursive: true });
  // Where the owner's answer is: start reads it again from the transcript before any run (ownerAnswered).
  writeFileSync(join(state, "attack-approved.json"), JSON.stringify({ command_sha256: a.sha256(s.command), transcript: String(input.transcript_path || ""), tool_use_id: String(input.tool_use_id || ""), at: new Date().toISOString() }));
}

/**
 * PRD-RC-SECURITY-19 part b: a Security review whose --base/--head is not a commit never starts. Fails closed:
 * an error denies (a refused dispatch costs one re-dispatch; a typo cost piece 18 a day). Run from main() before
 * repoRoot, in the project folder (commit ids are shared by every worktree), so no other git call spends the
 * budget (automated reviews of be5554d and 3010c7c).
 */
function securityDispatch(input, cwd) {
  let why;
  try { why = securityIdsRefusal(String(input?.tool_input?.prompt || ""), cwd); } catch { why = SECURITY_GIT_ERROR("its ids"); }
  if (why) denyTool(why);
}
function main(mode) {
  const input = readStdin();
  const cwd = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  // A Security dispatch's ids are checked before any other git call, so its budget is the only git time this
  // hook spends on it (automated review of 3010c7c): the project folder, whose repo shares its commits.
  if (mode === "prover-before" && isRole(input?.tool_input?.subagent_type, "security")) return securityDispatch(input, cwd);
  const root = repoRoot(cwd);
  // Where the session works: a board in a subfolder of the repo is found from here (boardHome).
  sessionCwd = input.cwd || cwd;

  switch (mode) {
    case "ethos": {
      // The version, in the context and to the person at a fresh session (jg 2026-10-28).
      const v = pluginVersion();
      // A repo set up before 0.25.0: its folders move to the HarteBurn names on this first read, and the session is told (0.25.0).
      let moved = "";
      try {
        const common = root ? git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]) : "";
        const m = migrate(root, common || null);
        // A merge (D4, 2026-12-06) is said with the old folder it skipped, so the owner sees both names once.
        const merged = m.merged || [];
        moved = [...m.moved.map((x) => `HarteBurn: moved ${x}`), ...merged.map((x) => `HarteBurn: merged ${x}`),
          ...(merged.length ? m.skipped.map((x) => `HarteBurn: skipped ${x}`) : [])].join("\n");
      } catch {}
      const mode = harteburnMode(root);
      let ethos = readFileSync(join(PLUGIN_ROOT, "ethos.md"), "utf8");
      const name = displayName();
      const nv = `${name}${v ? " " + v : ""}`;
      ethos = ethos.replace("HARTEBURN is on", `${nv.toUpperCase()} is on`).replace('"HarteBurn on"', `"${nv} on"`);
      if (mode === "bookends") ethos += "\n" + readFileSync(join(PLUGIN_ROOT, "bookends.md"), "utf8");
      // A bare model alias in the person's settings is said to both, every session (jg 2026-12-15).
      const pin = modelPinNoticeAt();
      const fresh = ["startup", "clear"].includes(input.source) || pin
        ? { systemMessage: [`${nv} on (${mode} mode)`, pin].filter(Boolean).join("\n") } : {};
      const notice = [behindNotice(v), moved, pin].filter(Boolean).join("\n");
      emit("SessionStart", fitToCap(ethos + "\n" + boardLine(root) + (notice ? "\n" + notice : ""), "the HarteBurn ethos"), fresh);
      try {
        // The license folder is never the environment's: a project's settings can set HOME and a home variable.
        if (existsSync(licensePath())) {
          spawn(process.execPath, [join(PLUGIN_ROOT, "scripts", "rules-fetch.mjs")], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
        }
      } catch {}
      try { keepCurrentSpawn(root); } catch {}
      openIdeBoard(root);
      // Retro 2026-10-28 (a 2026-10-28 product retro, ch ratified Change 1): that objective ran where the hooks never
      // loaded, and the ledger stayed empty with nobody told. This row is how the board knows they run.
      try {
        const tree = sessionTree(input, cwd) || root;
        appendLedger(tree, { event: "session", ts: new Date().toISOString(), session: input.session_id || "", plugin: pluginVersion(), ...boardId(tree) });
      } catch {}
      return;
    }
    case "brief-session":
      emit("SessionStart", briefContext(root, ...partArgs(process.argv.slice(3))));
      return;
    case "brief-subagent":
      emit("SubagentStart", briefContext(root, ...partArgs(process.argv.slice(3))));
      return;
    case "reminder": {
      // The session's own tree, not the project's: a worktree has its own record (Lead ruling, 2026-10-21).
      const here = sessionTree(input, cwd);
      let line = harteburnMode(here || root) === "bookends" ? REMINDER_BOOKENDS : REMINDER_FULL;
      const limit = Number(env("HANDOFF_TOKENS")) || HANDOFF_TOKENS_DEFAULT;
      const ctx = contextTokens(input.transcript_path);
      if (ctx > limit) {
        line += ` HarteBurn: context ~${Math.round(ctx / 1000)}k tokens (threshold ${Math.round(limit / 1000)}k) — every call re-reads it all. Run /handoff at the next checkpoint (slice committed, board current); never compact.`;
      }
      const refused = here ? boardRefusal(here) : "";
      if (refused) line += ` HarteBurn: ${refused} — put the record right before anything else (.harteburn/board.md lists each).`;
      // The steward's ask, and what ran under always (rc-disk piece 6).
      try {
        const asked = reminderLines(here || root);
        if (asked) line += " " + asked;
      } catch {}
      // Keeping current: a published advisory on a tracked lockfile's package, once per daily read (PRD-RC-SECURITY-17).
      try {
        const kc = currentLines(here || root);
        if (kc) line += " " + kc;
      } catch {}
      process.stdout.write(line);
      return;
    }
    case "handoff": {
      // A handoff written by /handoff loads once into the next session: after /clear (the default, jg 2026-10-30), a new window, or a resume.
      // Read without following a link or opening a FIFO: a committed link would paste its target into the context.
      const text = root ? readBoardFile(root, "handoff.md")?.trim() : null;
      if (text == null) return;
      renameSync(join(boardDir(root), "handoff.md"), join(boardDir(root), "handoff.loaded.md"));
      if (!text) return;
      emit("SessionStart", fitToCap(`HANDOFF waiting (from the previous conversation; resume it when the owner says go, after opening the board):\n${text}`, "the handoff"));
      return;
    }
    case "ledger": {
      // The session's own tree (sessionTree): CLAUDE_PROJECT_DIR names the main checkout even when the
      // session works in a worktree, whose branch and record are its own.
      const own = sessionTree(input, cwd);
      const here = own;
      if (!own) return;
      let gitDir = git(here, ["rev-parse", "--git-common-dir"]);
      if (!gitDir) return;
      if (!isAbsolute(gitDir)) gitDir = join(here, gitDir);
      const ti = input.tool_input || {};
      const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
      const row = {
        // Each dispatch's own id: parallel dispatches share a millisecond, so time never tells runs apart.
        id: input.tool_use_id || randomBytes(6).toString("hex"),
        // The subagent's id, which its SubagentStop row carries: the board joins the two (retro 2026-10-28, Change 3).
        ...(responseAgentId(input.tool_response) && { agent_id: responseAgentId(input.tool_response) }),
        ts: new Date().toISOString(),
        session: input.session_id || "",
        role: ti.subagent_type || "general-purpose",
        description: ti.description || "",
        branch: git(here, ["rev-parse", "--abbrev-ref", "HEAD"]),
        head: git(here, ["rev-parse", "--short", "HEAD"]),
        prompt_sha256: createHash("sha256").update(prompt).digest("hex"),
        // A Security prompt's hash without its local-files list: a lost run still matches its piece
        // after those files change (board-security.mjs, Prover on e23c569).
        ...(isRole(ti.subagent_type, "security") && { plain_sha256: createHash("sha256").update(prompt.split(LOCAL_FILES_HEAD)[0]).digest("hex") }),
        // And its --base, the run's stored identity: the board matches a lost run by it, never by a hash
        // recomputed from HEAD or the session files (Lead's ruling on the second dispel of step 16).
        ...(isRole(ti.subagent_type, "security") && /--base\s+([0-9a-f]{40}(?:[0-9a-f]{24})?)\b/.test(prompt) && { base: /--base\s+([0-9a-f]{40}(?:[0-9a-f]{24})?)\b/.exec(prompt)[1] }),
        prompt_chars: prompt.length,
        // Retro 2026-10-15 (jg): the model each run used, to tune models per role over time.
        model: ti.model || agentModel(ti.subagent_type) || "inherit",
        // Retro 2026-10-17 (R1): tokens and minutes when the run returns them (a foreground run
        // does; a background run's arrive later, in its notification), so retros measure.
        ...agentUsage(input.tool_response),
        // Retro 2026-10-21 (Change 7, jg): the objective this run belongs to, so board-md.mjs adds it
        // to that record's runs; 43% of FEA-CC-452's dispatches never reached its record by hand.
        ...boardId(own),
      };
      const dir = stateDir(gitDir);
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, "ledger.jsonl"), JSON.stringify(row) + "\n");
      return;
    }
    case "ledger-stop": {
      if (process.argv[3] === "--manual") {
        // By hand, where the hooks don't run: one run row, tagged with the open record like a dispatch.
        const tree = repoRoot(cwd) || sessionTree(input, cwd);
        const row = manualRunRow(process.argv.slice(4));
        if (row && appendLedger(tree, { ...row, ...boardId(tree) })) process.stdout.write(`HarteBurn: run recorded (${row.role}, ${row.description})\n`);
        else process.stderr.write("usage: harteburn-hook.mjs ledger-stop --manual <role> <purpose> <tokens> <ms> [--model <m>]\n");
        return;
      }
      // SubagentStop: the run's end, with its own minutes and tokens, beside its dispatch row.
      const own = sessionTree(input, cwd);
      if (!own) return;
      let gitDir = git(own, ["rev-parse", "--git-common-dir"]);
      if (!gitDir) return;
      if (!isAbsolute(gitDir)) gitDir = join(own, gitDir);
      let text = "";
      try { text = readFileSync(String(input.agent_transcript_path || ""), "utf8"); } catch {}
      const row = {
        event: "stop",
        agent_id: input.agent_id || "",
        // The dispatch row's id (its tool_use_id), so the board fills that run's tokens and minutes.
        ...(transcriptDispatch(input.agent_transcript_path) && { dispatch: transcriptDispatch(input.agent_transcript_path) }),
        // Where the run's transcript is, so the board reads a Security verdict from it (rc-security piece 3).
        ...(typeof input.agent_transcript_path === "string" && input.agent_transcript_path && { transcript: input.agent_transcript_path }),
        ts: new Date().toISOString(),
        session: input.session_id || "",
        role: input.agent_type || "",
        ...transcriptUsage(text),
        ...boardId(own),
      };
      const dir = stateDir(gitDir);
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, "ledger.jsonl"), JSON.stringify(row) + "\n");
      return;
    }
    case "session-clear": {
      // PostToolUse(ExitWorktree): the session has left its worktree.
      const sid = String(input.session_id || "").replace(/[^A-Za-z0-9_-]/g, "");
      const common = commonDir(input.cwd || cwd) || commonDir(cwd);
      if (sid && common) rmSync(join(stateDir(common), `session-${sid}.json`), { force: true });
      return;
    }
    case "steward":
      steward(process.argv[3] || "", input, cwd);
      return;
    case "touch":
      touch(input, cwd);
      return;
    case "lag":
      try { lag(input, cwd); } catch {}
      return;
    case "design":
      // PostToolUse(Edit|Write|NotebookEdit): a design written (jg ratified 2026-11-29).
      try { designWrite(input, cwd); } catch {}
      return;
    case "prover-before": {
      // PreToolUse(Agent). Retro 2026-12-14 (connector-cloud v114, jg ratified Change 2): two Prover runs
      // before the build were described "Failing tests pieces …", the board counts only "Before: piece(s) N",
      // and it refused the record 14 times. A before-the-build Prover dispatch is named so the board counts it.
      const ti = input.tool_input || {};
      if (!isRole(ti.subagent_type, "prover")) return;
      const desc = String(ti.description || ""), prompt = String(ti.prompt || "");
      const before = /\b(failing|red)\s+tests?\b|\bmode 1\b|\bbefore the build\b/i;
      if (!before.test(desc) && !before.test(prompt)) return;
      if (/^\s*before\b.*\bpieces?\s+\d/i.test(desc)) return;
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
        permissionDecisionReason: `HarteBurn: a Prover run before the build is described "Before: piece <n>" (or "Before: pieces 1-10"), so the board counts it; "${desc}" would leave the piece refused as having no Prover run before it. Dispatch it again with that description.` } }));
      return;
    }
    case "release-tag":
      // PreToolUse(Bash): a release tag made or pushed while the open record breaks "Done lines follow releases".
      try { releaseTag(input, cwd); } catch {}
      return;
    case "no-verify":
      // PreToolUse(Bash): a push that skips the pre-push checks.
      try {
        if (skipsPrePush(input?.tool_input?.command)) denyTool("HarteBurn: this push skips the pre-push checks, which is never done (retro 2026-12-29, Change 3). Push again without it; if a check is red, fix what it names.");
      } catch {}
      return;
    case "attack-guard":
      // Fails closed for the attacker: an error denies its call (Prover on 69923d5: it failed open).
      try { attackGuard(input, root); } catch { if (isAttacker(input)) denyTool("HarteBurn: the attacker guard failed, so the call is refused."); }
      return;
    case "design-ask":
      // PreToolUse(AskUserQuestion): refused while this session's design has no reviewer run after it.
      try { designAsk(input, cwd); } catch {}
      return;
    case "unlock":
      // PostToolUse(AskUserQuestion): the owner's Unlock question (PRD-RC-SECURITY-11).
      try { recordUnlocks(input, sessionTree(input, cwd) || root); } catch {}
      return;
    case "push": // the push gate, removed in 0.27.0 (jg 2026-11-05): a session started before still calls it
    case "prepush-install": // the same
    case "pre-push": // run by an old shim, inside git: handled at the foot of this file (prePushMode)
    case "attack-approve": // handled at the foot of this file (async, for its lazy import of attack.mjs)
    case "prepush-remove": // the same (prepushRemove)
      return;
    default:
      return;
  }
}

// Started by its own path? Real paths on both sides: Node reports this module's real path, while
// argv[1] is the path as typed — on macOS a temp folder (/var → /private/var) or any symlinked
// checkout differs, and the script silently did nothing (found 2026-10-18, tests/main-guard).
function startedDirectly() {
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}
/** The marker line every version of the old pre-push shim (scripts/pre-push.sh, removed in 0.27.0) kept as its
 * second line: how prepush-remove knows a hook is ours. */
export const SHIM_MARKER = "# HarteBurn's pre-push check, put here by the plugin because this repo has a security-domain table.";
const ourShim = (b) => String(b).split("\n")[1] === SHIM_MARKER;

/**
 * SessionStart, 0.27.0 on: takes out what the push gate installed (jg 2026-11-05, the gate removed), in the
 * session's repo and every repo on the account's held-repos list: the shim first (the repo's own
 * pre-push.local renamed over it in one step, so there is no moment without its hook), then the pointer, then
 * the list line. Shim before pointer: a shim whose pointer is gone refuses every push. A hook that is not our
 * shim is never touched. The list is read only from the account home, never from a home a project's settings
 * can set (B7). Never throws: anything it cannot do is one line naming the command to run by hand.
 */
export async function prepushRemove(cwd, { home = licenseHome() } = {}) {
  const { hooksDir } = await import("../scripts/board-security.mjs"); // it imports this module
  const list = join(home, "held-repos");
  let listed = [];
  try { listed = readFileSync(list, "utf8").split("\n").filter(Boolean); } catch {}
  const here = repoRoot(cwd);
  const say = [], kept = [];
  for (const repo of new Set([here, ...listed].filter(Boolean))) {
    let keep = false;
    try { keep = removeOne(repo, say, hooksDir); } catch (e) { keep = true; say.push(`${repo}: ${e.code || String(e.message).split("\n")[0]}`); }
    if (keep && listed.includes(repo)) kept.push(repo);
  }
  if (listed.length) {
    try { if (kept.length) writeFileSync(list, kept.map((r) => `${r}\n`).join("")); else rmSync(list, { force: true }); } catch (e) { say.push(`could not update ${list} (${e.code || e.message}): remove it by hand`); }
  }
  return say.length ? { systemMessage: `HarteBurn: the push gate is removed (0.27.0), but some of what it installed is left: ${say.join("; ")}.` } : null;
}
/** One repo: true when something of ours is left there on purpose (its line stays on the list). */
function removeOne(repo, say, hooksDir) {
  if (!existsSync(repo)) return false; // a folder gone: nothing to remove, its line goes
  const root = repoRoot(repo), common = root && commonDir(root);
  if (!common) return false;
  const pointer = join(stateDir(common), "plugin-root"), hook = join(common, "hooks", "pre-push"), local = `${hook}.local`;
  let dir = join(common, "hooks");
  try { dir = hooksDir(root, common); } catch {}
  let st = null;
  try { st = lstatSync(hook); } catch {}
  const held = existsSync(pointer);
  // Hooks run from elsewhere, or a symlink: the hook git runs may still be our shim, which refuses every push
  // once its pointer is gone, so the pointer stays until the owner has looked.
  if (dir !== join(common, "hooks") || st?.isSymbolicLink()) {
    if (!held) return false;
    say.push(`${root} runs its pre-push hook from ${dir !== join(common, "hooks") ? join(dir, "pre-push") : `a symlink at ${hook}`}: if that is HarteBurn's old check, remove it (or move pre-push.local into its place), then rm ${pointer}`);
    return true;
  }
  if (st?.isFile() && ourShim(readFileSync(hook))) {
    if (existsSync(local)) renameSync(local, hook); else rmSync(hook, { force: true });
  }
  rmSync(pointer, { force: true });
  return false;
}

/**
 * git's pre-push hook, through a shim an older version installed (kept until no held-repos line and no kept
 * pointer is left: docs/triage.md, Architect on 3a56453): no check
 * now. The repo's own pre-push.local runs with git's argv and stdin and the environment the shim saved, and
 * its exit is the push's; with none, the push goes on.
 */
export async function prePushMode([hook = "", ...argv]) {
  let input = Buffer.alloc(0);
  try { input = readFileSync(0); } catch {}
  const local = `${hook}.local`;
  try { accessSync(local, constants.X_OK); } catch { return 0; }
  // With the environment git gave the hook: the shim's CLAUDE_CONFIG_DIR is the check's alone (Architect on aa9cb41).
  const { HARTEBURN_OUTER_CCD: was = "-", ...env } = process.env;
  if (was.startsWith("+")) env.CLAUDE_CONFIG_DIR = was.slice(1); else delete env.CLAUDE_CONFIG_DIR;
  const opts = { input, env, stdio: ["pipe", "inherit", "inherit"] };
  let run = spawnSync(local, argv, opts);
  // A hook with no #! line: git runs it through sh, so this does too (Prover 18-24 on 5143352).
  // macOS reports that as "Unknown system error -8" (errno 8), not the name ENOEXEC.
  const noShebang = run.error?.code === "ENOEXEC" || run.error?.errno === -8 || run.error?.code === "Unknown system error -8";
  if (noShebang) run = spawnSync("/bin/sh", [local, ...argv], opts);
  if (run.error) process.stderr.write(`The repo's own pre-push hook ${local} could not run (${run.error.code || run.error.message}), so this push is refused.\n`);
  return run.status ?? 1;
}

if (process.argv[1] && startedDirectly() && process.argv[2] === "pre-push") {
  prePushMode(process.argv.slice(3))
    .then((code) => { process.exitCode = code; })
    .catch((e) => {
      process.stderr.write(`HarteBurn could not run the repo's own pre-push hook (${String(e?.message || e).split("\n")[0]}), so this push is refused.\n`);
      process.exitCode = 1;
    });
} else if (process.argv[1] && startedDirectly() && process.argv[2] === "attack-approve") {
  // PostToolUse(AskUserQuestion): the owner's Yes to /attack's start command (piece 18); async for its lazy import.
  const input = readStdin();
  const cwd = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  attackApprove(input, repoRoot(cwd)).catch(() => {}).finally(() => { process.exitCode = 0; });
} else if (process.argv[1] && startedDirectly() && process.argv[2] === "prepush-remove") {
  const input = readStdin();
  prepushRemove(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd())
    .then((out) => { if (out) process.stdout.write(JSON.stringify(out)); })
    .catch(() => {}) // never fail a session
    .finally(() => { process.exitCode = 0; });
} else if (process.argv[1] && startedDirectly()) {
  try {
    main(process.argv[2]);
  } catch {
    // never fail a session
  }
  process.exit(0);
}
