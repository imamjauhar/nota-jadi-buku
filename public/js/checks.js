// Checks a reading against the paper's own arithmetic. Nothing here talks to a model.
import { parseAmount, parseQuantity } from "./amounts.js";

export const CATEGORIES = {
  in: ["sales", "shipping_in", "other_in"],
  out: ["stock", "packaging", "shipping", "ads", "fees", "equipment", "utilities", "rent", "wages", "personal", "other_out"],
};
export const PAYMENTS = ["cash", "bank", "ewallet"];
export const DIRECTIONS = ["in", "out"];

const RAISES_TOTAL = new Set(["shipping", "tax", "fee", "tip"]);
const DAY = 86_400_000;

/**
 * Levels
 *   again  the numbers disagree: worth a second, closer look
 *   ask    only the owner can settle it
 *   note   shown, but doesn't stop the entry
 */
export function settle(tx, { today = isoToday() } = {}) {
  const issues = [];
  const add = (code, level, data = {}) => issues.push({ code, level, ...data });

  if (!tx || tx.kind === "not_a_transaction") {
    return { kind: "not_a_transaction", lines: [], extras: [], total: null, issues: [{ code: "not_a_transaction", level: "ask" }] };
  }

  const money = (text, where) => {
    if (text == null || String(text).trim() === "") return null;
    const n = parseAmount(text);
    if (n == null) add("unread_amount", "again", { where, text: String(text) });
    return n;
  };

  const direction = DIRECTIONS.includes(tx.direction) ? tx.direction : null;
  const lines = (tx.lines ?? []).map((l, index) => {
    const name = String(l.name ?? "").trim();
    const qty = parseQuantity(l.qty_text);
    const unitPrice = money(l.unit_price_text, name);
    let amount = money(l.amount_text, name);
    let filled = false;
    if (amount == null && unitPrice != null) {
      amount = Math.round(unitPrice * (qty ?? 1));
      filled = true;
    } else if (amount != null && unitPrice != null && qty != null) {
      const product = unitPrice * qty;
      if (Math.abs(product - amount) > tolerance(qty, amount)) {
        add("line_math", "again", { index, name, qty, unitPrice, amount, product: Math.round(product) });
      }
    }
    return { name, qty, unitPrice, amount, category: pickCategory(l.category, direction), filled };
  });

  const extras = (tx.extras ?? [])
    .map((e) => {
      const n = money(e.amount_text, e.label || e.kind);
      if (n == null || n === 0) return null;
      const negative = e.kind === "discount" || (e.kind === "rounding" && /^[\s(]*[-−–]/.test(String(e.amount_text)));
      return { kind: e.kind, label: String(e.label ?? "").trim(), amount: negative ? -n : n };
    })
    .filter(Boolean);

  const known = lines.filter((l) => l.amount != null);
  const lineSum = known.reduce((a, l) => a + l.amount, 0);
  const extraSum = extras.reduce((a, e) => a + e.amount, 0);
  const expected = known.length ? lineSum + extraSum : null;

  let total = money(tx.total_text, "total");
  const paid = money(tx.paid_text, "paid");
  const change = money(tx.change_text, "change");

  if (total == null && expected != null) {
    total = expected;
    add("total_computed", "note", { total });
  } else if (total == null) {
    add("no_total", "again");
  } else if (expected != null && expected !== total) {
    const diff = total - expected;
    if (known.length < lines.length && diff > 0) add("line_missing", "again", { expected, total, diff });
    else if (Math.abs(diff) < 100 && !extras.some((e) => e.kind === "rounding")) add("rounded", "note", { diff });
    else add("sum_mismatch", "again", { expected, total, diff });
  }
  if (total != null && paid != null && change != null && paid - total !== change) {
    add("change_mismatch", "again", { paid, total, change, expected: paid - total });
  }
  const amounts = [total, ...known.map((l) => l.amount)].filter((n) => n);
  if (amounts.length && Math.max(...amounts) < 1000) add("thousands", "again", { largest: Math.max(...amounts) });

  if (!direction) add("direction_unclear", "ask");

  let date = validDate(tx.date) ? tx.date : null;
  if (!date) {
    date = today;
    add("date_missing", "note", { date });
  } else {
    const age = (Date.parse(today) - Date.parse(date)) / DAY;
    if (age < -1) add("date_future", "ask", { date });
    else if (age > 400) add("date_old", "ask", { date });
  }

  const payment = PAYMENTS.includes(tx.payment) ? tx.payment : null;
  if (!payment) add("payment_unclear", "note");
  const unreadable = (tx.unreadable ?? []).map(String).filter(Boolean);
  if (unreadable.length) add("unreadable", "note", { parts: unreadable });

  return {
    kind: tx.kind,
    direction,
    party: tx.party ? String(tx.party).trim() : "",
    date,
    payment: payment ?? "cash",
    lines,
    extras,
    total,
    paid,
    change,
    expected,
    issues,
  };
}

function tolerance(qty, amount) {
  // Weighed goods are rounded by the shop. Counted goods are not.
  return Number.isInteger(qty) ? 0.5 : Math.max(50, amount * 0.005);
}

function pickCategory(category, direction) {
  if (!direction) return category ?? null;
  return CATEGORIES[direction].includes(category) ? category : direction === "in" ? "sales" : "other_out";
}

export const needsSecondLook = (settled) => settled.issues.some((i) => i.level === "again");
export const waitsForOwner = (settled) => settled.issues.some((i) => i.level !== "note");

const fingerprint = (s) => JSON.stringify([s.total, s.lines.map((l) => l.amount), s.extras.map((e) => e.amount), s.paid, s.change]);

/**
 * Picks between the first reading and the closer second one.
 * Same numbers twice means the paper itself doesn't add up, and the owner is told so.
 */
export function choose(first, second) {
  const wrong = (s) => s.issues.filter((i) => i.level === "again").length;
  const agree = fingerprint(first) === fingerprint(second);
  const picked = agree || wrong(second) > wrong(first) ? first : second;
  const issues = picked.issues.map((i) => (i.level === "again" ? { ...i, level: "ask", confirmed: agree } : i));
  return { ...picked, issues, looks: 2, changed: agree ? [] : differences(first, second, picked === second) };
}

function differences(first, second, tookSecond) {
  const list = [];
  const note = (what, a, b) => {
    if (a !== b) list.push({ what, from: tookSecond ? a : b, to: tookSecond ? b : a });
  };
  note("total", first.total, second.total);
  if (first.lines.length === second.lines.length) {
    first.lines.forEach((l, i) => note(l.name || `#${i + 1}`, l.amount, second.lines[i].amount));
  }
  return list;
}

/** Multiplies every amount by 1.000, for papers that leave the thousands out. */
export function inThousands(settled) {
  const k = (n) => (n == null ? n : n * 1000);
  return {
    ...settled,
    total: k(settled.total),
    paid: k(settled.paid),
    change: k(settled.change),
    expected: k(settled.expected),
    lines: settled.lines.map((l) => ({ ...l, unitPrice: k(l.unitPrice), amount: k(l.amount) })),
    extras: settled.extras.map((e) => ({ ...e, amount: k(e.amount) })),
    issues: settled.issues.filter((i) => i.code !== "thousands"),
  };
}

export function validDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function isoToday(now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
