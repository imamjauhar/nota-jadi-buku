// The cash book: balances, monthly facts and questions. Every number the app shows comes from here.
import { CATEGORIES } from "./checks.js";

/** A settled reading becomes one line in the book. */
export function toEntry(settled, { id, source, photo = null, createdAt = new Date().toISOString() }) {
  const amount = settled.total;
  const entry = {
    id,
    date: settled.date,
    direction: settled.direction,
    party: settled.party,
    payment: settled.payment,
    amount,
    lines: settled.lines.filter((l) => l.amount != null).map(({ name, qty, amount: a, category }) => ({ name, qty, amount: a, category })),
    extras: settled.extras,
    source,
    photo,
    looks: settled.looks ?? 1,
    createdAt,
  };
  entry.category = mainCategory(entry);
  return entry;
}

function mainCategory(entry) {
  const sums = new Map();
  for (const l of entry.lines) sums.set(l.category, (sums.get(l.category) ?? 0) + l.amount);
  const best = [...sums].sort((a, b) => b[1] - a[1])[0]?.[0];
  return best ?? (entry.direction === "in" ? "sales" : "other_out");
}

/** Splits one entry over its categories. The parts always add up to the entry's amount. */
export function splitByCategory(entry) {
  const main = entry.category ?? mainCategory(entry);
  const parts = new Map();
  const add = (category, amount) => parts.set(category, (parts.get(category) ?? 0) + amount);
  let left = entry.amount;
  const put = (category, amount) => {
    const allowed = CATEGORIES[entry.direction]?.includes(category) ? category : main;
    add(allowed, amount);
    left -= amount;
  };
  for (const l of entry.lines ?? []) put(l.category, l.amount);
  for (const e of entry.extras ?? []) {
    if (e.kind === "shipping") put(entry.direction === "in" ? "shipping_in" : "shipping", e.amount);
    else if (e.kind === "fee") put(entry.direction === "in" ? main : "fees", e.amount);
  }
  if (left) add(main, left); // discount, tax, rounding, and anything the paper didn't explain
  return [...parts].filter(([, amount]) => amount !== 0).map(([category, amount]) => ({ category, amount }));
}

export const signed = (e) => (e.direction === "in" ? e.amount : -e.amount);

export const inOrder = (entries) =>
  [...entries].sort((a, b) => a.date.localeCompare(b.date) || String(a.createdAt).localeCompare(String(b.createdAt)));

/** Entries in order, each with the balance after it. */
export function withBalance(entries, opening = 0) {
  let balance = opening;
  return inOrder(entries).map((e) => ({ ...e, balance: (balance += signed(e)) }));
}

export const monthOf = (date) => date.slice(0, 7);

export function previousMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/** The day a question is asked from: today, or the last day of the page when an older month is open. */
export function dayOfPage(month, today) {
  if (month >= monthOf(today)) return today;
  const [y, m] = month.split("-").map(Number);
  return `${month}-${new Date(Date.UTC(y, m, 0)).getUTCDate()}`;
}

export function totals(entries) {
  let income = 0;
  let expense = 0;
  for (const e of entries) e.direction === "in" ? (income += e.amount) : (expense += e.amount);
  return { income, expense, net: income - expense, count: entries.length };
}

export function categoryTotals(entries, direction) {
  const sums = new Map();
  for (const e of entries) {
    if (e.direction !== direction) continue;
    for (const { category, amount } of splitByCategory(e)) sums.set(category, (sums.get(category) ?? 0) + amount);
  }
  return [...sums].map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
}

function partyTotals(entries, direction) {
  const sums = new Map();
  for (const e of entries) {
    if (e.direction !== direction || !e.party) continue;
    const key = e.party.toLowerCase();
    const seen = sums.get(key) ?? { party: e.party, amount: 0, count: 0 };
    seen.amount += e.amount;
    seen.count += 1;
    sums.set(key, seen);
  }
  return [...sums.values()].sort((a, b) => b.amount - a.amount);
}

/** The numbers a monthly note may talk about. Facts that don't exist this month are left out. */
export function monthFacts(entries, month) {
  const now = entries.filter((e) => monthOf(e.date) === month);
  const before = entries.filter((e) => monthOf(e.date) === previousMonth(month));
  const t = totals(now);
  const facts = {
    income: { kind: "money", value: t.income },
    expense: { kind: "money", value: t.expense },
    net: { kind: "money", value: t.net },
    income_count: { kind: "count", value: now.filter((e) => e.direction === "in").length },
    expense_count: { kind: "count", value: now.filter((e) => e.direction === "out").length },
  };
  const spent = categoryTotals(now, "out");
  if (spent[0]) {
    facts.top_expense_category = { kind: "category", value: spent[0].category };
    facts.top_expense_amount = { kind: "money", value: spent[0].amount };
    if (t.expense) facts.top_expense_share = { kind: "percent", value: Math.round((spent[0].amount / t.expense) * 100) };
  }
  for (const c of ["shipping", "ads", "fees"]) {
    const hit = spent.find((s) => s.category === c);
    if (hit) facts[`${c}_amount`] = { kind: "money", value: hit.amount };
  }
  const supplier = partyTotals(now, "out")[0];
  if (supplier) {
    facts.top_supplier = { kind: "name", value: supplier.party };
    facts.top_supplier_amount = { kind: "money", value: supplier.amount };
  }
  if (before.length) {
    const b = totals(before);
    facts.previous_income = { kind: "money", value: b.income };
    facts.previous_net = { kind: "money", value: b.net };
    facts.income_direction = { kind: "trend", value: Math.sign(t.income - b.income) };
    if (b.income) facts.income_change = { kind: "percent", value: Math.round((Math.abs(t.income - b.income) / b.income) * 100) };
  }
  return facts;
}

export const MEASURES = ["sum", "count", "average", "largest", "list", "unsupported"];
export const GROUPS = ["none", "month", "category", "party"];

/** Runs a question that the model has turned into a small query. */
export function runQuery(entries, q) {
  const party = q.party?.trim().toLowerCase();
  const text = q.text?.trim().toLowerCase();
  const wanted = new Set(q.categories ?? []);
  const rows = [];
  for (const e of inOrder(entries)) {
    if (q.direction && q.direction !== "both" && e.direction !== q.direction) continue;
    if (q.from && e.date < q.from) continue;
    if (q.to && e.date > q.to) continue;
    if (party && !e.party.toLowerCase().includes(party)) continue;
    if (text && !entryText(e).includes(text)) continue;
    const parts = splitByCategory(e).filter((p) => !wanted.size || wanted.has(p.category));
    if (!parts.length) continue;
    rows.push({ entry: e, parts, amount: parts.reduce((a, p) => a + p.amount, 0) });
  }
  const sum = rows.reduce((a, r) => a + r.amount, 0);
  const largest = rows.reduce((best, r) => (!best || r.amount > best.amount ? r : best), null);
  const value =
    q.measure === "count" ? rows.length
    : q.measure === "average" ? (rows.length ? Math.round(sum / rows.length) : 0)
    : q.measure === "largest" ? (largest?.amount ?? 0)
    : sum;
  const groups = q.group && q.group !== "none" ? groupRows(rows, q.group) : [];
  const shown = q.measure === "largest" ? (largest ? [largest] : []) : rows;
  return { measure: q.measure, value, sum, groups, rows: shown.map((r) => ({ id: r.entry.id, amount: r.amount })) };
}

const entryText = (e) => [e.party, ...(e.lines ?? []).map((l) => l.name)].join(" ").toLowerCase();

function groupRows(rows, by) {
  const sums = new Map();
  const add = (key, amount) => {
    const g = sums.get(key) ?? { key, amount: 0, count: 0 };
    g.amount += amount;
    g.count += 1;
    sums.set(key, g);
  };
  for (const r of rows) {
    if (by === "month") add(monthOf(r.entry.date), r.amount);
    else if (by === "party") add(r.entry.party || "", r.amount);
    else for (const p of r.parts) add(p.category, p.amount);
  }
  const list = [...sums.values()];
  return by === "month" ? list.sort((a, b) => a.key.localeCompare(b.key)) : list.sort((a, b) => b.amount - a.amount);
}

/** Same day, same direction, same amount, and the same party or no party: probably booked before. */
export function findDuplicate(entries, settled, photo = null) {
  return (
    entries.find((e) => photo && e.photo && e.photo === photo && e.amount === settled.total) ??
    entries.find(
      (e) =>
        e.date === settled.date &&
        e.direction === settled.direction &&
        e.amount === settled.total &&
        (!e.party || !settled.party || sameName(e.party, settled.party)),
    ) ??
    null
  );
}

const sameName = (a, b) => {
  const n = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  return n(a) === n(b) || n(a).includes(n(b)) || n(b).includes(n(a));
};
