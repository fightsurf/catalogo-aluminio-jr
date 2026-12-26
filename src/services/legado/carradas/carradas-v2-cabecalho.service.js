'use strict';
const pool = require('../../../../db/connection');
const { createHash, randomUUID } = require('node:crypto');
const C = 'erp_operacional.carradas_v2';
const S = 'erp_operacional.carradas_v2_codigo_seq';

function conflito(message) {
  const error=new Error(message);
  error.statusCode=409;
  return error;
}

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

async function criarNaTransacao(c, n) {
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
}

async function criar(payload, {testeReversao = false} = {}) {
  const n = normalizar(payload);
  await preparar();
  return transacao(c => criarNaTransacao(c, n), testeReversao);
}

// Intervalo explícito: não calcula a próxima semana depois de uma resposta perdida.
// A rota/UI ainda deve fornecer o intervalo confirmado pelo operador.
async function criarSemana(payload, {testeReversao = false, proximaSemHistorico = null} = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(k => !['dataInicial','dataFinal','descricao','dias','requisicaoId'].includes(k)) ||
      !Array.isArray(payload.dias) || payload.dias.length !== 7) {
    throw new Error('Informe uma semana completa de sete dias.');
  }
  const id = String(payload.requisicaoId ?? '').toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) throw new Error('UUID de requisição obrigatório.');
  const dias = payload.dias.map(d => normalizar({...d,requisicaoId:randomUUID()}));
  const inicio = dias[0].data, fim = dias[6].data;
  const inicioMs = Date.parse(inicio + 'T00:00:00Z');
  if (inicio !== payload.dataInicial || fim !== payload.dataFinal ||
      new Date(inicioMs).getUTCDay() !== 1 ||
      dias.some((d,i) => Date.parse(d.data+'T00:00:00Z') !== inicioMs+i*86400000)) {
    throw new Error('A semana deve ter sete datas consecutivas de segunda a domingo.');
  }
  const descricao = String(payload.descricao ?? '').trim();
  if (!descricao || descricao.length > 255 || /[\x00-\x1f\x7f]/.test(descricao)) throw new Error('Descrição da semana inválida.');
  const hash = createHash('sha256').update(JSON.stringify([inicio,fim,descricao,dias.map(d=>[d.data,d.descricao])])).digest('hex');
  await preparar();
  // Preparo separado da transação comercial; não altera nenhuma semana histórica.
  await transacao(async c => {
    await c.query('ALTER TABLE public.semanas ADD COLUMN IF NOT EXISTS requisicao_id uuid, ADD COLUMN IF NOT EXISTS requisicao_hash text, ADD COLUMN IF NOT EXISTS requisicao_resultado jsonb');
    await c.query('CREATE UNIQUE INDEX IF NOT EXISTS semanas_requisicao_v2_idx ON public.semanas(requisicao_id) WHERE requisicao_id IS NOT NULL');
  });
  return transacao(async c => {
    await c.query('LOCK TABLE public.semanas IN SHARE ROW EXCLUSIVE MODE');
    await c.query('LOCK TABLE public.semana_carradas IN SHARE ROW EXCLUSIVE MODE');
    const anterior = await c.query('SELECT requisicao_hash,requisicao_resultado FROM public.semanas WHERE requisicao_id=$1::uuid',[id]);
    if (anterior.rows.length) {
      if (anterior.rows[0].requisicao_hash !== hash || !anterior.rows[0].requisicao_resultado) throw conflito('Requisição reutilizada com dados diferentes ou recibo indisponível.');
      return {...anterior.rows[0].requisicao_resultado,reutilizada:true};
    }
    if (proximaSemHistorico !== null) {
      const ultima = (await c.query('SELECT data_final::text AS fim FROM public.semanas ORDER BY data_final DESC,id DESC LIMIT 1')).rows[0];
      let esperada = proximaSemHistorico;
      if (ultima) {
        const ultimoDia = new Date(ultima.fim+'T00:00:00Z');
        if (!Number.isFinite(ultimoDia.getTime()) || ultimoDia.getUTCDay() !== 0) throw conflito('Última semana não termina em domingo.');
        esperada = new Date(ultimoDia.getTime()+86400000).toISOString().slice(0,10);
      }
      if (inicio !== esperada) throw conflito('Próxima semana mudou; confira o intervalo antes de criar.');
    }
    const sobreposicao = await c.query('SELECT id FROM public.semanas WHERE data_inicial <= $2::date AND data_final >= $1::date',[inicio,fim]);
    if (sobreposicao.rows.length) throw conflito('Intervalo já cadastrado ou sobreposto; consulte a semana existente.');
    const existentes = await c.query('SELECT codigo,data::date::text AS dia FROM '+C+' WHERE data >= $1::date AND data < $2::date+1 ORDER BY codigo',[inicio,fim]);
    const porDia = new Map();
    for (const row of existentes.rows) {
      if (porDia.has(row.dia)) throw conflito('Mais de uma carrada na data '+row.dia+'; nenhuma associação alterada.');
      porDia.set(row.dia,row.codigo);
    }
    if (porDia.size) {
      const vinculadas = await c.query('SELECT codigo_carrada FROM public.semana_carradas WHERE codigo_carrada = ANY($1::int[])',[Array.from(porDia.values())]);
      if (vinculadas.rows.length) throw conflito('Carrada já vinculada a outra semana.');
    }
    const semana = (await c.query('INSERT INTO public.semanas(data_inicial,data_final,descricao) VALUES ($1::date,$2::date,$3) RETURNING id',[inicio,fim,descricao])).rows[0];
    const codigos = [];
    for (const d of dias) {
      const codigo = porDia.get(d.data) ?? (await criarNaTransacao(c,d)).codigo;
      await c.query('INSERT INTO public.semana_carradas(semana_id,codigo_carrada,ordem) VALUES ($1,$2,$3)',[semana.id,codigo,codigos.length]);
      codigos.push(codigo);
    }
    const recibo = {id:semana.id,codigos};
    await c.query('UPDATE public.semanas SET requisicao_id=$1::uuid,requisicao_hash=$2,requisicao_resultado=$3::jsonb WHERE id=$4',[id,hash,JSON.stringify(recibo),semana.id]);
    return {...recibo,reutilizada:false};
  },testeReversao);
}

// Testa a criação conjunta no PostgreSQL real, sem gravar carradas ou semanas
// comerciais e sem enviar notificações. Os códigos reservados não são reusados.
async function testarCicloSemana() {
  const inicio=new Date('2099-01-01T00:00:00Z');
  inicio.setUTCDate(inicio.getUTCDate()+((8-inicio.getUTCDay())%7));
  const dias=Array.from({length:7},(_,i)=>({data:new Date(inicio.getTime()+i*86400000).toISOString().slice(0,10),descricao:'Teste reversível V2'}));
  const requisicaoId=randomUUID();
  const r=await criarSemana({dataInicial:dias[0].data,dataFinal:dias[6].data,descricao:'Teste reversível V2',dias,requisicaoId},{testeReversao:true});
  const c=await pool.connect();
  try{
    const ver=await c.query('SELECT (SELECT count(*) FROM '+C+' WHERE codigo=ANY($1::int[])) AS carradas,(SELECT count(*) FROM public.semanas WHERE requisicao_id=$2::uuid) AS semanas,(SELECT count(*) FROM public.semana_carradas WHERE semana_id=$3) AS vinculos',[r.codigos,requisicaoId,r.id]);
    if(r.codigos.length!==7||new Set(r.codigos).size!==7||Object.values(ver.rows[0]).some(n=>Number(n)!==0))throw new Error('Teste reversível de semana divergente.');
    return {semana:true,carradas:7,vinculos:7,reversao:true,semPersistencia:true};
  }finally{c.release();}
}
module.exports = {preparar,criar,criarSemana,testarCicloSemana};
