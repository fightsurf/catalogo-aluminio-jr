'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const sharp = require('sharp');
const { PGlite } = require('@electric-sql/pglite');
const rotas = require('../src/routes/maquinas/mapa-fios.routes');
const { criarEstrutura } = require('../src/services/maquinas/mapa-fios.service');

const foto = (formato, largura = 80) => sharp({
  create: { width: largura, height: 48, channels: 3, background: '#1844ac' }
}).withMetadata().toFormat(formato).toBuffer();

function documento(fotoId, titulo = 'Painel') {
  return {
    title: titulo,
    nodes: [
      { id: 'c1', name: 'K1', desc: 'Relé', L: ['1'], R: ['2'], x: 20, y: 25, fotoId },
      { id: 'c2', name: 'K2', desc: '', L: ['1'], R: [], x: 390, y: 30 }
    ],
    wires: [{ id: 'w1', name: 'F01', c: 1, a: { id: 'c1', s: 'R', i: 0 }, b: { id: 'c2', s: 'L', i: 0 } }]
  };
}

test('Mapa de fios — fotos dos componentes no PostgreSQL', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const pool = {
    async query(sql, args) {
      if (!args && sql.trim().replace(/;$/, '').includes(';')) return db.exec(sql);
      const result = await db.query(sql, args);
      return { ...result, rowCount: result.affectedRows || result.rows.length };
    }
  };
  await criarEstrutura(pool);
  const app = express();
  app.use('/api/maquinas', (req, res, next) => {
    req.adminUser = 'teste';
    next();
  }, rotas(pool));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  async function api(method, path, body, status = 200, mime = 'application/json', origin = base) {
    const response = await fetch(base + '/api/maquinas' + path, {
      method, headers: { Origin: origin, 'Content-Type': mime },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body)
    });
    assert.equal(response.status, status, method + ' ' + path + ' retornou ' + response.status);
    if (response.headers.get('content-type')?.startsWith('image/jpeg')) {
      return Buffer.from(await response.arrayBuffer());
    }
    return response.json();
  }
  const obter = path => api('GET', path);
  const salvar = (path, versao, documento, status) => api('PUT', path, { versao, documento }, status);
  const enviar = (path, bytes, mime, status = 201, origin) =>
    api('POST', path + '/fotos?componente=c1', bytes, status, mime, origin);
  const maquina = await api('POST', '', { nome: 'Prensa' }, 201);
  const outra = await api('POST', '', { nome: 'Calandra' }, 201);
  async function novo(titulo, m = maquina) {
    const path = '/' + m.id + '/diagramas';
    const { id } = await api('POST', path, { titulo }, 201);
    return path + '/' + id;
  }

  await t.test('anexa antes de criar o componente, normaliza a foto e preserva o vínculo ao editar, remover e desfazer', async () => {
    const path = await novo('Painel');
    const original = await foto('jpeg', 3000);
    assert.ok((await sharp(original).metadata()).exif);
    const { fotoId } = await enviar(path, original, 'image/jpeg');
    assert.match(fotoId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
    const doc = documento(fotoId);
    await salvar(path, 1, doc);
    assert.deepEqual((await obter(path)).documento, doc);
    const url = path + '/fotos/' + fotoId;
    const imagem = await obter(url);
    assert.ok(Buffer.isBuffer(imagem));
    const meta = await sharp(imagem).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.ok(meta.width <= 2048 && meta.height <= 2048);
    assert.equal(meta.exif, undefined);
    doc.nodes[0].name = 'K3';
    doc.nodes[1].x = 405;
    await salvar(path, 2, doc);
    await criarEstrutura(pool);
    assert.deepEqual((await obter(path)).documento, doc);
    delete doc.nodes[0].fotoId;
    await salvar(path, 3, doc);
    assert.deepEqual((await obter(path)).documento, doc);
    doc.nodes[0].fotoId = fotoId;
    await salvar(path, 4, doc);
    assert.deepEqual((await obter(path)).documento, doc);
    assert.deepEqual(await obter(url), imagem);
  });

  await t.test('passa de uma foto para várias, preserva a ordem e permite remover uma e desfazer', async () => {
    const path = await novo('Galeria');
    const { fotoId: a } = await enviar(path, await foto('jpeg'), 'image/jpeg');
    const doc = documento(a, 'Galeria');
    const { id } = await salvar(path, 1, doc);
    const vinculadas = async () => (await db.query(
      'SELECT id FROM public.maquinas_diagramas_fotos WHERE diagrama_id=$1 AND desvinculada_em IS NULL ORDER BY id',
      [id])).rows.map(row => row.id);
    const { fotoId: b } = await enviar(path, await foto('png'), 'image/png');
    const { fotoId: c } = await enviar(path, await foto('webp'), 'image/webp');
    const { fotoId: d } = await api('POST', path + '/fotos?componente=c2', await foto('png'), 201, 'image/png');
    delete doc.nodes[0].fotoId;
    doc.nodes[0].fotoIds = [c, a, b];
    doc.nodes[1].fotoId = d;
    await salvar(path, 2, doc);
    assert.equal((await salvar(path, 2, doc)).versao, 3);
    assert.deepEqual((await obter(path)).documento, doc);
    assert.deepEqual(await vinculadas(), [a, b, c, d].sort());
    doc.nodes[0].fotoIds = [c, b];
    await salvar(path, 2, doc, 409);
    assert.deepEqual(await vinculadas(), [a, b, c, d].sort());
    await salvar(path, 3, doc);
    assert.deepEqual(await vinculadas(), [b, c, d].sort());
    assert.deepEqual((await obter(path)).documento, doc);
    doc.nodes[0].fotoIds = [c, a, b];
    await salvar(path, 4, doc);
    assert.deepEqual(await vinculadas(), [a, b, c, d].sort());
    doc.nodes[0].fotoIds = [b];
    await salvar(path, 5, doc);
    delete doc.nodes[0].fotoIds;
    doc.nodes[0].fotoId = b;
    assert.deepEqual((await obter(path)).documento, doc);
    assert.deepEqual(await vinculadas(), [b, d].sort());
  });

  await t.test('uma foto inválida, repetida ou de outro componente ou diagrama rejeita a galeria inteira', async () => {
    const path = await novo('Vínculos da galeria');
    const outro = await novo('Diagrama independente');
    const bytes = await foto('png');
    const { fotoId: a } = await enviar(path, bytes, 'image/png');
    const { fotoId: b } = await enviar(path, bytes, 'image/png');
    const { fotoId: alheia } = await api('POST', path + '/fotos?componente=c2', bytes, 201, 'image/png');
    const { fotoId: externa } = await enviar(outro, bytes, 'image/png');
    const doc = documento(a, 'Vínculos da galeria');
    await salvar(path, 1, doc);
    const antes = await obter(path);
    doc.nodes[0].fotoIds = [a, b];
    await salvar(path, 2, doc, 400);
    delete doc.nodes[0].fotoId;
    for (const invalida of [b, 'inválida', alheia, externa]) {
      doc.nodes[0].fotoIds = [b, invalida];
      await salvar(path, 2, doc, 400);
    }
    assert.deepEqual(await obter(path), antes);
    assert.deepEqual((await db.query(
      'SELECT id FROM public.maquinas_diagramas_fotos WHERE diagrama_id=$1 AND desvinculada_em IS NULL',
      [antes.id])).rows, [{ id: a }]);
  });

  await t.test('substitui PNG por WebP sem mudar os fios nem reutilizar o identificador da foto', async () => {
    const path = await novo('Potência');
    const primeira = await enviar(path, await foto('png'), 'image/png');
    const doc = documento(primeira.fotoId, 'Potência');
    await salvar(path, 1, doc);
    const segunda = await enviar(path, await foto('webp', 120), 'image/webp');
    assert.notEqual(primeira.fotoId, segunda.fotoId);
    doc.nodes[0].fotoId = segunda.fotoId;
    await salvar(path, 2, doc);
    assert.deepEqual((await obter(path)).documento, doc);
    const atual = await obter(path + '/fotos/' + segunda.fotoId);
    assert.equal((await sharp(atual).metadata()).format, 'jpeg');
  });

  await t.test('isola a leitura por máquina e diagrama e impede reatribuição a outro componente', async () => {
    const path = await novo('Teste de vínculo');
    const outro = await novo('Outro');
    const { fotoId } = await enviar(path, await foto('png'), 'image/png');
    const doc = documento(fotoId, 'Teste de vínculo');
    await salvar(path, 1, doc);
    const arquivo = '/fotos/' + fotoId;
    await api('GET', path.replace(/^\/\d+\//, '/' + outra.id + '/') + arquivo, undefined, 404);
    await api('GET', outro + arquivo, undefined, 404);
    const antes = await obter(outro);
    await salvar(outro, 1, documento(fotoId, 'Outro'), 400);
    assert.deepEqual(await obter(outro), antes);
    const original = await obter(path);
    delete doc.nodes[0].fotoId;
    doc.nodes[1].fotoId = fotoId;
    await salvar(path, 2, doc, 400);
    assert.deepEqual(await obter(path), original);
  });

  await t.test('a limpeza de uploads abandonados preserva fotos vinculadas e a versão que venceu um conflito', async () => {
    const path = await novo('Manutenção');
    const bytes = await foto('png');
    const vinculada = await enviar(path, bytes, 'image/png');
    const rascunho = await enviar(path, bytes, 'image/png');
    const doc = documento(vinculada.fotoId, 'Manutenção');
    await salvar(path, 1, doc);
    await salvar(path, 1, documento(rascunho.fotoId, 'Manutenção'), 409);
    assert.deepEqual((await obter(path)).documento, doc);
    // Avança só a idade dos registros de teste, sem alterar vínculos nulos.
    await db.query(
      "UPDATE public.maquinas_diagramas_fotos SET desvinculada_em = desvinculada_em - interval '25 hours' WHERE id IN ($1,$2)",
      [vinculada.fotoId, rascunho.fotoId]);
    // Mesmo antes da próxima limpeza, a referência expirada não pode ser reaproveitada.
    await api('GET', path + '/fotos/' + rascunho.fotoId, undefined, 404);
    await salvar(path, 2, documento(rascunho.fotoId, 'Manutenção'), 400);
    await enviar(path, bytes, 'image/png');
    assert.equal((await db.query('SELECT id FROM public.maquinas_diagramas_fotos WHERE id=$1',
      [rascunho.fotoId])).rows.length, 0);
    assert.ok(Buffer.isBuffer(await obter(path + '/fotos/' + vinculada.fotoId)));
    await api('GET', path + '/fotos/' + rascunho.fotoId, undefined, 404);
    await salvar(path, 2, documento(rascunho.fotoId, 'Manutenção'), 400);
    assert.deepEqual((await obter(path)).documento, doc);
  });

  await t.test('recusa formato não permitido, imagem corrompida, envio externo e arquivos acima de 10 MiB', async () => {
    const path = await novo('Proteções');
    const antes = await obter(path);
    await enviar(path, Buffer.from('texto'), 'text/plain', 415);
    await enviar(path, Buffer.from('inválido'), 'image/jpeg', 400);
    await enviar(path, await foto('png'), 'image/jpeg', 400);
    await enviar(path, await foto('png'), 'image/png', 403, 'https://externo.invalid');
    await enviar(path, Buffer.alloc(10 * 1024 * 1024 + 1), 'image/png', 413);
    assert.deepEqual(await obter(path), antes);
  });
});
