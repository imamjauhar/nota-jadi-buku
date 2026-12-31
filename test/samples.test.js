import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { splitByCategory, toEntry } from "../public/js/books.js";
import { needsSecondLook, settle } from "../public/js/checks.js";
import { readingSchema } from "../lib/read.js";
import { problems } from "../lib/schema.js";

const folder = new URL("../public/samples/", import.meta.url);
const { papers, today } = JSON.parse(readFileSync(new URL("answers.json", folder)));

test("there are 50 papers, each with its photo", () => {
  assert.equal(Object.keys(papers).length, 50);
  for (const name of Object.keys(papers)) assert.ok(existsSync(new URL(name, folder)), name);
});

for (const [name, paper] of Object.entries(papers)) {
  test(`the answer key of ${name} fits the schema and adds up`, () => {
    assert.deepEqual(problems(readingSchema, { transactions: paper.transactions }), []);
    for (const t of paper.transactions) {
      const s = settle(t, { today });
      if (paper.paper_sum_is_wrong) {
        const issue = s.issues.find((i) => i.code === "sum_mismatch");
        assert.equal(issue?.expected, paper.lines_add_up_to);
        assert.notEqual(issue.total, issue.expected);
      } else {
        assert.equal(needsSecondLook(s), false, JSON.stringify(s.issues));
      }
      const entry = toEntry(s, { id: name, source: "photo" });
      assert.equal(splitByCategory(entry).reduce((a, p) => a + p.amount, 0), entry.amount);
    }
  });
}
