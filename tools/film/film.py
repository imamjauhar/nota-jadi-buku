"""Films the demo video: drives the real app in Chrome, speaks the narration and joins the two.

    pip install playwright opencv-python-headless numpy soundfile kokoro-onnx
    python tools/film/film.py --app http://localhost:8080 --voice <folder with the Kokoro files>

The Kokoro files are kokoro-v1.0.int8.onnx and voices-v1.0.bin from github.com/thewh1teagle/kokoro-onnx.
Every reading on the screen comes from the model: from the server at --app while the film runs, or with
--answers from a file of answers that record.js kept, played back with the time each one took. Waiting is
shortened, and the app itself shows how long the model really took.
"""
import argparse
import asyncio
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro
from playwright.async_api import async_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SAMPLES = ROOT / "public" / "samples"
FPS = 30
PAGE = (1280, 648)  # what the browser shows, in CSS pixels
SCALE = 2
STAGE = (1920, 972)  # the same view in the film; the caption band sits under it
BAND = 108
INK = (110, 43, 28)  # #1c2b6e, as BGR
SAY = {"nˈoʊɾə dʒˈædi bˈuːkuː": "nˈoʊtə dʒˈɑːdi bˈuːkuː"}  # Nota Jadi Buku, the Indonesian way


def ease(p):
    return p * p * (3 - 2 * p)


class Voice:
    """Speaks sentences, and knows roughly when a word inside a sentence is said."""

    def __init__(self, folder, cache, name, speed):
        self.model = Kokoro(str(folder / "kokoro-v1.0.int8.onnx"), str(folder / "voices-v1.0.bin"))
        self.cache, self.name, self.speed = cache, name, speed
        cache.mkdir(parents=True, exist_ok=True)

    def sounds(self, text):
        p = self.model.tokenizer.phonemize(text, "en-us")
        for wrong, right in SAY.items():
            p = p.replace(wrong, right)
        return p

    def speak(self, text):
        key = f"{self.name}-{self.speed}-{abs(hash_text(text)):x}.wav"
        path = self.cache / key
        if not path.exists():
            audio, rate = self.model.create(self.sounds(text), voice=self.name, speed=self.speed, is_phonemes=True)
            sf.write(path, audio, rate)
        audio, rate = sf.read(path, dtype="float32")
        return audio, rate

    def when(self, text, part, seconds):
        before = text[: text.index(part)]
        return seconds * len(self.sounds(before)) / len(self.sounds(text)) if before.strip() else 0


def hash_text(text):
    h = 0
    for c in text:
        h = (h * 131 + ord(c)) % (1 << 61)
    return h


class Scene:
    def __init__(self, name, film, page):
        self.name, self.film, self.page = name, film, page
        self.frames = 0
        self.clips = []  # (start, text, seconds)
        self.voice_end = 0.0
        self.base = None
        self.stage = None
        self.view = (0.0, 0.0, float(PAGE[0]))  # left, top, width
        self.cursor = None
        self.pressed = 0.0
        self.band = film.bands[""]
        self.pipe = None
        self.photo = None

    # ---------- frames ----------

    def start(self):
        self.part = self.film.out / f"{self.name}.part.mp4"
        self.pipe = subprocess.Popen(
            ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{STAGE[0]}x{STAGE[1] + BAND}", "-r", str(FPS), "-i", "-",
             "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
             "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", str(self.part)],
            stdin=subprocess.PIPE)

    def finish(self):
        self.pipe.stdin.close()
        if self.pipe.wait():
            sys.exit(f"ffmpeg stopped while writing {self.name}")
        self.part.rename(self.film.out / f"{self.name}.mp4")
        (self.film.out / f"{self.name}.json").write_text(json.dumps({"frames": self.frames, "clips": self.clips}))
        print(f"{self.name}: {self.t:.1f} s")

    @property
    def t(self):
        return self.frames / FPS

    async def play_back(self, route):
        """Gives the app a recorded answer after the time it took."""
        path = route.request.url.split("/api/")[1]
        kept = self.film.answers
        if path == "status":
            return await route.fulfill(json={"ready": True, "model": kept["model"]})
        body = route.request.post_data_json
        answers = kept[self.photo if body.get("photo") else "message"] if path in ("read", "reread") else kept[path]
        answer = dict(answers[1 if path == "reread" else 0])
        await asyncio.sleep(answer.pop("seconds"))
        await route.fulfill(json=answer)

    async def look(self):
        """Takes the page as it is now."""
        shot = await self.page.screenshot(type="jpeg", quality=92)
        self.base = cv2.imdecode(np.frombuffer(shot, np.uint8), cv2.IMREAD_COLOR)
        self.stage = None

    def write(self, count=1):
        if self.stage is None:
            x, y, w = self.view
            h = w * PAGE[1] / PAGE[0]
            matrix = np.float32([[w * SCALE / STAGE[0], 0, x * SCALE], [0, h * SCALE / STAGE[1], y * SCALE]])
            if w == PAGE[0]:
                self.stage = cv2.resize(self.base, STAGE, interpolation=cv2.INTER_AREA)
            else:
                self.stage = cv2.warpAffine(self.base, matrix, STAGE, flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
        frame = np.vstack([self.stage, self.band])
        if self.cursor:
            x, y, w = self.view
            k = STAGE[0] / w
            self.film.draw_cursor(frame, (self.cursor[0] - x) * k, (self.cursor[1] - y) * k, 1 - 0.14 * self.pressed)
        data = frame.tobytes()
        for _ in range(count):
            self.pipe.stdin.write(data)
        self.frames += count

    async def hold(self, seconds):
        n = round(seconds * FPS)
        if n > 0:
            self.write(n)

    async def until(self, when):
        await self.hold(when - self.t)

    # ---------- voice ----------

    async def say(self, text, gap=0.22):
        """Starts a sentence once the one before it has ended. What follows happens while it's spoken."""
        if self.clips:
            await self.until(self.voice_end + gap)
        audio, rate = self.film.voice.speak(text)
        seconds = len(audio) / rate
        self.clips.append((self.t, text, seconds))
        self.voice_end = self.t + seconds
        self.band = self.film.bands[text]

    async def cue(self, part):
        start, text, seconds = self.clips[-1]
        await self.until(start + self.film.voice.when(text, part, seconds))

    async def rest(self, extra=0.35):
        await self.until(self.voice_end + extra)

    # ---------- acting ----------

    async def show(self, part, seconds=0.45):
        """A part of a drawn page comes in."""
        n = round(seconds * FPS)
        for i in range(1, n + 1):
            await self.page.evaluate("([id, p]) => window.show(id, p)", [part, i / n])
            await self.look()
            self.write()

    async def zoom(self, view, seconds=0.8):
        a, b, n = self.view, view, round(seconds * FPS)
        for i in range(1, n + 1):
            e = ease(i / n)
            self.view = tuple(p + (q - p) * e for p, q in zip(a, b))
            self.stage = None
            self.write()

    async def point(self, target, seconds=0.65):
        """Moves the pointer to the middle of an element."""
        if isinstance(target, str):
            box = await self.page.locator(target).first.bounding_box()
            target = (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        a = self.cursor or (PAGE[0] * 0.62, PAGE[1] * 0.8)
        n = round(seconds * FPS)
        for i in range(1, n + 1):
            e = ease(i / n)
            self.cursor = (a[0] + (target[0] - a[0]) * e, a[1] + (target[1] - a[1]) * e)
            self.write()
        await self.page.mouse.move(*target)
        await self.look()

    async def press(self):
        for p in (0.5, 1, 1, 0.5, 0):
            self.pressed = p
            self.write()

    async def click(self, target, seconds=0.65):
        await self.point(target, seconds)
        await self.press()
        await self.page.mouse.click(*self.cursor)
        await self.look()

    async def type(self, text):
        for c in text:
            await self.page.keyboard.type(c)
            await self.look()
            self.write(2)

    async def play(self, seconds):
        """Films running CSS animations frame by frame."""
        for i in range(round(seconds * FPS)):
            await self.page.evaluate("t => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = t; })", i * 1000 / FPS)
            await self.look()
            self.write()
        await self.page.evaluate("document.getAnimations().forEach((a) => { try { a.finish(); } catch { a.play(); } })")
        await self.look()

    async def wait_for(self, selector, timeout=240):
        """Films the waiting. Drawing a frame takes longer than showing it, so the wait gets shorter in the film."""
        band = self.band
        self.band = self.film.waiting(band)
        clock = asyncio.get_running_loop().time
        end = clock() + timeout
        i = 0
        while not await self.page.locator(selector).count():
            if clock() > end:
                sys.exit(f"{self.name}: nothing came for {selector}. The page says: {await self.page.locator('#status').inner_text()}")
            await self.page.evaluate("t => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = t; })", i * 1000 / FPS)
            await self.look()
            self.write()
            i += 1
        self.band = band
        await self.page.wait_for_timeout(150)
        await self.look()

    async def scroll(self, top, seconds=0.9, inside=None):
        find = "document.scrollingElement" if inside is None else f"document.querySelector({json.dumps(inside)})"
        a = await self.page.evaluate(f"{find}.scrollTop")
        n = round(seconds * FPS)
        for i in range(1, n + 1):
            await self.page.evaluate(f"{find}.scrollTop = {a + (top - a) * ease(i / n)}")
            await self.look()
            self.write()


# ---------- the scenes ----------

LINES = {
    "papers": [
        "A small shop in Indonesia keeps its numbers on paper.",
        "Handwritten slips, till receipts, transfer screenshots, and chat messages like: sold three shirts, 225 thousand, by transfer.",
        "Typing all of that over takes an evening. So it often doesn't happen, and nobody knows what the shop really earned.",
    ],
    "photo": [
        "Nota Jadi Buku means: receipts become books. A photo goes in, and a checked line in the cash book comes out.",
        "This slip is for packaging. Nemotron 3.5 Super V L reads it, through a direct call to Nebius Token Factory.",
        "It copies what the paper says into a strict JSON schema. Every amount stays text, because the model never calculates.",
        "The code does that. It checks each line, and the total.",
        "Everything fits, so it goes into the book.",
    ],
    "closer": [
        "This one doesn't fit. The lines add up to 103 thousand, but the total says 113.",
        "So the app enlarges the photo in strips, and sends them back with the exact mismatch. This time, Nemotron reasons before it answers.",
        "It reads the same numbers again. So the mistake is on the paper, and the owner decides what counts.",
    ],
    "message": [
        "A message works too. One line becomes two entries: money in for the shirts, money out for the tape.",
    ],
    "month": [
        "At the end of the month, Nemotron writes a short note. It only chooses the words. Every number is filled in by the code.",
        "You can also ask the book a question. The model turns it into a small query, and the app runs it over the real entries.",
    ],
    "how": [
        "So Token Factory does four jobs here: the first look, the closer look, the monthly note, and the questions.",
        "The model reads. The code counts.",
    ],
    "score": [
        "I tested it on fifty drawn receipts, with {n} transactions. After the closer look, {right} totals were right.",
        "{silent} wrong totals got through without a warning.",
    ],
    "end": [
        "Nota Jadi Buku is open source, and you can try it in your browser.",
    ],
}


async def papers(s, line):
    await s.page.goto((HERE / "papers.html").as_uri())
    await s.page.evaluate("document.fonts.ready")
    await s.look()
    await s.hold(0.3)
    await s.say(line[0])
    await s.show("c1")
    await s.say(line[1])
    for card, words in (("c2", "till receipts"), ("c3", "transfer screenshots"), ("c4", "chat messages")):
        await s.cue(words)
        await s.show(card)
    await s.say(line[2])
    await s.cue("So it often")
    await s.show("row")
    await s.rest(0.5)


async def open_book(s):
    """The app with the example book in it, in English."""
    await s.page.goto(s.film.app)
    await s.page.locator("tr.empty button").click()
    await s.page.locator("#rows tr").nth(20).wait_for()
    await s.page.evaluate("document.fonts.ready")
    await s.page.mouse.move(5, 5)
    await s.look()


async def drop(s, name):
    """Picks a photo the way a person does: through the button, without the system's own window."""
    s.photo = name
    await s.point(".as-button")
    await s.press()
    await s.page.set_input_files("#file", str(SAMPLES / name))


async def photo(s, line):
    await open_book(s)
    await s.say(line[0])
    await s.rest(0.1)
    await s.say(line[1])
    await drop(s, "nota-05.jpg")
    await s.wait_for("#check[open]")
    s.cursor = None
    await s.say(line[2])
    await s.cue("Every amount")
    await s.zoom((560, 90, 720))
    await s.say(line[3])
    await s.scroll(9999, 1.1, "#check .check-body")
    await s.rest(0.2)
    await s.say(line[4])
    s.cursor = (900, 420)
    await s.zoom((0, 0, PAGE[0]), 0.7)
    await s.click("#save")
    await s.play(0.75)
    await s.rest(0.8)


async def closer(s, line):
    await open_book(s)
    await drop(s, "nota-03.jpg")
    await s.say(line[0])
    await s.wait_for("#status:has-text('closer look'), #check[open]")
    await s.zoom((0, 60, 620), 0.7)
    await s.rest(0.1)
    await s.say(line[1])
    await s.wait_for("#check[open]")
    s.cursor = None
    await s.rest(0.1)
    await s.zoom((0, 0, PAGE[0]), 0.6)
    await s.say(line[2])
    await s.scroll(9999, 0.8, "#check .check-body")
    await s.zoom((560, 200, 720), 0.7)
    await s.cue("the owner decides")
    s.cursor = (1000, 600)
    await s.click("#check .options button:nth-child(2)")
    await s.rest(0.3)
    await s.zoom((0, 0, PAGE[0]), 0.6)
    await s.click("#save")
    await s.play(0.75)
    await s.hold(0.4)


async def message(s, line):
    await open_book(s)
    await s.say(line[0])
    await s.click("#message", 0.5)
    await s.type("jual 3 kaos 225rb transfer, beli lakban 19rb")
    await s.click("#read", 0.4)
    await s.wait_for("#check[open]")
    await s.hold(0.9)
    await s.scroll(9999, 1.2, "#check .check-body")
    await s.hold(0.6)
    await s.click("#save")
    await s.play(0.75)
    await s.rest(0.6)


async def month(s, line):
    await open_book(s)
    top = await s.page.evaluate("document.querySelector('.under').getBoundingClientRect().top + scrollY - 40")
    await s.page.evaluate(f"scrollTo(0, {top - 260})")
    await s.look()
    await s.say(line[0])
    await s.scroll(top, 0.7)
    await s.click("#write-note", 0.5)
    await s.wait_for("#note b")
    await s.zoom((440, 20, 820), 0.7)
    await s.rest(0.5)
    await s.zoom((0, 0, PAGE[0]), 0.6)
    await s.say(line[1])
    await s.click("#question", 0.5)
    await s.type("How much did I spend on packaging this month?")
    await s.click("#ask-form button", 0.4)
    await s.wait_for("#answer strong")
    await s.scroll(9999, 0.6)
    s.cursor = None
    await s.zoom((440, 233, 820), 0.7)
    await s.rest(1.4)


async def how(s, line):
    await s.page.goto((HERE / "how.html").as_uri())
    await s.page.evaluate("document.fonts.ready")
    await s.look()
    await s.say(line[0])
    for row, words in (("r1", "the first look"), ("r2", "the closer look"), ("r3", "the monthly note"), ("r4", "and the questions")):
        await s.cue(words)
        await s.show(row, 0.3)
    await s.rest(0.3)
    await s.say(line[1])
    await s.rest(0.8)


async def score(s, line):
    await s.page.goto((HERE / "score.html").as_uri())
    await s.page.evaluate("document.fonts.ready")
    await s.page.evaluate("d => window.fill(d)", s.film.score)
    await s.look()
    await s.say(line[0])
    await s.rest(0.2)
    await s.say(line[1])
    await s.rest(1.0)


async def end(s, line):
    await s.page.goto((HERE / "end.html").as_uri())
    await s.page.evaluate("document.fonts.ready")
    await s.page.evaluate("d => window.fill(d)", {"site": s.film.site, "repo": "github.com/imamjauhar/nota-jadi-buku"})
    await s.look()
    await s.say(line[0])
    await s.rest(1.6)


SCENES = [papers, photo, closer, message, month, how, score, end]


# ---------- the film ----------


class Film:
    def __init__(self, args):
        self.app, self.out, self.site = args.app, args.out, args.site or args.app.split("//")[-1].strip("/")
        self.out.mkdir(parents=True, exist_ok=True)
        self.voice = Voice(args.voice, self.out / "voice", args.speaker, args.speed)
        self.answers = json.loads(args.answers.read_text()) if args.answers else None
        self.bands = {}
        self.score = None
        self.arrow = self.make_arrow()
        self.lines = {k: list(v) for k, v in LINES.items()}
        results = args.results or ROOT / "results" / "latest.json"
        if results.exists():
            self.read_score(json.loads(results.read_text())["rows"])

    def read_score(self, rows):
        n = len(rows)
        share = lambda look, what: f"{sum(r[look][what] for r in rows)} of {n}"
        silent = sum(not r["final"]["total"] and not r["asks"] for r in rows)
        kinds = [("Total", "total"), ("Every line amount", "lines"), ("Date", "date"), ("Money in or out", "direction")]
        self.score = {"rows": [[name, share("first", k), share("final", k)] for name, k in kinds], "silent": str(silent)}
        words = {"n": n, "right": sum(r["final"]["total"] for r in rows), "silent": "No" if silent == 0 else silent}
        self.lines["score"] = [line.format(**words).replace("1 wrong totals", "1 wrong total") for line in LINES["score"]]

    @staticmethod
    def make_arrow():
        """The pointer, drawn large and shrunk so its edges are smooth."""
        k = 8
        shape = np.array([(0, 0), (0, 25), (5.8, 19.6), (9.8, 28.6), (13.6, 27), (9.7, 18.2), (17.6, 18.2)]) * k + 3 * k
        big = np.zeros((36 * k, 26 * k), np.uint8)
        fill = big.copy()
        cv2.fillPoly(fill, [shape.astype(np.int32)], 255, cv2.LINE_AA)
        edge = cv2.dilate(fill, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k + 1, 2 * k + 1)))
        return fill, edge, k

    def draw_cursor(self, frame, x, y, size):
        fill, edge, k = self.arrow
        s = 1.55 * size / k
        w, h = round(fill.shape[1] * s), round(fill.shape[0] * s)
        a = cv2.resize(fill, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)[..., None] / 255
        b = cv2.resize(edge, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)[..., None] / 255
        x0, y0 = round(x - 3 * k * s), round(y - 3 * k * s)
        x1, y1 = max(0, x0), max(0, y0)
        x2, y2 = min(frame.shape[1], x0 + w), min(STAGE[1], y0 + h)
        if x2 <= x1 or y2 <= y1:
            return
        cut = np.s_[y1 - y0 : y2 - y0, x1 - x0 : x2 - x0]
        under = frame[y1:y2, x1:x2].astype(np.float32)
        under = under * (1 - b[cut]) + 255 * b[cut]
        frame[y1:y2, x1:x2] = under * (1 - a[cut]) + np.float32(INK) * a[cut]

    async def make_bands(self, browser):
        page = await browser.new_page(viewport={"width": STAGE[0], "height": BAND})
        await page.goto((HERE / "end.html").as_uri())
        await page.evaluate("""() => {
          document.body.innerHTML = '<div id="b"><p></p><small></small></div>';
          document.body.style.cssText = 'width:1920px;height:108px;margin:0';
          document.getElementById('b').style.cssText = 'width:1920px;height:108px;background:#1c2b6e;color:#fff;display:flex;align-items:center;justify-content:space-between;gap:60px;padding:0 64px';
          document.querySelector('p').style.cssText = 'font:500 34px/1.24 Archivo;margin:0;max-width:1560px;text-wrap:pretty';
          document.querySelector('small').style.cssText = 'font:400 24px/1.2 Archivo;color:#c6d3ec;flex:none';
        }""")
        await page.evaluate("document.fonts.ready")

        async def band(text, note=""):
            await page.evaluate("([a, b]) => { document.querySelector('p').textContent = a; document.querySelector('small').textContent = b; }", [text.replace("V L", "VL"), note])
            if await page.evaluate("document.querySelector('p').offsetHeight") > BAND:
                sys.exit(f"Too long for the caption band: {text}")
            return cv2.imdecode(np.frombuffer(await page.screenshot(), np.uint8), cv2.IMREAD_COLOR)

        for text in ["", *(line for lines in self.lines.values() for line in lines)]:
            self.bands[text] = await band(text)
            self.bands[text + "\0"] = await band(text, "wait shortened")
        await page.close()

    def waiting(self, band):
        for text, image in self.bands.items():
            if image is band:
                return self.bands[text + "\0"]
        return band

    async def run(self, only):
        async with async_playwright() as p:
            browser = await p.chromium.launch(executable_path=self.chrome, args=["--no-sandbox", "--no-proxy-server"])
            await self.make_bands(browser)
            for scene in SCENES:
                if (only and scene.__name__ not in only) or (scene is score and not self.score):
                    continue
                context = await browser.new_context(viewport={"width": PAGE[0], "height": PAGE[1]}, device_scale_factor=SCALE, locale="en-US", timezone_id="Asia/Jakarta", permissions=[])
                page = await context.new_page()
                s = Scene(scene.__name__, self, page)
                if self.answers:
                    await page.route("**/api/*", s.play_back)
                s.start()
                await scene(s, self.lines[scene.__name__])
                s.finish()
                await context.close()
            await browser.close()

    def join(self):
        names = [s.__name__ for s in SCENES if (self.out / f"{s.__name__}.mp4").exists() and (s is not score or self.score)]
        (self.out / "list.txt").write_text("".join(f"file '{n}.mp4'\n" for n in names))
        rate = 24000
        track = np.zeros(0, np.float32)
        captions, offset = [], 0.0
        for name in names:
            data = json.loads((self.out / f"{name}.json").read_text())
            track = np.concatenate([track, np.zeros(round((offset + data["frames"] / FPS) * rate) - len(track), np.float32)])
            for start, text, seconds in data["clips"]:
                audio, _ = self.voice.speak(text)
                at = round((offset + start) * rate)
                track[at : at + len(audio)] += audio[: len(track) - at]
                captions.append((offset + start, offset + start + seconds, text.replace("V L", "VL")))
            offset += data["frames"] / FPS
        sf.write(self.out / "voice.wav", track, rate)
        stamp = lambda x: f"{int(x // 3600):02}:{int(x // 60) % 60:02}:{int(x) % 60:02},{round(x % 1 * 1000) % 1000:03}"
        (self.out / "demo.srt").write_text("".join(f"{i}\n{stamp(a)} --> {stamp(b)}\n{t}\n\n" for i, (a, b, t) in enumerate(captions, 1)))
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(self.out / "list.txt"), "-i", str(self.out / "voice.wav"),
                        "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-c:a", "aac", "-b:a", "160k",
                        "-movflags", "+faststart", str(self.out / "demo.mp4")], check=True)
        print(f"demo.mp4: {offset:.1f} s")
        if offset > 178:
            print("Too long: the contest allows three minutes")


def main():
    a = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    a.add_argument("--app", default="http://localhost:8080")
    a.add_argument("--site", help="the public address to show at the end")
    a.add_argument("--voice", type=Path, required=True)
    a.add_argument("--speaker", default="af_heart")
    a.add_argument("--speed", type=float, default=1.0)
    a.add_argument("--out", type=Path, default=ROOT / "film")
    a.add_argument("--answers", type=Path, help="play back the answers kept by record.js")
    a.add_argument("--results", type=Path, help="the accuracy results, results/latest.json unless given")
    a.add_argument("--chrome")
    a.add_argument("--only", nargs="*", help="film just these scenes, then join everything again")
    args = a.parse_args()
    film = Film(args)
    film.chrome = args.chrome
    asyncio.run(film.run(args.only))
    film.join()


if __name__ == "__main__":
    main()
