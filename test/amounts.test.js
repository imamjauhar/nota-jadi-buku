import test from "node:test";
import assert from "node:assert/strict";
import { parseAmount, parseQuantity, plain, rupiah } from "../public/js/amounts.js";

const cases = [
  ["45.000", 45000], ["45,000", 45000], ["45000", 45000], ["Rp 45.000,-", 45000], ["Rp45.000", 45000],
  ["Rp. 1.250.000", 1250000], ["1.250.000,00", 1250000], ["1,250,000.00", 1250000], ["IDR 75,000", 75000],
  ["45rb", 45000], ["45 ribu", 45000], ["45k", 45000], ["450rb", 450000], ["12,5rb", 12500], ["1.250rb", 1250000],
  ["1,2 jt", 1200000], ["1.5jt", 1500000], ["1.250 jt", 1250000], ["2jt", 2000000], ["1 juta 250 ribu", 1250000],
  ["1jt250rb", 1250000], ["1 juta 250", 1250000], ["1 250 000", 1250000], ["-15.000", 15000], ["(15.000)", 15000],
  ["– 5.000", 5000], ["@ 12.500", 12500], ["18.500.-", 18500], ["100ribuan", 100000],
  ["empat ratus lima puluh ribu", 450000], ["sejuta", 1000000], ["seribu lima ratus", 1500], ["setengah juta", 500000],
  ["dua setengah juta", 2500000], ["sejuta dua ratus ribu", 1200000], ["sebelas ribu", 11000], ["dua puluh lima ribu", 25000],
  ["seratus dua belas ribu", 112000], ["ceban", 10000], ["goceng", 5000], ["goban", 50000],
  ["45", 45], ["0", 0],
  ["", null], ["-", null], ["tidak ada", null], ["3 kaos", null], ["12.34.5", null], ["ribu", null], [null, null], [undefined, null],
];

for (const [text, value] of cases) {
  test(`parseAmount(${JSON.stringify(text)}) is ${value}`, () => assert.equal(parseAmount(text), value));
}

test("parseQuantity reads counts, weights and fractions", () => {
  for (const [text, value] of [
    ["3", 3], ["3 pcs", 3], ["1,5 kg", 1.5], ["2.5 m", 2.5], ["1/2 lusin", 0.5], ["½", 0.5], ["1½ kg", 1.5],
    ["dua", 2], ["sepuluh", 10], ["x4", 4], ["1.000", 1000], ["", null], ["banyak", null], [null, null],
  ]) assert.equal(parseQuantity(text), value, String(text));
});

test("rupiah and plain use Indonesian separators", () => {
  assert.equal(rupiah(1250000), "Rp1.250.000");
  assert.equal(rupiah(-4500), "-Rp4.500");
  assert.equal(plain(0), "0");
  assert.equal(rupiah(null), "");
});
