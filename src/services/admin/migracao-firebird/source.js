'use strict';

const crypto = require('node:crypto');
const MAX_SQL = 11800;
const MAX_PAGE = 50;
const TEXT_CHUNK = 512;
const IDENTIFIER = /^[A-Z][A-Z0-9_$]*$/;
const MAX_OFFSET = 2147483647;
const FMT = 'aluminio-jr/firebird-web-source/v1';

function error(code) {
  const e = new Error(code);
  e.code = code;
  return e;
}
function digest(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function ident(name) {
  if (typeof name !== 'string' || !IDENTIFIER.test(name)) throw error('SOURCE_IDENTIFIER_INVALID');
  return `"${name}"`;
}
function integer(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (typeof value === 'string' && /^-?(0|[1-9][0-9]*)$/.test(value)) return value;
  throw error('SOURCE_INTEGER_INVALID');
}
function upperHex(value, width) {
  if (typeof value !== 'string' || !/^[0-9A-F]*$/.test(value) || (width !== undefined && value.length !== width)) throw error('SOURCE_BYTES_INVALID');
  return value;
}
function scalarText(expr, width = 50) { return `CAST(${expr} AS VARCHAR(${width}) CHARACTER SET ASCII)`; }
function dbKeyHex(expr = 't.RDB$DB_KEY') {
  const terms = [];
  for (let i = 1; i <= 8; i += 1) {
    // A legacy ASCII_VAL UDF can return signed char values. Keep the original eight bits.
    const b = `BIN_AND(ASCII_VAL(SUBSTRING(${expr} FROM ${i} FOR 1)),255)`;
    terms.push(`SUBSTRING('0123456789ABCDEF' FROM 1+BIN_SHR(${b},4) FOR 1)`, `SUBSTRING('0123456789ABCDEF' FROM 1+BIN_AND(${b},15) FOR 1)`);
  }
  return terms.join('||');
}
function bytesChunk(expr, byteLength, start, length) {
  const bytes = `SUBSTRING(CAST(${expr} AS VARCHAR(${byteLength}) CHARACTER SET OCTETS) FROM ${start + 1} FOR ${length})`;
  const v = `BIN_AND(ASCII_VAL(SUBSTRING(${bytes} FROM p+1 FOR 1)),255)`;
  const hex = `SUBSTRING('0123456789ABCDEF' FROM 1+BIN_SHR(${v},4) FOR 1)||SUBSTRING('0123456789ABCDEF' FROM 1+BIN_AND(${v},15) FOR 1)`;
  return `(SELECT h.s FROM (WITH RECURSIVE h(p,s) AS (SELECT 0,CAST('' AS VARCHAR(${length * 2}) CHARACTER SET ASCII) FROM RDB$DATABASE UNION ALL SELECT p+1,s||${hex} FROM h WHERE p<OCTET_LENGTH(${bytes})) SELECT p,s FROM h) h WHERE h.p=OCTET_LENGTH(${bytes}))`;
}
function columnFragments(column, index) {
  const expr = `t.${ident(column.nome)}`;
  const alias = `c${index}`;
  if (column.calculada || column.dimensoes || column.codec === 'blob') throw error('SOURCE_COLUMN_UNSUPPORTED');
  if (column.codec === 'bytes') {
    const len = column.comprimento_bytes;
    if (column.charset !== 'NONE' || !Number.isInteger(len) || len < 1 || len > 4000) throw error('SOURCE_COLUMN_UNSUPPORTED');
    const fragments = [];
    for (let start = 0, part = 0; start < len; start += TEXT_CHUNK, part += 1) {
      fragments.push({ column: index, alias: `${alias}_${part}`, part, expr: bytesChunk(expr, len, start, Math.min(TEXT_CHUNK, len - start)) });
    }
    return fragments;
  }
  if (/^float(32|64)$/.test(column.codec)) {
    return [
      { column: index, alias, expr },
      { column: index, alias: `n${index}`, expr: `CASE WHEN ${expr} IS NULL THEN 1 ELSE 0 END` },
      { column: index, alias: `z${index}`, expr: `CASE WHEN ${expr}=0 AND ATAN2(${expr},CAST(-1 AS DOUBLE PRECISION))<0 THEN 1 ELSE 0 END` }
    ];
  }
  if (!['inteiro', 'decimal', 'date', 'time', 'timestamp'].includes(column.codec)) throw error('SOURCE_COLUMN_UNSUPPORTED');
  return [{ column: index, alias, expr: scalarText(expr) }];
}
function validateCell(column, value, cells, index) {
  if (column.codec === 'bytes') {
    const parts = columnFragments(column, index).map(f => cells[f.alias]);
    if (parts.every(p => p === null)) {
      if (column.nullable === false) throw error('SOURCE_REQUIRED_VALUE_NULL');
      return null;
    }
    if (parts.some(p => p === null)) throw error('SOURCE_BYTES_PARTS_DIVERGED');
    let shorter = false;
    for (let p = 0; p < parts.length; p += 1) {
      const text = upperHex(parts[p]);
      const max = 2 * Math.min(TEXT_CHUNK, column.comprimento_bytes - p * TEXT_CHUNK);
      if (text.length % 2 || text.length > max || (shorter && text.length)) throw error('SOURCE_BYTES_PARTS_INVALID');
      if (text.length < max) shorter = true;
    }
    const hex = parts.join('');
    if (hex.length % 2 || hex.length > 2 * column.comprimento_bytes) throw error('SOURCE_BYTES_LENGTH_INVALID');
    if (column.tipo === 14 && hex.length !== 2 * column.comprimento_bytes) throw error('SOURCE_CHAR_LENGTH_INVALID');
    return Buffer.from(hex, 'hex').toString('base64');
  }
  if (/^float(32|64)$/.test(column.codec)) {
    const isNull = integer(cells[`n${index}`]);
    const negativeZero = integer(cells[`z${index}`]);
    if (!['0', '1'].includes(isNull) || !['0', '1'].includes(negativeZero)) throw error('SOURCE_FLOAT_FLAGS_INVALID');
    if (isNull === '1') {
      if (value !== null || negativeZero !== '0' || column.nullable === false) throw error('SOURCE_FLOAT_NULL_DIVERGED');
      return null;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) throw error('SOURCE_FLOAT_NONFINITE_UNSUPPORTED');
    if (negativeZero === '1' && value !== 0) throw error('SOURCE_FLOAT_FLAGS_INVALID');
    const number = negativeZero === '1' ? -0 : value;
    const b = Buffer.alloc(column.codec === 'float32' ? 4 : 8);
    if (b.length === 4) {
      b.writeFloatBE(number);
      if (!Object.is(b.readFloatBE(), number)) throw error('SOURCE_FLOAT32_ROUNDTRIP_FAILED');
    } else b.writeDoubleBE(number);
    return b.toString('hex');
  }
  if (value === null) {
    if (column.nullable === false) throw error('SOURCE_REQUIRED_VALUE_NULL');
    return null;
  }
  if (typeof value !== 'string') throw error('SOURCE_SCALAR_NOT_STRING');
  if (column.codec === 'inteiro') return integer(value);
  if (column.codec === 'decimal') {
    if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) throw error('SOURCE_DECIMAL_INVALID');
    const scale = Math.max(0, -(column.escala || 0));
    if ((value.split('.')[1] || '').length !== scale) throw error('SOURCE_DECIMAL_SCALE_INVALID');
  } else if (column.codec === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw error('SOURCE_DATE_INVALID');
  else if (column.codec === 'time' && !/^\d{2}:\d{2}:\d{2}\.\d{4}$/.test(value)) throw error('SOURCE_TIME_INVALID');
  else if (column.codec === 'timestamp' && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{4}$/.test(value)) throw error('SOURCE_TIMESTAMP_INVALID');
  return value;
}
function planTable(table, { offset = 0, limit = MAX_PAGE } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) throw error('SOURCE_PAGE_INVALID');
  const key = `${dbKeyHex()} AS k`;
  const prefix = `SELECT FIRST ${limit} `;
  // Select the page's physical keys before evaluating the byte-preserving
  // expressions. Firebird 2.5 can then look up only those rows by DB_KEY.
  const suffix = ` FROM (SELECT FIRST ${limit} SKIP ${offset} p.RDB$DB_KEY AS row_key FROM ${ident(table.nome)} p ORDER BY p.RDB$DB_KEY) q JOIN ${ident(table.nome)} t ON t.RDB$DB_KEY=q.row_key ORDER BY t.RDB$DB_KEY`;
  const groups = [];
  let current = [];
  let currentLength = prefix.length + key.length + suffix.length;
  for (const f of table.colunas.flatMap(columnFragments)) {
    const fragment = `,${f.expr} AS ${f.alias}`;
    if (currentLength + fragment.length > MAX_SQL && current.length) {
      groups.push(current); current = []; currentLength = prefix.length + key.length + suffix.length;
    }
    if (currentLength + fragment.length > MAX_SQL) throw error('SOURCE_SQL_TOO_LARGE');
    current.push(f); currentLength += fragment.length;
  }
  if (current.length) groups.push(current);
  return groups.map(fragments => ({
    sql: prefix + key + fragments.map(f => `,${f.expr} AS ${f.alias}`).join('') + suffix,
    fragments
  }));
}

const GUARD_SQL = `SELECT FIRST 1 CAST(MON$READ_ONLY AS VARCHAR(10)) AS ro,CAST(MON$SQL_DIALECT AS VARCHAR(10)) AS dialect,CAST(MON$PAGE_SIZE AS VARCHAR(20)) AS page_size,CAST(MON$PAGES AS VARCHAR(30)) AS pages,CAST(MON$ODS_MAJOR AS VARCHAR(10)) AS ods_major,CAST(MON$ODS_MINOR AS VARCHAR(10)) AS ods_minor,CAST(MON$CREATION_DATE AS VARCHAR(40)) AS created,MON$DATABASE_NAME AS db_name,RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION') AS engine FROM MON$DATABASE`;

function criarFonte({ consultar, contrato }) {
  if (typeof consultar !== 'function' || !Array.isArray(contrato?.tabelas) || !contrato.tabelas.length) throw error('SOURCE_CONFIGURATION_INVALID');
  const approved = new Map(contrato.tabelas.map(t => [t.nome, t]));
  if (approved.size !== contrato.tabelas.length) throw error('SOURCE_CONTRACT_INVALID');
  for (const t of approved.values()) { ident(t.nome); planTable(t); }
  let baselineIdentity = null;
  function tableOf(table) {
    const name = typeof table === 'string' ? table : table?.nome;
    const result = approved.get(name);
    if (!result) throw error('SOURCE_TABLE_NOT_APPROVED');
    return result;
  }
  async function execute(sql, max = 500) {
    if (sql.length > MAX_SQL || !/^SELECT\b/i.test(sql) || /;|--|\/\*/.test(sql)) throw error('SOURCE_SQL_INVALID');
    let data;
    try { data = await consultar(sql); }
    catch (cause) {
      const allowed = new Set(['SOURCE_TIMEOUT', 'PONTE_NAO_CONFIGURADA', 'PONTE_ACESSO_RECUSADO', 'PONTE_RESPOSTA_INVALIDA', 'PONTE_RESPOSTA_GRANDE', 'PONTE_CONTRATO_INVALIDO', 'PONTE_TEMPO_ESGOTADO', 'PONTE_INDISPONIVEL', 'CONSULTA_NAO_PERMITIDA']);
      throw error(allowed.has(cause?.code) ? cause.code : 'SOURCE_QUERY_FAILED');
    }
    if (!data || data.somente_leitura !== true || data.truncado !== false || !Array.isArray(data.linhas) || data.linhas.length > max || data.quantidade_linhas !== data.linhas.length) throw error('SOURCE_RESPONSE_INVALID');
    return data.linhas.map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw error('SOURCE_ROW_INVALID');
      const normalized = {};
      for (const [key, value] of Object.entries(row)) {
        const lower = key.toLowerCase();
        if (Object.hasOwn(normalized, lower)) throw error('SOURCE_ROW_INVALID');
        normalized[lower] = value;
      }
      return normalized;
    });
  }
  async function guard({ establish = false } = {}) {
    const rows = await execute(GUARD_SQL, 1);
    if (rows.length !== 1) throw error('SOURCE_IDENTITY_INVALID');
    const data = rows[0];
    if (data.ro !== '1') throw error('SOURCE_DATABASE_NOT_READ_ONLY');
    if (data.dialect !== '3' || !/^2\.5\./.test(data.engine || '')) throw error('SOURCE_VERSION_UNSUPPORTED');
    for (const key of ['page_size', 'pages', 'ods_major', 'ods_minor']) integer(data[key]);
    if (typeof data.created !== 'string' || typeof data.db_name !== 'string' || !data.db_name) throw error('SOURCE_IDENTITY_INVALID');
    const identity = digest(data);
    if (baselineIdentity && identity !== baselineIdentity) throw error('SOURCE_IDENTITY_CHANGED');
    if (establish) baselineIdentity = identity;
    return { identity, engine: data.engine };
  }
  async function metadata() {
    const names = [...approved.keys()].sort();
    const inList = names.map(n => `'${n}'`).join(',');
    const columns = `TRIM(rf.RDB$RELATION_NAME) AS tab,TRIM(rf.RDB$FIELD_NAME) AS col,rf.RDB$FIELD_POSITION AS pos,f.RDB$FIELD_TYPE AS typ,f.RDB$FIELD_SUB_TYPE AS sub,f.RDB$FIELD_LENGTH AS len,f.RDB$FIELD_SCALE AS sc,f.RDB$FIELD_PRECISION AS prec,f.RDB$CHARACTER_SET_ID AS cs,f.RDB$DIMENSIONS AS dims,CASE WHEN f.RDB$COMPUTED_BLR IS NULL THEN 0 ELSE 1 END AS calc,CASE WHEN rf.RDB$NULL_FLAG=1 OR f.RDB$NULL_FLAG=1 THEN 0 ELSE 1 END AS nullable,CASE WHEN r.RDB$VIEW_BLR IS NULL AND r.RDB$EXTERNAL_FILE IS NULL AND COALESCE(r.RDB$RELATION_TYPE,0)=0 THEN 1 ELSE 0 END AS persistent`;
    const suffix = ` FROM RDB$RELATION_FIELDS rf JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=rf.RDB$FIELD_SOURCE JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME=rf.RDB$RELATION_NAME WHERE rf.RDB$RELATION_NAME IN (${inList}) ORDER BY rf.RDB$RELATION_NAME,rf.RDB$FIELD_POSITION`;
    const rows = [];
    for (let offset = 0; ; offset += 500) {
      const page = await execute(`SELECT FIRST 500 SKIP ${offset} ${columns}${suffix}`);
      rows.push(...page);
      if (page.length < 500) break;
      if (offset > 5000) throw error('SOURCE_CATALOG_TOO_LARGE');
    }
    const expected = names.flatMap(n => approved.get(n).colunas.map(c => ({ tab: n, col: c.nome, pos: c.posicao, typ: c.tipo, sub: c.subtipo, len: c.comprimento_bytes, sc: c.escala, prec: c.precisao, cs: c.charset_id, dims: c.dimensoes, calc: c.calculada ? 1 : 0, nullable: c.nullable ? 1 : 0, persistent: 1 })));
    function normalized(row) {
      return Object.fromEntries(Object.keys(expected[0]).map(k => [k, row[k] === null ? null : ['tab', 'col'].includes(k) ? row[k] : integer(row[k])]));
    }
    if (rows.length !== expected.length || digest(rows.map(normalized)) !== digest(expected.map(normalized))) throw error('SOURCE_SCHEMA_CHANGED');
    return { catalogFingerprint: digest(rows.map(normalized)), tables: names.length, columns: rows.length };
  }
  async function snapshot() {
    const start = await guard({ establish: true });
    const catalog = await metadata();
    const end = await guard();
    if (start.identity !== end.identity) throw error('SOURCE_IDENTITY_CHANGED');
    return { format: FMT, readOnly: true, ...end, ...catalog };
  }
  async function count(table) {
    const t = tableOf(table);
    const rows = await execute(`SELECT FIRST 1 CAST(COUNT(*) AS VARCHAR(30) CHARACTER SET ASCII) AS n FROM ${ident(t.nome)}`, 1);
    if (rows.length !== 1) throw error('SOURCE_COUNT_INVALID');
    const count = integer(rows[0].n);
    if (BigInt(count) < 0n || BigInt(count) > BigInt(MAX_OFFSET)) throw error('SOURCE_TABLE_TOO_LARGE');
    return count;
  }
  async function readPage(table, options = {}) {
    if (!baselineIdentity) throw error('SOURCE_SNAPSHOT_REQUIRED');
    const t = tableOf(table);
    const offset = options.offset ?? 0;
    const limit = options.limit ?? MAX_PAGE;
    const plans = planTable(t, { offset, limit });
    await guard();
    let keys;
    let cells;
    for (const plan of plans) {
      const data = await execute(plan.sql, limit);
      const currentKeys = data.map(row => upperHex(row.k, 16));
      if (!keys) {
        keys = currentKeys;
        if (new Set(keys).size !== keys.length || keys.some((k, i) => i && k <= keys[i - 1])) throw error('SOURCE_ROW_ORDER_INVALID');
        cells = data.map(() => ({}));
      } else if (JSON.stringify(keys) !== JSON.stringify(currentKeys)) throw error('SOURCE_PAGE_CHANGED');
      for (let i = 0; i < data.length; i += 1) for (const f of plan.fragments) {
        if (!Object.hasOwn(data[i], f.alias)) throw error('SOURCE_FIELD_MISSING');
        if (Object.hasOwn(cells[i], f.alias)) throw error('SOURCE_FIELD_DUPLICATE');
        cells[i][f.alias] = data[i][f.alias];
      }
    }
    await guard();
    const rows = keys.map((key, i) => ({ key: key.toLowerCase(), values: t.colunas.map((c, index) => validateCell(c, cells[i][`c${index}`], cells[i], index)) }));
    return { rows, offset, nextOffset: offset + rows.length, done: rows.length < limit };
  }
  return { snapshot, count, readPage, estimateQueries: table => planTable(tableOf(table)).length + 2, guard };
}
module.exports = { criarFonte, _test: { planTable, columnFragments, validateCell, bytesChunk, dbKeyHex, GUARD_SQL, FMT, MAX_SQL, MAX_PAGE } };
