import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { faults } from "../lib/note.js";
import { readJson } from "../lib/nebius.js";
import { problems } from "../lib/schema.js";
import { readingSchema } from "../lib/read.js";

// A stand-in for Nebius Token Factory: answers from a queue and remembers what it was asked.
let queue = [];
let asked = [];
const fake = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  asked.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
  const next = queue.shift() ?? { status: 500, body: "queue is empty" };
  res.writeHead(next.status ?? 200, { "content-type": "application/json" });
  res.end(
    typeof next.body === "string" && next.status
      ? next.body
      : JSON.stringify({
          choices: [{ finish_reason: next.finish ?? "stop", message: { content: typeof next.say === "string" ? next.say : JSON.stringify(next.say) } }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
  );
});

let app;
let base;
const listen = (s) => new Promise((r) => s.listen(0, "127.0.0.1", () => r(s.address().port)));
const post = async (path, body) => {
  const res = await fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};

before(async () => {
  process.env.NEBIUS_BASE_URL = `http://127.0.0.1:${await listen(fake)}/v1`;
  process.env.REQUESTS_PER_10_MIN = "40";
  const { createApp } = await import("../server.js");
  app = createApp();
  base = `http://127.0.0.1:${await listen(app)}`;
});
after(() => {
  app.close();
  fake.close();
});
beforeEach(() => {
  queue = [];
  asked = [];
  process.env.NEBIUS_API_KEY = "test-key-123";
});

const photo = "data:image/jpeg;base64,/9j/4AAQ";
const tx = (over = {}) => ({
  kind: "receipt", direction: "out", party: "Toko Plastik Anugerah", date: "2026-12-20", payment: "cash",
  lines: [{ name: "Plastik klip", qty_text: "2", unit_price_text: "15.000", amount_text: "30.000", category: "packaging" }],
  extras: [], total_text: "30.000", paid_text: null, change_text: null, unreadable: [], ...over,
});

test("without a key the app still runs, and says so", async () => {
  process.env.NEBIUS_API_KEY = "";
  const status = await (await fetch(`${base}/api/status`)).json();
  assert.equal(status.ready, false);
  const r = await post("/api/read", { message: "jual 3 kaos 450rb" });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, "no_key");
});

test("a photo is read with the schema, and the key stays on the server", async () => {
  queue.push({ say: { transactions: [tx()] } });
  const r = await post("/api/read", { photo, shop: "Kaos Lintang", today: "2026-12-31" });
  assert.equal(r.status, 200);
  assert.equal(r.json.transactions[0].total_text, "30.000");
  const { body, auth, url } = asked[0];
  assert.equal(url, "/v1/chat/completions");
  assert.equal(auth, "Bearer test-key-123");
  assert.equal(body.model, "nvidia/Nemotron-3.5-Super-VL");
  assert.equal(body.response_format.type, "json_schema");
  assert.equal(body.response_format.json_schema.strict, true);
  assert.equal(body.messages[1].content[1].image_url.url, photo);
  assert.match(body.messages[1].content[0].text, /Kaos Lintang/);
  assert.ok(!JSON.stringify(r.json).includes("test-key-123"));
});

test("an endpoint that refuses the schema gets plain JSON mode", async () => {
  queue.push({ status: 400, body: "response_format json_schema is not supported" }, { say: { transactions: [tx()] } });
  const r = await post("/api/read", { photo });
  assert.equal(r.status, 200);
  assert.deepEqual(asked.map((a) => a.body.response_format.type), ["json_schema", "json_object"]);
});

test("the first look copies without reasoning, the closer look reasons", async () => {
  queue.push({ say: { transactions: [tx()] } }, { say: { transactions: [tx()] } });
  await post("/api/read", { photo });
  await post("/api/reread", { photo, transactions: [tx({ total_text: "36.000" })] });
  assert.deepEqual(asked.map((a) => a.body.chat_template_kwargs.enable_thinking), [false, true]);
  assert.deepEqual(asked.map((a) => a.body.temperature), [0, undefined]);
});

test("an endpoint without a reasoning switch still gets the schema", async () => {
  queue.push({ status: 400, body: "unknown field chat_template_kwargs" }, { say: { transactions: [tx()] } });
  assert.equal((await post("/api/read", { photo })).status, 200);
  assert.equal(asked[1].body.chat_template_kwargs, undefined);
  assert.equal(asked[1].body.response_format.type, "json_schema");
});

test("a request that keeps being refused is an error, not a loop", async () => {
  queue.push({ status: 400, body: "no" }, { status: 400, body: "no thinking" }, { status: 400, body: "no" });
  const r = await post("/api/read", { photo });
  assert.equal(r.json.error, "bad_request");
  assert.equal(asked.length, 3);
});

test("a malformed answer goes back once with the reason", async () => {
  queue.push({ say: "Sure! Here it is: {\"transactions\": [{}]}" }, { say: { transactions: [tx()] } });
  const r = await post("/api/read", { photo });
  assert.equal(r.status, 200);
  assert.match(asked[1].body.messages.at(-1).content, /transactions\[0\]\.kind: missing/);
  assert.equal(r.json.usage.calls, 2);
});

test("two malformed answers are an error, not a guess", async () => {
  queue.push({ say: "no" }, { say: "still no" });
  const r = await post("/api/read", { photo });
  assert.equal(r.status, 502);
  assert.equal(r.json.error, "bad_answer");
});

test("a busy endpoint is tried again", async () => {
  queue.push({ status: 503, body: "overloaded" }, { say: { transactions: [tx()] } });
  assert.equal((await post("/api/read", { photo })).status, 200);
  assert.equal(asked.length, 2);
});

test("the closer look gets the strips and the problem that the code found", async () => {
  queue.push({ say: { transactions: [tx()] } });
  const wrong = tx({ total_text: "36.000" });
  const r = await post("/api/reread", { photo, strips: [photo, photo], transactions: [wrong] });
  assert.equal(r.status, 200);
  const content = asked[0].body.messages[1].content;
  assert.match(content[0].text, /add up to 30\.000, but the total you copied is 36\.000/);
  assert.equal(content.filter((c) => c.type === "image_url").length, 3);
});

test("a reading without problems can't be sent for a closer look", async () => {
  assert.equal((await post("/api/reread", { photo, transactions: [tx()] })).status, 400);
  assert.equal(asked.length, 0);
});

test("a note with its own numbers is refused, and after two tries there is none", async () => {
  const facts = { income: { kind: "money", value: 3000000 }, expense: { kind: "money", value: 1418000 } };
  queue.push({ say: { sentences: ["Masuk 3 juta, keluar {expense}."] } }, { say: { sentences: ["Uang masuk {income}, keluar {expense}."] } });
  const good = await post("/api/note", { facts, lang: "id" });
  assert.deepEqual(good.json.sentences, ["Uang masuk {income}, keluar {expense}."]);
  queue.push({ say: { sentences: ["{income} {profit}"] } }, { say: { sentences: ["1"] } });
  assert.equal((await post("/api/note", { facts })).json.sentences, null);
});

test("a question comes back as a query", async () => {
  const query = { measure: "sum", direction: "out", categories: ["shipping"], party: null, text: null, from: "2026-12-01", to: "2026-12-31", group: "none" };
  queue.push({ say: query });
  const r = await post("/api/ask", { question: "Ongkir bulan ini berapa?", today: "2026-12-31", parties: ["Ekspedisi Laju"] });
  assert.deepEqual(r.json.query, query);
  assert.match(asked[0].body.messages[1].content[0].text, /Ekspedisi Laju/);
});

test("bad input is refused before it reaches the model", async () => {
  assert.equal((await post("/api/read", {})).status, 400);
  assert.equal((await post("/api/read", { photo: "https://example.com/a.jpg" })).status, 400);
  assert.equal((await post("/api/read", { photo: "data:image/svg+xml;base64,AAAA" })).status, 400);
  assert.equal((await post("/api/ask", { question: " " })).status, 400);
  assert.equal(asked.length, 0);
});

test("files outside the public folder can't be read", async () => {
  for (const path of ["/..%2fserver.js", "/%2e%2e/package.json", "/js/..%2f..%2fserver.js", "/%zz"]) {
    assert.equal((await fetch(`${base}${path}`)).status, 404, path);
  }
  const page = await fetch(`${base}/`);
  assert.match(page.headers.get("content-security-policy"), /default-src 'self'/);
});

test("one visitor can't drain a shared demo", async () => {
  let last;
  for (let i = 0; i < 45; i++) last = await post("/api/read", {});
  assert.equal(last.status, 429);
});

test("readJson gets past thinking and fences", () => {
  assert.deepEqual(readJson('<think>maybe {"a":0}</think>```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(readJson('The set {x} gives {"a":{"b":2}}'), { a: { b: 2 } });
  assert.equal(readJson("nothing"), undefined);
});

test("the schema checker names the field", () => {
  assert.deepEqual(problems(readingSchema, { transactions: [tx()] }), []);
  assert.match(problems(readingSchema, { transactions: [tx({ direction: "sideways" })] })[0], /transactions\[0\]\.direction/);
});

test("faults finds digits, number words, unknown facts and stray braces", () => {
  const facts = { income: {}, net: {} };
  assert.deepEqual(faults(["{income} masuk, sisa {net}."], facts), []);
  assert.equal(faults(["{income} masuk 5 kali, sisa {net}."], facts).length, 1);
  assert.equal(faults(["{income} masuk, sisa dua juta {net}."], facts).length, 1);
  assert.equal(faults(["{income} {net} {gross}"], facts).length, 1);
  assert.equal(faults(["{income} {net"], facts).length, 2);
});
