'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const contract = require('../src/services/admin/migracao-firebird/contrato.json');
const { criarFonte, _test } = require('../src/services/admin/migracao-firebird/source');

// Evaluate only the small integer expressions emitted inside the hexadecimal
// SUBSTRING calls. ASCII_VAL is replaced with the UDF's signed or unsigned value.
// This exercises the generated SQL indices, without evaluating arbitrary SQL.
function closingParenthesis(text, opening) {
  let depth = 0;
  for (let i = opening; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && --depth === 0) return i;
  }
  assert.fail('Unbalanced generated expression');
}
function hexTerms(sql) {
  const prefix = "SUBSTRING('0123456789ABCDEF' FROM ";
  const found = [];
  for (let at = sql.indexOf(prefix); at !== -1; at = sql.indexOf(prefix, at + prefix.length)) {
    found.push(sql.slice(at, closingParenthesis(sql, at + 'SUBSTRING'.length) + 1));
  }
  return found;
}
function arithmetic(text) {
  const tokens = text.match(/BIN_AND|BIN_SHR|-?\d+|[()+,]/g) || [];
  assert.equal(tokens.join(''), text.replace(/\s/g, ''), 'Unexpected expression');
  let i = 0;
  function value() {
    const token = tokens[i++];
    if (/^-?\d+$/.test(token || '')) return Number(token);
    assert.ok(token === 'BIN_AND' || token === 'BIN_SHR');
    assert.equal(tokens[i++], '(');
    const a = sum();
    assert.equal(tokens[i++], ',');
    const b = sum();
    assert.equal(tokens[i++], ')');
    return token === 'BIN_AND' ? a & b : a >> b;
  }
  function sum() {
    let result = value();
    while (tokens[i] === '+') { i += 1; result += value(); }
    return result;
  }
  const result = sum();
  assert.equal(i, tokens.length);
  return result;
}
function position(term, asciiValue) {
  let expression = term;
  for (let at = expression.indexOf('ASCII_VAL('); at !== -1; at = expression.indexOf('ASCII_VAL(')) {
    const end = closingParenthesis(expression, at + 'ASCII_VAL'.length);
    expression = expression.slice(0, at) + asciiValue + expression.slice(end + 1);
  }
  const match = /^SUBSTRING\('0123456789ABCDEF' FROM (.+) FOR 1\)$/.exec(expression);
  assert.ok(match, 'Expected generated hexadecimal SUBSTRING');
  return arithmetic(match[1]);
}
function character(term, byte, signed = true) {
  const at = position(term, signed && byte > 127 ? byte - 256 : byte);
  if (at < 1 || at > 16) throw Object.assign(new Error('Invalid SUBSTRING offset'), { offset: at });
  return '0123456789ABCDEF'[at - 1];
}
function encodeByte(terms, byte, signed) {
  assert.equal(terms.length, 2);
  return terms.map(term => character(term, byte, signed)).join('');
}
function digest(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

test('regression: legacy signed ASCII_VAL produces the reported -2 offset; corrected SQL keeps the byte', () => {
  const legacy = "SUBSTRING('0123456789ABCDEF' FROM 1+BIN_SHR(ASCII_VAL(SUBSTRING(t.RDB$DB_KEY FROM 1 FOR 1)),4) FOR 1)";
  assert.equal(position(legacy, -48), -2);
  assert.throws(() => character(legacy, 0xd0), { offset: -2 });
  const fixed = hexTerms(_test.dbKeyHex()).slice(0, 2);
  assert.equal(encodeByte(fixed, 0xd0, true), 'D0');
  assert.equal(encodeByte(fixed, 0xd0, false), 'D0');
});

test('all256 byte values remain exact at all8 DBKEY positions with signed or unsigned ASCII_VAL', () => {
  const terms = hexTerms(_test.dbKeyHex());
  assert.equal(terms.length, 16);
  for (let byte = 0; byte < 256; byte += 1) {
    for (const signed of [true, false]) {
      const result = terms.map(term => character(term, byte, signed)).join('');
      assert.equal(result, Buffer.alloc(8, byte).toString('hex').toUpperCase());
    }
  }
});

test('all256 text bytes and chunk boundaries produce positive hexadecimal positions', () => {
  const length = 4000;
  for (let start = 0; start < length; start += 512) {
    const size = Math.min(512, length - start);
    const sql = _test.bytesChunk('t."OBS"', length, start, size);
    assert.ok(sql.includes(`FROM ${start + 1} FOR ${size}`));
    const terms = hexTerms(sql);
    assert.equal(terms.length, 2);
    for (let byte = 0; byte < 256; byte += 1) {
      const expected = byte.toString(16).padStart(2, '0').toUpperCase();
      assert.equal(encodeByte(terms, byte, true), expected);
      assert.equal(encodeByte(terms, byte, false), expected);
    }
  }
});

test('replanned queries cover every field once and stay within11800 characters for all44 tables', () => {
  assert.equal(contract.tabelas.length, 44);
  for (const table of contract.tabelas) {
    for (const offset of [0, 50, 2147483647]) {
      const plans = _test.planTable(table, { offset, limit: 50 });
      const expected = table.colunas.flatMap(_test.columnFragments).map(fragment => fragment.alias);
      const actual = plans.flatMap(plan => plan.fragments.map(fragment => fragment.alias));
      assert.deepEqual(actual, expected, table.nome);
      assert.equal(new Set(actual).size, actual.length);
      for (const plan of plans) {
        assert.ok(plan.sql.length <= 11800, `${table.nome}: ${plan.sql.length}`);
        assert.ok(plan.sql.startsWith('SELECT FIRST 50 '));
        assert.ok(plan.sql.endsWith(` FROM (SELECT FIRST 50 SKIP ${offset} p.RDB$DB_KEY AS row_key FROM "${table.nome}" p ORDER BY p.RDB$DB_KEY) q JOIN "${table.nome}" t ON t.RDB$DB_KEY=q.row_key ORDER BY t.RDB$DB_KEY`));
        for (const term of hexTerms(plan.sql)) {
          for (const byte of [-128, -48, -1, 0, 127, 128, 208, 255]) {
            const at = position(term, byte);
            assert.ok(at >= 1 && at <= 16, `${table.nome}: ${at}`);
          }
        }
      }
    }
  }
});

function fixture(signed) {
  const template = contract.tabelas.find(table => table.nome === 'SAIDAS').colunas.find(column => column.nome === 'OBS');
  const columns = Array.from({ length: 6 }, (_, index) => ({ ...template, nome: `BYTES_${index}`, posicao: index }));
  const table = { nome: 'SYNTHETIC_BYTES', colunas: columns };
  const selected = { tabelas: [table] };
  const bytes = Buffer.from(Array.from({ length: 4000 }, (_, index) => index % 256));
  const expectedRows = [0, 1].map(index => ({
    key: Buffer.from([208 + index, 255, 128, 0, 127, 208, 255, 0]).toString('hex'),
    values: columns.map(() => bytes.toString('base64'))
  }));
  const guard = { ro: '1', dialect: '3', page_size: '4096', pages: '100', ods_major: '11', ods_minor: '2',
    created: '2026-12-23 01:02:03.0000', db_name: 'synthetic-only.fdb', engine: '2.5.9' };
  const metadata = columns.map(column => ({ tab: table.nome, col: column.nome, pos: column.posicao, typ: column.tipo,
    sub: column.subtipo, len: column.comprimento_bytes, sc: column.escala, prec: column.precisao, cs: column.charset_id,
    dims: column.dimensoes, calc: 0, nullable: column.nullable ? 1 : 0, persistent: 1 }));
  const response = linhas => ({ linhas, somente_leitura: true, truncado: false, quantidade_linhas: linhas.length });
  const plans = _test.planTable(table);
  assert.ok(plans.length > 1, 'Fixture must cross SQL field groups');
  const byQuery = new Map(plans.map(plan => [plan.sql, plan]));
  const consultas = [];
  const consultar = async sql => {
    consultas.push(sql);
    if (sql === _test.GUARD_SQL) return response([guard]);
    if (sql.includes('FROM RDB$RELATION_FIELDS')) return response(metadata);
    if (sql.includes('COUNT(*)')) return response([{ n: '2' }]);
    const plan = byQuery.get(sql);
    assert.ok(plan, 'Only a planned SELECT may execute');
    const values = {};
    for (const fragment of plan.fragments) {
      const terms = hexTerms(fragment.expr);
      const lookup = Array.from({ length: 256 }, (_, byte) => encodeByte(terms, byte, signed));
      values[fragment.alias] = Array.from(bytes.subarray(fragment.part * 512, (fragment.part + 1) * 512), byte => lookup[byte]).join('');
    }
    const keyTerms = hexTerms(_test.dbKeyHex());
    return response(expectedRows.map(row => ({ k: Array.from(Buffer.from(row.key, 'hex'), (byte, index) =>
      keyTerms.slice(index * 2, index * 2 + 2).map(term => character(term, byte, signed)).join('')).join(''), ...values })));
  };
  return { source: criarFonte({ consultar, contrato: selected }), table, selected, expectedRows, consultas, plans };
}

test('signed-UDF extraction retains canonical row count, values and checkpoint hash across SQL groups', async () => {
  const signed = fixture(true);
  const unsigned = fixture(false);
  const snapshots = await Promise.all([signed.source.snapshot(), unsigned.source.snapshot()]);
  assert.deepEqual(snapshots[0], snapshots[1]);
  assert.equal(digest(signed.selected), digest(unsigned.selected));
  const left = await signed.source.readPage(signed.table, { offset: 0, limit: 50 });
  const right = await unsigned.source.readPage(unsigned.table, { offset: 0, limit: 50 });
  assert.equal(left.nextOffset, 2);
  assert.equal(left.rows.length, 2);
  assert.equal(left.done, true);
  assert.deepEqual(left, right);
  assert.deepEqual(left.rows, signed.expectedRows);
  assert.equal(digest(left.rows), digest(signed.expectedRows));
  assert.ok(signed.consultas.every(sql => /^SELECT\b/.test(sql) && sql.length <= 11800));
});

test('normalizing signed bytes does not collapse NULL, empty, zero, spaces or ff', () => {
  const column = { nome: 'VAL', codec: 'bytes', charset: 'NONE', comprimento_bytes: 4, tipo: 37, nullable: true };
  const terms = hexTerms(_test.bytesChunk('t."VAL"', 4, 0, 4));
  const cases = [null, Buffer.alloc(0), Buffer.from([0]), Buffer.from([32]), Buffer.from([255])];
  const restored = cases.map(bytes => {
    const value = bytes === null ? null : Array.from(bytes, byte => encodeByte(terms, byte, true)).join('');
    return _test.validateCell(column, null, { c0_0: value }, 0);
  });
  assert.deepEqual(restored, [null, '', 'AA==', 'IA==', '/w==']);
  assert.equal(new Set(restored).size, cases.length);
});
