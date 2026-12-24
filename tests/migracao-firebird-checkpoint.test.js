'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createStore } = require('../src/services/admin/migracao-firebird/storage');
const { createService, safeError } = require('../src/services/admin/migracao-firebird/service');

const column = { nome: 'ID', codec: 'inteiro', tipo_pg: 'integer', nullable: false,
  calculada: false, dimensoes: null, escala: 0, comprimento_bytes: 4 };
const counts = { GEORGE_ITEM_OBSERVACOES: 19, GRUPOS: 103, MUITAS_PAGINAS: 1053, VAZIA: 0 };
const contract = {
  tabelas: Object.keys(counts).map((nome, prioridade) => ({ nome, prioridade, colunas: [column] })),
  resumo: { colunas: 4 }, aprovadas_total: 7,
  ja_preservadas: ['UFS', 'MUNICIPIOS', 'FAVORECIDOS'], excluidas: ['COMISSOES']
};
const row = n => ({ key: n.toString(16).padStart(16, '0'), values: [String(n)] });

test('checkpoint errors describe saved-page sequencing without claiming an origin/content mismatch', () => {
  const checkpoint = safeError({ code: 'CHECKPOINT_DIVERGENTE', message: 'PRIVATE_ROW_CONTENT' });
  const content = safeError({ code: 'CONTEUDO_DIVERGENTE' });
  assert.equal(checkpoint.codigo, 'CHECKPOINT_DIVERGENTE');
  assert.notEqual(checkpoint.mensagem, content.mensagem);
  assert.ok(checkpoint.mensagem.includes('progresso'));
  assert.ok(!checkpoint.mensagem.includes('entre a origem e a cópia'));
  assert.ok(!checkpoint.mensagem.includes('PRIVATE_ROW_CONTENT'));
});

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajr-checkpoint-'));
  let db = await PGlite.create({ dataDir: dir, database: 'postgres' });
  await db.exec('CREATE DATABASE jr_crm');
  await db.close();
  db = await PGlite.create({ dataDir: dir, database: 'jr_crm' });
  t.after(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  await db.exec("CREATE TABLE public.clientes(id integer, marca text); INSERT INTO public.clientes VALUES(7,'PRESERVADO');");
  let tail = Promise.resolve();
  const pool = { connect: async () => {
    const previous = tail;
    let unlock;
    tail = new Promise(resolve => { unlock = resolve; });
    await previous;
    return { query: async (sql, params = []) => params.length ? db.query(sql, params) : (await db.exec(sql)).at(-1) || { rows: [] },
      release: () => unlock() };
  } };
  return { db, pool };
}

test('PostgreSQL sorts a text projection alias lexically; a qualified bigint offset stays numeric', async t => {
  const db = await PGlite.create();
  t.after(() => db.close());
  const offsets = [0, 50, 100, 150, 200, 950, 1000, 1050, 10000, 10050, 15000];
  await db.exec('CREATE TABLE checkpoints(page_offset bigint PRIMARY KEY, row_count integer NOT NULL)');
  for (const offset of offsets) await db.query('INSERT INTO checkpoints VALUES($1,50)', [offset]);
  const legacy = (await db.query('SELECT page_offset::text,row_count FROM checkpoints ORDER BY page_offset')).rows;
  const numeric = (await db.query('SELECT p.page_offset::text AS page_offset,p.row_count FROM checkpoints p ORDER BY p.page_offset')).rows;
  assert.deepEqual(legacy.map(p => p.page_offset), offsets.map(String).sort());
  assert.notDeepEqual(legacy.map(p => p.page_offset), offsets.map(String));
  assert.deepEqual(numeric.map(p => p.page_offset), offsets.map(String));
  assert.ok(numeric.every(p => Number.isInteger(p.row_count) && p.row_count === 50));
});

test('coordinator resumes the 103-row checkpoint, verifies long page chains and still rejects real gaps', { timeout: 120000 }, async t => {
  const f = await fixture(t);
  const writes = [], logs = [], services = [];
  const source = {
    snapshot: async () => ({ readOnly: true, identity: 'synthetic-readonly-source', catalogFingerprint: 'synthetic-catalog', tables: 4, columns: 4 }),
    guard: async () => {},
    count: async table => String(counts[table.nome]),
    readPage: async (table, { offset, limit }) => {
      const length = Math.max(0, Math.min(limit, counts[table.nome] - offset));
      const rows = Array.from({ length }, (_, i) => row(offset + i + 1));
      return { offset, rows, nextOffset: offset + length, done: length < limit };
    }
  };
  function create() {
    const store = createStore({ pool: f.pool, contract });
    const originalWrite = store.writePage;
    store.writePage = async (...args) => {
      const saved = await originalWrite(...args);
      writes.push({ table: args[1].nome, offset: args[2], count: args[3].length });
      return saved;
    };
    const service = createService({ store, source, contract, verifyFirstBatch: async () => true, log: code => logs.push(code) });
    services.push(service);
    return { store, service };
  }
  t.after(() => services.forEach(service => service.stopWorker()));
  async function until(h, predicate) {
    for (let i = 0; i < 200; i += 1) {
      const job = await h.store.status();
      if (predicate(job)) return job;
      assert.notEqual(job?.status, 'erro', JSON.stringify(job?.error));
      await h.service.tick();
    }
    assert.fail('Coordinator did not reach expected checkpoint');
  }
  const checkpoints = async job => (await f.db.query(`SELECT table_name,page_offset::text AS offset,row_count,raw_sha256,gzip_sha256
    FROM migracao_web_firebird_v1.pages WHERE job_id=$1 ORDER BY table_name,page_offset`, [job.id])).rows;
  let h = create();
  await h.service.start('synthetic-admin');
  const before = await until(h, j => j.state.phase === 'copy' && j.state.tableIndex === 1 && j.state.offset === 103);
  const savedBefore = await checkpoints(before);
  assert.equal(savedBefore.length, 4);
  assert.equal(savedBefore.reduce((n, p) => n + p.row_count, 0), 122);
  assert.deepEqual(writes.filter(p => p.table === 'GRUPOS').map(p => p.offset), [0, 50, 100]);
  assert.deepEqual(await h.store.verifyTable(before, 'GRUPOS'), { nome: 'GRUPOS', total: 103, copied: 103, pages: 3, complete: true });

  // Reproduce the persisted stop at the end of GRUPOS, then use a new worker.
  const lease = await h.store.claim('synthetic-error-state');
  await h.store.release(lease, { status: 'erro', error: { code: 'CHECKPOINT_DIVERGENTE' } });
  h.service.stopWorker();
  h = create();
  await h.service.resume();
  const done = await until(h, j => j.status === 'concluido');
  assert.equal(done.id, before.id);
  assert.equal(done.schema, before.schema);
  assert.equal(done.contractHash, before.contractHash);
  assert.equal(done.state.applicationAdapted, false);
  assert.ok(done.tables.every(p => p.status === 'concluido' && p.copied === p.total && p.verified === p.total));
  assert.equal(done.tables.reduce((n, p) => n + p.total, 0), 1175);
  assert.equal(writes.length, 26);
  const savedAfter = await checkpoints(done);
  assert.deepEqual(savedAfter.filter(p => ['GEORGE_ITEM_OBSERVACOES', 'GRUPOS'].includes(p.table_name)), savedBefore);
  assert.equal(savedAfter.length, 26);
  assert.deepEqual(await h.store.readPage(done, 'GRUPOS', 100, 50), [row(101), row(102), row(103)]);
  assert.deepEqual(await h.store.verifyTable(done, 'MUITAS_PAGINAS'), { nome: 'MUITAS_PAGINAS', total: 1053, copied: 1053, pages: 22, complete: true });
  assert.deepEqual(await h.store.verifyTable(done, 'VAZIA'), { nome: 'VAZIA', total: 0, copied: 0, pages: 0, complete: true });

  await h.service.verify();
  await until(h, j => j.status === 'concluido');
  assert.equal(writes.length, 26, 'Repeated verification must not rewrite pages');
  assert.deepEqual(await checkpoints(done), savedAfter);

  // A numeric sort must retain the integrity checks for real checkpoint damage.
  const where = "job_id=$1 AND table_name='MUITAS_PAGINAS'";
  const rejected = () => assert.rejects(() => h.store.verifyTable(done, 'MUITAS_PAGINAS'), { code: 'CHECKPOINT_DIVERGENTE' });
  await f.db.query(`UPDATE migracao_web_firebird_v1.pages SET page_offset=51 WHERE ${where} AND page_offset=50`, [done.id]);
  await rejected();
  await f.db.query(`UPDATE migracao_web_firebird_v1.pages SET page_offset=50 WHERE ${where} AND page_offset=51`, [done.id]);
  await f.db.query(`UPDATE migracao_web_firebird_v1.pages SET row_count=49 WHERE ${where} AND page_offset=50`, [done.id]);
  await rejected();
  await f.db.query(`UPDATE migracao_web_firebird_v1.pages SET row_count=50 WHERE ${where} AND page_offset=50`, [done.id]);
  await f.db.exec('CREATE TEMP TABLE saved_last_page AS SELECT * FROM migracao_web_firebird_v1.pages WHERE false');
  await f.db.query(`INSERT INTO saved_last_page SELECT * FROM migracao_web_firebird_v1.pages WHERE ${where} AND page_offset=1050`, [done.id]);
  await f.db.query(`DELETE FROM migracao_web_firebird_v1.pages WHERE ${where} AND page_offset=1050`, [done.id]);
  await rejected();
  await f.db.exec('INSERT INTO migracao_web_firebird_v1.pages SELECT * FROM saved_last_page');
  assert.deepEqual(await checkpoints(done), savedAfter);
  assert.equal((await h.store.verifyTable(done, 'MUITAS_PAGINAS')).complete, true);
  assert.deepEqual((await f.db.query('SELECT * FROM public.clientes')).rows, [{ id: 7, marca: 'PRESERVADO' }]);
  assert.deepEqual(logs, []);
});
