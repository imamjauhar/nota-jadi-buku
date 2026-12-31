// Example mode: the 50 drawn papers and their answer key, for when the server has no key.
let answers = null;

export async function loadAnswers() {
  answers ??= await (await fetch("samples/answers.json")).json();
  return answers;
}

export async function answerFor(name) {
  const { papers } = await loadAnswers();
  return papers[name]?.transactions ?? null;
}

// The papers offered on the first screen: a neat one, a wrong sum, a list, a payout.
export const SHOWN = ["struk-02.jpg", "nota-03.jpg", "harian-01.jpg", "pasar-02.jpg", "transfer-03.jpg", "nota-05.jpg"];

/** The recorded queries for the three example questions. */
export function exampleQuery(index, today) {
  const month = { from: `${today.slice(0, 7)}-01`, to: today };
  const none = { categories: [], party: null, text: null, group: "none" };
  return [
    { ...none, ...month, measure: "sum", direction: "out", categories: ["shipping"] },
    { ...none, from: null, to: null, measure: "sum", direction: "out", group: "party" },
    { ...none, ...month, measure: "count", direction: "in" },
  ][index];
}

// Shirts sold over the counter, so the example book shows a normal two months.
const COUNTER = [
  ["2026-11-07", 5, 75000, "cash"], ["2026-11-08", 9, 75000, "ewallet"], ["2026-11-14", 6, 95000, "bank"], ["2026-11-15", 11, 75000, "cash"],
  ["2026-11-21", 7, 95000, "ewallet"], ["2026-11-22", 12, 75000, "cash"], ["2026-11-28", 8, 95000, "bank"], ["2026-11-29", 14, 75000, "ewallet"],
  ["2026-12-05", 9, 95000, "cash"], ["2026-12-06", 13, 75000, "ewallet"], ["2026-12-13", 16, 75000, "cash"], ["2026-12-19", 12, 95000, "bank"],
  ["2026-12-23", 21, 75000, "ewallet"], ["2026-12-24", 24, 75000, "cash"], ["2026-12-27", 15, 95000, "bank"],
];

/** A filled book, made from the answer key of the papers that aren't on the first screen. */
export async function exampleBook() {
  const { settle } = await import("./checks.js");
  const { toEntry } = await import("./books.js");
  const { papers, today, shop } = await loadAnswers();
  const entries = [];
  for (const [name, paper] of Object.entries(papers)) {
    if (SHOWN.includes(name)) continue;
    paper.transactions.forEach((tx, i) => {
      entries.push(toEntry(settle(tx, { today }), { id: `example-${name}-${i}`, source: "example", photo: `samples/${name}`, createdAt: `${tx.date}T08:0${i}:00Z` }));
    });
  }
  COUNTER.forEach(([date, qty, price, payment], i) => {
    const amount = qty * price;
    const tx = {
      kind: "message", direction: "in", party: null, date, payment, extras: [], total_text: String(amount),
      lines: [{ name: price === 75000 ? "Kaos polos" : "Kaos sablon", qty_text: String(qty), unit_price_text: String(price), amount_text: String(amount), category: "sales" }],
    };
    entries.push(toEntry(settle(tx, { today }), { id: `example-counter-${i}`, source: "example", createdAt: `${date}T18:00:00Z` }));
  });
  return { entries, opening: 5_000_000, shop };
}
