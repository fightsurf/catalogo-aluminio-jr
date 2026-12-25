'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../src/services/admin/migracao-firebird/service');
const { AUTHORISED_WAIVER: rule } = require('../src/services/admin/migracao-firebird/waiver');
const contract = require('../src/services/admin/migracao-firebird/contrato.json');
const clone = value => JSON.parse(JSON.stringify(value));
const sorted = [...contract.tabelas].sort((a, b) => a.prioridade - b.prioridade || a.nome.localeCompare(b.nome));
const row = n => ({ key: n.toString(16).padStart(16, '0'), values: [String(n)] });

function fixture() {
  const snapshot = { readOnly: true, identity: 'read-only-origin', catalogFingerprint: 'original-catalog',
    tables: 44, columns: contract.resumo.colunas };
  const waiver = { ruleId: rule.ruleId, sourceTotal: 3270, retainedRows: 2100, skippedRows: 1170,
    appliedBy: 'test-admin', appliedAt: '2026-12-25T10:00:00.000Z', previousVersion: 17950,
    checkpointSha256: 'a'.repeat(64), sourceError: 'SOURCE_FLOAT_NONFINITE_UNSUPPORTED' };
  let job = { id: rule.jobId, contractHash: rule.contractHash, schema: rule.schema,
    version: 17951, status: 'executando', pauseRequested: false, leaseToken: null, leaseUntil: null, error: null,
    state: { phase: 'copy', sourceSnapshot: snapshot, targetReady: true, tableIndex: 37, offset: 0,
      verifyTableIndex: 0, verifyOffset: 0 },
    tables: sorted.map((t, index) => ({ nome: t.nome, total: t.nome === rule.tableName ? 3270 : t.nome === rule.nextTableName ? 75 : 0,
      copied: t.nome === rule.tableName ? 2100 : 0, verified: 0, status: index < 37 ? 'copiado' : 'pendente',
      ...(t.nome === rule.tableName ? { waiver } : {}) })) };
  const data = new Map(sorted.map(t => [t.nome, Array.from({ length: t.nome === rule.tableName ? 3270 : t.nome === rule.nextTableName ? 75 : 0 }, (_, i) => row(i + 1))]));
  const pages = new Map();
  for (let offset = 0; offset < 2100; offset += 50) pages.set(`${rule.tableName}:${offset}`, clone(data.get(rule.tableName).slice(offset, offset + 50)));
  const reads = [], counts = [], writes = [], manual = [], logs = [];
  let snapshots = 0, readonly = true;
  const put = (current, patch) => {
    assert.equal(current.version, job.version);
    job = { ...job, ...clone(patch), version: job.version + 1 };
    return clone(job);
  };
  const store = {
    status: async () => clone(job),
    claim: async () => ['erro', 'pausado', 'concluido'].includes(job.status) ? null : put(job, { leaseToken: 'test-lease' }),
    renew: async current => current,
    save: async (current, patch) => put(current, patch),
    release: async (current, patch) => put(current, { ...patch, leaseToken: null }),
    resume: async user => { manual.push(user); },
    resumeAutomatic: async () => null,
    requestVerify: async () => {
      assert.equal(job.status, 'concluido');
      return put(job, { status: 'verificando', state: { ...job.state, phase: 'verify', verifyTableIndex: 0, verifyOffset: 0 },
        tables: job.tables.map(t => ({ ...t, verified: 0, status: 'copiado' })) });
    },
    writePage: async (current, table, offset, rows) => {
      assert.notEqual(table.nome, rule.tableName, 'waived table must never receive new rows');
      assert(!pages.has(`${table.nome}:${offset}`));
      writes.push({ table: table.nome, offset, rows: rows.length });
      pages.set(`${table.nome}:${offset}`, clone(rows));
      return put(current, { state: { ...current.state, offset: offset + rows.length },
        tables: current.tables.map(t => t.nome === table.nome ? { ...t, copied: offset + rows.length, status: 'copiando' } : t) });
    },
    readPage: async (_current, table, offset, limit) => clone((pages.get(`${table.nome}:${offset}`) || []).slice(0, limit)),
    verifyTable: async (current, table) => {
      const counter = current.tables.find(t => t.nome === table.nome);
      const expected = table.nome === rule.tableName ? 2100 : data.get(table.nome).length;
      assert.equal(counter.copied, expected);
      const stored = [...pages].filter(([key]) => key.startsWith(`${table.nome}:`)).reduce((n, [, rows]) => n + rows.length, 0);
      assert.equal(stored, expected);
      return { complete: true };
    },
  };
  const source = {
    snapshot: async () => {
      snapshots++;
      if (!readonly) throw Object.assign(new Error(), { code: 'SOURCE_DATABASE_NOT_READ_ONLY' });
      return clone(snapshot);
    },
    guard: async () => { if (!readonly) throw Object.assign(new Error(), { code: 'SOURCE_DATABASE_NOT_READ_ONLY' }); },
    count: async table => { counts.push({ table: table.nome, total: data.get(table.nome).length }); return String(data.get(table.nome).length); },
    readPage: async (table, { offset, limit }) => {
      reads.push({ table: table.nome, offset, limit });
      if (table.nome === rule.tableName) assert(offset + limit <= 2100, 'must not reread waived remainder');
      const rows = clone(data.get(table.nome).slice(offset, offset + limit));
      return { offset, rows, nextOffset: offset + rows.length };
    },
  };
  const service = createService({ store, source, contract, verifyFirstBatch: async () => true, log: code => logs.push(code) });
  return { service, store, source, data, pages, reads, counts, writes, manual, logs,
    get: () => clone(job), set: next => { job = clone(next); }, snapshots: () => snapshots, writable: () => { readonly = false; } };
}

async function runUntil(h, predicate) {
  for (let n = 0; n < 300; n++) {
    const job = h.get();
    if (predicate(job)) return job;
    assert.notEqual(job.status, 'erro', JSON.stringify(job.error));
    await h.service.tick();
  }
  assert.fail('coordinator did not reach expected state');
}

test('waived table retains original total and copied prefix is verified through completion and verification again', async () => {
  const h = fixture();
  const originalPages = clone([...h.pages]);
  let result = await h.service.status();
  assert.equal(result.job.tabela_atual, 'GEORGE_PROD_SERIE');
  assert.equal(result.job.linhas_totais, '3345');
  assert.equal(result.job.linhas_a_copiar, '2175');
  assert.equal(result.job.linhas_dispensadas, '1170');
  assert.equal(result.job.linhas_copiadas, '2100');
  assert.equal(result.job.dispensa_autorizada_pendente, null);
  const done = await runUntil(h, j => j.status === 'concluido');
  const group = done.tables.find(t => t.nome === rule.tableName);
  assert.equal(group.total, 3270); assert.equal(group.copied, 2100); assert.equal(group.verified, 2100);
  assert.equal(group.status, 'concluido'); assert.equal(group.waiver.skippedRows, 1170);
  assert.equal(done.state.applicationAdapted, false);
  assert.deepEqual(h.writes, [{ table: rule.nextTableName, offset: 0, rows: 50 }, { table: rule.nextTableName, offset: 50, rows: 25 }]);
  assert.deepEqual([...h.pages].filter(([key]) => key.startsWith(rule.tableName + ':')), originalPages);
  const groupReads = h.reads.filter(r => r.table === rule.tableName);
  assert.equal(groupReads.length, 42); assert.equal(groupReads.at(-1).offset, 2050);
  assert(h.counts.some(c => c.table === rule.tableName && c.total === 3270));
  result = await h.service.status();
  assert.equal(result.job.concluido_com_dispensa, true); assert.equal(result.job.tabelas_concluidas, 44);
  assert.equal(result.job.linhas_copiadas, '2175'); assert.equal(result.job.linhas_totais, '3345');
  const visible = result.job.tabelas.find(t => t.nome === rule.tableName);
  assert.equal(visible.linhas_verificadas, '2100'); assert.equal(visible.linhas_dispensadas, '1170');
  await h.service.verify(); await runUntil(h, j => j.status === 'concluido');
  assert.equal(h.writes.length, 2); assert.equal(h.reads.filter(r => r.table === rule.tableName).length, 84);
  assert.deepEqual(h.get().tables.find(t => t.nome === rule.tableName).waiver, group.waiver);
  assert.deepEqual(h.logs, []);
});

test('pending waiver is only announced and never applied by status, worker or automatic resume', async () => {
  const h = fixture(), job = h.get();
  delete job.tables[36].waiver;
  job.status = 'erro'; job.error = { code: 'SOURCE_FLOAT_NONFINITE_UNSUPPORTED' };
  job.state.tableIndex = 36; job.state.offset = 2100; job.tables[36].status = 'copiando';
  h.set(job);
  const before = h.get();
  const visible = (await h.service.status()).job;
  assert.deepEqual(visible.dispensa_autorizada_pendente, { tabela: rule.tableName, linhas_preservadas: '2100', linhas_dispensadas: '1170', proxima_tabela: rule.nextTableName });
  assert.equal(visible.linhas_dispensadas, '0'); assert.equal(visible.linhas_a_copiar, '3345');
  assert.equal(visible.retomada_automatica, false);
  await h.service.tick();
  await h.service.resumeAutomatic({ jobId: job.id, version: job.version });
  assert.deepEqual(h.get(), before); assert.equal(h.snapshots(), 0); assert.equal(h.reads.length, 0);
  await h.service.resume('authenticated-admin');
  assert.deepEqual(h.manual, ['authenticated-admin']);
});

test('waiver does not hide changed content in the retained prefix', async () => {
  const h = fixture();
  await runUntil(h, j => j.state.phase === 'verify' && j.state.verifyTableIndex === 36);
  h.pages.get(`${rule.tableName}:0`)[0].values[0] = 'changed';
  await h.service.tick();
  assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'CONTEUDO_DIVERGENTE');
  assert.equal(h.get().tables[36].verified, 0); assert.equal(h.get().tables[36].waiver.skippedRows, 1170);
});

test('waiver still checks original source count rather than the retained count', async () => {
  const h = fixture();
  await runUntil(h, j => j.state.phase === 'verify' && j.state.verifyTableIndex === 36 && j.state.verifyOffset === 2100);
  h.data.get(rule.tableName).pop();
  await h.service.tick();
  assert.equal(h.get().status, 'erro'); assert.equal(h.get().error.code, 'CONTAGEM_DIVERGENTE');
  assert.notEqual(h.get().tables[36].status, 'concluido');
});

test('waiver does not bypass final read-only guard or incomplete verification', async () => {
  const h = fixture();
  await runUntil(h, j => j.state.phase === 'final');
  const before = h.get();
  const incomplete = clone(before); incomplete.tables[36].verified = 2050; h.set(incomplete);
  await h.service.tick(); assert.equal(h.get().error.code, 'CONTAGEM_DIVERGENTE');
  h.set(before); h.writable();
  await h.service.tick(); assert.equal(h.get().error.code, 'SOURCE_DATABASE_NOT_READ_ONLY');
});
