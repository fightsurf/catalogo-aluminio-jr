'use strict';

// Mesmo contrato do arquivo JSON exportado pelo protótipo. Reconstrói somente os
// campos conhecidos para gravação, inclusive quando o cliente envia dados extras.
(function (root) {
  function check(ok, message) {
    if (!ok) throw new Error(message);
  }

  function text(value, max, field, optional = false) {
    check(typeof value === 'string' && (optional || value.trim()) &&
      value.length <= max && !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value),
    field + ' inválido. Use até ' + max + ' caracteres.');
    return value;
  }

  function terminals(list) {
    check(Array.isArray(list) && list.length <= 128, 'Use até 128 terminais por lado.');
    const labels = list.map(v => text(v, 20, 'Terminal'));
    check(new Set(labels).size === labels.length, 'Há terminais repetidos no mesmo lado.');
    return labels;
  }

  // Um anexo mantém o formato dos diagramas já salvos. A ordem da lista é a da galeria.
  function photoIds(node) {
    return node?.fotoIds ?? (node?.fotoId === undefined ? [] : [node.fotoId]);
  }

  function setPhotoIds(node, ids) {
    delete node.fotoId;
    delete node.fotoIds;
    if (ids.length === 1) node.fotoId = ids[0];
    else if (ids.length > 1) node.fotoIds = ids.slice();
  }

  function validateWiringMap(doc) {
    check(doc && Array.isArray(doc.nodes) && Array.isArray(doc.wires), 'Formato de diagrama inválido.');
    check(doc.nodes.length <= 200 && doc.wires.length <= 1000, 'Limite de 200 componentes e 1.000 fios por diagrama.');
    const title = text(doc.title, 70, 'Título').trim();
    const byId = new Map(), names = new Set(), ids = new Set(), links = new Set();
    const nodes = doc.nodes.map(n => {
      check(n && [n.x, n.y].every(p => Number.isFinite(p) && Math.abs(p) <= 1000000), 'Posição de componente inválida.');
      const id = text(n.id, 80, 'Identificador'), name = text(n.name, 24, 'Nome do componente').trim();
      const desc = text(n.desc, 60, 'Texto da descrição', true);
      const L = terminals(n.L), R = terminals(n.R);
      check(L.length + R.length > 0, 'Componente sem terminais.');
      check(!byId.has(id) && !names.has(name.toLowerCase()), 'Componente repetido.');
      names.add(name.toLowerCase());
      const node = { id, name, desc, L, R, x: n.x, y: n.y };
      check(n.fotoIds === undefined || (Array.isArray(n.fotoIds) && n.fotoId === undefined),
        'Lista de fotos inválida.');
      const photos = photoIds(n);
      for (const ref of photos) {
        check(typeof ref === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(ref),
          'Identificador de foto inválido.');
      }
      check(new Set(photos).size === photos.length, 'Foto repetida no componente.');
      setPhotoIds(node, photos);
      byId.set(id, node);
      return node;
    });
    function endpoint(p) {
      check(p && byId.has(p.id) && (p.s === 'L' || p.s === 'R') &&
        Number.isInteger(p.i) && p.i >= 0 && p.i < byId.get(p.id)[p.s].length,
      'O fio aponta para um terminal inexistente.');
      return { id: p.id, s: p.s, i: p.i };
    }
    const wires = doc.wires.map(w => {
      check(w && Number.isInteger(w.c) && w.c >= 0 && w.c < 8, 'Cor de fio inválida.');
      const id = text(w.id, 80, 'Identificador do fio'), name = text(w.name, 32, 'Nome do fio');
      const a = endpoint(w.a), b = endpoint(w.b);
      const pair = [JSON.stringify(a), JSON.stringify(b)].sort();
      check(pair[0] !== pair[1], 'Escolha dois terminais diferentes.');
      const key = JSON.stringify(pair);
      check(!links.has(key) && !ids.has(id), 'Ligação repetida.');
      links.add(key);
      ids.add(id);
      return { id, name, c: w.c, a, b };
    });
    const clean = { title, nodes, wires };
    check(new TextEncoder().encode(JSON.stringify(clean)).length <= 1048576, 'O diagrama excede 1 MB.');
    return clean;
  }
  validateWiringMap.photoIds = photoIds;
  validateWiringMap.setPhotoIds = setPhotoIds;
  if (typeof module === 'object' && module.exports) module.exports = validateWiringMap;
  else root.validateWiringMap = validateWiringMap;
})(globalThis);
