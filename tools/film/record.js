// Asks the real model for everything the film shows, from the open app in a browser, and keeps the answers
// with the seconds they took in window.film. film.py --answers plays them back: the machine that draws the
// film can't always reach Nebius. Nothing in an answer is changed.
(async () => {
  const { fullView, openPhoto, strips } = await import("/js/image.js");
  const { dayOfPage, monthFacts } = await import("/js/books.js");
  const { needsSecondLook, settle } = await import("/js/checks.js");
  const { exampleBook } = await import("/js/demo.js");
  const status = await (await fetch("/api/status")).json();
  const film = (window.film = { ready: false, model: status.model });

  async function ask(path, body) {
    const started = performance.now();
    const response = await fetch(`/api/${path}`, { method: "POST", body: JSON.stringify(body) });
    const { usage, ...json } = await response.json();
    if (!response.ok) throw new Error(`${path}: ${json.error}`);
    return { ...json, seconds: Math.round(performance.now() - started) / 1000 };
  }

  const { entries, shop } = await exampleBook();
  const today = new Date().toLocaleDateString("sv");
  for (const name of ["nota-05.jpg", "nota-03.jpg"]) {
    const bitmap = await openPhoto(await (await fetch(`/samples/${name}`)).blob());
    const input = { photo: fullView(bitmap), shop, today };
    const first = await ask("read", input);
    film[name] = [first];
    if (first.transactions.some((tx) => needsSecondLook(settle(tx, { today })))) {
      film[name].push(await ask("reread", { ...input, transactions: first.transactions, strips: strips(bitmap) }));
    }
  }
  film.message = [await ask("read", { message: "jual 3 kaos 225rb transfer, beli lakban 19rb", shop, today })];
  film.note = [await ask("note", { facts: monthFacts(entries, "2026-12"), lang: "en" })];
  const parties = [...new Set(entries.map((e) => e.party).filter(Boolean))];
  film.ask = [await ask("ask", { question: "How much did I spend on packaging this month?", today: dayOfPage("2026-12", today), parties })];
  film.ready = true;
})().catch((error) => (window.film.error = error.message));
"started";
