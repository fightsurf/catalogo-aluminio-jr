'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { once } = require('node:events');

// These are synthetic fixture credentials, never production settings.
process.env.ADMIN_USER = 'migration-fixture';
process.env.ADMIN_PASSWORD = 'fixture-password-only';
process.env.ADMIN_SESSION_SECRET = 'fixture-secret-only-for-local-http-tests';
const { authRoutes, requireAuth } = require('../src/middlewares/adminAuth.middleware');
const { createRouter } = require('../src/routes/admin/migracao-firebird.routes');
const { criarConsulta } = require('../src/services/admin/migracao-firebird/http');
const { safeError } = require('../src/services/admin/migracao-firebird/service');

const ORIGIN = 'https://catalogo-aluminio-jr.onrender.com';
const PREFIX = '/api/admin/migracao-firebird';
const baseStatus = () => ({ ok: true, escopo: { total: 47, pendentes: 44, tabelas: [] }, job: null });
const terminal = (overrides = {}) => ({
  success: true,
  dados: { somente_leitura: true, truncado: false, quantidade_linhas: 1, linhas: [{ n: '1' }], colunas: ['n'], sql_executado: 'SELECT private_fixture_only', ...overrides }
});

async function fixture(t, serviceOverride = {}) {
  const calls = [];
  const service = { status: async () => { calls.push('status'); return baseStatus(); } };
  for (const action of ['start', 'pause', 'resume', 'resumeAutomatic', 'verify']) service[action] = async (user) => { calls.push([action, user]); return baseStatus(); };
  Object.assign(service, serviceOverride);
  const app = express();
  app.use(express.json());
  app.use(authRoutes);
  app.use(PREFIX, requireAuth, createRouter({ getService: () => service, allowedOrigins: () => [ORIGIN] }));
  app.get('/admin/migracao-firebird', requireAuth, (_req, res) => res.send('migration-page'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function login(user = 'migration-fixture', password = 'fixture-password-only') {
    const result = await fetch(base + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario: user, senha: password })
    });
    assert.equal(result.status, 200);
    return result.headers.get('set-cookie').split(';')[0];
  }
  async function status(cookie) {
    const result = await fetch(base + PREFIX + '/status', { headers: { Cookie: cookie, Accept: 'application/json' } });
    return { response: result, data: await result.json() };
  }
  async function post(action, cookie, token, overrides = {}) {
    const headers = { Cookie: cookie, Origin: ORIGIN, 'X-CSRF-Token': token, 'Content-Type': 'application/json', ...(overrides.headers || {}) };
    for (const [key, value] of Object.entries(headers)) if (value === undefined) delete headers[key];
    return fetch(base + PREFIX + '/' + action, { method: 'POST', headers, body: overrides.body === undefined ? '{}' : overrides.body });
  }
  return { base, calls, service, login, status, post };
}

test('integração monta API e página atrás do middleware administrativo existente', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(source, /app\.use\('\/api\/admin\/migracao-firebird',\s*requireAuth,\s*require\('\.\/src\/routes\/admin\/migracao-firebird\.routes'\)\)/);
  assert.match(source, /app\.get\('\/admin\/migracao-firebird',\s*requireAuth,/);
});

test('GET de status exige sessão e não chama nenhuma ação de escrita', async (t) => {
  const f = await fixture(t);
  const unauthenticated = await fetch(f.base + PREFIX + '/status');
  assert.equal(unauthenticated.status, 401);
  assert.equal(f.calls.length, 0);
  const page = await fetch(f.base + '/admin/migracao-firebird', { redirect: 'manual' });
  assert.equal(page.status, 302);
  assert.match(page.headers.get('location'), /^\/login\?next=/);
  const cookie = await f.login();
  const result = await f.status(cookie);
  assert.equal(result.response.status, 200);
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  assert.match(result.data.csrfToken, /^[a-f0-9]{64}$/);
  assert.deepEqual(f.calls, ['status']);
});

test('cada ação aceita apenas sessão, origem e token da mesma sessão', async (t) => {
  const f = await fixture(t);
  const cookie = await f.login();
  const { data } = await f.status(cookie);
  for (const [route, action] of [['iniciar', 'start'], ['pausar', 'pause'], ['retomar', 'resume'], ['verificar', 'verify']]) {
    const result = await f.post(route, cookie, data.csrfToken);
    assert.equal(result.status, 202);
    const returned = await result.json();
    assert.equal(returned.ok, true);
    assert.equal(returned.csrfToken, data.csrfToken);
    assert.deepEqual(f.calls.at(-1), [action, 'migration-fixture']);
  }
});

test('ausência de autenticação, cookie, origem, CSRF ou corpo vazio bloqueia antes da ação', async (t) => {
  const f = await fixture(t);
  const cookie = await f.login();
  const { data } = await f.status(cookie);
  const cases = [
    { cookie: undefined, status: 401 },
    { cookie: 'unrelated=fixture', status: 401 },
    { headers: { Origin: undefined }, status: 403 },
    { headers: { Origin: 'https://unrelated.example' }, status: 403 },
    { headers: { Origin: 'null' }, status: 403 },
    { headers: { 'X-CSRF-Token': undefined }, status: 403 },
    { headers: { 'X-CSRF-Token': 'invalid' }, status: 403 },
    { headers: { 'Content-Type': 'text/plain' }, status: 403 },
    { body: '{"sql":"SELECT private_fixture_only"}', status: 403 },
    { body: '[{}]', status: 403 }
  ];
  for (const item of cases) {
    const currentCookie = Object.hasOwn(item, 'cookie') ? item.cookie : cookie;
    const result = await f.post('iniciar', currentCookie, data.csrfToken, item);
    assert.equal(result.status, item.status);
    const text = await result.text();
    assert.doesNotMatch(text, /SELECT private_fixture_only|fixture-password-only|fixture-secret-only/);
  }
  assert.deepEqual(f.calls, ['status']);
});

test('token de outra sessão não autoriza alterações', async (t) => {
  const f = await fixture(t);
  const cookieA = await f.login();
  const first = await f.status(cookieA);
  // The fixture login payload carries milliseconds; wait a clock tick for session B.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const cookieB = await f.login();
  assert.notEqual(cookieA, cookieB);
  const result = await f.post('iniciar', cookieB, first.data.csrfToken);
  assert.equal(result.status, 403);
  assert.deepEqual(f.calls, ['status']);
});

test('retomada automática recebe somente jobId e version autenticados e retorna status atual', async (t) => {
  const f = await fixture(t); const cookie = await f.login(); const { data } = await f.status(cookie);
  const request = { jobId: '12345678-1234-1234-1234-123456789abc', version: 3098 };
  const response = await f.post('retomar-automaticamente', cookie, data.csrfToken, { body: JSON.stringify(request) });
  assert.equal(response.status, 202); assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json(); assert.equal(result.ok, true); assert.equal(result.csrfToken, data.csrfToken);
  assert.deepEqual(f.calls.at(-1), ['resumeAutomatic', request]);
});

test('retomada automática rejeita campos extras, valores inválidos e falhas de sessão, origem ou CSRF', async (t) => {
  const f = await fixture(t); const cookie = await f.login(); const { data } = await f.status(cookie);
  const request = { jobId: '12345678-1234-1234-1234-123456789abc', version: 3098 };
  for (const body of [{}, { jobId: request.jobId }, { version: request.version }, { ...request, extra: true },
    { ...request, jobId: 'invalid' }, { ...request, jobId: 12 }, { ...request, version: '3098' },
    { ...request, version: -1 }, { ...request, version: 0.5 }, { ...request, version: Number.MAX_SAFE_INTEGER + 1 }, [request]]) {
    const response = await f.post('retomar-automaticamente', cookie, data.csrfToken, { body: JSON.stringify(body) });
    assert.equal(response.status, 403, JSON.stringify(body));
  }
  for (const item of [
    { cookie: undefined, status: 401 }, { cookie: 'unrelated=fixture', status: 401 },
    { headers: { Origin: undefined }, status: 403 }, { headers: { Origin: 'https://unrelated.example' }, status: 403 },
    { headers: { 'X-CSRF-Token': undefined }, status: 403 }, { headers: { 'X-CSRF-Token': 'invalid' }, status: 403 },
    { headers: { 'Content-Type': 'text/plain' }, status: 403 }
  ]) {
    const response = await f.post('retomar-automaticamente', Object.hasOwn(item, 'cookie') ? item.cookie : cookie, data.csrfToken,
      { ...item, body: JSON.stringify(request) });
    assert.equal(response.status, item.status);
  }
  await new Promise(resolve => setTimeout(resolve, 5));
  const anotherCookie = await f.login(); assert.notEqual(anotherCookie, cookie);
  const mismatched = await f.post('retomar-automaticamente', anotherCookie, data.csrfToken, { body: JSON.stringify(request) });
  assert.equal(mismatched.status, 403); assert.deepEqual(f.calls, ['status']);
});

test('erros de ações são agregados e não expõem SQL, dados ou credenciais', async (t) => {
  const secretText = 'postgres://fixture:super-secret@private.example/db SELECT customer_private';
  const f = await fixture(t, { start: async () => { const error = new Error(secretText); error.code = 'ECONNRESET'; throw error; } });
  const cookie = await f.login();
  const { data } = await f.status(cookie);
  const response = await f.post('iniciar', cookie, data.csrfToken);
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.doesNotMatch(text, /super-secret|private\.example|SELECT|customer_private|postgres:\/\//);
  assert.match(text, /ECONNRESET/);
});

test('transporte usa endpoint HTTPS fixo e mantém a chave apenas no cabeçalho', async () => {
  let captured;
  const query = criarConsulta({
    baseUrl: 'https://factory.example/some/base?irrelevant=1', apiKey: 'fixture-api-key',
    fetchImpl: async (url, options) => { captured = { url: url.href, options }; return Response.json(terminal()); }
  });
  const result = await query('SELECT 1 FROM RDB$DATABASE');
  assert.equal(captured.url, 'https://factory.example/api/sql-terminal/query');
  assert.equal(captured.options.redirect, 'manual');
  assert.equal(captured.options.headers['x-api-key'], 'fixture-api-key');
  assert.deepEqual(JSON.parse(captured.options.body), { sql: 'SELECT 1 FROM RDB$DATABASE' });
  assert.doesNotMatch(captured.url + captured.options.body, /fixture-api-key/);
  assert.equal(result.sql_executado, undefined);
  assert.deepEqual(result.linhas, [{ n: '1' }]);
});

test('destino inseguro ou consulta inválida falha antes de qualquer rede', async () => {
  let requests = 0;
  for (const baseUrl of ['http://factory.example', 'https://user:secret@factory.example', 'https://factory.example/#fragment', 'invalid']) {
    const query = criarConsulta({ baseUrl, apiKey: 'fixture-key', fetchImpl: async () => { requests += 1; return Response.json(terminal()); } });
    await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_NAO_CONFIGURADA' });
  }
  const query = criarConsulta({ baseUrl: 'https://factory.example', apiKey: 'fixture-key', fetchImpl: async () => { requests += 1; return Response.json(terminal()); } });
  for (const sql of ['DELETE FROM X', 'SELECT 1; SELECT 2', 'SELECT 1 -- comment', 'SELECT /* comment */ 1', 'SELECT ' + 'x'.repeat(12000)]) {
    await assert.rejects(query(sql), { code: 'CONSULTA_NAO_PERMITIDA' });
  }
  assert.equal(requests, 0);
});

test('redirect, resposta não JSON e recusa de acesso não vazam a chave nem respostas brutas', async () => {
  for (const [responseFactory, code] of [
    [() => new Response('secret from redirect', { status: 302, headers: { Location: 'https://other.example' } }), 'PONTE_RESPOSTA_INVALIDA'],
    [() => new Response('secret from factory', { status: 200, headers: { 'Content-Type': 'text/html' } }), 'PONTE_RESPOSTA_INVALIDA'],
    [() => Response.json({ error: 'secret from factory' }, { status: 401 }), 'PONTE_ACESSO_RECUSADO'],
    [() => Response.json({ error: 'secret from factory' }, { status: 403 }), 'PONTE_ACESSO_RECUSADO'],
    [() => new Response('{malformed-secret', { headers: { 'Content-Type': 'application/json' } }), 'PONTE_RESPOSTA_INVALIDA']
  ]) {
    let requests = 0;
    const query = criarConsulta({ baseUrl: 'https://factory.example', apiKey: 'fixture-key', fetchImpl: async (_url, options) => { requests += 1; assert.equal(options.redirect, 'manual'); return responseFactory(); } });
    await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), (error) => {
      assert.equal(error.code, code);
      assert.doesNotMatch(JSON.stringify(safeError(error)), /secret|fixture-key|https:\/\//);
      return true;
    });
    assert.equal(requests, 1);
  }
});

test('corpo acima do limite é rejeitado tanto pelo cabeçalho quanto durante leitura', async () => {
  for (const responseFactory of [
    () => new Response('small', { headers: { 'Content-Type': 'application/json', 'Content-Length': '9999' } }),
    () => new Response('x'.repeat(65), { headers: { 'Content-Type': 'application/json' } })
  ]) {
    const query = criarConsulta({ baseUrl: 'https://factory.example', apiKey: 'fixture-key', maxBytes: 64, fetchImpl: async () => responseFactory() });
    await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_RESPOSTA_GRANDE' });
  }
});

test('resposta truncada, gravável ou com contagens divergentes é recusada', async () => {
  for (const data of [
    terminal({ truncado: true }), terminal({ somente_leitura: false }),
    terminal({ quantidade_linhas: 2 }), terminal({ linhas: Array(501).fill({ n: '1' }), quantidade_linhas: 501 }),
    { ...terminal(), success: false }
  ]) {
    const query = criarConsulta({ baseUrl: 'https://factory.example', apiKey: 'fixture-key', fetchImpl: async () => Response.json(data) });
    await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_CONTRATO_INVALIDO' });
  }
});

test('timeout interrompe a consulta e erros de rede são sanitizados', async () => {
  let aborted = false;
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const query = criarConsulta({ baseUrl: 'https://factory.example', apiKey: 'fixture-key', timeoutMs: 10,
      fetchImpl: async (_url, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => { aborted = true; reject(new Error('network fixture key secret')); }, { once: true });
      }) });
    await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_TEMPO_ESGOTADO' });
    assert.equal(aborted, true);
    const broken = criarConsulta({ baseUrl: 'https://factory.example', apiKey: 'fixture-key', fetchImpl: async () => { throw new Error('SQL SELECT private-data secret'); } });
    await assert.rejects(broken('SELECT 1 FROM RDB$DATABASE'), (error) => {
      assert.equal(error.code, 'PONTE_INDISPONIVEL');
      assert.doesNotMatch(error.message, /SQL|SELECT|private-data|secret/);
      return true;
    });
  } finally { clearTimeout(keepAlive); }
});
