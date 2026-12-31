"""Draws the 50 sample papers in samples/ and their answer key.

Every shop, person, bank and marketplace is made up. The drawing is seeded, so it always comes out the same.

    pip install playwright pillow numpy
    npm install --no-save @fontsource/{kalam,caveat,patrick-hand,reenie-beanie,gochi-hand,share-tech-mono,cutive-mono,ibm-plex-mono,vt323}
    CHROME=/path/to/chrome python3 tools/make_samples.py
"""
import base64, io, json, math, os, random
from datetime import date, timedelta
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "samples"
FONTS = Path(os.environ.get("SAMPLE_FONTS", ROOT / "node_modules" / "@fontsource"))
CHROME = os.environ.get("CHROME", "/usr/bin/google-chrome")
SHOP = "Lintang Kaos"
rnd = random.Random(20261231)

HANDS = ["kalam", "caveat", "patrick-hand", "reenie-beanie", "gochi-hand"]
PRINTERS = ["share-tech-mono", "cutive-mono", "ibm-plex-mono", "vt323"]


def font_css():
    css = []
    for f in HANDS + PRINTERS:
        path = FONTS / f / "files" / f"{f}-latin-400-normal.woff2"
        data = base64.b64encode(path.read_bytes()).decode()
        css.append(f"@font-face{{font-family:'{f}';src:url(data:font/woff2;base64,{data}) format('woff2')}}")
    return "".join(css)


def dots(n):
    return f"{n:,}".replace(",", ".")


# ---------- what is on the papers ----------

STOCK = {
    "Toko Kain Melati": ("Jl. Kenari 14, Yogyakarta", [("Katun combed 30s hitam", "kg", 104000), ("Katun combed 30s putih", "kg", 98000), ("Rib leher", "kg", 112000), ("Kain fleece", "kg", 87500)], "stock"),
    "UD Benang Sembilan": ("Jl. Pasar Lama 9, Bantul", [("Benang jahit 5000 yd", "pcs", 18500), ("Jarum mesin DB", "set", 12000), ("Karet elastik 2 cm", "m", 2500), ("Benang obras", "pcs", 14000)], "stock"),
    "Plastik Anugerah": ("Jl. Magelang Km 5", [("Polymailer 25x35", "pak", 38000), ("Lakban bening", "pcs", 9500), ("Plastik OPP 30x40", "pak", 27000), ("Kardus kecil", "pcs", 3200)], "packaging"),
    "Percetakan Titik Temu": ("Jl. Kaliurang Km 7", [("Stiker label A3", "lbr", 14000), ("Hang tag 5x9", "pcs", 450), ("Kartu ucapan", "pcs", 600), ("Banner 2x1 m", "pcs", 56000)], "packaging"),
    "Sablon Pak Darto": ("Gg. Mawar 3, Sleman", [("Sablon plastisol 2 warna", "pcs", 17000), ("Film sablon A3", "lbr", 22000), ("Sablon DTF A4", "pcs", 13500)], "stock"),
    "Toko Alat Tulis Pena": ("Jl. Cendana 21", [("Buku nota", "pcs", 6500), ("Spidol", "pcs", 9000), ("Kertas HVS A4", "rim", 54000), ("Bolpoin", "lusin", 24000)], "equipment"),
    "Sinar Listrik": ("Jl. Parangtritis 88", [("Lampu LED 12 W", "pcs", 32500), ("Kabel roll 5 m", "pcs", 68000), ("Stop kontak", "pcs", 21500)], "equipment"),
}
DAY = date(2026, 12, 30)


def day(i):
    return DAY - timedelta(days=(i * 7) % 58)


def pick_items(shop, i, most=4):
    items = STOCK[shop][1]
    n = 1 + (i * 3 + len(shop)) % min(most, len(items))
    chosen = rnd.sample(items, n)
    out = []
    for name, unit, price in chosen:
        if unit in ("kg", "m"):
            qty = rnd.choice([1.5, 2, 2.5, 3, 5, 7.5])
        elif price < 1000:
            qty = rnd.choice([50, 100, 200, 250])
        else:
            qty = rnd.choice([1, 2, 3, 4, 5, 6, 10])
        out.append((name, qty, unit, price, round(qty * price)))
    return out


def qty_text(q, unit=None):
    s = str(q).replace(".", ",") if q != int(q) else str(int(q))
    return f"{s} {unit}" if unit else s


def tx(**k):
    base = dict(kind="receipt", direction="out", party=None, date=None, payment="unclear", lines=[], extras=[],
                total_text=None, paid_text=None, change_text=None, unreadable=[])
    base.update(k)
    return base


def line(name, amount, category, qty=None, price=None):
    return dict(name=name, qty_text=qty, unit_price_text=price, amount_text=amount, category=category)


def thermal(i):
    shop = list(STOCK)[i % len(STOCK)]
    addr, _, cat = STOCK[shop]
    items = pick_items(shop, i, 5)
    d = day(i)
    sub = sum(x[4] for x in items)
    disc = round(sub * 0.05 / 500) * 500 if i % 4 == 1 else 0
    total = sub - disc
    how = ["cash", "bank", "ewallet"][i % 3]
    paid = math.ceil(total / 50000) * 50000 if how == "cash" else total
    rows = "".join(
        f"<div>{n}</div><div class=r><span>{qty_text(q)} {u} x {dots(p)}</span><span>{dots(a)}</span></div>" for n, q, u, p, a in items)
    pay = (f"<div class=r><span>TUNAI</span><span>{dots(paid)}</span></div><div class=r><span>KEMBALI</span><span>{dots(paid - total)}</span></div>"
           if how == "cash" else f"<div class=r><span>{'DEBIT' if how == 'bank' else 'QRIS'}</span><span>{dots(total)}</span></div>")
    f = PRINTERS[i % len(PRINTERS)]
    size = 21 if f == "vt323" else 16
    html = f"""<div class=p style="width:330px;padding:26px 20px 34px;background:#fdfdfb;color:#2b2b2e;font:{size}px/1.38 '{f}'">
    <div style="text-align:center"><div style="font-size:1.25em">{shop.upper()}</div>{addr}</div>
    <hr><div class=r><span>{d:%d/%m/%y} {9 + i % 9:02d}:{(i * 13) % 60:02d}</span><span>#{1200 + i * 37}</span></div><hr>
    {rows}<hr>{f'<div class=r><span>SUBTOTAL</span><span>{dots(sub)}</span></div><div class=r><span>DISKON</span><span>-{dots(disc)}</span></div>' if disc else ''}
    <div class=r style="font-size:1.2em"><span>TOTAL</span><span>{'Rp ' if i % 2 else ''}{dots(total)}</span></div>{pay}
    <hr><div style="text-align:center">TERIMA KASIH</div></div>"""
    t = tx(party=shop, date=d.isoformat(), payment=how,
           lines=[line(n, dots(a), cat, qty_text(q, u), dots(p)) for n, q, u, p, a in items],
           extras=[dict(kind="discount", label="Diskon", amount_text=f"-{dots(disc)}")] if disc else [],
           total_text=("Rp " if i % 2 else "") + dots(total))
    if how == "cash":
        t.update(paid_text=dots(paid), change_text=dots(paid - total))
    return html, [t], "photo", None


def ink(text, f, size, color, tilt=2.2, dy=3):
    return (f"<span style=\"display:inline-block;font:{size}px/1 '{f}';color:{color};white-space:nowrap;"
            f"transform:rotate({rnd.uniform(-tilt, tilt):.2f}deg) translateY({rnd.uniform(-dy, dy):.1f}px)\">{text}</span>")


PAPERS = ["#f8cbd6", "#fbe991", "#ffffff", "#f8cbd6", "#d5ecd0"]


def nota(i, wrong=0):
    shop = list(STOCK)[(i * 2 + 1) % len(STOCK)]
    addr, _, cat = STOCK[shop]
    items = pick_items(shop, i + 5, 4)
    d = day(i + 3)
    total = sum(x[4] for x in items)
    shown = total + wrong
    hand, pen = HANDS[i % len(HANDS)], ["#1d2f8f", "#23232b", "#1d2f8f"][i % 3]
    size = {"reenie-beanie": 35, "caveat": 31, "kalam": 24, "patrick-hand": 26, "gochi-hand": 26}[hand]
    tail = ",-" if i % 3 == 0 else ""
    form = ["#2a4aa8", "#b3242f"][i % 2]
    I = lambda s, k=1: ink(s, hand, round(size * k), pen)
    fit = lambda n: min(1, 15 / len(n))
    rows = "".join(f"<tr><td>{I(qty_text(q, u), 0.9)}</td><td class=l>{I(n, max(0.66, fit(n)))}</td><td>{I(dots(p))}</td><td>{I(dots(a) + tail)}</td></tr>" for n, q, u, p, a in items)
    rows += "<tr><td></td><td></td><td></td><td></td></tr>" * (7 - len(items))
    html = f"""<div class=p style="width:540px;padding:24px 24px 30px;background:{PAPERS[i % 5]};color:{form};font:13px/1.3 Inter,Arial">
    <div style="display:flex;justify-content:space-between;align-items:flex-start"><div><div style="font:800 21px/1.1 Inter">{shop}</div>{addr}</div>
    <div style="text-align:left;min-width:210px">Tanggal {I(f'{d.day}/{d.month}/{d:%y}' if i % 2 else f'{d.day}-{d.month}-{d.year}')}<br>Kepada Yth. {I('Lintang')}</div></div>
    <div style="font:700 16px Inter;margin:12px 0 6px">NOTA No. <span style="color:#c22">{4100 + i * 3:06d}</span></div>
    <table style="--c:{form}"><tr><th style="width:17%">Banyaknya</th><th>Nama barang</th><th style="width:19%">Harga</th><th style="width:23%">Jumlah</th></tr>{rows}
    <tr><td colspan=3 style="text-align:right;font-weight:700;border-left:0;border-bottom:0">Jumlah Rp</td><td>{I(dots(shown) + tail)}</td></tr></table>
    <div style="display:flex;justify-content:space-around;margin-top:12px"><span>Tanda terima</span><span>Hormat kami,<br>{ink('~ ' + shop.split()[-1][:2] + 'l', 'reenie-beanie', 40, pen, 9)}</span></div></div>"""
    t = tx(party=shop, date=d.isoformat(), lines=[line(n, dots(a) + tail, cat, qty_text(q, u), dots(p)) for n, q, u, p, a in items],
           total_text=dots(shown) + tail)
    note = dict(paper_sum_is_wrong=True, lines_add_up_to=total) if wrong else None
    return html, [t], "photo", note


PEOPLE = ["Rahma Dewi", "Bagas Pratama", "Sekar Ayu", "Yusuf Hidayat", "Nadia Putri", "Galih Saputra", "Tiara Lestari", "Wahyu Nugroho"]


def transfer(i):
    out = i % 2 == 0
    d = day(i + 9)
    amount = rnd.choice([85000, 150000, 187500, 245000, 312000, 450000, 675000, 1250000, 1840000])
    fee = 2500 if i % 4 == 2 else 0
    who = [list(STOCK)[i % len(STOCK)], PEOPLE[i % 8]][0 if out else 1]
    cat = STOCK[who][2] if out else "sales"
    memo = ("Pelunasan bahan" if out else "Kaos 3 pcs") if i % 3 else ("DP sablon" if out else "Order hoodie")
    if out and i % 3 == 0:
        cat = "stock"
    months = "Jan Feb Mar Apr Mei Jun Jul Agu Sep Okt Nov Des".split()
    hue = ["#0b5c57", "#7a2553", "#27408b", "#8a5a00"][i % 4]
    fee_row = f"<div class=r><span>Biaya admin</span><b>Rp{dots(fee)}</b></div><div class=r><span>Total</span><b>Rp{dots(amount + fee)}</b></div>" if fee else ""
    html = f"""<div class=p style="width:390px;background:#f3f4f6;color:#1f2328;font:15px/1.5 Inter">
    <div style="background:{hue};color:#fff;padding:34px 24px 26px;text-align:center"><div style="font-size:14px">Bank Contoh</div>
    <div style="font:600 19px Inter;margin-top:8px">{'Transfer berhasil' if out else 'Dana masuk'}</div><div style="font:700 31px Inter;margin-top:6px">Rp{dots(amount)}</div>
    <div style="font-size:13px;margin-top:6px">{d.day} {months[d.month - 1]} {d.year}, {10 + i}:{(i * 17) % 60:02d} WIB</div></div>
    <div style="margin:16px;background:#fff;border-radius:12px;padding:8px 18px" class=list>
    <div class=r><span>{'Penerima' if out else 'Pengirim'}</span><b>{who}</b></div><div class=r><span>{'Dari' if out else 'Ke'}</span><b>{SHOP}</b></div>
    <div class=r><span>Berita</span><b>{memo}</b></div>{fee_row}<div class=r><span>No. ref</span><b>{70123400 + i * 911}</b></div></div></div>"""
    t = tx(kind="transfer_proof", direction="out" if out else "in", party=who, date=d.isoformat(), payment="bank",
           lines=[line(memo, f"Rp{dots(amount)}", cat)], extras=[dict(kind="fee", label="Biaya admin", amount_text=f"Rp{dots(fee)}")] if fee else [],
           total_text=f"Rp{dots(amount + fee)}")
    return html, [t], "screen", None


GOODS = [("Kaos polos hitam L", 75000), ("Hoodie abu XL", 185000), ("Kaos sablon custom", 95000), ("Totebag kanvas", 48000), ("Kaos anak 6 th", 55000)]


def marketplace(i):
    d = day(i + 15)
    items = rnd.sample(GOODS, 1 + i % 3)
    rows, lines, sub = "", [], 0
    for n, p in items:
        q = rnd.choice([1, 1, 2, 3])
        sub += p * q
        rows += f"<div class=r><span>{n} x{q}</span><b>Rp{dots(p * q)}</b></div>"
        lines.append(line(n, f"Rp{dots(p * q)}", "sales", str(q)))
    ship = [0, 12000, 18000][i % 3]
    fee = round(sub * 0.065)
    total = sub + ship - fee
    html = f"""<div class=p style="width:390px;background:#fff;color:#222;font:15px/1.5 Inter;padding:24px 22px 30px">
    <div style="font:700 18px Inter">Pasar Contoh</div><div style="color:#667;font-size:13px">Rincian penghasilan, pesanan {880200 + i * 57}</div>
    <div style="color:#667;font-size:13px;margin-bottom:10px">Dana dilepas {d:%d-%m-%Y}</div><div class=list>{rows}
    {f'<div class=r><span>Ongkir dibayar pembeli</span><b>Rp{dots(ship)}</b></div>' if ship else ''}
    <div class=r><span>Biaya layanan 6,5%</span><b style="color:#b22">-Rp{dots(fee)}</b></div>
    <div class=r style="font-size:17px"><span><b>Total penghasilan</b></span><b>Rp{dots(total)}</b></div></div></div>"""
    extras = [dict(kind="shipping", label="Ongkir dibayar pembeli", amount_text=f"Rp{dots(ship)}")] if ship else []
    extras.append(dict(kind="discount", label="Biaya layanan 6,5%", amount_text=f"-Rp{dots(fee)}"))
    t = tx(kind="marketplace", direction="in", party="Pasar Contoh", date=d.isoformat(), payment="ewallet", lines=lines, extras=extras, total_text=f"Rp{dots(total)}")
    return html, [t], "screen", None


BILLS = [("Token listrik 53 kWh", 102500, "utilities", "Agen Listrik Contoh"), ("Paket data 25 GB", 98000, "utilities", "Pulsa Contoh"),
         ("Iklan 7 hari", 350000, "ads", "Iklan Contoh"), ("Kirim paket 2 kg", 23000, "shipping", "Ekspedisi Laju")]


def wallet(i):
    name, amount, cat, who = BILLS[i % 4]
    d = day(i + 21)
    html = f"""<div class=p style="width:390px;background:#eef6ff;color:#10243e;font:15px/1.5 Inter;padding:30px 22px">
    <div style="text-align:center"><div style="font-size:13px">Dompet Contoh</div><div style="font:700 20px Inter;margin:6px 0">Pembayaran berhasil</div>
    <div style="font:700 30px Inter">Rp {dots(amount)}</div></div><div class=list style="background:#fff;border-radius:12px;padding:8px 18px;margin-top:18px">
    <div class=r><span>Kepada</span><b>{who}</b></div><div class=r><span>Untuk</span><b>{name}</b></div>
    <div class=r><span>Waktu</span><b>{d:%d/%m/%Y} {13 + i}:0{i}</b></div><div class=r><span>Metode</span><b>Saldo dompet</b></div></div></div>"""
    return html, [tx(kind="transfer_proof", party=who, date=d.isoformat(), payment="ewallet", lines=[line(name, f"Rp {dots(amount)}", cat)], total_text=f"Rp {dots(amount)}")], "screen", None


DAILY = [
    ("Sabtu 26/12/26", "2026-12-26", [("3 kaos hitam", "225rb", "tf", "in", "sales"), ("1 hoodie", "185rb", "qris", "in", "sales"), ("beli lakban 2", "19rb", "cash", "out", "packaging")]),
    ("Minggu 20-12-2026", "2026-12-20", [("kaos custom 4", "380.000", "tf", "in", "sales"), ("totebag 2", "96.000", "cash", "in", "sales"), ("ongkir 3 paket", "41.000", "cash", "out", "shipping")]),
    ("12 Des 2026", "2026-12-12", [("jual kaos anak 5", "275 rb", "cash", "in", "sales"), ("bensin", "30 rb", "cash", "out", "other_out")]),
    ("Jumat 4/12/26", "2026-12-04", [("hoodie 2", "370rb", "tf", "in", "sales"), ("kaos 1", "75rb", "qris", "in", "sales"), ("upah jahit Mbak Sri", "150rb", "cash", "out", "wages"), ("makan siang", "28rb", "cash", "out", "personal")]),
]


def daily(i):
    title, iso, rows = DAILY[i]
    hand, size = [("kalam", 27), ("gochi-hand", 30), ("caveat", 36), ("patrick-hand", 30)][i]
    pen = ["#1d2f8f", "#23232b"][i % 2]
    body = "".join(f"<div style='height:46px;display:flex;justify-content:space-between'>{ink(n, hand, size, pen, 1.4)}{ink(f'{a}  {h}', hand, size, pen, 1.4)}</div>" for n, a, h, _, _ in rows)
    html = f"""<div class=p style="width:470px;min-height:430px;padding:40px 30px 30px 66px;background:repeating-linear-gradient(#fff 0 44px,#b9d2e6 44px 46px);position:relative">
    <div style="position:absolute;left:50px;top:0;bottom:0;width:2px;background:#e08a95"></div>
    <div style="height:52px">{ink(title, hand, size, pen, 1)}</div>{body}</div>"""
    pay = dict(tf="bank", qris="ewallet", cash="cash")
    ts = [tx(kind="handwritten_note", direction=way, date=iso, payment=pay[h], lines=[line(n, a, c)], total_text=a) for n, a, h, way, c in rows]
    return html, ts, "photo", None


# ---------- making it look like a phone photo ----------

def table(w, h, i):
    """A desk to lie on: wood, stone or cloth, all drawn."""
    g = np.random.default_rng(1000 + i)
    base = np.array([[150, 112, 78], [92, 96, 104], [188, 176, 160], [66, 84, 78], [120, 78, 58]][i % 5], float)
    y, x = np.mgrid[0:h, 0:w]
    grain = np.sin(y / (5 + i % 4) + 2.2 * np.sin(x / 170.0 + i)) * 7 if i % 5 in (0, 4) else 0
    noise = np.asarray(Image.fromarray((g.random((h // 6 + 1, w // 6 + 1)) * 255).astype("uint8")).resize((w, h), Image.BICUBIC), float) / 255 - 0.5
    a = base[None, None, :] + (np.asarray(grain)[..., None] if i % 5 in (0, 4) else 0) + noise[..., None] * 26 + g.normal(0, 4, (h, w, 1))
    return Image.fromarray(np.clip(a, 0, 255).astype("uint8"))


def solve(src, dst):
    m = []
    for (x, y), (u, v) in zip(dst, src):
        m += [[x, y, 1, 0, 0, 0, -u * x, -u * y], [0, 0, 0, x, y, 1, -v * x, -v * y]]
    return np.linalg.solve(np.array(m, float), np.array(src, float).reshape(8))


def snapshot(paper, i):
    r = random.Random(77 + i)
    w, h = paper.size
    pad = int(max(w, h) * 0.13)
    W, H = w + 2 * pad, h + 2 * pad
    skew = min(w, h) * 0.035
    j = lambda: r.uniform(-skew, skew)
    a = math.radians(r.uniform(-4.5, 4.5))
    corners = []
    for cx, cy in [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]:
        corners.append((W / 2 + cx * math.cos(a) - cy * math.sin(a) + j(), H / 2 + cx * math.sin(a) + cy * math.cos(a) + j()))
    k = solve([(0, 0), (w, 0), (w, h), (0, h)], corners)
    folded = np.asarray(paper.convert("RGB"), float)
    for _ in range(r.choice([0, 1, 1, 2])):  # a crease
        at, soft = r.uniform(0.2, 0.8) * h, r.uniform(5, 12)
        yy = np.arange(h)[:, None, None]
        folded = folded * (1 - 0.10 * np.exp(-((yy - at) / soft) ** 2)) + 7 * np.exp(-((yy - at - soft * 1.4) / soft) ** 2)
    paper = Image.fromarray(np.clip(folded, 0, 255).astype("uint8"))
    warped = paper.transform((W, H), Image.PERSPECTIVE, k, Image.BICUBIC)
    mask = Image.new("L", (w, h), 255).transform((W, H), Image.PERSPECTIVE, k, Image.BICUBIC)
    desk = table(W, H, i)
    shadow = ImageChops.offset(mask, 9, 13).filter(ImageFilter.GaussianBlur(15))
    desk = Image.composite(Image.new("RGB", (W, H), (22, 20, 20)), desk, shadow.point(lambda v: int(v * 0.5)))
    photo = Image.composite(warped, desk, mask)
    x = np.linspace(0, 1, W)[None, :, None]
    y = np.linspace(0, 1, H)[:, None, None]
    light = 1.05 - r.uniform(0.1, 0.32) * (x if i % 2 else 1 - x) - r.uniform(0, 0.16) * y
    a = np.asarray(photo, float) * light * np.array([1.0, r.uniform(0.96, 1.0), r.uniform(0.88, 1.0)])
    a += np.random.default_rng(i).normal(0, r.uniform(2, 5), a.shape)
    return Image.fromarray(np.clip(a, 0, 255).astype("uint8")).filter(ImageFilter.GaussianBlur(r.uniform(0.2, 0.95)))


CSS = """*{box-sizing:border-box}body{margin:0;background:#888}.p{display:block}
.r{display:flex;justify-content:space-between;gap:12px}hr{border:0;border-top:1px dashed #555;margin:7px 0}
.list .r{padding:9px 0;border-bottom:1px solid #e6e8ec}.list .r:last-child{border-bottom:0}.list b{text-align:right}
table{width:100%;border-collapse:collapse;table-layout:fixed}td,th{border:1.4px solid var(--c);height:37px;padding:0 6px;text-align:center;overflow:visible}
th{height:27px;font-size:13px}td.l{text-align:left}"""


def main():
    plan = [("struk", thermal, i, {}) for i in range(14)]
    slips = {2: 10000, 7: -1000, 11: 9000}
    plan += [("nota", nota, i, {"wrong": slips.get(i, 0)}) for i in range(14)]
    plan += [("transfer", transfer, i, {}) for i in range(8)]
    plan += [("pasar", marketplace, i, {}) for i in range(6)]
    plan += [("dompet", wallet, i, {}) for i in range(4)]
    plan += [("harian", daily, i, {}) for i in range(4)]
    assert len(plan) == 50
    OUT.mkdir(parents=True, exist_ok=True)
    answers = {}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME)
        page = browser.new_page(viewport={"width": 700, "height": 1200}, device_scale_factor=2)
        for n, (group, draw, i, extra) in enumerate(plan):
            html, transactions, look, note = draw(i, **extra)
            page.set_content(f"<style>{font_css()}{CSS}</style>{html}")
            page.evaluate("document.fonts.ready")
            page.wait_for_timeout(60)
            img = Image.open(io.BytesIO(page.locator(".p").first.screenshot(type="png"))).convert("RGB")
            if look == "photo":
                img = snapshot(img, n)
                img.thumbnail((1500, 1500), Image.LANCZOS)
                quality = 60 + n % 4 * 7
            else:
                img.thumbnail((1400, 1400), Image.LANCZOS)
                quality = 82
            name = f"{group}-{i + 1:02d}.jpg"
            img.save(OUT / name, quality=quality, optimize=True)
            answers[name] = {"transactions": transactions, **(note or {})}
        browser.close()
    (OUT / "answers.json").write_text(json.dumps({"shop": SHOP, "today": "2026-12-31", "papers": answers}, ensure_ascii=False, indent=1) + "\n")
    size = sum(f.stat().st_size for f in OUT.glob("*.jpg"))
    print(len(answers), "papers,", round(size / 1e6, 2), "MB")


main()
