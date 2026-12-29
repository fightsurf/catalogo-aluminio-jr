function routeWire(a, b, boxes, order = 0) {
  const da = a.side === 'left' ? -1 : 1, db = b.side === 'left' ? -1 : 1;
  const lane = Math.abs(order % 5), gap = 20 + lane * 9;
  const facing = da !== db && (b.x - a.x) * da > 0;
  const spine = facing ? (a.x + b.x) / 2 :
    da === db ? da * (Math.max(da * a.x, da * b.x) + gap) : null;
  const clean = points => {
    const out = [];
    for (const {x,y} of points) {
      const u = out.at(-2), v = out.at(-1);
      if (v && v.x === x && v.y === y) continue;
      if (u && ((x === v.x && x === u.x && (y-v.y)*(v.y-u.y) >= 0) ||
                (y === v.y && y === u.y && (x-v.x)*(v.x-u.x) >= 0))) out.pop();
      out.push({x,y});
    }
    return out;
  };
  const elbow = x => clean([a, {x,y:a.y}, {x,y:b.y}, b]);
  const stub = (p,d,n) => {
    const box = boxes.find(r => r.id === p.id);
    const edge = box ? (d < 0 ? box.x : box.x + box.w) : p.x;
    return {x:d * Math.max(d * p.x, d * edge) + d * n, y:p.y};
  };
  // First use generous clearance. Retry tighter passages when blocks are close.
  for (const pad of [12, 2]) {
    const walls = boxes.map(r => ({l:r.x-pad, r:r.x+r.w+pad, t:r.y-pad, b:r.y+r.h+pad}));
    const clear = (p,q) => !walls.some(w =>
      Math.min(p.x,q.x) < w.r && Math.max(p.x,q.x) > w.l &&
      Math.min(p.y,q.y) < w.b && Math.max(p.y,q.y) > w.t);
    const s = stub(a,da,pad), t = stub(b,db,pad);
    if (spine !== null && (!facing || (t.x-s.x)*da >= 0)) {
      const shift = facing && Math.abs(t.x-s.x) >= 54 ? [0, -9, 9, -18, 18][lane] : 0;
      const x = spine + shift, u = {x,y:s.y}, v = {x,y:t.y};
      if (clear(s,u) && clear(u,v) && clear(v,t)) return elbow(x);
    }
    if (!clear(s,s) || !clear(t,t)) continue;
    if (!facing && da !== db && Math.abs(a.y-b.y) >= 40) {
      const y = (a.y+b.y)/2, u = {x:s.x,y}, v = {x:t.x,y};
      if (clear(s,u) && clear(u,v) && clear(v,t)) return clean([a,s,u,v,t,b]);
    }
    // Search only the port lines and obstacle boundaries, penalizing extra bends.
    const sorted = values => [...new Set(values)].sort((x,y) => x-y);
    const xs = sorted([s.x,t.x,...walls.flatMap(w => [w.l,w.r])]);
    const ys = sorted([s.y,t.y,...walls.flatMap(w => [w.t,w.b])]);
    const key = (i,j,d) => (j*xs.length+i)*2+d;
    const queue = [], best = new Map();
    function visit(i,j,d,prev) {
      const x = xs[i], y = ys[j], k = key(i,j,d);
      if (x === undefined || y === undefined) return;
      const cost = prev ? prev.cost+Math.abs(prev.x-x)+Math.abs(prev.y-y)+(prev.d===d ? 0 : 28) : 0;
      if (best.get(k) <= cost || (prev && !clear(prev,{x,y}))) return;
      const score = cost + Math.abs(t.x-x) + Math.abs(t.y-y) + (d && x===t.x ? 28 : 0);
      best.set(k,cost);
      let lo=0, hi=queue.length;
      while (lo<hi) {
        const mid = (lo+hi) >> 1;
        if (queue[mid].score > score) lo=mid+1; else hi=mid;
      }
      queue.splice(lo,0,{i,j,d,x,y,k,cost,score,prev});
    }
    visit(xs.indexOf(s.x),ys.indexOf(s.y),0,null);
    while (queue.length) {
      const p = queue.pop(), {i,j} = p;
      if (best.get(p.k) < p.cost) continue;
      if (p.x === t.x && p.y === t.y) {
        const path = [b];
        for (let q=p; q; q=q.prev) path.push(q);
        return clean([...path,a].reverse());
      }
      visit(i-1,j,0,p); visit(i+1,j,0,p);
      visit(i,j-1,1,p); visit(i,j+1,1,p);
    }
  }
  // A port may be physically covered while one block is dragged over another.
  if (spine !== null) return elbow(spine);
  const s = stub(a,da,gap), t = stub(b,db,gap);
  const y = Math.abs(a.y-b.y)>40 ? (a.y+b.y)/2 : Math.min(a.y,b.y)-gap-20;
  return clean([a,s,{x:s.x,y},{x:t.x,y},t,b]);
}
