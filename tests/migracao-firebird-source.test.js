'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const contract = require('../src/services/admin/migracao-firebird/contrato.json');
const { criarFonte, _test } = require('../src/services/admin/migracao-firebird/source');

// Synthetic values only. These tests need neither Firebird nor an HTTP connection.
const guardRow = {
  ro: '1', dialect: '3', page_size: '4096', pages: '123', ods_major: '11', ods_minor: '2',
  created: '2026-12-23 01:02:03.0000', db_name: 'synthetic-test-only.fdb', engine: '2.5.9'
};
const metadata = [...contract.tabelas].sort((a, b) => a.nome < b.nome ? -1 : a.nome > b.nome ? 1 : 0)
  .flatMap((table) => table.colunas.map((column) => ({
    tab: table.nome, col: column.nome, pos: column.posicao, typ: column.tipo,
    sub: column.subtipo, len: column.comprimento_bytes, sc: column.escala,
    prec: column.precisao, cs: column.charset_id, dims: column.dimensoes,
    calc: column.calculada ? 1 : 0, nullable: column.nullable ? 1 : 0, persistent: 1
  })));
const response = (linhas) => ({ linhas, somente_leitura: true, truncado: false, quantidade_linhas: linhas.length });

function syntheticCells(table) {
  const cells = {};
  for (const [index, column] of table.colunas.entries()) {
    const alias = `c${index}`;
    if (column.codec === 'bytes') {
      const bytes = column.tipo === 14 ? Buffer.alloc(column.comprimento_bytes, 32) : Buffer.from([32, 0, 255]).subarray(0, column.comprimento_bytes);
      for (const fragment of _test.columnFragments(column, index)) {
        cells[fragment.alias] = bytes.subarray(fragment.part * 512, (fragment.part + 1) * 512).toString('hex').toUpperCase();
      }
    } else if (column.codec.startsWith('float')) {
      cells[alias] = 1.5;
      cells[`n${index}`] = 0;
      cells[`z${index}`] = 0;
    } else if (column.codec === 'inteiro') cells[alias] = '1';
    else if (column.codec === 'decimal') cells[alias] = column.escala < 0 ? '0.' + '0'.repeat(-column.escala) : '0';
    else if (column.codec === 'date') cells[alias] = '2026-12-23';
    else if (column.codec === 'time') cells[alias] = '12:13:14.1234';
    else if (column.codec === 'timestamp') cells[alias] = '2026-12-23 12:13:14.1234';
    else assert.fail('Unsupported fixture codec');
  }
  return cells;
}

function fixture({ tableName = 'GRUPOS', override = () => undefined } = {}) {
  const calls = [];
  const table = contract.tabelas.find((item) => item.nome === tableName);
  assert.ok(table);
  const cells = syntheticCells(table);
  const plans = _test.planTable(table);
  const pages = new Map(plans.map((plan) => [plan.sql, [{
    k: '0000000000000001', ...Object.fromEntries(plan.fragments.map((fragment) => [fragment.alias, cells[fragment.alias]]))
  }]]));
  const consultar = async (sql) => {
    calls.push(sql);
    const replaced = override(sql, calls, pages);
    if (replaced !== undefined) return replaced;
    if (sql === _test.GUARD_SQL) return response([{ ...guardRow }]);
    if (sql.includes('FROM RDB$RELATION_FIELDS')) {
      const offset = Number(sql.match(/SKIP (\d+)/)[1]);
      return response(structuredClone(metadata.slice(offset, offset + 500)));
    }
    if (sql.includes('COUNT(*)')) return response([{ n: '1' }]);
    if (pages.has(sql)) return response(structuredClone(pages.get(sql)));
    throw new Error('Unexpected synthetic query');
  };
  return { source: criarFonte({ consultar, contrato: contract }), calls, table, cells, plans };
}

test('catálogo aprovado é paginado, validado e permite uma página sintética', async () => {
  const f = fixture();
  const snapshot = await f.source.snapshot();
  assert.equal(snapshot.readOnly, true);
  assert.equal(snapshot.tables, 44);
  assert.equal(snapshot.columns, 719);
  assert.match(snapshot.identity, /^[0-9a-f]{64}$/);
  assert.match(snapshot.catalogFingerprint, /^[0-9a-f]{64}$/);
  assert.equal(f.calls.filter((sql) => sql.includes('FROM RDB$RELATION_FIELDS')).length, 2);
  assert.equal(await f.source.count(f.table), '1');
  const page = await f.source.readPage(f.table);
  assert.equal(page.offset, 0);
  assert.equal(page.nextOffset, 1);
  assert.equal(page.done, true);
  assert.equal(page.rows[0].key, '0000000000000001');
  assert.deepEqual(page.rows[0].values, f.table.colunas.map((column, index) => _test.validateCell(column, f.cells[`c${index}`], f.cells, index)));
  assert.ok(f.calls.every((sql) => /^SELECT\b/.test(sql)));
});

test('bytes NONE preservam NULL, vazio, espaços, todos os bytes e blocos de 512', () => {
  const column = { nome: 'VAL', codec: 'bytes', charset: 'NONE', comprimento_bytes: 1024, tipo: 37, nullable: true };
  assert.equal(_test.validateCell(column, null, { c0_0: null, c0_1: null }, 0), null);
  assert.equal(_test.validateCell(column, null, { c0_0: '', c0_1: '' }, 0), '');
  assert.equal(_test.validateCell(column, null, { c0_0: '202000FF', c0_1: '' }, 0), 'ICAA/w==');
  const raw = Buffer.from(Array.from({ length: 768 }, (_, index) => index % 256));
  const parts = { c0_0: raw.subarray(0, 512).toString('hex').toUpperCase(), c0_1: raw.subarray(512).toString('hex').toUpperCase() };
  assert.equal(_test.validateCell(column, null, parts, 0), raw.toString('base64'));
  assert.throws(() => _test.validateCell(column, null, { c0_0: '00', c0_1: 'FF' }, 0), { code: 'SOURCE_BYTES_PARTS_INVALID' });
  assert.throws(() => _test.validateCell(column, null, { c0_0: null, c0_1: '' }, 0), { code: 'SOURCE_BYTES_PARTS_DIVERGED' });
  assert.throws(() => _test.validateCell(column, null, { c0_0: 'F', c0_1: '' }, 0), { code: 'SOURCE_BYTES_PARTS_INVALID' });
  const fixed = { ...column, tipo: 14, comprimento_bytes: 4 };
  assert.equal(_test.validateCell(fixed, null, { c0_0: '20202020' }, 0), Buffer.alloc(4, 32).toString('base64'));
  assert.throws(() => _test.validateCell(fixed, null, { c0_0: '' }, 0), { code: 'SOURCE_CHAR_LENGTH_INVALID' });
});

test('inteiros, decimais e datas mantêm precisão textual e distinguem NULL', () => {
  const check = (column, value) => _test.validateCell({ nullable: true, ...column }, value, {}, 0);
  for (const value of ['9223372036854775807', '-9223372036854775808', '-1', '0']) assert.equal(check({ codec: 'inteiro' }, value), value);
  assert.equal(check({ codec: 'decimal', escala: -2 }, '-92233720368547758.07'), '-92233720368547758.07');
  assert.equal(check({ codec: 'date' }, '2026-12-23'), '2026-12-23');
  assert.equal(check({ codec: 'time' }, '23:59:59.9999'), '23:59:59.9999');
  assert.equal(check({ codec: 'timestamp' }, '2026-12-23 23:59:59.9999'), '2026-12-23 23:59:59.9999');
  assert.equal(check({ codec: 'inteiro' }, null), null);
  assert.throws(() => check({ codec: 'inteiro', nullable: false }, null), { code: 'SOURCE_REQUIRED_VALUE_NULL' });
  assert.throws(() => check({ codec: 'inteiro' }, 9223372036854775807), { code: 'SOURCE_SCALAR_NOT_STRING' });
  assert.throws(() => check({ codec: 'decimal', escala: -2 }, '1.2'), { code: 'SOURCE_DECIMAL_SCALE_INVALID' });
  assert.throws(() => check({ codec: 'time' }, '12:13:14.123'), { code: 'SOURCE_TIME_INVALID' });
});

test('floats finitos passam pelo JSON com zero negativo preservado; não finitos são bloqueados', () => {
  const formats = [
    { codec: 'float32', hex: ['00000000', '80000000', '00000001', '80000001', '007fffff', '00800000', '3f800000', '3f800001', '7f7fffff', 'ff7fffff'] },
    { codec: 'float64', hex: ['0000000000000000', '8000000000000000', '0000000000000001', '8000000000000001', '000fffffffffffff', '0010000000000000', '3ff0000000000000', '3ff0000000000001', '7fefffffffffffff', 'ffefffffffffffff'] }
  ];
  for (const format of formats) {
    const column = { codec: format.codec, nullable: true };
    for (const hex of format.hex) {
      const bytes = Buffer.from(hex, 'hex');
      const value = format.codec === 'float32' ? bytes.readFloatBE() : bytes.readDoubleBE();
      const transported = JSON.parse(JSON.stringify({ value })).value;
      assert.equal(_test.validateCell(column, transported, { n0: 0, z0: Object.is(value, -0) ? 1 : 0 }, 0), hex);
    }
    assert.equal(_test.validateCell(column, null, { n0: 1, z0: 0 }, 0), null);
    for (const value of [null, NaN, Infinity, -Infinity]) assert.throws(() => _test.validateCell(column, value, { n0: 0, z0: 0 }, 0), { code: 'SOURCE_FLOAT_NONFINITE_UNSUPPORTED' });
    assert.throws(() => _test.validateCell(column, 1, { n0: 0, z0: 1 }, 0), { code: 'SOURCE_FLOAT_FLAGS_INVALID' });
  }
});

test('SQL fica no escopo aprovado e respeita limites de tamanho e paginação', async () => {
  const excluded = ['UFS', 'MUNICIPIOS', 'FAVORECIDOS', 'COMISSOES', 'TITULOSARECEBER', 'PLANOSPAGAMENTO', 'TIPOSMOVIMENTO', 'MATERIASPRIMAS', 'CARGOS', 'GEORGE_FUNC'];
  for (const table of contract.tabelas) {
    assert.ok(!excluded.includes(table.nome));
    for (const plan of _test.planTable(table, { offset: 2147483647, limit: 50 })) {
      assert.match(plan.sql, /^SELECT FIRST 50 /);
      assert.ok(plan.sql.includes(`FROM (SELECT FIRST 50 SKIP 2147483647 p.RDB$DB_KEY AS row_key FROM "${table.nome}" p ORDER BY p.RDB$DB_KEY) q JOIN "${table.nome}" t ON t.RDB$DB_KEY=q.row_key`));
      assert.ok(plan.sql.length <= _test.MAX_SQL);
      assert.ok(!/;|--|\/\*/.test(plan.sql));
    }
  }
  const f = fixture();
  await assert.rejects(f.source.readPage('GRUPOS'), { code: 'SOURCE_SNAPSHOT_REQUIRED' });
  for (const name of excluded) {
    assert.throws(() => f.source.estimateQueries(name), { code: 'SOURCE_TABLE_NOT_APPROVED' });
    await assert.rejects(f.source.count(name), { code: 'SOURCE_TABLE_NOT_APPROVED' });
  }
  assert.equal(f.calls.length, 0);
  await f.source.snapshot();
  for (const options of [{ limit: 0 }, { limit: 51 }, { offset: -1 }, { offset: 2147483648 }, { offset: 0.5 }]) {
    await assert.rejects(f.source.readPage('GRUPOS', options), { code: 'SOURCE_PAGE_INVALID' });
  }
});

test('banco gravável, versão incompatível, mudança de origem e catálogo divergente interrompem', async () => {
  for (const [patch, code] of [
    [{ ro: '0' }, 'SOURCE_DATABASE_NOT_READ_ONLY'],
    [{ dialect: '1' }, 'SOURCE_VERSION_UNSUPPORTED'],
    [{ engine: '3.0.0' }, 'SOURCE_VERSION_UNSUPPORTED']
  ]) {
    const f = fixture({ override: (sql) => sql === _test.GUARD_SQL ? response([{ ...guardRow, ...patch }]) : undefined });
    await assert.rejects(f.source.snapshot(), { code });
    assert.equal(f.calls.length, 1);
  }
  let change = false;
  const changed = fixture({ override: (sql) => change && sql === _test.GUARD_SQL ? response([{ ...guardRow, created: '2020-01-01 00:00:00.0000' }]) : undefined });
  await changed.source.snapshot();
  change = true;
  await assert.rejects(changed.source.readPage('GRUPOS'), { code: 'SOURCE_IDENTITY_CHANGED' });
  const drift = fixture({ override: (sql) => {
    if (!sql.includes('FROM RDB$RELATION_FIELDS')) return undefined;
    const offset = Number(sql.match(/SKIP (\d+)/)[1]);
    const rows = structuredClone(metadata.slice(offset, offset + 500));
    if (offset === 0) rows[0].len += 1;
    return response(rows);
  } });
  await assert.rejects(drift.source.snapshot(), { code: 'SOURCE_SCHEMA_CHANGED' });
  assert.ok(!drift.calls.some((sql) => sql.includes('COUNT(*)')));
});

test('truncamento, campo ausente e mudança de chave entre partes não produzem uma página', async () => {
  for (const [fault, expectedCode] of [['truncated', 'SOURCE_RESPONSE_INVALID'], ['missing', 'SOURCE_FIELD_MISSING'], ['key', 'SOURCE_PAGE_CHANGED']]) {
    let pagesRead = 0;
    const f = fixture({ tableName: 'ITENS', override: (sql, _calls, pages) => {
      if (!pages.has(sql)) return undefined;
      pagesRead += 1;
      const rows = structuredClone(pages.get(sql));
      if (fault === 'truncated') return { ...response(rows), truncado: true };
      if (fault === 'missing') delete rows[0][Object.keys(rows[0]).find((key) => key !== 'k')];
      if (fault === 'key' && pagesRead > 1) rows[0].k = 'FFFFFFFFFFFFFFFF';
      return response(rows);
    } });
    assert.ok(f.plans.length > 1);
    await f.source.snapshot();
    await assert.rejects(f.source.readPage('ITENS'), { code: expectedCode });
  }
});

test('somente códigos de transporte conhecidos atravessam o adaptador', async () => {
  const known = ['PONTE_NAO_CONFIGURADA', 'PONTE_TEMPO_ESGOTADO', 'PONTE_ACESSO_RECUSADO', 'PONTE_INDISPONIVEL', 'PONTE_RESPOSTA_INVALIDA', 'PONTE_RESPOSTA_GRANDE', 'PONTE_CONTRATO_INVALIDO'];
  for (const code of [...known, 'UNEXPECTED_DRIVER_ERROR']) {
    const source = criarFonte({ contrato: contract, consultar: async () => { throw Object.assign(new Error('synthetic-private-value'), { code }); } });
    await assert.rejects(source.snapshot(), (error) => {
      assert.equal(error.code, known.includes(code) ? code : 'SOURCE_QUERY_FAILED');
      assert.doesNotMatch(error.message, /synthetic-private-value/);
      return true;
    });
  }
});
