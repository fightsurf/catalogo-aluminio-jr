'use strict';
const {resolverPedidoNaTransacao}=require('./volumes-v2.service');
const H='erp_operacional.pedidos_v2';
const fail=message=>{throw Object.assign(new Error(message),{statusCode:409});};
function dataValida(v){
  if(typeof v!=='string'||!/^\d{2}\/\d{2}\/\d{4}$/.test(v))return false;
  const [dia,mes,ano]=v.split('/');
  if(ano==='0000')return false;
  const iso=`${ano}-${mes}-${dia}`;
  const d=new Date(iso+'T00:00:00Z');
  return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===iso;
}
async function salvarNaTransacao(c,p){
  if(typeof p.dataExpedicao!=='string'||(p.dataExpedicao!==''&&!dataValida(p.dataExpedicao)))fail('Data de expedição inválida.');
  if(typeof p.dataAnterior!=='string')fail('Atualize a tela para confirmar a data anterior.');
  const {h}=await resolverPedidoNaTransacao(c,p);
  const anterior=String(h.campo01??'').trim();
  if(anterior!==p.dataAnterior)fail('Data de expedição mudou. Atualize a tela.');
  // CAMPO01 também contém valores históricos fora do padrão; não os
  // substituímos por uma data ou vazio sem revisão específica.
  if(anterior && !dataValida(anterior))fail('Data histórica fora do padrão. Requer revisão.');
  if(anterior===p.dataExpedicao)return {alterado:false,versao:h.versao,dataExpedicao:anterior};
  const r=await c.query("UPDATE "+H+" SET campo01=$2,dtmodificacao=greatest(clock_timestamp()::timestamp,dtmodificacao+interval '1 microsecond') WHERE numero_pedido=$1 RETURNING campo01,dtmodificacao::text AS versao",[h.numero_pedido,p.dataExpedicao||null]);
  if(r.rows.length!==1)fail('Expedição não confirmada.');
  return {alterado:true,versao:r.rows[0].versao,dataExpedicao:String(r.rows[0].campo01??'').trim()};
}
module.exports={salvarNaTransacao};
