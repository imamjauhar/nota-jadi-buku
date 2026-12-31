// Reads the 50 sample papers with the real model and compares every number with the answer key.
//
//   npm install            (once, for the image tool "sharp")
//   npm run eval           all 50 papers
//   npm run eval -- --only=nota --limit=5
//
// The number that matters most is "wrong and not flagged": amounts that would have entered the book
// without a question. A wrong reading that the checks catch costs the seller a tap, not a wrong book.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { choose, needsSecondLook, settle, waitsForOwner } from "../public/js/checks.js";
import { config } from "../lib/nebius.js";
import { closerLook, describe, firstLook } from "../lib/read.js";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")).map(([k, v]) => [k, v ?? "1"]));
const folder = new URL("../public/samples/", import.meta.url);
const { papers, shop, today } = JSON.parse(readFileSync(new URL("answers.json", folder)));
const { default: sharp } = await import("sharp").catch(() => {
  console.error('The closer look needs "sharp": run npm install first.');
  process.exit(1);
});

const names = Object.keys(papers).filter((n) => !args.only || n.startsWith(args.only)).slice(0, Number(args.limit ?? 1e9));
const PRICE = { input: Number(process.env.PRICE_INPUT ?? 0.3), output: Number(process.env.PRICE_OUTPUT ?? 0.9) };
const url = (buffer) => `data:image/jpeg;base64,${buffer.toString("base64")}`;

async function strips(buffer) {
  const { width, height } = await sharp(buffer).metadata();
  const count = height > width * 1.15 ? 3 : 2;
  const part = Math.floor(height / (count - (count - 1) * 0.14));
  return Promise.all(
    Array.from({ length: count }, async (_, i) => {
      const top = Math.min(Math.floor(i * part * 0.86), height - part);
      return url(await sharp(buffer).extract({ left: 0, top, width, height: part }).resize({ width: 1600 }).jpeg({ quality: 86 }).toBuffer());
    }),
  );
}

const sorted = (list) => JSON.stringify([...list].sort((a, b) => a - b));
const plainName = (s) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

function compare(got, key) {
  const want = settle(key, { today });
  if (!got) return { total: false, lines: false, date: false, direction: false, party: false };
  const a = plainName(got.party);
  const b = plainName(want.party);
  return {
    total: got.total === want.total,
    lines: sorted(got.lines.map((l) => l.amount)) === sorted(want.lines.map((l) => l.amount)),
    date: got.date === want.date,
    direction: got.direction === want.direction,
    party: a === b || (a && b && (a.includes(b) || b.includes(a))) || false,
  };
}

async function one(name) {
  const paper = papers[name];
  const buffer = readFileSync(new URL(name, folder));
  const photo = url(buffer);
  const usage = { prompt_tokens: 0, completion_tokens: 0, ms: 0 };
  const count = (u) => Object.keys(usage).forEach((k) => (usage[k] += u[k]));
  const settleAll = (list) => list.map((tx) => settle(tx, { today }));

  const first = await firstLook({ photo, shop, today });
  count(first.usage);
  const before = settleAll(first.data.transactions);
  let after = before;
  if (before.some(needsSecondLook)) {
    const problems = before.flatMap((s) => describe(s.issues));
    const second = await closerLook({ photo, strips: await strips(buffer), reading: first.data, problems, shop, today });
    count(second.usage);
    const again = settleAll(second.data.transactions);
    after = again.length === before.length ? before.map((s, i) => (needsSecondLook(s) ? choose(s, again[i]) : s)) : again;
  }
  return paper.transactions.map((key, i) => ({
    name, index: i, usage: i ? null : usage,
    looks: after === before ? 1 : 2,
    first: compare(before[i], key),
    final: compare(after[i], key),
    asks: after.length !== paper.transactions.length || !after[i] || waitsForOwner(after[i]),
    paperWrong: Boolean(paper.paper_sum_is_wrong),
    flaggedSum: after[i]?.issues.some((x) => x.code === "sum_mismatch") ?? false,
    reading: after[i] && { total: after[i].total, lines: after[i].lines.map((l) => l.amount), date: after[i].date, party: after[i].party },
  }));
}

const queue = [...names];
const rows = [];
const failed = [];
await Promise.all(
  Array.from({ length: Number(args.concurrency ?? 4) }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      try {
        const result = await one(name);
        rows.push(...result);
        const bad = result.filter((r) => !r.final.total).length;
        console.log(`${bad ? "✗" : "✓"} ${name}${result[0].looks > 1 ? "  (looked twice)" : ""}${bad ? `  ${bad} wrong` : ""}`);
      } catch (error) {
        failed.push({ name, error: error.message });
        console.log(`! ${name}  ${error.message}`);
      }
    }
  }),
);

const n = rows.length || 1;
const share = (test) => {
  const hits = rows.filter(test).length;
  return `${hits} of ${rows.length} (${Math.round((hits / n) * 100)}%)`;
};
const tokens = rows.reduce((a, r) => (r.usage ? { input: a.input + r.usage.prompt_tokens, output: a.output + r.usage.completion_tokens, ms: a.ms + r.usage.ms } : a), { input: 0, output: 0, ms: 0 });
const cost = (tokens.input * PRICE.input + tokens.output * PRICE.output) / 1e6;
const wrongSums = rows.filter((r) => r.paperWrong);
const read = names.length - failed.length || 1;

const report = `Model ${config().model}, ${read} papers, ${rows.length} transactions, ${new Date().toISOString().slice(0, 10)}

| | First look | After the closer look |
| --- | --- | --- |
| Total right | ${share((r) => r.first.total)} | ${share((r) => r.final.total)} |
| Every line amount right | ${share((r) => r.first.lines)} | ${share((r) => r.final.lines)} |
| Date right | ${share((r) => r.first.date)} | ${share((r) => r.final.date)} |
| In or out right | ${share((r) => r.first.direction)} | ${share((r) => r.final.direction)} |
| Shop or person right | ${share((r) => r.first.party)} | ${share((r) => r.final.party)} |

- Wrong total and not flagged: **${rows.filter((r) => !r.final.total && !r.asks).length}**
- Papers whose own sum is wrong, flagged: ${wrongSums.filter((r) => r.flaggedSum).length} of ${wrongSums.length}
- Papers that needed a closer look: ${new Set(rows.filter((r) => r.looks > 1).map((r) => r.name)).size}
- Per paper: ${(tokens.ms / read / 1000).toFixed(1)} s, ${Math.round(tokens.input / read)} tokens in, ${Math.round(tokens.output / read)} out, $${(cost / read).toFixed(5)}
${failed.length ? `- Not read: ${failed.map((f) => f.name).join(", ")}\n` : ""}`;

console.log(`\n${report}`);
mkdirSync(new URL("../results/", import.meta.url), { recursive: true });
writeFileSync(new URL("../results/latest.md", import.meta.url), report);
writeFileSync(new URL("../results/latest.json", import.meta.url), `${JSON.stringify({ rows, failed, tokens, cost }, null, 1)}\n`);
