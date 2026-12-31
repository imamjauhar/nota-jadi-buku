import test from "node:test";
import assert from "node:assert/strict";
import { choose, inThousands, needsSecondLook, settle, validDate, waitsForOwner } from "../public/js/checks.js";

const today = "2026-12-31";
const receipt = (over = {}) => ({
  kind: "receipt", direction: "out", party: "Toko Kain Melati", date: "2026-12-28", payment: "cash",
  lines: [
    { name: "Katun combed 30s", qty_text: "5 kg", unit_price_text: "105.000", amount_text: "525.000", category: "stock" },
    { name: "Benang", qty_text: "3", unit_price_text: "8.500", amount_text: "25.500", category: "stock" },
  ],
  extras: [], total_text: "Rp 550.500", paid_text: "600.000", change_text: "49.500", unreadable: [], ...over,
});
const codes = (s) => s.issues.map((i) => i.code);

test("a paper that adds up passes without questions", () => {
  const s = settle(receipt(), { today });
  assert.deepEqual(s.issues, []);
  assert.equal(s.total, 550500);
  assert.equal(needsSecondLook(s), false);
});

test("a misread digit is caught by the total", () => {
  const s = settle(receipt({ total_text: "556.500", paid_text: null, change_text: null }), { today });
  assert.deepEqual(codes(s), ["sum_mismatch"]);
  assert.equal(s.issues[0].diff, 6000);
  assert.ok(needsSecondLook(s));
});

test("quantity times price is checked, and weighed goods may be rounded", () => {
  const bad = receipt();
  bad.lines[1].amount_text = "28.500";
  assert.ok(codes(settle(bad, { today })).includes("line_math"));
  const weighed = settle(receipt({
    lines: [{ name: "Telur", qty_text: "1,37 kg", unit_price_text: "28.500", amount_text: "39.050", category: "stock" }],
    total_text: "39.050", paid_text: null, change_text: null,
  }), { today });
  assert.deepEqual(weighed.issues, []);
});

test("discounts lower the total, shipping and fees raise it, rounding goes both ways", () => {
  const s = settle(receipt({
    extras: [
      { kind: "discount", label: "Diskon", amount_text: "50.500" },
      { kind: "shipping", label: "Ongkir", amount_text: "18.000" },
      { kind: "rounding", label: "Pembulatan", amount_text: "-25" },
    ],
    total_text: "517.975", paid_text: null, change_text: null,
  }), { today });
  assert.deepEqual(s.issues, []);
});

test("change is checked", () => {
  const s = settle(receipt({ change_text: "59.500" }), { today });
  assert.deepEqual(codes(s), ["change_mismatch"]);
  assert.equal(s.issues[0].expected, 49500);
});

test("a missing total is computed and said out loud", () => {
  const s = settle(receipt({ total_text: null, paid_text: null, change_text: null }), { today });
  assert.equal(s.total, 550500);
  assert.deepEqual(codes(s), ["total_computed"]);
  assert.equal(needsSecondLook(s), false);
});

test("an amount that can't be read asks for a second look", () => {
  const s = settle(receipt({ total_text: "55?.500" }), { today });
  assert.ok(codes(s).includes("unread_amount"));
});

test("papers written in thousands are spotted and can be scaled", () => {
  const s = settle(receipt({
    lines: [{ name: "Es batu", qty_text: "2", unit_price_text: "5", amount_text: "10", category: "stock" }],
    total_text: "10", paid_text: null, change_text: null,
  }), { today });
  assert.deepEqual(codes(s), ["thousands"]);
  const fixed = inThousands(s);
  assert.equal(fixed.total, 10000);
  assert.equal(fixed.lines[0].unitPrice, 5000);
  assert.deepEqual(fixed.issues, []);
});

test("direction and odd dates go to the owner, a missing date only gets a note", () => {
  const s = settle(receipt({ direction: "unclear", date: "2027-02-03" }), { today });
  assert.deepEqual(codes(s), ["direction_unclear", "date_future"]);
  assert.ok(waitsForOwner(s));
  assert.equal(needsSecondLook(s), false);
  const noDate = settle(receipt({ date: null }), { today });
  assert.equal(noDate.date, today);
  assert.equal(waitsForOwner(noDate), false);
  assert.ok(codes(settle(receipt({ date: "2024-01-01" }), { today })).includes("date_old"));
});

test("not a transaction", () => {
  assert.deepEqual(codes(settle({ kind: "not_a_transaction" }, { today })), ["not_a_transaction"]);
});

test("the second look replaces a wrong first reading and says what changed", () => {
  const first = settle(receipt({ total_text: "556.500", paid_text: null, change_text: null }), { today });
  const second = settle(receipt({ paid_text: null, change_text: null }), { today });
  const s = choose(first, second);
  assert.equal(s.total, 550500);
  assert.deepEqual(s.changed, [{ what: "total", from: 556500, to: 550500 }]);
  assert.equal(waitsForOwner(s), false);
});

test("the same wrong sum twice is the paper's mistake, and the owner decides", () => {
  const wrong = receipt({ total_text: "560.500", paid_text: null, change_text: null });
  const s = choose(settle(wrong, { today }), settle(wrong, { today }));
  assert.equal(s.issues[0].code, "sum_mismatch");
  assert.equal(s.issues[0].confirmed, true);
  assert.equal(s.issues[0].level, "ask");
});

test("a worse second look is not used", () => {
  const first = settle(receipt({ change_text: "59.500" }), { today });
  const second = settle(receipt({ change_text: "59.500", total_text: "999.500" }), { today });
  assert.equal(choose(first, second).total, 550500);
});

test("validDate refuses days that don't exist", () => {
  assert.ok(validDate("2026-02-28"));
  assert.ok(!validDate("2026-02-30"));
  assert.ok(!validDate("28/02/2026"));
});
