// The board record's one schema (jg 2026-10-19). The board is the objective's Done checklist,
// open lines first. Finished work leaves the record for an append-only log that the retro reads.
// board-md.mjs imports this file. templates/board/board.html keeps a copy of BEATS, STATE_WORD and
// the aliases, and tests/board.test.mjs holds the copy equal.
//
// Why a schema: before it, the record and its two views drifted, and every unknown value fell
// back to a default in silence (found 2026-10-19 on connector-cloud's board). The checkpoint's
// `waits_on`/`ship_now` were never shown. Items in states `open`/`here` lost their marks. Five
// items in beat `prd` never rendered. The page showed 0 minutes for every beat.

import { randomBytes } from "node:crypto";
import { seatSnapshot, startAsk, slicesAsk, slicedPieces, goRef } from "./seats.mjs";
import { roleOf } from "./paths.mjs";
import { markdownTables } from "./walkthrough.mjs";
import { accountQuestion, ACCOUNT_NAME, PROVIDER_NAME, ACCOUNT_HEADER, ACCOUNT_OPTIONS, ACCOUNT_DESCRIPTIONS } from "../hooks/harteburn-hook.mjs";

/** [key, label, default timebox in minutes]. `prd` shows in the beat line only when the record has it. */
export const BEATS = [
  ["frame", "Frame", 10], ["ready", "Ready", 15], ["slices", "Slices", 5], ["prd", "PRD panel", null],
  ["build", "Build + prove", null], ["done", "Done review", 10], ["retro", "Retro", 10],
];
/** States of a Done line and of a work item. Open ones stay on the board; finished ones go to the log. */
export const STATE_WORD = { doing: "In progress", blocked: "Blocked", todo: "To do", done: "Done", dropped: "Dropped" };
export const OPEN = ["doing", "blocked", "todo"];
export const FINISHED = ["done", "dropped"];
/** A beat's states: `here` is the current beat. */
export const BEAT_STATES = ["todo", "here", "done", "blocked", "dropped"];
/** Earlier spellings, rewritten on the next render (the record is fixed in place, not only shown). */
export const STATE_ALIASES = { open: "todo", here: "doing" };
export const CHECKPOINT_ALIASES = { waits_on: "waiting", ship_now: "can_ship" };
/** A Done line's kind. An outcome (the default) is what Done means. `found` is a discovery the
 * spec never listed, `mistake` a defect our own change made, `gate` a gate (shown last). */
export const KINDS = ["outcome", "found", "mistake", "gate"];
export const STATUS = ["open", "done", "not done", "closed"];
export const PIECE_KINDS = ["feature", "prod-fix"];

export const KEYS = {
  record: ["id", "title", "project", "status", "opened_at", "closed_at", "updated_at", "done_when", "frame", "roles",
    "beats", "items", "pieces", "pieces_at_slices", "scope", "yours", "checkpoint", "runs", "session_model", "log_count", "work",
    // Retro 2026-10-28 (a 2026-10-28 product retro, ch ratified Change 2): the objective's token budget, set at Frame.
    "budget_tokens",
    // Retro 2026-10-28 (connector-cloud FEA-CC-456, jg ratified Change 3): the providers the objective
    // adds, set at Frame, and Ready's live calls to each ({provider, call, resource, shape, at}).
    "providers", "live_reads",
    // Retro 2026-12-10 (owner ratified): the go-live record.
    "go_live"],
  // `built`: where the work stands proven before production ("stub: kits_admin 17/17"), so the line
  // reads ◐ built, not yet in production, until its own proof makes it done (jg 2026-10-22).
  // `read_by` + `earliest` (retro 2026-10-23, jg ratified): who can read the line's proof
  // ("claude", or "owner" for a page Claude has no login to or a channel it can't read) and the
  // first time it can be read (24 h of runs can't exist on release day). `earliest` is optional, and
  // from WAITS_RULES_FROM it carries `waits_for`, what the proof waits on (jg 2026-10-27: every line
  // got a guessed future date, and RC-DESIGNER's five lines, all proven on release day, could not close).
  done_when: ["text", "state", "kind", "evidence", "proven", "built", "read_by", "earliest", "waits_for", "measured"],
  // The numbered work list the Tech Lead posts in chat, ticked as each lands (jg 2026-10-22).
  work: ["text", "state"],
  // `owner_act` (retro 2026-10-25, jg ratified Change 2): the act only the owner can do that this
  // item waits on ("grant CI read on the ghcr.io copies"); the board refuses it with no Yours line.
  // `regression` "y" | "n" (retro 2026-10-28, connector-cloud FEA-CC-456, jg ratified Change 2): the
  // Prover's tag, did this diff make it (measured against the diff's base).
  item: ["id", "beat", "text", "state", "note", "kind", "owner_act", "regression", "told"],
  // `kind` "prod-fix": a production fix, its own piece, released at once, never riding a feature
  // piece. `replans`: [{at: "<who> <YYYY-MM-DD>", price, why, text?}], the owner's re-price, split
  // or re-scope of a started piece (retro 2026-10-25, jg ratified Change 1).
  // `design` "consult" | "full", `mockup` "<who> YYYY-MM-DD: <link>" (the owner's approved blend),
  // `screens` [{name, fidelity}] (the Designer's verdict per visible screen at Done) (jg 2026-10-27).
  piece: ["n", "text", "check", "price", "timebox", "state", "started_at", "ended_at", "go", "owner_call", "note", "kind", "replans", "design", "mockup", "screens",
    // `holds_back`: a piece added after Slices says what it delays and by how long ("<what> by ~N h").
    "holds_back",
    // `prover_before` "skipped: <owner, YYYY-MM-DD>": the owner's dated call to build a code piece with no Prover run before it.
    "prover_before",
    // `cause`: what the client's own run shows is slow or broken (CAUSE_RULES_FROM).
    "cause"],
  // `replans`: [{at: "<who> YYYY-MM-DD", timebox, why}], a beat's new timebox once it runs past 2×
  // (retro 2026-10-28, jg ratified Change 1).
  beat: ["key", "timebox", "used", "state", "started_at", "ended_at", "replans"],
  checkpoint: ["on_objective", "waiting", "can_ship"],
  scope: ["at", "change", "what", "why", "who", "price"],
  run: ["id", "at", "role", "model", "purpose", "tokens", "minutes"],
  live_read: ["provider", "call", "resource", "shape", "at", "account"],
};

// Retro 2026-10-21 (connector-cloud FEA-CC-452, jg ratified Changes 1, 2 and 7): the board refuses
// a record instead of warning about it. That objective's board warned "record has 8 problems" while
// six updates sat in a key no view showed; it reached 55 open rows; 4 of its 11 Done lines could
// never pass where they said; Build ran 3 days 8 hours with no numbered list; and 43% of the agent
// dispatches never reached the record. A record opened before RULES_FROM keeps the rules it was
// framed under (proven-where, pieces, runs from the ledger); the unknown-key and open-row rules hold
// for every record.
export const RULES_FROM = "2026-10-22";
export const MAX_OPEN_ROWS = 12;
/** Done is outcomes the persona sees, never the build's fixes (retro 2026-10-23, jg ratified: KIT-001's
 * Done grew to 24 lines, 11 of them fixed bugs, "virtually useless"). 8 became 12 (jg 2026-11-29: "8 is
 * arbitrary"; customer B's value report was a 9th outcome the client sees), as the open-row cap. */
export const MAX_DONE_LINES = 12;
export const READ_BY = ["claude", "owner"];
/** Records opened from this date are also held to the 2026-10-23 retro's Done rules. */
export const DONE_RULES_FROM = "2026-10-24";
/** Records opened from this date: a Done line with a time or cost number says, by the end of Slices,
 * which run measured that exact case, or that the number is an estimate (retro 2026-10-26, jg
 * ratified Change 2: OPS-CC-469's docker target moved 5 → 8 → 9 min, each value taken from a run
 * that was not the case the line names). */
export const MEASURED_RULES_FROM = "2026-10-27";
/** Records opened from this date: a full-pass piece starts only with the owner's approved mockup, and
 * the record closes only with the Designer's fidelity verdict on each visible screen (jg 2026-10-27:
 * a website overhaul met every requirement and could not ship as it looked). */
export const DESIGN_RULES_FROM = "2026-10-28";
/** Records opened from this date: a Done line's `earliest` says what the proof waits for (`waits_for`);
 * a line whose proof exists at release has no `earliest` (jg 2026-10-27). */
export const WAITS_RULES_FROM = "2026-10-28";
// A piece added after Slices that started on or after this needs the owner's Go click on the Start question; one
// started before keeps its hand-written dated "go" (PRD-RC-SECURITY-19 ruling 6: old boards stay green). Set to
// noon UTC on the day 0.29.0 was built, after piece 19 of rc-security started (05:28); no hand-written go is written after it.
export const ADDED_GO_UNTIL = "2026-12-29T12:00:00.000Z";
/** The highest piece number the board stamped as started before `iso` (0 when none). */
export const existedBy = (stamps, iso) => Math.max(0, ...Object.entries(stamps?.pieces || {})
  .filter(([, v]) => Date.parse(String(v?.started_at ?? "")) < Date.parse(iso)).map(([k]) => Number(k)).filter(Number.isInteger));
/**
 * Records opened from this time (PRD-RC-FASTER-1, one Go per objective; owner's Go 2026-12-30): a sliced piece (1..N)
 * goes doing only with the owner's Go on the Slices question as the pieces stand now. Only the move to doing is
 * judged: the board stamps `slices_go` on a piece the first time it is doing or done under a matching Slices Go, and
 * a later rewording of another piece never stops it. Records opened before keep today's behaviour (no Go for 1..N).
 */
export const SLICES_GO_FROM = "2026-12-31T00:00:00Z";
/** What a piece's Slices Go stamp binds: its own n, text and check as they stood then. */
const sliceRef = (p) => goRef(["slices-piece", p.n, p.text ?? "", p.check ?? ""]);
/** The board's stamp on a sliced piece that went doing or done under a matching Slices Go (`started`, startGos's
 * set): { at, ref }, ref bound to that piece's own n, text and check, so a rewording of the piece itself voids it
 * and another piece's never does. A piece in any state but doing or done loses it (automated security review of
 * 8d2adc4, M2; of d94ba4a). */
export function stampSlicesGo(rec, stamps, started, now = new Date()) {
  if (!Number.isInteger(stamps?.n)) return;
  for (const p of rec?.pieces || []) {
    const st = stamps.pieces?.[p?.n];
    if (!st || !(p.n >= 1 && p.n <= stamps.n)) continue;
    // Kept only while the piece is doing or done: any other state clears it (automated security review of d94ba4a).
    if (!["doing", "done"].includes(p.state)) { delete st.slices_go; continue; }
    if (["doing", "done"].includes(p.state) && started.has(p.n) && !slicesGoHeld(st, p)) st.slices_go = { at: now.toISOString(), ref: sliceRef(p) };
  }
}
const STRICT_ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const openedBefore = (opened, iso) => STRICT_ISO.test(String(opened ?? "")) && Date.parse(String(opened)) < Date.parse(iso);
const slicesGoHeld = (st, p) => typeof st?.slices_go?.ref === "string" && st.slices_go.ref === sliceRef(p);
export const slicesRefusal = (n) => `Piece ${n} is sliced but has no owner's Go on the Slices question as the pieces stand now: ask them the Go question the board prints.`;
export const addedRefusal = (n) => `Piece ${n} was added after Slices without the owner's Go: ask them the Go question the board prints.`;
/** Records opened from this date: a beat's replan is dated and carries a timebox (retro 2026-10-28, jg
 * ratified Change 1: beats ran past 2× with no replan in 5 retros). Its 2× stop was made informational
 * by jg 2026-11-16: the beat table shows "⚠ over 2×", never a refusal. */
export const BEAT_RULES_FROM = "2026-10-29";
/** Records opened from this date: Frame splits build-and-test from go-live (retro 2026-12-10,
 * owner ratified: a client objective's Done lines all waited on the client's switch-on, so Done
 * could not pass for weeks). Only the go-live record (`go_live: true`)
 * holds a line whose proof waits on a client's switch-on, cut-over or go-live. */
export const SPLIT_RULES_FROM = "2026-12-11";
const AFTER_SWITCH_ON = /\b(switch(?:ed)?[- ]on|cut[- ]?over|go[- ]live)\b/i;
/** Records opened from this date (retro 2026-10-28, connector-cloud FEA-CC-456, jg ratified Changes 2
 * and 3): a regression of our own diff is never deferred, nor put on the triage list; a new provider
 * widens Ready to 60 min and is called live before Slices prices it; a piece added after Slices says
 * what it holds back. A filter dropped 21 correct members and was deferred as "no worse than prod";
 * a provider met only by discovery ran Build 2,319 of 930 min. */
export const LIVE_RULES_FROM = "2026-10-31";
/** A find (a `found` row, or one whose text starts "Found:"). Retro receipts-s1 2026-11-07 (jg
 *  ratified Change 3): asked to fix one deploy bug, the session worked three other finds in turn
 *  without saying so, and jg asked why it was "excessively slow". A find is told to the owner in one
 *  line before it is worked: `told` holds when. Records opened from TOLD_RULES_FROM. */
export const TOLD_RULES_FROM = "2026-11-08";
export const isFind = (i) => i?.kind === "found" || /^\s*found\s*:/i.test(String(i?.text || ""));
export const untold = (i) => isFind(i) && OPEN.includes(i?.state) && !String(i?.told || "").trim();
/** Records opened from this date: a code piece is done only with a Prover run whose purpose starts
 * "Before" and names the piece, dispatched before the piece ended, or with the owner's dated skip
 * (`prover_before`). Retro 2026-11-19, jg ratified Change 3: a product's colour fix (piece 11) skipped
 * that run, and the builder's own guard let 10 of 12 spellings through. */
/** Records opened from this date: Done lines follow releases (retro 2026-12-17, connector-cloud
 * a client go-live, owner ratified Change 1). A 12-16 scope change cut work to "the next
 * release" but changed no Done line, so 9 of 13 lines at the Done review described work never built,
 * while v0.122.0 and v0.123.0 shipped with no Done line of their own. A Done line names the release that
 * proves it by putting the tag ("v0.124.0") in its `text`. A release tag is refused unless at least one
 * Done line names it; once a later version is tagged, a line naming an earlier released version is done,
 * or moved: "dropped", its `evidence` saying where it went, and a scope entry naming "Done line <n>". */
export const RELEASE_RULES_FROM = "2026-12-18";
/** Records opened from this date: a piece that fixes something slow or broken starts only with its cause
 * measured on a client's run (retro 2026-12-29, connector-cloud v0.126.0, staff ratified Change 2: a
 * speed fix was built on a cause seen only on our test store, and the client's run stayed at 11 s). */
export const CAUSE_RULES_FROM = "2026-12-29";
const SLOW_OR_BROKEN = /\b(slow(er|ness|ly)?|speed|fast(er)?|fix(es|ed)?|bugs?|defects?|broken|breaks|fails|failing|crash(es|ed)?)\b/i;
const MEASURED_CAUSE = /^production:\s*run\s+\S+\s+.*\d|^none:\s*\S.{7,}/i;
const VERSION = /(?<![\w.])v(\d+)\.(\d+)\.(\d+)(?!\.?\d|[\w-])/g;
/** The release versions ("v1.2.3") a text names. A pre-release ("v1.2.3-rc1") or a longer number is none. */
export const versionsIn = (text) => [...String(text ?? "").matchAll(VERSION)].map((m) => `v${m[1]}.${m[2]}.${m[3]}`);
/** Is `t` a plain release tag, "v<major>.<minor>.<patch>"? */
export const isReleaseTag = (t) => /^v\d+\.\d+\.\d+$/.test(String(t ?? ""));
/** Compares two release tags by number: negative when `a` is earlier. */
export const cmpVersion = (a, b) => {
  const x = String(a).slice(1).split(".").map(Number), y = String(b).slice(1).split(".").map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
/**
 * Done lines against releases, for a record opened from RELEASE_RULES_FROM. `tags`: the repo's release
 * tags. `tag`: the release being tagged now (the hook, before `git tag`/`git push`), which needs a Done
 * line naming it. Without `tag`, the board's render: the latest of `tags` is the release whose Done
 * review may still be pending; every earlier released version's lines are done or moved.
 */
export function releaseRefusals(rec, { tag, tags = [] } = {}, { stamps } = {}) {
  const out = [];
  if (!rec?.title || String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) < RELEASE_RULES_FROM) return out;
  const lines = rec.done_when || [];
  const released = [...new Set((tags || []).filter(isReleaseTag))];
  if (tag && !lines.some((d) => versionsIn(d?.text).includes(tag))) {
    out.push(`No Done line names ${tag}: every release names the Done lines it proves. Put "${tag}" in the text of each line this release proves (a release that proves none is not this objective's: tag it after this record closes)`);
  }
  const latest = tag || released.slice().sort(cmpVersion).at(-1);
  if (!latest) return out;
  const scopeText = (rec.scope || []).map((s) => `${s?.change || ""} ${s?.what || ""} ${s?.why || ""}`).join("\n");
  lines.forEach((d, k) => {
    const n = k + 1;
    const early = versionsIn(d?.text).filter((v) => released.includes(v) && cmpVersion(v, latest) < 0);
    if (!early.length || d.state === "done") return;
    const where = `Done line ${n} names ${early.join(", ")}, released before ${latest}`;
    const named = new RegExp(`\\bDone line ${n}\\b`, "i").test(scopeText);
    if (d.state === "dropped") {
      if (!String(d.evidence || "").trim() || !named) out.push(`${where}, and is dropped without saying where it went: its "evidence" names where it went ("moved to v0.125.0", "moved to record X"), and a scope entry names "Done line ${n}"`);
      return;
    }
    out.push(`${where}, and is still ${d.state || "todo"}: prove it (state "done" with its evidence), or move it by a scope entry (state "dropped", "evidence" naming where it went, and a scope entry naming "Done line ${n}")`);
  });
  return out;
}
export const PROVER_BEFORE_FROM = "2026-12-08";
const PROVER_SKIPPED = /^skipped\s*:\s*[^\s\d,][^,]*?,?\s+\d{4}-\d{2}-\d{2}\b/i;
/** Does a run's purpose start "Before" and name piece `n`? "Before: piece 3", "before: pieces 2, 3 and 5", "Before: pieces 1-3". */
export function beforePiece(purpose, n) {
  const m = /^\s*before\b.*?\b(?:piece\s+(\d+)\b|pieces\s+(\d+(?:\s*(?:,\s*(?:and\s+)?|and\s+|&\s*|[-–]\s*)\d+)*))/i.exec(String(purpose ?? ""));
  if (!m) return false;
  return (m[1] ?? m[2]).split(/,|and|&/).some((part) => {
    const [from, to = from] = part.split(/[-–]/).map(Number);
    return part.trim() !== "" && n >= from && n <= to;
  });
}
export const READY_PROVIDER_MIN = 60;
export const LIVE_CALLS = ["sign-in", "list", "write"];
const HOLDS_BACK = /\S.*\bby ~\d+(\.\d+)?\s*h\b/;
/** A regression of our own diff (the Prover's "y", or a mistake row) put aside: dropped or blocked. */
export const deferredRegression = (i) => (i?.regression === "y" || i?.kind === "mistake") && ["dropped", "blocked"].includes(i?.state);
export const REGRESSION_COLUMN = /regression of this diff\?/i;
/** The triage list's problems (`docs/triage.md`): each table has the `regression of this diff?` column,
 * and no row is a regression of our own diff (fixed now, inside its piece). */
export function triageRefusals(md) {
  const out = [];
  for (const t of markdownTables(md)) {
    const col = t.head.findIndex((c) => REGRESSION_COLUMN.test(c));
    if (col < 0) out.push(`docs/triage.md: the table "${t.headLine.slice(0, 60)}" has no \`regression of this diff?\` column: add it, each row the Prover's y or n`);
    for (const { cells } of col < 0 ? [] : t.rows) {
      const v = cells[col] ?? "";
      const name = cells.filter((_, i) => i !== col).join(" · ").slice(0, 80);
      if (v === "y") out.push(`docs/triage.md: "${name}" is a regression of this diff: remove the row and fix it inside its piece`);
      else if (v !== "n") out.push(`docs/triage.md: "${name}" says "${v}" for regression of this diff?: y or n, the Prover's tag`);
    }
  }
  return out;
}
export const DESIGNS = ["consult", "full"];
// Two verdicts only: "ships with fixes" passed the old /^ships\b/ (RC-DESIGNER, 2026-10-27).
const FIDELITY = /^(ships\.?\s*$|does not ship\s*:\s*\S)/i;
/** "<who> YYYY-MM-DD: <link>": who approved the blend, when, and where it is. */
const MOCKUP = /^(\S+)\s+(\d{4}-\d{2}-\d{2})\s*:\s*\S/;
/** A time or cost number in a Done line's text: "≤ 9 min", "15 minutes", "68 billed", "2 h", "$40". */
export const NUMBERED = /(\d[\d.,]*\s*(ms|s|sec|secs|seconds|min|mins|minutes|h|hrs|hours|days|billed)\b)|\$\s*\d/i;
const MEASURED = /^(run\s*:\s*\S|estimate\b)/i;
/** Where a Done line is proven; a `proven` value starts with one of these. */
// Retro 2026-10-28 (a 2026-10-28 product retro, ch ratified Change 1): a record opened from this date is refused
// while the ledger shows neither a live hook (a `session` row near or after its opening) nor a run
// recorded by hand for it (`ledger-stop --manual`). That objective's ledger stayed empty for 30 runs.
export const HOOKS_RULES_FROM = "2026-10-29";
export const HOOKS_REFUSAL = "the ledger shows no HarteBurn hook in this session and no run recorded by hand: the plugin's hooks are not running here. Record each role run after its result (`node <plugin>/hooks/harteburn-hook.mjs ledger-stop --manual <role> \"<purpose>\" <tokens> <ms>`) and run board-md.mjs after every record edit";
/** True when the ledger proves runs reach it for `rec`: a session row from a day before its opening on, or a manual row for it. */
export function hooksLive(rec, ledger) {
  const opened = Date.parse(String(rec?.opened_at || "")) || 0;
  return (ledger || []).some((r) => (r?.event === "session" && Date.parse(r.ts) >= opened - 86_400_000) || (r?.manual && r.board === rec?.id));
}

export const PROVEN_WHERE = ["production", "canary", "stub"];
const DATED = /\b\d{4}-\d{2}-\d{2}\b/;
/** Is this record held to the 0.15.0 rules (a Done checklist with proven-where, numbered pieces, runs from the ledger)? */
// A missing or malformed date (not YYYY-MM-DD…) is held too: it never exempts a record (Prover, 2026-10-21).
export const heldToRules = (rec) => {
  const d = String(rec?.opened_at ?? "");
  return !/^\d{4}-\d{2}-\d{2}/.test(d) || d.slice(0, 10) >= RULES_FROM;
};
const isOutcome = (d) => d.kind == null || d.kind === "outcome";
const textOf = (y) => (typeof y === "string" ? y : y?.text || "");
/** A beat's timebox now: its latest dated replan's, else its own, else the beat's default. */
export const currentTimebox = (b) => [...(b?.replans || [])].reverse().find((r) => DATED.test(String(r?.at || "")) && r?.timebox > 0)?.timebox
  ?? b?.timebox ?? BEATS.find(([k]) => k === b?.key)?.[2];
const PROVEN = new RegExp(`^(${PROVEN_WHERE.join("|")})\\s*:\\s*\\S`, "i");

/**
 * What the board refuses, one sentence each, on a normalized record. board-md.mjs shows them at the
 * board's top and exits 1, so the Tech Lead's own command fails until the record is put right.
 * `code(n)`: did piece n change code (board-security.mjs codeChanged)? Without it, every piece counts.
 */
export function refusals(rec, now = Date.now(), { stamps, ledger, accounts = [], code = () => true, tags, startGo = () => false } = {}) {
  const out = [];
  if (!rec?.title) return out;
  // `tags`: the repo's release tags (board-md.mjs reads them); without them, the release rule is not checked.
  if (Array.isArray(tags)) out.push(...releaseRefusals(rec, { tags }, { stamps }));
  const openedDay = String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10);
  if (Array.isArray(ledger) && openedDay >= HOOKS_RULES_FROM && !["done", "closed"].includes(rec.status) && !hooksLive({ ...rec, opened_at: stamps?.opened_at ?? rec.opened_at }, ledger)) out.push(HOOKS_REFUSAL);
  const pieces = rec.pieces || [];
  const keeps = String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= LIVE_RULES_FROM;
  const open = (rec.items || []).filter((i) => OPEN.includes(i.state) || (keeps && deferredRegression(i))).length + pieces.filter((p) => OPEN.includes(p.state)).length;
  if (open > MAX_OPEN_ROWS) out.push(`${open} open rows, more than ${MAX_OPEN_ROWS}: finish or drop some; a find that blocks no piece goes on its priced list, or becomes a piece by the owner's dated go`);
  // Retro 2026-10-25 (jg ratified Change 2): CI's docker job on main was red 8 times over 4 days;
  // "the lasting fix is the owner's" sat in a troubleshooting doc and reached jg only when /done
  // blocked. An item waiting on an owner act is on Yours, for every record.
  (rec.items || []).forEach((i) => {
    if (!OPEN.includes(i.state) || !String(i.owner_act || "").trim()) return;
    const act = String(i.owner_act).trim();
    if (!(rec.yours || []).some((y) => textOf(y).includes(act))) out.push(`"${String(i.text || "").slice(0, 50)}" waits on an owner act: put it on Yours ("${act}: <both sides, with an example>, by <date>")`);
  });
  // Retro 2026-10-25 (jg ratified Change 1): KIT-001's piece 12 ran 2,208 of 120 min after three
  // owner-approved items joined its card, and one "continue" met the 2× stop for good. For every
  // record: a started piece keeps the scope it started with, and each 2× of its current price stops it.
  for (const p of pieces) {
    if (!OPEN.includes(p.state)) continue;
    const at = `Piece ${p.n}`;
    const st = stamps?.pieces?.[p.n];
    const rescoped = [...(p.replans || [])].reverse().find((r) => r?.text)?.text;
    if (st?.text != null && p.text !== st.text && p.text !== rescoped) {
      out.push(`${at}'s scope changed after it started ("${String(st.text).slice(0, 40)}…"): new work opens its own numbered piece with its price and the owner's dated go; or a dated replan carries the new text and price`);
    }
    if (p.kind != null && !PIECE_KINDS.includes(p.kind)) out.push(`${at} has kind "${p.kind}": "feature" or "prod-fix"`);
    if (p.kind === "prod-fix" && !/^production\s*:/i.test(String(p.check || ""))) out.push(`${at} is a production fix: its check is read in production ("check": "production: <the read>")`);
    for (const r of p.replans || []) if (!DATED.test(String(r?.at || "")) || !(r?.price > 0)) out.push(`${at} has a replan without the owner's dated call and a price ({"at": "<who> <YYYY-MM-DD>", "price": <min>, "why": …})`);
  }
  // The Done cap reaches a record framed before it, at its close (retro 2026-10-25: KIT-001 met
  // /done with 22 lines; the 10-23 cap bound only new records).
  const legacy = String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) < DONE_RULES_FROM;
  if (legacy && ["done", "closed"].includes(rec.status)) {
    const outcomes = (rec.done_when || []).filter((d) => isOutcome(d) && d.state !== "dropped").length;
    if (outcomes > MAX_DONE_LINES) out.push(`${outcomes} Done lines, more than ${MAX_DONE_LINES}: merge them into the outcomes the persona sees before /done closes the record`);
  }
  if (!heldToRules({ opened_at: stamps?.opened_at ?? rec.opened_at })) return out;
  if (!rec.done_when?.length) out.push("no Done checklist yet (`done_when`): /frame writes it");

  const doneRules = String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= DONE_RULES_FROM;
  if (doneRules) {
    const lines = rec.done_when || [];
    lines.forEach((d, n) => {
      if (d.kind === "found" || d.kind === "mistake") out.push(`Done line ${n + 1} is a ${d.kind} row: a fix belongs in items with its proof, never in Done (Done is what the persona sees)`);
    });
    const outcomes = lines.filter((d) => isOutcome(d) && d.state !== "dropped").length;
    if (outcomes > MAX_DONE_LINES) out.push(`${outcomes} Done lines, more than ${MAX_DONE_LINES}: Done is the outcomes the persona sees; build checks stay with their pieces`);
    lines.forEach((d, n) => {
      if (!isOutcome(d)) return;
      const where = `Done line ${n + 1}`;
      if (!READ_BY.includes(d.read_by)) out.push(`${where} does not say who can read its proof ("read_by": "claude", or "owner" when it is a page Claude has no login to or a channel it can't read)`);
      const opened = String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10);
      if (d.earliest != null && d.earliest !== "" && !/^\d{4}-\d{2}-\d{2}/.test(String(d.earliest))) out.push(`${where}'s earliest read time is not a date ("earliest": "YYYY-MM-DD[THH:MM]")`);
      else if (d.earliest && opened >= WAITS_RULES_FROM && !String(d.waits_for || "").trim()) out.push(`${where} waits until ${d.earliest}: say what its proof waits for ("waits_for": "a day of runs"), or drop "earliest" when the proof exists at release`);
      if (opened >= SPLIT_RULES_FROM && rec.go_live !== true && AFTER_SWITCH_ON.test(`${d.proven || ""} ${d.waits_for || ""}`)) {
        out.push(`${where} waits on the client's switch-on: its proof belongs to the go-live record (a second record with "go_live": true); this record's Done is what we can prove ourselves (canary, snapshot, the client's preview)`);
      }
      if (d.read_by === "owner" && !(rec.yours || []).some((y) => new RegExp(`\\bDone line ${n + 1}\\b`).test(typeof y === "string" ? y : y?.text || ""))) {
        out.push(`${where} is read by the owner: put it on Yours ("Done line ${n + 1}: <what to look at>, by <date>")`);
      }
    });
    const slicesDone = (rec.beats || []).some((b) => b.key === "slices" && b.state === "done");
    if (slicesDone && String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= MEASURED_RULES_FROM) {
      lines.forEach((d, n) => {
        if (!isOutcome(d) || !NUMBERED.test(String(d.text || ""))) return;
        if (!MEASURED.test(String(d.measured || ""))) out.push(`Done line ${n + 1} has a time or cost number: say which run measured that exact case ("measured": "run: <id or read>"), or mark it "measured": "estimate — reset after the first measured run (owner's go)"`);
      });
    }
    if (["done", "closed"].includes(rec.status)) {
      lines.forEach((d, n) => {
        const t = Date.parse(String(d.earliest || ""));
        if (isOutcome(d) && Number.isFinite(t) && t > now) out.push(`Done line ${n + 1} can't be read before ${d.earliest}: the objective stays open until then`);
      });
    }
  }

  (rec.done_when || []).forEach((d, n) => {
    if (!isOutcome(d)) return;
    const where = `Done line ${n + 1}`;
    if (!d.proven) out.push(`${where} does not say where it is proven ("proven": "production: <the read that shows it>", or canary, or stub)`);
    else if (!PROVEN.test(String(d.proven))) out.push(`${where}: "proven" reads "production: <the read>", "canary: <the run>" or "stub: <the test>", not "${String(d.proven).slice(0, 30)}"`);
  });

  const slices = (rec.beats || []).find((b) => b.key === "slices");
  if (slices?.state === "done" && !pieces.length) out.push("Slices is done but there are no numbered pieces (`pieces`)");
  // N is the board's own stamp (`stamps.n`, see applyStamps), never the record's typed number: a typed
  // 99 once let a piece in with no go, and a typed N skipped this refusal (Prover, 2026-10-21).
  const n = stamps?.n;
  const build = (rec.beats || []).find((b) => b.key === "build");
  if (pieces.length && typeof n !== "number" && (["here", "done"].includes(build?.state) || pieces.some((p) => p.state !== "todo"))) {
    out.push("the pieces are not frozen: mark Slices done (the board then freezes N) before any piece is built");
  }
  // A frozen piece is never removed or renumbered: its clock would pass to whatever takes its number
  // (Lead ruling, 2026-10-21: deleting dropped piece 2 and renumbering 3 turned "200 of 60 min" into 0).
  if (typeof n === "number") {
    for (let k = 1; k <= n; k++) if (!pieces.some((p) => p.n === k)) out.push(`Piece ${k} was removed, but Slices froze ${n} pieces: mark it dropped, never remove or renumber it`);
  }
  // Fail closed: a record is exempt only when its opened_at is strict ISO and earlier than SLICES_GO_FROM; a missing,
  // garbled or loosely parsed one ("garbage 1") is held to the rule (automated security review of 8d2adc4 M1, d94ba4a).
  const slicesGoRule = typeof n === "number" && !openedBefore(stamps?.opened_at ?? rec.opened_at, SLICES_GO_FROM);
  let slicesAsked = false;
  pieces.forEach((p, k) => {
    const at = `Piece ${p.n ?? k + 1}`;
    // One Go per objective (PRD-RC-FASTER-1): the Slices question is printed once, under the first refused piece.
    if (slicesGoRule && Number.isInteger(p.n) && p.n >= 1 && p.n <= n && !["todo", "dropped"].includes(p.state) && !slicesGoHeld(stamps?.pieces?.[p.n], p) && !startGo(p.n)) {
      out.push(slicesAsked ? slicesRefusal(p.n) : `${slicesRefusal(p.n)}\n${slicesAsk(rec.id, slicedPieces(rec, stamps))}`);
      slicesAsked = true;
    }
    if (p.n !== k + 1) out.push(`${at} is row ${k + 1}: pieces are numbered 1..N in order`);
    if (!p.check) out.push(`${at} has no production check (\`check\`)`);
    if (!(p.price > 0)) out.push(`${at} has no price in build minutes (\`price\`)`);
    if (!(p.timebox > 0)) out.push(`${at} has no timebox in minutes (\`timebox\`)`);
    // Retro 2026-10-23 (jg ratified Change 2): KIT-001's pieces went todo → done unseen, so no piece
    // recorded the minutes it used and no price was ever checked against one.
    if (String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= DONE_RULES_FROM && p.state === "done" && !p.started_at) {
      out.push(`${at} is done but never started on the board: mark it "doing" when it starts, so its minutes are measured against its price`);
    }
    if (typeof n === "number" && p.n > n) {
      // Started then, or not started yet and judged now (a render's own clock); or numbered at or below a piece the
      // board stamped as started before the cutoff, so it existed then (pieces are numbered in order: rc-security
      // piece 8, added 2026-10-30 and never started, was relocked by the clock alone).
      const started = Date.parse(String(stamps?.pieces?.[p.n]?.started_at ?? p.started_at ?? ""));
      if ((Number.isFinite(started) ? started : now) < Date.parse(ADDED_GO_UNTIL) || p.n <= existedBy(stamps, ADDED_GO_UNTIL)) {
        if (!DATED.test(String(p.go || ""))) out.push(`${at} was added after Slices without the owner's dated go ("go": "<who> <YYYY-MM-DD>"); an added piece takes the next number (N+1), pieces 1..N keep theirs`);
      } else if (!startGo(p.n)) out.push(`${addedRefusal(p.n)}\n${startAsk(rec.id, p)}`);
    }
    if (String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= CAUSE_RULES_FROM && !["todo", "dropped"].includes(p.state)
      && (p.kind === "prod-fix" || SLOW_OR_BROKEN.test(String(p.text || ""))) && !MEASURED_CAUSE.test(String(p.cause || "").trim())) {
      out.push(`${at} fixes something slow or broken and names no measured cause: read the client's own run first ("cause": "production: run <id>, <number>"), or say why no client run can show it ("cause": "none: <why>")`);
    }
    // A timebox overrun informs, never blocks (jg 2026-11-16: "that rule should be informational,
    // not blocking"; customer B piece 3 was refused at 851 of 210 min mid-release). The board line
    // shows "over" / "⚠ over 2×"; replans and owner calls stay on the record as history.
  });
  if (String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= BEAT_RULES_FROM) {
    for (const b of rec.beats || []) {
      const at = `Beat "${BEATS.find(([k]) => k === b.key)?.[1] || b.key}"`;
      for (const r of b.replans || []) if (!DATED.test(String(r?.at || "")) || !(r?.timebox > 0)) out.push(`${at} has a replan without a dated call and a timebox ({"at": "<who> <YYYY-MM-DD>", "timebox": <min>, "why": …})`);
      // Past 2× its timebox a beat is shown "⚠ over 2×", never refused (jg 2026-11-16).
    }
  }
  if (String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= DESIGN_RULES_FROM) {
    const closing = ["done", "closed"].includes(rec.status);
    pieces.forEach((p, k) => {
      const at = `Piece ${p.n ?? k + 1}`;
      if (p.design != null && !DESIGNS.includes(p.design)) out.push(`${at} has design "${p.design}": "consult" or "full"`);
      if (p.design === "full" && !["todo", "dropped"].includes(p.state)) {
        const approved = MOCKUP.exec(String(p.mockup || "").trim())?.[2];
        const started = String(stamps?.pieces?.[p.n]?.started_at ?? p.started_at ?? "").slice(0, 10);
        if (!approved) out.push(`${at} is a full design pass: it starts only with the owner's approved mockup ("mockup": "<who> YYYY-MM-DD: <link>")`);
        else if (started && approved > started) out.push(`${at}'s mockup is dated ${approved}, after the piece started (${started}): the owner approves the blend before the build`);
      }
      if (p.screens != null && !Array.isArray(p.screens)) out.push(`${at}'s screens is not a list: [{"name": "<screen>", "fidelity": "ships"}]`);
      if (!closing) return;
      (Array.isArray(p.screens) ? p.screens : []).forEach((s) => {
        if (!FIDELITY.test(String(s?.fidelity || "").trim())) out.push(`${at}'s screen "${s?.name || "?"}" has no fidelity verdict from the Designer ("fidelity": "ships", or "does not ship: <why>")`);
      });
    });
  }
  if (String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= LIVE_RULES_FROM) {
    for (const i of rec.items || []) {
      const what = `"${String(i.text || "").slice(0, 50)}"`;
      if (i.regression != null && !["y", "n"].includes(i.regression)) out.push(`${what} has regression "${i.regression}": "y" or "n", the Prover's tag (did this diff make it, measured against the diff's base)`);
      else if (i.regression == null && i.kind === "found" && OPEN.includes(i.state)) out.push(`${what} is a find with no regression tag: add "regression": "y" or "n" (did this diff make it, measured against the diff's base)`);
      if (deferredRegression(i)) out.push(`${what} is a regression of this diff: set its state to todo or doing and fix it inside its piece; it is never dropped or blocked`);
      if (String(stamps?.opened_at ?? rec.opened_at ?? "").slice(0, 10) >= TOLD_RULES_FROM && i.state === "doing" && untold(i)) out.push(`${what} is a find being worked before the owner was told: say it in one line (what, and fix now or after the ask), then set "told": "<YYYY-MM-DD HH:MM>"`);
    }
    const providers = (Array.isArray(rec.providers) ? rec.providers : []).filter((p) => String(p || "").trim());
    const readyBeat = (rec.beats || []).find((b) => b.key === "ready");
    if (providers.length && readyBeat && currentTimebox(readyBeat) < READY_PROVIDER_MIN) {
      out.push(`This objective adds a provider (${providers.join(", ")}): Ready's timebox is ${READY_PROVIDER_MIN} min, not ${currentTimebox(readyBeat)} ("timebox": ${READY_PROVIDER_MIN} on the ready beat)`);
    }
    const slicing = ["here", "done"].includes(slices?.state) || pieces.length > 0;
    if (providers.length && slicing) {
      const reads = Array.isArray(rec.live_reads) ? rec.live_reads : [];
      for (const p of providers) {
        const missing = LIVE_CALLS.filter((c) => !reads.some((r) => r?.provider === p && r?.call === c && String(r?.resource || "").trim() && String(r?.shape || "").trim()));
        if (missing.length) out.push(`Provider "${p}" has no live ${missing.join(", ")} from Ready: before Slices prices pieces, make each call for real, per Done-line resource, through the project's own local client, and log each reply's shape in "live_reads" ({"provider", "call", "resource", "shape", "at"}; a write also its "account")`);
        // Security on 6600ccd (F1): a live write goes only to a test or sandbox account the owner names on
        // Yours, never a customer's or production account: an agent would otherwise write with any key it found.
        for (const r of reads.filter((r) => r?.provider === p && r?.call === "write")) {
          // Named only by the owner's own message (board-security.mjs namedAccounts), never a typed line: a
          // Yours line, the provider's name or one letter all passed a text match (Security F1-r2).
          const acct = String(r?.account || "").trim();
          const named = (accounts || []).some((a) => a?.provider === p && String(a?.account || "") === acct);
          if (!acct || !named) {
            // Retro 2026-11-15 Change 1 (jg 2026-11-16): the owner answers a question by a click, never retypes a line.
            out.push(`Provider "${p}"'s live write ${acct ? `went to "${acct}", an account the owner has not named` : "names no account"}: a live write goes only to a test or sandbox account the owner names, never a customer's or production account; ${acct && !(PROVIDER_NAME.test(p) && ACCOUNT_NAME.test(acct)) ? `the provider and account must be plain names before the owner is asked (provider: letters, digits, spaces, "." and "-", at most 40; account: one token, no space, quote or format character): rename them in "providers" and the write's "account"` : acct ? `ask the owner this question (AskUserQuestion), with no other text:\nquestion: ${accountQuestion(rec.id, p, acct)}\nheader: ${ACCOUNT_HEADER}\noptions: ${ACCOUNT_OPTIONS.join(" / ")}\ndescriptions: ${ACCOUNT_DESCRIPTIONS.map((d) => `"${d}"`).join(" / ")}` : `ask the owner which test account, write it as the write's "account", then ask the question this refusal then shows`}`);
          }
        }
      }
    }
    if (typeof n === "number") {
      for (const p of pieces) if (p.n > n && !HOLDS_BACK.test(String(p.holds_back || ""))) out.push(`Piece ${p.n} was added after Slices: say what it holds back and by how long, for the owner ("holds_back": "<what> by ~<n> h")`);
    }
  }
  if (openedDay >= PROVER_BEFORE_FROM) {
    for (const p of pieces) {
      if (p.state !== "done" || PROVER_SKIPPED.test(String(p.prover_before ?? "").trim()) || !code(p.n)) continue;
      const ended = Date.parse(String(p.ended_at ?? "")) || now;
      if ((rec.runs || []).some((r) => r?.role === "prover" && beforePiece(r.purpose, p.n) && Date.parse(String(r.at ?? "")) <= ended)) continue;
      out.push(`Piece ${p.n} changed code and is done with no Prover run before it: run \`/prove before\` ahead of each build, described "Before: piece ${p.n}" (if it ran, put that in the run's "purpose"); to go without, the owner's call is "prover_before": "skipped: <owner, YYYY-MM-DD>" on the piece`);
    }
  }
  // A run is the ledger's, never typed (Lead close-out, 2026-10-21): a typed run sits beside the
  // ledger's copy of the same dispatch and is counted twice; 0.14.0's /frame told the Tech Lead to type them.
  const seen = new Set();
  (rec.runs || []).forEach((r, k) => {
    if (r.id && seen.has(r.id)) out.push(`Run ${k + 1} repeats run ${r.id}: each dispatch is one run; remove the copy`);
    if (r.id) seen.add(r.id);
    if (!r.id) out.push(`Run ${k + 1} (${r.role || "?"}: ${String(r.purpose || "").slice(0, 40)}) has no id: runs come from the ledger; put its tokens and minutes on the ledger's run, then remove this one`);
  });
  return out;
}

/**
 * The board's own stamps (Lead ruling, 2026-10-21): rule inputs the board witnessed itself, kept in
 * a store only board-md.mjs writes (`<git dir>/harteburn/stamps-<id>.json`), never the record the
 * Tech Lead edits. The board never trusts a value an ordinary edit can change; a deliberate edit is
 * shown, not stopped (no file can stop one: the Tech Lead writes the record, the git dir and the
 * plugin). `s` is that store, changed in place:
 * - `opened_at`: the record's date as the board first saw it; a later typed change is refused;
 * - `n`: N, the piece count when Slices first reads done, never a typed number;
 * - `opened_head`: the commit HEAD was at when the board first saw the record;
 * - `opened_local`, and each piece's `from_local` and `end_local`: the session files' hashes (`local`,
 *   from board-security.mjs sessionFiles) beside each head stamp, copied and kept the same way;
 * - `pieces[n]`: each piece's first in-progress time and commit (`head`), the commit its range starts
 *   from (`from_head`), its finished time and commit (`end_head`), and the Security verdicts the board
 *   saw (`security`, `refused`); all but the start, `from_head`, `from_local` and `refused` are cleared
 *   if it reopens.
 * The record's copies are rewritten from the store, so editing or deleting a stamp changes nothing,
 * and an open piece's minutes run from its first start, unless it was parked and restarts (below). Returns the problems it found.
 */
export function applyStamps(rec, s, now = new Date(), { head, local, securityRuns, startsAtHead, dirty } = {}) {
  const out = [];
  const at = now.toISOString();
  const fresh = s.opened_at == null;
  if (fresh) {
    s.opened_at = rec.opened_at ?? at;
    // The commit HEAD was at when the board first saw the record: the first piece's range starts here,
    // so no commit before a piece reads doing falls outside every piece (rc-security piece 3, round 8).
    if (head) s.opened_head = head;
  }
  // The hashes of the session files git does not show (board-security.mjs sessionFiles), beside each
  // head stamp. A store from before them gets an empty one, never the disk now, which could already
  // hold the change: every session file then needs one verdict (automated review of 5e607c4).
  if (local && s.opened_local == null) s.opened_local = fresh ? local : {};
  // A typed copy is named, then rewritten from the store, so no reader (the runs import, the piece
  // lines) ever sees it (Lead ruling, 2026-10-21: a typed newer date had imported runs for good).
  if (rec.opened_at != null && rec.opened_at !== s.opened_at) out.push(`\`opened_at\` read ${rec.opened_at}, but the board first saw this record opened ${s.opened_at}: put back`);
  rec.opened_at = s.opened_at;
  if (!heldToRules({ opened_at: s.opened_at })) return out;
  s.pieces ||= {};
  for (const p of rec.pieces || []) {
    if (p.n == null) continue;
    const st = (s.pieces[p.n] ||= {});
    // A started piece set back to todo is parked (rc-security piece 4-0). Judged here, before a todo
    // piece's security stamp is cleared below: one that saw a verdict is never re-stamped.
    if (p.state === "todo" && st.started_at) st.parked = st.parked !== false && !st.security && !st.refused?.length;
    // The commit a piece started from (rc-security piece 3): its diff is head..HEAD. Passed in by
    // the caller, so this stays pure; a piece started before 0.23.2 has none and is never held.
    if (p.state === "doing" && !st.started_at) {
      st.started_at = at;
      if (head) st.head = head;
    }
    // A parked piece restarts at its restart, only when a later piece started from its own start
    // commit and range start (so it has no commit of its own): its old range then sits in that later
    // piece's, which ends here, and nothing leaves every range (Architect, round 8). A Security run on
    // this record between the two starts could be this piece's alone, so it keeps its start; with no
    // list of runs, so does every piece (automated review of d5fa721).
    if (p.state === "doing" && st.parked != null) {
      const begun = Date.parse(String(st.started_at));
      const later = st.parked && head && Array.isArray(securityRuns) && (rec.pieces || []).some((q) => {
        const sq = s.pieces[q.n];
        const next = Date.parse(String(sq?.started_at ?? ""));
        return q.n !== p.n && sq?.head === st.head && sq.from_head === st.from_head && next > begun &&
          !securityRuns.some((ts) => !(Date.parse(ts) < begun || Date.parse(ts) >= next));
      });
      if (later) {
        st.started_at = at;
        st.head = st.from_head = head;
        if (local) st.from_local = local;
        else delete st.from_local;
      }
      delete st.parked;
    }
    // The Done lines, scope and architecture commit this piece started with (hb-seats-1 piece 4).
    // Stamped once: a piece already underway gets today's tree, and only a later edit is held.
    if (st.started_at && !st.seat) st.seat = seatSnapshot(rec, head || st.head || "");
    // The scope a piece started with (retro 2026-10-25, Change 1); a dated replan's text is the new one.
    if (st.started_at && st.text == null) st.text = p.text ?? "";
    const rescoped = [...(p.replans || [])].reverse().find((r) => r?.text && DATED.test(String(r?.at || "")) && r?.price > 0)?.text;
    if (rescoped && p.text === rescoped) st.text = rescoped;
    // A done piece ends only once the project folder holds no uncommitted code (`dirty`, from
    // board-security.mjs uncommittedCode, passed in so this stays pure): its end commit then carries its
    // work, and the next piece starts after it. Until then it has no end, and its range runs open, over
    // any piece started meanwhile (Architect, subfolder range, 2026-12-13: hb-ledger-swap piece 1's code
    // landed in piece 2's range).
    if (p.state === "done" && !st.ended_at && dirty?.length) {
      const more = dirty.length > 5 ? ` and ${dirty.length - 5} more` : "";
      out.push(`Piece ${p.n} is marked done with code not yet committed (${dirty.slice(0, 5).join(", ")}${more}): commit it, and the piece ends at that commit; until then it has not ended`);
      delete st.end_head;
      delete st.end_local;
    } else if (FINISHED.includes(p.state)) {
      const endsNow = !st.ended_at;
      st.ended_at ||= at;
      // The commit a piece ended at: the next piece's range starts there.
      if (head && !st.end_head) st.end_head = head;
      if (local && !st.end_local) st.end_local = endsNow ? local : {};
    } else {
      delete st.ended_at;
      delete st.end_head;
      delete st.end_local;
      delete st.code;
      delete st.code_closed;
      delete st.security; // a reopened piece needs a fresh verdict; a refusal it saw stays (securityCheck drops it once the code changes)
    }
    if (st.started_at) p.started_at = st.started_at;
    else delete p.started_at;
    if (st.ended_at) p.ended_at = st.ended_at;
    else delete p.ended_at;
  }
  // The commit each piece's range starts from (Architect ruling on Security round 14): the end commit
  // of the piece that ended last at or before it started, else the opening. Stamped once, after the
  // loop so a piece ending in this same render counts, and never recomputed: reopening an earlier piece
  // moves its ended_at, and a moving start dropped a standing refusal. A store without one is backfilled.
  for (const p of rec.pieces || []) {
    const st = s.pieces[p.n];
    if (!st?.head || (st.from_head && (st.from_local || !local))) continue;
    const begun = Date.parse(String(st.started_at ?? ""));
    let latest = -Infinity, prev = null;
    for (const q of rec.pieces || []) {
      const sq = s.pieces[q.n];
      const ended = Date.parse(String(sq?.ended_at ?? ""));
      if (q.n === p.n || !sq?.end_head || !(ended <= begun) || ended <= latest) continue;
      latest = ended;
      prev = sq;
    }
    // An earlier end off this piece's history (squash-merged) whose open pieces all hold at this head:
    // the piece starts at its head, with the session files as they are now (board-security.mjs startsAtOwnHead).
    if (!st.from_head && prev?.end_head && startsAtHead?.(p.n, prev.end_head, st.head)) {
      st.from_head = st.head;
      if (local) st.from_local = local;
    }
    // Copied the same way, from the same piece, and never recomputed (from_local, beside from_head).
    if (!st.from_head) st.from_head = prev?.end_head ?? s.opened_head;
    if (!st.from_head) delete st.from_head;
    if (local && !st.from_local) st.from_local = prev?.end_local ?? s.opened_local ?? {};
  }
  const slices = (rec.beats || []).find((b) => b.key === "slices");
  if (s.n == null && slices?.state === "done" && rec.pieces?.length) {
    s.n = rec.pieces.length;
    s.n_at = at;
  }
  if (typeof s.n === "number") {
    if (rec.pieces_at_slices != null && rec.pieces_at_slices !== s.n) out.push(`\`pieces_at_slices\` read ${rec.pieces_at_slices}, but Slices froze ${s.n} (the piece count when Slices first read done): put back; N moves only by an added piece with the owner's dated go`);
    rec.pieces_at_slices = s.n;
  }
  return out;
}

/** A ledger row's identity: the hook's own id (0.15.0), else, for an older row, its time, session,
 * role and prompt hash together. Never its time alone: parallel dispatches share a millisecond
 * (connector-cloud's ledger, 2026-10-21: 478 rows, 450 distinct times; all 478 distinct this way). */
export const ledgerId = (row) => row?.id || `${row?.ts}|${row?.session ?? ""}|${row?.role ?? ""}|${row?.prompt_sha256 ?? ""}`;

/**
 * The record's runs, from the dispatch ledger (retro 2026-10-21, Change 7): each ledger row the
 * hook tagged with this record's id becomes a run once, by its identity (`id`), so no run is
 * written by hand and none is lost. Only for a record held to the 0.15.0 rules: an older record's
 * runs were written by hand, and importing would count them twice. Returns how many it added.
 */
export function runsFromLedger(rec, ledgerRows) {
  if (!rec?.id || !heldToRules(rec)) return 0;
  rec.runs ||= [];
  const have = new Set(rec.runs.map((r) => r.id).filter(Boolean));
  let added = 0;
  for (const row of ledgerRows || []) {
    if (row?.board !== rec.id || !row.ts) continue;
    // Only a dispatch is a run: every other row carries an event (a stop, a touch, an accept, an account,
    // a session, a go, an unlock), as board-security reads them (Architect on b16b770: an unlock row became a run).
    if (row.event != null) continue;
    const id = ledgerId(row);
    if (have.has(id)) continue;
    rec.runs.push({
      id,
      at: row.ts,
      role: roleOf(row.role) || String(row.role || "general-purpose"),
      model: row.model || "inherit",
      purpose: row.description || "",
      ...(row.tokens != null && { tokens: row.tokens }),
      ...(row.minutes != null && { minutes: row.minutes }),
    });
    have.add(id);
    added++;
  }
  // A run's end fills its tokens and minutes (retro 2026-10-28, jg ratified Change 3: 12 of 15 runs
  // showed none). A stop row joins its dispatch by the dispatch's id (`dispatch`), else by the
  // subagent's id both rows carry (`agent_id`); a value already on the run is never overwritten.
  const byAgent = new Map();
  for (const row of ledgerRows || []) if (row?.event !== "stop" && row?.agent_id) byAgent.set(row.agent_id, ledgerId(row));
  const empty = (v) => v == null || v === "";
  for (const row of ledgerRows || []) {
    if (row?.event !== "stop") continue;
    const id = row.dispatch || byAgent.get(row.agent_id);
    const run = id && rec.runs.find((r) => r.id === id);
    if (!run) continue;
    if (empty(run.tokens) && row.tokens != null) run.tokens = row.tokens;
    if (empty(run.minutes) && row.minutes != null) run.minutes = row.minutes;
  }
  return added;
}

/**
 * Gives every item that has none a new random id, and says whether it added any. The caller writes
 * the record back BEFORE anything is logged, so a crash between the log and the record replays
 * with the same ids and logs nothing twice. Never derived from the text: two items with the same
 * beat and text are two items (Prover 2026-10-19; a hashed id lost the second, as v0.53.0 lost
 * 13 of 14 checks with one name).
 */
export function assignIds(rec) {
  let added = 0;
  // The record's own id names its log file. A record from before 0.12.0 has none: it gets one from
  // its title, saved with the item ids, so the log's name never changes later (Prover 2026-10-19:
  // setting it by hand afterwards would have started a second, empty log).
  if (rec && !rec.id) { rec.id = slugOf(rec.title); added++; }
  for (const i of rec?.items || []) if (!i.id) { i.id = randomBytes(5).toString("hex"); added++; }
  return added;
}

/** A title as a file-name-safe id. */
export function slugOf(s) {
  return String(s || "objective").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "objective";
}

const unknownKeys = (obj, allowed, where, out) => {
  for (const k of Object.keys(obj || {})) if (!allowed.includes(k)) out.push(`unknown key "${k}" in ${where}`);
};

/**
 * Returns a normalized copy of the record and a warning for each value the schema does not know.
 * It never throws, and it never drops data: an unknown key stays in the record and is named.
 */
export function normalize(rec) {
  const warnings = [];
  const o = structuredClone(rec || {});
  unknownKeys(o, KEYS.record, "the record", warnings);
  if (o.status && !STATUS.includes(o.status)) warnings.push(`unknown status "${o.status}"`);
  const fixState = (x, where) => {
    if (x.state in STATE_ALIASES) x.state = STATE_ALIASES[x.state];
    if (x.state == null) x.state = "todo";
    if (!(x.state in STATE_WORD)) warnings.push(`unknown state "${x.state}" on ${where}`);
  };
  (o.done_when || []).forEach((d, n) => {
    const where = `Done line ${n + 1}`;
    unknownKeys(d, KEYS.done_when, where, warnings);
    fixState(d, where);
    if (d.kind != null && !KINDS.includes(d.kind)) warnings.push(`unknown kind "${d.kind}" on ${where}`);
  });
  (o.work || []).forEach((w, n) => {
    const where = `work item ${n + 1}`;
    unknownKeys(w, KEYS.work, where, warnings);
    fixState(w, where);
  });
  (o.items || []).forEach((i, n) => {
    const where = `item ${n + 1}`;
    unknownKeys(i, KEYS.item, where, warnings);
    fixState(i, where);
    if (i.beat != null && !BEATS.some(([k]) => k === i.beat)) warnings.push(`unknown beat "${i.beat}" on ${where}`);
    if (i.kind != null && !KINDS.includes(i.kind)) warnings.push(`unknown kind "${i.kind}" on ${where}`);
  });
  (o.pieces || []).forEach((p, n) => {
    const where = `piece ${p.n ?? n + 1}`;
    unknownKeys(p, KEYS.piece, where, warnings);
    fixState(p, where);
  });
  (o.beats || []).forEach((b, n) => {
    unknownKeys(b, KEYS.beat, `beat ${n + 1}`, warnings);
    if (b.state === "open") b.state = "todo";
    if (!BEATS.some(([k]) => k === b.key)) warnings.push(`unknown beat "${b.key}"`);
    if (b.state != null && !BEAT_STATES.includes(b.state)) warnings.push(`unknown state "${b.state}" on beat "${b.key}"`);
  });
  if (o.checkpoint) {
    for (const [old, now] of Object.entries(CHECKPOINT_ALIASES)) {
      if (old in o.checkpoint) {
        if (o.checkpoint[now] == null) o.checkpoint[now] = o.checkpoint[old];
        delete o.checkpoint[old];
      }
    }
    unknownKeys(o.checkpoint, KEYS.checkpoint, "the checkpoint", warnings);
  }
  (o.scope || []).forEach((s, n) => unknownKeys(s, KEYS.scope, `scope change ${n + 1}`, warnings));
  (o.runs || []).forEach((r, n) => unknownKeys(r, KEYS.run, `run ${n + 1}`, warnings));
  (Array.isArray(o.live_reads) ? o.live_reads : []).forEach((r, n) => unknownKeys(r, KEYS.live_read, `live read ${n + 1}`, warnings));
  return { record: o, warnings };
}

/** Open first: in progress, blocked, to do; then done, then dropped. Gates last. Stable within a state. */
export function doneOrder(lines) {
  const order = ["doing", "blocked", "todo", "done", "dropped"];
  // An unknown state sorts last (it is named in the drift line), as in Open work.
  const rank = (d) => (d.kind === "gate" ? 10 : 0) + ((order.indexOf(d.state ?? "todo") + 6) % 6);
  return lines.map((d, n) => [d, n]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([d]) => d);
}

/** A beat's minutes: from its stamps when it has them (retro 2026-10-17, R1), else the typed number. */
export function beatMinutes(b, now = Date.now()) {
  if (b?.started_at) return Math.round(((b.ended_at ? Date.parse(b.ended_at) : now) - Date.parse(b.started_at)) / 60000);
  return b?.used ?? 0;
}
