/* DanceCam 1.2.1: offline constrained path search, geometry and review helpers. */
(function(root){'use strict';
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v)),mix=(a,b,t)=>a+(b-a)*t;
const cx=b=>b.cx??b.x,cy=b=>b.cy??b.y,dist=(a,b,A)=>Math.hypot((cx(a)-cx(b))*A,cy(a)-cy(b));
function histDist(a,b){if(!a||!b||a.length!==b.length)return null;return a.reduce((s,x,i)=>s+Math.abs(x-b[i]),0)/2;}
function appearance(a,b){let u=histDist(a.upper??a.hist,b.upper??b.hist),l=histDist(a.lower,b.lower);if(u==null&&l==null)return null;return u==null?l:l==null?u:u*.52+l*.48;}
function refDist(b,refs){let v=refs.map(r=>appearance(b,r)).filter(x=>x!=null);return v.length?Math.min(...v):null;}
function interp(a,b,t){let u=clamp((t-a.t)/Math.max(.00001,b.t-a.t),0,1),o={t};for(let k of ['x','y','w','h','cx','cy'])o[k]=mix(a[k]??(k==='cx'?a.x:a.y),b[k]??(k==='cx'?b.x:b.y),u);return o;}
function at(arr,t){if(!arr.length)return null;if(t<=arr[0].t)return arr[0];if(t>=arr.at(-1).t)return arr.at(-1);let l=0,h=arr.length-1;while(h-l>1){let m=(l+h)>>1;if(arr[m].t<=t)l=m;else h=m;}return interp(arr[l],arr[h],t);}
function nearestIndex(arr,t){let l=0,h=arr.length-1;while(h-l>1){let m=(l+h)>>1;if(arr[m].t<=t)l=m;else h=m;}return Math.abs(arr[l].t-t)<=Math.abs(arr[h].t-t)?l:h;}
function associate(samples,anchors,A){
 if(!samples.length||!anchors.length)throw Error('没有可用的追踪数据');
 const as=anchors.map(a=>{let i=nearestIndex(samples,a.t),bs=samples[i].b;let ranked=bs.map((b,j)=>({b,j,c:dist(a.b,b,A)+(appearance(a.b,b)??0)*.35})).sort((x,y)=>x.c-y.c);let hit=ranked[0];if(!a.manual&&hit&&dist(a.b,hit.b,A)<Math.max(.035,hit.b.h*.24))return {i,b:hit.b,id:hit.j,manual:false};return {i,b:a.b,id:-1,manual:true};}).sort((a,b)=>a.i-b.i).filter((a,i,v)=>!i||a.i!==v[i-1].i);
 const selected=Array(samples.length).fill(null), reasons=Array(samples.length).fill('');
 function costs(state,b,i,refs){let last=state.last,dt=Math.max(.05,Math.abs(samples[i].t-samples[state.lastI].t));let scale=Math.max(.13,last.h,b.h);let pred={cx:cx(last)+state.vx*Math.min(dt,.45),cy:cy(last)+state.vy*Math.min(dt,.45)};let d=dist(last,b,A),pd=dist(pred,b,A);let ref=refDist(b,refs),pair=appearance(b,last);let lost=state.gap>0;
  // After loss, require actual appearance evidence; do not chase the nearest dancer indefinitely.
  let gate=scale*(.48+Math.min(dt,1.2)*1.55)+.035;
  // A local, continuous match may survive a lighting or pose change. A lost
  // target still requires a strong reference or a very short motion-consistent gap.
  if(d>gate||pd>gate*1.38||(ref!=null&&ref>.79&&pd>scale*.20)||(lost&&dt>.65&&(ref==null||ref>.46)))return null;
  let sz=Math.abs(Math.log(Math.max(.06,b.h)/Math.max(.06,last.h)));
  let c=.72*pd/scale+.20*d/scale+1.05*(ref??.22)+.35*(pair??.22)+.10*Math.min(sz,1.5)+(lost?.10:0); 
  return {c,dt,ref,scale};
 }
 function run(start,endIndex,dir,forced){
  const refs=[start.b,...(forced?[forced.b]:[])];if(!refs.some(b=>b.upper||b.lower||b.hist)){const nearest=as.filter(a=>!a.manual&&(a.b.upper||a.b.lower||a.b.hist)).sort((a,b)=>Math.abs(a.i-start.i)-Math.abs(b.i-start.i))[0];if(nearest)refs.push(nearest.b);}
  let beam=[{last:start.b,lastI:start.i,vx:0,vy:0,gap:0,c:0,node:{i:start.i,id:start.id,b:start.b,prev:null,reason:''}}];
  for(let i=start.i+dir;dir>0?i<=endIndex:i>=endIndex;i+=dir){let next=[],isEnd=forced&&i===endIndex,bs=samples[i].b;
   for(let s of beam){let ranks=bs.map((b,j)=>({b,j,v:costs(s,b,i,refs)})).filter(x=>x.v).sort((x,y)=>x.v.c-y.v.c);
    if(!isEnd){let gap=s.gap+Math.abs(samples[i].t-samples[i-dir].t);next.push({...s,gap,c:s.c+.98+Math.min(.25,gap*.14),node:{i,id:-1,b:null,prev:s.node,reason:'未能确认身份'}});}
    let choices=isEnd?[{b:forced.b,j:forced.id,v:costs(s,forced.b,i,refs)}]:ranks.slice(0,5);
    for(let z of choices){let v=z.v;if(!v&&!isEnd)continue;let dt=v?.dt??Math.max(.05,Math.abs(samples[i].t-samples[s.lastI].t));let rival=ranks.find(x=>x.j!==z.j&&dist(x.b,z.b,A)>Math.max(.025,z.b.h*.12));let gapDiff=rival?rival.v.c-(v?.c??0):Infinity;let ambiguous=!isEnd&&Math.abs(gapDiff)<.10&&v.c>.25;let reason=isEnd?'':ambiguous?'多人身份相似':v?.ref!=null&&v.ref>.63&&dist(z.b,s.last,A)>v.scale*.22?'外观及位置变化较大':'';
      let vx=clamp((cx(z.b)-cx(s.last))/dt,-1,1),vy=clamp((cy(z.b)-cy(s.last))/dt,-1,1);
      next.push({last:z.b,lastI:i,vx:mix(s.vx,vx,s.gap?.85:.55),vy:mix(s.vy,vy,s.gap?.85:.55),gap:0,c:s.c+(v?.c??(2.5+dist(s.last,z.b,A)*3))+(ambiguous?.10:0),node:{i,id:z.j,b:z.b,prev:s.node,reason}});
    }
   }
   next.sort((a,b)=>a.c-b.c);let seen=new Map();beam=[];for(let s of next){let key=s.node.id>=0?`d${s.node.id}:${Math.round(s.vx*10)}:${Math.round(s.vy*10)}`:`g${s.lastI}:${Math.round(cx(s.last)*50)}:${Math.round(cy(s.last)*50)}`;let n=seen.get(key)||0;if(n>=1)continue;seen.set(key,n+1);beam.push(s);if(beam.length>=24)break;}
   if(!beam.length)throw Error('追踪搜索失败，请增加主角锁定点');
  }
  for(let n=beam[0].node;n;n=n.prev){selected[n.i]=n.b?{...n.b,id:n.id,t:samples[n.i].t}:null;reasons[n.i]=n.reason;}
 }
 if(as[0].i>0)run(as[0],0,-1,null);
 for(let j=0;j<as.length-1;j++)run(as[j],as[j+1].i,1,as[j+1]);
 if(as.at(-1).i<samples.length-1)run(as.at(-1),samples.length-1,1,null);
 for(let a of as){selected[a.i]={...a.b,id:a.id,t:samples[a.i].t};reasons[a.i]='';}
 // Only trust confirmed detections for fallback interpolation. A single
 // ambiguous sample surrounded by stable matches does not reset identity.
 let good=selected.map((p,i)=>p&&!reasons[i]?p:null),points=[];let prev=-1;let nextGood=Array(samples.length);let n=-1;for(let i=samples.length-1;i>=0;i--){if(good[i])n=i;nextGood[i]=n;}
 for(let i=0;i<samples.length;i++){let t=samples[i].t;if(good[i]){prev=i;points.push({...good[i],uncertain:false});continue;}let k=nextGood[i],a=prev>=0?good[prev]:null,b=k>=0?good[k]:null;let p;
  if(a&&b&&b.t-a.t<=.85)p=interp(a,b,t);else if(a&&b&&b.t-t<.35)p=interp({...a,t:b.t-.35},b,t);else p={...(a||b||as[0].b),t};
  points.push({...p,t,id:-1,uncertain:true});if(!reasons[i])reasons[i]='未能确认身份';
 }
 let review=[];for(let i=0;i<reasons.length;){if(!reasons[i]){i++;continue;}let s=i;while(i+1<reasons.length){if(reasons[i+1]){i++;continue;}let k=i+1;while(k<reasons.length&&!reasons[k])k++;if(k<reasons.length&&samples[k].t-samples[i].t<=.36){i=k;continue;}break;}let e=i;let uncertainIndices=[];for(let k=s;k<=e;k++)if(reasons[k])uncertainIndices.push(k);let target=uncertainIndices.reduce((best,k)=>samples[k].b.length>samples[best].b.length?k:best,uncertainIndices[Math.floor(uncertainIndices.length/2)]);review.push({start:samples[s].t,end:samples[e].t,t:samples[target].t,reason:reasons.slice(s,e+1).includes('多人身份相似')?'多人身份相似':'身份置信度不足'});i++;}
 return {points,review,misses:reasons.filter(Boolean).length,selected};
}
// Time-domain symmetric smoothing and look-ahead scale envelope. Crop may extend
// beyond the source only when necessary to retain the full detected body.
function buildCrops(raw,W,H,ratio,mode,space,smooth,protect=true){
 if(!raw.length)return [];let r=ratio,base=Math.min(H,W/r),pad=1+space/100,s=smooth/100;
 let a=raw.map((b,i)=>{let p=raw[Math.max(i-1,0)],n=raw[Math.min(i+1,raw.length-1)],dt=Math.max(.05,n.t-p.t);let vx=(cx(n)-cx(p))*W/dt,vy=(cy(n)-cy(p))*H/dt;let guardX=b.w*W*(pad-1)/2+Math.min(H*.12,Math.abs(vx)*.09),guardY=b.h*H*(pad-1)/2+Math.min(H*.08,Math.abs(vy)*.07);let l=clamp((b.x-b.w/2)*W-guardX,0,W),rr=clamp((b.x+b.w/2)*W+guardX,0,W),top=clamp((b.y-b.h/2)*H-guardY,0,H),bot=clamp((b.y+b.h/2)*H+guardY,0,H);let h=Math.max((rr-l)/r,bot-top,base*(mode==='dynamic'?.46:.52));if(b.uncertain)h=Math.max(h,base);return {t:b.t,x:(l+rr)/2,y:(top+bot)/2,l,rr,top,bot,h,uncertain:b.uncertain};});
 let maxH=protect?Math.max(H,W/r):base; // allow padding to cover a pose too wide for a vertical crop
 let window=.16+s*(mode==='dynamic'?.40:1.06);
 function avg(i,k){let sum=0,wt=0;for(let j=i;j>=0&&a[i].t-a[j].t<=window;j--){let w=Math.exp(-.5*((a[j].t-a[i].t)/(window*.40))**2);sum+=a[j][k]*w;wt+=w;}for(let j=i+1;j<a.length&&a[j].t-a[i].t<=window;j++){let w=Math.exp(-.5*((a[j].t-a[i].t)/(window*.40))**2);sum+=a[j][k]*w;wt+=w;}return sum/wt;}
 let fixed=mode==='fixed'?{l:Math.min(...a.map(p=>p.l)),rr:Math.max(...a.map(p=>p.rr)),top:Math.min(...a.map(p=>p.top)),bot:Math.max(...a.map(p=>p.bot))}:null;
 let fixedH=fixed?Math.max(...a.map(p=>p.h),(fixed.rr-fixed.l)/r,fixed.bot-fixed.top):0;
 let out=a.map((p,i)=>{let q=fixed||p;let h=Math.max(p.h,avg(i,'h')),x=fixed?(q.l+q.rr)/2:avg(i,'x'),y=fixed?(q.top+q.bot)/2:avg(i,'y');
  if(fixed)h=fixedH;else{ // anticipate large movements and release zoom slowly
   for(let j=i;j>=0&&p.t-a[j].t<.85;j--)h=Math.max(h,a[j].h-H*.18*(p.t-a[j].t));
   for(let j=i+1;j<a.length&&a[j].t-p.t<.65;j++)h=Math.max(h,a[j].h-H*.24*(a[j].t-p.t));
  }
  h=clamp(h,base*.46,maxH);return {t:p.t,x,y,h,w:h*r};});
 function constrain(p,i){let q=fixed||a[i],w=p.w,h=p.h;let minX=q.rr-w/2,maxX=q.l+w/2,minY=q.bot-h/2,maxY=q.top+h/2;if(minX<=maxX)p.x=clamp(p.x,minX,maxX);else p.x=(q.rr+q.l)/2;if(minY<=maxY)p.y=clamp(p.y,minY,maxY);else p.y=(q.bot+q.top)/2;if(w<=W)p.x=clamp(p.x,w/2,W-w/2);else p.x=W/2;if(h<=H)p.y=clamp(p.y,h/2,H-h/2);else p.y=H/2;return p;}
 out=out.map(constrain);
 if(!fixed){
  // Symmetric constrained smoothing: avoid causal lag and hard dead-zone stops.
  // The required body envelope is projected after every iteration.
  const rounds=mode==='dynamic'?3:7;
  for(let pass=0;pass<rounds;pass++){
   const prev=out.map(p=>({...p}));
   out=out.map((p,i)=>{let a=prev[Math.max(0,i-1)],b=prev[Math.min(prev.length-1,i+1)];let u=(p.t-a.t)/Math.max(.0001,b.t-a.t);let f=.22+.26*s;
    let q={...p};for(let k of ['x','y'])q[k]=mix(p[k],mix(a[k],b[k],u),f);
    q.h=clamp(Math.max(p.h,mix(a.h,b.h,u)),base*.46,maxH);q.w=q.h*r;return constrain(q,i);
   });
  }
 }
 return out;
}
const api={associate,buildCrops,appearance,dist,at,nearestIndex};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.DanceTracker=api;
})(typeof globalThis!=='undefined'?globalThis:this);
