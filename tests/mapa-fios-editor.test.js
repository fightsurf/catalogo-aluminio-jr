'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = p => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function editor(t, put) {
  const dom = new JSDOM(source('views/maquinas/editor.html'), {
    url: 'https://example.test/maquinas/7/diagramas/42', runScripts: 'outside-only'
  });
  t.after(() => dom.window.close());
  const { window: w } = dom;
  w.TextEncoder = TextEncoder;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const get = id => w.document.getElementById(id);
  Object.defineProperties(get('desk'), {clientWidth:{value:1130},clientHeight:{value:720}});
  const calls = [];
  w.fetch = async (url, options) => {
    assert.equal(url, '/api/maquinas/7/diagramas/42');
    const record = { id: 42, maquina_id: 7, maquina_nome: 'Teste', versao: 3 };
    if (options.method === 'GET') {
      return Response.json({ ...record, documento:{ title:'Principal', nodes:[], wires:[] } });
    }
    assert.equal(options.method, 'PUT');
    const body = JSON.parse(options.body);
    calls.push(body);
    if (put) return put(body, calls.length);
    return Response.json({ ...record, versao:body.versao+1 });
  };
  for (const el of w.document.querySelectorAll('script[src]')) {
    const contents = source('public' + el.getAttribute('src'));
    const script = new (require('node:vm').Script)(contents, { filename:el.src });
    script.runInContext(dom.getInternalVMContext());
  }
  await tick();
  assert.equal(get('machine').textContent, 'Teste');
  assert.equal(get('desk').hasAttribute('inert'), false);
  assert.equal(calls.length, 0, 'abrir a página não escreve no banco');
  const add = (name, side, terminals) => {
    get('newBlock').click();
    get('tag').value = name;
    get(side).value = terminals;
    get('form').requestSubmit();
    assert.equal(get('dialog').open, false);
  };
  return { w, calls, get, add };
}

test('salva em sequência somente a última edição pendente, incluindo as duas pontas do fio', async t => {
  let finish;
  const {w,calls,get,add} = await editor(t, async (body,n) => {
    if (n === 1) await new Promise(resolve => { finish = resolve; });
    return Response.json({id:42, maquina_id:7, versao:body.versao+1});
  });
  add('CLP','right','Q0, Q1');
  add('Interface','left','IN1, IN2');
  w.document.querySelector('[aria-label="CLP · Q1"]').click();
  w.document.querySelector('[aria-label="Interface · IN1"]').click();
  assert.equal(calls.length,1);
  assert.equal(get('save').dataset.state,'saving');
  finish();
  await tick();
  assert.deepEqual(calls.map(c=>c.versao),[3,4]);
  const doc = calls[1].documento;
  assert.equal(doc.nodes.length,2);
  assert.equal(doc.wires.length,1);
  assert.deepEqual(doc.wires[0].a,{id:doc.nodes[0].id,s:'R',i:1});
  assert.deepEqual(doc.wires[0].b,{id:doc.nodes[1].id,s:'L',i:0});
  assert.equal(get('save').dataset.state,'saved');
  get('undo').click();
  await tick();
  assert.equal(calls[2].documento.wires.length,0);
  assert.equal(calls[2].versao,5);
  get('redo').click();
  await tick();
  assert.deepEqual(calls[3].documento,doc);
});

test('conflito preserva o desenho e não sobrescreve a outra edição', async t => {
  const {calls,get,add} = await editor(t, () => Response.json({codigo:'VERSAO_DIVERGENTE'},{status:409}));
  add('X1','left','1, 2');
  await tick();
  assert.equal(get('save').dataset.state,'conflict');
  assert.ok(get('copyDraft'));
  get('cancel').click();
  add('X2','right','3');
  await tick();
  assert.equal(calls.length,1);
  assert.equal(get('world').querySelectorAll('.device').length,2);
});

test('falha de conexão sinaliza pendência e repete a gravação ao reconectar', async t => {
  const {w,calls,get,add} = await editor(t, (body,n) => {
    if (n === 1) throw Error('offline');
    return Response.json({id:42,maquina_id:7,versao:4});
  });
  add('B1','right','NO');
  await tick();
  assert.equal(get('save').dataset.state,'error');
  w.dispatchEvent(new w.Event('online'));
  await tick();
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(get('save').dataset.state,'saved');
});
