#!/usr/bin/env node
// /attack's runner (rc-security piece 18, PRD-SEC-ATTACKER.md steps 8-12): the start line and off switch, the owner's
// yes (read from the owner's own answer, never written by an agent), one run per repo, a throwaway worktree, the
// app in its own process group with a clean environment, the untrusted report shape-checked, the board's line.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { connect } from "node:net";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GIT, SAFE_ARGS, GIT_TIMEOUT_MS, gitEnv, protocolResetEnv } from "./git-safe.mjs";
import { licenseHome, readBoardFile, readNoFollow, stateDir } from "./paths.mjs";
import { RUN_NAME } from "./attack-net.mjs";

export const DEADLINE_MS = 30 * 60_000;
export const CLAIM_STALE_MS = 35 * 60_000;
export const PORT_WAIT_MS = 60_000;
export const ASK_HEADER = "Start command";
const MAX_FINDINGS = 50, TITLE_MAX = 200, FIELD_MAX = 2000;
export const SEVERITIES = ["low", "medium", "high", "critical"];

const parse = (t) => { try { return JSON.parse(t ?? ""); } catch { return null; } };
const git = (root, args, opts = {}) => execFileSync(GIT, [...SAFE_ARGS, ...args], {
  cwd: root, env: { ...protocolResetEnv(root, gitEnv(process.env)), GIT_NO_LAZY_FETCH: "1" }, timeout: GIT_TIMEOUT_MS * 6,
  stdio: ["ignore", "pipe", "ignore"], encoding: "utf8", ...opts,
});
export function stateOf(root) {
  const g = git(root, ["rev-parse", "--git-common-dir"]).trim();
  return stateDir(isAbsolute(g) ? g : resolve(root, g));
}
export const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");

/** Step 8: `Run locally: `<command>` on port <n>` in the house rules, or null. */
export function startLine(root) {
  let text = "";
  try { text = readFileSync(join(root, "docs", "_house-rules.md"), "utf8"); } catch { return null; }
  const m = text.match(/^Run locally:\s*`([^`\n]+)`\s+on port\s+(\d{1,5})\b/m);
  const port = m ? Number(m[2]) : 0;
  // Printable ASCII only: a bidi or zero-width character could show the owner one command and run another
  // (Security F3 on 69923d5).
  if (!m || !/^[\x20-\x7e]+$/.test(m[1])) return null;
  return port > 0 && port < 65536 ? { command: m[1].trim(), port } : null;
}
/** Step 8: "attack": "off" in the repo's or the account home's settings.json. Off only ever turns it off. */
export function attackOff(root) {
  return [readBoardFile(root, "settings.json"), readNoFollow(join(licenseHome(), "settings.json"))].some((x) => parse(x)?.attack === "off");
}

const approvedFile = (state) => join(state, "attack-approved.json");
/** The owner's yes: the recorded hash of this exact command, AND the owner's own answer, read again from the session
 * transcript the record points at (main session, nothing pre-filled, a person's answer: board-security's ownerAnswered,
 * as the board reads Unlock clicks). A file an agent writes is never enough (Security F1 on 69923d5; automated review
 * of f8291bb). */
export async function isApproved(root, state, command, env = process.env) {
  const rec = parse(readNoFollow(approvedFile(state)));
  if (rec?.command_sha256 !== sha256(command) || typeof rec.transcript !== "string" || typeof rec.tool_use_id !== "string") return false;
  const { ownerAnswered } = await import("./board-security.mjs");
  const got = ownerAnswered(root, { transcript: rec.transcript, tool_use_id: rec.tool_use_id }, env);
  return !!got && yesTo(got.qs, got.ans, command);
}

/** Step 9's check on one owner's answer: the question carries the header and the exact command, the answer is a Yes. */
export function yesTo(qs, ans, command) {
  if (!Array.isArray(qs) || qs.length !== 1 || !ans || typeof ans !== "object") return false;
  const q = qs[0];
  if (q?.header !== ASK_HEADER || typeof q.question !== "string" || !q.question.includes(command)) return false;
  return /^Yes\b/.test(String(ans[q.question] ?? ""));
}

const CLAIM = (state) => join(state, "attack.claim");
// The claim names its run, so a request names a real run (attack-net.mjs realRun) and an old run's stop never frees a
// newer run's claim (Prover F1 on 69923d5).
function takeClaim(state, now, run) {
  const p = CLAIM(state), body = JSON.stringify({ at: new Date(now).toISOString(), run });
  try {
    writeFileSync(p, body, { flag: "wx" });
    return true;
  } catch {
    try {
      if (now - statSync(p).mtimeMs > CLAIM_STALE_MS) { rmSync(p, { force: true }); writeFileSync(p, body, { flag: "wx" }); return true; }
    } catch {}
    return false;
  }
}
/** git config pairs that switch off every filter driver the repo's config names, for the checkout (automated review
 * of cb28e7b; the same overrides as board-security.mjs's filtersOff, which this file cannot import without a cycle). */
// Read from `dir` (the new worktree, so a config include that applies only there is seen too; automated review of
// e112bab), and added after the protocol reset's own pairs, never over them (Security F2 on e112bab).
export function filtersOffEnv(dir) {
  const base = { ...protocolResetEnv(dir, gitEnv(process.env)), GIT_NO_LAZY_FETCH: "1" };
  let keys = [];
  try { keys = git(dir, ["config", "-z", "--get-regexp", "^filter\\."], { env: base }).split("\0").filter(Boolean).map((e) => e.split("\n")[0]); }
  catch (e) { if (e.status !== 1) throw e; }
  const names = [...new Set(keys.map((k) => k.slice("filter.".length, k.lastIndexOf("."))))];
  // A driver git names with an empty name ("filter..smudge") cannot be overridden safely: refuse (automated review of f8291bb).
  if (names.some((n) => !n)) throw new Error("the repo's git config names a filter driver with an empty name; remove it before /attack");
  const pairs = names.flatMap((n) => [["clean", ""], ["smudge", ""], ["process", ""], ["required", "false"]].map(([k, v]) => [`filter.${n}.${k}`, v]));
  const n0 = Number(base.GIT_CONFIG_COUNT) || 0;
  const env = { ...base, GIT_CONFIG_COUNT: String(n0 + pairs.length) };
  pairs.forEach(([k, v], i) => { env[`GIT_CONFIG_KEY_${n0 + i}`] = k; env[`GIT_CONFIG_VALUE_${n0 + i}`] = v; });
  if (pairs.length && git(dir, ["config", "-z", "--show-scope", "--get", pairs[0][0]], { env }) !== `command\0${pairs[0][1]}\0`) throw new Error("git did not take the filter overrides (git 2.31 or later is needed)");
  return env;
}

/** Step 4's environment: PATH, a throwaway HOME, PORT, NODE_ENV=test, nothing else. */
export const cleanEnv = (home, port, path = process.env.PATH || "/usr/bin:/bin") => ({ PATH: path, HOME: home, PORT: String(port), NODE_ENV: "test" });

const portOpen = (port) => new Promise((done) => {
  const s = connect({ host: "127.0.0.1", port });
  s.once("connect", () => { s.destroy(); done(true); });
  s.once("error", () => done(false));
});

export async function plan(root) {
  if (attackOff(root)) return { off: true, message: "The attacker is off in this repo's or your account's settings.json (\"attack\": \"off\")." };
  const s = startLine(root);
  if (!s) return { message: "Add the app's start line to docs/_house-rules.md, e.g. Run locally: `npm start` on port 3000" };
  return { ...s, approved: await isApproved(root, stateOf(root), s.command) };
}

/** Step 10. Only the owner's yes, as attack-approve recorded it, lets a run start (no option skips it: Security F3
 * on e112bab). */
export async function start(root, { now = Date.now() } = {}) {
  const p = await plan(root);
  if (p.off || !p.command) return { refused: p.message };
  const state = stateOf(root);
  if (!p.approved) return { refused: `the owner has not said yes to the start command \`${p.command}\`` };
  mkdirSync(state, { recursive: true });
  const head = git(root, ["rev-parse", "HEAD"]).trim();
  const run = `${head.slice(0, 12)}-${now}`;
  if (!takeClaim(state, now, run)) return { refused: "an attacker run is already going in this repo" };
  const runDir = join(state, "attack-runs", run);
  const worktree = join(runDir, "wt"), home = join(runDir, "home");
  // The folder exists from here on, so a failed start's stop() frees this claim.
  mkdirSync(runDir, { recursive: true });
  try {
    if (await portOpen(p.port)) throw new Error(`port ${p.port} is already in use: stop that app first`);
    mkdirSync(home, { recursive: true });
    // No files until the filters the worktree itself would use are known and switched off.
    git(root, ["worktree", "add", "--no-checkout", "--detach", worktree, head], { env: filtersOffEnv(root) });
    git(worktree, ["reset", "--hard", "-q", head], { env: filtersOffEnv(worktree) });
    const child = spawn("/bin/sh", ["-c", p.command], { cwd: worktree, env: cleanEnv(home, p.port), detached: true, stdio: "ignore" });
    child.unref();
    writeFileSync(join(runDir, "state.json"), JSON.stringify({ pid: child.pid, port: p.port, head, worktree, root, deadline: now + DEADLINE_MS, count: 0 }));
    for (const t0 = Date.now(); !(await portOpen(p.port)); ) {
      if (Date.now() - t0 > PORT_WAIT_MS) throw new Error(`the app did not open port ${p.port} within 60 s`);
      await new Promise((r) => setTimeout(r, 500));
    }
    return { runDir, worktree, port: p.port };
  } catch (e) {
    stop(runDir);
    return { refused: String(e.message || e) };
  }
}

/** A run folder start made: its real path is <…>/attack-runs/<sha12>-<ms> (Security F1 on f8291bb: stop and report
 * took any folder). */
export function isRunFolder(runDir) {
  try {
    const abs = resolve(String(runDir));
    if (lstatSync(abs).isSymbolicLink() || !lstatSync(abs).isDirectory()) return false;
    const real = realpathSync(abs);
    return RUN_NAME.test(basename(real)) && basename(abs) === basename(real) && basename(resolve(real, "..")) === "attack-runs";
  } catch {
    return false;
  }
}
/** Step 10: kill the group, remove the worktree and the claim; safe twice. */
export function stop(runDir) {
  if (!isRunFolder(runDir)) return { refused: "not a run folder /attack started" };
  const s = parse(readNoFollow(join(runDir, "state.json"))) || {};
  if (Number.isInteger(s.pid) && s.pid > 1) { try { process.kill(-s.pid, "SIGKILL"); } catch {} }
  const root = s.root, wt = join(runDir, "wt");
  if (root && existsSync(wt)) { try { git(root, ["worktree", "remove", "--force", wt]); } catch {} }
  rmSync(wt, { recursive: true, force: true });
  rmSync(join(runDir, "home"), { recursive: true, force: true });
  try { if (root) git(root, ["worktree", "prune"]); } catch {}
  const state = resolve(runDir, "..", "..");
  if (parse(readNoFollow(CLAIM(state)))?.run === basename(resolve(runDir))) rmSync(CLAIM(state), { force: true });
  return { stopped: true };
}

const clean = (v, max) => (typeof v === "string" && v.length <= max ? v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "") : null);
/** Step 11: the report, or { refused }. */
export function checkReport(raw) {
  const r = typeof raw === "string" ? parse(raw.trim()) : raw;
  if (!r || typeof r !== "object" || Array.isArray(r) || Object.keys(r).join() !== "findings" || !Array.isArray(r.findings)) return { refused: "the report is not {\"findings\": [...]}" };
  if (r.findings.length > MAX_FINDINGS) return { refused: `more than ${MAX_FINDINGS} findings` };
  const out = [];
  for (const [i, f] of r.findings.entries()) {
    if (!f || typeof f !== "object" || Array.isArray(f) || Object.keys(f).sort().join() !== "evidence,request,severity,test,title") return { refused: `finding ${i + 1} does not have exactly title, severity, request, evidence, test` };
    if (!SEVERITIES.includes(f.severity)) return { refused: `finding ${i + 1}'s severity is not low, medium, high or critical` };
    const g = { title: clean(f.title, TITLE_MAX), severity: f.severity, request: clean(f.request, FIELD_MAX), evidence: clean(f.evidence, FIELD_MAX), test: clean(f.test, FIELD_MAX) };
    if (Object.values(g).some((x) => x == null)) return { refused: `finding ${i + 1} has a field that is not text or is too long` };
    out.push(g);
  }
  return { findings: out };
}
export function report(runDir, file, { now = Date.now() } = {}) {
  if (!isRunFolder(runDir)) return { refused: "not a run folder /attack started" };
  const s = parse(readNoFollow(join(runDir, "state.json")));
  if (!/^[0-9a-f]{40}$/.test(String(s?.head ?? ""))) return { refused: "no run state" };
  let raw = "";
  try { raw = readFileSync(file, "utf8"); } catch { return { refused: "the report file cannot be read" }; }
  const c = checkReport(raw);
  if (c.refused) return c;
  const rows = (readNoFollow(join(runDir, "requests.jsonl")) || "").split("\n").map(parse).filter(Boolean);
  const out = { head: s.head, at: new Date(now).toISOString(), findings: c.findings, requests: rows.length, refused: rows.filter((x) => x.refused).length };
  const state = resolve(runDir, "..", "..");
  const p = join(state, `attack-${s.head}.json`);
  writeFileSync(`${p}.tmp`, JSON.stringify(out, null, 1));
  renameSync(`${p}.tmp`, p);
  return { file: p, ...out };
}

/** Step 12: the board's line. */
export function boardLine(root, state) {
  // The board passes its own state folder, so a render runs no extra git when no run exists (the 1 s render test).
  if (!state) { try { state = stateOf(root); } catch { return ""; } }
  let newest = null;
  for (const f of (() => { try { return readdirSync(state); } catch { return []; } })()) {
    if (!/^attack-[0-9a-f]{40}\.json$/.test(f)) continue;
    const r = parse(readNoFollow(join(state, f)));
    if (r?.at && (!newest || r.at > newest.at)) newest = r;
  }
  if (!newest) return "Attacker: never run (/attack)";
  let since = "?";
  try { since = git(root, ["rev-list", "--count", `${newest.head}..HEAD`]).trim(); } catch {}
  return `Attacker: last run ${newest.at.slice(0, 10)} on ${newest.head.slice(0, 7)}, ${since} commits since`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, a, b] = process.argv.slice(2);
  const print = (x) => { process.stdout.write(JSON.stringify(x) + "\n"); process.exit(typeof x?.refused === "string" ? 1 : 0); };
  if (cmd === "plan" && a) plan(resolve(a)).then(print);
  else if (cmd === "start" && a) start(resolve(a)).then(print);
  else if (cmd === "stop" && a) print(stop(resolve(a)));
  else if (cmd === "report" && a && b) print(report(resolve(a), resolve(b)));
  else { process.stderr.write("usage: attack.mjs plan|start <repo> | stop <run folder> | report <run folder> <file>\n"); process.exit(2); }
}
