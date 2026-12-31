// Turns an amount the way people write it in Indonesia into whole rupiah.
// The model only copies the text it sees. All counting happens in code.

const DIGIT_WORDS = {
  nol: 0, kosong: 0, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5,
  enam: 6, tujuh: 7, delapan: 8, sembilan: 9,
};
const SCALES = {
  ribu: 1e3, rb: 1e3, rbu: 1e3, k: 1e3,
  juta: 1e6, jt: 1e6, jta: 1e6,
  miliar: 1e9, milyar: 1e9,
};
// Market slang that means one fixed amount.
const SLANG = { seceng: 1000, goceng: 5000, ceban: 10000, noban: 20000, goban: 50000 };

const SCALE_PATTERN = "ribu|rbu|rb|k|juta|jta|jt|miliar|milyar";

/** "45.000", "45rb", "1,2 jt", "Rp 1.250.000,-", "sejuta dua ratus ribu" → whole rupiah, or null. */
export function parseAmount(text) {
  if (typeof text === "number") return Number.isFinite(text) ? Math.round(text) : null;
  if (typeof text !== "string") return null;
  let s = text
    .toLowerCase()
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/[−–—]/g, "-")
    .replace(/\b(rp|idr|rupiah)\b\.?/g, " ")
    .replace(/rp(?=\d)/g, " ")
    .trim();
  s = s.replace(/^[(+\-\s@=]+/, "").replace(/\s*[)]$/, "");
  s = s.replace(/[.,]?\s*-+$/, "").replace(/[.,;:]+$/, "").trim();
  if (!s) return null;
  if (s in SLANG) return SLANG[s];
  return /\d/.test(s) ? parseDigits(s) : parseWords(s);
}

function parseDigits(s) {
  const part = new RegExp(`(\\d[\\d.,]*(?:\\s\\d{3}(?!\\d))*)\\s*(${SCALE_PATTERN})?(?:an)?(?![a-z])`, "y");
  let at = 0;
  let sum = 0;
  let last = null;
  while (at < s.length) {
    part.lastIndex = at;
    const m = part.exec(s);
    if (!m) return null;
    const scale = m[2] ? SCALES[m[2]] : 1;
    const n = readNumber(m[1].replace(/\s/g, ""), scale);
    if (n == null) return null;
    if (last == null) {
      sum = n * scale;
    } else if (!m[2] && last === 1e6 && n > 0 && n < 1000) {
      sum += n * 1000; // "1 juta 250" is said for 1.250.000
    } else if (scale < last) {
      sum += n * scale;
    } else {
      return null;
    }
    last = scale;
    at = part.lastIndex;
    while (s[at] === " ") at++;
  }
  return Math.round(sum);
}

/** Reads one written number. Three digits after a separator are thousands, except in front of "juta". */
function readNumber(raw, scale) {
  const s = raw.replace(/[.,]+$/, "");
  if (/^\d+$/.test(s)) return Number(s);
  if (scale >= 1e6 && /^\d{1,3}[.,]\d{1,3}$/.test(s)) return Number(s.replace(",", "."));
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) return Number(s.replace(/[.,]/g, ""));
  const tail = s.match(/^(\d{1,3}(?:[.,]\d{3})*|\d+)[.,](\d{1,2})$/);
  if (tail) return Number(`${tail[1].replace(/[.,]/g, "")}.${tail[2]}`);
  return null;
}

function parseWords(s) {
  const tokens = s
    .replace(/[^a-z\s]/g, " ")
    .replace(/\bse(ratus|ribu|juta|miliar|milyar|belas|puluh)\b/g, "satu $1")
    .split(/\s+/)
    .filter((t) => t && t !== "dan");
  if (!tokens.length) return null;
  let total = 0;
  let group = 0;
  let digit = null;
  let half = false;
  let seen = false;
  for (const t of tokens) {
    if (t in DIGIT_WORDS) {
      if (digit != null) return null;
      digit = DIGIT_WORDS[t];
      seen = true;
    } else if (t === "belas") {
      if (digit == null) return null;
      group += digit + 10;
      digit = null;
    } else if (t === "puluh" || t === "ratus") {
      if (digit == null) return null;
      group += digit * (t === "puluh" ? 10 : 100);
      digit = null;
    } else if (t === "setengah") {
      half = true;
      seen = true;
    } else if (t in SCALES) {
      const n = group + (digit ?? 0) + (half ? 0.5 : 0);
      if (!n) return null;
      total += n * SCALES[t];
      group = 0;
      digit = null;
      half = false;
    } else {
      return null;
    }
  }
  if (!seen || half) return null;
  return Math.round(total + group + (digit ?? 0));
}

/** "3", "3 pcs", "1,5 kg", "½", "1/2 lusin", "dua" → a number, or null. The unit is ignored on purpose. */
export function parseQuantity(text) {
  if (typeof text === "number") return Number.isFinite(text) ? text : null;
  if (typeof text !== "string") return null;
  const s = text.toLowerCase().trim();
  const mixed = s.match(/^(\d+)?\s*(½|¼|¾)/);
  if (mixed) return Number(mixed[1] ?? 0) + { "½": 0.5, "¼": 0.25, "¾": 0.75 }[mixed[2]];
  const fraction = s.match(/^(\d+)\s*\/\s*(\d+)/);
  if (fraction && Number(fraction[2])) return Number(fraction[1]) / Number(fraction[2]);
  const n = s.match(/^x?\s*(\d+(?:[.,]\d+)?)/);
  if (n) {
    const raw = n[1];
    return /^\d{1,3}[.]\d{3}$/.test(raw) ? Number(raw.replace(".", "")) : Number(raw.replace(",", "."));
  }
  const word = s.split(/\s+/)[0];
  if (word === "setengah") return 0.5;
  if (word === "sepuluh") return 10;
  if (word === "selusin" || word === "sebuah" || word === "seekor") return 1;
  return word in DIGIT_WORDS ? DIGIT_WORDS[word] : null;
}

const rupiahFormat = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 });

/** 1250000 → "Rp1.250.000". */
export function rupiah(n) {
  if (n == null || !Number.isFinite(n)) return "";
  const sign = n < 0 ? "-" : "";
  return `${sign}Rp${rupiahFormat.format(Math.abs(Math.round(n)))}`;
}

/** 1250000 → "1.250.000", for table columns that already say rupiah. */
export function plain(n) {
  if (n == null || !Number.isFinite(n)) return "";
  return `${n < 0 ? "-" : ""}${rupiahFormat.format(Math.abs(Math.round(n)))}`;
}
