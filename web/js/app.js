import { RW, RH, PRESETS, WEIGHTS, css, toInput, fromInput, layout, heightOf, rectOf, moveTo, drawLayers,
         drawBackground, drawVideo, drawText, roundRect, setOnAssetLoaded, textAlpha, withAlpha } from "./render.js";
import { exportReel } from "./export.js";
import * as store from "./store.js";
import * as cloud from "./cloud.js";
import * as X from "./ximport.js";
import * as IG from "./igcaption.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

// ---------------------------------------------------------------- state
// S is exactly a template (same keys as the Windows/iPhone apps). R is everything else.
const defaults = () => ({
  version: 1, name: "", background: { mode: "black", color: "#FF1F6F5C" }, preset: PRESETS[0][0],
  zone: [250, 450, 120, 120], video: { scale: 100, dx: 0, dy: 0, radius: 0 }, clamp: true, layers: [],
  cover: { title: "", title_size: 110, title_color: "#FFFFFFFF", title_y: 8, include_layers: false, zoom: 100, grid: true },
  export: { quality: 0, fps: 0, save_cover: false, cover_first: true, cover_embed: true },
});
let S = defaults();
const R = {
  sel: null, locked: false, showZone: true, tab: "layers", file: null, url: null, name: "",
  duration: 0, trimStart: 0, trimEnd: 0, playing: false, coverTime: 0, coverCX: 0.5, coverCY: 0.5,
  coverFrame: null, guideX: false,
};
let nextId = 1;
let IG_STATE = IG.newCaptionState();   // this reel's Instagram caption (Export tab)
let igShownTags = "";
const video = $("#src");
const view = $("#view");
const ctx = view.getContext("2d");
const overlay = document.createElement("canvas");
overlay.width = RW; overlay.height = RH;

const newText = (text = "Your text here") => ({
  kind: "text", text, family: "Inter Display", weight: 700, size: 64, color: "#FFFFFFFF", align: "center", style: "box",
  box_color: "#FF000000", box_alpha: 0.55, radius: 28, pad: 30, spacing: 1.18, shadow: false, italic: false, opacity: 1, w: 760,
  x: RW / 2, y: RH / 2, attach_gap: null, from_post: false, fit_one_line: false, _id: nextId++,
});
const selected = () => S.layers.find((l) => l._id === R.sel) || null;
const MOBILE = () => matchMedia("(max-width: 860px)").matches;
let toastTimer = null;
const status = (m) => {
  const el = $("#status");
  el.textContent = m;
  el.classList.add("show");                    // on phones it's a toast that fades away
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
};

// ---------------------------------------------------------------- images
const imgCache = new Map();
function mimeOf(b64, svg) {
  if (svg) return "image/svg+xml";
  if (b64.startsWith("/9j/")) return "image/jpeg";
  if (b64.startsWith("UklGR")) return "image/webp";
  if (b64.startsWith("R0lG")) return "image/gif";
  return "image/png";
}
function attachImage(l) {
  const key = l.png;
  if (imgCache.has(key)) { l._img = imgCache.get(key); return; }
  const img = new Image();
  img.onload = () => refresh(false);
  img.src = `data:${mimeOf(l.png, l.svg)};base64,${l.png}`;
  imgCache.set(key, img);
  l._img = img;
}

// ---------------------------------------------------------------- geometry
const zoneRect = () => {
  const [t, b, l, r] = S.zone;
  return { x: l, y: t, w: Math.max(10, RW - l - r), h: Math.max(10, RH - t - b) };
};
const aspect = () => (video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9);
function videoRect(ar = aspect()) {
  const z = zoneRect();
  const bw = Math.min(z.w, z.h * ar), k = S.video.scale / 100;
  const w = bw * k, h = (bw / ar) * k;
  return { x: z.x + z.w / 2 + S.video.dx - w / 2, y: z.y + z.h / 2 + S.video.dy - h / 2, w, h };
}
const baseSize = (l) => l._fitBase ?? l.size;
const unfit = (l) => { if (l._fitBase != null) { l.size = l._fitBase; l._fitBase = null; } };
function sitOnVideo(l, gap) { const r = rectOf(l); moveTo(l, r.x, videoRect().y - gap - r.h); }

/** One-line text: as big as fits (max 140 px, using up to 55% of the room above the video),
 *  a little closer to the video than to the top of the safe zone. */
function fitOneLiner(l) {
  const base = baseSize(l);
  unfit(l);
  const vr = videoRect(), z = zoneRect();
  const text = (l.text || "").trim();
  const space = vr.y - z.y;
  if (!text || text.includes("\n") || layout(l).lines.length !== 1 || space <= heightOf(l) + 28) return false;
  let best = base;
  for (let s = base + 2; s <= 140; s += 2) {
    const t = { ...l, size: s };
    if (layout(t).lines.length > 1 || heightOf(t) > space * 0.55) break;
    best = s;
  }
  if (best !== base) { l.size = best; l._fitBase = base; }
  const free = vr.y - z.y - heightOf(l);
  moveTo(l, l.x - l.w / 2, vr.y - Math.max(28, free * 0.38) - heightOf(l));
  return true;
}
/** "Follow caption": a logo's bottom edge a fixed gap above the top of the caption box, so it moves
 *  down for a short caption and up for a long one. Runs after the caption has its place. */
function sitAboveCaption(l, gap) {
  const caps = captionBoxes(S.layers).filter((c) => c !== l);
  if (!caps.length) return;
  const top = Math.min(...caps.map((c) => rectOf(c).y));
  const r = rectOf(l);
  moveTo(l, r.x, top - gap - r.h);
}
function place(l) {
  if (l.kind === "text" && l.fit_one_line) { if (!fitOneLiner(l)) sitOnVideo(l, l.attach_gap ?? 24); return; }
  if (l.attach_gap != null) sitOnVideo(l, l.attach_gap);
}
function clampLayer(l) {
  if (!S.clamp || R.locked) return;
  const z = zoneRect();
  if (l.w > z.w) l.w = z.w;
  const r = rectOf(l);
  moveTo(l, Math.min(Math.max(r.x, z.x), z.x + z.w - r.w), Math.min(Math.max(r.y, z.y), Math.max(z.y, z.y + z.h - r.h)));
}

// ---------------------------------------------------------------- drawing
function renderOverlay() {
  const o = overlay.getContext("2d");
  o.clearRect(0, 0, RW, RH);
  drawLayers(o, S.layers);
}

function coverCrop(sw, sh, cx = R.coverCX, cy = R.coverCY) {
  const h = Math.min(sh, (sw * 16) / 9) / (S.cover.zoom / 100), w = (h * 9) / 16;
  const x = Math.min(Math.max(cx, w / 2 / sw), 1 - w / 2 / sw), y = Math.min(Math.max(cy, h / 2 / sh), 1 - h / 2 / sh);
  return { x: x * sw - w / 2, y: y * sh - h / 2, w, h, cx: x, cy: y };
}
function drawCover(c) {
  c.fillStyle = "#000"; c.fillRect(0, 0, RW, RH);
  const f = R.coverFrame;
  if (f) {
    const cr = coverCrop(f.width, f.height);
    c.imageSmoothingQuality = "high";
    c.drawImage(f, cr.x, cr.y, cr.w, cr.h, 0, 0, RW, RH);
  }
  if (S.cover.include_layers) drawLayers(c, S.layers);
  const text = S.cover.title.trim();
  if (text) {
    const z = zoneRect();
    const t = { ...newText(text), style: "plain", shadow: true, weight: 900, size: S.cover.title_size,
                color: S.cover.title_color, w: z.w - 40, x: z.x + z.w / 2 };
    t.y = z.y + ((z.h - heightOf(t)) * S.cover.title_y) / 100;
    drawText(c, t);
  }
}
function coverCanvas() {
  const c = document.createElement("canvas");
  c.width = RW; c.height = RH;
  drawCover(c.getContext("2d"));
  return c;
}

function draw() {
  if (R.tab === "cover") { drawCover(ctx); return; }
  const ready = R.url && video.readyState >= 2;
  drawBackground(ctx, S, ready ? video : null, video.videoWidth, video.videoHeight);
  const vr = videoRect();
  if (ready) drawVideo(ctx, video, vr, S.video.radius);
  else {
    ctx.fillStyle = "rgba(255,255,255,0.07)"; ctx.fillRect(vr.x, vr.y, vr.w, vr.h);
    ctx.fillStyle = "#8A8C93"; ctx.font = '500 38px "Inter Display", sans-serif'; ctx.textAlign = "center";
    ctx.fillText("Your 16:9 video goes here", vr.x + vr.w / 2, vr.y + vr.h / 2 + 12); ctx.textAlign = "start";
  }
  ctx.drawImage(overlay, 0, 0);
  drawEmptyBoxes();
  if (R.showZone) {
    const z = zoneRect();
    ctx.save(); ctx.setLineDash([12, 10]); ctx.strokeStyle = "rgba(255,214,10,.7)"; ctx.lineWidth = 3;
    ctx.strokeRect(z.x, z.y, z.w, z.h); ctx.restore();
  }
  const s = selected();
  if (s) {
    const r = rectOf(s);
    ctx.save(); ctx.strokeStyle = "#FFA53A"; ctx.lineWidth = 4; ctx.strokeRect(r.x - 4, r.y - 4, r.w + 8, r.h + 8); ctx.restore();
  }
  if (R.guideX) { ctx.fillStyle = "#FF3D8B"; ctx.fillRect(RW / 2 - 1.5, 0, 3, RH); }
}

/** An empty text box (a template's caption box before you type) shows where the words will go.
 *  Preview only: the reel and the cover have nothing there. */
function drawEmptyBoxes() {
  const caps = captionBoxes(S.layers);
  for (const l of S.layers) {
    if (l.kind !== "text" || (l.text || "").trim() || l._editing) continue;
    const r = rectOf(l);
    ctx.save();
    ctx.fillStyle = "rgba(128,128,128,.16)"; ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([12, 9]); ctx.strokeStyle = "rgba(150,150,150,.85)"; ctx.lineWidth = 3; ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.fillStyle = "rgba(165,165,165,.95)"; ctx.font = `600 ${Math.max(22, Math.min(l.size, 44))}px "Inter Display", sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(caps.includes(l) ? "Caption: type it in Layers" : "Empty text", r.x + r.w / 2, r.y + r.h / 2, r.w - 20);
    ctx.restore();
  }
}

/** After any change: place attached layers, redraw, update the panel. */
function refresh(syncUI = true) {
  S.layers.forEach(place);
  S.layers.forEach((l) => { if (l.caption_gap != null) sitAboveCaption(l, l.caption_gap); });
  renderOverlay();
  draw();
  if (syncUI) syncPanel();
  renderIG();
}
setOnAssetLoaded(() => refresh(false));
document.fonts && document.fonts.ready.then(() => refresh(false));

// ---------------------------------------------------------------- history (undo / redo)
let history = [], future = [], histTimer = null;
const snapshot = () => JSON.stringify({ s: templateState(""), trim: [R.trimStart, R.trimEnd], sel: R.sel });
function resetHistory() { history = [snapshot()]; future = []; updateUndo(); }
function commit() {
  clearTimeout(histTimer);
  histTimer = setTimeout(() => {
    const s = snapshot();
    if (s !== history[history.length - 1]) { history.push(s); if (history.length > 150) history.shift(); future = []; }
    updateUndo();
  }, 250);
}
function updateUndo() { $("#undo").disabled = history.length < 2; $("#redo").disabled = !future.length; updateTemplateUI(); }

// ---------------------------------------------------------------- "Save changes" to the template in use
let tplSaved = null;            // the template as saved, to tell when it's been changed
function templateCompare() {
  const d = templateFile("");
  delete d.saved_at; delete d.name;
  for (const l of d.layers) if (l.attach_gap != null || l.fit_one_line || l.caption_gap != null) delete l.y;   // placed automatically
  return JSON.stringify(d);
}
const markTemplateSaved = () => { tplSaved = S.name ? templateCompare() : null; updateTemplateUI(); };
const templateDirty = () => !!S.name && tplSaved != null && templateCompare() !== tplSaved;
let toldDirty = false;
function updateTemplateUI() {
  const dirty = templateDirty();
  $("#tplName").textContent = S.name ? S.name + (dirty ? " •" : "") : "Templates";
  $("#tplBtn").title = dirty ? `You've changed “${S.name}”. Save changes to keep them, or Discard.` : "Templates";
  $("#tplChanges").hidden = !dirty;
  $("#tplDiscard").hidden = !dirty;
  $("#tplBar").hidden = !dirty;                 // phones show a bar under the top bar instead
  document.body.classList.toggle("tpl-dirty", dirty);
  $("#tplBarText").textContent = `“${S.name}” has unsaved changes`;
  if (dirty && !toldDirty && !MOBILE()) { toldDirty = true; status(`Changes to “${S.name}” aren't saved yet: Save changes (Ctrl+S) keeps them.`); }
  if (!dirty) toldDirty = false;
}
async function saveTemplateChanges() {
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  if (!S.name) { $("#tplSave").click(); return; }
  const d = templateFile(S.name);
  await store.put(store.fileName(d.name), JSON.stringify(d, null, 1));
  R.locked = true;
  markTemplateSaved();
  syncPanel();
  status(`Saved “${d.name}”. The layout is locked again.`);
  cloudSync(false);
}
async function discardTemplateChanges() {
  if (!S.name) return;
  const t = await store.get(store.fileName(S.name));
  if (t) { useTemplate(JSON.parse(t)); status(`Back to “${S.name}” as it was saved.`); }
}
function restore(snap) {
  const d = JSON.parse(snap);
  const locked = R.locked, name = S.name;
  applyState(d.s);
  R.locked = locked; S.name = name;          // undo changes the layout, not which template is in use
  if (R.duration) { R.trimStart = d.trim[0]; R.trimEnd = d.trim[1]; }
  R.sel = S.layers.find((l) => l._id === d.sel) ? d.sel : null;
  refresh();
}
function undo() { if (history.length < 2) return; future.push(history.pop()); restore(history[history.length - 1]); updateUndo(); status("Undone."); }
function redo() { if (!future.length) return; const s = future.pop(); history.push(s); restore(s); updateUndo(); status("Redone."); }

// ---------------------------------------------------------------- templates
function templateState(name) {
  const out = JSON.parse(JSON.stringify({ ...S, layers: [] }));
  out.name = name; out.saved_at = Date.now() / 1000;
  out.layers = S.layers.map((l) => {
    const d = {};
    for (const [k, v] of Object.entries(l)) if (!k.startsWith("_")) d[k] = v;
    if (l.kind === "text") d.size = baseSize(l);
    return d;
  });
  return out;
}
function applyState(d) {
  const base = defaults();
  S = { ...base, ...d, background: { ...base.background, ...(d.background || {}) }, video: { ...base.video, ...(d.video || {}) },
        cover: { ...base.cover, ...(d.cover || {}) }, export: { ...base.export, ...(d.export || {}) } };
  delete S.renamed_from;          // a note for syncing a rename, not part of the layout
  S.layers = (d.layers || []).map((l) => {
    const x = l.kind === "image" ? { ...l, _id: l._id || nextId++ } : { ...newText(""), ...l, _id: l._id || nextId++ };
    delete x.saved_at;
    if (x.kind === "image") attachImage(x);
    return x;
  });
  S.layers.forEach((l) => { if (l._id >= nextId) nextId = l._id + 1; });
}
/** The caption box(es): ticked "Caption box", otherwise the first text box. X imports fill it, and
 *  templates keep its place and style but not its words. */
function captionBoxes(layers) {
  const texts = layers.filter((l) => l.kind === "text");
  const ticked = texts.filter((l) => l.from_post);
  return ticked.length ? ticked : texts.slice(0, 1);
}
/** What a template file holds: the layout, with the caption box's words left out. */
function templateFile(name) {
  const d = templateState(name);
  captionBoxes(d.layers).forEach((l) => (l.text = ""));
  return d;
}
function useTemplate(json) {
  // the words already in your caption box come along (an X import, or the template updated elsewhere)
  const words = captionBoxes(S.layers).map((l) => l.text || "").find((t) => t.trim()) || "";
  applyState(json);
  captionBoxes(S.layers).forEach((l) => (l.text = words));
  R.sel = null; R.locked = true;
  localStorage.setItem("rm.lastTemplate", json.name || "");
  refresh();
  markTemplateSaved();
  commit();
  status(`Using “${json.name || "template"}”. Layout locked; you can still change the words.`);
}

// ---------------------------------------------------------------- video
const fmt = (t) => { t = Math.max(0, t); return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`; };
async function openVideo(file) {
  if (R.url) URL.revokeObjectURL(R.url);
  R.file = file; R.url = URL.createObjectURL(file); R.name = file.name;
  IG_STATE = IG.newCaptionState();          // a new reel starts a new Instagram caption
  $("#fileName").textContent = file.name;
  video.src = R.url;
  status("Loading the video…");
  await new Promise((res) => video.addEventListener("loadedmetadata", res, { once: true }));
  R.duration = video.duration; R.trimStart = 0; R.trimEnd = video.duration; R.coverTime = Math.min(0.5, video.duration);
  // iPhones only decode frames after a play: start muted and stop straight away
  video.muted = true;
  await video.play().catch(() => {});
  video.pause(); video.muted = false;
  video.currentTime = 0;
  await new Promise((res) => video.addEventListener("seeked", res, { once: true }));
  $("#play").disabled = false;
  status(`${video.videoWidth} × ${video.videoHeight} loaded. Trim it, then pick a cover and export.`);
  refresh();
  resetHistory();
  if (R.tab === "cover") { grabCover(); scanScenes(); }
  if (R.pendingPost) {
    const post = R.pendingPost; R.pendingPost = null;
    const note = fillCaption(post.caption);
    commit();
    showTab("cover");
    status(`Imported @${post.user}'s video. ${note}Pick a cover, then export.`);
  }
}

/** Put the post's text in the template's caption box (or the first text box, or a new one). */
function fillCaption(text) {
  if (!text) return "The post has no text, so the caption box wasn't changed. ";
  let targets = captionBoxes(S.layers);
  if (!targets.length) {
    const t = newText(text), z = zoneRect();
    Object.assign(t, { w: Math.max(200, z.w - 80), from_post: true, fit_one_line: true, attach_gap: 24, size: 48 });
    S.layers.push(t);
    targets = [t];
  }
  targets.forEach((t) => (t.text = text));
  R.sel = targets[0]._id;
  refresh();
  const z = zoneRect();
  if (targets.some((t) => { const r = rectOf(t); return r.y < z.y - 1 || r.y + r.h > z.y + z.h + 1; }))
    return "The caption is long and runs outside the safe zone; shorten it in Layers. ";
  return "";
}
function loop() {
  if (!R.playing) return;
  if (video.currentTime >= R.trimEnd - 0.03 || video.currentTime < R.trimStart - 0.25) video.currentTime = R.trimStart;
  draw();
  updateTransport();
  if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(loop); else requestAnimationFrame(loop);
}
function play() {
  if (!R.url) return;
  if (video.currentTime < R.trimStart || video.currentTime >= R.trimEnd - 0.05) video.currentTime = R.trimStart;
  video.play().then(() => { R.playing = true; setPlayIcon(); loop(); }).catch(() => {});
}
function pause() { video.pause(); R.playing = false; setPlayIcon(); draw(); }
const togglePlay = () => (R.playing ? pause() : play());
function setPlayIcon() { $("#playIcon").setAttribute("d", R.playing ? "M7 5h3v14H7zM14 5h3v14h-3z" : "M8 5v14l11-7z"); }
video.addEventListener("seeked", () => { if (!R.playing) draw(); updateTransport(); });
video.addEventListener("ended", () => { if (R.playing) { video.currentTime = R.trimStart; video.play(); } });

function updateTransport() {
  const d = R.duration || 1;
  const pct = (t) => `${(100 * t) / d}%`;
  $(".trim .sel").style.left = pct(R.trimStart);
  $(".trim .sel").style.width = pct(R.trimEnd - R.trimStart);
  $(".trim .hs").style.left = pct(R.trimStart);
  $(".trim .he").style.left = pct(R.trimEnd);
  $(".trim .ph").style.left = pct(video.currentTime || 0);
  $("#tNow").textContent = fmt((video.currentTime || 0) - R.trimStart);
  $("#tClip").textContent = "Clip " + fmt(R.trimEnd - R.trimStart);
}

// trim bar
(() => {
  const el = $("#trim");
  let mode = null, was = false;
  const tAt = (e) => { const b = el.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)) * R.duration; };
  el.addEventListener("pointerdown", (e) => {
    if (!R.duration) return;
    el.setPointerCapture(e.pointerId);
    const b = el.getBoundingClientRect(), x = e.clientX - b.left;
    const xs = (R.trimStart / R.duration) * b.width, xe = (R.trimEnd / R.duration) * b.width;
    mode = Math.abs(x - xs) < 22 ? "s" : Math.abs(x - xe) < 22 ? "e" : "seek";
    was = R.playing; if (was) pause();
    move(e);
  });
  const move = (e) => {
    if (!mode) return;
    const t = tAt(e);
    if (mode === "s") { R.trimStart = Math.min(t, R.trimEnd - 0.2); video.currentTime = R.trimStart; }
    else if (mode === "e") { R.trimEnd = Math.max(t, R.trimStart + 0.2); video.currentTime = R.trimEnd; }
    else if (R.tab === "cover") setCoverTime(t);
    else video.currentTime = t;
    updateTransport();
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", () => {
    if (mode === "s" || mode === "e") {
      video.currentTime = R.trimStart; R.coverTime = Math.min(Math.max(R.coverTime, R.trimStart), R.trimEnd); commit();
      if (R.tab === "cover") { grabCover(); scanScenes(); }
    }
    mode = null;
    if (was) play();
  });
})();

// ---------------------------------------------------------------- canvas: select, drag, cover framing
(() => {
  let drag = null;
  const pt = (e) => { const b = view.getBoundingClientRect(); return { x: ((e.clientX - b.left) / b.width) * RW, y: ((e.clientY - b.top) / b.height) * RH }; };
  const pts = new Map();
  let pinch = null;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  view.addEventListener("pointerdown", (e) => {
    view.setPointerCapture(e.pointerId);
    const p = pt(e);
    pts.set(e.pointerId, p);
    if (pts.size === 2) {                        // two fingers: pinch to resize the selected layer
      const l = selected();
      drag = null;
      pinch = l && !R.locked && R.tab !== "cover" ? { l, d: dist(), w: l.w, size: baseSize(l) } : null;
      return;
    }
    if (pts.size > 2) return;
    if (R.tab === "cover") { drag = { cover: true, p, cx: R.coverCX, cy: R.coverCY }; return; }
    const hit = [...S.layers].reverse().find((l) => { const r = rectOf(l); return p.x >= r.x - 12 && p.x <= r.x + r.w + 12 && p.y >= r.y - 12 && p.y <= r.y + r.h + 12; });
    R.sel = hit ? hit._id : null;
    drag = hit ? { id: hit._id, gx: p.x - hit.x, gy: p.y - hit.y } : null;
    if (hit) showTab("layers");
    refresh();
  });
  view.addEventListener("pointermove", (e) => {
    if (pts.has(e.pointerId)) pts.set(e.pointerId, pt(e));
    if (pinch && pts.size === 2) {
      const k = dist() / Math.max(1, pinch.d), l = pinch.l;
      if (l.kind === "text") {
        const v = Math.round(Math.min(260, Math.max(16, pinch.size * k)));
        if (l._fitBase != null) l._fitBase = v; else l.size = v;
      } else {
        const cx = l.x, cy = l.y;
        l.w = Math.min(RW, Math.max(30, pinch.w * k)); l.x = cx; l.y = cy;
      }
      refresh(false);
      return;
    }
    if (!drag) return;
    const p = pt(e);
    if (drag.cover) {
      const f = R.coverFrame; if (!f) return;
      const cr = coverCrop(f.width, f.height, drag.cx, drag.cy);
      const c = coverCrop(f.width, f.height, drag.cx - ((p.x - drag.p.x) * cr.w) / RW / f.width, drag.cy - ((p.y - drag.p.y) * cr.h) / RH / f.height);
      R.coverCX = c.cx; R.coverCY = c.cy; draw(); return;
    }
    const l = S.layers.find((x) => x._id === drag.id);
    if (!l || R.locked) return;
    let nx = p.x - drag.gx; const ny = p.y - drag.gy;
    R.guideX = Math.abs(nx - RW / 2) < 10; if (R.guideX) nx = RW / 2;
    l.x = nx;
    const held = l.attach_gap != null || l.fit_one_line || l.caption_gap != null;
    if (!(held && Math.abs(ny - l.y) < 12)) {        // small wobble keeps an attached layer in place
      if (held) { l.attach_gap = null; l.fit_one_line = false; l.caption_gap = null; unfit(l); }
      l.y = ny;
      clampLayer(l);
    }
    refresh(false);
  });
  const end = (e) => {
    pts.delete(e.pointerId);
    if (pinch) { if (pts.size < 2) { pinch = null; refresh(); commit(); } return; }
    if (drag) { R.guideX = false; refresh(); commit(); }
    drag = null;
  };
  view.addEventListener("pointerup", end);
  view.addEventListener("pointercancel", end);
  view.addEventListener("dblclick", () => { if (selected()?.kind === "text") { showTab("layers"); $("#words").focus(); } });
})();

// ---------------------------------------------------------------- panels
function showTab(t) {
  R.tab = t;
  $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  ["frame", "layers", "cover", "export"].forEach((n) => ($(`#p-${n}`).hidden = n !== t));
  if (t === "cover") { if (R.playing) pause(); grabCover(); scanScenes(); }
  draw();
}
$$(".tabs button").forEach((b) => b.addEventListener("click", () => {
  // on phones, tapping the open tab again tucks the settings away for a bigger preview
  if (MOBILE() && b.dataset.tab === R.tab) document.body.classList.toggle("sheet-closed");
  else { document.body.classList.remove("sheet-closed"); showTab(b.dataset.tab); }
}));
$("#grabber").addEventListener("click", () => document.body.classList.toggle("sheet-closed"));

/** Show the frame at R.coverTime. Safe to call on every slider or timeline move: while a seek is
 *  running, later calls only note the newest time, and the last one always wins. */
let grabbing = false, grabAgain = false;
async function grabCover() {
  if (!R.url) return;
  if (grabbing) { grabAgain = true; return; }
  grabbing = true;
  do {
    grabAgain = false;
    const t = R.coverTime;
    if (Math.abs(video.currentTime - t) > 0.001) {
      const seeked = new Promise((r) => video.addEventListener("seeked", r, { once: true }));
      video.currentTime = t;
      await seeked;
    }
    const c = R.coverFrame && R.coverFrame.width === video.videoWidth ? R.coverFrame : document.createElement("canvas");
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext("2d").drawImage(video, 0, 0);
    R.coverFrame = c;
  } while (grabAgain);
  grabbing = false;
  syncCoverUI();
  draw();
}
function setCoverTime(t) {
  R.coverTime = Math.min(Math.max(t, R.trimStart), R.trimEnd);
  syncCoverUI();
  grabCover();
}
function syncCoverUI() {
  const ct = $("#coverTime");
  ct.min = R.trimStart; ct.max = Math.max(R.trimStart + 0.01, R.trimEnd);
  ct.value = R.coverTime;
  $("#coverAt").textContent = R.url ? fmt(R.coverTime - R.trimStart) : "";
  // the scene that holds the cover moment is outlined, and scrolled into view when it changes
  let on = null;
  for (const b of $("#scenes").children) if (b.dataset.t !== undefined && Number(b.dataset.start) <= R.coverTime + 0.001) on = b;
  for (const b of $("#scenes").children) {
    const yes = b === on;
    if (yes && !b.classList.contains("on")) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    b.classList.toggle("on", yes);
    if (b.dataset.t !== undefined) b.setAttribute("aria-selected", String(yes));
  }
}

// ---------------------------------------------------------------- cover: scene strip
// A second, hidden video steps through the clip so the editor's own video isn't disturbed. Each
// sampled frame is shrunk to 32 × 18 and compared with the one before: a big change is a cut, and
// starts a new scene. A long shot without cuts still gets a new tile every few seconds.
const scan = { key: "", token: 0 };
const scanVideo = document.createElement("video");
scanVideo.muted = true; scanVideo.playsInline = true; scanVideo.preload = "auto";
async function scanScenes() {
  const key = `${R.url}|${R.trimStart.toFixed(2)}|${R.trimEnd.toFixed(2)}`;
  if (!R.url || key === scan.key) return;
  scan.key = key;
  const token = ++scan.token, alive = () => token === scan.token && R.url;
  const strip = $("#scenes"), note = $("#scenesNote");
  strip.replaceChildren(...Array.from({ length: 6 }, () => Object.assign(document.createElement("div"), { className: "ph" })));
  note.textContent = "Finding scenes…";
  const seekTo = (t) => new Promise((res) => {
    const done = () => { clearTimeout(to); scanVideo.removeEventListener("seeked", done); res(); };
    const to = setTimeout(done, 3000);
    scanVideo.addEventListener("seeked", done);
    scanVideo.currentTime = t;
  });
  if (scanVideo.src !== R.url) {
    scanVideo.src = R.url;
    await new Promise((res) => { scanVideo.addEventListener("loadeddata", res, { once: true }); scanVideo.addEventListener("error", res, { once: true }); });
    await scanVideo.play().catch(() => {});        // iPhones only decode frames after a play
    scanVideo.pause();
  }
  if (!alive()) return;
  const a = R.trimStart, b = R.trimEnd, len = b - a;
  const step = Math.max(0.5, len / 160), every = Math.max(4, len / 40);
  const small = document.createElement("canvas"); small.width = 32; small.height = 18;
  const sx = small.getContext("2d", { willReadFrequently: true });
  const thumbW = 232, thumbH = Math.round((thumbW * (scanVideo.videoHeight || 9)) / (scanVideo.videoWidth || 16));
  const thumb = document.createElement("canvas"); thumb.width = thumbW; thumb.height = thumbH;
  const tx = thumb.getContext("2d");
  let prev = null, lastTile = a, first = true, count = 0, pending = null;
  const addTile = (start, at) => {
    if (first) { strip.replaceChildren(); first = false; }
    const btn = document.createElement("button");
    btn.type = "button"; btn.setAttribute("role", "option");
    btn.dataset.start = start; btn.dataset.t = at;
    btn.title = `Use the frame at ${fmt(at - a)}`;
    const img = new Image(); img.alt = ""; img.src = thumb.toDataURL("image/jpeg", 0.7);
    const lab = document.createElement("span"); lab.textContent = fmt(at - a);
    btn.append(img, lab);
    btn.addEventListener("click", () => setCoverTime(Number(btn.dataset.t)));
    strip.appendChild(btn); count++;
    syncCoverUI();
  };
  for (let t = a; t <= b - 0.05; t += step) {
    await seekTo(t);
    if (!alive()) return;
    note.textContent = `Finding scenes… ${Math.round((100 * (t - a)) / len)}%`;
    sx.drawImage(scanVideo, 0, 0, 32, 18);
    const px = sx.getImageData(0, 0, 32, 18).data;
    let diff = 0;
    if (prev) { for (let i = 0; i < px.length; i += 4) diff += Math.abs(px[i] - prev[i]) + Math.abs(px[i + 1] - prev[i + 1]) + Math.abs(px[i + 2] - prev[i + 2]); diff /= 576 * 3; }
    prev = px;
    const grab = () => tx.drawImage(scanVideo, 0, 0, thumbW, thumbH);
    // a scene's tile shows a frame a moment after the cut, so it isn't caught mid-transition
    if (pending !== null) { grab(); addTile(pending, t); lastTile = pending; pending = null; }
    else if (!count) { grab(); addTile(a, t); lastTile = a; }
    else if (diff > 28) pending = t;
    else if (t - lastTile >= every) { grab(); addTile(t, t); lastTile = t; }
  }
  if (pending !== null) { tx.drawImage(scanVideo, 0, 0, thumbW, thumbH); addTile(pending, pending); }
  if (alive()) note.textContent = count === 1 ? "1 scene" : `${count} scenes`;
}

// generic sliders: data-k = "video.scale" | "cover.zoom" | "l.size" …
function getK(k) {
  const [a, b] = k.split(".");
  if (a === "l") { const l = selected(); return l ? (b === "size" ? baseSize(l) : b === "text_alpha" ? textAlpha(l) : l[b]) : 0; }
  return S[a][b];
}
function setK(k, v) {
  const [a, b] = k.split(".");
  if (a === "l") {
    const l = selected(); if (!l) return;
    if (b === "size" && l._fitBase != null) l._fitBase = v;
    else if (b === "text_alpha") l.color = withAlpha(l.color, v);
    else l[b] = v;
  } else S[a][b] = v;
}
$$(".slider").forEach((el) => {
  const scale = Number(el.dataset.scale || 1);
  el.innerHTML = `<div class="lab"><span>${el.dataset.label}</span><span class="v"></span></div>
    <input type="range" min="${el.dataset.min}" max="${el.dataset.max}" step="${el.dataset.step || 1}">`;
  const input = el.querySelector("input");
  el._sync = () => { const v = getK(el.dataset.k) * scale; input.value = v; el.querySelector(".v").textContent = Math.round(v) + (el.dataset.suffix || ""); };
  input.addEventListener("input", () => {
    setK(el.dataset.k, Number(input.value) / scale);
    el.querySelector(".v").textContent = Math.round(input.value) + (el.dataset.suffix || "");
    refresh(false);
  });
  input.addEventListener("change", commit);
});

function seg(id, get, set) {
  const el = $(id);
  el.addEventListener("click", (e) => { const b = e.target.closest("button"); if (!b) return; set(b.dataset.v); refresh(); commit(); });
  el._sync = () => el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", String(get()) === b.dataset.v));
  return el;
}
const segs = [
  seg("#bgSeg", () => S.background.mode, (v) => (S.background.mode = v)),
  seg("#alignSeg", () => selected()?.align, (v) => { if (selected()) selected().align = v; }),
  seg("#styleSeg", () => selected()?.style, (v) => { if (selected()) selected().style = v; }),
  seg("#qualSeg", () => S.export.quality, (v) => (S.export.quality = Number(v))),
  seg("#fpsSeg", () => S.export.fps, (v) => (S.export.fps = Number(v))),
];

function bindCheck(id, get, set) {
  const el = $(id);
  el.addEventListener("change", () => { set(el.checked); refresh(); commit(); });
  el._sync = () => (el.checked = !!get());
  return el;
}
const checks = [
  bindCheck("#showZone", () => R.showZone, (v) => (R.showZone = v)),
  bindCheck("#clamp", () => S.clamp, (v) => (S.clamp = v)),
  bindCheck("#shadow", () => selected()?.shadow, (v) => (selected().shadow = v)),
  bindCheck("#italic", () => selected()?.italic, (v) => (selected().italic = v)),
  bindCheck("#tSit", () => selected()?.attach_gap != null, (v) => (selected().attach_gap = v ? 24 : null)),
  bindCheck("#iSit", () => selected()?.attach_gap != null, (v) => { const l = selected(); l.attach_gap = v ? 24 : null; if (v) l.caption_gap = null; }),
  bindCheck("#iFollow", () => selected()?.caption_gap != null, (v) => {
    const l = selected(); l.caption_gap = v ? 40 : null;
    if (v) { l.attach_gap = null; status("The logo now sits just above the caption and moves with it. Drag it to detach."); }
  }),
  bindCheck("#tFit", () => selected()?.fit_one_line, (v) => { const l = selected(); l.fit_one_line = v; if (!v) unfit(l); }),
  bindCheck("#tPost", () => selected()?.from_post, (v) => (selected().from_post = v)),
  bindCheck("#coverLayers", () => S.cover.include_layers, (v) => (S.cover.include_layers = v)),
  bindCheck("#coverFirst", () => S.export.cover_first, (v) => (S.export.cover_first = v)),
];

function bindColor(id, get, set) {
  const el = $(id);
  el.addEventListener("input", () => { set(fromInput(el.value)); refresh(false); });
  el.addEventListener("change", commit);
  el._sync = () => (el.value = toInput(get()));
  return el;
}
const colors = [
  bindColor("#bgColor", () => S.background.color, (v) => { S.background.color = v; S.background.mode = "custom"; }),
  bindColor("#tColor", () => selected()?.color, (v) => (selected().color = withAlpha(v, textAlpha(selected())))),
  bindColor("#boxColor", () => selected()?.box_color, (v) => (selected().box_color = v)),
  bindColor("#titleColor", () => S.cover.title_color, (v) => (S.cover.title_color = v)),
];

// presets and custom zone
$("#preset").innerHTML = PRESETS.map(([n]) => `<option>${n}</option>`).join("");
$("#preset").addEventListener("change", (e) => {
  S.preset = e.target.value;
  const z = PRESETS.find((p) => p[0] === S.preset)[1];
  if (z) S.zone = [...z];
  refresh(); commit();
});
$("#zoneCustom").innerHTML = ["Top", "Bottom", "Left", "Right"].map((n, i) =>
  `<label class="slider"><div class="lab"><span>${n}</span><span class="v"></span></div><input type="range" min="0" max="900" step="5" data-i="${i}"></label>`).join("");
$$("#zoneCustom input").forEach((inp) => {
  inp.addEventListener("input", () => { S.zone[inp.dataset.i] = Number(inp.value); refresh(false); syncZone(); });
  inp.addEventListener("change", commit);
});
function syncZone() { $$("#zoneCustom input").forEach((inp) => { inp.value = S.zone[inp.dataset.i]; inp.parentElement.querySelector(".v").textContent = S.zone[inp.dataset.i] + " px"; }); }

$("#weight").innerHTML = WEIGHTS.map(([w, n]) => `<option value="${w}">${n}</option>`).join("");
$("#weight").addEventListener("change", (e) => { const l = selected(); if (l) { l.weight = Number(e.target.value); refresh(); commit(); } });
$("#words").addEventListener("input", (e) => { const l = selected(); if (l) { l.text = e.target.value; refresh(false); renderList(); commit(); } });
$("#resetVideo").addEventListener("click", () => { Object.assign(S.video, { scale: 100, dx: 0, dy: 0 }); refresh(); commit(); });
$("#coverTitle").addEventListener("input", (e) => { S.cover.title = e.target.value; $("#titleCtl").hidden = !S.cover.title; draw(); commit(); });
$("#coverTime").addEventListener("input", (e) => setCoverTime(Number(e.target.value)));
$("#saveCover").addEventListener("click", () => {
  coverCanvas().toBlob((b) => saveBlob(b, (R.name.replace(/\.[^.]+$/, "") || "reel") + "_cover.png"), "image/png");
});
$("#unlockBtn").addEventListener("click", () => { R.locked = false; syncPanel(); });
$("#lock").addEventListener("click", () => { R.locked = !R.locked; syncPanel(); status(R.locked ? "Layout locked." : "Layout unlocked."); });

function renderList() {
  const ul = $("#layerList");
  ul.innerHTML = "";
  [...S.layers].reverse().forEach((l) => {
    const li = document.createElement("li");
    li.className = l._id === R.sel ? "on" : "";
    const label = l.kind === "image" ? l.name || "image" : (l.text || "").replace(/\s+/g, " ").trim().slice(0, 40) || "Empty text";
    li.innerHTML = `<span>${l.kind === "image" ? "🖼" : "T"}</span><span class="t"></span>${l.from_post ? '<span class="tag">Caption</span>' : ""}`;
    li.querySelector(".t").textContent = label;
    li.addEventListener("click", () => { R.sel = l._id; refresh(); });
    ul.appendChild(li);
  });
  $("#layersEmpty").hidden = S.layers.length > 0;
}

function syncPanel() {
  const l = selected();
  $("#textCtl").hidden = !(l && l.kind === "text");
  $("#imgCtl").hidden = !(l && l.kind === "image");
  if (l && l.kind === "text" && document.activeElement !== $("#words")) $("#words").value = l.text;
  if (l && l.kind === "text") $("#weight").value = String([400, 500, 600, 700, 800, 900].reduce((a, b) => (Math.abs(b - l.weight) < Math.abs(a - l.weight) ? b : a)));
  if (l && l.kind === "image") {
    const img = l._img, px = img?.naturalWidth || 0;
    $("#imgNote").textContent = l.svg ? "Vector logo (SVG): drawn sharp at any size."
      : px && l.w > px * 1.1 ? `This picture is only ${px} px wide but is shown ${Math.round(l.w)} px wide, so it will look soft. Use a bigger file.`
      : px && Math.abs(l.w / px - 1) <= 0.02 ? `Pixel-perfect: shown at its own size (${px} px).` : "";
    $("#crispBtn").hidden = !!l.svg;
    $("#followGap").hidden = l.caption_gap == null;
  }
  $$(".slider[data-k]").forEach((el) => el._sync && el._sync());
  [...segs, ...checks, ...colors].forEach((x) => x._sync());
  $("#preset").value = S.preset;
  $("#zoneCustom").hidden = S.preset !== "Custom";
  syncZone();
  $("#bgColorRow").hidden = S.background.mode !== "custom";
  $("#coverTitle").value = S.cover.title;
  $("#titleCtl").hidden = !S.cover.title;
  syncCoverUI();
  // locked: the layout can't change, the words can
  $("#lockedNote").hidden = !R.locked;
  $("#lock").classList.toggle("on", R.locked);
  $("#lockShackle").setAttribute("d", R.locked ? "M8 11V7a4 4 0 0 1 8 0v4" : "M8 11V7a4 4 0 0 1 7.5-2");
  for (const sel of ["#p-frame", "#textCtl .styleCtl", "#imgCtl", "#p-layers .toolbar"]) {
    const el = $(sel);
    el.style.opacity = R.locked ? 0.45 : "";
    el.style.pointerEvents = R.locked ? "none" : "";
  }
  renderList();
  updateTransport();
}

// ---------------------------------------------------------------- layers: add / remove / order
$("#addText").addEventListener("click", () => {
  const t = newText(), z = zoneRect();
  t.w = Math.min(760, z.w - 40);
  moveTo(t, z.x + z.w / 2 - t.w / 2, z.y + 40);
  t.attach_gap = 24;
  S.layers.push(t); R.sel = t._id;
  refresh(); commit();
  if (!MOBILE()) { $("#words").focus(); $("#words").select(); }   // on phones, don't throw the keyboard up
});
$("#addImage").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  const b64 = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.readAsDataURL(f); });
  const svg = f.type === "image/svg+xml" || /\.svg$/i.test(f.name);
  const l = { kind: "image", name: f.name, png: b64, svg, w: 240, x: RW / 2, y: RH / 2, opacity: 1, attach_gap: null, caption_gap: null, _id: nextId++ };
  attachImage(l);
  await new Promise((res) => { if (l._img.complete && l._img.naturalWidth) res(); else { l._img.addEventListener("load", res, { once: true }); l._img.addEventListener("error", res, { once: true }); } });
  if (!l._img.naturalWidth) { status("Couldn't read that picture."); return; }
  const z = zoneRect();
  l.w = svg ? z.w * 0.3 : Math.min(z.w * 0.3, l._img.naturalWidth);
  moveTo(l, z.x + z.w - l.w, z.y);
  S.layers.push(l); R.sel = l._id;
  refresh(); commit();
});
$("#layerDel").addEventListener("click", () => { if (R.locked) return; S.layers = S.layers.filter((l) => l._id !== R.sel); R.sel = null; refresh(); commit(); });
const reorder = (by) => {
  const i = S.layers.findIndex((l) => l._id === R.sel), j = i + by;
  if (i < 0 || j < 0 || j >= S.layers.length || R.locked) return;
  [S.layers[i], S.layers[j]] = [S.layers[j], S.layers[i]];
  refresh(); commit();
};
$("#layerUp").addEventListener("click", () => reorder(1));
$("#layerDown").addEventListener("click", () => reorder(-1));
$("#crispBtn").addEventListener("click", () => {
  const l = selected(); if (!l || !l._img) return;
  const px = l._img.naturalWidth, z = zoneRect();
  const opts = Array.from({ length: 40 }, (_, k) => px / (k + 1)).filter((w) => w <= z.w + 0.01 && w >= 30);
  if (!opts.length) return;
  l.w = opts.reduce((a, b) => (Math.abs(b - l.w) < Math.abs(a - l.w) ? b : a));
  refresh(); commit();
  status(`Now ${Math.round(l.w)} px wide: the sharpest size near what you had.`);
});

// ---------------------------------------------------------------- files in
$("#openVideo").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openVideo(f); });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = [...(e.dataTransfer?.files || [])][0];
  if (f && f.type.startsWith("video/")) openVideo(f);
});
$("#play").addEventListener("click", togglePlay);
$("#undo").addEventListener("click", undo);
$("#redo").addEventListener("click", redo);
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {      // save the template (not the web page)
    e.preventDefault();
    if (e.shiftKey) $("#tplSave").click(); else saveTemplateChanges();
    return;
  }
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "");
  if (typing) return;
  if (e.code === "Space") { e.preventDefault(); if (!e.repeat) togglePlay(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
  else if ((e.key === "Delete" || e.key === "Backspace") && R.sel && !R.locked) { $("#layerDel").click(); }
});

// ---------------------------------------------------------------- templates dialog
const tplDialog = $("#tplDialog");
async function renderTemplates() {
  const list = await store.all();
  const ul = $("#tplList");
  ul.innerHTML = list.length ? "" : '<li class="muted">No templates yet. Save one, import a file, or connect GitHub to bring yours over.</li>';
  for (const t of list) {
    const li = document.createElement("li");
    li.innerHTML = `<b></b><button type="button" class="btn">Use</button><button type="button" class="icon rename" title="Rename"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="m13.5 6.5 4 4"/></svg></button><button type="button" class="icon danger" title="Delete"><svg viewBox="0 0 24 24"><path d="M4 7h16M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>`;
    li.querySelector("b").textContent = t.json.name || t.file.replace(/\.json$/, "");
    const use = () => { useTemplate(t.json); tplDialog.close(); };
    li.querySelector("b").addEventListener("click", use);
    li.querySelector(".btn").addEventListener("click", use);
    li.querySelector(".rename").addEventListener("click", () => renameTemplate(t));
    li.querySelector(".danger").addEventListener("click", async () => {
      if (!confirm(`Delete the template “${t.json.name || t.file}”${cloud.token() ? " here and in your GitHub cloud" : ""}?`)) return;
      await store.del(t.file);
      if (cloud.token()) await cloud.remove(t.file).catch((e) => status(e.message));
      renderTemplates();
    });
    ul.appendChild(li);
  }
  const on = !!cloud.token();
  $("#cloudSetup").hidden = on; $("#cloudOn").hidden = !on;
  $("#cloudInfo").textContent = on
    ? `Connected${localStorage.getItem("rm.gh.login") ? " as " + localStorage.getItem("rm.gh.login") : ""}. Templates sync with your PC and iPhone through a secret gist.`
    : "Connect the same GitHub account as on your PC to use your templates here.";
}
async function renameTemplate(t) {
  const old = t.json.name || t.file.replace(/\.json$/, "");
  const input = prompt("New name for the template", old);
  const name = input && input.trim();
  if (!name || name === old) return;
  const file = store.fileName(name);
  if (file !== t.file && (await store.get(file)) != null) {
    alert(`There's already a template called “${name}”. Pick another name, or delete that one first.`);
    return;
  }
  // renamed_from lets your other devices that are using it switch to the new name when they sync
  const d = { ...t.json, name, renamed_from: old, saved_at: Date.now() / 1000 };
  await store.put(file, JSON.stringify(d, null, 1));
  if (file !== t.file) {
    await store.del(t.file);
    if (cloud.token()) await cloud.remove(t.file).catch((e) => status(e.message));
  }
  if (S.name === old) {             // keep using it under its new name; unsaved edits stay on screen
    S.name = name;
    localStorage.setItem("rm.lastTemplate", name);
    updateTemplateUI();
  }
  renderTemplates();
  status(`Renamed “${old}” to “${name}”.`);
  cloudSync(false);
}
$("#tokenLink").href = cloud.TOKEN_URL;
$("#tplBtn").addEventListener("click", () => { renderTemplates(); tplDialog.showModal(); });
$("#tplChanges").addEventListener("click", saveTemplateChanges);
$("#tplBarSave").addEventListener("click", saveTemplateChanges);
$("#tplBarDiscard").addEventListener("click", discardTemplateChanges);
$("#tplDiscard").addEventListener("click", discardTemplateChanges);
$("#tplSave").addEventListener("click", async () => {
  const name = prompt("Template name", S.name || $("#tplName").textContent.replace(/^Templates$/, ""));
  if (!name) return;
  const d = templateFile(name.trim());
  S.name = d.name;
  await store.put(store.fileName(d.name), JSON.stringify(d, null, 1));
  R.locked = true;
  localStorage.setItem("rm.lastTemplate", d.name);
  markTemplateSaved();
  syncPanel(); renderTemplates();
  status(`Saved “${d.name}”.`);
  cloudSync(false);
});
$("#tplImport").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = "";
  if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    j.name = j.name || f.name.replace(/\.json$/i, "");
    await store.put(store.fileName(j.name), JSON.stringify(j, null, 1));
    renderTemplates(); status(`Added “${j.name}”.`);
  } catch { status("That file isn't a Reel Maker template."); }
});
$("#tplDownload").addEventListener("click", () => {
  const name = S.name || "template";
  saveBlob(new Blob([JSON.stringify(templateFile(name), null, 1)], { type: "application/json" }), store.fileName(name));
});
$("#tokenSave").addEventListener("click", async () => {
  const t = $("#tokenInput").value.trim(); if (!t) return;
  cloud.setToken(t);
  try {
    localStorage.setItem("rm.gh.login", await cloud.whoami());
    $("#tokenInput").value = "";
    status((await cloud.sync()).message);
  } catch (e) { cloud.setToken(""); status(e.message); alert(e.message); }
  renderTemplates();
});
$("#cloudSync").addEventListener("click", async () => {
  status("Syncing…");
  await cloudSync(false);
  renderTemplates();
});
/** Sync with GitHub. Runs when the site opens, when you come back to it and after every save, so
 *  templates saved on your PC or iPhone are here before you start. */
let lastSync = 0;
async function cloudSync(loud = false) {
  if (!cloud.token()) return;
  lastSync = Date.now();
  try {
    const res = await cloud.sync();
    if (loud || res.downloaded.length) status(res.message);
    // the template in use was changed on another device: reload it (your caption's words stay)
    if (R.locked && S.name && res.downloaded.includes(store.fileName(S.name))) {
      const t = await store.get(store.fileName(S.name));
      if (t) { useTemplate(JSON.parse(t)); status(`“${S.name}” was updated on another device and reloaded.`); }
    } else if (S.name && res.removed.includes(store.fileName(S.name))) {
      // the template in use was renamed or deleted on another device: follow a rename, otherwise let go of it
      const old = S.name;
      const moved = (await store.all()).find((t) => res.downloaded.includes(t.file) && t.json.renamed_from === old);
      if (moved && R.locked) { useTemplate(moved.json); status(`“${old}” was renamed to “${moved.json.name}” on another device.`); }
      else if (moved) { S.name = moved.json.name; localStorage.setItem("rm.lastTemplate", S.name); updateTemplateUI(); }
      else { S.name = ""; R.locked = false; localStorage.setItem("rm.lastTemplate", ""); markTemplateSaved(); syncPanel(); status(`“${old}” was deleted on another device.`); }
    }
    if (tplDialog.open) renderTemplates();
  } catch (e) { status("Template sync failed: " + e.message); }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - lastSync > 20000) cloudSync();
});
$("#cloudOff").addEventListener("click", () => { cloud.setToken(""); localStorage.removeItem("rm.gh.login"); renderTemplates(); });

// ---------------------------------------------------------------- export
function saveBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const exDialog = $("#exportDialog");
let exSignal = null, exResult = null;
async function doExport() {
  if (!R.url) { status("Open a video first."); return; }
  pause();
  exSignal = { cancel: false };
  $("#exTitle").textContent = "Exporting…";
  $("#exRun").hidden = false; $("#exDone").hidden = true;
  $("#exProg").value = 0; $("#exMsg").textContent = "Getting ready…";
  exDialog.showModal();
  const t0 = performance.now();
  try {
    const res = await exportReel({
      url: R.url, file: R.file, S, trimStart: R.trimStart, trimEnd: R.trimEnd, videoRect, overlay,
      cover: S.export.cover_first ? coverCanvas() : null, fps: S.export.fps === 1 ? 60 : 30, quality: S.export.quality,
      signal: exSignal,
      onProgress: (f) => { $("#exProg").value = f; $("#exMsg").textContent = `${Math.round(f * 100)}% · keep this tab open and in front`; },
    });
    const name = `${R.name.replace(/\.[^.]+$/, "") || "reel"}_reel.${res.ext}`;
    exResult = new File([res.blob], name, { type: res.blob.type });
    const url = URL.createObjectURL(res.blob);
    $("#exVideo").src = url;
    $("#exDownload").href = url; $("#exDownload").download = name;
    $("#exTitle").textContent = "Your reel is ready";
    $("#exRun").hidden = true; $("#exDone").hidden = false;
    const canShare = navigator.canShare && navigator.canShare({ files: [exResult] });
    $("#exShare").hidden = !canShare;
    $("#exHint").textContent = (canShare ? "“Save or share…” lets you save it to Photos or send it straight to Instagram. " : "")
      + `${(res.blob.size / 1048576).toFixed(1)} MB${res.ext === "webm" ? " (WebM: this browser can't make MP4s; Chrome, Edge or Safari can)" : ""} · made in ${Math.round((performance.now() - t0) / 1000)} s`;
    status("Reel exported.");
  } catch (e) {
    exDialog.close();
    status(e.message || "The export failed.");
    if (!exSignal.cancel) alert(e.message || "The export failed.");
  }
}
$("#exportBtn").addEventListener("click", doExport);
$("#exportBtn2").addEventListener("click", doExport);
$("#exCancel").addEventListener("click", () => { exSignal.cancel = true; });
$("#exClose").addEventListener("click", () => exDialog.close());
$("#exShare").addEventListener("click", () => { navigator.share({ files: [exResult] }).catch(() => {}); });

// ---------------------------------------------------------------- Instagram caption (as in Instagram Studio)
function igHeadline() { return captionBoxes(S.layers).map((l) => l.text || "").find((t) => t.trim()) || ""; }
function igRemembering() { return /remember/i.test(S.name || ""); }
function igView() { return IG.captionView(IG_STATE, igHeadline(), igRemembering()); }
function renderIG() {
  const v = igView();
  const text = $("#igText");
  if (text.value !== v.caption && document.activeElement !== text) text.value = v.caption;
  $("#igMatch").hidden = !IG_STATE.edited;
  const show = $("#igShow");
  if (show.value !== v.show && document.activeElement !== show) show.value = v.show;
  const src = $("#igSource");
  if (src.value !== v.source && document.activeElement !== src) src.value = v.source;
  const key = JSON.stringify([v.all, v.active]);
  if (key !== igShownTags) {
    igShownTags = key;
    const box = $("#igChips");
    box.replaceChildren(...v.all.map((tag) => {
      const on = v.active.includes(tag);
      const b = document.createElement("button");
      b.type = "button"; b.textContent = tag;
      b.setAttribute("aria-pressed", String(on));
      b.title = on ? "Tap to leave out" : "Tap to include";
      b.addEventListener("click", () => { IG.toggleTag(IG_STATE, tag); renderIG(); });
      return b;
    }));
  }
  $("#igTagsLabel").textContent = `Hashtags · ${v.active.length}${v.active.length > 10 ? " (Instagram works best with 10 or fewer)" : ""}`;
  $("#igPreview").textContent = v.final || "Your caption appears here.";
  $("#igCopy").disabled = !v.final;
  $("#exCopyCaption").hidden = !v.final;
}
$("#igText").addEventListener("input", (e) => { IG_STATE.edited = true; IG_STATE.caption = e.target.value; renderIG(); });
$("#igMatch").addEventListener("click", () => { IG_STATE.edited = false; IG_STATE.caption = ""; renderIG(); });
$("#igShow").addEventListener("input", (e) => { IG_STATE.show = e.target.value; renderIG(); });
$("#igSource").addEventListener("input", (e) => { IG_STATE.source = e.target.value; renderIG(); });
$("#igNewTag").addEventListener("input", (e) => { $("#igAddBtn").disabled = !e.target.value.trim(); });
$("#igAdd").addEventListener("submit", (e) => {
  e.preventDefault();
  const inp = $("#igNewTag");
  if (inp.value.trim() && !IG.addTag(IG_STATE, inp.value, igHeadline(), igRemembering())) status("That hashtag can't be used.");
  inp.value = ""; $("#igAddBtn").disabled = true;
  renderIG();
});
async function copyIGCaption(btn) {
  const text = igView().final;
  if (!text) return;
  try { await navigator.clipboard.writeText(text); }
  catch {
    const area = document.createElement("textarea");
    area.value = text; document.body.append(area); area.select();
    document.execCommand("copy"); area.remove();
  }
  const was = btn.textContent;
  btn.textContent = "Copied ✓";
  setTimeout(() => (btn.textContent = was), 2000);
  status("Instagram caption copied.");
}
$("#igCopy").addEventListener("click", (e) => copyIGCaption(e.currentTarget));
$("#exCopyCaption").addEventListener("click", (e) => copyIGCaption(e.currentTarget));
renderIG();

// ---------------------------------------------------------------- X import
const xDialog = $("#xDialog");
let xBusy = false;
function openX(link = "") {
  $("#xLink").value = link; $("#xMsg").textContent = ""; $("#xChoose").hidden = true; $("#xProg").hidden = true;
  $("#xGo").disabled = false;
  if (!xDialog.open) xDialog.showModal();
  if (link) importX();
}
async function importX() {
  if (xBusy) return;
  const link = $("#xLink").value.trim();
  if (!X.findPost(link)) { $("#xMsg").textContent = "That doesn't look like a link to an X post."; return; }
  xBusy = true; $("#xGo").disabled = true; $("#xMsg").textContent = "Getting the post…"; $("#xChoose").hidden = true;
  try {
    const post = await X.getPost(link);
    if (post.videos.length > 1 && !post.index) {
      $("#xMsg").textContent = `This post has ${post.videos.length} videos. Which one?`;
      const box = $("#xChoose"); box.innerHTML = ""; box.hidden = false;
      post.videos.forEach((u, i) => {
        const b = document.createElement("button"); b.className = "btn"; b.textContent = `Video ${i + 1}`;
        b.addEventListener("click", () => fetchX(post, i)); box.appendChild(b);
      });
      xBusy = false;
      return;
    }
    await fetchX(post, Math.min(post.videos.length, post.index || 1) - 1);
  } catch (e) {
    $("#xMsg").textContent = e.message; xBusy = false; $("#xGo").disabled = false;
  }
}
async function fetchX(post, i) {
  xBusy = true; $("#xChoose").hidden = true; $("#xProg").hidden = false; $("#xProg").value = 0;
  $("#xMsg").textContent = "Downloading the video…";
  try {
    const name = `${post.user}_${post.id}${post.videos.length > 1 ? "_" + (i + 1) : ""}`;
    const file = await X.download(post.videos[i], name, (f) => ($("#xProg").value = f));
    xDialog.close();
    R.pendingPost = post;
    await openVideo(file);
  } catch (e) {
    $("#xMsg").textContent = e.message; $("#xGo").disabled = false;
  } finally { xBusy = false; $("#xProg").hidden = true; }
}
$("#xBtn").addEventListener("click", () => openX());
$("#xClose").addEventListener("click", () => xDialog.close());
$("#xGo").addEventListener("click", importX);
$("#xLink").addEventListener("keydown", (e) => { if (e.key === "Enter") importX(); });
$("#xPaste").addEventListener("click", async () => {
  try { $("#xLink").value = await navigator.clipboard.readText(); importX(); }
  catch { $("#xMsg").textContent = "Press and hold in the box, then tap Paste."; $("#xLink").focus(); }
});
// paste an X link anywhere (not into a text box) to import it
document.addEventListener("paste", (e) => {
  if (/INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) return;
  const t = e.clipboardData?.getData("text") || "";
  if (X.findPost(t)) { e.preventDefault(); openX(t); }
});

// ---------------------------------------------------------------- start
syncPanel();
refresh();
resetHistory();
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
(async () => {   // pick up where you left off: the last template used, then bring in your other devices' changes
  const last = localStorage.getItem("rm.lastTemplate");
  const t = last && (await store.all()).find((x) => x.json.name === last);
  if (t) { useTemplate(t.json); resetHistory(); }
  cloudSync();
})();
