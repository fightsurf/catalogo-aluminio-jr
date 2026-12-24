'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createService } = require('../src/services/admin/migracao-firebird/service');
const actualContract = require('../src/services/admin/migracao-firebird/contrato.json');
const clone = value => JSON.parse(JSON.stringify(value));
const err = code => Object.assign(new Error('private-value-must-not-leak'), { code });
const column = { nome: 'ID', codec: 'inteiro', tipo_pg: 'integer', nullable: false, calculada: false, dimensoes: null, escala: 0, comprimento_bytes: 4 };
const miniContract = {
  tabelas: [ { nome: 'B_VAZIA', prioridade: 2, colunas: [column] }, { nome: 'A_DADOS', prioridade: 1, colunas: [column] } ],
  resumo: { colunas: 2 }, aprovadas_total: 5, ja_preservadas: ['UFS', 'MUNICIPIOS', 'FAVORECIDOS'], excluidas: ['COMISSOES']
};
function row(n) { return { key: n.toString(16).padStart(16, '0'), values: [String(n)] }; }
function sourceFixture(contract = miniContract, totals = { A_DADOS: 55 }) {
  const data = new Map(contract.tabelas.map(t => [t.nome, Array.from({ length: totals[t.nome] || 0 }, (_, i) => row(i + 1))]));
  const calls = [], failures = [];
  let changed = false, readonly = true;
  const source = {
    snapshot: async () => { calls.push({ type: 'snapshot' }); if (!readonly) throw err('SOURCE_DATABASE_NOT_READ_ONLY'); return { readOnly: true, identity: changed ? 'changed' : 'fixture-identity', catalogFingerprint: 'fixture-catalog', tables: contract.tabelas.length, columns: contract.resumo.colunas }; },
    guard: async () => { calls.push({ type: 'guard' }); if (!readonly) throw err('SOURCE_DATABASE_NOT_READ_ONLY'); if (changed) throw err('SOURCE_IDENTITY_CHANGED'); },
    count: async t => { calls.push({ type: 'count', table: t.nome }); return String(data.get(t.nome).length); },
    readPage: async (t, { offset, limit }) => {
      calls.push({ type: 'read', table: t.nome, offset });
      if (!readonly) throw err('SOURCE_DATABASE_NOT_READ_ONLY'); if (changed) throw err('SOURCE_IDENTITY_CHANGED'); if (failures.length) throw err(failures.shift());
      const rows = clone(data.get(t.nome).slice(offset, offset + limit));
      return { rows, offset, nextOffset: offset + rows.length, done: rows.length < limit };
    }
  };
  return { source, data, calls, failures, change: () => { changed = true; }, writable: () => { readonly = false; } };
}
function memoryStore(contract = miniContract) {
  const tables = [...contract.tabelas].sort((a, b) => a.prioridade - b.prioridade || a.nome.localeCompare(b.nome));
  let job = null;
  const writes = [], pages = new Map(), events = [];
  const get = () => job && clone(job);
  const put = (current, patch = {}) => {
    assert.equal(current.version, job.version, 'coordinator used a stale checkpoint');
    job = { ...job, ...clone(patch), version: job.version + 1 };
    if (job.pauseRequested) job.status = 'pausado';
    return get();
  };
  const store = {
    status: async () => get(),
    start: async () => {
      if (!job) job = { id: crypto.randomUUID(), status: 'verificando', state: { phase: 'preflight' }, version: 0, error: null, pauseRequested: false, tables: tables.map(t => ({ nome: t.nome, total: null, copied: 0, verified: 0, status: 'pendente' })) };
      return get();
    },
    claim: async owner => { if (!job || ['pausado', 'erro', 'concluido'].includes(job.status) || job.leaseToken) return null; job = { ...job, owner, leaseToken: 'synthetic-lease', version: job.version + 1 }; return get(); },
    renew: async current => current,
    save: async (current, patch) => put(current, patch),
    release: async (current, patch) => put(current, { ...patch, leaseToken: null }),
    pause: async () => { job.pauseRequested = true; if (!job.leaseToken) job.status = 'pausado'; return get(); },
    resume: async () => { assert(['erro', 'pausado'].includes(job.status)); job = { ...job, state: { ...job.state, retryCount: 0, retryAfter: 0 }, pauseRequested: false, error: null, status: job.state.phase === 'copy' ? 'executando' : 'verificando', leaseToken: null, version: job.version + 1 }; return get(); },
    resumeAutomatic: async ({ jobId, version }) => {
      if (!job || job.id !== jobId || job.version !== version || job.status !== 'erro' || job.pauseRequested || job.leaseToken ||
          !['PONTE_INDISPONIVEL', 'PONTE_TEMPO_ESGOTADO'].includes(job.error?.code)) return null;
      return store.resume();
    },
    requestVerify: async () => { assert.equal(job.status, 'concluido'); job = { ...job, status: 'verificando', state: { ...job.state, phase: 'verify', verifyTableIndex: 0, verifyOffset: 0 }, tables: job.tables.map(t => ({ ...t, verified: 0, status: 'copiado' })), version: job.version + 1 }; return get(); },
    ensureTarget: async current => {
      events.push({ type: 'ensureTarget', counts: current.tables.map(t => t.total), preflightIndex: current.state.preflightIndex });
      assert(current.tables.every(t => t.total !== null)); assert.equal(current.state.preflightIndex, tables.length);
      return put(current, { state: { ...current.state, targetReady: true } });
    },
    writePage: async (current, table, offset, rows) => {
      if (job.pauseRequested) throw err('PAUSA_SOLICITADA');
      assert.equal(current.tables[current.state.tableIndex].nome, table.nome);
      const key = `${table.nome}:${offset}`;
      if (pages.has(key)) { assert.deepEqual(pages.get(key), rows); return current; }
      pages.set(key, clone(rows)); writes.push({ table: table.nome, offset, count: rows.length });
      return put(current, { state: { ...current.state, offset: offset + rows.length }, tables: current.tables.map(t => t.nome === table.nome ? { ...t, copied: offset + rows.length, status: 'copiando' } : t) });
    },
    readPage: async (_current, table, offset, limit) => clone((pages.get(`${table.nome}:${offset}`) || []).slice(0, limit)),
    verifyTable: async (current, table) => {
      const counter = current.tables.find(t => t.nome === table.nome);
      assert.equal(counter.copied, counter.total);
      const records = [...pages].filter(([key]) => key.startsWith(table.nome + ':')).reduce((n, [, rows]) => n + rows.length, 0);
      assert.equal(records, counter.total); return { complete: true };
    }
  };
  return { store, writes, pages, events, get };
}
function harness({ contract = miniContract, totals, first = true } = {}) {
  const mem = memoryStore(contract), src = sourceFixture(contract, totals);
  let time = 10000; const logs = [];
  const create = () => createService({ store: mem.store, source: src.source, contract, verifyFirstBatch: async () => first, now: () => time, log: code => logs.push(code) });
  let service = create();
  return { ...mem, ...src, get service() { return service; }, restart: () => { service.stopWorker(); service = create(); return service; }, advance: () => { time += 1000000; }, logs };
}
async function until(h, predicate, limit = 500) {
  for (let i = 0; i < limit; i += 1) { if (predicate(h.get())) return; await h.service.tick(); }
  assert.fail('coordinator did not reach expected state');
}

test('first batch verification returning false blocks source and target', async () => {
  const h = harness({ first: false }); await h.service.start('admin'); await h.service.tick();
  assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'PRIMEIRO_LOTE_DIVERGENTE'); assert.equal(h.calls.length, 0); assert.equal(h.events.length, 0); assert.equal(h.writes.length, 0);
});
test('all44 approved table counts are checked before target structure', async () => {
  const h = harness({ contract: actualContract, totals: {} }); await h.service.start('admin');
  await until(h, j => j.state.phase === 'copy');
  const counts = h.calls.filter(c => c.type === 'count'); assert.equal(counts.length, 44); assert.equal(new Set(counts.map(c => c.table)).size, 44);
  assert.equal(h.events.length, 1); assert(h.events[0].counts.every(n => n === 0)); assert.equal(h.events[0].preflightIndex, 44); assert.equal(h.writes.length, 0);
  await until(h, j => j.status === 'concluido'); assert.equal(h.writes.length, 0); assert.equal((await h.service.status()).job.tabelas_concluidas, 44);
});
test('partial50 row page survives restart, remaining5 and empty table verified without duplicates', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  assert.deepEqual(h.writes, [{ table: 'A_DADOS', offset: 0, count: 50 }]); h.restart(); await until(h, j => j.status === 'concluido');
  assert.deepEqual(h.writes, [{ table: 'A_DADOS', offset: 0, count: 50 }, { table: 'A_DADOS', offset: 50, count: 5 }]);
  assert(h.get().tables.every(t => t.status === 'concluido' && t.copied === t.total && t.verified === t.total));
  const status = (await h.service.status()).job; assert.equal(status.linhas_copiadas, '55'); assert.equal(status.linhas_totais, '55'); assert.equal(status.tabelas_concluidas, 2); assert.equal(status.etapa, 'concluido');
  assert.equal(h.get().state.applicationAdapted, false);
});
test('source identity change on resume blocks continued copy', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  h.restart(); h.change(); await h.service.tick(); assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'SOURCE_IDENTITY_CHANGED'); assert.equal(h.writes.length, 1);
});
test('final full content comparison detects same-count changed values', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'verify');
  h.pages.get('A_DADOS:0')[0].values[0] = '999'; const before = h.writes.length; await h.service.tick();
  assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'CONTEUDO_DIVERGENTE'); assert.equal(h.writes.length, before); assert.notEqual(h.get().state.phase, 'complete');
});
test('a truncated source page cannot complete on count alone', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy');
  h.data.get('A_DADOS').splice(10); await h.service.tick(); assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'CONTAGEM_DIVERGENTE'); assert.equal(h.writes.length, 0);
});
test('read-only exit on final snapshot prevents complete status', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'final'); h.writable(); await h.service.tick();
  assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'SOURCE_DATABASE_NOT_READ_ONLY'); assert.notEqual(h.get().state.phase, 'complete');
});
test('second verification only rereads data and never writes pages', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.status === 'concluido'); const before = h.writes.length;
  await h.service.verify(); await until(h, j => j.status === 'concluido'); assert.equal(h.writes.length, before); assert.equal(h.get().tables[0].verified, 55);
});
test('transient retry preserves checkpoint and resumes without duplicate data', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  h.failures.push('PONTE_TEMPO_ESGOTADO'); await h.service.tick(); assert.equal(h.get().state.retryCount, 1); assert.equal(h.get().state.offset, 50); assert.equal(h.get().error.code, 'RECONEXAO');
  h.advance(); await until(h, j => j.status === 'concluido'); assert.equal(h.writes.length, 2); assert.deepEqual(h.logs, []);
});
test('pause then resume preserves durable progress and UI exposes only safe error text', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  await h.service.pause(); assert.equal((await h.service.status()).job.status, 'pausado'); await h.service.tick(); assert.equal(h.writes.length, 1);
  await h.service.resume(); h.failures.push('PONTE_ACESSO_RECUSADO'); await h.service.tick(); const status = (await h.service.status()).job;
  assert.equal(status.erro.codigo, 'PONTE_ACESSO_RECUSADO'); assert(!JSON.stringify(status).includes('private-value-must-not-leak')); assert.equal(status.linhas_copiadas, '50');
});

test('pause while reading a page is a normal stop and keeps the last committed page', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  const originalRead = h.source.readPage; let requestPause = true;
  h.source.readPage = async (...args) => {
    const page = await originalRead(...args);
    if (requestPause) { requestPause = false; await h.service.pause(); }
    return page;
  };
  await h.service.tick();
  const paused = h.get();
  assert.equal(paused.status, 'pausado'); assert.equal(paused.pauseRequested, true); assert.equal(paused.error, null);
  assert.equal(paused.state.offset, 50); assert.equal(h.writes.length, 1); assert.equal(paused.leaseToken, null);
  const visible = (await h.service.status()).job;
  assert.equal(visible.erro, null); assert.equal(visible.versao, paused.version); assert.equal(visible.retomada_automatica, false);
  await h.service.resumeAutomatic({ jobId: paused.id, version: paused.version });
  await h.service.tick(); assert.equal(h.writes.length, 1); assert.equal(h.get().status, 'pausado');
  await h.service.resume(); await until(h, j => j.status === 'concluido');
  assert.deepEqual(h.writes, [{ table: 'A_DADOS', offset: 0, count: 50 }, { table: 'A_DADOS', offset: 50, count: 5 }]);
  assert.deepEqual(h.logs, []);
});

test('public status hides only the legacy pause error without changing stored progress', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  let job = await h.store.claim('legacy-fixture');
  await h.store.release(job, { status: 'erro', error: { code: 'PAUSA_SOLICITADA' } });
  await h.service.pause(); job = h.get();
  const visible = (await h.service.status()).job;
  assert.equal(visible.status, 'pausado'); assert.equal(visible.erro, null); assert.equal(visible.retomada_automatica, false);
  assert.equal(visible.linhas_copiadas, '50'); assert.equal(visible.versao, job.version);
  assert.deepEqual(h.get(), job); assert.equal(job.error.code, 'PAUSA_SOLICITADA');
});

test('automatic eligibility is limited to transient errors with no manual pause', async () => {
  const base = { id: crypto.randomUUID(), version: 12, status: 'erro', pauseRequested: false, state: { phase: 'copy' }, tables: [] };
  for (const [code, status, paused, eligible] of [
    ['PONTE_INDISPONIVEL', 'erro', false, true], ['PONTE_TEMPO_ESGOTADO', 'erro', false, true],
    ['PONTE_TEMPO_ESGOTADO', 'erro', true, false], ['PONTE_TEMPO_ESGOTADO', 'pausado', false, false],
    ['PONTE_TEMPO_ESGOTADO', 'executando', false, false], ['CONTEUDO_DIVERGENTE', 'erro', false, false],
    ['PAUSA_SOLICITADA', 'pausado', true, false], ['PONTE_ACESSO_RECUSADO', 'erro', false, false],
    ['SOURCE_DATABASE_NOT_READ_ONLY', 'erro', false, false], ['COMMIT_INDETERMINADO', 'erro', false, false]
  ]) {
    const job = { ...base, status, pauseRequested: paused, error: { code } };
    const service = createService({ store: { status: async () => job }, source: {}, contract: miniContract });
    const visible = (await service.status()).job;
    assert.equal(visible.retomada_automatica, eligible, `${code}/${status}/${paused}`);
    if (code !== 'PAUSA_SOLICITADA') assert.equal(visible.erro.codigo, code);
  }
});

test('automatic resume after exhausted retries revalidates the source and completes without duplicates', async () => {
  const h = harness(); await h.service.start('admin'); await until(h, j => j.state.phase === 'copy' && j.state.offset === 50);
  h.failures.push(...Array(4).fill('PONTE_INDISPONIVEL'));
  for (let n = 0; n < 4; n++) { await h.service.tick(); h.advance(); }
  const failed = h.get(); const snapshots = h.calls.filter(c => c.type === 'snapshot').length;
  assert.equal(failed.status, 'erro'); assert.equal(failed.state.retryCount, 3); assert.equal(failed.state.offset, 50);
  const result = await h.service.resumeAutomatic({ jobId: failed.id, version: failed.version });
  assert.equal(result.job.status, 'executando'); assert.equal(h.get().state.retryCount, 0); assert.equal(h.get().state.retryAfter, 0);
  h.failures.push('PONTE_TEMPO_ESGOTADO'); await h.service.tick();
  assert.equal(h.get().state.retryCount, 1); assert.equal(h.get().status, 'executando');
  assert.equal(h.calls.filter(c => c.type === 'snapshot').length, snapshots + 1);
  h.advance(); await until(h, j => j.status === 'concluido');
  assert.deepEqual(h.writes, [{ table: 'A_DADOS', offset: 0, count: 50 }, { table: 'A_DADOS', offset: 50, count: 5 }]);
});

function validValue(c) {
  if (c.nullable) return null;
  if (c.codec === 'bytes') return Buffer.alloc(c.tipo === 14 ? c.comprimento_bytes : 1, 32).toString('base64');
  if (c.codec === 'inteiro') return '1';
  if (c.codec === 'decimal') return (-c.escala) ? '1.' + '0'.repeat(-c.escala) : '1';
  if (c.codec === 'float32') return '3f800000';
  if (c.codec === 'float64') return '3ff0000000000000';
  if (c.codec === 'date') return '2026-12-23';
  if (c.codec === 'time') return '12:34:56.1234';
  if (c.codec === 'timestamp') return '2026-12-23 12:34:56.1234';
  throw Error('unsupported test type');
}
test('integrated coordinator plus real PostgreSQL storage completes44table contract and verifies again', { timeout: 120000 }, async t => {
  const { PGlite } = require('@electric-sql/pglite');
  const { createStore } = require('../src/services/admin/migracao-firebird/storage');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajr-service-'));
  let db = await PGlite.create({ dataDir: dir, database: 'postgres' }); await db.exec('CREATE DATABASE jr_crm'); await db.close(); db = await PGlite.create({ dataDir: dir, database: 'jr_crm' });
  t.after(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await db.exec("CREATE TABLE public.saidas(id integer,marca text); INSERT INTO public.saidas VALUES(7,'UNCHANGED'); CREATE TABLE public.clientes(id integer,marca text); INSERT INTO public.clientes VALUES(8,'UNCHANGED');");
  let tail = Promise.resolve(); const pool = { connect: async () => { const old = tail; let unlock; tail = new Promise(r => { unlock = r; }); await old; return { query: async (sql, params = []) => params.length ? db.query(sql, params) : (await db.exec(sql)).at(-1) || { rows: [] }, release: () => unlock() }; } };
  const storage = createStore({ pool, contract: actualContract }); const src = sourceFixture(actualContract, {});
  const grupo = actualContract.tabelas.find(t => t.nome === 'GRUPOS'); src.data.set(grupo.nome, [{ key: '0000000000000001', values: grupo.colunas.map(validValue) }]);
  let writes = 0; const originalWrite = storage.writePage; storage.writePage = (...args) => { writes++; return originalWrite(...args); };
  const logs = []; const service = createService({ store: storage, source: src.source, contract: actualContract, verifyFirstBatch: async () => true, log: code => logs.push(code) });
  t.after(() => service.stopWorker()); await service.start('test-admin');
  async function complete() { for (let n = 0; n < 250; n++) { const state = await storage.status(); if (state.status === 'concluido') return state; assert.notEqual(state.status, 'erro', JSON.stringify(state.error)); await service.tick(); } assert.fail('integration did not finish'); }
  const done = await complete(); assert.equal(done.tables.length, 44); assert.equal(done.state.applicationAdapted, false); assert.equal(writes, 1); assert.deepEqual(logs, []);
  assert.deepEqual(await storage.readPage(done, grupo, 0, 50), src.data.get(grupo.nome));
  const status = await service.status(); assert.equal(status.job.tabelas_concluidas, 44); assert.equal(status.job.linhas_copiadas, '1'); assert.equal(status.job.linhas_totais, '1');
  await service.verify(); await complete(); assert.equal(writes, 1);
  assert.deepEqual((await db.query('SELECT * FROM public.saidas')).rows, [{ id: 7, marca: 'UNCHANGED' }]); assert.deepEqual((await db.query('SELECT * FROM public.clientes')).rows, [{ id: 8, marca: 'UNCHANGED' }]);
});
