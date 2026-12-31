#!/usr/bin/env node
// The full test suite on the committed tree, recorded for publish.mjs (retro 2026-12-07, ratified Change 1:
// 0.28.11 merged with a failing test, because the suite ran before the commit and that test reads HEAD).
//
//   node scripts/suite.mjs      by hand, after the release commit
//
// Refuses uncommitted or untracked files, runs `node --test` at the repo root, and on a pass writes the tree it
// and the commit it ran on to <git common dir>/harteburn/suite.json. A merge commit with the same tree keeps the
// pass, and so does a later commit when every one since changed no code (scripts/risk-paths.mjs).
import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { STATE_DIR } from "./paths.mjs";

const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const stop = (why) => { console.error(`HarteBurn suite: ${why}. Nothing recorded; publish will refuse this commit.`); process.exit(1); };

process.chdir(git("rev-parse", "--show-toplevel"));
const file = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), STATE_DIR, "suite.json");
const dirty = () => git("status", "--porcelain", "--untracked-files=all");
rmSync(file, { force: true });
if (dirty()) stop(`commit first, some tests read the commit and not your files:\n${dirty()}\n`);
const commit = git("rev-parse", "HEAD"), tree = git("rev-parse", `${commit}^{tree}`);
// Inside another node --test the first would make the run skip its files; the second can filter tests out.
const { NODE_TEST_CONTEXT, NODE_OPTIONS, ...env } = process.env;
const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { encoding: "utf8", env, maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "inherit"] });
const count = (k) => Number(new RegExp(`^# ${k} (\\d+)$`, "gm").exec((r.stdout || "").slice(-2000))?.[1] ?? 0);
const failing = (r.stdout || "").split("\n").filter((l) => /^\s*not ok /.test(l));
if (r.status !== 0) stop(`${count("fail")} of ${count("tests")} tests fail:\n${failing.join("\n")}\n`);
if (!count("pass")) stop("no test ran");
if (dirty() || git("rev-parse", "HEAD") !== commit) stop("the files or the commit changed while the suite ran");
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify({ tree, commit, tests: count("tests"), pass: count("pass"), at: new Date().toISOString() }) + "\n");
console.log(`HarteBurn suite: ${count("pass")} of ${count("tests")} pass on ${git("rev-parse", "--short", "HEAD")}; publish may use it.`);
