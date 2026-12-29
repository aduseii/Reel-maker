"""Reel Maker engine: encoder lookup, emoji, text layout and layers."""

__version__ = "1.25.0"

import os
import re
import sys
import tempfile

import base64
import json

from PySide6.QtCore import Qt, QUrl, QRectF, QPointF, QTimer, QProcess, Signal, QSettings, QByteArray, QBuffer, QIODevice
from PySide6.QtGui import (QImage, QPainter, QColor, QPen, QFont, QPainterPath,
                           QPixmap, QKeySequence, QShortcut, QFontMetricsF, QFontDatabase)
from PySide6.QtWidgets import (
    QApplication, QMainWindow, QWidget, QHBoxLayout, QVBoxLayout, QGridLayout,
    QFormLayout, QGroupBox, QPushButton, QRadioButton, QButtonGroup, QComboBox,
    QSpinBox, QDoubleSpinBox, QSlider, QCheckBox, QLabel, QListWidget,
    QListWidgetItem, QFileDialog, QColorDialog, QLineEdit, QProgressBar,
    QScrollArea, QMessageBox, QSizePolicy, QFrame, QToolButton, QPlainTextEdit,
    QFontComboBox, QStackedWidget)
from PySide6.QtMultimedia import QMediaPlayer, QAudioOutput, QVideoSink

# The Windows installer fetches FFmpeg (the video encoder) from the official
# imageio-ffmpeg package. If that didn't happen, the app downloads it once.
FFMPEG_WHEEL = ("https://files.pythonhosted.org/packages/2c/c6/fa760e12a2483469e2bf5058c5faff664acf66cadb4df2ad6205b016a73d/"
                "imageio_ffmpeg-0.6.0-py3-none-win_amd64.whl")
FFMPEG_SHA256 = "02fa47c83703c37df6bfe4896aab339013f62bf02c5ebf2dce6da56af04ffc0a"
APPDATA = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "ReelMaker")
LOCAL_FFMPEG = os.path.join(APPDATA, "ffmpeg", "ffmpeg.exe")


def find_ffmpeg():
    try:
        import imageio_ffmpeg
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and os.path.isfile(exe):
            return exe
    except Exception:
        pass
    if os.path.isfile(LOCAL_FFMPEG):
        return LOCAL_FFMPEG
    import shutil
    return shutil.which("ffmpeg")


# ---------------------------------------------------------------- updates
UPDATE_REPO = "aduseii/Reel-maker"
UPDATE_API = f"https://api.github.com/repos/{UPDATE_REPO}/releases/latest"


def version_tuple(v):
    nums = re.findall(r"\d+", v or "")
    return tuple(int(n) for n in nums[:4]) or (0,)


def check_for_update(timeout=15):
    """Ask GitHub for the newest release. Returns a dict when it is newer than
    this copy, None when this copy is up to date. Raises on network errors."""
    import urllib.request
    req = urllib.request.Request(UPDATE_API, headers={
        "Accept": "application/vnd.github+json", "User-Agent": f"ReelMaker/{__version__}"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        rel = json.loads(r.read().decode("utf-8"))
    latest = (rel.get("tag_name") or "").lstrip("vV")
    if version_tuple(latest) <= version_tuple(__version__):
        return None
    asset = next((a for a in rel.get("assets", []) if a.get("name", "").lower().endswith(".exe")), None)
    if not asset:
        return None
    digest = asset.get("digest") or ""
    return {"version": latest, "notes": (rel.get("body") or "").strip(), "url": asset["browser_download_url"],
            "size": int(asset.get("size") or 0), "name": asset["name"], "page": rel.get("html_url", ""),
            "sha256": digest.split(":", 1)[1].lower() if digest.startswith("sha256:") else ""}


def download_update(info, state):
    """Runs in a background thread. Saves the installer to state['path']."""
    import hashlib
    import urllib.request
    try:
        folder = os.path.join(APPDATA, "updates")
        os.makedirs(folder, exist_ok=True)
        dest = os.path.join(folder, info["name"])
        part = dest + ".part"
        h = hashlib.sha256()
        req = urllib.request.Request(info["url"], headers={"User-Agent": f"ReelMaker/{__version__}"})
        with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
            state["total"] = int(r.headers.get("Content-Length") or info.get("size") or 0)
            while not state.get("cancel"):
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
                h.update(chunk)
                state["done"] += len(chunk)
        if state.get("cancel"):
            os.remove(part)
            return
        if info.get("size") and os.path.getsize(part) != info["size"]:
            raise RuntimeError("The download was incomplete. Please try again.")
        if info.get("sha256") and h.hexdigest() != info["sha256"]:
            raise RuntimeError("The download didn't match the published file. Please try again.")
        os.replace(part, dest)
        state["path"] = dest
    except Exception as e:  # noqa
        state["error"] = str(e) or e.__class__.__name__
    finally:
        state["finished"] = True


def download_ffmpeg(state):
    """Runs in a background thread. Updates state['done'], state['total'], state['error']."""
    import hashlib
    import urllib.request
    import zipfile
    try:
        os.makedirs(os.path.dirname(LOCAL_FFMPEG), exist_ok=True)
        tmp = LOCAL_FFMPEG + ".download"
        h = hashlib.sha256()
        with urllib.request.urlopen(FFMPEG_WHEEL, timeout=60) as r, open(tmp, "wb") as f:
            state["total"] = int(r.headers.get("Content-Length") or 0)
            while True:
                chunk = r.read(1 << 16)
                if not chunk:
                    break
                f.write(chunk)
                h.update(chunk)
                state["done"] += len(chunk)
        if h.hexdigest() != FFMPEG_SHA256:
            raise RuntimeError("The download was damaged. Please try again.")
        with zipfile.ZipFile(tmp) as z:
            name = next(n for n in z.namelist() if n.startswith("imageio_ffmpeg/binaries/") and n.endswith(".exe"))
            with z.open(name) as src, open(LOCAL_FFMPEG + ".part", "wb") as dst:
                dst.write(src.read())
        os.replace(LOCAL_FFMPEG + ".part", LOCAL_FFMPEG)
        os.remove(tmp)
    except Exception as e:  # noqa
        state["error"] = str(e) or e.__class__.__name__
    finally:
        state["finished"] = True

W, H = 1080, 1920
ACCENT = QColor("#F2B31B")
TEMPLATE_DIR = os.path.join(APPDATA, "templates")
DEFAULT_FONT = "Inter Display"
EMOJI_FONTS = ["Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji"]

# Safe zones in pixels on a 1080x1920 frame: (top, bottom, left, right)
PRESETS = {
    "Level 1 — clear of all Instagram UI": (250, 450, 120, 120),
    "Level 2 — looser": (160, 340, 60, 60),
    "Profile grid crop (3:4)": (240, 240, 0, 0),
    "Full frame": (0, 0, 0, 0),
    "Custom": None,
}
VIDEO_EXT = "Videos (*.mp4 *.mov *.m4v *.mkv *.avi *.webm *.wmv)"
IMAGE_EXT = "Images (*.png *.svg *.jpg *.jpeg *.webp *.bmp *.gif)"
WEIGHTS = [("Regular", 400), ("Medium", 500), ("Semibold", 600), ("Bold", 700),
           ("Heavy", 800), ("Black", 900)]


def res_path(*parts):
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, *parts)


def fmt_time(sec):
    sec = max(0.0, sec)
    m = int(sec // 60)
    return f"{m}:{sec - m * 60:05.2f}"


# ---------------------------------------------------------------- emoji
def _is_joiner(cp):
    return (cp in (0x200D, 0xFE0F, 0xFE0E, 0x20E3) or 0x1F3FB <= cp <= 0x1F3FF
            or 0xE0020 <= cp <= 0xE007F or 0x0300 <= cp <= 0x036F)


def clusters(text):
    """Split text into user-perceived characters, keeping emoji sequences whole."""
    out = []
    i, n = 0, len(text)
    while i < n:
        j = i + 1
        cp = ord(text[i])
        if 0x1F1E6 <= cp <= 0x1F1FF and j < n and 0x1F1E6 <= ord(text[j]) <= 0x1F1FF:
            j += 1  # flag = two regional indicators
        else:
            while j < n:
                c = ord(text[j])
                if c == 0x200D and j + 1 < n:
                    j += 2
                elif _is_joiner(c):
                    j += 1
                else:
                    break
        out.append(text[i:j])
        i = j
    return out


def is_emoji(cl):
    cps = [ord(c) for c in cl]
    first = cps[0]
    if first >= 0x1F000 or 0xFE0F in cps or 0x20E3 in cps:
        return True
    return (0x2600 <= first <= 0x27BF or 0x2300 <= first <= 0x23FF or 0x2B00 <= first <= 0x2BFF
            or first in (0x3030, 0x303D, 0x3297, 0x3299, 0x2122, 0x2139, 0x24C2, 0x203C, 0x2049))


def emoji_key(cl):
    return "-".join(f"{ord(c):x}" for c in cl if ord(c) != 0xFE0F)


def _has_colour(img):
    for x in range(4, img.width(), 10):
        for y in range(4, img.height(), 10):
            c = img.pixelColor(x, y)
            if c.alpha() > 40 and max(c.red(), c.green(), c.blue()) - min(c.red(), c.green(), c.blue()) > 30:
                return True
    return False


def _fit_square(img, size=160, margin=6):
    """Trim the font's empty padding so the emoji fills its square like the built-in set."""
    w, h = img.width(), img.height()
    xs = [x for x in range(w) if any(img.pixelColor(x, y).alpha() > 8 for y in range(0, h, 2))]
    ys = [y for y in range(h) if any(img.pixelColor(x, y).alpha() > 8 for x in range(0, w, 2))]
    if not xs or not ys:
        return img
    crop = img.copy(xs[0], ys[0], xs[-1] - xs[0] + 1, ys[-1] - ys[0] + 1)
    inner = size - 2 * margin
    crop = crop.scaled(inner, inner, Qt.KeepAspectRatio, Qt.SmoothTransformation)
    out = QImage(size, size, QImage.Format_ARGB32_Premultiplied)
    out.fill(Qt.transparent)
    p = QPainter(out)
    p.drawImage((size - crop.width()) // 2, (size - crop.height()) // 2, crop)
    p.end()
    return out


class EmojiSet:
    """Optional folder of emoji images named by code point (e.g. 1f600.png,
    1f469-200d-1f4bb.png, emoji_u1f600.png). Without one, the system emoji font is used."""

    def __init__(self):
        self.folder = None
        self.index = {}
        self.cache = {}
        self.font_family = None   # an emoji font the user loaded; images are the fallback
        self.font_cache = {}

    def load_font(self, path):
        """Use a colour emoji font file (.ttf/.otf) the user supplies. Returns its family or None."""
        from PySide6.QtGui import QFontDatabase
        fid = QFontDatabase.addApplicationFont(path)
        fams = QFontDatabase.applicationFontFamilies(fid) if fid >= 0 else []
        self.font_family = fams[0] if fams else None
        self.font_cache = {}
        return self.font_family

    def clear_font(self):
        self.font_family = None
        self.font_cache = {}

    def font_image(self, cl):
        """Render one emoji from the user's font to a 160 px image (None if the font lacks it)."""
        key = emoji_key(cl)
        if key in self.font_cache:
            return self.font_cache[key]
        from PySide6.QtGui import QFontMetricsF
        f = QFont(self.font_family)
        f.setPixelSize(128)
        f.setStyleStrategy(QFont.NoFontMerging)
        img = None
        if QFontMetricsF(f).inFontUcs4(ord(cl[0])):
            img = QImage(160, 160, QImage.Format_ARGB32_Premultiplied)
            img.fill(Qt.transparent)
            p = QPainter(img)
            p.setRenderHint(QPainter.Antialiasing)
            p.setRenderHint(QPainter.TextAntialiasing)
            p.setRenderHint(QPainter.SmoothPixmapTransform)
            p.setFont(f)
            p.drawText(QRectF(0, 0, 160, 160), Qt.AlignCenter, cl)
            p.end()
            if not any(img.pixelColor(x, y).alpha() for x in range(4, 160, 8) for y in range(4, 160, 8)):
                img = None
            elif not _has_colour(img):
                img = None    # a plain black-and-white glyph means the font isn't a colour emoji font
            else:
                img = _fit_square(img)
        self.font_cache[key] = img
        return img

    def load(self, folder):
        index = {}
        for root, _dirs, files in os.walk(folder):
            for f in files:
                stem, ext = os.path.splitext(f)
                if ext.lower() not in (".png", ".webp"):
                    continue
                stem = stem.lower().replace("emoji_u", "").replace("_", "-")
                if not re.fullmatch(r"[0-9a-f]{2,6}(-[0-9a-f]{2,6})*", stem):
                    continue
                key = "-".join(p for p in stem.split("-") if p != "fe0f")
                index.setdefault(key, os.path.join(root, f))
        self.folder = folder if index else None
        self.index = index
        self.cache = {}
        return len(index)

    def clear(self):
        self.folder, self.index, self.cache = None, {}, {}

    def image(self, cl):
        if self.font_family:
            img = self.font_image(cl)
            if img is not None:
                return img
        if not self.index:
            return None
        key = emoji_key(cl)
        if key not in self.cache:
            path = self.index.get(key)
            if path is None:
                parts = key.split("-")
                path = self.index.get(parts[0]) if len(parts) > 1 and "200d" not in parts else None
            img = QImage(path) if path else None
            self.cache[key] = img if img is not None and not img.isNull() else None
        return self.cache[key]


EMOJI = EmojiSet()


# ---------------------------------------------------------------- layers
# ---------------------------------------------------------------- crisp image scaling
_HQ_CACHE = {}
SNAP_NATIVE = 0.02     # within 2% of the file's own size, draw it pixel for pixel (no resampling at all)

try:
    from PySide6.QtSvg import QSvgRenderer
except ImportError:                                   # pragma: no cover
    QSvgRenderer = None


def render_svg(renderer, w, h):
    img = QImage(max(1, int(w)), max(1, int(h)), QImage.Format_ARGB32_Premultiplied)
    img.fill(Qt.transparent)
    p = QPainter(img)
    p.setRenderHint(QPainter.Antialiasing)
    p.setRenderHint(QPainter.SmoothPixmapTransform)
    renderer.render(p, QRectF(0, 0, img.width(), img.height()))
    p.end()
    return img


def load_image_data(data, name=""):
    """(image, svg renderer or None) from a file's bytes. SVG logos stay vectors: they're redrawn
    at the exact size they're shown, so they're sharp at any size."""
    head = bytes(data[:4096]).lstrip()
    if QSvgRenderer and (name.lower().endswith((".svg", ".svgz")) or
                         (head.startswith((b"<svg", b"<?xml", b"<!--")) and b"<svg" in head)):
        r = QSvgRenderer(QByteArray(bytes(data)))
        if r.isValid():
            vb = r.viewBoxF()
            sw, sh = (vb.width(), vb.height()) if vb.isValid() and vb.width() > 0 and vb.height() > 0 \
                else (r.defaultSize().width(), r.defaultSize().height())
            ar = sw / max(1e-6, sh) if sw and sh else 1.0
            pw, ph = (1600, max(1, round(1600 / ar))) if ar >= 1 else (max(1, round(1600 * ar)), 1600)
            return render_svg(r, pw, ph), r
    img = QImage.fromData(QByteArray(bytes(data)))
    if img.isNull():
        return None, None
    return img.convertToFormat(QImage.Format_ARGB32_Premultiplied), None


def draw_image_hq(p, rect, img, svg=None):
    """Draw img into rect as sharply as possible:
    - SVG logos are redrawn from their vectors at the exact pixel size;
    - within 2% of the file's own size the file's pixels are copied 1:1 (no resampling);
    - otherwise it's resized once with an area-averaging filter (QPainter's own smooth scaling is
      bilinear and skips detail when shrinking, giving jagged edges);
    - and it's always placed on whole pixels, because drawing at a fraction of a pixel
      re-samples every pixel and softens edges."""
    t = p.worldTransform()
    if t.m12() or t.m21():                      # rotated/sheared: let Qt handle it
        p.drawImage(rect, img)
        return
    dev = t.mapRect(rect)
    tw, th = max(1, round(dev.width())), max(1, round(dev.height()))
    if svg is None and abs(tw - img.width()) <= max(1.0, img.width() * SNAP_NATIVE) \
            and abs(th - img.height()) <= max(1.0, img.height() * SNAP_NATIVE):
        tw, th, src = img.width(), img.height(), img
    else:
        key = (img.cacheKey(), tw, th, svg is not None)
        src = _HQ_CACHE.get(key)
        if src is None:
            src = render_svg(svg, tw, th) if svg is not None else \
                img.scaled(tw, th, Qt.IgnoreAspectRatio, Qt.SmoothTransformation)
            if len(_HQ_CACHE) > 600:
                _HQ_CACHE.clear()
            _HQ_CACHE[key] = src
    c = dev.center()
    p.save()
    p.resetTransform()
    p.drawImage(QPointF(round(c.x() - tw / 2), round(c.y() - th / 2)), src)
    p.restore()


def crisp_widths(img, max_w):
    """Widths at which a picture is sharpest: its own size, then exactly 1/2, 1/3, 1/4 … of it
    (whole-number shrinks average neat blocks of pixels). Largest first, only those up to max_w."""
    out = []
    for k in range(1, 41):
        if img.width() % k == 0 and img.height() % k == 0 or k == 1:
            w = img.width() / k
            if w <= max_w + 0.01 and w >= 30:
                out.append(w)
    return out


def color_hex(c):
    return c.name(QColor.HexArgb)


class ImageLayer:
    """A logo or photo. (x, y) is the centre."""
    kind = "image"

    def __init__(self, img, path, data=None, svg=None):
        self.img = img
        self.data = data          # the file exactly as added: templates keep it byte for byte
        self.svg = svg            # a vector logo: drawn from its shapes at any size
        self.name = os.path.basename(path)
        self.w = 240.0
        self.x = W / 2
        self.y = H / 2
        self.opacity = 1.0
        self.attach_gap = None    # set = sits this many px above the video and follows it
        self.caption_gap = None   # set = sits this many px above the caption and follows its length

    def move_to(self, left, top):
        self.x = left + self.w / 2
        self.y = top + self.h / 2

    def file_bytes(self):
        if self.data:
            return bytes(self.data)
        buf = QBuffer()
        buf.open(QIODevice.WriteOnly)
        self.img.save(buf, "PNG")
        return bytes(buf.data())

    def to_dict(self):
        # "png" holds the original file (PNG, JPEG, WebP or SVG), so a template never re-compresses it
        d = {"kind": "image", "name": self.name, "w": self.w, "x": self.x, "y": self.y,
             "opacity": self.opacity, "attach_gap": self.attach_gap, "caption_gap": self.caption_gap, "svg": self.svg is not None,
             "png": base64.b64encode(self.file_bytes()).decode()}
        if self.svg is not None:
            # a ready-drawn copy for apps that can't draw SVG (the iPhone app), 2x the size shown
            ar = self.img.height() / max(1, self.img.width())
            rw = int(min(2400, max(1200, self.w * 2)))
            buf = QBuffer()
            buf.open(QIODevice.WriteOnly)
            render_svg(self.svg, rw, max(1, round(rw * ar))).save(buf, "PNG")
            d["raster"] = base64.b64encode(bytes(buf.data())).decode()
        return d

    @classmethod
    def from_dict(cls, d):
        data = base64.b64decode(d["png"])
        name = d.get("name", "image.png")
        img, svg = load_image_data(data, name if d.get("svg") or name.lower().endswith(".svg") else "")
        if img is None:
            raise ValueError("unreadable image")
        o = cls(img, name, data, svg)
        o.w, o.x, o.y, o.opacity = d["w"], d["x"], d["y"], d.get("opacity", 1.0)
        o.attach_gap = d.get("attach_gap")
        o.caption_gap = d.get("caption_gap")
        return o

    @property
    def h(self):
        return self.w * self.img.height() / max(1, self.img.width())

    def rect(self):
        return QRectF(self.x - self.w / 2, self.y - self.h / 2, self.w, self.h)

    def label(self):
        return self.name

    def draw(self, p):
        p.save()
        p.setOpacity(self.opacity)
        draw_image_hq(p, self.rect(), self.img, self.svg)
        p.restore()


def caption_boxes(layers):
    """The caption box(es): text boxes ticked "Caption box", otherwise the first text box.
    X imports put the post's text there, and templates keep their place and style but not their words."""
    texts = [o for o in layers if getattr(o, "kind", None) == "text"]
    return [o for o in texts if getattr(o, "from_post", False)] or texts[:1]


def strip_caption_words(state):
    """A template keeps where the caption box is and how it looks, never the last reel's words."""
    texts = [d for d in state.get("layers", []) if d.get("kind") == "text"]
    for d in [d for d in texts if d.get("from_post")] or texts[:1]:
        d["text"] = ""
    return state


class TextLayer:
    """A fixed-width text box: the width never grows, long text wraps to new lines.
    (x, y) is the centre of the top edge, so extra lines grow downward."""
    kind = "text"
    FIELDS = ("text", "family", "weight", "italic", "size", "align", "style", "box_alpha", "radius", "pad",
              "spacing", "shadow", "opacity", "w", "x", "y", "attach_gap", "from_post", "fit_one_line")

    def __init__(self, text="Your text here"):
        self.text = text
        self.family = DEFAULT_FONT
        self.weight = 700
        self.italic = False
        self.size = 64
        self.color = QColor("#FFFFFF")   # its alpha is the text's own opacity (words and emoji)
        self.align = "center"
        self.style = "box"           # plain | box | highlight
        self.box_color = QColor("#000000")
        self.box_alpha = 0.55
        self.radius = 28
        self.pad = 30
        self.spacing = 1.18
        self.shadow = False
        self.opacity = 1.0
        self.attach_gap = None
        self.from_post = False       # filled with the post's text when importing from an X link
        self.fit_one_line = False    # one-line text gets a bigger size and a balanced spot above the video
        self.fit_base = None         # the box's own size while a bigger "one line" size is shown
        self.w = 760.0
        self.x = W / 2
        self.y = H / 2
        self._cache_key = None
        self._layout = None

    def label(self):
        t = " ".join(self.text.split())
        return t[:30] + "…" if len(t) > 30 else t or "Empty text"

    def move_to(self, left, top):
        self.x = left + self.w / 2
        self.y = top

    def base_size(self):
        """The size set for the box (not the bigger size a one-line fit may be showing)."""
        return self.fit_base or self.size

    def to_dict(self):
        d = {k: getattr(self, k) for k in self.FIELDS}
        d["size"] = self.base_size()
        d.update(kind="text", color=color_hex(self.color), box_color=color_hex(self.box_color))
        return d

    @classmethod
    def from_dict(cls, d):
        o = cls(d.get("text", ""))
        for k in cls.FIELDS:
            if k in d:
                setattr(o, k, d[k])
        o.color = QColor(d.get("color", "#FFFFFFFF"))
        o.box_color = QColor(d.get("box_color", "#FF000000"))
        o.italic = bool(o.italic)
        return o

    def font(self):
        f = QFont(self.family)
        f.setPixelSize(self.size)
        f.setWeight(QFont.Weight(self.weight))
        f.setItalic(bool(self.italic))
        f.setHintingPreference(QFont.PreferNoHinting)
        return f

    def emoji_font(self):
        f = QFont()
        f.setFamilies(EMOJI_FONTS)
        f.setPixelSize(int(self.size * 0.92))
        return f

    def inner_pad(self):
        return self.pad if self.style == "box" else (self.size * 0.32 if self.style == "highlight" else 0)

    # layout --------------------------------------------------------
    def layout(self):
        key = (self.text, self.family, self.weight, self.italic, self.size, self.w, self.style, self.pad,
               self.spacing, EMOJI.folder, EMOJI.font_family)
        if key == self._cache_key:
            return self._layout
        fm = QFontMetricsF(self.font())
        ew = self.size * 1.12
        maxw = max(20.0, self.w - 2 * self.inner_pad())
        space_w = fm.horizontalAdvance(" ")

        # tokens: ("nl",) ("sp", w) ("word", text, w) ("emoji", cluster, w)
        tokens, word = [], ""

        def flush():
            nonlocal word
            if word:
                tokens.append(("word", word, fm.horizontalAdvance(word)))
                word = ""
        for cl in clusters(self.text):
            if cl == "\n":
                flush()
                tokens.append(("nl",))
            elif cl in (" ", "\t"):
                flush()
                tokens.append(("sp", space_w))
            elif is_emoji(cl):
                flush()
                tokens.append(("emoji", cl, ew))
            else:
                word += cl
        flush()

        lines = [[]]
        x = 0.0

        def newline():
            nonlocal x
            while lines[-1] and lines[-1][-1][0] == "sp":
                lines[-1].pop()
            lines.append([])
            x = 0.0

        for t in tokens:
            if t[0] == "nl":
                newline()
                continue
            if t[0] == "sp":
                if x > 0:
                    lines[-1].append(t)
                    x += t[1]
                continue
            tw = t[-1]
            if x > 0 and x + tw > maxw:
                newline()
            if t[0] == "word" and tw > maxw:          # one very long word: break it
                chunk = ""
                for ch in clusters(t[1]):
                    if fm.horizontalAdvance(chunk + ch) > maxw and chunk:
                        lines[-1].append(("word", chunk, fm.horizontalAdvance(chunk)))
                        newline()
                        chunk = ""
                    chunk += ch
                t = ("word", chunk, fm.horizontalAdvance(chunk))
                tw = t[2]
            lines[-1].append(t)
            x += tw
        while lines[-1] and lines[-1][-1][0] == "sp":
            lines[-1].pop()

        widths = [sum(t[-1] for t in ln) for ln in lines]
        lh = self.size * self.spacing
        self._layout = (lines, widths, lh, fm.ascent(), fm.descent(), maxw)
        self._cache_key = key
        return self._layout

    @property
    def h(self):
        lines, _w, lh, *_ = self.layout()
        return len(lines) * lh + 2 * (self.pad if self.style == "box" else 0)

    def rect(self):
        return QRectF(self.x - self.w / 2, self.y, self.w, self.h)

    def draw(self, p):
        if not self.text.strip() and not getattr(self, "editing", False):
            return                             # no words yet (a template's caption box): nothing to show
        lines, widths, lh, asc, desc, maxw = self.layout()
        r = self.rect()
        ip = self.inner_pad()
        top = r.top() + (self.pad if self.style == "box" else 0)
        left = r.left() + ip
        p.save()
        p.setOpacity(self.opacity)
        p.setRenderHint(QPainter.Antialiasing)
        p.setRenderHint(QPainter.TextAntialiasing)
        p.setRenderHint(QPainter.SmoothPixmapTransform)
        bc = QColor(self.box_color)
        bc.setAlphaF(self.box_alpha)
        if self.style == "box":
            p.setPen(Qt.NoPen)
            p.setBrush(bc)
            p.drawRoundedRect(r, self.radius, self.radius)

        def line_x(i):
            if self.align == "left":
                return left
            if self.align == "right":
                return left + maxw - widths[i]
            return left + (maxw - widths[i]) / 2

        if self.style == "highlight":
            p.setPen(Qt.NoPen)
            p.setBrush(bc)
            hp = self.size * 0.32
            path = QPainterPath()
            for i, ln in enumerate(lines):
                if not ln:
                    continue
                lx = line_x(i)
                path.addRoundedRect(QRectF(lx - hp, top + i * lh - lh * 0.02, widths[i] + 2 * hp, lh * 1.04),
                                    min(self.radius, lh / 2), min(self.radius, lh / 2))
            p.drawPath(path.simplified())

        font, efont = self.font(), self.emoji_font()
        text_h = asc + desc
        if getattr(self, "editing", False):   # the on-canvas editor draws the words
            p.restore()
            return
        text_alpha = self.color.alphaF()       # the words' own opacity: the shadow and emoji fade with them
        passes = [(QColor(0, 0, 0, round(120 * text_alpha)), self.size * 0.05)] if self.shadow else []
        passes.append((self.color, 0))
        for color, off in passes:
            for i, ln in enumerate(lines):
                x = line_x(i)
                base = top + i * lh + (lh - text_h) / 2 + asc
                for t in ln:
                    if t[0] == "word":
                        p.setFont(font)
                        p.setPen(color)
                        p.drawText(QPointF(x + off, base + off), t[1])
                    elif t[0] == "emoji" and off == 0:
                        img = EMOJI.image(t[1])
                        es = self.size * 1.02
                        ey = top + i * lh + (lh - es) / 2
                        if img is not None:
                            p.setOpacity(self.opacity * text_alpha)
                            draw_image_hq(p, QRectF(x + (t[2] - es) / 2, ey, es, es), img)
                            p.setOpacity(self.opacity)
                        else:
                            p.setFont(efont)
                            p.setPen(color)
                            p.drawText(QRectF(x, top + i * lh, t[2], lh), Qt.AlignCenter, t[1])
                    x += t[-1]
        p.restore()


