'use strict';
const $ = id => document.getElementById(id);
const V = $('video'), S = $('source'), O = $('output');
const sc = S.getContext('2d');
const oc = O.getContext('2d');
const scratch = document.createElement('canvas');
const sx = scratch.getContext('2d', { willReadFrequently: true });
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, u) => a + (b - a) * u;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fmt = t => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

let url = '', outUrl = '', outFile = null;
let model = null, modelPromise = null;
let boxes = [], anchors = [], samples = [], raw = [], crops = [];
let busy = false, canceled = false, playing = '', manual = false;
let ratio = '9:16', mode = 'follow', raf = 0, seekToken = 0;
let audioCtx = null, mediaSource = null, speaker = null;
let W = 0, H = 0, D = 0;

const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';

function say(s) { $('status').textContent = s; }
function timeUI() {
  $('seek').value = V.currentTime || 0;
  $('time').textContent = fmt(V.currentTime || 0);
}
function lockUI() {
  $('file').disabled = busy;
  ['seek', 'detect', 'playOriginal', 'manual', 'clearAnchors', 'height', 'frequency', 'quality', 'audio', 'maskOthers', 'maskStrength'].forEach(id => $(id).disabled = busy);
  ['space', 'smooth'].forEach(id => $(id).disabled = busy);
  document.querySelectorAll('.segments button').forEach(b => b.disabled = busy);
  $('analyze').disabled = busy || !anchors.length;
  $('manualTrack').disabled = busy || !anchors.length;
  $('preview').disabled = busy || !crops.length;
  $('export').disabled = busy || !crops.length;
  $('cancel').hidden = !busy;
  $('progress').hidden = !busy;
}
function begin(s) { busy = true; canceled = false; stopPlay(); $('progress').value = 0; lockUI(); say(s); }
function end() { busy = false; lockUI(); }
function stopPlay() {
  V.pause();
  playing = '';
  cancelAnimationFrame(raf);
  $('playOriginal').textContent = '播放原片';
  $('preview').textContent = '播放预览';
  if (speaker) speaker.gain.value = 1;
}
function setProgress(v, s) { $('progress').value = clamp(v, 0, 1); if (s) say(s); }

async function seek(t) {
  t = clamp(t, 0, Math.max(0, D - .035));
  if (Math.abs(V.currentTime - t) < .008 && V.readyState >= 2) return;
  await new Promise((resolve, reject) => {
    let timer;
    const clean = () => { clearTimeout(timer); V.removeEventListener('seeked', ok); V.removeEventListener('error', bad); };
    const ok = () => { clean(); resolve(); };
    const bad = () => { clean(); reject(new Error('视频定位失败，请尝试 MP4 文件')); };
    V.addEventListener('seeked', ok, { once: true });
    V.addEventListener('error', bad, { once: true });
    timer = setTimeout(() => { clean(); reject(new Error('视频定位超时')); }, 6000);
    V.currentTime = t;
  });
}

function resizeSource() {
  let f = Math.min(1, 960 / Math.max(W, H));
  S.width = Math.round(W * f);
  S.height = Math.round(H * f);
  let g = Math.min(1, 640 / Math.max(W, H));
  scratch.width = Math.round(W * g);
  scratch.height = Math.round(H * g);
}
function bbox(b) { return [b.x - b.w / 2, b.y - b.h / 2, b.w, b.h]; }
function sourceFrame() {
  if (!W || V.readyState < 2) return;
  sc.drawImage(V, 0, 0, S.width, S.height);
  let a = anchors.find(a => Math.abs(a.t - V.currentTime) < .065);
  for (let i = 0; i < boxes.length; i++) {
    let b = boxes[i], [x, y, w, h] = bbox(b), sel = a && Math.hypot(a.b.x - b.x, a.b.y - b.y) < .04;
    sc.strokeStyle = sel ? '#c7b6ff' : '#ffffffad';
    sc.lineWidth = sel ? 3 : 1.5;
    sc.strokeRect(x * S.width, y * S.height, w * S.width, h * S.height);
    sc.fillStyle = sel ? '#c7b6ff' : '#fff';
    sc.font = 'bold 14px sans-serif';
    sc.fillText(String(i + 1), x * S.width + 3, y * S.height + 15);
  }
  if (a) {
    sc.strokeStyle = '#c7b6ff';
    sc.lineWidth = 3;
    const [x, y, w, h] = bbox(a.b);
    sc.strokeRect(x * S.width, y * S.height, w * S.width, h * S.height);
    sc.fillStyle = '#c7b6ff';
    sc.beginPath();
    sc.arc(a.b.x * S.width, a.b.y * S.height, 4, 0, 7);
    sc.fill();
  }
  if (crops.length) {
    const c = at(crops, V.currentTime);
    sc.strokeStyle = '#c7b6ff';
    sc.setLineDash([7, 5]);
    sc.lineWidth = 2;
    sc.strokeRect((c.x - c.w / 2) / W * S.width, (c.y - c.h / 2) / H * S.height, c.w / W * S.width, c.h / H * S.height);
    sc.setLineDash([]);
  }
}
function updateAnchors() {
  $('anchorInfo').textContent = anchors.length ? `已锁定 ${anchors.length} 个时间点。${anchors.some(a => a.manual) ? '含手动关键帧。' : ''} 可继续添加纠偏点。` : '尚未锁定人物';
  $('anchorList').replaceChildren();
  for (let a of anchors) {
    let b = document.createElement('button');
    b.textContent = `${fmt(a.t)} ${a.manual ? '手动' : 'AI'} · ×`;
    b.title = '删除此关键帧';
    b.onclick = () => {
      if (busy) return;
      anchors = anchors.filter(x => x !== a);
      invalidate();
      updateAnchors();
      sourceFrame();
    };
    $('anchorList').append(b);
  }
  lockUI();
}
function invalidate() {
  raw = [];
  crops = [];
  $('previewInfo').textContent = '锁定点有变化，请重新生成追踪轨迹。';
  lockUI();
}
function addAnchor(b, isManual) {
  let t = V.currentTime;
  anchors = anchors.filter(a => Math.abs(a.t - t) > .13);
  anchors.push({ t, b: { ...b }, manual: isManual });
  anchors.sort((a, b) => a.t - b.t);
  invalidate();
  updateAnchors();
  sourceFrame();
  $('sourceHint').textContent = '已锁定 · 可继续添加纠偏点';
  say('已锁定目标。点击 AI 自动追踪，或仅用手动关键帧。');
}

async function loadModel() {
  if (model) return model;
  if (modelPromise) return modelPromise;
  $('modelState').textContent = '下载模型中…';
  modelPromise = (async () => {
    let { FilesetResolver, PoseLandmarker } = await import(CDN + '/vision_bundle.mjs');
    const vision = await FilesetResolver.forVisionTasks(CDN + '/wasm');
    let opts = {
      baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' },
      runningMode: 'IMAGE',
      numPoses: 8,
      minPoseDetectionConfidence: .35,
      minPosePresenceConfidence: .35,
      minTrackingConfidence: .35
    };
    try { model = await PoseLandmarker.createFromOptions(vision, opts); }
    catch (e) {
      opts.baseOptions.delegate = 'CPU';
      model = await PoseLandmarker.createFromOptions(vision, opts);
    }
    $('modelState').textContent = 'AI 就绪';
    return model;
  })().catch(e => {
    $('modelState').textContent = 'AI 加载失败';
    modelPromise = null;
    throw e;
  });
  return modelPromise;
}

function histogram(lm, b) {
  let sw = scratch.width, sh = scratch.height;
  const part = (p, q, r, z) => {
    let x0 = clamp(Math.floor(p * sw), 0, sw - 1), y0 = clamp(Math.floor(q * sh), 0, sh - 1);
    let x1 = clamp(Math.ceil(r * sw), x0 + 1, sw), y1 = clamp(Math.ceil(z * sh), y0 + 1, sh);
    let pixels = sx.getImageData(x0, y0, x1 - x0, y1 - y0).data, hist = Array(64).fill(0), n = 0;
    for (let i = 0; i < pixels.length; i += 16) {
      let bin = (pixels[i] >> 6) * 16 + (pixels[i + 1] >> 6) * 4 + (pixels[i + 2] >> 6);
      hist[bin]++;
      n++;
    }
    return hist.map(x => x / Math.max(1, n));
  };
  let a = lm[11], c = lm[12], d = lm[23], e = lm[24];
  let cx = (a.x + c.x + d.x + e.x) / 4;
  let tw = Math.max(.02, Math.abs(a.x - c.x) * .65, Math.abs(d.x - e.x) * .65);
  let top = (a.y + c.y) / 2, bot = (d.y + e.y) / 2;
  if (bot < top + .02) return part(b.x - b.w * .2, b.y - b.h * .25, b.x + b.w * .2, b.y + b.h * .2);
  return part(cx - tw, top + (bot - top) * .16, cx + tw, bot - (bot - top) * .12);
}
function detectFrame() {
  sx.drawImage(V, 0, 0, scratch.width, scratch.height);
  const result = model.detect(scratch);
  let found = [];
  for (let lm of result.landmarks || []) {
    let points = lm.filter(p => (p.visibility ?? 1) > .35 && Number.isFinite(p.x) && Number.isFinite(p.y));
    if (points.length < 8) continue;
    let minX = clamp(Math.min(...points.map(p => p.x)), 0, 1), maxX = clamp(Math.max(...points.map(p => p.x)), 0, 1);
    let minY = clamp(Math.min(...points.map(p => p.y)), 0, 1), maxY = clamp(Math.max(...points.map(p => p.y)), 0, 1);
    let h = maxY - minY, w = maxX - minX;
    if (h < .06 || w < .015) continue;
    let b = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, w: Math.min(1, w * 1.09 + .02), h: Math.min(1, h * 1.12 + .025), hist: null };
    try { b.hist = histogram(lm, b); } catch { }
    found.push(b);
  }
  return found;
}
const hd = (a, b) => a && b ? a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / 2 : .25;
function distance(a, b) { return Math.hypot((a.x - b.x) * W / H, a.y - b.y); }
function choose(list, prev, ref, vel) {
  let pred = { x: prev.x + vel.x, y: prev.y + vel.y };
  let scored = list.map(b => ({
    b,
    c: distance(b, pred) * 2.6 + Math.abs(Math.log(Math.max(.04, b.h) / Math.max(.04, prev.h))) * .32 + hd(b.hist, ref.hist) * .75 + hd(b.hist, prev.hist) * .3
  })).sort((a, b) => a.c - b.c);
  if (!scored.length || scored[0].c > 1.13 || distance(scored[0].b, pred) > .48) return null;
  return scored[0].b;
}
function at(arr, t) {
  if (!arr.length) return null;
  if (t <= arr[0].t) return arr[0];
  if (t >= arr.at(-1).t) return arr.at(-1);
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    let mid = (lo + hi) >> 1;
    if (arr[mid].t <= t) lo = mid; else hi = mid;
  }
  let a = arr[lo], b = arr[hi], u = (t - a.t) / Math.max(.0001, b.t - a.t);
  let c = { t };
  for (let k of ['x', 'y', 'w', 'h']) c[k] = lerp(a[k], b[k], u);
  return c;
}
function nearestSample(t) {
  if (!samples.length) return null;
  let best = samples[0], bestD = Math.abs(samples[0].t - t);
  for (let i = 1; i < samples.length; i++) {
    let d = Math.abs(samples[i].t - t);
    if (d < bestD) { best = samples[i]; bestD = d; }
  }
  return best;
}
function associate() {
  let track = Array(samples.length), misses = 0;
  let indices = anchors.map(a => samples.reduce((best, s, i) => Math.abs(s.t - a.t) < Math.abs(samples[best].t - a.t) ? i : best, 0));
  for (let j = 0; j < anchors.length; j++) {
    let a = anchors[j], i = indices[j];
    let left = j === 0 ? 0 : Math.floor((indices[j - 1] + i) / 2) + 1;
    let right = j === anchors.length - 1 ? samples.length - 1 : Math.floor((i + indices[j + 1]) / 2);
    let start = { ...a.b };
    if (!start.hist) {
      let close = samples[i].b.reduce((best, b) => !best || distance(b, start) < distance(best, start) ? b : best, null);
      if (close && distance(close, start) < .2) start.hist = close.hist;
    }
    track[i] = { t: samples[i].t, ...start };
    for (let dir of [-1, 1]) {
      let prev = start, vel = { x: 0, y: 0 };
      for (let k = i + dir; k >= left && k <= right; k += dir) {
        let b = choose(samples[k].b, prev, start, vel);
        if (b) {
          vel = { x: lerp(vel.x, b.x - prev.x, .55), y: lerp(vel.y, b.y - prev.y, .55) };
          prev = b;
          track[k] = { t: samples[k].t, ...b };
        } else {
          misses++;
          vel = { x: vel.x * .4, y: vel.y * .4 };
          track[k] = null;
        }
      }
    }
  }
  let good = track.filter(Boolean);
  if (!good.length) throw Error('没有可用追踪结果');
  return { points: samples.map((s, i) => track[i] || at(good, s.t)), misses };
}
function manualPoints() {
  let arr = anchors.map(a => ({ t: a.t, ...a.b }));
  return [{ ...arr[0], t: 0 }, ...arr, { ...arr.at(-1), t: D }].filter((a, i, r) => i === 0 || a.t > r[i - 1].t + .0001);
}

function smoothSeries(points, key, tau) {
  let a = points.map(p => p[key]), b = a.slice();
  for (let i = 1; i < a.length; i++) {
    let alpha = 1 - Math.exp(-(points[i].t - points[i - 1].t) / tau);
    a[i] = lerp(a[i - 1], a[i], alpha);
  }
  for (let i = b.length - 2; i >= 0; i--) {
    let alpha = 1 - Math.exp(-(points[i + 1].t - points[i].t) / tau);
    b[i] = lerp(b[i + 1], b[i], alpha);
  }
  points.forEach((p, i) => p[key] = (a[i] + b[i]) / 2);
}
function movingAverage(points, key, radius = 2) {
  let src = points.map(p => p[key]);
  for (let i = 0; i < points.length; i++) {
    let sum = 0, w = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(points.length - 1, i + radius); j++) {
      let weight = radius + 1 - Math.abs(j - i);
      sum += src[j] * weight;
      w += weight;
    }
    points[i][key] = sum / w;
  }
}
function computeCrops() {
  if (!raw.length) return;
  let [rw, rh] = ratio.split(':').map(Number), r = rw / rh;
  let maxH = Math.min(H, W / r), padding = 1 + Number($('space').value) / 100;
  let strength = Number($('smooth').value) / 100;
  let minFollow = mode === 'follow' ? maxH * .84 : mode === 'dynamic' ? maxH * .72 : maxH * .56;
  let arr = raw.map((p, i) => {
    let prev = raw[Math.max(0, i - 1)], next = raw[Math.min(raw.length - 1, i + 1)];
    let dt = Math.max(.001, (next.t - prev.t) || .001);
    let vx = (next.x - prev.x) * W / dt;
    let vy = (next.y - prev.y) * H / dt;
    let speed = Math.hypot(vx / W, vy / H);
    let motionBoost = clamp(speed * (mode === 'dynamic' ? .34 : .24), 0, .22);
    let h0 = Math.max(p.h * H * padding, p.w * W * padding / r);
    h0 = h0 * (1 + motionBoost);
    let h = clamp(h0, maxH * .50, maxH);
    if (mode !== 'fixed') h = Math.max(h, minFollow);
    return { t: p.t, x: p.x * W, y: p.y * H, w: h * r, h, vx, vy, speed };
  });
  const unsmoothed = arr.map(p => ({ ...p }));

  if (mode === 'fixed') {
    let minX = Math.min(...arr.map(p => p.x - p.w / 2));
    let maxX = Math.max(...arr.map(p => p.x + p.w / 2));
    let minY = Math.min(...arr.map(p => p.y - p.h / 2));
    let maxY = Math.max(...arr.map(p => p.y + p.h / 2));
    let h = clamp(Math.max(maxY - minY, (maxX - minX) / r), maxH * .55, maxH);
    arr = arr.map(p => ({ ...p, x: (minX + maxX) / 2, y: (minY + maxY) / 2, h, w: h * r }));
  } else {
    let tau = .045 + strength * (mode === 'dynamic' ? .36 : .82);
    smoothSeries(arr, 'x', tau);
    smoothSeries(arr, 'y', tau);
    smoothSeries(arr, 'h', tau * .85);
    movingAverage(arr, 'x', strength > .65 ? 2 : 1);
    movingAverage(arr, 'y', strength > .65 ? 2 : 1);
    movingAverage(arr, 'h', 1);
  }

  crops = arr.map((p, i) => {
    let b = raw[i];
    let bodyW = b.w * W, bodyH = b.h * H;
    let guardX = bodyW * .18 + Math.abs(unsmoothed[i].vx) * .10;
    let guardY = bodyH * .20 + Math.abs(unsmoothed[i].vy) * .08;
    let needW = bodyW + guardX * 2;
    let needH = bodyH + guardY * 2;
    let h = clamp(Math.max(p.h, needH, needW / r, mode === 'fixed' ? 0 : unsmoothed[i].h), maxH * .50, maxH);
    let w = h * r;
    let x = p.x, y = p.y;
    if (mode !== 'fixed') {
      let lowX = (b.x * W + bodyW / 2 + guardX) - w / 2;
      let highX = (b.x * W - bodyW / 2 - guardX) + w / 2;
      let lowY = (b.y * H + bodyH / 2 + guardY) - h / 2;
      let highY = (b.y * H - bodyH / 2 - guardY) + h / 2;
      if (lowX <= highX) x = clamp(x, lowX, highX);
      if (lowY <= highY) y = clamp(y, lowY, highY);
    }
    x = clamp(x, w / 2, W - w / 2);
    y = clamp(y, h / 2, H - h / 2);
    return { t: p.t, h, w, x, y };
  });

  resizeOutput(false);
  drawOutput();
  sourceFrame();
  lockUI();
  $('previewInfo').textContent = `${ratio} · ${mode === 'fixed' ? '固定构图' : mode === 'dynamic' ? '动态跟随' : '平滑跟随'} · ${crops.length} 个轨迹点。已启用边缘保护与更强平滑。`;
}
function resizeOutput(full) {
  let [a, b] = ratio.split(':').map(Number), r = a / b, long = full ? Number($('quality').value) : 480;
  O.width = Math.max(2, Math.round((r >= 1 ? long : long * r) / 2) * 2);
  O.height = Math.max(2, Math.round((r >= 1 ? long / r : long) / 2) * 2);
  if (full) {
    const short = Number($('quality').value);
    O.width = Math.round((r >= 1 ? short * r : short) / 2) * 2;
    O.height = Math.round((r >= 1 ? short : short / r) / 2) * 2;
  }
}
function boxToOutput(box, crop) {
  let left = (box.x - box.w / 2) * W;
  let top = (box.y - box.h / 2) * H;
  let bw = box.w * W;
  let bh = box.h * H;
  let dx = (left - (crop.x - crop.w / 2)) * O.width / crop.w;
  let dy = (top - (crop.y - crop.h / 2)) * O.height / crop.h;
  let dw = bw * O.width / crop.w;
  let dh = bh * O.height / crop.h;
  return { dx, dy, dw, dh };
}
function blurOtherPeople(crop, t) {
  if (!$('maskOthers').checked || !samples.length) return;
  let sample = nearestSample(t);
  let target = at(raw, t);
  if (!sample?.b?.length || !target) return;
  let main = sample.b.reduce((best, b) => !best || distance(b, target) < distance(best, target) ? b : best, null);
  if (!main) return;
  let blurPx = 8 + Math.round(Number($('maskStrength').value) / 100 * 22);
  let overlay = .08 + Number($('maskStrength').value) / 100 * .16;
  for (let b of sample.b) {
    if (b === main) continue;
    if (distance(b, target) < .06) continue;
    let { dx, dy, dw, dh } = boxToOutput(b, crop);
    if (dx > O.width || dy > O.height || dx + dw < 0 || dy + dh < 0) continue;
    let pad = Math.max(8, Math.min(dw, dh) * .18);
    oc.save();
    oc.beginPath();
    oc.rect(dx - pad, dy - pad, dw + pad * 2, dh + pad * 2);
    oc.clip();
    oc.filter = `blur(${blurPx}px)`;
    oc.drawImage(V, crop.x - crop.w / 2, crop.y - crop.h / 2, crop.w, crop.h, 0, 0, O.width, O.height);
    oc.restore();
    oc.save();
    oc.fillStyle = `rgba(18,18,24,${overlay})`;
    oc.fillRect(dx - pad, dy - pad, dw + pad * 2, dh + pad * 2);
    oc.restore();
  }
}
function drawOutput() {
  if (!crops.length || V.readyState < 2) return;
  let t = V.currentTime;
  let c = at(crops, t);
  oc.clearRect(0, 0, O.width, O.height);
  oc.drawImage(V, c.x - c.w / 2, c.y - c.h / 2, c.w, c.h, 0, 0, O.width, O.height);
  blurOtherPeople(c, t);
}

async function analyze() {
  if (!anchors.length || busy) return;
  begin('准备 AI 模型（首次需要联网）…');
  try {
    await loadModel();
    if (canceled) throw Error('已取消');
    let frequency = Number($('frequency').value);
    if (D > 180 && !confirm('视频超过 3 分钟，分析与导出可能占用较多内存。继续？')) throw Error('已取消');
    let ts = [];
    for (let t = 0; t < D - .035; t += 1 / frequency) ts.push(t);
    ts.push(Math.max(0, D - .035), ...anchors.map(a => a.t));
    ts = ts.sort((a, b) => a - b).filter((t, i, a) => !i || t - a[i - 1] > .012);
    samples = [];
    for (let i = 0; i < ts.length; i++) {
      if (canceled) throw Error('已取消');
      await seek(ts[i]);
      let b = detectFrame();
      samples.push({ t: ts[i], b });
      setProgress((i + 1) / ts.length, `AI 分析 ${Math.round((i + 1) / ts.length * 100)}% · ${fmt(ts[i])} / ${fmt(D)} · 识别 ${b.length} 人`);
      if (i % 3 === 0) await sleep(12);
    }
    let res = associate();
    raw = res.points;
    boxes = [];
    await seek(anchors[0].t);
    computeCrops();
    say(`分析完成 · ${samples.length} 帧，${res.misses} 个低置信度点采用插值。已增强防出画与运镜平滑。`);
  } catch (e) {
    say(`${e.message || e}。可以使用手动关键帧。`);
  } finally {
    timeUI();
    sourceFrame();
    end();
  }
}
async function inspect() {
  if (busy || !W) return;
  begin('正在识别此帧…');
  try {
    await loadModel();
    if (canceled) throw Error('已取消');
    boxes = detectFrame();
    manual = false;
    sourceFrame();
    $('sourceHint').textContent = boxes.length ? '点击对应人物框' : '未识别到人 · 点击手动选点';
    say(boxes.length ? `识别到 ${boxes.length} 人。点击自己的身体中心。` : '未识别到人物。请换一帧或使用手动选点。');
  } catch (e) {
    manual = true;
    boxes = [];
    say('AI 加载或识别失败。可以直接在原片上点击进行手动锁定。');
    sourceFrame();
  } finally { end(); }
}

$('file').addEventListener('change', async e => {
  let f = e.target.files[0];
  if (!f || busy) return;
  stopPlay();
  if (url) URL.revokeObjectURL(url);
  if (outUrl) URL.revokeObjectURL(outUrl);
  outUrl = '';
  outFile = null;
  $('result').hidden = true;
  anchors = []; boxes = []; raw = []; crops = []; samples = []; manual = false; W = H = D = 0;
  url = URL.createObjectURL(f);
  V.src = url;
  V.load();
  $('fileInfo').textContent = `${f.name} · ${(f.size / 1048576).toFixed(1)} MB`;
  try {
    await new Promise((ok, no) => {
      let timer = setTimeout(() => { clean(); no(Error('视频读取超时')); }, 15000);
      const clean = () => { clearTimeout(timer); V.removeEventListener('loadeddata', done); V.removeEventListener('error', fail); };
      const done = () => { clean(); ok(); };
      const fail = () => { clean(); no(Error('无法解码视频，请尝试 H.264 MP4')); };
      V.addEventListener('loadeddata', done, { once: true });
      V.addEventListener('error', fail, { once: true });
      if (V.readyState >= 2) done();
    });
    W = V.videoWidth; H = V.videoHeight; D = V.duration;
    if (!W || !H || !Number.isFinite(D)) throw Error('无法读取视频尺寸或时长');
    resizeSource();
    $('workspace').hidden = false;
    $('seek').max = D;
    $('duration').textContent = fmt(D);
    timeUI();
    sourceFrame();
    updateAnchors();
    $('sourceHint').textContent = '点击 AI 识别，或直接手动选点';
    $('fileInfo').textContent += ` · ${W}×${H} · ${fmt(D)}`;
    say('请找到人物清晰可见的一帧。');
  } catch (e) {
    $('workspace').hidden = true;
    $('fileInfo').textContent = e.message;
  }
  e.target.value = '';
});

S.addEventListener('click', e => {
  if (busy || !W) return;
  stopPlay();
  let rect = S.getBoundingClientRect(), x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
  if (!manual && boxes.length) {
    let hits = boxes.filter(b => Math.abs(x - b.x) <= b.w / 2 && Math.abs(y - b.y) <= b.h / 2);
    let list = hits.length ? hits : boxes;
    let best = list.reduce((a, b) => distance(b, { x, y }) < distance(a, { x, y }) ? b : a);
    if (hits.length || distance(best, { x, y }) < .15) { addAnchor(best, false); return; }
  }
  let h = Number($('height').value) / 100;
  addAnchor({ x: clamp(x, 0, 1), y: clamp(y, 0, 1), h, w: Math.min(1, h * H / W * .48), hist: null }, true);
});
$('seek').addEventListener('input', () => {
  if (busy) return;
  stopPlay();
  let tok = ++seekToken;
  V.currentTime = clamp(Number($('seek').value), 0, Math.max(0, D - .035));
  boxes = [];
  $('time').textContent = fmt(V.currentTime);
  V.addEventListener('seeked', () => { if (tok === seekToken) { sourceFrame(); drawOutput(); } }, { once: true });
});
V.addEventListener('seeked', () => { if (!busy) { sourceFrame(); drawOutput(); timeUI(); } });

$('detect').onclick = inspect;
$('manual').onclick = () => {
  manual = true; boxes = []; sourceFrame(); $('sourceHint').textContent = '手动：点击人物全身中心';
  say('手动选点已开启。拖动到不同时间点可添加多个关键帧。');
};
$('clearAnchors').onclick = () => { anchors = []; boxes = []; invalidate(); updateAnchors(); sourceFrame(); };
$('analyze').onclick = analyze;
$('manualTrack').onclick = () => {
  raw = manualPoints();
  computeCrops();
  say($('maskOthers').checked ? '已生成手动关键帧轨迹。注意：旁人打码依赖 AI 识别，手动轨迹可能无法精确打码。' : '已生成手动关键帧轨迹（非 AI 自动追踪）。可通过添加关键帧修正。');
};
$('cancel').onclick = () => { canceled = true; say('正在停止…'); };

for (let id of ['height', 'space', 'smooth', 'maskStrength']) {
  $(id).oninput = () => {
    $(id + 'Val').textContent = $(id).value + '%';
    if (id !== 'height' && raw.length) { computeCrops(); drawOutput(); }
  };
}
$('maskOthers').onchange = () => { if (raw.length) drawOutput(); };
for (let [id, set] of [['ratios', v => ratio = v], ['modes', v => mode = v]]) {
  $(id).onclick = e => {
    let b = e.target.closest('button');
    if (!b || busy) return;
    $(id).querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
    set(b.dataset.value);
    computeCrops();
  };
}

async function setupAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw Error('浏览器不支持 Web Audio');
    audioCtx = new AC();
    mediaSource = audioCtx.createMediaElementSource(V);
    speaker = audioCtx.createGain();
    mediaSource.connect(speaker);
    speaker.connect(audioCtx.destination);
  }
  if (audioCtx.state !== 'running') await audioCtx.resume();
}
async function play(which) {
  if (busy) return;
  if (playing === which) { stopPlay(); return; }
  stopPlay();
  boxes = [];
  if (V.currentTime >= D - .08) V.currentTime = 0;
  try {
    if (audioCtx) await audioCtx.resume();
    await V.play();
    playing = which;
    $(which === 'preview' ? 'preview' : 'playOriginal').textContent = '暂停';
    const tick = () => {
      if (!playing) return;
      sourceFrame();
      drawOutput();
      timeUI();
      if (V.ended) { stopPlay(); return; }
      raf = requestAnimationFrame(tick);
    };
    tick();
  } catch (e) { say('无法播放：' + e.message); }
}
$('playOriginal').onclick = () => play('original');
$('preview').onclick = () => play('preview');

function mimeType(audio) {
  if (!window.MediaRecorder) return '';
  let candidates = audio ? ['video/mp4;codecs=avc1.42001E,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a', 'video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'] : ['video/mp4;codecs=avc1.42001E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm'];
  return candidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
}
$('export').onclick = async () => {
  if (busy || !crops.length) return;
  if (!O.captureStream || !window.MediaRecorder) {
    say('此浏览器不支持视频录制，请用最新版 Safari 或 Chrome。');
    return;
  }
  let rec, stream, dest, rafExport = 0, fail = null;
  begin('准备导出…');
  $('result').hidden = true;
  try {
    const withAudio = $('audio').checked;
    if (withAudio) await setupAudio();
    await seek(0);
    resizeOutput(true);
    drawOutput();
    stream = O.captureStream(30);
    if (withAudio) {
      dest = audioCtx.createMediaStreamDestination();
      mediaSource.connect(dest);
      for (let track of dest.stream.getAudioTracks()) stream.addTrack(track);
      speaker.gain.value = 0;
    }
    const mime = mimeType(withAudio), opts = { videoBitsPerSecond: Number($('quality').value) === 1080 ? 8000000 : 4500000 };
    if (mime) opts.mimeType = mime;
    rec = new MediaRecorder(stream, opts);
    let chunks = [];
    let stopped = new Promise(resolve => {
      rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = () => resolve();
      rec.onerror = e => { fail = e.error || Error('录制失败'); if (rec.state !== 'inactive') rec.stop(); resolve(); };
    });
    let started = false, frames = 0;
    V.playbackRate = 1;
    if (canceled) throw Error('已取消');
    rec.start(500);
    started = true;
    await V.play();
    await new Promise(resolve => {
      const tick = () => {
        drawOutput();
        frames++;
        setProgress(V.currentTime / D, `正在导出 ${Math.round(V.currentTime / D * 100)}% · 请保持页面前台`);
        if (canceled || V.ended || fail || !started) { resolve(); return; }
        rafExport = requestAnimationFrame(tick);
      };
      tick();
    });
    V.pause();
    if (rec.state !== 'inactive') rec.stop();
    await stopped;
    if (fail) throw fail;
    if (canceled) throw Error('已取消');
    let type = rec.mimeType || chunks[0]?.type || mime || 'video/webm', ext = type.includes('mp4') ? 'mp4' : 'webm';
    let blob = new Blob(chunks, { type: type.split(';')[0] });
    if (blob.size < 1000 || frames < 2) throw Error('未生成有效视频');
    if (outUrl) URL.revokeObjectURL(outUrl);
    outFile = new File([blob], `DanceCam_${Date.now()}.${ext}`, { type: blob.type });
    outUrl = URL.createObjectURL(outFile);
    $('resultVideo').src = outUrl;
    $('download').href = outUrl;
    $('download').download = outFile.name;
    $('resultInfo').textContent = `${ext.toUpperCase()} · ${O.width}×${O.height} · ${(blob.size / 1048576).toFixed(1)} MB · ${$('maskOthers').checked ? '已包含旁人打码 · ' : ''}请试听检查原声`;
    $('result').hidden = false;
    say('导出完成。可分享或存储到相册。');
    $('result').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (e) {
    say('导出未完成：' + e.message + '。可降低画质，保持前台后重试。');
  } finally {
    cancelAnimationFrame(rafExport);
    V.pause();
    if (rec && rec.state !== 'inactive') rec.stop();
    if (dest && mediaSource) try { mediaSource.disconnect(dest); } catch { }
    if (speaker) speaker.gain.value = 1;
    if (stream) stream.getTracks().forEach(t => t.stop());
    resizeOutput(false);
    drawOutput();
    end();
  }
};
$('share').onclick = async () => {
  if (!outFile) return;
  try {
    if (navigator.canShare?.({ files: [outFile] })) {
      await navigator.share({ files: [outFile], title: 'DanceCam 直拍' });
    } else {
      $('download').click();
      say('此环境不支持文件分享，请在下载文件中打开并存储。');
    }
  } catch (e) { if (e.name !== 'AbortError') say('分享失败，可使用下载文件。'); }
};

document.addEventListener('visibilitychange', () => {
  if (document.hidden && busy) say('请返回页面并保持前台，后台可能暂停分析或导出。');
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => { });
lockUI();
