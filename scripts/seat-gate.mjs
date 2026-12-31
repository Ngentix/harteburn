// The board's seat check (hb-seats-1 piece 4; the Go question, PRD-RC-SECURITY-19). On a Team license, a done
// piece whose Done lines, scope or docs/architecture changed since it started needs the right seat's Go click on
// the question the board shows now. A risk accept (an Accept click, or a typed one from before 2026-11-07), an
// Unlock click and a Count it click count only from the security owner. Cloud, and a machine with no license,
// is unchanged. A click counts only as Claude Code wrote it, and only while the seats copied onto its row verify.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readLicense } from "./login.mjs";
import { licenseHome } from "./paths.mjs";
import { acceptances, withClicks, answerOf, goClicks, boardGit } from "./board-security.mjs";
import { SEAT_PUBLIC_KEY, seatRefusal, seatVerdict, verifiedSeats, changeQuestion, changeInFull, archInFull, archQuestion, startQuestion, slicesQuestion, slicedPieces } from "./seats.mjs";

// The board's own git (SAFE, filters off, no lazy fetch): a repo's filter driver or upload-pack never runs on a
// render (Security on a9a5d5f..d3675ca, F1).
const git = (cwd, args) => String(boardGit(cwd, args)).trim();

/** The docs/architecture pages changed since `from`, each with its blob id now ("deleted" when gone), sorted:
 * [] when none, null when git cannot say (the change then counts, and no question can clear it). */
function architectureFiles(root, from) {
  if (!/^[0-9a-f]{40}$/i.test(String(from || ""))) return [];
  try {
    // A checkout nested under docs/architecture (mode 160000) is never read into: its own config could name a filter,
    // so it is a change no Go can clear. Paths are the project folder's (--relative), as ls-files gives them
    // (automated review of 9e1c1e2, high and medium).
    // A gitlink in the base tree counts too, so one removed since is never hidden (automated review of 4194c3f).
    if (git(root, ["ls-files", "-s", "-z", "--", "docs/architecture"]).split("\0").some((l) => l.startsWith("160000 "))) return null;
    if (git(root, ["ls-tree", "-r", "-z", "--end-of-options", from, "--", "docs/architecture"]).split("\0").some((l) => l.startsWith("160000 "))) return null;
    const named = git(root, ["diff", "--no-ext-diff", "--no-renames", "--ignore-submodules=dirty", "--relative", "--name-only", "-z", "--end-of-options", from, "--", "docs/architecture"]);
    const untracked = git(root, ["ls-files", "-z", "--others", "--exclude-standard", "--", "docs/architecture"]);
    const paths = [...new Set([named, untracked].join("\0").split("\0").filter((l) => l === "docs/architecture" || l.startsWith("docs/architecture/")))].sort();
    // "deleted" only when the path is gone; anything else but a plain file (a link, a folder, a nested repo, a read
    // error) makes the whole list null, so no Go clears it (automated review of 47b7205 F2, of c681ba0 F3).
    const out = [];
    for (const path of paths) {
      let st;
      try { st = lstatSync(join(root, path)); } catch (e) { if (e?.code === "ENOENT") { out.push({ path, blob: "deleted" }); continue; } return null; }
      if (!st.isFile()) return null;
      out.push({ path, blob: git(root, ["hash-object", "--no-filters", "--", path]) });
    }
    return out;
  } catch {
    return null;
  }
}
// The questions the board has shown for a piece (stamps.asked[n], sha256 of each, the last ASKED_CAP): a Go on
// one it showed before is "an earlier Go"; one on text it never showed (a near miss) is nothing.
const ASKED_CAP = 20;
const sha = (t) => createHash("sha256").update(String(t)).digest("hex");
const parsed = (json) => { try { const v = JSON.parse(json ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };

/**
 * Seat refusals for this render. `ledger` is the one Security should read: a Team accept that is
 * not the security owner's is taken out, so it cannot clear a verdict. The license is read from the
 * account's home and the key is the pinned one, never the environment's (F1, F2); tests pass both.
 */
// Read inside the board's click copies (PRD-RC-SECURITY-16; Architect on d11c634): a seat's click whose session
// transcript Claude Code has deleted is still judged, and refused aloud, as it was while readable.
export function seatGate(root, rec, stamps, ledger, opts = {}) {
  // The store is the seat gate's own too: it runs before securityCheck, which would make it (Prover 8-11, round 2).
  if (stamps) stamps.clicks ||= {};
  return withClicks(stamps?.clicks, rec?.id, () => seatGateIn(root, rec, stamps, ledger, opts));
}

/**
 * The pieces the owner's Go starts (PRD-RC-SECURITY-19 step 19; PRD-RC-FASTER-1): a Set of piece numbers. An added
 * piece is in it when the owner's latest click on its Start question, as the board shows it now, says Go. Every
 * sliced piece (1..N) is in it when the latest click on the Slices question, as the board shows it now (every
 * sliced piece's text and check, this record's id), says Go: one Go per objective. A Slices click never starts an
 * added piece (n > N). Any license or none: the Go is a record.
 */
export function startGos(root, rec, stamps, ledger, { env = process.env } = {}) {
  if (!root || !rec?.id) return new Set();
  if (stamps) stamps.clicks ||= {};
  return withClicks(stamps?.clicks, rec.id, () => {
    const latest = new Map();
    const sliced = slicedPieces(rec, stamps);
    const slicesNow = sliced.length ? slicesQuestion(rec.id, sliced) : null;
    let slices = null;
    const n = sliced.length ? Math.max(...sliced.map((p) => p.n)) : 0;
    for (const c of goClicks(root, rec.id, ledger, { env })) {
      if (c.kind === "slices") { if (slicesNow && c.question === slicesNow) slices = c; continue; }
      // A Start Go counts only for an added piece (n > N): a sliced piece is decided by the latest matching Slices
      // click alone, so a Start Go never outvotes a later Not yet (automated security review of 8d2adc4, M3).
      if (Number.isInteger(c.piece) && c.piece <= n) continue;
      const p = (rec.pieces || []).find((x) => x?.n === c.piece);
      if (p && c.kind === "start" && c.question === startQuestion(rec.id, p)) latest.set(c.piece, c);
    }
    const out = new Set([...latest].filter(([, c]) => c.word === "Go").map(([n]) => n));
    if (slices?.word === "Go") for (const p of sliced) out.add(p.n);
    return out;
  });
}

function seatGateIn(root, rec, stamps, ledger, { env = process.env, now = Date.now(), home = licenseHome(), publicKey = SEAT_PUBLIC_KEY } = {}) {
  const none = { problems: [], shown: {}, ledger };
  if (!root || !rec?.id) return none;
  let license = null;
  try { license = readLicense(home); } catch { license = null; }
  if (license?.tier !== "team") return none;
  const orgId = license.org_id || "";
  const problems = [];
  const shown = {};
  const drop = new Set();
  const gos = goClicks(root, rec.id, ledger, { env });
  for (const a of acceptances(root, rec.id, ledger, { env })) {
    if (a.via === "dialog") continue;
    const row = (ledger || []).find((r) => r?.id === a.id);
    const ok = verifiedSeats({ org_id: orgId, seats: row?.seats }, publicKey, now).some((s) => s.role === "security-owner");
    if (!ok) {
      drop.add(a.id);
      problems.push(seatRefusal(`Piece ${a.piece}: a risk accept needs the security owner`));
    }
  }
  // An Accept click is judged by its stored row, as an Unlock's is: on a Team only the security owner's counts.
  // Every other seat's click is taken out before the board reads the latest one, so a reader's Fix it first
  // never undoes the owner's Accept; it is refused aloud only when it clicked Accept (Security F1 on 999cbc4).
  const clickedAccept = new Set(acceptances(root, rec.id, ledger, { env, all: true }).filter((a) => a.via === "dialog" && a.word === "Accept").map((a) => a.id));
  for (const row of acceptances(root, rec.id, ledger, { rows: true })) {
    if (row.via !== "dialog" || verifiedSeats({ org_id: orgId, seats: row.seats }, publicKey, now).some((s) => s.role === "security-owner")) continue;
    drop.add(row.id);
    if (clickedAccept.has(row.id)) problems.push(seatRefusal(`Piece ${row.piece}: a risk accept needs the security owner`));
  }
  // An Unlock click clears a Security lock as an accept does, so it needs the same seat (Security F1 on ace613a).
  for (const row of ledger || []) {
    if (row?.event !== "unlock" || row.board !== rec.id) continue;
    if (verifiedSeats({ org_id: orgId, seats: row.seats }, publicKey, now).some((s) => s.role === "security-owner")) continue;
    drop.add(row.id);
    problems.push(seatRefusal(`Piece ${row.piece}: an unlock needs the security owner`));
  }
  // A Count it click closes reviews lost to transcript cleanup in place of a verdict (PRD-RC-SECURITY-16 B):
  // only the security owner's counts, as an Unlock's (Security A7).
  for (const row of ledger || []) {
    if (row?.event !== "lost" || row.board !== rec.id) continue;
    if (verifiedSeats({ org_id: orgId, seats: row.seats }, publicKey, now).some((s) => s.role === "security-owner")) continue;
    drop.add(row.id);
    // Another seat's readable Keep locked is taken out quietly, as Accept's Fix it first is; anything else aloud.
    if (answerOf(root, row, env) !== "Keep locked") problems.push(seatRefusal(`Piece ${row.piece}: counting lost Security reviews needs the security owner`));
  }
  for (const p of rec.pieces || []) {
    const finished = ["done", "dropped"].includes(p.state);
    const open = p.state === "doing";
    if (!finished && !open) continue;
    const base = stamps?.pieces?.[p.n]?.seat;
    if (!base) continue;
    // A hand edit to Done lines is refused while the piece is still open. Scope and
    // architecture are held when the piece is stamped done.
    const files = finished ? architectureFiles(root, base.arch) : [];
    const changes = {
      doneLines: JSON.stringify(rec.done_when ?? []) !== base.done,
      scope: finished && JSON.stringify(rec.scope ?? []) !== base.scope,
      architecture: files === null || files.length > 0,
    };
    if (open && !changes.doneLines) continue;
    if (!changes.doneLines && !changes.scope && !changes.architecture) continue;
    // The questions as the board shows them now: a Go counts only on the same text (its Ref).
    const asks = {
      product: changes.doneLines || changes.scope
        ? changeQuestion(rec.id, p.n, {
          done: changes.doneLines ? { before: parsed(base.done), now: rec.done_when ?? [] } : null,
          scope: changes.scope ? { before: parsed(base.scope), now: rec.scope ?? [] } : null,
        })
        : null,
      architecture: files?.length ? archQuestion(rec.id, p.n, files) : null,
    };
    // Everything each question binds, whole, printed under it on the seat holder's machine.
    asks.full = {
      ...(asks.product && { "product-owner": changeInFull({
        done: changes.doneLines ? { before: parsed(base.done), now: rec.done_when ?? [] } : null,
        scope: changes.scope ? { before: parsed(base.scope), now: rec.scope ?? [] } : null,
      }) }),
      ...(asks.architecture && { "architecture-owner": archInFull(files) }),
    };
    let shownBefore = [];
    if (stamps) {
      const asked = (stamps.asked ||= {});
      const mine = Array.isArray(asked[p.n]) ? asked[p.n] : [];
      for (const q of [asks.product, asks.architecture].filter(Boolean)) if (!mine.includes(sha(q))) mine.push(sha(q));
      asked[p.n] = mine.slice(-ASKED_CAP);
      shownBefore = asked[p.n];
    }
    const clicks = gos.filter((g) => g.piece === p.n).map((g) => ({ ...g, shown: shownBefore.includes(sha(g.question)) }));
    const verdict = seatVerdict({ license, publicKey, now, piece: p.n, changes, asks, clicks });
    problems.push(...verdict.problems);
    if (verdict.shown) shown[p.n] = verdict.shown;
  }
  return {
    problems,
    shown,
    ledger: drop.size ? (ledger || []).filter((r) => !(["accept", "unlock", "lost"].includes(r?.event) && drop.has(r.id))) : ledger,
  };
}
