// injected helper: window.__gtGeom()
window.__gtGeom = function() {
  const canvases = Array.from(document.querySelectorAll('canvas.geetest_canvas_bg'));
  let best = null;
  for (const bg of canvases) {
    const r = bg.getBoundingClientRect();
    if (r.width < 100 || r.height < 60) continue;
    const parent = bg.closest('.geetest_panel_box') || bg.parentElement;
    const pr = parent ? parent.getBoundingClientRect() : null;
    const inside = pr && r.left >= pr.left-5 && r.right <= pr.right+5 && r.top >= pr.top-5 && r.bottom <= pr.bottom+5;
    const score = (inside?1e6:0) + r.width*r.height;
    if (!best || score > best.score) best = {bg, r, score, parent};
  }
  if (!best) return {ok:false, err:'no bg canvas'};
  const bg = best.bg;
  const slice = best.parent.querySelector('canvas.geetest_canvas_slice');
  const full = best.parent.querySelector('canvas.geetest_canvas_fullbg');
  if (!slice || !full) return {ok:false, err:'no slice/full', hasSlice:!!slice, hasFull:!!full};
  const W = bg.width, H = bg.height;
  const d1 = bg.getContext('2d').getImageData(0,0,W,H).data;
  const d2 = full.getContext('2d').getImageData(0,0,W,H).data;
  const ds = slice.getContext('2d').getImageData(0,0,W,H).data;
  // hole = pixels where bg differs from fullbg
  const mask = new Uint8Array(W*H);
  for (let i=0;i<W*H;i++) {
    const o=i*4;
    const dr=Math.abs(d1[o]-d2[o]), dg=Math.abs(d1[o+1]-d2[o+1]), db=Math.abs(d1[o+2]-d2[o+2]);
    if (dr+dg+db > 24) mask[i]=1;
  }
  // largest connected component via simple flood fill (stack)
  const seen = new Uint8Array(W*H);
  let bestComp = null;
  for (let i=0;i<W*H;i++) {
    if (!mask[i] || seen[i]) continue;
    const stack=[i]; seen[i]=1; let comp=[];
    while (stack.length) {
      const k=stack.pop(); comp.push(k);
      const x=k%W, y=(k/W)|0;
      for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
        const nx=x+dx, ny=y+dy; if (nx<0||ny<0||nx>=W||ny>=H) continue;
        const nk=ny*W+nx; if (mask[nk] && !seen[nk]) { seen[nk]=1; stack.push(nk); }
      }
    }
    if (!bestComp || comp.length > bestComp.length) bestComp = comp;
  }
  let hole = null;
  if (bestComp && bestComp.length > 80) {
    let x0=1e9,y0=1e9,x1=-1,y1=-1;
    for (const k of bestComp) { const x=k%W, y=(k/W)|0; if(x<x0)x0=x; if(x>x1)x1=x; if(y<y0)y0=y; if(y>y1)y1=y; }
    hole = {x0,y0,x1,y1,n:bestComp.length};
  }
  // piece from slice alpha
  let px0=1e9,py0=1e9,px1=-1,py1=-1,np=0;
  for (let i=0;i<W*H;i++) {
    if (ds[i*4+3] > 128) { const x=i%W, y=(i/W)|0; np++; if(x<px0)px0=x; if(x>px1)px1=x; if(y<py0)py0=y; if(y>py1)py1=y; }
  }
  const piece = np>50 ? {x0:px0,y0:py0,x1:px1,y1:py1,n:np} : null;
  const r = best.r;
  const btn = document.querySelector('.geetest_slider_button');
  const br = btn ? btn.getBoundingClientRect() : null;
  const track = document.querySelector('.geetest_slider_track');
  const tr = track ? track.getBoundingClientRect() : null;
  return {ok:true, W,H, scaleX: r.width/W, scaleY: r.height/H, canvasRect:[r.x,r.y,r.width,r.height], hole, piece,
    knob: br ? {cx: br.x + br.width/2, cy: br.y + br.height/2, w: br.width} : null,
    track: tr ? {x0: tr.x, x1: tr.x + tr.width} : null,
    bodyText: (document.querySelector('.geetest_panel_box')?.innerText || '').slice(0,80)};
};
