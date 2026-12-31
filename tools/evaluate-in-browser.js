// The same test as evaluate.mjs, run from the open app in a browser. The readings go through the app's own
// server, so the key never leaves it. Paste this into the console of the running app, or run it from a tool.
// The result is in window.evaluation: { report, rows, failed, answers }.
//
// The server allows 40 requests in 10 minutes for each visitor. Raise REQUESTS_PER_10_MIN for the test.
(async () => {
  const { choose, needsSecondLook, settle, waitsForOwner } = await import("/js/checks.js");
  const { fullView, openPhoto, strips } = await import("/js/image.js");
  const { papers, shop, today } = await (await fetch("/samples/answers.json")).json();
  const state = (window.evaluation = { done: 0, rows: [], failed: [], answers: {}, report: "" });

  async function ask(path, body) {
    const started = performance.now();
    const response = await fetch(`/api/${path}`, { method: "POST", body: JSON.stringify(body) });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error);
    return { ...json, seconds: Math.round(performance.now() - started) / 1000 };
  }

  const plain = (s) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const amounts = (s) => JSON.stringify(s.lines.map((l) => l.amount).sort((a, b) => a - b));
  function compare(got, key) {
    const want = settle(key, { today });
    if (!got) return { total: false, lines: false, date: false, direction: false, party: false };
    const [a, b] = [plain(got.party), plain(want.party)];
    return {
      total: got.total === want.total, lines: amounts(got) === amounts(want), date: got.date === want.date,
      direction: got.direction === want.direction, party: a === b || Boolean(a && b && (a.includes(b) || b.includes(a))),
    };
  }

  async function one(name) {
    const bitmap = await openPhoto(await (await fetch(`/samples/${name}`)).blob());
    const input = { photo: fullView(bitmap), shop, today };
    const first = await ask("read", input);
    const answers = [first];
    const before = first.transactions.map((tx) => settle(tx, { today }));
    let after = before;
    if (before.some(needsSecondLook)) {
      const second = await ask("reread", { ...input, transactions: first.transactions, strips: strips(bitmap) });
      answers.push(second);
      const again = second.transactions.map((tx) => settle(tx, { today }));
      after = again.length === before.length ? before.map((s, i) => (needsSecondLook(s) ? choose(s, again[i]) : s)) : again;
    }
    state.answers[name] = answers;
    const paper = papers[name];
    return paper.transactions.map((key, i) => ({
      name, index: i, looks: answers.length, seconds: i ? 0 : answers.reduce((n, a) => n + a.seconds, 0),
      tokens: i ? [0, 0] : answers.reduce((n, a) => [n[0] + a.usage.prompt_tokens, n[1] + a.usage.completion_tokens], [0, 0]),
      first: compare(before[i], key), final: compare(after[i], key),
      asks: after.length !== paper.transactions.length || !after[i] || waitsForOwner(after[i]),
      paperWrong: Boolean(paper.paper_sum_is_wrong), flaggedSum: after[i]?.issues.some((x) => x.code === "sum_mismatch") ?? false,
      total: after[i]?.total ?? null,
    }));
  }

  const names = Object.keys(papers).filter((n) => !window.only || window.only.some((o) => n.startsWith(o)));
  const queue = [...names];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      try {
        state.rows.push(...(await one(name)));
      } catch (error) {
        state.failed.push({ name, error: error.message });
      }
      state.done += 1;
    }
  }));

  const rows = state.rows;
  const share = (test) => `${rows.filter(test).length} of ${rows.length} (${Math.round((rows.filter(test).length / (rows.length || 1)) * 100)}%)`;
  const line = (label, k) => `| ${label} | ${share((r) => r.first[k])} | ${share((r) => r.final[k])} |`;
  const read = names.length - state.failed.length || 1;
  const sum = (f) => rows.reduce((n, r) => n + f(r), 0);
  const wrongSums = rows.filter((r) => r.paperWrong);
  state.report = [
    `${read} papers, ${rows.length} transactions, ${new Date().toISOString().slice(0, 10)}`, "",
    "| | First look | After the closer look |", "| --- | --- | --- |",
    line("Total right", "total"), line("Every line amount right", "lines"), line("Date right", "date"), line("In or out right", "direction"), line("Shop or person right", "party"), "",
    `- Wrong total and not flagged: **${rows.filter((r) => !r.final.total && !r.asks).length}**`,
    `- Papers whose own sum is wrong, flagged: ${wrongSums.filter((r) => r.flaggedSum).length} of ${wrongSums.length}`,
    `- Papers that needed a closer look: ${new Set(rows.filter((r) => r.looks > 1).map((r) => r.name)).size}`,
    `- Per paper: ${(sum((r) => r.seconds) / read).toFixed(1)} s, ${Math.round(sum((r) => r.tokens[0]) / read)} tokens in, ${Math.round(sum((r) => r.tokens[1]) / read)} out, $${((sum((r) => r.tokens[0]) * 0.3 + sum((r) => r.tokens[1]) * 0.9) / 1e6 / read).toFixed(5)}`,
    ...(state.failed.length ? [`- Not read: ${state.failed.map((f) => `${f.name} (${f.error})`).join(", ")}`] : []),
  ].join("\n");
})();
"started";
