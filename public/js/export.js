import { withBalance } from "./books.js";
import { language, t } from "./i18n.js";

/** The whole book as CSV. A semicolon and a BOM, so Excel in Indonesia opens it in columns. */
export function toCsv(entries, opening, describe) {
  const cell = (v) => {
    let s = String(v ?? "");
    if (typeof v === "string" && /^[=+\-@\t]/.test(s)) s = `'${s}`;
    return /[";\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const head = [t("field_date"), t("col_note"), t("line_category"), t("field_payment"), t("col_in"), t("col_out"), t("col_balance")];
  const rows = withBalance(entries, opening).map((e) => [
    e.date, describe(e), t("categories")[e.category], t(`pay_${e.payment}`),
    e.direction === "in" ? e.amount : "", e.direction === "out" ? e.amount : "", e.balance,
  ]);
  return `\ufeff${[head, ...rows].map((r) => r.map(cell).join(";")).join("\r\n")}\r\n`;
}

export function download(name, content) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

export const fileName = (shop) => `${(shop || t("book")).replace(/[^\p{L}\p{N} _-]/gu, "").trim() || "buku-kas"}${language() === "en" ? " cash book" : " buku kas"}.csv`;
