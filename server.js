// Serves the app and passes readings to Nebius Token Factory. It keeps nothing: the book lives in the browser.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isoToday, settle, validDate } from "./public/js/checks.js";
import { toQuery } from "./lib/ask.js";
import { config, ModelError } from "./lib/nebius.js";
import { writeNote } from "./lib/note.js";
import { closerLook, describe, firstLook } from "./lib/read.js";

const PUBLIC = join(fileURLToPath(new URL(".", import.meta.url)), "public");
const MAX_BODY = 12 * 1024 * 1024;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".woff2": "font/woff2", ".jpg": "image/jpeg", ".png": "image/png",
  ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
};
const HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(self), microphone=(), geolocation=()",
  "content-security-policy":
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

// ---------- requests ----------

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { ...HEADERS, "content-type": TYPES[".json"], "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
};

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ModelError("too_big", "The photo is too large", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ModelError("bad_input", "The request isn't valid JSON", 400);
  }
}

const bad = (message) => new ModelError("bad_input", message, 400);
const isPhoto = (s) => typeof s === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s);

function common(input) {
  const photo = input.photo ?? null;
  const message = typeof input.message === "string" ? input.message.trim().slice(0, 2000) : null;
  if (photo && !isPhoto(photo)) throw bad("The photo must be a JPEG, PNG or WebP image");
  if (!photo && !message) throw bad("Send a photo or a message");
  return {
    photo,
    message: photo ? null : message,
    shop: typeof input.shop === "string" ? input.shop.trim().slice(0, 80) : "",
    today: validDate(input.today) ? input.today : isoToday(),
  };
}

const routes = {
  async read(input) {
    const { data, usage, model } = await firstLook(common(input));
    return { transactions: data.transactions, usage, model };
  },
  async reread(input) {
    const base = common(input);
    const strips = (Array.isArray(input.strips) ? input.strips : []).slice(0, 4);
    if (!strips.every(isPhoto)) throw bad("Every strip must be an image");
    const before = Array.isArray(input.transactions) ? input.transactions.slice(0, 30) : [];
    // The checks run again here, so the model only hears about problems the code found.
    const problems = before.flatMap((t) => describe(settle(t, { today: base.today }).issues));
    if (!problems.length) throw bad("There is nothing to look at again");
    const { data, usage, model } = await closerLook({ ...base, strips, reading: { transactions: before }, problems });
    return { transactions: data.transactions, usage, model };
  },
  async note(input) {
    const facts = Object.fromEntries(
      Object.entries(input.facts ?? {}).slice(0, 30).filter(([k, f]) => /^[a-z_]{1,40}$/.test(k) && f && typeof f === "object")
        .map(([k, f]) => [k, { kind: String(f.kind).slice(0, 20), value: typeof f.value === "number" ? f.value : String(f.value).slice(0, 80) }]),
    );
    if (Object.keys(facts).length < 2) throw bad("There are no facts to write about");
    return writeNote({ facts, lang: input.lang === "en" ? "en" : "id" });
  },
  async ask(input) {
    const question = String(input.question ?? "").trim().slice(0, 300);
    if (!question) throw bad("Ask a question");
    const parties = (Array.isArray(input.parties) ? input.parties : []).map((p) => String(p).slice(0, 60));
    const { data, usage, model } = await toQuery({ question, parties, today: validDate(input.today) ? input.today : isoToday() });
    return { query: data, usage, model };
  },
};

// ---------- a shared demo shouldn't be drained by one visitor ----------

const WINDOW = 10 * 60 * 1000;
const LIMIT = Number(process.env.REQUESTS_PER_10_MIN ?? 40);
const DAILY = Number(process.env.REQUESTS_PER_DAY ?? 2000);
// Behind a proxy the visitor's address is in a header. Vercel always sets it itself.
const PROXY = process.env.TRUST_PROXY === "1" || Boolean(process.env.VERCEL);
const seen = new Map();
const today = { day: "", count: 0 };

/** One key pays for every visitor, so the whole server stops at a daily limit. */
function budgetLeft() {
  const day = new Date().toISOString().slice(0, 10);
  if (today.day !== day) Object.assign(today, { day, count: 0 });
  return ++today.count <= DAILY;
}

function allowed(req) {
  const proxy = PROXY ? req.headers["x-forwarded-for"]?.split(",")[0].trim() : null;
  const who = proxy || req.socket.remoteAddress || "?";
  const now = Date.now();
  const recent = (seen.get(who) ?? []).filter((t) => now - t < WINDOW);
  if (recent.length >= LIMIT) return false;
  recent.push(now);
  seen.set(who, recent);
  if (seen.size > 5000) for (const [k, v] of seen) if (now - v.at(-1) > WINDOW) seen.delete(k);
  return true;
}

// ---------- files ----------

async function file(pathname, res) {
  try {
    const path = normalize(join(PUBLIC, decodeURIComponent(pathname === "/" ? "/index.html" : pathname)));
    if (!path.startsWith(PUBLIC + sep)) return send(res, 404, { error: "not_found" });
    const data = await readFile(path);
    const type = TYPES[extname(path)] ?? "application/octet-stream";
    const cache = /\.(woff2|jpg)$/.test(path) ? "public, max-age=86400" : "no-cache";
    res.writeHead(200, { ...HEADERS, "content-type": type, "cache-control": cache });
    res.end(data);
  } catch {
    send(res, 404, { error: "not_found" });
  }
}

/** Answers one request. The server below uses it, and so does the function in api/ for hosts without a server. */
export async function handle(req, res) {
  try {
    const { pathname } = new URL(req.url, "http://app.local");
    if (pathname === "/api/status") return send(res, 200, { ready: Boolean(config().key), model: config().model });
    const route = pathname.startsWith("/api/") ? routes[pathname.slice(5)] : null;
    if (route) {
      if (req.method !== "POST") return send(res, 405, { error: "method" }, { allow: "POST" });
      if (!allowed(req)) throw new ModelError("too_many", "Too many requests, try again in a few minutes", 429);
      const input = await body(req);
      if (!config().key) throw new ModelError("no_key", "NEBIUS_API_KEY is not set", 503);
      if (!budgetLeft()) throw new ModelError("day_full", "This demo has reached its limit for today", 429);
      return send(res, 200, await route(input));
    }
    if (pathname.startsWith("/api/")) return send(res, 404, { error: "not_found" });
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "method" }, { allow: "GET" });
    return await file(pathname, res);
  } catch (error) {
    if (error instanceof ModelError) return send(res, error.status, { error: error.code, message: error.message });
    console.error(error.message);
    return send(res, 500, { error: "server" });
  }
}

export const createApp = () => createServer(handle);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8080);
  createApp().listen(port, () => {
    const { key, model } = config();
    console.log(`Nota Jadi Buku: http://localhost:${port}`);
    console.log(key ? `Reading with ${model}` : "No NEBIUS_API_KEY: only the built-in examples work");
  });
}
