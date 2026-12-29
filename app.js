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
let analysisFrequency=0, review=[], selected=[], aiReady=false, dirty=false, reviewCursor=-1, jumping=false, pendingPoints=new Set();
const pixelCanvas=document.createElement("canvas"), pc=pixelCanvas.getContext("2d");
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
  ['seek', 'detect', 'playOriginal', 'manual', 'clearAnchors', 'height', 'frequency', 'quality', 'audio', 'maskOthers', 'maskStrength','protect','reviewNext'].forEach(id => $(id).disabled = busy);
  ['space', 'smooth'].forEach(id => $(id).disabled = busy);
  document.querySelectorAll('.segments button').forEach(b => b.disabled = busy);
  $('analyze').disabled = busy || jumping || !anchors.length;
  $('manualTrack').disabled = busy || !anchors.length;
  $('preview').disabled = busy || dirty || !crops.length;
  $('export').disabled = busy || dirty || !crops.length;
  $('cancel').hidden = !busy;
  $('progress').hidden = !busy;
  $('reviewNext').disabled=busy||jumping||!review.length; $('reviewPrev').disabled=busy||jumping||!review.length; $('applyCorrections').disabled=busy||jumping||!dirty||!anchors.length;
  $('maskOthers').disabled=busy||!aiReady; $('maskStrength').disabled=busy||!aiReady;
  $('reuseInfo').textContent=samples.length?'已缓存 '+samples.length+' 帧识别结果，纠偏后可快速重新追踪。':'';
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
    sc.fillText(String(i + 1), x * S.width + 3, y * S.height + 15);sc.beginPath();sc.arc((b.cx??b.x)*S.width,(b.cy??b.y)*S.height,Math.max(5,S.width*.012),0,Math.PI*2);sc.stroke();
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
  if (crops.length&&!dirty) {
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
    b.textContent = `${a.t.toFixed(2)}s ${a.manual ? '位置点' : 'AI身份点'} · ×`;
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
function invalidate(reset=false) {
  dirty=true; aiReady=false;
  if(reset||!anchors.length){raw=[];crops=[];review=[];selected=[];reviewCursor=-1;dirty=false;pendingPoints.clear();}
  $('result').hidden=true;
  $('previewInfo').textContent = '锁定点有变化，请应用全部纠偏或重新追踪。';
  renderReview();
}
function addAnchor(b, isManual) {
  let t = V.currentTime;
  const step=1/Math.max(8,analysisFrequency||8);
  anchors = anchors.filter(a => Math.abs(a.t - t) > Math.min(.045,step*.4));
  const anchor={t,b:{...b},manual:isManual,detected:isManual?null:boxes.slice()};anchors.push(anchor);if(review.length)pendingPoints.add(anchor);
  anchors.sort((a, b) => a.t - b.t);
  invalidate();
  updateAnchors();
  sourceFrame();
  $('sourceHint').textContent = '已锁定 · 可继续添加纠偏点';
  say(review.length?'已记录纠偏点。可继续选择其他待检查段，最后一次应用全部纠偏。':'已锁定目标。点击 AI 自动追踪，或仅用手动关键帧。');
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
      numPoses: 10,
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

function signature(lm,b){
  const sw=scratch.width,sh=scratch.height;
  const x0=clamp(Math.floor((b.x-b.w/2)*sw),0,sw-1),y0=clamp(Math.floor((b.y-b.h/2)*sh),0,sh-1);
  const x1=clamp(Math.ceil((b.x+b.w/2)*sw),x0+1,sw),y1=clamp(Math.ceil((b.y+b.h/2)*sh),y0+1,sh);
  const pix=sx.getImageData(x0,y0,x1-x0,y1-y0).data,ww=x1-x0;
  const visible=i=>(lm[i]?.visibility??0)>.40;
  function region(segments){let hist=Array(32).fill(0),n=0;for(let [i,j] of segments){if(!visible(i)||!visible(j))continue;let a=lm[i],c=lm[j];for(let q=0;q<9;q++){let t=.18+.64*q/8;let x=lerp(a.x,c.x,t)*sw,y=lerp(a.y,c.y,t)*sh;let radius=Math.max(1,Math.min(5,Math.round(b.h*sh*.025)));for(let dy=-radius;dy<=radius;dy+=2)for(let dx=-radius;dx<=radius;dx+=2){let px=Math.round(x+dx)-x0,py=Math.round(y+dy)-y0;if(px<0||px>=ww||py<0||py>=y1-y0)continue;let k=(py*ww+px)*4,R=pix[k]/255,G=pix[k+1]/255,B=pix[k+2]/255,max=Math.max(R,G,B),min=Math.min(R,G,B),d=max-min,sat=max?d/max:0,hue=0;if(d>.001){hue=max===R?((G-B)/d+6)%6:max===G?(B-R)/d+2:(R-G)/d+4;}let bin=sat<.19||max<.15?Math.min(7,Math.floor(max*8)):8+Math.min(7,Math.floor(hue/6*8))*3+Math.min(2,Math.floor(max*3));hist[bin]++;n++;}}}return n>=12?hist.map(v=>v/n):null;}
  return {upper:region([[11,24],[12,23],[11,23],[12,24]]),lower:region([[23,25],[24,26],[25,27],[26,28]])};
}
function detectFrame(){
  sx.drawImage(V,0,0,scratch.width,scratch.height);const result=model.detect(scratch);let found=[];
  for(let lm of result.landmarks||[]){let pts=lm.filter(p=>(p.visibility??1)>.27&&Number.isFinite(p.x)&&Number.isFinite(p.y));if(pts.length<8)continue;
    let minX=clamp(Math.min(...pts.map(p=>p.x)),0,1),maxX=clamp(Math.max(...pts.map(p=>p.x)),0,1),minY=clamp(Math.min(...pts.map(p=>p.y)),0,1),maxY=clamp(Math.max(...pts.map(p=>p.y)),0,1);let h=maxY-minY,w=maxX-minX;if(h<.06||w<.015)continue;
    let torso=[11,12,23,24].map(i=>lm[i]).filter(p=>(p.visibility??0)>.35);let b={x:(minX+maxX)/2,y:(minY+maxY)/2,w:Math.min(1,w*1.12+.018),h:Math.min(1,h*1.15+.024),cx:torso.length?torso.reduce((a,p)=>a+p.x,0)/torso.length:(minX+maxX)/2,cy:torso.length?torso.reduce((a,p)=>a+p.y,0)/torso.length:(minY+maxY)/2};
    try{Object.assign(b,signature(lm,b))}catch{}found.push(b);
  }return found;
}
function distance(a,b){return Math.hypot((a.x-b.x)*W/H,a.y-b.y)}
function at(arr,t){return DanceTracker.at(arr,t)}
function nearestSample(t){return samples.length?samples[DanceTracker.nearestIndex(samples,t)]:null}
function associate(){return DanceTracker.associate(samples,anchors,W/H)}
function reviewAnchors(r){return anchors.filter(a=>pendingPoints.has(a)&&a.t>=r.start-.075&&a.t<=r.end+.075);}
function renderReview(){
  const box=$('reviewList');box.replaceChildren();$('reviewPanel').hidden=!review.length;
  const done=review.filter(r=>reviewAnchors(r).length).length;
  $('reviewSummary').textContent=review.length?`共 ${review.length} 段 · 已加纠偏点 ${done} 段 · 其余 ${review.length-done} 段。${dirty?'待统一应用':'待检查'}`:'';
  let r=review[reviewCursor];$('reviewCurrent').textContent=r?`第 ${reviewCursor+1}/${review.length} 段 · ${r.start.toFixed(2)}–${r.end.toFixed(2)}s${reviewAnchors(r).length?' · 已记录纠偏点':''}`:'点击下方时间段或下一段开始。';
  review.forEach((r,i)=>{let b=document.createElement('button');let corrected=reviewAnchors(r).length>0;b.className='reviewchip'+(i===reviewCursor?' current':'')+(corrected?' corrected':'');b.textContent=`${i+1}. ${r.start.toFixed(2)}–${r.end.toFixed(2)}s · ${corrected?'已选点':r.reason}`;b.onclick=()=>jumpReview(i);box.append(b)});lockUI();
}
async function jumpReview(i){if(busy||jumping||!review.length)return;reviewCursor=(i+review.length)%review.length;let r=review[reviewCursor];jumping=true;lockUI();stopPlay();try{await seek(r.t);timeUI();let sample=nearestSample(r.t);boxes=sample&&Math.abs(sample.t-V.currentTime)<.025?sample.b:[];manual=false;sourceFrame();if(!dirty)drawOutput();$('sourceHint').textContent=boxes.length?'纠偏：点击画面中的本人':'此帧没有检测框，可拖动进度条换一帧';say('选中自己后，可以继续下一段；最后一次应用全部纠偏。');$('source').scrollIntoView({behavior:'smooth',block:'nearest'});}catch(e){say(e.message)}finally{jumping=false;renderReview();}}
$('reviewNext').onclick=()=>jumpReview(reviewCursor+1);
$('reviewPrev').onclick=()=>jumpReview(reviewCursor<0?review.length-1:reviewCursor-1);
$('applyCorrections').onclick=()=>analyze();
function manualPoints() {
  let arr = anchors.map(a => ({ t: a.t, ...a.b }));
  return [{ ...arr[0], t: 0 }, ...arr, { ...arr.at(-1), t: D }].filter((a, i, r) => i === 0 || a.t > r[i - 1].t + .0001);
}

function computeCrops(){
 if(!raw.length)return;let [rw,rh]=ratio.split(':').map(Number);crops=DanceTracker.buildCrops(raw,W,H,rw/rh,mode,Number($('space').value),Number($('smooth').value),$('protect').checked);
 resizeOutput(false);drawOutput();sourceFrame();lockUI();$('previewInfo').textContent=`${ratio} · ${mode==='fixed'?'固定构图':mode==='dynamic'?'动态跟随':'丝滑跟随'} · ${crops.length} 个轨迹点。${review.length?'有 '+review.length+' 段需检查。':'请预览确认身份及手脚完整。'}`;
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
function blurOtherPeople(crop,t){
 if(!$('maskOthers').checked||!aiReady||!samples.length)return;
 let i=DanceTracker.nearestIndex(samples,t),sample=samples[i],target=raw[i];
 if(!target||target.uncertain||target.id<0)return; // protect the principal when identity is uncertain
 let j=t>=sample.t?i+1:i-1,other=samples[j],otherTarget=raw[j];
 let pad=Number($('maskStrength').value)/100, scale=O.width/crop.w;
 let main=boxToOutput(target,crop),guard=Math.max(5,main.dw*.12),mx=main.dx-guard,my=main.dy-guard,mw=main.dw+2*guard,mh=main.dh+2*guard;
 for(let k=0;k<sample.b.length;k++){if(k===target.id)continue;let b=sample.b[k];
  if(other&&otherTarget&&!otherTarget.uncertain&&otherTarget.id>=0){let ranked=other.b.map((x,n)=>({x,n,c:distance(b,x)+(DanceTracker.appearance(b,x)??.2)*.28})).filter(x=>x.n!==otherTarget.id).sort((a,b)=>a.c-b.c);if(ranked[0]&&ranked[0].c<.17){let u=clamp((t-sample.t)/(other.t-sample.t),0,1);let q=ranked[0].x;b={...b};for(let prop of ['x','y','w','h'])b[prop]=lerp(b[prop],q[prop],u);}}
  let {dx,dy,dw,dh}=boxToOutput(b,crop);let p=Math.max(5,Math.min(dw,dh)*.17);let l=Math.max(0,Math.floor(dx-p)),top=Math.max(0,Math.floor(dy-p)),r=Math.min(O.width,Math.ceil(dx+dw+p)),bot=Math.min(O.height,Math.ceil(dy+dh+p));if(r-l<2||bot-top<2)continue;
  // Render from the output, not from an unbounded source. Clip out the principal's safety rectangle.
  let block=Math.max(5,Math.round((8+pad*24)*O.width/720));pixelCanvas.width=Math.max(1,Math.floor((r-l)/block));pixelCanvas.height=Math.max(1,Math.floor((bot-top)/block));pc.imageSmoothingEnabled=true;pc.drawImage(O,l,top,r-l,bot-top,0,0,pixelCanvas.width,pixelCanvas.height);
  oc.save();oc.beginPath();oc.rect(l,top,r-l,bot-top);let il=Math.max(l,mx),ir=Math.min(r,mx+mw),it=Math.max(top,my),ib=Math.min(bot,my+mh);if(ir>il&&ib>it)oc.rect(il,it,ir-il,ib-it);oc.clip('evenodd');oc.imageSmoothingEnabled=false;oc.drawImage(pixelCanvas,0,0,pixelCanvas.width,pixelCanvas.height,l,top,r-l,bot-top);oc.restore();
 }
}
function drawOutput(){
 if(dirty||!crops.length||V.readyState<2)return;let t=V.currentTime,c=at(crops,t);let l=c.x-c.w/2,top=c.y-c.h/2,sx0=Math.max(0,l),sy0=Math.max(0,top),sw=Math.min(W,l+c.w)-sx0,sh=Math.min(H,top+c.h)-sy0;
 oc.fillStyle='#101116';oc.fillRect(0,0,O.width,O.height);oc.imageSmoothingEnabled=true;if(sw>0&&sh>0)oc.drawImage(V,sx0,sy0,sw,sh,(sx0-l)*O.width/c.w,(sy0-top)*O.height/c.h,sw*O.width/c.w,sh*O.height/c.h);blurOtherPeople(c,t);
}
async function analyze() {
  if (!anchors.length || busy) return;
  begin('准备 AI 模型（首次需要联网）…');
  try {
    await loadModel();
    if (canceled) throw Error('已取消');
    let frequency=Number($('frequency').value);
    if(D>180&&!confirm('视频超过 3 分钟，分析与导出可能占用较多内存。继续？'))throw Error('已取消');
    let ats=anchors.map(a=>clamp(a.t,0,Math.max(0,D-.035)));let ts=[];for(let t=0;t<D-.035;t+=1/frequency)if(!ats.some(a=>Math.abs(a-t)<.012))ts.push(t);ts.push(Math.max(0,D-.035),...ats);ts.sort((a,b)=>a-b);ts=ts.filter((t,i,a)=>!i||t-a[i-1]>.0001);
    let cache=analysisFrequency===frequency?samples.slice():[],fresh=[];const previous={samples,analysisFrequency,raw,crops,review,selected,aiReady,dirty,reviewCursor};
    let reused=0;
    for(let i=0;i<ts.length;i++){if(canceled)throw Error('已取消');let t=ts[i],old=cache.length?cache[DanceTracker.nearestIndex(cache,t)]:null;
      let confirmed=anchors.find(a=>!a.manual&&a.detected?.length&&Math.abs(a.t-t)<.001);if(confirmed){fresh.push({t,b:confirmed.detected});reused++;}else if(old&&Math.abs(old.t-t)<.001){fresh.push({t,b:old.b});reused++;}else{await seek(t);fresh.push({t,b:detectFrame()});}
      setProgress((i+1)/ts.length*.85,`识别人物 ${Math.round((i+1)/ts.length*100)}% · ${fmt(t)} / ${fmt(D)} · 已复用 ${reused} 帧`);if(i%3===0)await sleep(10);
    }
    samples=fresh;analysisFrequency=frequency;setProgress(.88,'正在锁定主角、比较多条追踪路径…');await sleep(20);if(canceled)throw Error('已取消');
    let res;try{res=associate()}catch(e){({samples,analysisFrequency,raw,crops,review,selected,aiReady,dirty,reviewCursor}=previous);throw e;}raw=res.points;review=res.review;selected=res.selected;aiReady=true;dirty=false;pendingPoints.clear();reviewCursor=-1;boxes=[];setProgress(.96,'正在生成平滑运镜与安全构图…');await seek(0);computeCrops();renderReview();setProgress(1);
    say(`分析完成 · ${samples.length} 帧 · ${review.length?review.length+' 段身份待检查，已使用保守镜头':'未检测到明显身份冲突（仍需预览）'}。`);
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
  anchors = []; boxes = []; raw = []; crops = []; samples = []; review=[];selected=[];aiReady=false;dirty=false;pendingPoints.clear();reviewCursor=-1;analysisFrequency=0;renderReview(); manual = false; W = H = D = 0;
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
  if (busy || jumping || !W || V.seeking) return;
  stopPlay();
  let rect = S.getBoundingClientRect(), x = (e.clientX - rect.left) / rect.width, y = (e.clientY - rect.top) / rect.height;
  if (!manual && boxes.length) {
    let hits = boxes.filter(b => Math.abs(x - b.x) <= b.w / 2 && Math.abs(y - b.y) <= b.h / 2);
    let list = hits.length ? hits : boxes;
    const d=b=>Math.hypot(((b.cx??b.x)-x)*W/H,(b.cy??b.y)-y);
    let best = list.reduce((a, b) => d(b)<d(a)?b:a);
    if (hits.length || d(best)<.055) { addAnchor(best, false); return; }
    say('未点中识别人物，请点击本人身体中心，或使用手动选点。');return;
  }
  if(!manual&&review.length){say('当前帧没有识别框，请先点击 AI 识别此帧，或明确选择手动选点。');return;}
  let h = Number($('height').value) / 100;
  addAnchor({ x: clamp(x, 0, 1), y: clamp(y, 0, 1), h, w: Math.min(1, h * H / W * .48), hist: null }, true);
});
$('seek').addEventListener('input', () => {
  if (busy || jumping) return;
  stopPlay();
  let tok = ++seekToken;
  V.currentTime = clamp(Number($('seek').value), 0, Math.max(0, D - .035));
  boxes = [];
  $('time').textContent = fmt(V.currentTime);
  V.addEventListener('seeked', () => { if (tok === seekToken) { let q=nearestSample(V.currentTime); if(!manual&&q&&Math.abs(q.t-V.currentTime)<.012)boxes=q.b;sourceFrame(); drawOutput(); } }, { once: true });
});
V.addEventListener('seeked', () => { if (!busy) { sourceFrame(); drawOutput(); timeUI(); } });

$('detect').onclick = inspect;
$('manual').onclick = () => {
  manual = true; boxes = []; sourceFrame(); $('sourceHint').textContent = '手动：点击人物全身中心';
  say('手动选点已开启。拖动到不同时间点可添加多个关键帧。');
};
$('clearAnchors').onclick = () => { anchors = []; boxes = []; invalidate(true); updateAnchors(); sourceFrame(); };
$('analyze').onclick = analyze;
$('manualTrack').onclick = () => {
  raw = manualPoints(); aiReady=false;dirty=false;pendingPoints.clear();review=[];selected=[];reviewCursor=-1;renderReview();
  computeCrops();
  say($('maskOthers').checked ? '已生成手动关键帧轨迹。注意：旁人打码依赖 AI 识别，手动轨迹可能无法精确打码。' : '已生成手动关键帧轨迹（非 AI 自动追踪）。可通过添加关键帧修正。');
};
$('cancel').onclick = () => { canceled = true; say('正在停止…'); };

for (let id of ['height', 'space', 'smooth', 'maskStrength']) {
  $(id).oninput = () => {
    $(id + 'Val').textContent = $(id).value + '%';
    if(id==='maskStrength'){drawOutput();return;}if (id !== 'height' && raw.length) { computeCrops(); drawOutput(); }
  };
}
$('maskOthers').onchange = () => { if (raw.length) drawOutput(); };
$('protect').onchange=()=>{if(raw.length)computeCrops()};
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
  if (busy || dirty || !crops.length) return;
  if(review.length&&!confirm('仍有 '+review.length+' 段身份待检查。建议先纠偏，仍要导出吗？'))return;
  if(aiReady&&$('maskOthers').checked&&!confirm('旁人打码为 AI 辅助，可能漏掉遮挡、重叠或身份不确定的人物。请检查成片后再分享。继续导出？'))return;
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
    $('resultInfo').textContent = `${ext.toUpperCase()} · ${O.width}×${O.height} · ${(blob.size / 1048576).toFixed(1)} MB · ${aiReady&&$('maskOthers').checked ? '已应用辅助打码（可能漏码） · ' : ''}请试听检查原声`;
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
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(() => { });
lockUI();
