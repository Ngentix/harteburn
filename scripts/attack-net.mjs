#!/usr/bin/env node
// The attacker agent's only way to send a request (rc-security piece 18, PRD-SEC-ATTACKER.md steps 1-6):
// loopback only: an address or localhost, never a looked-up name (no DNS leaves the machine), connected to the
// checked address, checked again after each redirect; every call logged; rate, count and
// deadline caps from the run's state.json.
import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const BODY_CAP = 64 * 1024;
export const MAX_REDIRECTS = 5;
export const PER_SECOND = 5;
export const PER_RUN = 2000;
const TIMEOUT_MS = 10_000;

/** True only for an IPv4 address in 127.0.0.0/8 or the IPv6 address ::1 (any spelling). A name is never loopback. */
export function isLoopback(addr) {
  if (typeof addr !== "string") return false;
  const v = isIP(addr);
  if (v === 4) return addr.split(".")[0] === "127";
  if (v === 6) {
    try { return new URL(`http://[${addr}]/`).hostname === "[::1]"; } catch { return false; }
  }
  return false;
}

/** A real run folder: <state>/attack-runs/<sha12>-<ms>, no link or ".." on the way, and the claim in <state> names it
 * (automated review of cb28e7b: a run folder the agent picks could carry another port or no deadline). */
export const RUN_NAME = /^[0-9a-f]{12}-\d{1,16}$/;
export function realRun(runDir) {
  try {
    // The run folder itself is no link; names are checked on the real path (a repo reached through a link still works).
    const abs = resolve(String(runDir));
    if (lstatSync(abs).isSymbolicLink() || !lstatSync(abs).isDirectory()) return false;
    const real = realpathSync(abs);
    if (!RUN_NAME.test(basename(real)) || basename(dirname(real)) !== "attack-runs" || basename(abs) !== basename(real)) return false;
    const claim = JSON.parse(readFileSync(join(dirname(dirname(real)), "attack.claim"), "utf8"));
    return claim?.run === basename(real);
  } catch {
    return false;
  }
}
const readState = (runDir) => {
  try { return JSON.parse(readFileSync(join(runDir, "state.json"), "utf8")); } catch { return null; }
};
const writeState = (runDir, s) => {
  const p = join(runDir, "state.json");
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, p);
};
// One request at a time per run: parallel calls (the agent may send several Bash calls at once) would each read the
// same count (Prover on 69923d5, step 5: 7 requests in one second). A mkdir lock, retried for 3 s, stale after 10 s.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function locked(runDir, fn) {
  const lock = join(runDir, "state.lock");
  for (let i = 0; ; i++) {
    try { mkdirSync(lock); break; } catch {
      try { if (Date.now() - statSync(lock).mtimeMs > 10_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch {}
      if (i >= 300) return "the run is busy (its state lock is held)";
      pause(10);
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}
const log = (runDir, row) => {
  try { appendFileSync(join(runDir, "requests.jsonl"), JSON.stringify(row) + "\n", { mode: 0o600 }); } catch {}
};

/** The caps (step 5), for every hop: a reason to refuse, or { left } (ms to the deadline) with the hop counted. */
const takeSlot = (runDir, t) => locked(runDir, () => {
  const s = readState(runDir);
  if (!s) return "no run state (start the run with /attack)";
  const deadline = typeof s.deadline === "number" ? s.deadline : Date.parse(String(s.deadline ?? ""));
  if (!Number.isFinite(deadline) || t > deadline) return "the run's deadline has passed";
  const count = Number(s.count) || 0;
  if (count >= PER_RUN) return `the run's cap of ${PER_RUN} requests is reached`;
  const recent = (Array.isArray(s.recent) ? s.recent : []).filter((x) => Number(x) > t - 1000);
  if (recent.length >= PER_SECOND) return `more than ${PER_SECOND} requests in one second`;
  writeState(runDir, { ...s, count: count + 1, recent: [...recent, t] });
  return { left: deadline - t };
});

// No name is ever looked up: a lookup of a name the agent picks leaves the machine through DNS, refused or not
// (Security F1 on e112bab: a file read, base32 in a hostname). Only an address, or localhost as 127.0.0.1.
function addressesOf(host) {
  const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (isIP(bare)) return [bare];
  if (bare.toLowerCase() === "localhost") return ["127.0.0.1"];
  return [];
}

/** One hop's refusal reason, or { address } to connect to. */
function check(url, appPort) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return { refused: `scheme ${url.protocol} is not http or https` };
  // Only the run's own app: another service on this machine (a database's admin page, another dev server) is not
  // the target (Security review of this script, 2026-12-28).
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (port !== appPort) return { refused: `port ${port} is not the app's port ${appPort}` };
  const addrs = addressesOf(url.hostname);
  if (!addrs.length) return { refused: "a host name is never looked up: use 127.0.0.1, [::1] or localhost" };
  if (!isLoopback(addrs[0])) return { refused: `${addrs[0]} is not loopback` };
  return { address: addrs[0] };
}

function send(url, address, req, timeout = TIMEOUT_MS) {
  return new Promise((done) => {
    const mod = url.protocol === "https:" ? https : http;
    const headers = { ...(req.headers && typeof req.headers === "object" ? req.headers : {}), host: url.host };
    const r = mod.request({
      host: address, family: isIP(address), port: url.port || (url.protocol === "https:" ? 443 : 80),
      path: `${url.pathname}${url.search}`, method: req.method, headers, servername: isIP(url.hostname) ? undefined : url.hostname,
      // A local dev server's certificate is usually self-signed; the address is already checked to be loopback.
      rejectUnauthorized: false, timeout, agent: false,
      lookup: () => { throw new Error("no second lookup"); },
    }, (res) => {
      const chunks = []; let size = 0;
      res.on("data", (c) => {
        if (size >= BODY_CAP) return;
        chunks.push(c.subarray(0, BODY_CAP - size)); size += Math.min(c.length, BODY_CAP - size);
        if (size >= BODY_CAP) res.destroy();
      });
      const end = () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") });
      res.on("end", end); res.on("close", end); res.on("error", end);
    });
    r.on("timeout", () => r.destroy(new Error("timed out")));
    // One wall-clock bound for the whole request, not only idle time (automated review of cb28e7b).
    const wall = setTimeout(() => r.destroy(new Error("timed out")), timeout);
    r.on("close", () => clearTimeout(wall));
    r.on("error", (e) => done({ error: String(e.message || e) }));
    if (req.body != null) r.write(typeof req.body === "string" ? req.body : JSON.stringify(req.body));
    r.end();
  });
}

/** Steps 2-5. `opts.now` (tests): () -> ms. */
export async function attackRequest(runDir, req, { now = Date.now } = {}) {
  const at = new Date(now()).toISOString();
  const method = String(req?.method ?? "GET").toUpperCase();
  // The log keeps the outcome only, never headers or bodies (an app's cookies and tokens; automated review of 75d0648).
  const out = (row) => {
    const { status, refused, error } = row;
    log(runDir, { at, method, url: String(req?.url ?? "").slice(0, 2000), ...(status != null && { status }), ...(refused != null && { refused }), ...(error != null && { error }) });
    return row;
  };
  // Nothing is written to a folder that is not the claimed run's own.
  if (!realRun(runDir)) return { refused: "not a run folder /attack started (or its run has ended)" };
  if (!/^[A-Z]{1,16}$/.test(method)) return out({ refused: "a method is letters only" });
  let url;
  try { url = new URL(String(req?.url ?? "")); } catch { return out({ refused: "not a URL" }); }
  const appPort = Number(readState(runDir)?.port);
  if (!Number.isInteger(appPort) || appPort < 1 || appPort > 65535) return out({ refused: "the run has no app port (start the run with /attack)" });
  let m = method, body = req.body, hops = 0;
  for (;;) {
    const slot = takeSlot(runDir, now());
    if (typeof slot === "string") return out({ refused: hops ? `redirect ${hops}: ${slot}` : slot });
    const c = check(url, appPort);
    if (c.refused) return out({ refused: hops ? `redirect ${hops} to ${url.href}: ${c.refused}` : c.refused });
    const res = await send(url, c.address, { method: m, headers: req.headers, body }, Math.max(1, Math.min(TIMEOUT_MS, slot.left)));
    if (res.error) return out({ error: res.error });
    const loc = res.headers?.location;
    if (res.status >= 300 && res.status < 400 && loc) {
      if (hops >= MAX_REDIRECTS) return out({ refused: `more than ${MAX_REDIRECTS} redirects` });
      hops++;
      try { url = new URL(loc, url); } catch { return out({ refused: "a redirect to something that is not a URL" }); }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && m === "POST")) { m = "GET"; body = undefined; }
      continue;
    }
    return out({ status: res.status, headers: res.headers, body: res.body, ...(hops ? { redirects: hops } : {}) });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [runDir, b64] = process.argv.slice(2);
  let req;
  try {
    if (!runDir || !b64 || process.argv.length !== 4 || !/^[A-Za-z0-9_-]+$/.test(b64)) throw new Error();
    req = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
    if (!req || typeof req !== "object" || Array.isArray(req) || typeof req.url !== "string") throw new Error();
  } catch {
    process.stderr.write("usage: attack-net.mjs <run folder> <base64url of {\"method\",\"url\",\"headers\",\"body\"}>\n");
    process.exit(2);
  }
  attackRequest(runDir, req).then((r) => { process.stdout.write(JSON.stringify(r) + "\n"); });
}
