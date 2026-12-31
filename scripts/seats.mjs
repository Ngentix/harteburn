// Team seats on the license (hb-seats-1 piece 4).
//
// A Team license names one person and the seats the service signed for them. The plugin holds
// no private key: it only checks a signature. Cloud, and a license that is not Team, is unchanged.
//
// A sign-off is the Go question (PRD-RC-SECURITY-19, jg 2026-12-28: "I absolutely do not want the 'type it'
// concept"): a click on a fixed question that ends with a Ref over the exact text it showed. The hook copies
// the verified seats into the ledger row; a later check trusts the signature, not the row's other fields. A
// builder's Go does not stand in for the product owner or the architecture owner; it is shown as their own.

import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

export const SEAT_PAGE = "docs/roles.md#team-seats";

/** The service's seat-signing public key (SPKI DER, base64), pinned here: an environment variable a
 * project's settings can set would let anyone sign their own seats (F2, Security on 4edfbd9..0558cd5).
 * Empty until the production key is minted: then no seat verifies, as the service signs none. */
export const SEAT_PUBLIC_KEY = "";

export function seatRefusal(text) {
  return `${text} (${SEAT_PAGE})`;
}

export const ROLES = Object.freeze({
  "product-owner": "the product owner",
  "architecture-owner": "the architecture owner",
  "security-owner": "the security owner",
  "builder": "its builder",
  "reader": "a reader",
  "admin": "an admin",
});

const NAMED = Object.freeze({
  doneLines: "a Done-line change",
  scope: "a scope change",
  architecture: "an architecture-doc change",
  accept: "a risk accept",
});

/** The bytes the service signs. Extra fields on the seat never enter them. */
export function canonical(orgId, seat) {
  return `${orgId}\n${seat.person}\n${seat.role}\n${seat.exp}`;
}

function keyOf(key, kind) {
  if (!key) return null;
  if (typeof key !== "string") return key;
  if (kind === "public" && !key.includes("BEGIN")) return createPublicKey({ key: Buffer.from(key, "base64"), format: "der", type: "spki" });
  return kind === "private" ? createPrivateKey(key) : createPublicKey(key);
}

/** A seat entry the license file can store. `exp` is an ISO time. */
export function signSeat(privateKey, orgId, seat) {
  const body = { person: String(seat.person), role: String(seat.role), exp: String(seat.exp) };
  const sig = sign(null, Buffer.from(canonical(orgId, body)), keyOf(privateKey, "private")).toString("base64url");
  return { ...body, sig };
}

/** True when this seat was signed for `orgId`, names a known role, and has not expired. */
export function seatVerifies(publicKey, orgId, seat, now = Date.now()) {
  if (!seat || typeof seat.person !== "string" || typeof seat.role !== "string" || typeof seat.exp !== "string" || typeof seat.sig !== "string") return false;
  if (!ROLES[seat.role] || !orgId) return false;
  const exp = Date.parse(seat.exp);
  if (!Number.isFinite(exp) || exp <= now) return false;
  const pub = keyOf(publicKey, "public");
  if (!pub) return false;
  try {
    return verify(null, Buffer.from(canonical(orgId, seat)), pub, Buffer.from(seat.sig, "base64url"));
  } catch {
    return false;
  }
}

/** The signed seats on this license that still verify, for its org and no other. */
export function verifiedSeats(license, publicKey, now = Date.now()) {
  const orgId = license?.org_id;
  return (Array.isArray(license?.seats) ? license.seats : []).filter((s) => seatVerifies(publicKey, orgId, s, now));
}

/** The seats this license's person still holds. Another person's seat on the same file does not count. */
export function actorSeats(license, publicKey, now = Date.now()) {
  const person = license?.person;
  if (!person) return [];
  return verifiedSeats(license, publicKey, now).filter((s) => s.person === person);
}

/** The one seat this license's person still holds, or null. */
export function actorSeat(license, publicKey, now = Date.now()) {
  return actorSeats(license, publicKey, now)[0] || null;
}

/** What a piece started with. The board stamps this once, then a later edit is a change. */
export function seatSnapshot(rec, arch = "") {
  return {
    done: JSON.stringify(rec?.done_when ?? []),
    scope: JSON.stringify(rec?.scope ?? []),
    ...(arch ? { arch } : {}),
  };
}

// ---------- The Go question (PRD-RC-SECURITY-19 part c; Product's words) ----------

export const GO_HEADER = "Go";
export const GO_OPTIONS = ["Go", "Not yet"];
export const GO_START_DESCRIPTIONS = ["Claude builds this piece. Your answer is kept as the record that you agreed.", "Nothing is built. Tell Claude what to change."];
// The Slices form's answers (PRD-RC-FASTER-1, one Go per objective): one click starts every sliced piece.
export const GO_SLICES_DESCRIPTIONS = ["Claude builds these pieces, one after another. Your answer is kept as the record that you agreed.", "Nothing is built. Tell Claude what to change."];
export const GO_CHANGE_DESCRIPTIONS = ["You agree with this change, so the piece can be Done with it.", "The piece cannot be Done until you choose Go or the change is undone."];
export const GO_MAX = 600;
const LINE_MAX = 160, LINES_SHOWN = 3;
/** The first 12 hex of sha256 over what the question showed: a Go counts only while the board recomputes it. */
export const goRef = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 12);
/** Builder text in a consent question: printable ASCII, " as ', no backticks or brackets, one line, cut at `max`. */
export const goText = (t, max = LINE_MAX) => {
  const s = [...String(t ?? "").replace(/`/g, "").replace(/"/g, "'")].map((c) => (/^[\x20-\x7e]$/.test(c) ? c : "?")).join("")
    .replace(/ {2,}/g, " ").replace(/\[/g, "(").replace(/\]/g, ")").replace(/:\/\//g, ": //");
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
};
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = (iso) => { const d = new Date(Date.parse(String(iso ?? ""))); return Number.isNaN(d.getTime()) ? "an unrecorded date" : `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

/** The Start form: a piece the owner agrees to build (an added piece's go; the charter's first piece). */
export const startQuestion = (board, piece) =>
  `Start building ${board} piece ${piece.n}: "${goText(piece.text)}"? Its Done lines are on the board. Ref ${goRef(["start", board, piece.n, piece.text ?? "", piece.check ?? ""])}.`;

/**
 * The sliced pieces as they stand now: 1..N, N the count Slices froze (the board's stamp `stamps.n`, else the
 * record's copy `pieces_at_slices`); [] before Slices. The one filter the board's refusal, `--slices-question` and
 * startGos all use, so the question each builds is the same and an added piece (n > N) is never in it.
 */
export function slicedPieces(rec, stamps) {
  const n = Number.isInteger(stamps?.n) ? stamps.n : rec?.pieces_at_slices;
  if (!Number.isInteger(n) || n < 1) return [];
  return (rec?.pieces || []).filter((p) => Number.isInteger(p?.n) && p.n >= 1 && p.n <= n);
}
/**
 * The Slices form (PRD-RC-FASTER-1, one Go per objective): one question that starts every sliced piece, 1..N, asked
 * once at Slices. `pieces` are the sliced pieces as they stand now. Its Ref is goRef(["slices", board,
 * [[n, text, check], ...]]), so a reworded piece or check, or another record, makes a different question and an
 * earlier click on it counts for nothing. Each piece is shown "n: text", cut so the question fits GO_MAX; the whole
 * text and check of each are printed under it (slicesAsk).
 */
export function slicesQuestion(board, pieces) {
  const ps = (pieces || []).filter((p) => p && Number.isInteger(p.n));
  const ref = goRef(["slices", board, ps.map((p) => [p.n, p.text ?? "", p.check ?? ""])]);
  // One sliced piece reads "the one sliced piece ... Its", more read "all N sliced pieces ... Their"; goForm knows both.
  const build = (list) => (ps.length === 1
    ? `Start building the one sliced piece of ${board}: ${list}. Its Done lines are on the board. Ref ${ref}.`
    : `Start building all ${ps.length} sliced pieces of ${board}: ${list}. Their Done lines are on the board. Ref ${ref}.`);
  for (let max = LINE_MAX; max >= 8; max--) {
    const q = build(ps.map((p) => `${p.n}: ${goText(p.text, max)}`).join("; "));
    if (q.length <= GO_MAX) return q;
  }
  return build(`pieces ${ps.map((p) => p.n).join(", ")}, each named on the board`);
}
/** How the Slices question is asked: the question, then every sliced piece's whole text and check, escaped JSON. */
export const slicesAsk = (board, pieces) =>
  goAsk(slicesQuestion(board, pieces), GO_SLICES_DESCRIPTIONS,
    (pieces || []).filter((p) => p && Number.isInteger(p.n)).map((p) => `- piece ${p.n} text: ${asciiJson(p.text ?? "")}\n  check: ${asciiJson(p.check ?? "")}`).join("\n"));

const doneShown = (d) => (d && typeof d === "object" && typeof d.text === "string" ? d.text : JSON.stringify(d));
const scopeShown = (s) => (s && typeof s === "object" ? [s.change, s.what].filter((x) => typeof x === "string" && x).join(": ") || JSON.stringify(s) : JSON.stringify(s));
// The fields that changed are named with their values on both sides, beyond the text a line shows (automated
// review of 47b7205 F1, of c681ba0 F1): an added or removed entry names all of its other fields. A shown key is
// skipped only while it is a string (or absent) on both sides (automated review of 50b5f13, F1).
const SHOWN_KEYS = { done: ["text"], scope: ["change", "what"] };
const plainKey = (a, b, k) => [a?.[k], b?.[k]].every((v) => v === undefined || typeof v === "string");
const fieldsOf = (a, b, skip) => [...new Set([...Object.keys(a && typeof a === "object" ? a : {}), ...Object.keys(b && typeof b === "object" ? b : {})])]
  .filter((k) => !(skip.includes(k) && plainKey(a, b, k)) && JSON.stringify(a?.[k]) !== JSON.stringify(b?.[k])).sort();
const withFields = (x, keys) => (keys.length ? ` (${keys.map((k) => `${k}: ${JSON.stringify(x?.[k] ?? null)}`).join(", ")})` : "");
// Each changed entry as [before, now], each null (none) or { text, fields }.
const changedEntries = (before, now, shown, skip) => {
  const out = [];
  for (let i = 0; i < Math.max(before.length, now.length); i++) {
    if (JSON.stringify(before[i]) === JSON.stringify(now[i])) continue;
    const keys = fieldsOf(before[i], now[i], skip);
    const side = (list, x) => (i < list.length ? { text: shown(x), fields: withFields(x, keys) } : null);
    out.push([side(before, before[i]), side(now, now[i])]);
  }
  return out;
};
const sideText = (x, max) => (x ? `"${goText(x.text, max)}"${goText(x.fields, Infinity)}` : "(none)");
const changedPairs = (before, now, shown, skip) => changedEntries(before, now, shown, skip).map(([b, n]) => [`Before: ${sideText(b, LINE_MAX)}`, `Now: ${sideText(n, LINE_MAX)}`]);
// Lossless and unambiguous: JSON, with anything outside printable ASCII as \uXXXX (automated review of c681ba0 F2,
// of 50b5f13 F3: a quote inside a text can no longer pose as the end of it).
const asciiJson = (x) => JSON.stringify(x === undefined ? null : x).replace(/[^\x20-\x7e]/gu, (c) => [...c].flatMap((ch) => Array.from({ length: ch.length }, (_, i) => `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`)).join(""));
const wholeEntries = (before, now) => {
  const out = [];
  for (let i = 0; i < Math.max(before.length, now.length); i++) {
    if (JSON.stringify(before[i]) === JSON.stringify(now[i])) continue;
    out.push(`- Before: ${i < before.length ? asciiJson(before[i]) : "(none)"}`, `  Now: ${i < now.length ? asciiJson(now[i]) : "(none)"}`);
  }
  return out;
};
/**
 * Everything a change question binds, whole: each changed entry as escaped JSON, before and now. Printed under every
 * Go question the board asks of a change, so the question's short form hides nothing its Ref binds (automated review
 * of 47b7205 F1, c681ba0 F1-F2, 50b5f13 F1-F3).
 */
export function changeInFull({ done = null, scope = null }) {
  return [
    ...(done ? ["Done lines:", ...wholeEntries(done.before, done.now)] : []),
    ...(scope ? ["What it covers:", ...wholeEntries(scope.before, scope.now)] : []),
  ].join("\n");
}
/** The architecture form's whole list: each changed path and its blob id ("deleted" when gone), escaped JSON. */
export const archInFull = (files) => ["Architecture pages:", ...files.map((f) => `- ${asciiJson(f.path)} ${asciiJson(f.blob)}`)].join("\n");
/** How the Start question is asked: the question, then the whole text and check its Ref binds, escaped JSON
 * (automated review of f19edd9: the question cuts the text and names no check). */
export const startAsk = (board, piece) =>
  goAsk(startQuestion(board, piece), GO_START_DESCRIPTIONS, `- text: ${asciiJson(piece.text ?? "")}\n- check: ${asciiJson(piece.check ?? "")}`);
/** True when `question` shows every change: no line cut, none left out (the whole list is printed under it anyway). */
export const showsAll = (question) => !/\.\.\."|^and \d+ more on the board$/m.test(question);
/**
 * The Done lines form, the scope form, or both in one question (the product owner's): `done` and `scope` are
 * { before, now } lists, or null when that part did not change. At most 3 changed lines, the rest counted.
 */
export function changeQuestion(board, n, { done = null, scope = null }) {
  const blocks = [
    done && { lead: `The Done lines of ${board} piece ${n} changed after it started.`, pairs: changedPairs(done.before, done.now, doneShown, SHOWN_KEYS.done) },
    scope && { lead: `What ${board} covers changed after piece ${n} started.`, pairs: changedPairs(scope.before, scope.now, scopeShown, SHOWN_KEYS.scope) },
  ].filter(Boolean);
  const ref = goRef(["change", board, n, done && [done.before, done.now], scope && [scope.before, scope.now]]);
  const end = `${done && !scope ? "Go with the new Done lines?" : "Go with this change?"} Ref ${ref}.`;
  const total = blocks.reduce((k, b) => k + b.pairs.length, 0);
  const build = (take) => {
    let left = take;
    const lines = blocks.flatMap((b) => { const shown = b.pairs.slice(0, Math.max(0, left)); left -= shown.length; return [b.lead, ...shown.flat()]; });
    if (take < total) lines.push(`and ${total - take} more on the board`);
    return [...lines, end].join("\n");
  };
  let take = Math.min(LINES_SHOWN, total);
  while (take > 0 && build(take).length > GO_MAX) take--;
  return build(take);
}
/** The architecture form: `files` the changed docs/architecture pages, [{ path, blob }] sorted by path. */
export function archQuestion(board, n, files) {
  const names = files.map((f) => goText(String(f.path).replace(/^docs\/architecture\//, ""), 80));
  const shown = names.slice(0, LINES_SHOWN).join(", ") + (names.length > LINES_SHOWN ? ` and ${names.length - LINES_SHOWN} more on the board` : "");
  return `Piece ${n} of ${board} changed these architecture pages: ${shown}. Go with these changes? Ref ${goRef(["architecture", board, n, files.map((f) => `${f.path} ${f.blob}`)])}.`;
}
/** Which form a question is, by its first sentence and its Ref: { kind, board, piece, descriptions } or null. */
const B = "([A-Za-z0-9._-]+)";
const FORMS = [
  // The Slices form names no piece: its click is the whole record's (kind "slices", piece null).
  ["slices", new RegExp(`^Start building (?:all \\d+ sliced pieces|the one sliced piece) of ${B}: `), 1, 0],
  ["start", new RegExp(`^Start building ${B} piece (\\d+): "`), 1, 2],
  ["product", new RegExp(`^The Done lines of ${B} piece (\\d+) changed after it started\\.\\n`), 1, 2],
  ["product", new RegExp(`^What ${B} covers changed after piece (\\d+) started\\.\\n`), 1, 2],
  ["architecture", new RegExp(`^Piece (\\d+) of ${B} changed these architecture pages: `), 2, 1],
];
export function goForm(question) {
  const q = String(question ?? "");
  if (q.length > GO_MAX || !/ Ref [0-9a-f]{12}\.$/.test(q)) return null;
  for (const [kind, re, b, p] of FORMS) {
    const m = re.exec(q);
    if (m) return { kind, board: m[b], piece: p ? Number(m[p]) : null, descriptions: kind === "start" ? GO_START_DESCRIPTIONS : kind === "slices" ? GO_SLICES_DESCRIPTIONS : GO_CHANGE_DESCRIPTIONS };
  }
  return null;
}
/**
 * How a refusal asks it: the question, header, options and descriptions on their own lines, then `whole`, everything
 * the Go agrees to, which the agent shows the owner word for word in its message before the dialog (automated
 * review of 7f1b445: the block reached the agent, not the person choosing).
 */
export const WHOLE_HEAD = "Everything this Go agrees to, whole:";
export const goAsk = (question, descriptions = goForm(question)?.descriptions || GO_CHANGE_DESCRIPTIONS, whole = "") =>
  `${whole ? `First show the owner the "${WHOLE_HEAD}" block below, word for word, in your message. Then ask` : "Ask"} this question (AskUserQuestion), with no other text in the dialog:\nquestion: ${question}\nheader: ${GO_HEADER}\noptions: ${GO_OPTIONS.join(" / ")}\ndescriptions: ${descriptions.map((d) => `"${d}"`).join(" / ")}${whole ? `\n${WHOLE_HEAD}\n${whole}` : ""}`;

const WHAT = {
  doneLines: "the Done lines",
  scope: "what the objective covers",
  both: "the Done lines and what the objective covers",
  architecture: "the architecture pages",
};
const NEED_KIND = { "product-owner": "product", "architecture-owner": "architecture" };
const ELSEWHERE = " Ask them to open Claude Code in this repo on their own computer, where Claude asks them the Go question. Your own Go does not count for this.";

/**
 * What the board says before it stamps a piece on a Team license. `asks` holds the question the board shows
 * now for each seat ({ product, architecture }); `clicks` are this piece's Go clicks, oldest first, each
 * { question, word, ts, kind, seats, shown }: one counts only on the question shown now, and only from a seat that
 * verifies. The latest such click stands. `shown`: the board showed that question once (an earlier Go). `accept` is a typed accept row from before 2026-11-07.
 * Returns `{ problems, shown }`. `shown` is "signed off by its builder" when a builder's Go verifies.
 */
export function seatVerdict({ tier, license, publicKey, now, piece, changes = {}, asks = {}, clicks = [], accept = null }) {
  if (tier !== "team" && license?.tier !== "team") return { problems: [], shown: "" };
  const orgId = license?.org_id || "";
  const rolesOf = (c) => verifiedSeats({ org_id: orgId, seats: c?.seats }, publicKey, now).map((s) => s.role);
  const mine = actorSeats(license, publicKey, now).map((s) => s.role);
  const problems = [];
  let shown = "";
  const need = [];
  if (changes.doneLines || changes.scope) need.push(["product-owner", changes.doneLines && changes.scope ? "both" : changes.doneLines ? "doneLines" : "scope", asks.product]);
  if (changes.architecture) need.push(["architecture-owner", "architecture", asks.architecture]);
  for (const [role, what, q] of need) {
    const on = clicks.filter((c) => q && c.question === q);
    const last = on.filter((c) => rolesOf(c).includes(role)).at(-1);
    if (last?.word !== "Go") {
      const earlier = clicks.filter((c) => c.shown && c.kind === NEED_KIND[role] && c.question !== q && c.word === "Go" && rolesOf(c).includes(role)).at(-1);
      const lead = last?.word === "Not yet"
        ? `Piece ${piece}: ${ROLES[role]} chose Not yet on ${dayOf(last.ts)}. It cannot be Done until they choose Go or the change is undone.`
        : earlier
          ? `Piece ${piece}: ${WHAT[what]} changed again after ${ROLES[role]}'s Go on ${dayOf(earlier.ts)}, so they need to answer the Go question again.`
          : `Piece ${piece}: ${WHAT[what]} changed, so ${ROLES[role]} must agree before it can be Done.`;
      const whole = asks.full?.[role];
      problems.push(seatRefusal(lead + (q && mine.includes(role) ? `\n${goAsk(q, undefined, whole)}` : ELSEWHERE)));
    }
    // A Go on this question from a seat that cannot agree to it is said aloud; a builder's is shown (B2).
    for (const c of on) {
      if (c.word !== "Go" || rolesOf(c).includes(role)) continue;
      if (rolesOf(c).includes("builder")) { shown = "signed off by its builder"; continue; }
      const from = rolesOf(c).map((r) => ROLES[r])[0] || "someone with no seat on this license";
      problems.push(seatRefusal(`Piece ${piece}: the Go on ${dayOf(c.ts)} came from ${from}, so it does not count; only ${ROLES[role]}'s Go does.`));
    }
  }
  const acceptSeats = verifiedSeats({ org_id: orgId, seats: accept?.seats }, publicKey, now);
  if (changes.accept && !acceptSeats.some((s) => s.role === "security-owner")) {
    problems.push(seatRefusal(`Piece ${piece}: ${NAMED.accept} needs ${ROLES["security-owner"]}`));
  }
  return { problems, shown };
}
