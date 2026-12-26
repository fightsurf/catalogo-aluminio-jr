'use strict';
const pool = require('../../../../db/connection');
const { createHash } = require('node:crypto');
const C = 'erp_operacional.carradas_v2';
const S = 'erp_operacional.carradas_v2_codigo_seq';

async function transacao(fn, testeReversao = false) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query('SELECT pg_advisory_xact_lock(78219404)');
    await c.query('SELECT pg_advisory_xact_lock(78219403)');
    const r = await c.query("SELECT to_regclass('erp_operacional.carradas_operacionais') IS NOT NULL OR to_regclass('erp_operacional.carradas_pedidos_operacionais') IS NOT NULL AS paralelo");
    if (r.rows[0].paralelo) throw new Error('Origem paralela de carradas: requer auditoria.');
    await c.query('LOCK TABLE ' + C + ' IN SHARE ROW EXCLUSIVE MODE');
    const resultado = await fn(c);
    await c.query(testeReversao ? 'ROLLBACK' : 'COMMIT');
    return resultado;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}

async function limite(c) {
  const r = await c.query('SELECT GREATEST(COALESCE((SELECT max(codigo) FROM ' + C + '),0),COALESCE((SELECT max("CODIGO") FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA"),0)) AS limite');
  const n = Number(r.rows[0].limite);
  if (!Number.isSafeInteger(n) || n >= 2147483647 || n < 0) throw new Error('Limite de carradas inválido.');
  return n;
}

async function preparar() {
  return transacao(async c => {
    await c.query('ALTER TABLE ' + C + ' ADD COLUMN IF NOT EXISTS requisicao_id uuid, ADD COLUMN IF NOT EXISTS requisicao_hash text');
    await c.query('CREATE UNIQUE INDEX IF NOT EXISTS carradas_v2_requisicao_idx ON ' + C + ' (requisicao_id) WHERE requisicao_id IS NOT NULL');
    const r = await c.query('SELECT to_regclass($1) IS NOT NULL AS existe', [S]);
    if (!r.rows[0].existe) await c.query('CREATE SEQUENCE ' + S + ' AS integer START WITH ' + ((await limite(c)) + 1) + ' NO CYCLE');
  });
}

function normalizar(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).some(k => !['data','descricao','requisicaoId'].includes(k))) throw new Error('Somente cabeçalho de carrada nesta etapa.');
  const data = String(payload.data ?? '');
  const descricao = String(payload.descricao ?? '').trim();
  const id = String(payload.requisicaoId ?? '').toLowerCase();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data) || !Number.isFinite(Date.parse(data + 'T00:00:00Z')) || new Date(data + 'T00:00:00Z').toISOString().slice(0,10) !== data || data.startsWith('0000')) throw new Error('Data inválida.');
  if (!descricao || /[\x00-\x1f\x7f]/.test(descricao) || Buffer.from(descricao, 'latin1').toString('latin1') !== descricao) throw new Error('Descrição inválida ou não representável em LATIN1.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new Error('UUID de requisição obrigatório.');
  return {data, descricao, id, hash:createHash('sha256').update(JSON.stringify([data,descricao])).digest('hex')};
}

async function criar(payload, {testeReversao = false} = {}) {
  const n = normalizar(payload);
  await preparar();
  return transacao(async c => {
    const anterior = await c.query('SELECT codigo,requisicao_hash FROM ' + C + ' WHERE requisicao_id=$1::uuid', [n.id]);
    if (anterior.rows.length) {
      if (anterior.rows[0].requisicao_hash !== n.hash) throw new Error('Requisição reutilizada com dados diferentes.');
      return {codigo:anterior.rows[0].codigo,reutilizada:true};
    }
    const max = await limite(c);
    const codigo = Number((await c.query('SELECT nextval($1::regclass) AS codigo', [S])).rows[0].codigo);
    if (!Number.isSafeInteger(codigo) || codigo <= max || codigo > 2147483647) throw new Error('Sequência de carradas atrás dos códigos existentes.');
    await c.query('INSERT INTO ' + C + ' (codigo,data,motorista,analisado,requisicao_id,requisicao_hash) VALUES ($1,$2::date,$3,$4,$5::uuid,$6)', [codigo,n.data,Buffer.from(n.descricao,'latin1'),Buffer.from('N'),n.id,n.hash]);
    return {codigo,reutilizada:false};
  }, testeReversao);
}

// Interno: ainda não conectado a rotas ou inicialização de produção.
module.exports = {preparar,criar};
