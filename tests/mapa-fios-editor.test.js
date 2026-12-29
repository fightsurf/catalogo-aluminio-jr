'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const source = p => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

async function editor(t, put, documento = { title:'Principal', nodes:[], wires:[] }) {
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
      return Response.json({ ...record, documento });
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

function selecionarFotos(w, get, files) {
  const input = get('photoFile');
  Object.defineProperty(input, 'files', { value:files, configurable:true });
  input.dispatchEvent(new w.Event('change'));
}

function escolherFoto(w, get) {
  const file = new w.File(['foto-teste'], 'painel.png', {type:'image/png'});
  selecionarFotos(w, get, [file]);
  return file;
}

function colar(w, alvo, clipboardData) {
  const evento = new w.Event('paste', {bubbles:true, cancelable:true});
  Object.defineProperty(evento, 'clipboardData', {value:clipboardData});
  alvo.dispatchEvent(evento);
  return evento.defaultPrevented;
}

test('anexa, vê a foto pelo cabeçalho, remove e desfaz sem reenviar o arquivo', async t => {
  const { w, calls, get, add } = await editor(t);
  const fotoId = 'a2644000-8282-4431-8f6c-122de89f7051';
  const endpoint = '/api/maquinas/7/diagramas/42/fotos';
  const clickEdit = () => w.document.querySelector('.deviceHead button[title="Editar componente"]').click();
  const camera = () => w.document.querySelector('.deviceHead .viewPhoto');
  add('CLP','right','Q0');
  await tick();
  const id = calls[0].documento.nodes[0].id;
  assert.equal(camera(),null);
  const normal = w.fetch;
  const uploads = [];
  w.fetch = async (url, options) => {
    if (options.method !== 'POST') return normal(url, options);
    uploads.push({url, options});
    return Response.json({fotoId}, {status:201});
  };
  clickEdit();
  const file = escolherFoto(w, get);
  get('form').requestSubmit();
  await tick();
  assert.equal(uploads[0].url, endpoint+'?componente='+id);
  assert.equal(uploads[0].options.body, file);
  assert.equal(calls.at(-1).documento.nodes[0].fotoId, fotoId);
  assert.equal(camera().getAttribute('aria-label'),'Ver foto de CLP');
  camera().click();
  assert.equal(get('photoViewer').open,true);
  assert.equal(get('photoImage').getAttribute('src'),endpoint+'/'+fotoId);
  get('photoImage').dispatchEvent(new w.Event('load'));
  assert.equal(get('photoImage').hidden,false);
  get('photoClose').click();
  assert.equal(get('photoViewer').open,false);
  clickEdit();
  get('tag').value = 'CLP2';
  get('form').requestSubmit();
  await tick();
  assert.equal(calls.at(-1).documento.nodes[0].fotoId, fotoId);
  clickEdit();
  get('photoRemove').click();
  get('form').requestSubmit();
  await tick();
  assert.equal(camera(), null);
  assert.ok(!('fotoId' in calls.at(-1).documento.nodes[0]));
  get('undo').click();
  await tick();
  assert.equal(calls.at(-1).documento.nodes[0].fotoId, fotoId);
  assert.equal(camera().getAttribute('aria-label'),'Ver foto de CLP2');
  assert.equal(uploads.length,1);
});

test('erro e cancelamento durante o envio não alteram o desenho nem outro cadastro', async t => {
  const { w, calls, get } = await editor(t);
  w.fetch = async () => Response.json({ erro:'Imagem inválida.' }, { status:400 });
  get('newBlock').click();
  get('tag').value = 'K1';
  get('left').value = '1';
  escolherFoto(w, get);
  get('form').requestSubmit();
  await tick();
  assert.equal(get('dialog').open,true);
  assert.equal(get('error').textContent, 'Imagem inválida.');
  assert.equal(get('tag').value, 'K1');
  let finish;
  w.fetch = () => new Promise(resolve => { finish = resolve; });
  get('form').requestSubmit();
  get('cancel').click();
  get('newBlock').click();
  get('tag').value = 'K2';
  finish(Response.json({fotoId:'a2644000-8282-4431-8f6c-122de89f7051'},{status:201}));
  await tick();
  assert.equal(get('tag').value,'K2');
  assert.equal(get('world').querySelectorAll('.device').length,0);
  assert.equal(calls.length,0);
});

const fotos = [
  'd7863570-c0db-44d9-83a5-6a31b7478d69',
  '8e369a6b-d5d3-4ac4-b16f-6560731b8804',
  '0d887f8d-6912-4c36-bd86-07c83deb6509'
];

test('seleciona várias fotos, acrescenta uma colada e navega na ordem por botões e teclado', async t => {
  const { w, calls, get, add } = await editor(t);
  add('CLP','right','Q0');
  await tick();
  const endpoint = '/api/maquinas/7/diagramas/42/fotos';
  const editar = () => w.document.querySelector('.deviceHead button[title="Editar componente"]').click();
  const lista = () => get('photoList').querySelectorAll('.photoItem');
  const normal = w.fetch, uploads = [];
  w.fetch = async (url, options) => {
    if (options.method !== 'POST') return normal(url, options);
    uploads.push(options.body);
    return Response.json({fotoId:fotos[uploads.length-1]}, {status:201});
  };
  const frente = new w.File(['1'], 'frente.jpg', {type:'image/jpeg'});
  const lado = new w.File(['2'], 'lado.webp', {type:'image/webp'});
  const placa = new w.File(['3'], 'image.png', {type:'image/png'});
  editar();
  assert.ok(get('photoFile').multiple);
  selecionarFotos(w, get, [frente, lado]);
  assert.equal(lista().length, 2);
  const item = {kind:'file', type:placa.type, getAsFile:() => placa};
  assert.equal(colar(w, get('tag'), {items:[item], files:[placa]}), true);
  assert.equal(lista().length, 3, 'a mesma imagem em items e files deve entrar uma vez');
  assert.equal(uploads.length, 0);
  get('form').requestSubmit();
  await tick();
  assert.deepEqual(uploads.map(f => f.name), ['frente.jpg','lado.webp','image.png']);
  assert.deepEqual(calls.at(-1).documento.nodes[0].fotoIds, fotos);
  assert.equal(calls.at(-1).documento.nodes[0].fotoId, undefined);

  w.document.querySelector('.viewPhoto').click();
  const viewer = get('photoViewer');
  assert.equal(get('photoNav').hidden, false);
  const conferir = i => {
    assert.equal(viewer.open, true);
    assert.equal(get('photoCount').textContent, (i+1)+' de 3');
    assert.equal(get('photoImage').getAttribute('src'), endpoint+'/'+fotos[i]);
  };
  conferir(0);
  get('photoPrev').click();
  conferir(2);
  get('photoNext').click();
  conferir(0);
  viewer.dispatchEvent(new w.KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true}));
  conferir(1);
  get('photoImage').dispatchEvent(new w.Event('error'));
  assert.equal(get('photoStatus').hidden, false);
  viewer.dispatchEvent(new w.KeyboardEvent('keydown', {key:'ArrowLeft', bubbles:true}));
  conferir(0);
  get('photoImage').dispatchEvent(new w.Event('load'));
  assert.equal(get('photoStatus').hidden, true);
  get('photoStage').dispatchEvent(new w.TouchEvent('touchstart', {touches:[{clientX:140,clientY:100}]}));
  get('photoStage').dispatchEvent(new w.TouchEvent('touchend', {changedTouches:[{clientX:20,clientY:106}]}));
  conferir(1);
  get('photoClose').click();
  assert.equal(calls.length, 2, 'navegar não deve gravar o diagrama');

  editar();
  lista()[1].querySelector('.photoRemove').click();
  get('form').requestSubmit();
  await tick();
  assert.deepEqual(calls.at(-1).documento.nodes[0].fotoIds, [fotos[0], fotos[2]]);
  editar();
  lista()[0].querySelector('.photoRemove').click();
  get('form').requestSubmit();
  await tick();
  assert.equal(calls.at(-1).documento.nodes[0].fotoId, fotos[2]);
  assert.equal(calls.at(-1).documento.nodes[0].fotoIds, undefined);
  get('undo').click();
  await tick();
  assert.deepEqual(calls.at(-1).documento.nodes[0].fotoIds, [fotos[0], fotos[2]]);
  assert.equal(uploads.length, 3);
});

test('Ctrl+V mantém a colagem de texto e descarta anexos ao cancelar o formulário', async t => {
  const { w, get, calls } = await editor(t);
  const arquivo = new w.File(['foto'], 'foto.png', {type:'image/png'});
  const clipboard = {items:[{kind:'file', type:arquivo.type, getAsFile:() => arquivo}], files:[]};
  assert.equal(colar(w, w.document, clipboard), false);
  get('newBlock').click();
  assert.equal(colar(w, get('desc'), {items:[{kind:'string', type:'text/plain'}], files:[]}), false);
  assert.equal(colar(w, get('desc'), clipboard), true);
  assert.equal(get('photoList').querySelectorAll('.photoItem').length, 1);
  get('cancel').click();
  assert.equal(colar(w, w.document, clipboard), false);
  get('name').click();
  assert.equal(colar(w, get('doc'), clipboard), false);
  get('cancel').click();
  get('newBlock').click();
  assert.equal(get('photoList').querySelectorAll('.photoItem').length, 0);
  assert.equal(calls.length, 0);
});

test('se o segundo envio falha, repete só a foto pendente e preserva o ID do novo componente', async t => {
  const { w, get, calls } = await editor(t);
  const normal = w.fetch, uploads = [];
  w.fetch = async (url, options) => {
    if (options.method !== 'POST') return normal(url, options);
    uploads.push({url, name:options.body.name});
    if (uploads.length === 2) return Response.json({erro:'Falha no envio.'}, {status:503});
    return Response.json({fotoId:uploads.length === 1 ? fotos[0] : fotos[1]}, {status:201});
  };
  get('newBlock').click();
  get('tag').value = 'K2';
  get('left').value = 'A1';
  escolherFoto(w, get);
  const arquivo = new w.File(['bobina'], 'bobina.png', {type:'image/png'});
  assert.equal(colar(w, get('form'), {items:[], files:[arquivo]}), true);
  get('form').requestSubmit();
  await tick();
  assert.equal(get('dialog').open, true);
  assert.equal(get('error').hidden, false);
  assert.equal(calls.length, 0);
  get('form').requestSubmit();
  await tick();
  assert.equal(calls.length, 1);
  const node = calls[0].documento.nodes[0];
  assert.deepEqual(node.fotoIds, fotos.slice(0,2));
  assert.deepEqual(uploads.map(u => u.name), ['painel.png','bobina.png','bobina.png']);
  assert.ok(uploads.every(u => u.url === '/api/maquinas/7/diagramas/42/fotos?componente='+node.id));
});

test('Ctrl+V na foto antiga abre a edição do componente certo e aguarda Salvar', async t => {
  const componente = {id:'c1',name:'K1',desc:'',L:['1'],R:[],x:0,y:0,fotoId:fotos[0]};
  const outro = {...componente, id:'c2',name:'K2',x:400,fotoId:fotos[2]};
  const { w, get, calls } = await editor(t, null, {title:'Painel',nodes:[outro, componente],wires:[]});
  const normal = w.fetch, envios = [];
  w.fetch = async (url, options) => {
    if (options.method !== 'POST') return normal(url, options);
    envios.push(url);
    return Response.json({fotoId:fotos[1]}, {status:201});
  };
  w.document.querySelector('[data-id="c1"] .viewPhoto').click();
  assert.equal(get('photoNav').hidden, true);
  const arquivo = new w.File(['foto'], 'tampa.png', {type:'image/png'});
  assert.equal(colar(w, get('photoViewer'), {files:[arquivo]}), true);
  assert.equal(get('photoViewer').open, false);
  assert.equal(get('dialog').open, true);
  assert.equal(get('tag').value, 'K1');
  assert.equal(get('photoList').querySelectorAll('.photoItem').length, 2);
  assert.equal(envios.length, 0);
  assert.equal(calls.length, 0);
  get('form').requestSubmit();
  await tick();
  assert.deepEqual(envios, ['/api/maquinas/7/diagramas/42/fotos?componente=c1']);
  assert.deepEqual(calls[0].documento.nodes[0], outro);
  assert.deepEqual(calls[0].documento.nodes[1].fotoIds, fotos.slice(0,2));
});

test('a cópia JSON omite fotos e a importação preserva somente a galeria local da mesma peça', async t => {
  const base = {id:'c1',name:'K1',desc:'',L:['1'],R:[],x:0,y:0};
  const { w, get, calls } = await editor(t, null, {
    title:'Painel',nodes:[{...base, fotoIds:fotos}],wires:[]
  });
  let copia;
  w.URL.createObjectURL = blob => { copia = blob; return 'blob:teste'; };
  w.HTMLAnchorElement.prototype.click = () => {};
  get('export').click();
  const json = await new Promise((resolve,reject) => {
    const reader = new w.FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(copia);
  });
  const doc = JSON.parse(json);
  assert.deepEqual(doc.nodes, [base]);
  doc.nodes.push({...base,id:'c2',name:'K2',x:400,fotoIds:fotos});
  const arquivo = {size:json.length, text:async () => JSON.stringify(doc)};
  Object.defineProperty(get('load'), 'files', {value:[arquivo]});
  get('load').dispatchEvent(new w.Event('change'));
  await tick();
  get('form').requestSubmit();
  await tick();
  assert.deepEqual(calls[0].documento.nodes[0].fotoIds, fotos);
  assert.equal(calls[0].documento.nodes[1].fotoIds, undefined);
  assert.equal(calls[0].documento.nodes[1].fotoId, undefined);
});
