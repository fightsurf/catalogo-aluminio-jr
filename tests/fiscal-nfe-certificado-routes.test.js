'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { authRoutes, requireAuth } = require('../src/middlewares/adminAuth.middleware');
const { criarRouter } = require('../src/routes/fiscal/certificado.routes');
const { CertificadoError } = require('../src/services/fiscal/fiscalCertificado.service');

test('diagnóstico autenticado, sem cache, sem upload, com proteção de origem e intervalo SEFAZ', async () => {
  const keys = ['ADMIN_USER', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'];
  const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  Object.assign(process.env, { ADMIN_USER: 'ficticio', ADMIN_PASSWORD: 'ficticio-teste-local', ADMIN_SESSION_SECRET: 'segredo-ficticio-local' });
  const calls = [];
  const service = {
    async configuracao() { calls.push('config'); return { configurado: true, emissaoHabilitada: false }; },
    async validar() { calls.push('validar'); return { assinaturaLocal: true, emissaoHabilitada: false }; },
    async consultarSefaz() { calls.push('sefaz'); throw new CertificadoError('SEFAZ_INDISPONIVEL', 'Falha de conexão controlada.', 502); },
  };
  let server;
  try {
    const app = express(); app.use(express.json()); app.use(authRoutes);
    app.use('/api/fiscal/nfe/certificado', requireAuth, criarRouter({ service }));
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = 'http://127.0.0.1:' + server.address().port;
    const url = base + '/api/fiscal/nfe/certificado';
    const headers = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Fiscal-Request': '1', Origin: base };
    const post = (suffix, extraHeaders = {}, body = '{}') => fetch(url + suffix, { method: 'POST', headers: { ...headers, ...extraHeaders }, body });
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await post('/validar')).status, 401); assert.deepEqual(calls, []);
    const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: 'ficticio', senha: 'ficticio-teste-local' }) });
    headers.Cookie = login.headers.get('set-cookie').split(';')[0];
    const info = await fetch(url, { headers });
    assert.equal(info.status, 200); assert.equal(info.headers.get('cache-control'), 'no-store');
    assert.equal((await info.json()).emissaoHabilitada, false);
    assert.equal((await post('/validar', { Origin: 'https://outro.invalid' })).status, 403);
    assert.equal((await post('/validar', { 'X-Fiscal-Request': '0' })).status, 403);
    assert.equal((await post('/validar', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await post('/validar', {}, '{"senha":"teste"}')).status, 400);
    assert.equal((await post('/status-sefaz', {}, '{"ambiente":"producao"}')).status, 400);
    const validado = await post('/validar');
    assert.equal(validado.status, 200); assert.equal(validado.headers.get('cache-control'), 'no-store');
    assert.equal((await validado.json()).resultado.emissaoHabilitada, false);
    const resultado = await post('/status-sefaz');
    assert.equal(resultado.status, 502); assert.equal((await resultado.json()).codigo, 'SEFAZ_INDISPONIVEL');
    assert.equal((await post('/status-sefaz')).status, 429);
    assert.equal((await post('/emitir')).status, 404);
    assert.deepEqual(calls, ['config', 'validar', 'sefaz']);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    for (const k of keys) old[k] === undefined ? delete process.env[k] : process.env[k] = old[k];
  }
});

test('rota nunca expõe mensagem interna de erro ou credenciais', async () => {
  const app = express(); app.use(express.json());
  app.use('/certificado', criarRouter({ service: { async configuracao() { throw Error('senha-exemplo-super-secreta'); } } }));
  let server;
  try {
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/certificado');
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /senha-exemplo-super-secreta/);
  } finally { if (server) await new Promise(resolve => server.close(resolve)); }
});
