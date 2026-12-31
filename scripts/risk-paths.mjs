// Which paths change no code, and which always need their own Security review (PRD-RC-FASTER-2). The board
// (board-security.mjs) and publish.mjs carry a pass past commits that touch only NO_CODE paths. A project never
// widens these lists: they are code, reviewed like any other.
import { execFileSync } from "node:child_process";
import { GIT, SAFE_ARGS, gitEnv } from "./git-safe.mjs";
import { globRe } from "./globs.mjs";

/** An allow-list: any path not here is code. Nothing a script, the plugin or a session loads belongs on it. */
export const NO_CODE = ["CHANGELOG.md", "retros/**/*.md", "retros/*.md", "docs/reviews/**/*.md", "docs/reviews/*.md", "docs/superpowers/specs/**/*.md", "docs/superpowers/specs/*.md"];

/** The floor of paths that always need a Security review on their own piece, and that make the Prover's after pass
 * a guard sweep (prove-prompt.mjs, which adds the paths the project's own table names): the Done lock's scripts and
 * what they import, publishing, the hooks, seats and login, the service, the attack tools, the reviewer's charter, and
 * the script and charter that decide which after pass a change gets. */
export const PER_PIECE = [
  "scripts/risk-paths.mjs", "scripts/board-security.mjs", "scripts/board-schema.mjs", "scripts/board-md.mjs", "scripts/seat-gate.mjs", "scripts/seats.mjs",
  "scripts/prover-dispatch.mjs", "scripts/walkthrough.mjs", "scripts/git-safe.mjs", "scripts/globs.mjs", "scripts/paths.mjs",
  "scripts/board-sync.mjs", "scripts/phone.mjs", "scripts/rules-fetch.mjs",
  "scripts/publish.mjs", "scripts/redact.mjs", "scripts/suite.mjs", "scripts/login.mjs", "scripts/attack*.mjs", "hooks/**", "service/**", "agents/security.md",
  "scripts/prove-prompt.mjs", "agents/prover.md",
];

const NO_CODE_RES = NO_CODE.map(globRe), PER_PIECE_RES = PER_PIECE.map(globRe);
const on = (res, f) => res.some((re) => re.test(f));
// Inside those folders, still loaded by someone: the retro template, a file Claude Code or another agent reads as
// instructions wherever it lies, and anything in a dot folder (`.claude/skills/x/SKILL.md`), in any letter case.
const LOADED = /(^|\/)(\.|(claude|agents|gemini|skill)(\.[^/]*)?\.md$)|^retros\/TEMPLATE-retro\.md$/i;
// PER_PIECE wins, so widening NO_CODE by mistake never frees a path on the floor.
export const noCodePath = (f, allowed = NO_CODE_RES) => on(allowed, f) && !LOADED.test(f) && !on(PER_PIECE_RES, f);

const git = (repo, args) => execFileSync(GIT, [...SAFE_ARGS, "--no-replace-objects", ...args], {
  cwd: repo, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"], env: { ...gitEnv(process.env), GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
});
const FULL = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// A plain file, or no file on that side: never a symlink (120000), a nested repo (160000) or an executable.
const PLAIN = new Set(["000000", "100644"]);
const judged = new Map();

/**
 * The paths commit `sha` touches when all are NO_CODE, else null, by git's own record of it, never its message: each
 * path it adds, changes or removes, against every parent (a merge can carry a change of its own), with a rename read
 * as its old and its new path. Null whenever git cannot say.
 */
function noCodePaths(repo, sha) {
  if (!FULL.test(String(sha))) return null;
  const key = `${repo}\0${sha}`;
  if (!judged.has(key)) {
    let ok = false;
    const paths = [];
    try {
      const t = git(repo, ["diff-tree", "--root", "-m", "-r", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-commit-id", "--ignore-submodules=none", "--end-of-options", sha]).split("\0").filter(Boolean);
      ok = t.length % 2 === 0;
      for (let i = 0; ok && i < t.length; i += 2) {
        const [from, to] = t[i].split(" ");
        ok = /^:\d{6}$/.test(from) && PLAIN.has(from.slice(1)) && PLAIN.has(to) && noCodePath(t[i + 1]);
        paths.push(t[i + 1]);
      }
    } catch { ok = false; }
    judged.set(key, ok ? paths : null);
  }
  return judged.get(key);
}
/** Whether `f` is on the PER_PIECE floor. */
export const perPiecePath = (f) => on(PER_PIECE_RES, f);
/** Whether commit `sha` touches only NO_CODE paths. */
export const noCodeCommit = (repo, sha) => noCodePaths(repo, sha) !== null;

/** Whether a pass on commit `from` still stands at commit `to`: `to` descends from it, and every commit in between
 * is noCodeCommit, judged one at a time, so a change that a later commit takes back still ends it. `named`: patterns
 * a project's own table lists for review; a path one of them matches is never carried, whatever NO_CODE says. */
export function onlyNoCodeSince(repo, from, to, named = []) {
  if (!FULL.test(String(from)) || !FULL.test(String(to))) return false;
  try {
    git(repo, ["merge-base", "--is-ancestor", "--end-of-options", from, to]);
    return git(repo, ["rev-list", "--end-of-options", `${from}..${to}`]).split("\n").filter(Boolean).every((c) => { const p = noCodePaths(repo, c); return !!p && !p.some((f) => on(named, f)); });
  } catch { return false; }
}
