import { plain, rupiah } from "./amounts.js";
import { categoryTotals, dayOfPage, findDuplicate, inOrder, monthFacts, monthOf, runQuery, signed, toEntry, totals } from "./books.js";
import { CATEGORIES, choose, isoToday, needsSecondLook, settle } from "./checks.js";
import { answerFor, exampleBook, exampleQuery, SHOWN } from "./demo.js";
import { download, fileName, toCsv } from "./export.js";
import { dayMonth, decimal, language, longDate, monthName, setLanguage, t } from "./i18n.js";
import { fingerprint, fullView, openPhoto, strips } from "./image.js";
import * as store from "./store.js";

const $ = (id) => document.getElementById(id);
const state = {
  ready: false, model: "", today: isoToday(), entries: [], opening: 0, shop: "",
  month: isoToday().slice(0, 7), found: new Set(), fresh: new Set(), notes: {}, pending: null, busy: false,
};

/** Builds an element. Text always goes in as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else if (k === "value") node.value = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

// ---------- talking to the server ----------

class AppError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function api(path, body) {
  let response;
  try {
    response = await fetch(`api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch {
    throw new AppError("offline");
  }
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new AppError(json.error ?? "other");
  return json;
}

const explain = (error) => t("errors")[error.code] ?? t("errors").other;

// ---------- reading ----------

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = `status ${kind}`;
}

async function read({ blob = null, message = "", example = null }) {
  if (state.busy) return;
  state.busy = true;
  $("read").disabled = true;
  const started = performance.now();
  try {
    setStatus(t(blob ? "reading_photo" : "reading_message"), "busy");
    const bitmap = blob ? await openPhoto(blob) : null;
    const photo = bitmap ? fullView(bitmap) : null;
    const input = { photo, message: photo ? undefined : message, shop: state.shop, today: state.today };
    const ask = state.ready
      ? async () => (await api("read", input)).transactions
      : async () => (example && (await answerFor(example))) || Promise.reject(new AppError("demo_only"));
    const first = await ask();
    let readings = first.map((tx) => ({ tx, settled: settle(tx, state) }));
    if (state.ready && readings.some((r) => needsSecondLook(r.settled))) {
      setStatus(t("looking_closer"), "busy");
      const again = await api("reread", { ...input, transactions: first, strips: bitmap ? strips(bitmap) : [] });
      readings = merge(readings, again.transactions);
    }
    setStatus("");
    openCheck({
      readings, photo, message,
      source: state.ready ? { seconds: decimal((performance.now() - started) / 1000), looks: Math.max(...readings.map((r) => r.settled.looks ?? 1)) } : null,
    });
  } catch (error) {
    if (!(error instanceof AppError) && !error.code) console.error(error);
    setStatus(explain(error), "error");
  } finally {
    state.busy = false;
    $("read").disabled = false;
  }
}

/** Puts the closer look next to the first one and keeps the better reading of each transaction. */
function merge(first, again) {
  const second = again.map((tx) => ({ tx, settled: settle(tx, state) }));
  if (second.length !== first.length) {
    const open = (list) => list.reduce((n, r) => n + r.settled.issues.filter((i) => i.level === "again").length, 0);
    return (open(second) < open(first) ? second : first).map((r) => ({ ...r, settled: { ...r.settled, looks: 2, changed: [] } }));
  }
  return first.map((a, i) => {
    if (!needsSecondLook(a.settled)) return a;
    const settled = choose(a.settled, second[i].settled);
    const tookSecond = settled.total === second[i].settled.total && settled.changed.length > 0;
    return { tx: tookSecond ? second[i].tx : a.tx, settled };
  });
}

// ---------- comparing with the paper ----------

const PAYS = ["cash", "bank", "ewallet"];

function openCheck(pending) {
  state.pending = pending;
  const { photo, readings, message, source } = pending;
  pending.key = photo ? fingerprint(photo) : null;
  $("check").classList.toggle("no-photo", !photo);
  $("check-photo").replaceChildren(photo ? h("img", { src: photo, alt: t("photo_alt") }) : "");
  $("check-title").textContent = t(message ? "check_title_message" : "check_title");
  $("check-source").textContent = source ? t("read_by")(shortModel(), source.looks, source.seconds) : t("read_by_key");
  $("check-blocked").textContent = "";
  $("check-list").replaceChildren(...(message ? [h("p", { class: "quoted" }, message)] : []), ...readings.map(readingForm));
  refreshSave();
  $("check").showModal();
}

const shortModel = () => state.model.split("/").pop().replaceAll("-", " ");
const bookable = () => state.pending.readings.filter((r) => r.settled.kind !== "not_a_transaction");

function refreshSave() {
  const n = bookable().length;
  $("save").hidden = n === 0;
  $("save").textContent = n > 1 ? t("save_many")(n) : t("save");
}

/** One transaction, editable. Every change runs the checks again. */
function readingForm(reading) {
  if (reading.settled.kind === "not_a_transaction") {
    return h("section", { class: "reading" }, h("p", {}, t("checks").not_a_transaction()));
  }
  // From here on the text fields are the truth, and settle() decides what they mean.
  const tx = structuredClone(reading.tx);
  const confirmed = reading.settled.issues.some((i) => i.confirmed);
  const changed = reading.settled.changed ?? [];
  const accepted = new Set();
  tx.date = reading.settled.date;
  const totalAsRead = reading.settled.total;
  const dateWasMissing = reading.settled.issues.some((i) => i.code === "date_missing");
  let paymentTouched = false;
  let dateTouched = false;

  const input = (value, on, props = {}) => h("input", { value: value ?? "", oninput: (e) => { on(e.target.value); update(); }, ...props });
  const labelled = (text, control) => h("label", {}, h("span", {}, text), control);
  const ways = CHOICES.map((way) => h("button", { type: "button", "data-way": way, onclick: () => { tx.direction = way; fillCategories(); update(); } }, t(`dir_${way}`)));
  const date = input(tx.date, (v) => { tx.date = v; dateTouched = true; }, { type: "date", required: true });
  const payment = h("select", { onchange: (e) => { tx.payment = e.target.value; paymentTouched = true; update(); } }, PAYS.map((p) => h("option", { value: p }, t(`pay_${p}`))));
  payment.value = reading.settled.payment;

  const rows = (tx.lines ?? []).map((line, index) => {
    const settledLine = reading.settled.lines[index];
    const cells = {
      name: input(line.name, (v) => (line.name = v), { "aria-label": t("line_name") }),
      qty: input(line.qty_text, (v) => (line.qty_text = v), { "aria-label": t("line_qty") }),
      price: input(line.unit_price_text, (v) => (line.unit_price_text = v), { "aria-label": t("line_price"), inputmode: "numeric" }),
      amount: input(line.amount_text, (v) => (line.amount_text = v), { "aria-label": t("line_amount"), inputmode: "numeric", placeholder: plain(settledLine?.amount) }),
      category: h("select", { "aria-label": t("line_category"), onchange: (e) => { line.category = e.target.value; update(); } }),
    };
    return { line, cells };
  });
  const extras = (tx.extras ?? []).map((extra) => ({
    extra,
    amount: input(extra.amount_text, (v) => (extra.amount_text = v), { "aria-label": extra.label, inputmode: "numeric" }),
  }));
  const total = input(tx.total_text, (v) => (tx.total_text = v), { "aria-label": t("total"), inputmode: "numeric" });
  const totalRow = h("div", { class: "total-row" }, h("span", {}, t("total")), total);
  const checks = h("ul", { class: "checks" });

  const table = rows.length > 0 && h("table", { class: "lines" },
    h("thead", {}, h("tr", {}, h("th", { scope: "col" }, t("line_name")), h("th", { scope: "col", class: "q" }, t("line_qty")), h("th", { scope: "col", class: "p" }, t("line_price")), h("th", { scope: "col", class: "a" }, t("line_amount")))),
    h("tbody", {},
      rows.flatMap(({ cells }) => {
        cells.row = h("tr", {}, h("td", {}, cells.name), h("td", {}, cells.qty), h("td", { class: "num" }, cells.price), h("td", { class: "num" }, cells.amount));
        return [cells.row, h("tr", { class: "category" }, h("td", { colspan: 4 }, cells.category))];
      }),
      extras.map(({ extra, amount }) => h("tr", {}, h("td", { colspan: 3 }, extra.label || extra.kind), h("td", { class: "num" }, amount)))),
  );

  function fillCategories() {
    const list = CATEGORIES[tx.direction] ?? [...CATEGORIES.in, ...CATEGORIES.out];
    for (const { line, cells } of rows) {
      if (!list.includes(line.category)) line.category = tx.direction === "in" ? "sales" : "other_out";
      cells.category.replaceChildren(...list.map((c) => h("option", { value: c }, t("categories")[c])));
      cells.category.value = line.category;
    }
  }

  const set = (field, value) => {
    field.value = value;
    field.dispatchEvent(new Event("input"));
  };

  function options(issue, key) {
    const accept = (label) => h("button", { type: "button", onclick: () => { accepted.add(key); update(); } }, label);
    const fill = (label, field, value) => h("button", { type: "button", onclick: () => set(field, plain(value)) }, label);
    switch (issue.code) {
      case "sum_mismatch":
        return [accept(t("use_paper")(rupiah(issue.total))), fill(t("use_sum")(rupiah(issue.expected)), total, issue.expected)];
      case "line_missing": return [accept(t("use_paper")(rupiah(issue.total)))];
      case "line_math": return [accept(t("keep_line")(rupiah(issue.amount))), fill(t("fix_line")(rupiah(issue.product)), rows[issue.index].cells.amount, issue.product)];
      case "change_mismatch": return [accept(t("keep_as_is"))];
      case "unread_amount": return ["paid", "change"].includes(issue.where) ? [accept(t("keep_as_is"))] : [];
      case "thousands": return [h("button", { type: "button", onclick: timesThousand }, t("use_thousands")), accept(t("no_thousands"))];
      case "date_old": return [accept(t("date_ok"))];
      case "duplicate": return [accept(t("save_anyway"))];
      default: return [];
    }
  }

  function timesThousand() {
    const s = settle(tx, state);
    rows.forEach(({ line, cells }, i) => {
      if (s.lines[i].amount != null && line.amount_text) cells.amount.value = line.amount_text = plain(s.lines[i].amount * 1000);
      if (s.lines[i].unitPrice != null) cells.price.value = line.unit_price_text = plain(s.lines[i].unitPrice * 1000);
    });
    extras.forEach(({ extra, amount }, i) => {
      if (s.extras[i]) amount.value = extra.amount_text = plain(s.extras[i].amount * 1000);
    });
    tx.paid_text = tx.change_text = null;
    if (tx.total_text) set(total, plain(s.total * 1000));
    else update();
  }

  function update() {
    const s = settle(tx, state);
    let issues = s.issues;
    if (dateWasMissing && !dateTouched) issues = [...issues, { code: "date_missing", level: "note" }];
    if (paymentTouched) issues = issues.filter((i) => i.code !== "payment_unclear");
    const twin = findDuplicate(state.entries, s, state.pending.key);
    if (twin && s.direction) issues = [...issues, { code: "duplicate", level: "ask", when: longDate(twin.date), amount: twin.amount }];
    const keyOf = (i) => JSON.stringify(i);
    const open = issues.filter((i) => i.level !== "note" && !accepted.has(keyOf(i)));

    ways.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.way === tx.direction)));
    total.placeholder = plain(s.total);
    totalRow.classList.toggle("wrong", open.some((i) => ["sum_mismatch", "line_missing", "no_total", "thousands"].includes(i.code) || i.where === "total"));
    rows.forEach(({ line, cells }, index) =>
      cells.row.classList.toggle("wrong", open.some((i) => (i.code === "line_math" && i.index === index) || (i.code === "unread_amount" && i.where === line.name.trim()))));
    checks.replaceChildren(
      ...changed.map((c) => h("li", { class: "ok" }, t("changed")(c.what, rupiah(c.from), rupiah(c.to)))),
      ...(open.length || issues.some((i) => i.level !== "note") ? [] : [h("li", { class: "ok" }, t(state.pending.message ? "fine_message" : "fine"))]),
      ...(state.pending.photo && totalAsRead != null && s.total != null && s.total !== totalAsRead ? [h("li", { class: "minor" }, t("booked_as")(rupiah(totalAsRead), rupiah(s.total)))] : []),
      ...issues.map((i) => {
        const isOpen = open.includes(i);
        const words = t("checks")[i.code]({ ...i, confirmed: i.code === "sum_mismatch" && confirmed }, rupiah);
        const buttons = isOpen ? options(i, keyOf(i)) : [];
        return h("li", { class: isOpen ? "open" : i.level === "note" ? "minor" : "ok" }, words, buttons.length > 0 && h("div", { class: "options" }, buttons));
      }),
    );
    reading.settled = { ...s, looks: reading.settled.looks ?? 1 };
    reading.open = open.length;
    if (!open.length) $("check-blocked").textContent = "";
  }

  fillCategories();
  update();
  return h("section", { class: "reading" },
    h("div", { class: "pairs" },
      labelled(t("field_date"), date),
      h("div", {}, h("label", {}, h("span", {}, t("field_direction"))), h("div", { class: "choice", role: "group", "aria-label": t("field_direction") }, ways)),
      labelled(t("field_party"), input(tx.party, (v) => (tx.party = v), { maxlength: 80 })),
      labelled(t("field_payment"), payment)),
    table, totalRow, checks);
}
const CHOICES = ["in", "out"];

async function save(event) {
  event.preventDefault();
  const list = bookable();
  if (list.some((r) => r.open)) {
    $("check-blocked").textContent = t("still_open");
    document.querySelector("#check .checks .open")?.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const { photo, key, message } = state.pending;
  const stamp = Date.now();
  const entries = list.map((r, i) =>
    toEntry(r.settled, { id: `${stamp}-${i}`, source: message ? "message" : "photo", photo: key, createdAt: new Date(stamp + i).toISOString() }));
  await store.putEntries(entries);
  if (photo) await store.putPhoto(key, photo);
  state.entries.push(...entries);
  state.fresh = new Set(entries.map((e) => e.id));
  state.found.clear();
  state.month = monthOf(entries.at(-1).date);
  $("check").close();
  $("message").value = "";
  $("file").value = "";
  render();
  toast(t("saved")(entries.length));
  document.querySelector("tr.fresh")?.scrollIntoView({ block: "center", behavior: "smooth" });
}

// ---------- the book ----------

function describe(e) {
  const items = (e.lines ?? []).map((l) => l.name).filter(Boolean).join(", ");
  return items || e.party || t("categories")[e.category];
}

function render() {
  document.documentElement.lang = language();
  document.title = t("title");
  document.querySelectorAll("[data-t]").forEach((n) => (n.textContent = t(n.dataset.t)));
  document.querySelectorAll("[data-language]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.language === language())));
  $("message").placeholder = t("message_example");
  $("question").placeholder = t("ask_placeholder");
  $("shop").placeholder = t("shop_placeholder");
  $("shop").value = state.shop;
  $("demo-banner").hidden = state.ready;
  $("slip-number").textContent = `No. ${String(state.entries.length + 1).padStart(5, "0")}`;
  $("ask-examples").replaceChildren(...t("ask_examples").map((q) => h("button", { type: "button", onclick: () => { $("question").value = q; ask(); } }, q)));
  renderBook();
}

function renderBook() {
  const months = [...new Set([...state.entries.map((e) => monthOf(e.date)), state.today.slice(0, 7), state.month])].sort();
  $("months").replaceChildren(...months.slice(-12).map((m) =>
    h("button", { type: "button", role: "tab", "aria-selected": String(m === state.month), onclick: () => { state.month = m; state.fresh.clear(); renderBook(); } }, monthName(m, "short"))));
  const chosen = $("months").querySelector('[aria-selected="true"]');
  if (chosen) $("months").scrollLeft = chosen.offsetLeft - $("months").offsetLeft - 60;
  $("book-title").textContent = `${t("book")} ${monthName(state.month)}`;

  const month = inOrder(state.entries.filter((e) => monthOf(e.date) === state.month));
  const earlier = state.entries.filter((e) => monthOf(e.date) < state.month);
  let balance = earlier.reduce((sum, e) => sum + signed(e), state.opening);
  const openingCell = earlier.length
    ? plain(balance)
    : h("input", {
        value: plain(state.opening), inputmode: "numeric", "aria-label": t("opening_edit"),
        onchange: (e) => {
          state.opening = Number(e.target.value.replace(/[^\d]/g, "")) || 0;
          store.setting("opening", state.opening);
          renderBook();
        },
      });

  const rows = [h("tr", { class: "opening" }, h("td"), h("td", { class: "what" }, t("opening")), h("td", { class: "money" }), h("td", { class: "money" }), h("td", { class: "money balance" }, openingCell))];
  for (const e of month) {
    balance += signed(e);
    rows.push(
      h("tr", { class: [state.fresh.has(e.id) && "fresh", state.found.has(e.id) && "found"].filter(Boolean).join(" ") },
        h("td", {}, dayMonth(e.date)),
        h("td", { class: "what" }, h("button", { type: "button", onclick: () => openDetail(e) }, describe(e), e.party && describe(e) !== e.party ? h("small", {}, e.party) : "")),
        h("td", { class: "money" }, e.direction === "in" ? plain(e.amount) : ""),
        h("td", { class: "money out" }, e.direction === "out" ? plain(e.amount) : ""),
        h("td", { class: "money balance" }, plain(balance))));
  }
  if (!state.entries.length) {
    rows.push(h("tr", { class: "empty" }, h("td"), h("td", { colspan: 4 }, h("p", {}, t("empty")), h("button", { type: "button", onclick: openExampleBook }, t("open_example")))));
  }
  for (let i = rows.length; i < 9; i++) rows.push(h("tr", { "aria-hidden": "true" }, h("td"), h("td"), h("td", { class: "money" }), h("td", { class: "money" }), h("td", { class: "money balance" })));
  $("rows").replaceChildren(...rows);

  const sums = totals(month);
  $("totals").replaceChildren(h("tr", {}, h("td"), h("td", {}, t("month_total")), h("td", { class: "money" }, plain(sums.income)), h("td", { class: "money out" }, plain(sums.expense)), h("td", { class: "money balance" }, plain(balance))));

  const spent = categoryTotals(month, "out");
  const most = Math.max(1, ...spent.map((s) => s.amount));
  $("spent").replaceChildren(...spent.map((s) => {
    const bar = h("span", { class: "bar" });
    bar.style.width = `${(Math.max(0, s.amount) / most) * 100}%`;
    return h("li", {}, h("span", {}, t("categories")[s.category]), h("span", {}, rupiah(s.amount)), bar);
  }));
  $("spent").parentElement.hidden = !spent.length;
  renderNote(month.length);
  $("clear").hidden = !state.entries.length;
}

function openDetail(e) {
  $("detail-title").textContent = `${rupiah(e.amount)}, ${longDate(e.date)}`;
  $("detail").classList.toggle("no-photo", !e.photo);
  $("detail-photo").replaceChildren();
  if (e.photo) {
    const show = (src) => src && $("detail-photo").replaceChildren(h("img", { src, alt: t("photo_alt") }));
    e.photo.startsWith("samples/") ? show(e.photo) : store.getPhoto(e.photo).then(show);
  }
  const row = (a, b) => h("li", {}, h("span", {}, a), h("span", {}, b));
  $("detail-body").replaceChildren(
    h("ul", {},
      e.party && row(t("field_party"), e.party),
      row(t("field_payment"), t(`pay_${e.payment}`)),
      row(t("line_category"), t("categories")[e.category]),
      e.lines.map((l) => row(l.qty && l.qty !== 1 ? `${decimal(l.qty, 2)} × ${l.name}` : l.name, rupiah(l.amount))),
      e.extras.map((x) => row(x.label || x.kind, rupiah(x.amount)))));
  $("delete").onclick = async () => {
    state.entries = state.entries.filter((x) => x.id !== e.id);
    await store.removeEntry(e.id);
    $("detail").close();
    render();
    toast(t("deleted"), t("undo"), async () => {
      state.entries.push(e);
      await store.putEntries([e]);
      render();
    });
  };
  $("detail").showModal();
}

async function openExampleBook() {
  const { entries, opening, shop } = await exampleBook();
  state.entries = entries;
  state.opening = opening;
  state.shop = shop;
  state.month = monthOf(inOrder(entries).at(-1).date);
  state.fresh.clear();
  await store.putEntries(entries);
  store.setting("opening", opening);
  store.setting("shop", shop);
  render();
}

async function emptyBook() {
  if (!$("clear").dataset.sure) {
    $("clear").dataset.sure = "1";
    $("clear").textContent = t("clear_confirm");
    setTimeout(() => {
      delete $("clear").dataset.sure;
      $("clear").textContent = t("clear_example");
    }, 5000);
    return;
  }
  delete $("clear").dataset.sure;
  await store.clear();
  Object.assign(state, { entries: [], opening: 0, notes: {}, found: new Set(), fresh: new Set(), month: state.today.slice(0, 7) });
  store.setting("opening", 0);
  store.setting("notes", {});
  $("answer").replaceChildren();
  render();
}

// ---------- the monthly note ----------

function factText(fact) {
  switch (fact.kind) {
    case "money": return rupiah(fact.value);
    case "percent": return `${decimal(fact.value, 0)}%`;
    case "category": return t("categories")[fact.value]?.toLowerCase() ?? fact.value;
    case "trend": return t(fact.value > 0 ? "trend_up" : fact.value < 0 ? "trend_down" : "trend_same");
    default: return String(fact.value);
  }
}

const filled = (sentence, facts) =>
  h("p", {}, sentence.split(/(\{[a-z_]+\})/).map((part) => {
    const key = part.match(/^\{([a-z_]+)\}$/)?.[1];
    return key ? h("b", {}, factText(facts[key])) : part;
  }));

const noteKey = () => `${state.month}.${language()}`;

function renderNote(hasEntries) {
  const facts = monthFacts(state.entries, state.month);
  const note = state.notes[noteKey()];
  const usable = note && note.sentences.every((s) => [...s.matchAll(/\{([a-z_]+)\}/g)].every((m) => m[1] in facts));
  $("write-note").hidden = !hasEntries;
  $("write-note").textContent = t(usable ? "note_again" : "note_write");
  $("note").replaceChildren(
    ...(usable
      ? [...note.sentences.map((s) => filled(s, facts)), h("p", { class: "fine-print" }, t(note.byModel ? "note_how" : "note_template"))]
      : [h("p", {}, t("note_empty"))]));
}

async function writeNote() {
  const facts = monthFacts(state.entries, state.month);
  const key = noteKey();
  $("write-note").disabled = true;
  $("note").replaceChildren(h("p", {}, t("note_writing")));
  let sentences = null;
  try {
    if (state.ready) sentences = (await api("note", { facts, lang: language() })).sentences;
  } catch (error) {
    toast(explain(error));
  }
  const byModel = Boolean(sentences);
  sentences ??= t("template").filter((s) => [...s.matchAll(/\{([a-z_]+)\}/g)].every((m) => m[1] in facts));
  state.notes[key] = { sentences, byModel };
  store.setting("notes", state.notes);
  $("write-note").disabled = false;
  renderNote(true);
}

// ---------- questions ----------

async function ask(event) {
  event?.preventDefault();
  const question = $("question").value.trim();
  if (!question) return $("question").focus();
  $("answer").replaceChildren(h("p", {}, t("asking")));
  try {
    let query;
    const today = dayOfPage(state.month, state.today); // "this month" is the month on the open page
    if (state.ready) {
      const parties = [...new Set(state.entries.map((e) => e.party).filter(Boolean))];
      query = (await api("ask", { question, today, parties })).query;
    } else {
      const index = t("ask_examples").indexOf(question);
      if (index < 0) return $("answer").replaceChildren(h("p", {}, t("ask_demo")));
      query = exampleQuery(index, today);
    }
    showAnswer(query);
  } catch (error) {
    $("answer").replaceChildren(h("p", {}, explain(error)));
  }
}

function showAnswer(query) {
  state.found.clear();
  if (query.measure === "unsupported") {
    renderBook();
    return $("answer").replaceChildren(h("p", {}, t("ask_unsupported")));
  }
  const result = runQuery(state.entries, query);
  if (!result.rows.length) {
    renderBook();
    return $("answer").replaceChildren(h("p", {}, t("ask_nothing")));
  }
  const words = t("answer");
  const names = query.categories.map((c) => t("categories")[c].toLowerCase()).join(", ");
  const what = [
    words[query.direction], names && `${words.for} ${names}`, query.party && `${words.at} ${query.party}`, query.text && `${words.about} ${query.text}`,
    (query.from || query.to) && `(${[query.from, query.to].filter(Boolean).map(dayMonth).join(" – ")})`,
  ].filter(Boolean).join(" ");
  const value = query.measure === "count" ? decimal(result.value, 0) : rupiah(result.value);
  const groupName = (g) => (query.group === "month" ? monthName(g.key) : query.group === "category" ? t("categories")[g.key] : g.key || "–");

  if (result.rows.length <= 15) result.rows.forEach((r) => state.found.add(r.id));
  const inMonth = result.rows.some((r) => monthOf(state.entries.find((e) => e.id === r.id).date) === state.month);
  if (!inMonth) state.month = monthOf(state.entries.find((e) => e.id === result.rows.at(-1).id).date);
  renderBook();
  const winner = query.measure === "sum" && ["party", "category"].includes(query.group) && result.groups[0];
  $("answer").replaceChildren(
    h("p", {}, h("strong", {}, winner ? `${groupName(winner)}: ${rupiah(winner.amount)}` : words[query.measure](what, value))),
    winner && h("p", {}, words[query.measure](what, value)) || "",
    h("p", { class: "fine-print" }, t("ask_from")(result.rows.length)),
    result.groups.length > 0 && h("ul", {}, result.groups.slice(0, 6).map((g) => h("li", {}, h("span", {}, groupName(g)), h("span", {}, rupiah(g.amount))))) || "");
}

// ---------- the rest ----------

let toastTimer;
function toast(text, action, onAction) {
  clearTimeout(toastTimer);
  $("toast").replaceChildren(text, action ? h("button", { type: "button", onclick: () => { $("toast").hidden = true; onAction(); } }, action) : "");
  $("toast").hidden = false;
  toastTimer = setTimeout(() => ($("toast").hidden = true), action ? 8000 : 3500);
}

function takePhoto(file) {
  if (file) read({ blob: file, example: file.name });
}

function listen() {
  $("file").addEventListener("change", (e) => takePhoto(e.target.files[0]));
  $("slip-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const message = $("message").value.trim();
    message ? read({ message }) : setStatus(t("errors").empty, "error");
  });
  const drop = $("drop");
  for (const type of ["dragenter", "dragover"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.add("over"); });
  for (const type of ["dragleave", "drop"]) drop.addEventListener(type, (e) => { e.preventDefault(); drop.classList.remove("over"); });
  drop.addEventListener("drop", (e) => takePhoto(e.dataTransfer.files[0]));
  document.addEventListener("paste", (e) => {
    const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (file && !document.querySelector("dialog[open]")) takePhoto(file);
  });
  $("check-form").addEventListener("submit", save);
  $("discard").addEventListener("click", () => $("check").close());
  $("close-detail").addEventListener("click", () => $("detail").close());
  $("check").addEventListener("close", () => { $("file").value = ""; });
  $("write-note").addEventListener("click", writeNote);
  $("ask-form").addEventListener("submit", ask);
  $("shop").addEventListener("change", (e) => store.setting("shop", (state.shop = e.target.value.trim())));
  $("export").addEventListener("click", () => download(fileName(state.shop), toCsv(state.entries, state.opening, describe)));
  $("print").addEventListener("click", () => window.print());
  $("clear").addEventListener("click", emptyBook);
  document.querySelectorAll("[data-language]").forEach((b) => b.addEventListener("click", () => {
    setLanguage(b.dataset.language);
    store.setting("language", language());
    $("answer").replaceChildren();
    render();
  }));
}

async function start() {
  setLanguage(store.setting("language") ?? (navigator.language?.toLowerCase().startsWith("id") ? "id" : "en"));
  state.shop = store.setting("shop") ?? "";
  state.opening = store.setting("opening") ?? 0;
  state.notes = store.setting("notes") ?? {};
  await store.open();
  state.entries = (await store.allEntries()) ?? [];
  if (state.entries.length) state.month = monthOf(inOrder(state.entries).at(-1).date);
  try {
    const status = await (await fetch("api/status")).json();
    state.ready = status.ready === true;
    state.model = status.model ?? "";
  } catch {
    state.ready = false; // a static copy of the page, without the server
  }
  $("examples").replaceChildren(...SHOWN.map((name) =>
    h("button", { type: "button", "aria-label": name, onclick: async () => read({ blob: await (await fetch(`samples/${name}`)).blob(), example: name }) },
      h("img", { src: `samples/${name}`, alt: "", loading: "lazy" }))));
  listen();
  render();
}

start();
