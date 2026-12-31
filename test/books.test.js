import test from "node:test";
import assert from "node:assert/strict";
import {
  categoryTotals, dayOfPage, findDuplicate, monthFacts, previousMonth, runQuery, splitByCategory, toEntry, totals, withBalance,
} from "../public/js/books.js";
import { settle } from "../public/js/checks.js";

const entry = (id, date, direction, amount, category, over = {}) => ({
  id, date, direction, amount, category, party: "", payment: "cash", lines: [], extras: [], createdAt: `${date}T0${id}:00:00Z`, ...over,
});
const book = [
  entry(1, "2026-11-10", "in", 2_000_000, "sales"),
  entry(2, "2026-11-12", "out", 700_000, "stock", { party: "Toko Kain Melati" }),
  entry(3, "2026-12-01", "in", 3_000_000, "sales"),
  entry(4, "2026-12-03", "out", 1_268_000, "stock", {
    party: "Toko Kain Melati",
    lines: [{ name: "Katun", amount: 1_200_000, category: "stock" }, { name: "Plastik", amount: 50_000, category: "packaging" }],
    extras: [{ kind: "shipping", amount: 28_000 }, { kind: "discount", amount: -10_000 }],
  }),
  entry(5, "2026-12-03", "out", 150_000, "ads", { party: "Iklan" }),
];

test("the balance runs in date order", () => {
  const rows = withBalance([...book].reverse(), 100_000);
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5]);
  assert.equal(rows.at(-1).balance, 100_000 + 2_000_000 - 700_000 + 3_000_000 - 1_268_000 - 150_000);
});

test("splitting an entry never loses a rupiah", () => {
  const parts = splitByCategory(book[3]);
  assert.equal(parts.reduce((a, p) => a + p.amount, 0), 1_268_000);
  assert.deepEqual(Object.fromEntries(parts.map((p) => [p.category, p.amount])), { stock: 1_190_000, packaging: 50_000, shipping: 28_000 });
});

test("totals and categories agree", () => {
  const december = book.slice(2);
  const t = totals(december);
  assert.deepEqual(t, { income: 3_000_000, expense: 1_418_000, net: 1_582_000, count: 3 });
  assert.equal(categoryTotals(december, "out").reduce((a, c) => a + c.amount, 0), t.expense);
});

test("monthly facts compare with the month before", () => {
  const f = monthFacts(book, "2026-12");
  assert.equal(f.income_change.value, 50);
  assert.equal(f.income_direction.value, 1);
  assert.equal(f.top_expense_category.value, "stock");
  assert.equal(f.shipping_amount.value, 28_000);
  assert.equal(f.top_supplier.value, "Toko Kain Melati");
  assert.equal(monthFacts(book, "2026-11").income_change, undefined);
  assert.equal(previousMonth("2027-01"), "2026-12");
});

test("questions run as queries", () => {
  const ask = (q) => runQuery(book, { measure: "sum", direction: "out", group: "none", ...q });
  assert.equal(ask({ categories: ["shipping"] }).value, 28_000);
  assert.equal(ask({ party: "melati" }).value, 1_968_000);
  assert.equal(ask({ party: "melati", from: "2026-12-01", to: "2026-12-31" }).value, 1_268_000);
  assert.equal(ask({ measure: "count", direction: "both" }).value, 5);
  assert.equal(ask({ measure: "largest" }).rows[0].id, 4);
  assert.equal(ask({ measure: "average", direction: "in" }).value, 2_500_000);
  assert.equal(ask({ text: "plastik" }).rows.length, 1);
  assert.deepEqual(ask({ group: "month" }).groups.map((g) => [g.key, g.amount]), [["2026-11", 700_000], ["2026-12", 1_418_000]]);
});

test("duplicates are found by day, amount and party", () => {
  const s = { date: "2026-12-03", direction: "out", total: 1_268_000, party: "TOKO KAIN MELATI, Yogyakarta" };
  assert.equal(findDuplicate(book, s).id, 4);
  assert.equal(findDuplicate(book, { ...s, total: 1 }), null);
  assert.equal(findDuplicate(book, { ...s, party: "Toko Lain" }), null);
});

test("a settled reading becomes an entry", () => {
  const s = settle({
    kind: "receipt", direction: "out", party: "Toko Plastik", date: "2026-12-20", payment: "bank",
    lines: [{ name: "Plastik klip", qty_text: "2", unit_price_text: "15.000", amount_text: "30.000", category: "packaging" }],
    extras: [], total_text: "30.000",
  }, { today: "2026-12-31" });
  const e = toEntry(s, { id: "a", source: "photo" });
  assert.equal(e.amount, 30_000);
  assert.equal(e.category, "packaging");
  assert.equal(e.payment, "bank");
});

test("a question asked on an older page is about that month", () => {
  assert.equal(dayOfPage("2026-12", "2027-03-20"), "2026-12-31");
  assert.equal(dayOfPage("2027-02", "2027-03-20"), "2027-02-28");
  assert.equal(dayOfPage("2027-03", "2027-03-20"), "2027-03-20");
});
