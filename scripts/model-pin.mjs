// The model the person's settings name, checked at every session start (jg 2026-12-15: sessions kept landing on
// Opus 5). A bare alias ("opus") can resolve to an older model in a fresh session, and `/model opus` writes the alias
// back over a pinned id. A full id (a version digit in it) passes; anything else is said, to the person and the model.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

/** The notice for settings text whose "model" is a bare alias, or "" (pinned, unset, unreadable). */
export function modelPinNotice(settingsText) {
  let model;
  try { model = JSON.parse(settingsText).model; } catch { return ""; }
  if (typeof model !== "string" || !model || /\d/.test(model)) return "";
  const shown = model.replace(/[^\w.-]/g, "").slice(0, 40);
  return `⛔ HarteBurn: ~/.claude/settings.json "model" is the alias "${shown}", which can land a session on an older model. ` +
    `Pin the full id (e.g. "claude-opus-5-5"); switch with /model <full id>, never /model ${shown}.`;
}

/** The notice for the settings file under `home` (the person's home folder by default), or "". */
export function modelPinNoticeAt(home = homedir()) {
  try { return modelPinNotice(readFileSync(join(home, ".claude", "settings.json"), "utf8")); } catch { return ""; }
}
