'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { createStore, StorageError } = require('../src/services/admin/migracao-firebird/storage');
const { AUTHORISED_WAIVER: rule, pendingWaiver, waiverFor, copyTarget } = require('../src/services/admin/migracao-firebird/waiver');
const contract = require('../src/services/admin/migracao-firebird/contrato.json');
const table = contract.tabelas.find(t => t.nome === rule.tableName);

function row(n) {
  return { key: n.toString(16).padStart(16, '0'),
    values: [String(n), null, '1', '80000000', '3f800000', '00000001', '2026-12-23 12:34:56.7890', null] };
}
async function rejectsCode(action, code) {
  await assert.rejects(action, error => error instanceof StorageError && error.code === code);
}
async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ajr-waiver-'));
  let db = await PGlite.create({ dataDir: dir, database: 'postgres' });
  await db.exec('CREATE DATABASE jr_crm'); await db.close();
  db = await PGlite.create({ dataDir: dir, database: 'jr_crm' });
  await db.exec("CREATE TABLE public.clientes(id integer PRIMARY KEY, marca text); INSERT INTO public.clientes VALUES(1,'SENTINELA');");
  let inject = null, tail = Promise.resolve();
  const pool = { connect: async () => {
    const previous = tail; let release;
    tail = new Promise(resolve => { release = resolve; }); await previous;
    return { query: async (sql, values = []) => {
      if (inject) await inject('before', sql, values);
      const result = values.length ? await db.query(sql, values) : (await db.exec(sql)).at(-1) || { rows: [] };
      if (inject) await inject('after', sql, values);
      return result;
    }, release };
  } };
  const store = createStore({ pool, contract });
  assert.equal(store.contractHash, rule.contractHash);
  const created = await store.start('fixture');
  await db.query('UPDATE migracao_web_firebird_v1.jobs SET id=$1,target_schema=$2 WHERE id=$3', [rule.jobId, rule.schema, created.id]);
  let job = await store.claim('fixture-worker');
  job = await store.save(job, { state: { ...job.state, sourceSnapshot: { readOnly: true, identity: 'synthetic' }, preflightIndex: 44 },
    tables: job.tables.map((t, i) => ({ ...t, total: t.nome === rule.tableName ? 3270 : 0, status: i < 36 ? 'copiado' : 'pendente' })) });
  job = await store.ensureTarget(job);
  job = await store.save(job, { status: 'executando', state: { ...job.state, phase: 'copy', tableIndex: 36, offset: 0 } });
  for (let offset = 0; offset < 2100; offset += 50) {
    job = await store.writePage(job, table, offset, Array.from({ length: 50 }, (_, i) => row(offset + i + 1)));
  }
  job = await store.release(job, { status: 'erro', error: { code: rule.errorCode } });
  async function restore(snapshot) {
    await db.query(`UPDATE migracao_web_firebird_v1.jobs SET status=$1,state=$2::jsonb,tables=$3::jsonb,version=$4,
      pause_requested=$5,error=$6::jsonb,lease_until=NULL,lease_token=NULL,owner=NULL,updated_at=$7 WHERE id=$8`,
    [snapshot.status, JSON.stringify(snapshot.state), JSON.stringify(snapshot.tables), snapshot.version,
      snapshot.pauseRequested, JSON.stringify(snapshot.error), snapshot.updatedAt, snapshot.id]);
  }
  async function savedPages() {
    return (await db.query('SELECT page_offset::text,row_count,raw_sha256,gzip_sha256,encode(gzip,\'hex\') AS bytes FROM migracao_web_firebird_v1.pages ORDER BY page_offset')).rows;
  }
  return { db, store, pool, initial: job, restore, savedPages, inject: fn => { inject = fn; },
    close: async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('dispensa é limitada à execução, tabela e prefixo autorizados', () => {
  const job = { id: rule.jobId, contractHash: rule.contractHash, schema: rule.schema, status: 'erro',
    state: { phase: 'copy', targetReady: true, tableIndex: 36, offset: 2100 },
    error: { code: rule.errorCode }, tables: Array.from({ length: 44 }, (_, i) => ({ nome: `T${i}` })) };
  job.tables[36] = { nome: rule.tableName, total: 3270, copied: 2100, verified: 0 };
  job.tables[37] = { nome: rule.nextTableName };
  assert.equal(pendingWaiver(job), true);
  for (const change of [
    { id: '00000000-0000-0000-0000-000000000000' }, { contractHash: 'f'.repeat(64) },
    { schema: 'fbw_0000000000000000' }, { status: 'executando' }, { error: { code: 'PONTE_INDISPONIVEL' } },
    { state: { ...job.state, offset: 2050 } }, { state: { ...job.state, tableIndex: 35 } },
    { leaseUntil: new Date(Date.now() + 60000).toISOString() },
  ]) assert.equal(pendingWaiver({ ...job, ...change }), false);
  assert.equal(copyTarget({}, { total: null }), null);
  assert.equal(copyTarget({}, { total: 7 }), 7);
  const counter = { ...job.tables[36], waiver: { ruleId: rule.ruleId, retainedRows: 2100, skippedRows: 1170,
    sourceTotal: 3270, sourceError: rule.errorCode, appliedBy: 'admin', appliedAt: '2026-12-25T10:00:00.000Z',
    previousVersion: 1, checkpointSha256: 'a'.repeat(64) } };
  assert.equal(copyTarget(job, counter), 2100);
  assert.equal(waiverFor(job, counter), counter.waiver);
  for (const change of [{ skippedRows: 1171 }, { retainedRows: 3270 }, { appliedBy: '' }, { extra: true }, { sourceError: 'OUTRO' }]) {
    assert.throws(() => waiverFor(job, { ...counter, waiver: { ...counter.waiver, ...change } }), { code: 'DISPENSA_INVALIDA' });
  }
  assert.throws(() => waiverFor(job, { ...counter, nome: rule.nextTableName }), { code: 'DISPENSA_INVALIDA' });
});

test('Retomar dispensa somente o restante aprovado, com atomicidade e preservação do prefixo', async t => {
  const f = await fixture(); t.after(() => f.close());
  const { store, db, initial } = f;
  const pagesBefore = await f.savedPages();
  const dataBefore = (await db.query(`SELECT * FROM "${rule.schema}"."${rule.tableName}" ORDER BY __fb_linha`)).rows;
  assert.equal(pagesBefore.length, 42); assert.equal(dataBefore.length, 2100);

  await t.test('status, claim e retomada automática não aplicam a autorização', async () => {
    assert.equal(pendingWaiver(await store.status()), true);
    assert.equal(await store.claim('startup-worker'), null);
    assert.equal(await store.resumeAutomatic({ jobId: initial.id, version: initial.version }), null);
    assert.deepEqual(await store.status(), initial);
    await rejectsCode(() => store.resume(), 'USUARIO_INVALIDO');
    assert.deepEqual(await store.status(), initial);
  });

  await t.test('lease ativo e checkpoints diferentes bloqueiam a dispensa', async () => {
    await db.query("UPDATE migracao_web_firebird_v1.jobs SET lease_until=clock_timestamp()+interval '1 minute' WHERE id=$1", [initial.id]);
    await rejectsCode(() => store.resume('admin'), 'EXECUCAO_AINDA_ATIVA');
    await f.restore(initial);
    await db.query("UPDATE migracao_web_firebird_v1.jobs SET state=jsonb_set(state,'{offset}','2099') WHERE id=$1", [initial.id]);
    await rejectsCode(() => store.resume('admin'), 'DISPENSA_CHECKPOINT_DIVERGENTE');
    await f.restore(initial);
    await db.exec('UPDATE migracao_web_firebird_v1.pages SET page_offset=2051 WHERE page_offset=2050');
    await rejectsCode(() => store.resume('admin'), 'DISPENSA_CHECKPOINT_DIVERGENTE');
    await db.exec('UPDATE migracao_web_firebird_v1.pages SET page_offset=2050 WHERE page_offset=2051');
    assert.deepEqual(await store.status(), initial);
  });

  await t.test('dados e arquivos adulterados no prefixo impedem a dispensa', async () => {
    await db.exec(`UPDATE "${rule.schema}"."${rule.tableName}" SET "CODIGO"=9999 WHERE __fb_linha=1`);
    await rejectsCode(() => store.resume('admin'), 'CONTEUDO_DESTINO_DIVERGENTE');
    await db.exec(`UPDATE "${rule.schema}"."${rule.tableName}" SET "CODIGO"=1 WHERE __fb_linha=1`);
    const original = (await db.query('SELECT gzip FROM migracao_web_firebird_v1.pages WHERE page_offset=0')).rows[0].gzip;
    await db.query('UPDATE migracao_web_firebird_v1.pages SET gzip=$1 WHERE page_offset=0', [Buffer.from('alterado')]);
    await rejectsCode(() => store.resume('admin'), 'ARQUIVO_PERSISTIDO_DIVERGENTE');
    await db.query('UPDATE migracao_web_firebird_v1.pages SET gzip=$1 WHERE page_offset=0', [original]);
    assert.deepEqual(await store.status(), initial);
  });

  await t.test('falha anterior ao commit desfaz toda a decisão', async () => {
    let armed = true;
    f.inject(async (when, sql) => {
      if (armed && when === 'before' && sql.includes('SET status=$1,pause_requested=false')) { armed = false; throw new Error('fixture failure'); }
    });
    await rejectsCode(() => store.resume('admin'), 'FALHA_PERSISTENCIA'); f.inject(null);
    assert.deepEqual(await store.status(), initial);
    assert.deepEqual(await f.savedPages(), pagesBefore);
  });

  await t.test('commit com resposta perdida é recuperado sem reaplicar ou pular a próxima tabela', async () => {
    let changed = false, armed = true;
    f.inject(async (when, sql) => {
      if (when === 'after' && sql.includes('SET status=$1,pause_requested=false')) changed = true;
      if (changed && armed && when === 'after' && sql === 'COMMIT') { armed = false; throw new Error('ACK perdido'); }
    });
    await rejectsCode(() => store.resume('admin'), 'COMMIT_INDETERMINADO'); f.inject(null);
    const applied = await store.status();
    assert.equal(applied.status, 'executando'); assert.equal(applied.state.tableIndex, 37); assert.equal(applied.state.offset, 0);
    assert.equal(applied.tables[37].nome, rule.nextTableName);
    assert.equal(applied.tables[36].copied, 2100); assert.equal(applied.tables[36].total, 3270);
    assert.equal(applied.tables[36].verified, 0); assert.equal(applied.tables[36].waiver.skippedRows, 1170);
    assert.equal(applied.tables[36].waiver.appliedBy, 'admin');
    assert.equal(applied.tables[36].waiver.previousVersion, initial.version);
    assert.equal(applied.version, initial.version + 1); assert.equal(applied.error, null);
    assert.deepEqual(applied.tables.filter(t => t.nome !== rule.tableName), initial.tables.filter(t => t.nome !== rule.tableName));
    assert.deepEqual(await store.resume('admin'), applied);
    const repeated = await Promise.all([store.resume('admin'), store.resume('admin')]);
    assert(repeated.every(result => result.version === applied.version && result.state.tableIndex === 37));
    assert.deepEqual(await f.savedPages(), pagesBefore);
    assert.deepEqual((await db.query(`SELECT * FROM "${rule.schema}"."${rule.tableName}" ORDER BY __fb_linha`)).rows, dataBefore);
    assert.equal(pendingWaiver(applied), false);
  });

  await t.test('autorização é imutável e não permite novas linhas no restante dispensado', async () => {
    let job = await store.claim('after-waiver');
    const altered = job.tables.map(t => t.nome === rule.tableName ? { ...t, waiver: { ...t.waiver, appliedBy: 'other-admin' } } : t);
    await rejectsCode(() => store.save(job, { tables: altered }), 'DISPENSA_IMUTAVEL');
    const removed = job.tables.map(t => { if (t.nome !== rule.tableName) return t; const { waiver, ...rest } = t; return rest; });
    await rejectsCode(() => store.save(job, { tables: removed }), 'DISPENSA_IMUTAVEL');
    await rejectsCode(() => store.writePage(job, table, 2100, [row(2101)]), 'DISPENSA_INTERVALO_ENCERRADO');
    assert.deepEqual(await store.verifyTable(job, table), { nome: rule.tableName, total: 3270, copied: 2100, waived: 1170, pages: 42, complete: true });
    assert.deepEqual(await store.readPage(job, table, 2050, 50), Array.from({ length: 50 }, (_, i) => row(2051 + i)));
    await db.query('UPDATE migracao_web_firebird_v1.pages SET raw_sha256=$1 WHERE page_offset=0', ['a'.repeat(64)]);
    await rejectsCode(() => store.verifyTable(job, table), 'DISPENSA_CHECKPOINT_DIVERGENTE');
    await db.query('UPDATE migracao_web_firebird_v1.pages SET raw_sha256=$1 WHERE page_offset=0', [pagesBefore[0].raw_sha256]);
    await rejectsCode(() => store.save(job, { status: 'concluido', state: { ...job.state, phase: 'complete' } }), 'VERIFICACAO_INCOMPLETA');
    job = await store.release(job, { status: 'concluido', state: { ...job.state, phase: 'complete' },
      tables: job.tables.map(counter => ({ ...counter, verified: copyTarget(job, counter), status: 'concluido' })) });
    assert.equal(job.tables[36].verified, 2100);
    const checked = await store.requestVerify();
    assert.equal(checked.status, 'verificando'); assert.equal(checked.state.verifyTableIndex, 0);
    assert.equal(checked.tables[36].verified, 0); assert.equal(checked.tables[36].total, 3270);
    assert.deepEqual(checked.tables[36].waiver, job.tables[36].waiver);
    await store.pause(); const resumed = await store.resume('admin');
    assert.deepEqual(resumed.tables[36].waiver, job.tables[36].waiver);
    assert.deepEqual(await f.savedPages(), pagesBefore);
    assert.deepEqual((await db.query('SELECT * FROM public.clientes')).rows, [{ id: 1, marca: 'SENTINELA' }]);
  });
});
