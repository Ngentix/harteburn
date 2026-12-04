#!/usr/bin/env node
// A ratified Change has a home. Core ships in the plugin. Project lives in the repo's .harteburn/.
// User lives on this machine. A core Change built here is an override until it is submitted;
// a plugin update does not carry it, and does not delete it.

import { mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { BOARD_DIR, LEGACY, boardDir, homeDir, readBoardFile, writeBoardFile } from "./paths.mjs";

export function userHome(env = process.env) {
  return homeDir(env);
}

/** core | project | user, from the place the retro named. */
export function layerOf(where = "") {
  const w = String(where).toLowerCase();
  if (/\buser\b|this machine/.test(w)) return "user";
  if (/house rule|\bproject\b/.test(w) || w.includes(BOARD_DIR) || w.includes(LEGACY.boardDir)) return "project";
  if (/\bcore\b|\bskill\b|\bcharter\b|\bhook\b|\bplugin\b/.test(w)) return "core";
  return "project";
}

// The project layer lives in the board folder, so it is read and written only through readBoardFile and
// writeBoardFile (`root` set): a committed link or FIFO there is never read or written through, and a file
// that is not JSON is refused without echoing its text (PRD-RC-BOARD-LINKS).
function readList(path, root) {
  let text;
  if (root !== undefined) {
    if (!existsSync(path) && !isLink(path)) return [];
    text = readBoardFile(root, "changes.json");
    if (text === null) throw new Error("the board folder's changes.json is a link or not a regular file; HarteBurn does not follow it");
  } else {
    if (!existsSync(path)) return [];
    text = readFileSync(path, "utf8");
  }
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(`${root !== undefined ? "the board folder's changes.json" : path} is not valid JSON`); } // its text is never echoed
  return Array.isArray(data) ? data : [];
}

function writeList(path, rows, root) {
  const text = JSON.stringify(rows, null, 2) + "\n";
  if (root !== undefined) return writeBoardFile(root, "changes.json", text);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o600 });
}
const isLink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

export function layerPath(layer, { root = process.cwd(), home = userHome() } = {}) {
  if (layer === "project") return join(boardDir(root), "changes.json");
  if (layer === "user") return join(home, "changes.json");
  return join(home, "overrides.json");
}

/** Append a Change to the layer its `where` names. Core lands in the user override file. */
export function placeChange(change, opts = {}) {
  const layer = change.layer || layerOf(change.where);
  const path = layerPath(layer, opts);
  const row = {
    problem: String(change.problem || ""),
    cause: String(change.cause || ""),
    change: String(change.change || ""),
    how: String(change.how || ""),
    where: String(change.where || layer),
    layer,
    at: change.at || new Date().toISOString(),
  };
  const root = layer === "project" ? (opts.root ?? process.cwd()) : undefined;
  const rows = readList(path, root);
  rows.push(row);
  writeList(path, rows, root);
  return { path, row };
}

export function readLayer(layer, opts = {}) {
  return readList(layerPath(layer, opts), layer === "project" ? (opts.root ?? process.cwd()) : undefined);
}

const invoked = process.argv[1] && process.argv[1].endsWith("layers.mjs");
if (invoked) {
  const route = process.argv.indexOf("--route");
  if (route >= 0) {
    console.log(layerOf(process.argv[route + 1] || ""));
    process.exit(0);
  }
  const place = process.argv.indexOf("--place");
  const rootFlag = process.argv.indexOf("--root");
  if (place >= 0) {
    const change = JSON.parse(readFileSync(process.argv[place + 1], "utf8"));
    const root = rootFlag >= 0 ? process.argv[rootFlag + 1] : process.cwd();
    let placed;
    try { placed = placeChange(change, { root }); } catch (e) { console.error(`layers: ${e.message}`); process.exit(2); }
    console.log(`${placed.row.layer} ${placed.path}`);
    process.exit(0);
  }
  console.error("usage: layers.mjs --route <where> | --place <file.json> [--root <repo>]");
  process.exit(2);
}
