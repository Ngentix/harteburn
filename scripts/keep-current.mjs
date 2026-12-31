// Keeping current (PRD-RC-SECURITY-17, rc-security piece 17; design piece 5 and D5 of 2026-10-28): a daily read of
// a repo's tracked npm and Cargo lockfiles against OSV's advisories and CISA's known-exploited catalog, and the
// reminder lines a match gives. On for every install with a one-time notice and an off switch (jg 2026-12-23,
// "On, with notice + off switch").
//
//   node scripts/keep-current.mjs <repo>   the read, spawned detached by the hook at SessionStart; never prints
//   currentLines(root)                     the lines, appended by the hook on UserPromptSubmit
//
// Only public packages leave the machine, and only { name, version, ecosystem } (Product; Architect F2; Security
// A8). The URLs are constants: no environment variable, argument or project file chooses them (Security A11).
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from "node:fs";
import { join, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { GIT, SAFE_ARGS, GIT_TIMEOUT_MS, gitEnv, protocolResetEnv } from "./git-safe.mjs";
import { stateDir, licenseHome, readNoFollow, readBoardFile } from "./paths.mjs";

const OSV_BATCH = "https://api.osv.dev/v1/querybatch";
const OSV_VULN = "https://api.osv.dev/v1/vulns";
const KEV = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";

const DEADLINE_MS = 60e3;
const MAX_FILES = 20, MAX_FILE_BYTES = 20 * 1024 * 1024;
const BATCH = 1000, MAX_BATCHES = 3, MAX_DETAILS = 50, MAX_IDS = 3, KEEP_IDS = 50, KEEP_MATCHES = 100, KEEP_UNREAD = 50;
const OSV_CAP = 5 * 1024 * 1024, KEV_CAP = 10 * 1024 * 1024;
const RESULT_CAP = 256 * 1024, BLOCK_CAP = 1500, SHOW_MATCHES = 5;
const NPM_REGISTRY = "https://registry.npmjs.org/";
const CRATES = ["registry+https://github.com/rust-lang/crates.io-index", "sparse+https://index.crates.io/"];

// Every field that reaches a line has one of these shapes, checked when written and again when shown (step 9).
const SHAPE = {
  npm: /^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]{0,213}$/,
  crate: /^[A-Za-z0-9_-]{1,64}$/,
  version: /^[0-9A-Za-z.+-]{1,64}$/,
  id: /^[A-Z][A-Z0-9]*-[A-Za-z0-9.:-]{1,64}$/,
  cve: /^CVE-\d{4}-\d{4,7}$/,
  file: /^[A-Za-z0-9._/-]{1,120}$/,
};
const is = (re, x) => typeof x === "string" && re.test(x);
const nameOk = (eco, n) => is(eco === "crates.io" ? SHAPE.crate : SHAPE.npm, n);

/** git with the hook's safe settings: no fsmonitor, no hooks, no transport, the repo's own protocol allows reset (Security A3). */
const envs = new Map();
const git = (root, args, opts = {}) => {
  if (!envs.has(root)) envs.set(root, { ...protocolResetEnv(root, gitEnv(process.env)), GIT_NO_LAZY_FETCH: "1" });
  return execFileSync(GIT, [...SAFE_ARGS, ...args], {
    cwd: root, env: envs.get(root), timeout: GIT_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "ignore"], maxBuffer: MAX_FILE_BYTES + 1024, ...opts,
  });
};
/** The repo's state dir, or "" outside a repo. */
export function stateOf(root) {
  try {
    const g = git(root, ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
    return g ? stateDir(isAbsolute(g) ? g : resolve(root, g)) : "";
  } catch {
    return "";
  }
}
const parse = (text) => { try { return JSON.parse(text ?? ""); } catch { return null; } };
/** The off switch (design step 10): "keep_current": "off" in the repo's settings or the account home's. Off only ever
 * turns it off. Both read without following a link or opening a FIFO (automated review of 29a2321, #1). */
export function keepCurrentOff(root) {
  return [readBoardFile(root, "settings.json"), readNoFollow(join(licenseHome(), "settings.json"))].some((x) => parse(x)?.keep_current === "off");
}
/** A file written whole: temp file then rename, so a reader never sees half of it and a link in its place is replaced, never followed. */
function writeWhole(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, text, { flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch {}
    throw e;
  }
}

/** The tracked lockfiles: { file, blob } readable, and `unread` (a file the read cannot take: a link, too big, past the cap). */
function lockfiles(root) {
  const out = [], unread = [];
  const rows = git(root, ["ls-files", "-s", "-z", "--", ":(glob)**/package-lock.json", ":(glob)**/Cargo.lock"], { encoding: "utf8" }).split("\0").filter(Boolean);
  for (const row of rows) {
    const m = /^(\d{6}) ([0-9a-f]{40,64}) \d\t(.+)$/s.exec(row);
    if (!m) continue;
    const [, mode, blob, file] = m;
    if (!is(SHAPE.file, file)) continue; // a path beyond the shape is never read or named (Security A1)
    if (mode !== "100644" && mode !== "100755") { unread.push(file); continue; } // a link or a checkout (Security A2)
    if (out.length >= MAX_FILES) { unread.push(file); continue; }
    try {
      if (Number(git(root, ["cat-file", "-s", blob], { encoding: "utf8" }).trim()) > MAX_FILE_BYTES) { unread.push(file); continue; }
    } catch { unread.push(file); continue; }
    out.push({ file, blob });
  }
  return { out, unread };
}
/** The public packages of one lockfile, or null when its format is not read. */
function packagesOf(file, text) {
  if (file.endsWith("Cargo.lock")) {
    const pkgs = [];
    for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
      const f = Object.fromEntries([...block.split(/^\[/m)[0].matchAll(/^(\w+) = "(.*)"\s*$/gm)].map((x) => [x[1], x[2]]));
      if (CRATES.includes(f.source) && is(SHAPE.crate, f.name) && is(SHAPE.version, f.version)) pkgs.push({ ecosystem: "crates.io", name: f.name, version: f.version });
    }
    return /^\[\[package\]\]/m.test(text) ? pkgs : null;
  }
  let j;
  try { j = JSON.parse(text); } catch { return null; }
  if (![2, 3].includes(j?.lockfileVersion) || !j.packages || typeof j.packages !== "object") return null;
  const pkgs = [];
  for (const [key, v] of Object.entries(j.packages)) {
    const i = key.lastIndexOf("node_modules/");
    if (i < 0 || !v || typeof v !== "object" || v.link) continue;
    // The package's own name, not its folder's: an alias (`npm i x@npm:@org/y`) installs @org/y under x (automated
    // review of 3b2a5de, #3). A scoped tarball path is skipped too.
    const name = typeof v.name === "string" ? v.name : key.slice(i + "node_modules/".length);
    if (/^(@|%40)/i.test(v.resolved?.slice?.(NPM_REGISTRY.length) ?? "")) continue;
    // A scoped name can be an organisation's private package even on the public registry: never sent (automated
    // review of 29a2321, #2; the owner's "only public package names", 2026-12-23).
    if (name.startsWith("@")) continue;
    if (typeof v.resolved !== "string" || !v.resolved.startsWith(NPM_REGISTRY)) continue;
    if (is(SHAPE.npm, name) && is(SHAPE.version, v.version)) pkgs.push({ ecosystem: "npm", name, version: v.version });
  }
  return pkgs;
}

/** One HTTPS call's JSON, its body capped and the whole read's signal on it; anything else throws. */
async function getJson(fetchImpl, url, init, cap, signal) {
  const res = await fetchImpl(url, { ...init, signal });
  if (!res.ok || !res.body) throw new Error(`status ${res.status}`);
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    if (signal.aborted) throw new Error("deadline");
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) { try { await reader.cancel(); } catch {} throw new Error("too big"); }
    parts.push(value);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

async function read(root, fetchImpl, signal) {
  const state = stateOf(root);
  if (!state) return null;
  const { out, unread } = lockfiles(root);
  const seen = new Map(); // ecosystem\0name\0version -> { files: Set }
  let files = 0;
  for (const { file, blob } of out) {
    let pkgs;
    try { pkgs = packagesOf(file, git(root, ["cat-file", "blob", blob], { encoding: "utf8" })); } catch { pkgs = null; }
    if (!pkgs) { unread.push(file); continue; }
    files++;
    for (const p of pkgs) {
      const k = `${p.ecosystem}\0${p.name}\0${p.version}`;
      if (!seen.has(k)) seen.set(k, { ...p, file });
    }
  }
  const pkgs = [...seen.values()];
  // Nothing public to ask about: no call, and no result (no notice for a repo that sent nothing).
  if (!pkgs.length) return unread.length ? { state, result: { at: new Date().toISOString(), files, packages: 0, matches: [], unread } } : null;
  const asked = pkgs.slice(0, BATCH * MAX_BATCHES);
  const hits = []; // { pkg, ids, cut }
  let partial = 0; // packages OSV answered only in part (a paging token and no advisory yet): not called clean
  for (let i = 0; i < asked.length; i += BATCH) {
    const part = asked.slice(i, i + BATCH);
    const body = JSON.stringify({ queries: part.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })) });
    const r = await getJson(fetchImpl, OSV_BATCH, { method: "POST", headers: { "content-type": "application/json" }, body }, OSV_CAP, signal);
    if (!Array.isArray(r?.results) || r.results.length !== part.length) throw new Error("bad answer");
    r.results.forEach((x, j) => {
      const ids = [...new Set((Array.isArray(x?.vulns) ? x.vulns : []).map((v) => v?.id).filter((id) => is(SHAPE.id, id)))].slice(0, KEEP_IDS);
      const all = (Array.isArray(x?.vulns) ? x.vulns : []).length;
      const more = typeof x?.next_page_token === "string" && x.next_page_token !== ""; // automated review of a1c03ec
      if (ids.length) hits.push({ pkg: part[j], ids, cut: all > ids.length || more });
      else if (more) partial++;
    });
  }
  // The detail budget is shared round-robin, each package's first advisory before any package's second (#1).
  const order = [];
  for (let k = 0; order.length < MAX_DETAILS && hits.some((h) => h.ids.length > k); k++)
    for (const h of hits) if (h.ids[k] && !order.includes(h.ids[k]) && order.length < MAX_DETAILS) order.push(h.ids[k]);
  const cves = new Map(); // advisory id -> CVE aliases
  for (const id of order) {
    const v = await getJson(fetchImpl, `${OSV_VULN}/${encodeURIComponent(id)}`, { method: "GET" }, OSV_CAP, signal);
    cves.set(id, (Array.isArray(v?.aliases) ? v.aliases : []).filter((a) => is(SHAPE.cve, a)));
  }
  let kev = new Set();
  if ([...cves.values()].some((a) => a.length)) {
    const k = await getJson(fetchImpl, KEV, { method: "GET" }, KEV_CAP, signal);
    if (!Array.isArray(k?.vulnerabilities)) throw new Error("bad catalog");
    kev = new Set(k.vulnerabilities.map((v) => v?.cveID).filter((c) => is(SHAPE.cve, c)));
  }
  // Every advisory is looked up before the 3 shown are chosen, exploited ones first, so an exploited one is never
  // dropped first (automated review of 29a2321, #4); one not looked up says so.
  const exploited = (id) => (cves.get(id) || []).some((c) => kev.has(c));
  const matches = hits.map(({ pkg, ids, cut }) => ({
    file: pkg.file, ecosystem: pkg.ecosystem, name: pkg.name, version: pkg.version,
    ids: [...ids.filter(exploited), ...ids.filter((id) => !exploited(id))].slice(0, MAX_IDS),
    kev: [...new Set(ids.flatMap((id) => cves.get(id) || []))].filter((c) => kev.has(c)).slice(0, MAX_IDS),
    ...((cut || ids.some((id) => !cves.has(id))) && { kev_unchecked: true }),
  }));
  // Exploited first, then those not fully checked, before the stored list is cut at 100 (#2).
  const rank = (x) => (x.kev.length ? 0 : x.kev_unchecked ? 1 : 2);
  matches.sort((a, b) => rank(a) - rank(b));
  // The result always fits what the reader takes: at most 100 matches and 50 unread files, with the counts (#3).
  return { state, result: { at: new Date().toISOString(), files, packages: pkgs.length, not_asked: pkgs.length - asked.length, partial,
    match_count: matches.length, matches: matches.slice(0, KEEP_MATCHES), unread: unread.slice(0, KEEP_UNREAD) } };
}

/**
 * The read (design steps 1-6): resolves, never throws, never prints. Writes <state>/security-current.json whole, or
 * nothing when any part fails (offline, a bad or oversized answer, the 60 s deadline).
 */
export async function keepCurrent(root, { fetch: fetchImpl = globalThis.fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error("deadline")), DEADLINE_MS);
  try {
    // The race is the guard: it handles `reading`, so a read cut off at the deadline that rejects later never prints
    // (the spot-checking Prover on 425b1a9: a second `.catch` here was dead).
    const reading = read(root, fetchImpl, ctrl.signal);
    const done = await Promise.race([
      reading,
      new Promise((_, no) => ctrl.signal.addEventListener("abort", () => no(new Error("deadline")), { once: true })),
    ]);
    if (!done) return false;
    mkdirSync(done.state, { recursive: true });
    writeWhole(join(done.state, "security-current.json"), JSON.stringify(done.result) + "\n");
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
}

const NOTICE = (home) => `Tell the user in your next reply: HarteBurn checks this repo's package versions against osv.dev and CISA once a day; only public package names and versions are sent (never a scoped @org package). To turn it off: "keep_current": "off" in .harteburn/settings.json, or in ${home}/settings.json for every repo.`;
const lineOf = (x) => `Security: ${x.name} ${x.version} in ${x.file} has a published advisory (${x.ids.join(", ")})` +
  (x.kev.length ? `, and CISA lists ${x.kev.join(", ")} as exploited in the wild` : "") +
  (x.kev_unchecked ? ", not every advisory was checked against CISA's list" : "") +
  ". Tell the user in your next reply: this is a find for triage, to fix within 48 hours.";
/** One test of a usable result, for the notice and the lines alike (automated review of deb8ebd). */
const validResult = (r) => typeof r?.at === "string" && !Number.isNaN(Date.parse(r.at));
/** A stored match, held to the shapes again, or null. */
function clean(x) {
  if (!x || typeof x !== "object") return null;
  const eco = x.ecosystem === "crates.io" ? "crates.io" : x.ecosystem === "npm" ? "npm" : null;
  if (!eco || !nameOk(eco, x.name) || !is(SHAPE.version, x.version) || !is(SHAPE.file, x.file) || !Array.isArray(x.ids)) return null;
  if (!x.ids.every((id) => is(SHAPE.id, id))) return null;
  const ids = x.ids.slice(0, MAX_IDS);
  if (!ids.length) return null;
  const kev = (Array.isArray(x.kev) ? x.kev : []).filter((c) => is(SHAPE.cve, c)).slice(0, MAX_IDS);
  return { file: x.file, name: x.name, version: x.version, ids, kev, kev_unchecked: x.kev_unchecked === true };
}

/**
 * The lines for the next prompt (design steps 7-8), once per read: "" when switched off, when there is no result,
 * when it was shown, or when it cannot be marked shown. The result is read only as a regular file of at most 256 KB.
 */
export function currentLines(root) {
  try {
    if (keepCurrentOff(root)) return "";
    const state = stateOf(root);
    if (!state) return "";
    const file = join(state, "security-current.json"), shownFile = join(state, "security-shown");
    let shown = {};
    try { if (lstatSync(shownFile).isFile()) shown = JSON.parse(readFileSync(shownFile, "utf8")) || {}; } catch {}
    // The notice comes before anything is sent (the owner's "Notice before any send", 2026-12-23): a repo that tracks
    // a lockfile is told once, and only then does the next session's read start. A repo with none is looked at again
    // at most once a day.
    if (!shown.noticed) {
      // Decided apart from the result file: a link, a folder or a broken file in its place never holds back the
      // notice, and so never the reads (automated review of ecb0880, #2).
      let usable = false;
      try { const s = lstatSync(file); usable = s.isFile() && s.size <= RESULT_CAP && validResult(parse(readNoFollow(file))); } catch {}
      if (!usable) {
        if (Date.parse(shown.no_lockfile_at ?? "") > Date.now() - 24 * 3600e3) return "";
        const any = git(root, ["ls-files", "-z", "--", ":(glob)**/package-lock.json", ":(glob)**/Cargo.lock"], { encoding: "utf8" }).length > 0;
        mkdirSync(state, { recursive: true }); // a repo whose first event is a prompt has no state folder yet
        writeWhole(shownFile, JSON.stringify(any ? { noticed: true } : { no_lockfile_at: new Date().toISOString() }) + "\n");
        return any ? NOTICE(licenseHome()) : "";
      }
    }
    const st = lstatSync(file);
    if (!st.isFile()) return "";
    // A result the read never writes (over 256 KB, or not one at all) is said once, never silently dropped (#3).
    const broken = `unreadable:${st.size}:${st.mtimeMs}`;
    const r = st.size > RESULT_CAP ? null : parse(readNoFollow(file));
    if (!validResult(r)) {
      if (shown.at === broken) return "";
      writeWhole(shownFile, JSON.stringify({ ...shown, at: broken }) + "\n");
      return "Security: this repo's advisory result could not be read (.git/harteburn/security-current.json); the next daily read replaces it.";
    }
    if (shown.at === r.at) return "";
    const matches = (Array.isArray(r.matches) ? r.matches : []).map(clean).filter(Boolean);
    const unread = (Array.isArray(r.unread) ? r.unread : []).filter((f) => is(SHAPE.file, f));
    // What must be said goes in whatever the length (the notice, and every line that says something was left out); the
    // package lines and the unread files' names share what is left of the cap. Before 0.30.2 the counts were the lines
    // cut, so six packages could show as four with no word of the rest.
    const total = Number.isInteger(r.match_count) && r.match_count >= matches.length ? r.match_count : matches.length;
    const moreOf = (n) => `Security: and ${n} more packages with advisories, listed in .git/harteburn/security-current.json.`;
    const unreadMore = (n) => `Security: and ${n} more files were not checked for advisories (format not read).`;
    const notice = shown.noticed ? [] : [NOTICE(licenseHome())];
    const counts = [];
    if (Number.isInteger(r.not_asked) && r.not_asked > 0) counts.push(`Security: ${r.not_asked} packages were not checked for advisories (over the daily limit of ${BATCH * MAX_BATCHES}).`);
    if (Number.isInteger(r.partial) && r.partial > 0) counts.push(`Security: ${r.partial} packages were only partly checked for advisories (OSV answered in part); the next daily read asks again.`);
    let left = BLOCK_CAP - [...notice, ...counts, ...(total ? [moreOf(total)] : []), ...(unread.length ? [unreadMore(unread.length)] : [])].reduce((n, l) => n + l.length + 1, 0);
    const fit = (all) => { const out = []; for (const l of all) { if (l.length + 1 > left) break; out.push(l); left -= l.length + 1; } return out; };
    const found = fit(matches.slice(0, SHOW_MATCHES).map(lineOf));
    const files = fit(unread.map((f) => `Security: ${f} was not checked for advisories (format not read).`));
    const lines = [...notice, ...found, ...(total > found.length ? [moreOf(total - found.length)] : []), ...counts, ...files,
      ...(unread.length > files.length ? [unreadMore(unread.length - files.length)] : [])];
    writeWhole(shownFile, JSON.stringify({ at: r.at, noticed: true }) + "\n");
    return lines.join(" ");
  } catch {
    return "";
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const root = process.argv[2] || process.cwd();
  keepCurrent(root).then(() => process.exit(0), () => process.exit(0));
}
