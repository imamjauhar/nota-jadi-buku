# Nota Jadi Buku

**"Receipts become books."** A cash book for small sellers in Indonesia. Take a photo of a receipt, or type one line the way you'd write it in a chat, and it becomes a checked line in the book.

A small shop's numbers live on pink carbon slips, till receipts, transfer screenshots and messages like "jual 3 kaos 225rb transfer". Typing them over takes an evening, so it doesn't happen. A vision model can read all of these. The risk is the one wrong digit that nobody notices: 85.500 instead of 55.500.

So the work is split:

| The model (Nemotron 3.5 Super VL on Nebius) | The code |
| --- | --- |
| Copies what the paper says, amounts as text ("45.000", "225rb", "sejuta dua ratus ribu") | Turns the text into rupiah and does every sum |
| Looks again, closer, when the code finds a mismatch | Checks the reading against the paper's own arithmetic |
| Chooses the sentences of the monthly note | Fills in every number in them |
| Turns a question into a small query | Runs the query over the real entries |

The model never adds anything up, and no number on the screen was written by it.

## Try it

In the browser: **[nota-jadi-buku.vercel.app](https://nota-jadi-buku.vercel.app)**

On your own computer, with Node.js 22 or newer. There is nothing to install.

```bash
cp .env.example .env      # add your Nebius Token Factory key
npm start                 # http://localhost:8080
```

Without a key the app starts in example mode: it opens a filled example book and "reads" the sample receipts from their answer key, and it says so on the screen.

With Docker:

```bash
docker build -t nota-jadi-buku .
docker run -p 8080:8080 -e NEBIUS_API_KEY=... nota-jadi-buku
```

It also runs on hosts without a server, such as Vercel: [`api/[route].js`](api/%5Broute%5D.js) hands each request to the same code, and `vercel.json` has the settings.

## What happens to a photo

```mermaid
flowchart TD
    P[Photo or one-line message] --> R["First look<br/>Nemotron 3.5 Super VL, strict JSON schema"]
    R --> C{"Checks in code<br/>lines = total? qty × price = line?<br/>paid − total = change?"}
    C -->|everything fits| O[Owner compares it with the paper]
    C -->|something doesn't| S["Closer look<br/>same photo + enlarged strips<br/>+ the exact mismatch"]
    S --> D{Checks again}
    D -->|fits now| O
    D -->|same numbers twice| W["The paper itself is wrong:<br/>the owner picks the written total or the sum"]
    W --> O
    O --> B[Line in the cash book]
```

**The first look is a plain copy.** Copying needs no reasoning, so Nemotron's reasoning is switched off for it. That keeps the wait and the cost low.

**The closer look.** When the numbers disagree, the browser cuts the photo into enlarged, overlapping strips. This time Nemotron reasons before it answers, and the server sends the strips with a sentence such as *"Benang jahit": 3 times 18.500 is 55.500, but the amount you copied is 85.500.* The model is told to read again and never to change a number just to make the sum fit.

**When the paper is wrong.** Shops add up by hand, and sometimes they get it wrong. If two readings give the same numbers and they still don't add up, the app says so and the owner decides. Three of the sample slips have such a mistake.

**The note under the month.** The model gets the month's facts and writes sentences with names in curly braces: `Uang masuk {income} dan keluar {expense}`. A draft with a digit, a number word or an unknown fact is refused.

**Questions.** "Ongkir bulan ini berapa?" becomes `{measure: "sum", direction: "out", categories: ["shipping"], from: "2026-12-01", …}`, which runs in the browser. "This month" is the month on the open page. The entries behind the answer light up in the book.

## Nebius

- **Token Factory** serves `nvidia/Nemotron-3.5-Super-VL` for all four jobs: reading, the closer look, the note and the questions. The calls go straight to `https://api.tokenfactory.nebius.com/v1/chat/completions` with `response_format: json_schema` (strict). If an endpoint refuses the schema, the same request goes out in JSON mode, and the answer is checked against the schema either way. `chat_template_kwargs.enable_thinking` turns reasoning on for the closer look only; `NEBIUS_THINK` changes which jobs reason. See [`lib/nebius.js`](lib/nebius.js), the only file that talks to Nebius.
- A public demo runs on one key, so the server limits each visitor (`REQUESTS_PER_10_MIN`) and itself (`REQUESTS_PER_DAY`).
- The app is one small container without runtime dependencies, so it runs on **Nebius AI Cloud** as it is.

## Indonesian money, as people write it

[`public/js/amounts.js`](public/js/amounts.js) reads `45.000,-`, `45rb`, `1,2 jt`, `1 juta 250`, `empat ratus lima puluh ribu`, and market words such as `goceng` (5.000) and `ceban` (10.000). It knows that `1.250` is one thousand two hundred fifty but `1.250 jt` is one and a quarter million, and it returns nothing instead of a guess.

## Privacy

The book and the photos stay in the browser (IndexedDB). The server keeps nothing and logs no contents. A photo leaves the device only to be read by the model. The key never reaches the browser.

## Tests and accuracy

```bash
npm test          # money, checks, book, server and answer key. No API calls
npm install       # once, for the image tool used by the next line
npm run eval      # reads all 50 sample papers with the real model
```

[`tools/evaluate-in-browser.js`](tools/evaluate-in-browser.js) runs the same test from a browser through a running copy of the app, so the key can stay on the server.

`npm run eval` compares every total, line, date and direction with [`answers.json`](public/samples/answers.json), before and after the closer look, and writes the table to `results/latest.md`. The figure to watch is *wrong total and not flagged*.

The 50 papers (till receipts, handwritten slips, transfer proofs, marketplace payouts, e-wallet payments and handwritten day lists) are drawn by [`tools/make_samples.py`](tools/make_samples.py) and then bent, creased, shaded and blurred like phone photos. Every shop, person, bank and marketplace on them is made up.

## The demo video

[`tools/film/film.py`](tools/film/film.py) films the video: it drives the app in Chrome, speaks the narration with [Kokoro](https://github.com/thewh1teagle/kokoro-onnx) and joins the two. The answers in it come from the model, and the waiting is shortened.

## Limits

- It's a cash book, not full accounting: no debts, no stock count, no tax report.
- One book per browser. To move it, download the CSV.
- Drawn samples are easier than real, crumpled paper. Compare every reading with the paper before you add it. That's why the photo stays next to the numbers.
- The model can put an item in the wrong category. The categories are editable.

## Credits

Made by Imam Jauhar Muchlish, Yogyakarta, with Claude Code. MIT license. The typeface is [Archivo](https://github.com/Omnibus-Type/Archivo) (SIL Open Font License).
