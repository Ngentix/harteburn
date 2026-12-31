#!/usr/bin/env node
// HarteBurn publish: the private repo's committed tree becomes the public repo's next commit.
//
//   node scripts/publish.mjs --out <dir> [--check]
//
// <dir> is a checkout of the public repo, or an empty folder. The publish:
//   - takes only allow-listed paths from the private repo's HEAD commit (never the working tree, so an
//     uncommitted or ignored file cannot ride along);
//   - never takes a NEVER path, whatever the allow-list says;
//   - refuses symlinks and submodules on an allowed path (a link could carry private files out);
//   - reads every file first, and writes nothing if any holds a private deny-list term
//     (publish.config.json at the private repo's root, which is never published), a claude.ai artifact
//     URL, a key, or the product's old name (see `OLD_NAME`); each refusal names the file, the line and the reason;
//   - in every .md file, drops `<!-- private -->` … `<!-- /private -->` blocks and unwraps `<!-- public` … `-->`
//     blocks before that scan (see `markers`; only docs/*.md, README.md and CHANGELOG.md, never a charter; a
//     marker counts inside a fenced code block too), and refuses an unpaired or nested marker;
//   - commits in <dir> on top of <dir>'s own history (no parent when <dir> has none), so no object from
//     the private history ever reaches it;
//   - needs a full suite pass recorded on HEAD's tree, or on a commit with only no-code commits since (scripts/suite.mjs), where HEAD has that script;
//   - never pushes. Pushing is the owner's act.
// --check writes nothing: it prints the tree it would publish and every refusal (exit 1 on any).

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { globRe } from "./globs.mjs";
import { onlyNoCodeSince } from "./risk-paths.mjs";
import { BOARD_DIR, LEGACY, STATE_DIR } from "./paths.mjs";
import { LICENSE_KEY_PREFIXES } from "./redact.mjs";

/** What the public tree may hold. A new folder stays private until someone adds it here. */
export const ALLOW = [
  ".claude-plugin/**", "agents/**", "skills/**", "hooks/**", "scripts/**", "templates/**",
  "ethos.md", "bookends.md", "budgets.json", "README.md", "LICENSE", "CHANGELOG.md", ".gitignore",
  "docs/*.md", "retros/TEMPLATE-retro.md",
  // The public tree posts its own release notes (jg 2026-11-13); every other workflow stays private.
  ".github/workflows/release-notes.yml",
];

/** Never public, whatever ALLOW or the config says. */
export const NEVER = [
  /^retros\/(?!TEMPLATE-retro\.md$)/i, /^docs\/superpowers\//i, /^docs\/reviews\//i, /^service\//i,
  new RegExp(`^\\${LEGACY.boardDir}/`, "i"), new RegExp(`^\\${BOARD_DIR}/`, "i"), /^tests\//i, /^publish\.config\.json$/i, /(^|\/)\.env(\.|$)/i,
  // They list the hosted service's open weaknesses: a map for an attacker, not for a reader of the plugin.
  /^docs\/harteburn-security-[^/]*\.md$/i, /^docs\/triage\.md$/i,
  // The internal version's own name (owner 2026-12-13): the public tree says its public name.
  /^internal-name$/i,
];

/** Content no public file may hold. The customer names come from the private config, never from here. */
export const LEAKS = [
  ["a claude.ai artifact URL", /claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9-]{8,}/i],
  ["a Stripe secret key", /\b[sr]k_live_[A-Za-z0-9]{12,}/],
  ["a Stripe webhook secret", /\bwhsec_[A-Za-z0-9]{12,}/],
  ["a HarteBurn license key", new RegExp(`\\b(?:${LICENSE_KEY_PREFIXES.join("|")})_[A-Za-z0-9_-]{20,}`)],
  ["a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ["an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["an AWS access key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["a Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["a private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["an npm token", /\bnpm_[A-Za-z0-9]{30,}/],
  ["an OpenAI API key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ["a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
];
/** Files published as bytes; every other allowed file must be valid UTF-8 text (a stray encoding could hide a term from the scan). */
const BINARY = /\.(png|jpe?g|gif|ico|webp|woff2?)$/i;

/** The two markdown markers, each exactly a whole line (a trailing CR aside; an indented or trailing-text look-alike is prose):
 *  `<!-- private -->` … `<!-- /private -->`  dropped, markers included (dev-only prose);
 *  `<!-- public` … `-->`                     unwrapped: the markers go, the lines between stay (a comment in
 *                                             the private repo, prose in the public tree).
 *  Blocks never nest. A marker with no partner, or a marker inside a block, refuses with its line. */
export const PRIVATE_OPEN = /^<!-- private -->\r?$/, PRIVATE_CLOSE = /^<!-- \/private -->\r?$/;
export const PUBLIC_OPEN = /^<!-- public\r?$/, PUBLIC_CLOSE = /^-->\r?$/;
/** Where the markers apply: the pages and the changelog. Never a charter, a skill or the ethos: what a
 *  session's model reads is published as read, so the public repo can audit it (Security on piece 2). */
export const MARKED = ["docs/*.md", "README.md", "CHANGELOG.md"].map((g) => globRe(g));
export function markers(lines) {
  const out = [];
  let open = null; // { kind: "private" | "public", line }
  // A marker counts inside a fenced code block too (the reference page's layout block hides its tests/ line
  // that way); an example of the syntax in a doc is written indented, which is prose.
  for (const l of lines) {
    const t = l.text;
    if (PRIVATE_OPEN.test(t)) {
      if (open) return { error: `a private block opens inside the ${open.kind} block opened on line ${open.line}; blocks never nest`, line: l.n };
      open = { kind: "private", line: l.n };
    } else if (PRIVATE_CLOSE.test(t)) {
      if (!open) return { error: "a private block closes here but none is open", line: l.n };
      if (open.kind !== "private") return { error: `a private block closes inside the public block opened on line ${open.line}`, line: l.n };
      open = null;
    } else if (PUBLIC_OPEN.test(t)) {
      if (open) return { error: `a public block opens inside the ${open.kind} block opened on line ${open.line}; blocks never nest`, line: l.n };
      open = { kind: "public", line: l.n };
    } else if (open?.kind === "public" && PUBLIC_CLOSE.test(t)) {
      open = null;
    } else if (open?.kind !== "private") {
      out.push(l);
    }
  }
  if (open) return { error: `the ${open.kind} block opened here never closes`, line: open.line };
  return { lines: out };
}

const git = (cwd, args, opts = {}) =>
  execFileSync("git", args, { cwd, encoding: opts.encoding ?? "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 });

/** Text with its invisible characters taken out (U+200B, U+00AD, U+2060, U+FEFF and the rest of the class), so a
 *  name split by one is still the name the deny list holds (Security on hb-seats-1, 2026-11-05, low). */
const visible = (s) => s.replace(/\p{Default_Ignorable_Code_Point}/gu, "");
/** Text as the deny list matches it: invisible characters out, compatibility forms folded (full-width letters,
 *  ligatures) and accents dropped, so a name in full-width letters, or with a combining or precomposed accent,
 *  is still the name on the deny list. Only the
 *  matching sees this; the published bytes are unchanged. Look-alikes from other scripts (a Cyrillic о) are not
 *  folded (Security on 3d34caf..689d0d2; Prover on 797ca2b). */
// NUL too: valid UTF-8 and no default-ignorable, so a name or key with a NUL after each character (UTF-16 style)
// went out (Security F1 on c0f0ca0..28b4d5e; F4 on 28b4d5e..1a0769b for the key scan, which uses bare()).
const bare = (s) => visible(s).replace(/\0/g, "");
/** A key pattern is tried on the text as written, without invisible characters, and without those and NUL: a NUL
 *  can be the word boundary a pattern ends on, so dropping it alone lost AWS and Google keys (Security F5 on
 *  1a0769b..330afd6). Each extra form only ever refuses more. */
const keyIn = (re, s) => re.test(s) || re.test(visible(s)) || re.test(bare(s));
const folded = (s) => bare(s).normalize("NFKD").replace(/\p{M}/gu, "");
/** A deny term's letters and digits, lower case: terms that differ only in separators are one term. */
const squashed = (s) => folded(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** A deny term as matched (owner ch, "Build it", 2026-12-02; Security F1 on 78b9e92): anywhere as written, as
 *  before, or with any run of spaces, tabs, dashes or punctuation between its letters (two spaces, an en dash, a
 *  slash). A short term (5 letters or digits or fewer) must also stand as a whole word, so it stays out of ordinary
 *  prose ("each beat", "a quorum"); a longer one needs no edge, so a plural or suffix never frees it (Security F1
 *  on 295af60). */
const SHORT_TERM = 5;
const denyMatcher = (t) => {
  const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const literal = new RegExp(esc(t), "i");
  const q = squashed(t), edge = q.length <= SHORT_TERM;
  const loose = new RegExp(`${edge ? "(?<![\\p{L}\\p{N}])" : ""}${[...q].map(esc).join("[^\\p{L}\\p{N}]*")}${edge ? "(?![\\p{L}\\p{N}])" : ""}`, "iu");
  return (text) => { const f = folded(text); return literal.test(f) || loose.test(f); };
};

/** The product's name before 0.25.0, its two words together or one space apart (hb-seats-1 D3). Built from LEGACY:
 *  this file is published too, so it cannot spell the name. Tried on the text as written and as `folded`. */
export const OLD_NAME = new RegExp(`${LEGACY.stateDir.slice(0, 3)} ?${LEGACY.stateDir.slice(3)}`, "i");
const oldNameIn = (s) => OLD_NAME.test(s) || OLD_NAME.test(folded(s));
/** The one file that may hold it: the migration reads the old names from there. */
const OLD_NAME_FILE = "scripts/paths.mjs";
/** Whether a `## ` heading opens a changelog section from before 0.25.0; a heading with no x.y.z version does not. */
const beforeRename = (heading) => { const m = /^## +(\d+)\.(\d+)\.\d+(?=\s|$)/.exec(heading); return !!m && Number(m[1]) === 0 && Number(m[2]) < 25; };

/** The PNG chunks a published image may hold: pixels and how to show them, never text or metadata (tEXt, zTXt,
 *  iTXt, eXIf, iCCP's named profile, tIME and any other). zTXt is compressed, so the line scan could not see a
 *  deny term in it; the icon carried its author and a Midjourney Job ID (Security on hb-seats-1, 2026-11-05, low). */
const PNG_CHUNKS = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "sBIT", "bKGD", "pHYs"]);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Why an image cannot be published, or "". Only a PNG is read; any other image type is refused, since its
 *  metadata (EXIF, XMP, comments) is not checked. */
export function imageRefusal(path, body) {
  if (!/\.(png|jpe?g|gif|ico|webp)$/i.test(path)) return "";
  if (!/\.png$/i.test(path)) return "only a PNG image is published (its chunks are checked for text and metadata); convert it to PNG";
  if (body.length < 8 || !body.subarray(0, 8).equals(PNG_SIGNATURE)) return "is not a PNG file";
  for (let i = 8; i < body.length; ) {
    if (i + 12 > body.length) return "is not a whole PNG file (a chunk is cut short)";
    const n = body.readUInt32BE(i), type = body.toString("latin1", i + 4, i + 8);
    if (i + 12 + n > body.length) return "is not a whole PNG file (a chunk is cut short)";
    if (!PNG_CHUNKS.has(type)) return `holds a PNG ${type} chunk (text or metadata): strip it before publishing`;
    i += 12 + n;
    if (type === "IEND") return i === body.length ? "" : "has bytes after its PNG end";
  }
  return "is not a whole PNG file (no end chunk)";
}

/** The private config, read from HEAD. Fails closed: with no deny list there is no publish. */
function config(root) {
  let raw;
  try {
    raw = git(root, ["show", "HEAD:publish.config.json"]);
  } catch {
    return { error: "publish.config.json is not in the private repo's HEAD commit: commit it with the deny list (the customer names no public file may hold)" };
  }
  let c;
  try {
    c = JSON.parse(raw);
  } catch (e) {
    return { error: `publish.config.json does not parse (${e.message}): fix it and commit` };
  }
  // Only an object whose deny is a list of strings counts: null crashed here, and a number or object in the list
  // became a term like "42" or "[object Object]" that names no customer, so the check ran on nothing (hb-seats-1 piece 1).
  if (!c || typeof c !== "object" || Array.isArray(c)) return { error: "publish.config.json is not a JSON object: write {\"deny\": [<the customer names>]} and commit" };
  if (Array.isArray(c.deny) && c.deny.some((t) => typeof t !== "string")) return { error: "publish.config.json lists a deny term that is not a string: every term must be a customer name in quotes" };
  // A term names a customer only if it holds a letter or a digit once invisible characters are taken out: trim()
  // keeps U+200B, so ["​"] looked like a list and checked nothing (Prover on 77b1937; Security low, b0c5896).
  const deny = (Array.isArray(c.deny) ? c.deny : []).map((t) => folded(t).trim()).filter((t) => /[\p{L}\p{N}]/u.test(t));
  if (!deny.length) return { error: "publish.config.json has no deny terms: list the customer names no public file may hold" };
  // An allow that is not a list of strings refuses too: String() made [{}] the glob "[object Object]" (Prover on 797ca2b).
  if (c.allow !== undefined && (!Array.isArray(c.allow) || c.allow.some((t) => typeof t !== "string"))) return { error: "publish.config.json's allow is not a list of path globs in quotes: fix it and commit" };
  return { deny, allow: (c.allow || []).filter(Boolean) };
}

/** The files the public tree would hold, read from HEAD, plus every refusal. */
export function plan(root) {
  const cfg = config(root);
  if (cfg.error) return { files: [], refusals: [cfg.error] };
  const allow = [...ALLOW, ...cfg.allow].map((g) => globRe(g));
  const entries = git(root, ["ls-tree", "-r", "-z", "--full-tree", "HEAD"]).split("\0").filter(Boolean).map((l) => {
    const [meta, path] = l.split("\t");
    const [mode, type, sha] = meta.split(" ");
    return { mode, type, sha, path };
  });
  const files = [];
  const refusals = [];
  const terms = cfg.deny.map((t) => [t, denyMatcher(t)]);
  // The terms a text names, one per spelling ("a-b" and "ab" are one), as the list first writes it.
  const named = (hit) => { const seen = new Set(); return terms.filter(([t, m]) => hit(m) && !seen.has(squashed(t)) && seen.add(squashed(t))).map(([t]) => t); };
  for (const e of entries) {
    if (NEVER.some((re) => re.test(e.path)) || !allow.some((re) => re.test(e.path))) continue;
    if (e.mode === "120000" || e.type === "commit") {
      refusals.push(`${e.path}: a ${e.mode === "120000" ? "symlink" : "submodule"} cannot be published (it could carry files from outside the allow-list)`);
      continue;
    }
    for (const t of named((m) => m(e.path))) refusals.push(`${e.path}: its path names "${t}", a term on the private deny list`);
    for (const [why, re] of LEAKS) if (keyIn(re, e.path)) refusals.push(`${e.path}: its path holds ${why}`);
    if (oldNameIn(e.path)) refusals.push(`${e.path}: its path holds the product's old name`);
    const body0 = git(root, ["cat-file", "blob", e.sha], { encoding: "buffer" });
    if (!BINARY.test(e.path) && !Buffer.from(body0.toString("utf8"), "utf8").equals(body0)) {
      refusals.push(`${e.path}: is not valid UTF-8 text (a text file is published only when every byte reads; a binary needs a listed extension)`);
      continue;
    }
    // A font carries name and metadata tables the scan cannot read (WOFF2 is compressed, as zTXt was); none is
    // published (Security on 3d34caf..689d0d2).
    if (/\.woff2?$/i.test(e.path)) { refusals.push(`${e.path}: a font is not published (its name and metadata tables are not checked)`); continue; }
    const image = imageRefusal(e.path, body0);
    if (image) { refusals.push(`${e.path}: ${image}`); continue; }
    let body = body0;
    // Markdown is published after its private blocks are dropped and its public blocks unwrapped, and
    // scanned after, so a private block may name what the public tree never may.
    let lines = body.toString("utf8").split("\n").map((text, i) => ({ text, n: i + 1 }));
    if (MARKED.some((re) => re.test(e.path))) {
      const m = markers(lines);
      if (m.error) { refusals.push(`${e.path}:${m.line}: ${m.error}`); continue; }
      lines = m.lines;
      body = Buffer.from(lines.map((l) => l.text).join("\n"), "utf8");
    }
    let history = false; // inside a CHANGELOG.md section from before 0.25.0, which keeps the old name
    // Each line, and each line joined to the next, so a name split across a line break is still found (named at
    // the line it starts on).
    for (const [i, { text: line, n }] of lines.entries()) {
      const next = lines[i + 1]?.text ?? "";
      for (const t of named((m) => m(line) || (!m(next) && m(`${line}\n${next}`)))) refusals.push(`${e.path}:${n}: names "${t}", a term on the private deny list`);
      for (const [why, re] of LEAKS) if (keyIn(re, line)) refusals.push(`${e.path}:${n}: holds ${why}`);
      if (e.path === "CHANGELOG.md" && /^##\s/.test(line)) history = beforeRename(line);
      if (!history && e.path !== OLD_NAME_FILE && !BINARY.test(e.path) && oldNameIn(line)) refusals.push(`${e.path}:${n}: holds the product's old name (only ${OLD_NAME_FILE} and CHANGELOG.md sections before 0.25.0 may)`);
    }
    files.push({ path: e.path, mode: e.mode, body });
  }
  return { files, refusals };
}

function clear(dir) {
  for (const f of readdirSync(dir)) if (f !== ".git") rmSync(join(dir, f), { recursive: true, force: true });
}

/** Why <dir> cannot receive a publish, or "". It must be outside the private repo, and a public
 * checkout or an empty folder: clearing anything else would delete files nobody meant to publish over. */
export function unsafeOut(root, out) {
  if (!out) return "--out needs a folder: a checkout of the public repo, or an empty folder";
  const r = resolve(root), o = resolve(out);
  if (o === r || o.startsWith(r + sep) || r.startsWith(o + sep)) return `${o} is the private repo, inside it or above it: give a public checkout outside it`;
  if (existsSync(o) && !existsSync(join(o, ".git")) && readdirSync(o).length) return `${o} has files but is not a git checkout: give the public repo's checkout, or an empty folder`;
  return "";
}

/** Why HEAD has no suite pass, or "" (retro 2026-12-07, Change 1). A tree without scripts/suite.mjs has no suite to run. */
function untested(root) {
  if (!git(root, ["ls-tree", "--name-only", "--full-tree", "HEAD", "scripts/suite.mjs"]).trim()) return "";
  let ran;
  try { ran = JSON.parse(readFileSync(join(git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(), STATE_DIR, "suite.json"), "utf8")); } catch {}
  // The same tree, or only commits that changed no code since the commit it ran on (PRD-RC-FASTER-2).
  return ran?.tree === git(root, ["rev-parse", "HEAD^{tree}"]).trim() || onlyNoCodeSince(root, ran?.commit, git(root, ["rev-parse", "HEAD"]).trim()) ? "" : "the full test suite has not passed on this commit: run `node scripts/suite.mjs`";
}

export function publish(root, out, { check = false } = {}) {
  const unsafe = unsafeOut(root, out);
  if (unsafe) return { code: 2, lines: [`HarteBurn publish refused: ${unsafe}. Nothing was written.`] };
  const { files, refusals } = plan(root);
  const lines = [];
  if (refusals.length) {
    lines.push(`HarteBurn publish refused (${refusals.length}): nothing was written.`, ...refusals.map((r) => `- ${r}`));
    return { code: 1, lines };
  }
  if (check) {
    lines.push(`HarteBurn publish would write ${files.length} files:`, ...files.map((f) => `  ${f.path}`));
    return { code: 0, lines };
  }
  const suite = untested(root);
  if (suite) return { code: 1, lines: [`HarteBurn publish refused: ${suite}. Nothing was written.`] };
  mkdirSync(out, { recursive: true });
  if (!existsSync(join(out, ".git"))) git(out, ["init", "-q", "-b", "main"]);
  clear(out);
  for (const f of files) {
    const dest = join(out, f.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, f.body, { mode: f.mode === "100755" ? 0o755 : 0o644 });
  }
  git(out, ["add", "-A"]);
  const changed = git(out, ["status", "--porcelain"]).trim();
  if (!changed) {
    lines.push("HarteBurn publish: the public tree already matches; no commit made.");
    return { code: 0, lines };
  }
  const version = (() => {
    try { return JSON.parse(readFileSync(join(out, ".claude-plugin/plugin.json"), "utf8")).version || ""; } catch { return ""; }
  })();
  // The message names no private commit (Security, piece 1). A checkout with no git identity gets the publish's own.
  const identity = (() => { try { git(out, ["config", "user.email"]); return []; } catch { return ["-c", "user.name=HarteBurn publish", "-c", "user.email=publish@ngentix.ai"]; } })();
  git(out, [...identity, "commit", "-q", "-m", `Publish HarteBurn${version ? " " + version : ""}`, "-m", `${files.length} files from the private repo.`]);
  lines.push(`HarteBurn publish: ${files.length} files committed in ${out} (not pushed; pushing is the owner's act).`);
  return { code: 0, lines };
}

const invoked = process.argv[1] && resolve(process.argv[1]).endsWith("publish.mjs");
if (invoked) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--out");
  const value = at >= 0 ? args[at + 1] : undefined;
  if (!value || value.startsWith("--")) {
    console.error("usage: node scripts/publish.mjs --out <public checkout or empty folder> [--check]");
    process.exit(2);
  }
  const out = resolve(value);
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const r = publish(root, out, { check: args.includes("--check") });
  (r.code ? console.error : console.log)(r.lines.join("\n"));
  process.exit(r.code);
}
