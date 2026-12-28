'use strict';

// As operações comerciais usam somente as tabelas V2. A cópia de origem é
// consultada para conferir identidade, nunca é alterada.
const pool = require('../../../../db/connection');
const cabecalho = require('./carradas-v2-cabecalho.service');
const pedidos = require('../../pedidos/pedidos-escrita.service');
const C = 'erp_operacional.carradas_v2';
const V = 'erp_operacional.carradas_pedidos_v2';
const H = 'erp_operacional.pedidos_v2';
const M = 'erp_operacional.mapa_numero_pedido';
const O = 'fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"';
const dependencias = [
  'carradas_pedidos_etiquetas_volumes',
  'carradas_pedidos_fases',
  'carradas_pedidos_fases_notificacoes',
  'carradas_pedidos_local_entrega'
];

function conflito(message) {
  return Object.assign(new Error(message), {statusCode:409});
}
function habilitada() {
  return ['PEDIDOS_V2_PROJECAO','PEDIDOS_V2_ESCRITA','CARRADAS_V2_ESCRITA'].every(k => process.env[k] === '1');
}
// Apenas mover pedidos entre carradas (por número ou ID).
// Não habilita criação, edição do cabeçalho, volumes ou expedição.
function transferenciaHabilitada() {
  return habilitada() || (process.env.PEDIDOS_V2_PROJECAO==='1' && process.env.PEDIDOS_V2_OPERACOES_POSTGRES==='1');
}
function exigirFlags() {
  if (!habilitada()) throw conflito('Escrita V2 de carradas ainda não liberada. Nenhuma alteração realizada.');
}
function validarId(valor) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw conflito('Código de carrada inválido.');
  return id;
}
function numero(valor) {
  const n = String(valor ?? '').trim();
  if (!n || n.length > 50 || /[\x00-\x1f\x7f]/.test(n)) throw conflito('Número de pedido inválido.');
  return n;
}
async function preparar() {
  exigirFlags();
  await cabecalho.preparar();
  await pedidos.prepararSequenciaVinculos();
}
async function transacao(fn, {testeReversao=false}={}, transferencia=false) {
  if (transferencia) {
    if (!transferenciaHabilitada()) throw conflito('Escrita V2 de carradas ainda não liberada. Nenhuma alteração realizada.');
  } else exigirFlags();
  // A infraestrutura V2 já foi auditada e preparada antes da liberação
  // específica. Não executar DDL ao transferir um pedido em produção.
  if (habilitada()) await preparar();
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SET LOCAL lock_timeout = '5s'");
    await c.query("SET LOCAL statement_timeout = '30s'");
    // Mesma ordem dos escritores de pedidos e financeiro.
    await c.query('SELECT pg_advisory_xact_lock(78219404)');
    await c.query('SELECT pg_advisory_xact_lock(78219406)');
    await c.query('SELECT pg_advisory_xact_lock(78219403)');
    const r = await c.query("SELECT to_regclass('erp_operacional.carradas_operacionais') IS NOT NULL OR to_regclass('erp_operacional.carradas_pedidos_operacionais') IS NOT NULL AS paralelo");
    if (r.rows[0].paralelo) throw conflito('Origem paralela detectada: requer auditoria.');
    await c.query('LOCK TABLE '+C+' IN SHARE ROW EXCLUSIVE MODE');
    await c.query('LOCK TABLE '+V+' IN SHARE ROW EXCLUSIVE MODE');
    await c.query('LOCK TABLE public.carradas_status_resumo IN SHARE ROW EXCLUSIVE MODE');
    await c.query('LOCK TABLE public.semana_carradas IN SHARE ROW EXCLUSIVE MODE');
    for (const t of dependencias) await c.query('LOCK TABLE public.'+t+' IN SHARE ROW EXCLUSIVE MODE');
    const result = await fn(c);
    await c.query(testeReversao?'ROLLBACK':'COMMIT');
    return result;
  } catch (e) {
    await c.query('ROLLBACK').catch(()=>{});
    throw e;
  } finally { c.release(); }
}
async function carrada(c,id,{destino=false}={}) {
  const r=await c.query('SELECT codigo,data,data::date::text AS dia,motorista,requisicao_id FROM '+C+' WHERE codigo=$1 FOR UPDATE',[id]);
  if(r.rows.length!==1) throw conflito('Carrada inexistente.');
  if(destino){
    const b=await c.query('SELECT vendas_bloqueadas FROM public.carradas_status_resumo WHERE codigo_carrada=$1',[id]);
    if(b.rows.some(x=>x.vendas_bloqueadas===true)) throw conflito('Carrada de destino bloqueada para vendas.');
  }
  return r.rows[0];
}
async function pedido(c,n) {
  const r=await c.query('SELECT h.numero_pedido,h.numero,h.situacao,h.tipopadrao,h.dataentregue,h.datacancelamento,h.campo01,h.volumes,h.saida_compat,m.numero_pedido AS mapa,m.numero_original,m.saida_origem,m.empresa_origem,m.pdv_origem FROM '+H+' h LEFT JOIN '+M+' m USING(numero_pedido) WHERE trim(h.numero)=$1 OR trim(m.numero_original)=$1 FOR UPDATE OF h',[n]);
  if(r.rows.length!==1)throw conflito('Pedido inexistente ou número comercial ambíguo.');
  const p=r.rows[0];
  // Uma expedição registrada não impede preencher/corrigir a carrada.
  if(p.situacao!=='N'||p.tipopadrao!==1||p.dataentregue!=null||p.datacancelamento!=null)throw conflito('Pedido cancelado, entregue ou não comercial.');
  if(p.mapa!=null){
    if(p.saida_origem==null||p.empresa_origem==null||p.pdv_origem==null||String(p.numero_original).trim()!==n)throw conflito('Identidade histórica incompleta ou divergente.');
  }else if(p.saida_compat==null||String(p.numero??'').trim()!==n)throw conflito('Identidade nativa incompleta.');
  return p;
}
async function links(c,p) {
  const r=await c.query('SELECT * FROM '+V+' WHERE numero_pedido=$1 FOR UPDATE',[p.numero_pedido]);
  if(r.rows.length>1)throw conflito('Pedido possui mais de um vínculo de carrada.');
  return r.rows[0]??null;
}
async function conferirLink(c,p,v,n){
  // N/ausência indica vínculo não entregue; observações logísticas são
  // mantidas no mesmo vínculo, não constituem prova de entrega.
  const entrega=Buffer.from(v.entrega??[]).toString('latin1').trim().toUpperCase();
  if(v.classificacao!=='direto'||(entrega!==''&&entrega!=='N'))throw conflito('Vínculo reconciliado, em revisão ou entregue.');
  const raw=await c.query('SELECT "SAIDA" AS saida,"EMPRESA" AS empresa,"PDV" AS pdv,"NUMERO" AS numero FROM '+O+' WHERE "CODIGO"=$1',[v.codigo]);
  if(raw.rows.length){
    const s=raw.rows[0];
    if(p.mapa==null||s.saida!==p.saida_origem||s.empresa!==p.empresa_origem||s.pdv!==p.pdv_origem||Buffer.from(s.numero??[]).toString('latin1').trim()!==n)throw conflito('Identidade original do vínculo divergente.');
  }
  return raw.rows.length>0;
}
async function exigirSemDependencias(c,p,n,a,b=a){
  // Mantém a proteção na inclusão e retirada definitiva de um vínculo.
  // Transferências entre duas carradas usam transferirDependencias.
  for(const t of dependencias){
    const temSaida=t!=='carradas_pedidos_fases_notificacoes';
    const r=await c.query('SELECT 1 FROM public.'+t+' WHERE codigo_carrada=ANY($1::int[]) AND (trim(numero_pedido)=$2'+(temSaida?' OR saida=$3':'')+') LIMIT 1',temSaida?[[a,b],n,p.saida_origem??p.saida_compat]:[[a,b],n]);
    if(r.rows.length)throw conflito('Pedido possui registros de produção, etiqueta, entrega ou notificação; transferência exige revisão.');
  }
}
// A transferencia preserva as etapas operacionais, movendo apenas os
// registros do pedido validado. Notificacoes sao historico de envios e
// continuam vinculadas a carrada em que efetivamente ocorreram.
async function transferirDependencias(c,p,n,a,b){
  const saida=p.saida_origem??p.saida_compat;
  for(const t of dependencias){
    if(t==='carradas_pedidos_fases_notificacoes')continue;
    const tabela='public.'+t;
    const divergentes=await c.query(
      'SELECT 1 FROM '+tabela+' WHERE codigo_carrada=ANY($1::int[]) AND (trim(numero_pedido)=$2 OR saida=$3) AND (trim(numero_pedido) IS DISTINCT FROM $2 OR (saida IS NOT NULL AND saida<>$3)) LIMIT 1',
      [[a,b],n,saida]);
    if(divergentes.rows.length)throw conflito('Identidade divergente nos registros do pedido; nenhuma alteração realizada.');
    try{
      await c.query('UPDATE '+tabela+' SET codigo_carrada=$4 WHERE codigo_carrada=$1 AND trim(numero_pedido)=$2 AND (saida IS NULL OR saida=$3)',[a,n,saida,b]);
    }catch(error){
      if(error.code==='23505')throw conflito('Há registros operacionais conflitantes na carrada de destino. Nenhuma alteração realizada.');
      throw error;
    }
  }
}
async function atualizarVersao(c,p){
  return (await c.query("UPDATE "+H+" SET dtmodificacao=greatest(clock_timestamp()::timestamp,dtmodificacao+interval '1 microsecond') WHERE numero_pedido=$1 RETURNING dtmodificacao::text AS versao",[p.numero_pedido])).rows[0].versao;
}
async function vincular(c,id,n,p=null){
  p=p??await pedido(c,n);
  const atual=await links(c,p);
  if(atual){
    await conferirLink(c,p,atual,n);
    if(atual.codigo_carrada!==id)throw conflito('Pedido já está vinculado a outra carrada.');
    return false;
  }
  // Se havia vínculo histórico que não aparece na V2, não reconstrua por aproximação.
  if(p.mapa!=null){
    const raw=await c.query('SELECT 1 FROM '+O+' WHERE "EMPRESA"=$1 AND "SAIDA"=$2 AND "PDV"=$3 LIMIT 1',[p.empresa_origem,p.saida_origem,p.pdv_origem]);
    if(raw.rows.length)throw conflito('Vínculo histórico ausente na V2; requer auditoria.');
  }
  await exigirSemDependencias(c,p,n,id);
  const volumes=Number(p.volumes??0);
  if(!Number.isInteger(volumes)||volumes<0||volumes>2147483647)throw conflito('Volumes inválidos.');
  const max=Number((await c.query('SELECT GREATEST(COALESCE((SELECT max(codigo) FROM '+V+'),0),COALESCE((SELECT max("CODIGO") FROM '+O+'),0)) AS limite')).rows[0].limite);
  const codigo=Number((await c.query("SELECT nextval('erp_operacional.carradas_pedidos_v2_codigo_seq') AS codigo")).rows[0].codigo);
  if(!Number.isSafeInteger(codigo)||codigo<=max||codigo>2147483647)throw conflito('Sequência de vínculos atrás dos registros existentes.');
  await c.query('INSERT INTO '+V+' (codigo,codigo_carrada,numero_pedido,qtde_volume,classificacao) VALUES ($1,$2,$3,$4,$5)',[codigo,id,p.numero_pedido,volumes,'direto']);
  await atualizarVersao(c,p);
  return true;
}
async function adicionar(codigo,payload,opts){
  const id=validarId(codigo),n=numero(payload?.numero);
  return transacao(async c=>{await carrada(c,id,{destino:true});await vincular(c,id,n);return id;},opts);
}
async function mover(origem,destino,valor,opts){
  const a=validarId(origem),b=validarId(destino),n=numero(valor);
  if(a===b)throw conflito('Selecione uma carrada diferente da atual.');
  return transacao(async c=>{
    await carrada(c,a);await carrada(c,b,{destino:true});
    const p=await pedido(c,n);const v=await links(c,p);
    if(!v||v.codigo_carrada!==a)throw conflito('Vínculo inexistente ou não pertence à carrada de origem.');
    await conferirLink(c,p,v,n);
    await transferirDependencias(c,p,n,a,b);
    await c.query('UPDATE '+V+' SET codigo_carrada=$1 WHERE codigo=$2',[b,v.codigo]);
    await atualizarVersao(c,p);
    return {origem:a,destino:b,numero:n};
  },opts,true);
}
function dtoCarrada(h){
  return h?{codigo:h.codigo,data:h.data,descricao:Buffer.from(h.motorista??[]).toString('latin1').trim()}:null;
}
// A tela de pedidos usa SAIDA (idMestre), não o número comercial. Resolve
// ambos no mesmo lock e não seleciona a primeira coincidência.
async function alterarPorSaida(idMestre,codigoDestino,opts){
  const chave=String(idMestre??'').trim(),id=Number(chave);
  if(!/^-?\d+$/.test(chave)||!Number.isSafeInteger(id)||id<-2147483648||id>2147483647)throw conflito('Identificador técnico do pedido inválido.');
  const destino=codigoDestino==null?null:validarId(codigoDestino);
  if(destino===null && transferenciaHabilitada() && !habilitada())throw conflito('Informe a carrada de destino. A retirada definitiva de vínculo não está liberada.');
  return transacao(async c=>{
    const r=await c.query('SELECT h.numero_pedido,COALESCE(m.numero_original,h.numero) AS numero FROM '+H+' h LEFT JOIN '+M+' m USING(numero_pedido) WHERE m.saida_origem=$1 OR h.saida_compat=$1 FOR UPDATE OF h',[id]);
    if(r.rows.length!==1)throw conflito('Identificador de pedido inexistente ou ambíguo.');
    const n=numero(r.rows[0].numero),p=await pedido(c,n);
    if(p.numero_pedido!==r.rows[0].numero_pedido||(p.mapa!=null?p.saida_origem:p.saida_compat)!==id)throw conflito('Identidade de pedido divergente.');
    const v=await links(c,p);
    const anterior=v?await carrada(c,v.codigo_carrada):null;
    if(v)await conferirLink(c,p,v,n);
    // Reenvio após resposta perdida não envia uma segunda notificação.
    if((v?.codigo_carrada??null)===destino)return {numero:n,carradaAnterior:dtoCarrada(anterior),carradaAtual:dtoCarrada(anterior),alterada:false};
    const atual=destino===null?null:await carrada(c,destino,{destino:true});
    if(v&&atual){
      await transferirDependencias(c,p,n,v.codigo_carrada,destino);
      await c.query('UPDATE '+V+' SET codigo_carrada=$1 WHERE codigo=$2',[destino,v.codigo]);
    }else if(v){
      if(p.mapa!=null)throw conflito('Retirada definitiva de vínculo histórico ainda não liberada; utilize transferência.');
      if(String(p.campo01??'').trim())throw conflito('Pedido expedido: informe a carrada de destino para preservar o vínculo.');
      await exigirSemDependencias(c,p,n,v.codigo_carrada);
      await c.query('DELETE FROM '+V+' WHERE codigo=$1',[v.codigo]);
    }else{
      await vincular(c,destino,n,p);
    }
    const versao=await atualizarVersao(c,p);
    return {numero:n,carradaAnterior:dtoCarrada(anterior),carradaAtual:dtoCarrada(atual),alterada:true,versao};
  },opts,true);
}
async function salvar(codigo,payload,opts){
  exigirFlags();
  if(codigo==null)throw conflito('Crie novas carradas pelo módulo de Semanas.');
  const id=validarId(codigo),data=String(payload?.data??''),descricao=String(payload?.descricao??'').trim();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(data)||!Number.isFinite(Date.parse(data+'T00:00:00Z'))||new Date(data+'T00:00:00Z').toISOString().slice(0,10)!==data||data.startsWith('0000')||!descricao||/[\x00-\x1f\x7f]/.test(descricao)||Buffer.from(descricao,'latin1').toString('latin1')!==descricao)throw conflito('Data ou descrição inválida.');
  if(payload.pedidos!==undefined&&!Array.isArray(payload.pedidos))throw conflito('Lista de pedidos inválida.');
  const desejados=payload.pedidos?.map(x=>numero(x?.numero));
  if(desejados&&new Set(desejados).size!==desejados.length)throw conflito('Pedido repetido na lista.');
  return transacao(async c=>{
    const h=await carrada(c,id);
    if(h.dia!==data){
      const semana=await c.query('SELECT 1 FROM public.semana_carradas WHERE codigo_carrada=$1',[id]);
      const vinculos=await c.query('SELECT 1 FROM '+V+' WHERE codigo_carrada=$1 LIMIT 1',[id]);
      if(semana.rows.length||vinculos.rows.length||h.requisicao_id)throw conflito('Não altere a data de uma carrada vinculada a semana ou pedidos.');
    }
    if(desejados){
      const atuais=await c.query('SELECT COALESCE(m.numero_original,h.numero) AS numero FROM '+V+' v LEFT JOIN '+H+' h USING(numero_pedido) LEFT JOIN '+M+' m USING(numero_pedido) WHERE v.codigo_carrada=$1',[id]);
      const ns=atuais.rows.map(x=>numero(x.numero));
      if(new Set(ns).size!==ns.length||ns.some(n=>!desejados.includes(n)))throw conflito('A lista contém remoção ou divergência; use a transferência individual para preservar o histórico.');
      const novos=desejados.filter(n=>!ns.includes(n));
      if(novos.length)await carrada(c,id,{destino:true});
      for(const n of novos)await vincular(c,id,n);
    }
    await c.query('UPDATE '+C+' SET data=CASE WHEN data::date=$1::date THEN data ELSE $1::date END,motorista=$2 WHERE codigo=$3',[data,Buffer.from(descricao,'latin1'),id]);
    return id;
  },opts);
}
async function remover(){
  exigirFlags();
  throw conflito('Remoção definitiva de vínculo ainda não liberada; utilize transferência entre carradas.');
}
async function excluir(){
  exigirFlags();
  throw conflito('Exclusão definitiva de carrada ainda não liberada; preserva vínculos e recibos de criação.');
}
// Usa exatamente a ordem de travas de carradas,
// inclusive fases e etiquetas, para nao disputar com transferencias.
async function salvarVolumes(p,opts){
  exigirFlags();
  const id=validarId(p?.codigoCarrada);
  return transacao(async c=>{
    await carrada(c,id);
    return require('../carradas-progresso/volumes-v2.service').salvarNaTransacao(c,{...p,codigoCarrada:id});
  },opts);
}
async function salvarExpedicao(p,opts){
  exigirFlags();
  const id=validarId(p?.codigoCarrada);
  return transacao(async c=>{
    await carrada(c,id);
    return require('../carradas-progresso/expedicao-v2.service').salvarNaTransacao(c,{...p,codigoCarrada:id});
  },opts);
}
module.exports={preparar,salvar,adicionar,mover,remover,excluir,habilitada,transferenciaHabilitada,alterarPorSaida,salvarVolumes,salvarExpedicao};

