'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { authRoutes, requireAuth } = require('../src/middlewares/adminAuth.middleware');
const fiscalRoutes = require('../src/routes/fiscal/nfe.routes');
const { MAX_XML_BYTES } = require('../src/services/fiscal/nfeXml.service');
const { criarXmlFicticio, CERTIFICATE_MARKER } = require('./helpers/fiscalNfe.fixture');

test('prévia fiscal recebe XML somente após login administrativo e respeita limites do upload', async t => {
  const vars = ['ADMIN_USER', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'];
  const anteriores = new Map(vars.map(name => [name, process.env[name]]));
  const usuario = 'usuario-ficticio-teste-fiscal';
  const senha = 'senha-ficticia-exclusiva-do-teste';
  process.env.ADMIN_USER = usuario;
  process.env.ADMIN_PASSWORD = senha;
  process.env.ADMIN_SESSION_SECRET = 'segredo-ficticio-exclusivo-de-teste-sem-uso-real';
  let server;
  try {
    const app = express();
    app.use(express.json());
    app.use(authRoutes);
    // Mesmo encadeamento do server.js: autenticar antes de entrar no uploader.
    app.use('/api/fiscal/nfe', requireAuth, fiscalRoutes);
    await new Promise((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', resolve);
      server.once('error', reject);
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    const xml = criarXmlFicticio();
    let cookie = '';
    function formArquivo(content = xml, filename = 'exemplo-ficticio.XML', mimetype = 'application/xml', campo = 'arquivo') {
      const form = new FormData();
      form.append(campo, new Blob([content], { type: mimetype }), filename);
      return form;
    }
    async function postar(form, comSessao = true) {
      const response = await fetch(base + '/api/fiscal/nfe/analisar-xml', {
        method: 'POST', body: form,
        headers: { Accept: 'application/json', ...(comSessao ? { Cookie: cookie } : {}) },
        signal: AbortSignal.timeout(10000),
      });
      return { response, body: await response.json() };
    }
    function semCache(response) {
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.match(response.headers.get('content-type'), /application\/json/);
    }

    await t.test('sem sessão responde 401 antes de processar upload inválido', async () => {
      const { response, body } = await postar(formArquivo('nao e xml', 'invalido.txt', 'text/plain', 'campo_errado'), false);
      assert.equal(response.status, 401);
      assert.match(body.erro, /[Ss]essao|[Ss]essão/);
      assert.equal(body.analise, undefined);
    });

    const login = await fetch(base + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, senha }),
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(login.status, 200);
    await login.json();
    cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.match(cookie || '', /^ajr_admin_session=/);

    await t.test('XML fictício válido retorna prévia sem certificado e com no-store', async () => {
      const { response, body } = await postar(formArquivo());
      assert.equal(response.status, 200);
      semCache(response);
      assert.equal(body.ok, true);
      assert.equal(body.analise.nota.numero, '42');
      assert.equal(body.analise.itens[0].codigo, '000123');
      assert.equal(body.analise.itens[0].valorUnitario, '0.1000000000');
      assert.equal(body.analise.limites.emissaoHabilitada, false);
      assert.equal(body.analise.limites.sefaz, 'nao_consultada');
      assert.equal(JSON.stringify(body).includes(CERTIFICATE_MARKER), false);
    });

    await t.test('formato de arquivo inadequado e XML malformado são erros 400', async () => {
      const incorreto = await postar(formArquivo('conteudo-ficticio-nao-revelar', 'arquivo.txt', 'text/plain'));
      assert.equal(incorreto.response.status, 400);
      semCache(incorreto.response);
      assert.equal(incorreto.body.ok, false);
      assert.equal(JSON.stringify(incorreto.body).includes('conteudo-ficticio-nao-revelar'), false);
      const invalido = await postar(formArquivo('<nfeProc><erro>conteudo-ficticio-nao-revelar'));
      assert.equal(invalido.response.status, 400);
      semCache(invalido.response);
      assert.equal(invalido.body.ok, false);
      assert.equal(JSON.stringify(invalido.body).includes('conteudo-ficticio-nao-revelar'), false);
    });

    await t.test('ausência de arquivo ou nome de campo incorreto é 400', async () => {
      for (const form of [new FormData(), formArquivo(xml, 'nota.xml', 'application/xml', 'xml')]) {
        const { response, body } = await postar(form);
        assert.equal(response.status, 400);
        semCache(response);
        assert.equal(body.ok, false);
      }
    });

    await t.test('mais de 5 MB é rejeitado com 413', async () => {
      const { response, body } = await postar(formArquivo(Buffer.alloc(MAX_XML_BYTES + 1, 32)));
      assert.equal(response.status, 413);
      semCache(response);
      assert.equal(body.ok, false);
      assert.match(body.erro, /5 MB/);
    });

    await t.test('dois arquivos ou campos adicionais são rejeitados com 400', async () => {
      const dois = formArquivo();
      dois.append('arquivo', new Blob([xml], { type: 'application/xml' }), 'segundo-ficticio.xml');
      const campoExtra = formArquivo();
      campoExtra.append('campo_nao_permitido', 'valor-ficticio');
      for (const form of [dois, campoExtra]) {
        const { response, body } = await postar(form);
        assert.equal(response.status, 400);
        semCache(response);
        assert.equal(body.ok, false);
      }
    });
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const name of vars) {
      if (anteriores.get(name) === undefined) delete process.env[name];
      else process.env[name] = anteriores.get(name);
    }
  }
});
