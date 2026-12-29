'use strict';
const $=id=>document.getElementById(id),desk=$('desk'),world=$('world'),svg=$('wires'),dlg=$('dialog'),form=$('form');
const icons={
 camera:'M4 6h3l2-3h6l2 3h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM16 12.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
 edit:'M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z',
 plus:'M5 12h14M12 5v14',minus:'M5 12h14',close:'M6 6l12 12M6 18L18 6',undo:'M9 5L4 10l5 5M4 10h10a6 6 0 0 1 6 6v2',redo:'M15 5l5 5-5 5M20 10H10a6 6 0 0 0-6 6v2',
 file:'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h6',folder:'M3 7V4h7l3 3h8v3M2 10h20l-3 10H4z',fit:'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',save:'M4 3h13l4 4v14H4zM8 3v6h8V3M8 21v-8h9v8',
 check:'M5 12l4 4 10-10',pointer:'M5 4l4 16 3-6 6 6 2-2-6-6 6-3Z',
};
const icon=(i,n=18)=>'<svg aria-hidden="true" width="'+n+'" height="'+n+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="'+icons[i]+'"/></svg>';
document.querySelectorAll('[data-i]').forEach(el=>el.innerHTML=icon(el.dataset.i,el.dataset.i==='edit'?15:18));
function illustration(name){
 const n=name.toLowerCase(),relay=/rel[eé]|interface|contator/.test(n),terminal=/born|^x\d|conector/.test(n);
 const repeat=(num,fn)=>Array.from({length:num},(_,i)=>fn(i)).join('');
 return '<svg width="44" height="46" viewBox="0 0 48 48" stroke="#50617a" stroke-width="1.25" fill="#e7ecf4" stroke-linejoin="round" aria-hidden="true">'+
 (terminal?'<path d="M3 19h42v12H3z" fill="#c0ccdb"/>'+repeat(4,i=>'<g transform="translate('+(6+i*9)+' 6)"><rect width="9" height="36" rx="1.7"/><path d="M1 12h7v12H1" fill="#ced9e7"/><path d="M2 18h5" stroke="#667b91"/><circle cx="4.5" cy="6" r="2" fill="#fff"/><circle cx="4.5" cy="30" r="2" fill="#fff"/></g>'):
 relay?'<rect x="5" y="5" width="38" height="38" rx="3"/>'+repeat(3,i=>'<g transform="translate('+(8+i*11)+' 0)"><rect y="13" width="9.4" height="22" rx="1.5" fill="#fff"/><path d="M2 19h5v12H2z" fill="#bccde2"/><path d="M3 16h3" stroke="#2556d9" stroke-width="2"/><circle cx="5" cy="9" r="1.6"/><circle cx="5" cy="39" r="1.6"/></g>'):
 '<rect x="3" y="6" width="42" height="36" rx="2"/><path d="M4 13h40v22H4z" fill="#c8d5e7"/><path d="M9 17h23v14H9z" fill="#fff"/><path d="M13 21h14M13 25h8M36 19h5m-5 5h5m-5 5h5" stroke-width="2"/>'+repeat(7,i=>'<path d="M'+(8+i*5.3)+' 8v3m0 26v3"/>'))+'</svg>'
}
const esc=str=>String(str).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const colors=['#2367df','#008872','#8648cf','#d25d1d','#c63153','#283447','#a97908','#1687ad'];
const names=['Azul','Verde','Roxo','Laranja','Vermelho','Preto','Amarelo','Azul-claro'];

// sync.js provides the initial document and persists only committed edits.
let data, org = null, previous = [], next = [], view = { x: 0, y: 0, z: 1 };
let noticeTimer, wirePreview, drag = null, pinch = null;
const fingers = new Map();
const snap = () => JSON.stringify(data);
const id = () => crypto.randomUUID();
const box = n => ({ x: n.x, y: n.y, w: 234, h: 92 + 50 * Math.max(n.L.length, n.R.length), id: n.id });
const same = (a,b) => a && b && a.id === b.id && a.s === b.s && a.i === b.i;
const node = p => data.nodes.find(n => n.id === p.id);
const portname = p => node(p).name + ' · ' + node(p)[p.s][p.i];

function xy(p) {
  const n = node(p);
  return {
    x: n.x + (p.s === 'L' ? 1 : 233), y: n.y + 113 + 50 * p.i,
    side: p.s === 'L' ? 'left' : 'right', id: n.id
  };
}

function notice(message) {
  $('notice').hidden = false;
  $('notice').textContent = message;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 3800);
}

function save() {
  window.persistMap(snap());
}

function read(raw) {
  return window.validateWiringMap(JSON.parse(raw));
}

function changed(before, adjust = false) {
  if (before !== snap()) {
    try {
      window.validateWiringMap(data);
    } catch (error) {
      data = JSON.parse(before);
      org = null;
      draw();
      notice(error.message);
      return;
    }
    previous.push(before);
    if (previous.length > 75) previous.shift();
    next = [];
    save();
  }
  org = null;
  draw();
  if (adjust) fit();
}

function replace(d) {
  const before = snap();
  data = d;
  changed(before, true);
}

function historyStep(from, to) {
  if (!from.length || drag) return;
  to.push(snap());
  data = JSON.parse(from.pop());
  org = null;
  save();
  draw();
  fit();
}

$('undo').onclick = () => historyStep(previous, next);
$('redo').onclick = () => historyStep(next, previous);

// Rounded corners stay inside the adjacent straight segments.
function path(points) {
  let d = `M${points[0].x},${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const u = points[i-1], v = points[i], w = points[i+1];
    const r = Math.min(10, Math.hypot(u.x-v.x, u.y-v.y)/2, Math.hypot(w.x-v.x, w.y-v.y)/2);
    const near = p => (v.x + Math.sign(p.x-v.x)*r) + ',' + (v.y + Math.sign(p.y-v.y)*r);
    d += ` L${near(u)} Q${v.x},${v.y} ${near(w)}`;
  }
  const end = points.at(-1);
  return d + ` L${end.x},${end.y}`;
}

function labelPosition(points, width, boxes, labels) {
  const options = points.slice(1).map((p,k) => {
    const q = points[k], horizontal = p.y === q.y;
    const x = (p.x+q.x)/2, y = (p.y+q.y)/2;
    let score = horizontal ? Math.abs(p.x-q.x) : Math.abs(p.y-q.y)*.5;
    if (horizontal && score > width+8) score += 200;
    if (boxes.some(o => x>o.x-width/2-4 && x<o.x+o.w+width/2+4 && y>o.y-14 && y<o.y+o.h+14)) score -= 1000;
    if (labels.some(l => Math.abs(x-l.x)<(width+l.width)/2+5 && Math.abs(y-l.y)<28)) score -= 500;
    return { x, y, score, width };
  });
  return options.sort((a,b) => b.score-a.score)[0] || { ...points[0], width };
}

function drawLinks() {
  const boxes = data.nodes.map(box), labels = [];
  svg.innerHTML = data.wires.map((w,i) => {
    const pts = routeWire(xy(w.a), xy(w.b), boxes, i);
    const d = path(pts), paint = colors[w.c];
    const label = w.name.length > 13 ? w.name.slice(0,12)+'…' : w.name;
    const width = label.length*8.5+18;
    const pos = labelPosition(pts, width, boxes, labels);
    labels.push(pos);
    const title = esc(`${w.name} • De ${portname(w.a)} para ${portname(w.b)}`);
    return `<g class="link" tabindex="0" data-wire="${i}" role="button" aria-label="${title}">
      <title>${title}</title>
      <path d="${d}" fill="none" stroke="transparent" stroke-width="20"/>
      <path d="${d}" stroke-width="7" fill="none" stroke="#f6f8fc"/>
      <path class="trace" d="${d}" stroke="${paint}" stroke-width="3" fill="none"/>
      <g transform="translate(${pos.x} ${pos.y})">
        <rect x="${-width/2}" y="-13" width="${width}" height="26" rx="7" fill="white" stroke="${paint}"/>
        <text text-anchor="middle" y="5" fill="${paint}" font-family="monospace" font-size="14" font-weight="bold">${esc(label)}</text>
      </g>
    </g>`;
  }).join('') + '<path id="trail" fill="none" stroke-width="2.5" stroke="#2556d9" stroke-dasharray="6 5" pointer-events="none"/>';
  wirePreview = $('trail');
}

svg.onclick = e => {
  const g = e.target.closest('[data-wire]');
  if (g) editWire(data.wires[+g.dataset.wire]);
};
svg.onkeydown = e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    e.target.closest('.link')?.dispatchEvent(new MouseEvent('click', {bubbles:true}));
  }
};

function choose(p) {
  if (!org) {
    org = p;
    selection();
    return;
  }
  if (same(org,p)) return cancel();
  if (data.wires.some(w => same(w.a,org) && same(w.b,p) || same(w.b,org) && same(w.a,p))) {
    notice('Esses terminais já estão ligados.');
    return cancel();
  }
  if (data.wires.length >= 1000) {
    notice('O diagrama já possui 1.000 fios.');
    return cancel();
  }
  const before = snap(), usedNames = new Set(data.wires.map(w => w.name));
  let num = 1;
  const label = () => 'F' + String(num).padStart(2,'0');
  while (usedNames.has(label())) num++;
  const wire = { a: org, b: p, name: label(), id: id(), c: (num-1) % colors.length };
  data.wires.push(wire);
  changed(before);
  if (data.wires.includes(wire)) notice(wire.name + ' criado. Clique no fio para editar.');
}

function selection() {
  const h = $('hint');
  h.classList.toggle('selected', !!org);
  if (!data.nodes.length) {
    h.innerHTML = '<button type="button" id="start">' + icon('plus') + 'Adicionar primeiro componente</button>';
    $('start').onclick = () => editNode(null);
  } else if (org) {
    h.innerHTML = icon('pointer',17) + `<span>${esc(portname(org))} · Clique no destino</span>
      <button title="Cancelar ligação" aria-label="Cancelar ligação">${icon('close',17)}</button>`;
    h.querySelector('button').onclick = cancel;
  } else h.innerHTML = icon('pointer',17) + 'Clique em um terminal para iniciar um fio';
  document.querySelectorAll('.pin').forEach(el => {
    const active = !!same(el.p,org);
    el.classList.toggle('active',active);
    el.setAttribute('aria-pressed',active);
  });
  wirePreview?.removeAttribute('d');
}

function cancel() {
  org = null;
  if (data) selection();
}

function draw() {
  $('title').textContent = data.title;
  $('title').title = data.title;
  $('undo').disabled = !previous.length;
  $('redo').disabled = !next.length;
  world.querySelectorAll('.device').forEach(n => n.remove());
  const portKey = p => p.id + ':' + p.s + p.i;
  const occupied = new Map();
  for (const wire of data.wires) {
    for (const p of [wire.a,wire.b]) {
      const key = portKey(p);
      if (!occupied.has(key)) occupied.set(key, wire.c);
    }
  }
  for (const n of data.nodes) {
    const el = document.createElement('section');
    el.className = 'device';
    el.dataset.id = n.id;
    el.style.left = n.x+'px';
    el.style.top = n.y+'px';
    el.innerHTML = `<div class="deviceHead" title="Arraste para mover">
      ${illustration(n.name+' '+n.desc)}
      <div class="headtext"><b>${esc(n.name)}</b><small>${esc(n.desc)}</small></div>
      <div class="deviceTools">
        <button title="Editar componente" aria-label="Editar ${esc(n.name)}">${icon('edit',16)}</button>
      </div>
    </div><div class="ports"></div>`;
    el.querySelector('button').onclick = () => editNode(n);
    if (window.validateWiringMap.photoIds(n).length) el.querySelector('.deviceTools').append(photoGallery.button(n));
    for (let i=0; i<Math.max(n.L.length,n.R.length); i++) {
      const row = document.createElement('div');
      row.className = 'portrow';
      for (const s of ['L','R']) {
        if (!n[s][i]) continue;
        const p = { id:n.id, s, i }, btn = document.createElement('button');
        const color = occupied.get(portKey(p));
        btn.p = p;
        btn.className = 'pin ' + (s==='R' ? 'right' : 'left') + (color!==undefined ? ' used' : '');
        btn.title = portname(p);
        btn.setAttribute('aria-label', btn.title);
        if (color !== undefined) btn.style.setProperty('--port', colors[color]);
        btn.innerHTML = '<i></i><span>' + esc(n[s][i]) + '</span>';
        btn.onclick = () => choose(p);
        row.append(btn);
      }
      el.lastElementChild.append(row);
    }
    world.append(el);
  }
  drawLinks();
  selection();
}

function modal(title, body, submit, del, label = 'Salvar') {
  cancel();
  form.innerHTML = `<h2 id="modalTitle">${esc(title)}</h2>${body}
    <p class="small error" id="error" role="alert" hidden></p>
    <div class="actions">
      ${del ? '<button class="danger" type="button" id="del">Excluir</button>' : ''}
      <button type="button" id="cancel">Cancelar</button>
      <button class="primary" type="submit">${esc(label)}</button>
    </div>`;
  $('cancel').onclick = () => dlg.close();
  if (del) $('del').onclick = del;
  form.onsubmit = e => { e.preventDefault(); submit(); };
  if (!dlg.open) dlg.showModal();
  (form.querySelector('input') || $('cancel')).focus();
}

const field = (label,k,value='',hint='',max=40) =>
  `<label>${esc(label)}<input type="text" id="${k}" maxlength="${max}" value="${esc(value)}" placeholder="${esc(hint)}"></label>`;
const val = k => $(k).value.trim();

function fail(message) {
  $('error').hidden = false;
  $('error').textContent = message;
}

function confirmAction(title, message, go, label) {
  modal(title, '<p class="small">'+esc(message)+'</p>', () => { dlg.close(); go(); }, null, label);
}

$('name').onclick = () => {
  modal('Nome do diagrama', field('Nome','doc',data.title,'Ex. Painel principal',70), () => {
    if (!val('doc')) return fail('Informe o nome.');
    const old = snap();
    data.title = val('doc');
    dlg.close();
    changed(old);
  });
  $('doc').select();
};

function editWire(w) {
  let c = w.c;
  const body = `<div class="endpoints">
    <span><small>Origem</small><b>${esc(portname(w.a))}</b></span><i></i>
    <span><small>Destino</small><b>${esc(portname(w.b))}</b></span>
  </div>${field('Identificação','wireName',w.name,'Ex. F01',32)}
  <div class="fieldtitle">Cor do traço<div id="colors" class="colors"></div></div>`;
  modal('Editar fio', body, () => {
    if (!val('wireName')) return fail('Informe a identificação do fio.');
    const old = snap();
    w.name = val('wireName');
    w.c = c;
    dlg.close();
    changed(old);
  }, () => confirmAction('Excluir '+w.name+'?',portname(w.a)+' → '+portname(w.b), () => {
    const old = snap();
    data.wires = data.wires.filter(v => v!==w);
    changed(old);
  },'Excluir'));
  function palette() {
    $('colors').innerHTML = colors.map((s,k) =>
      `<button type="button" title="${names[k]}" aria-label="${names[k]}" aria-pressed="${k===c}"
        class="${k===c?'on':''}" style="--paint:${s}">${k===c?icon('check',17):''}</button>`).join('');
    Array.from($('colors').children).forEach((b,k) => b.onclick = () => { c = k; palette(); });
  }
  palette();
  $('wireName').select();
}

function position(n) {
  const candidate = box(n);
  const cx = (desk.clientWidth/2-view.x)/view.z-candidate.w/2;
  const cy = (desk.clientHeight/2-view.y)/view.z-candidate.h/2;
  const spots = [{ x:cx, y:cy }];
  for (const m of data.nodes) {
    const b = box(m);
    spots.push({x:b.x+400,y:b.y}, {x:b.x-400,y:b.y}, {x:b.x,y:b.y+b.h+115}, {x:b.x,y:b.y-candidate.h-115});
  }
  const cost = p => Math.hypot(p.x-cx, (p.y-cy)*(desk.clientWidth/desk.clientHeight));
  const best = spots.filter(p => data.nodes.every(m => {
    const b = box(m);
    return p.x>=b.x+b.w+50 || p.x+candidate.w+50<=b.x || p.y>=b.y+b.h+50 || p.y+candidate.h+50<=b.y;
  })).sort((a,b) => cost(a)-cost(b))[0];
  n.x = Math.round(best.x);
  n.y = Math.round(best.y);
}

// Prefer named terminals over positions, including when moving a pin to the other side.
// If a pin was simply renamed in place, retain its index. Confirm removal of orphaned wires.
function remapPort(p, n, v) {
  if (p.id !== n.id) return p;
  let s = p.s;
  const other = s === 'L' ? 'R' : 'L', label = n[s][p.i];
  let i = v[s].indexOf(label);
  if (i < 0 && v[other].includes(label) && !n[other].includes(label)) {
    s = other;
    i = v[s].indexOf(label);
  }
  if (i<0 && n[s].length===v[s].length && !n[s].includes(v[s][p.i]) && !n[other].includes(v[s][p.i])) i = p.i;
  return i<0 ? null : { ...p, s, i };
}

function editNode(n, pasted = []) {
  if (!n && data.nodes.length >= 200) return notice('O diagrama já possui 200 componentes.');
  // Se um envio falhar, as fotos já recebidas continuam ligadas a este cadastro.
  const componentId = n?.id || id();
  const terminals = s => n ? n[s].join(', ') : '';
  const body = field('Identificação','tag',n?.name||'','Ex. K1',24)
    + field('Descrição (opcional)','desc',n?.desc||'','Ex. Interface',60)
    + '<p class="small">Separe os terminais por vírgula. Você pode usar só um lado.</p>'
    + field('Terminais à esquerda','left',terminals('L'),'Ex. IN1, IN2, IN3',2816)
    + field('Terminais à direita','right',terminals('R'),'Ex. OUT1, OUT2, OUT3',2816)
    + componentPhotos.fields;
  const del = n && (() => confirmAction('Excluir '+n.name+'?', 'Os fios ligados a este componente também serão excluídos.', () => {
    const old = snap();
    data.nodes = data.nodes.filter(o => o!==n);
    data.wires = data.wires.filter(w => w.a.id!==n.id && w.b.id!==n.id);
    changed(old);
  }, 'Excluir'));
  modal(n ? 'Editar componente' : 'Novo componente', body, () => {
    const split = k => val(k).split(/[,;]+/).map(s => s.trim()).filter(Boolean);
    const v = { id:componentId, name:val('tag'), desc:val('desc'), L:split('left'), R:split('right'), x:n?.x||0, y:n?.y||0 };
    if (!v.name) return fail('Informe a identificação.');
    if (data.nodes.some(o => o!==n && o.name.toLowerCase()===v.name.toLowerCase())) return fail('Já existe um componente com essa identificação.');
    if (!v.L.length && !v.R.length) return fail('Informe pelo menos um terminal.');
    if (v.L.length > 128 || v.R.length > 128) return fail('Use até 128 terminais por lado.');
    if ([v.L,v.R].some(a => new Set(a).size !== a.length)) return fail('Há terminais repetidos no mesmo lado.');
    if ([...v.L,...v.R].some(s => s.length > 20)) return fail('Use até 20 caracteres por terminal.');
    const old = snap();
    const wires = n ? data.wires.map(w => ({ ...w, a:remapPort(w.a,n,v), b:remapPort(w.b,n,v) }))
      .filter(w => w.a && w.b) : data.wires;
    const count = data.wires.length - wires.length;
    if (count && !window.confirm(count+' fio(s) perderão um terminal e serão excluídos. Deseja continuar?')) return;
    photo.commit(v, () => {
      if (n) {
        data.nodes[data.nodes.indexOf(n)] = v;
        data.wires = wires;
      } else {
        position(v);
        data.nodes.push(v);
      }
      dlg.close();
      changed(old, !n);
    });
  }, del, n ? 'Salvar' : 'Adicionar');
  const photo = componentPhotos.attach(n, pasted);
}

$('newBlock').onclick = () => editNode(null);

function transform() {
  const {x,y,z} = view;
  world.style.transform = `translate(${x}px,${y}px) scale(${z})`;
  desk.style.backgroundPosition = `${x}px ${y}px`;
  let grid = 22*z;
  while (grid < 14) grid *= 2;
  desk.style.backgroundSize = `${grid}px ${grid}px`;
  $('percent').textContent = Math.round(100*z)+'%';
}

function fit() {
  if (!data) return;
  const w = desk.clientWidth, h = desk.clientHeight, bs = data.nodes.map(box);
  if (!bs.length) {
    view = { x:w/2, y:h/2, z:1 };
    transform();
    return;
  }
  const l = Math.min(...bs.map(b=>b.x)), r = Math.max(...bs.map(b=>b.x+b.w));
  const t = Math.min(...bs.map(b=>b.y)), b = Math.max(...bs.map(b=>b.y+b.h));
  const z = Math.max(.06, Math.min(1.14, (w-(w<660?52:110))/(r-l+56), (h-(w<660?130:177))/(b-t+46)));
  view = { x:(w-z*(l+r))/2, y:(h-z*(t+b))/2, z };
  transform();
}

function zoom(z, x=desk.clientWidth/2, y=desk.clientHeight/2) {
  z = Math.min(3, Math.max(.06, z));
  const k = z/view.z;
  view = { x:x-(x-view.x)*k, y:y-(y-view.y)*k, z };
  transform();
}

$('fit').onclick = fit;
$('percent').onclick = () => zoom(1);
$('more').onclick = () => zoom(view.z*1.22);
$('less').onclick = () => zoom(view.z/1.22);
window.addEventListener('resize',fit);
const at = e => ({ x:e.clientX-desk.getBoundingClientRect().left, y:e.clientY-desk.getBoundingClientRect().top });
desk.onwheel = e => {
  e.preventDefault();
  const p = at(e);
  zoom(view.z * Math.exp(-e.deltaY*.0015), p.x, p.y);
};

function pair() {
  const [a,b] = [...fingers.values()];
  return { x:(a.x+b.x)/2, y:(a.y+b.y)/2, d:Math.hypot(a.x-b.x,a.y-b.y)||1 };
}

desk.onpointerdown = e => {
  if (!data || e.button!==0 || e.target.closest('.floating, #save')) return;
  const p = at(e);
  fingers.set(e.pointerId,p);
  if (fingers.size===2) {
    finishDrag(true);
    pinch = pair();
    return;
  }
  if (e.target.closest('button,.link') || fingers.size!==1) return;
  const el = e.target.closest('.device'), n = el && data.nodes.find(o => o.id === el.dataset.id);
  if (n && !e.target.closest('.deviceHead')) return;
  const u = n || view;
  drag = { id:e.pointerId, p, el, n, x:u.x, y:u.y, old:n?snap():null, moved:false };
  desk.setPointerCapture(e.pointerId);
};

desk.onpointermove = e => {
  const p = at(e);
  if (fingers.has(e.pointerId)) fingers.set(e.pointerId,p);
  if (pinch && fingers.size===2) {
    const q = pair();
    view.x += q.x-pinch.x;
    view.y += q.y-pinch.y;
    zoom(view.z*q.d/pinch.d, q.x, q.y);
    pinch = q;
    return;
  }
  if (org && e.pointerType==='mouse' && !drag) {
    const s = xy(org), x = (p.x-view.x)/view.z, y = (p.y-view.y)/view.z;
    const turn = s.x+(s.side==='right'?30:-30);
    wirePreview.setAttribute('d', path([s,{x:turn,y:s.y},{x:turn,y},{x,y}]));
  }
  if (!drag || drag.id!==e.pointerId) return;
  const dx = p.x-drag.p.x, dy = p.y-drag.p.y;
  if (!drag.moved && Math.hypot(dx,dy)<4) return;
  drag.moved = true;
  const {n,el} = drag;
  if (n) {
    n.x = Math.round(drag.x+dx/view.z);
    n.y = Math.round(drag.y+dy/view.z);
    el.classList.add('moving');
    el.style.left = n.x+'px';
    el.style.top = n.y+'px';
    drawLinks();
  } else {
    view.x = drag.x+dx;
    view.y = drag.y+dy;
    transform();
  }
};

function finishDrag(keep) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.moved && d.n) {
    const a = box(d.n);
    if (data.nodes.some(n => {
      if (n===d.n) return false;
      const b = box(n);
      return a.x<b.x+b.w+20 && a.x+a.w+20>b.x && a.y<b.y+b.h+12 && a.y+a.h+12>b.y;
    })) {
      d.n.x = d.x;
      d.n.y = d.y;
      notice('Deixe um espaço entre os componentes.');
    }
    changed(d.old);
  } else if (!d.moved && !d.n && !keep) cancel();
}

for (const ev of ['pointerup','pointercancel']) {
  window.addEventListener(ev,e => {
    fingers.delete(e.pointerId);
    if (fingers.size<2) pinch = null;
    if (drag?.id===e.pointerId) finishDrag(false);
  });
}
desk.onpointerleave = () => wirePreview?.removeAttribute('d');

function menu(open) {
  $('fileMenu').hidden = !open;
  $('files').setAttribute('aria-expanded',open);
}

$('files').onclick = () => menu($('fileMenu').hidden);
document.addEventListener('click',e => { if (!e.target.closest('#files')) menu(false); });

$('export').onclick = () => {
  const a = document.createElement('a');
  // O arquivo portátil não leva fotos privadas nem referências a outro diagrama.
  const drawing = JSON.stringify(data, (key,value) => key === 'fotoId' || key === 'fotoIds' ? undefined : value);
  if (data.nodes.some(n => window.validateWiringMap.photoIds(n).length)) notice('A cópia JSON contém só o desenho. As fotos ficam no sistema.');
  a.href = URL.createObjectURL(new Blob([drawing], {type:'application/json'}));
  a.download = data.title.replace(/[^a-z0-9á-ú \-_]/gi,'_')+'.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href),10000);
};

$('import').onclick = () => $('load').click();
$('load').onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;
  e.target.value = '';
  if (f.size > 1024*1024) return notice('Use um arquivo de até 1 MB.');
  try {
    const diagram = read(await f.text());
    const photos = new Map(data.nodes.map(n => [n.id, window.validateWiringMap.photoIds(n)]));
    for (const node of diagram.nodes) {
      window.validateWiringMap.setPhotoIds(node, photos.get(node.id) || []);
    }
    confirmAction('Importar diagrama?',
      `“${diagram.title}” substituirá “${data.title}” nesta máquina. Somente componentes com o mesmo identificador interno manterão as fotos. A alteração será salva automaticamente. Você poderá desfazer nesta sessão.`,
      () => replace(diagram), 'Importar');
  } catch (error) {
    notice(error instanceof SyntaxError ? 'Use um arquivo JSON do Mapa de fios.' : error.message);
  }
};

document.addEventListener('keydown',e => {
  if (!data || desk.inert || dlg.open || $('photoViewer').open || drag) return;
  if (e.key==='Escape') {
    menu(false);
    cancel();
  }
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && ['z','y','s'].includes(k)) {
    e.preventDefault();
    $(k==='s' ? 'save' : e.shiftKey || k==='y' ? 'redo' : 'undo').click();
  }
});
