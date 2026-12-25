'use strict';

// Leituras internas do legado. Nenhum SQL fornecido pelo navegador passa aqui.
// Os nomes lógicos são projetados sobre as cópias privadas, sem criar views,
// alterar o migrador ou expor os envelopes brutos de FAVORECIDOS.
const crypto = require('node:crypto');
const contract = require('../../admin/migracao-firebird/contrato.json');
const CONTRACT_HASH = crypto.createHash('sha256').update(JSON.stringify(contract)).digest('hex');
const TABLES = new Map(contract.tabelas.map(table => [table.nome, table]));
const ALLOWED = new Set(['SAIDAS', 'SAIDASITENS', 'GEORGE_CARRADA', 'GEORGE_CARRADA_PEDIDOS',
  'GEORGE_VENDAS', 'GEORGE_VENDAS_PGTO', 'GEORGE_VENDAS_PGTO_OBS',
  'GEORGE_CHEQUES_ENCAMINHA', 'GEORGE_CHEQUES_ESCOLHA', 'ITENS', 'PRODUTOSPRECO', 'TABELASPRECO']);
const TEXT_FIELDS = ['NOME', 'RAZAO', 'CODIGO', 'FONE1', 'FONE2', 'CELULAR', 'CIDADE', 'UF', 'DESATIVADO', 'ISVENDEDOR'];
const NUMBER_FIELDS = { TIPOFAVORECIDO: 'integer', VENDEDOR: 'integer', COMISSAO: 'numeric' };
const quote = value => '"' + value.replace(/"/g, '""') + '"';

function unavailable(code = 'CONSULTA_POSTGRES_INDISPONIVEL') {
  const error = new Error('Não foi possível consultar os dados no PostgreSQL. Tente novamente.');
  error.status = 503;
  error.code = code;
  return error;
}

function tokenize(sql) {
  const tokens = [];
  const pattern = /\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\$\d+|[A-Za-z_][A-Za-z_0-9$]*|\d+(?:\.\d+)?|./g;
  let match;
  while ((match = pattern.exec(sql))) {
    const value = match[0];
    if (/^\s|^--|^\/\*/.test(value)) continue;
    tokens.push({ value, upper: value.toUpperCase(), start: match.index, end: pattern.lastIndex });
  }
  return tokens;
}

function inspect(sql, params) {
  const tokens = tokenize(sql);
  if (!tokens.length || !['SELECT', 'WITH'].includes(tokens[0].upper)) throw unavailable('SQL_LEITURA_INVALIDO');
  const forbidden = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'CREATE', 'DROP', 'ALTER', 'TRUNCATE', 'CALL', 'COPY', 'INTO']);
  if (tokens.some(token => forbidden.has(token.upper) || token.value === ';')) throw unavailable('SQL_LEITURA_INVALIDO');
  const tables = new Set();
  for (let i = 0; i < tokens.length - 1; i++) {
    if (!['FROM', 'JOIN'].includes(tokens[i].upper)) continue;
    const name = tokens[i + 1].upper;
    if (name === 'FAVORECIDOS' || ALLOWED.has(name)) tables.add(name);
  }
  if (!tables.size) throw unavailable('SQL_LEITURA_INVALIDO');
  let count = 0, end = 0, prepared = '';
  for (const token of tokens) {
    if (token.value !== '?') continue;
    prepared += sql.slice(end, token.start) + '$' + (++count);
    end = token.end;
  }
  prepared += sql.slice(end);
  if (count !== params.length || tokens.some(token => /^\$\d+$/.test(token.value))) throw unavailable('SQL_PARAMETROS_INVALIDOS');
  return { sql: prepared, tables: [...tables] };
}

function favorecidosProjection() {
  // O importador comprovou a codificação Latin-1 reversível. A projeção dos
  // clientes é usada para os campos já normalizados; demais tipos continuam
  // preservados. Nada de SELECT dados ou senha/documentos no resultado.
  const fields = ['o.favorecido'];
  for (const name of TEXT_FIELDS) {
    let value = `convert_from(decode(o.dados->'${name}'->>'base64', 'base64'), 'LATIN1')`;
    const native = { NOME: 'nome', RAZAO: 'razao', CODIGO: 'codigo', FONE1: 'telefone_principal', CIDADE: 'cidade', UF: 'uf', DESATIVADO: 'desativado' }[name];
    if (native) value = `CASE WHEN c.id IS NOT NULL THEN c.${native} ELSE ${value} END`;
    fields.push(`${value} AS ${name.toLowerCase()}`);
  }
  for (const [name, type] of Object.entries(NUMBER_FIELDS)) fields.push(`(o.dados->>'${name}')::${type} AS ${name.toLowerCase()}`);
  return `favorecidos AS NOT MATERIALIZED (SELECT ${fields.join(', ')} FROM erp_legado.favorecidos_origem o
    LEFT JOIN public.clientes c ON c.favorecido_firebird = o.favorecido)`;
}

function tableProjection(name, schema) {
  if (!ALLOWED.has(name) || !/^fbw_[0-9a-f]{16}$/.test(schema || '')) throw unavailable('SCHEMA_LEITURA_INVALIDO');
  const columns = TABLES.get(name).colunas.map(column => {
    const source = quote(column.nome);
    // A API substituída decodificava os bytes NONE como latin1. CHAR mantém
    // a comparação com espaços finais que existia no Firebird.
    const decoded = column.codec === 'bytes' ? `convert_from(${source}, 'LATIN1')` : source;
    const value = column.codec === 'bytes' && column.tipo === 14
      ? `CAST(${decoded} AS char(${column.comprimento_caracteres || column.comprimento_bytes}))` : decoded;
    return `${value} AS ${quote(column.nome.toLowerCase())}`;
  });
  return `${name.toLowerCase()} AS NOT MATERIALIZED (SELECT ${columns.join(', ')} FROM ${quote(schema)}.${quote(name)})`;
}

function prepare(sql, params, schema) {
  const inspected = inspect(sql, params);
  const ctes = inspected.tables.map(name => name === 'FAVORECIDOS'
    ? favorecidosProjection() : tableProjection(name, schema));
  const original = inspected.sql.trim();
  const text = /^WITH\b/i.test(original)
    ? `WITH ${ctes.join(', ')}, ${original.replace(/^WITH\s+/i, '')}`
    : `WITH ${ctes.join(', ')} ${original}`;
  return { text, values: params, tables: inspected.tables };
}

function createExecutor({ pool, metadataTTL = 5000 } = {}) {
  let cached = null;
  async function metadata(client, tables) {
    if (tables.every(name => name === 'FAVORECIDOS')) return null;
    if (!cached || Date.now() >= cached.until) {
      const result = await client.query(`SELECT target_schema, tables FROM migracao_web_firebird_v1.jobs WHERE contract_hash = $1`, [CONTRACT_HASH]);
      if (result.rows.length !== 1) throw unavailable('COPIA_POSTGRES_NAO_ENCONTRADA');
      cached = { ...result.rows[0], until: Date.now() + metadataTTL };
    }
    for (const name of tables.filter(name => name !== 'FAVORECIDOS')) {
      const table = cached.tables.find(item => item.nome === name);
      if (!table || table.total == null || Number(table.copied) !== Number(table.total) || table.error) {
        throw unavailable('COPIA_POSTGRES_INCOMPLETA');
      }
    }
    return cached.target_schema;
  }
  async function query(sql, params = []) {
    const inspected = inspect(sql, params);
    let client;
    try {
      client = await (pool || require('../../../../db/connection')).connect();
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '30s'");
      await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
      await client.query("SET LOCAL TIME ZONE 'America/Fortaleza'");
      const schema = await metadata(client, inspected.tables);
      const prepared = prepare(sql, params, schema);
      const result = await client.query(prepared.text, prepared.values);
      await client.query('COMMIT');
      // O driver Firebird retornava decimais como number; preserve os DTOs.
      const numbers = (result.fields || []).filter(field => [20, 1700].includes(field.dataTypeID)).map(field => field.name);
      for (const row of result.rows) for (const field of numbers) {
        if (row[field] != null && Number.isFinite(Number(row[field]))) row[field] = Number(row[field]);
      }
      return result.rows;
    } catch (error) {
      if (client) { try { await client.query('ROLLBACK'); } catch {} }
      if (error?.status === 503 && /^SQL_|^SCHEMA_|^COPIA_/.test(error.code || '')) throw error;
      // Não registrar SQL, parâmetros, nomes ou mensagens do driver.
      console.error('[legado-postgres]', { codigo: error?.code || 'CONSULTA_FALHOU' });
      throw unavailable();
    } finally { client?.release(); }
  }
  return { query, queryReadOnly: query };
}

module.exports = { ...createExecutor(), createExecutor, prepare, inspect, unavailable, CONTRACT_HASH };
