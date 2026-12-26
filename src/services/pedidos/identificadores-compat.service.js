'use strict';
const pool=require('../../../db/connection');

// Identificadores transitórios para consumidores que ainda usam SAIDA e SAIDAITEM.
// O número comercial e a chave (numero_pedido,sequencia) continuam independentes.
const SPEC=[
 {tabela:'pedidos_v2',coluna:'saida_compat',sequencia:'pedidos_v2_saida_compat_seq',indice:'pedidos_v2_saida_compat_uidx'},
 {tabela:'pedidos_itens_v2',coluna:'saidaitem_compat',sequencia:'pedidos_itens_v2_saidaitem_compat_seq',indice:'pedidos_itens_v2_saidaitem_compat_uidx'}
];
async function limites(c){
 const r=await c.query(`SELECT
 GREATEST(COALESCE((SELECT max(saida_origem) FROM erp_operacional.mapa_numero_pedido),0),COALESCE((SELECT max("SAIDA") FROM fbw_9d6c6c740c584d28."SAIDAS"),0),COALESCE((SELECT max(saida_compat) FROM erp_operacional.pedidos_v2),0)) AS saida,
 GREATEST(COALESCE((SELECT max(saidaitem_origem) FROM erp_operacional.mapa_itens_pedido),0),COALESCE((SELECT max("SAIDAITEM") FROM fbw_9d6c6c740c584d28."SAIDASITENS"),0),COALESCE((SELECT max(saidaitem_compat) FROM erp_operacional.pedidos_itens_v2),0)) AS item`);
 return [Number(r.rows[0].saida),Number(r.rows[0].item)];
}
async function preparar(){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query("SET LOCAL statement_timeout = '30s'");
  await c.query('SELECT pg_advisory_xact_lock(78219404)');
  for(const spec of SPEC){
   const existe=await c.query('SELECT 1 FROM information_schema.columns WHERE table_schema=\'erp_operacional\' AND table_name=$1 AND column_name=$2',[spec.tabela,spec.coluna]);
   if(!existe.rowCount)await c.query('ALTER TABLE erp_operacional.'+spec.tabela+' ADD COLUMN '+spec.coluna+' integer');
   const indice=await c.query("SELECT to_regclass($1) IS NOT NULL AS existe",['erp_operacional.'+spec.indice]);
   if(!indice.rows[0].existe)await c.query('CREATE UNIQUE INDEX '+spec.indice+' ON erp_operacional.'+spec.tabela+'('+spec.coluna+') WHERE '+spec.coluna+' IS NOT NULL');
  }
  // A mesma tabela do pedido guarda a chave da operação, sem tabela paralela.
  for(const [coluna,tipo] of [['requisicao_id','uuid'],['requisicao_hash','text'],['requisicao_resultado','jsonb']]){
   const existe=await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema='erp_operacional' AND table_name='pedidos_v2' AND column_name=$1",[coluna]);
   if(!existe.rowCount)await c.query('ALTER TABLE erp_operacional.pedidos_v2 ADD COLUMN '+coluna+' '+tipo);
  }
  const idx=await c.query("SELECT to_regclass('erp_operacional.pedidos_v2_requisicao_uidx') IS NOT NULL AS existe");
  if(!idx.rows[0].existe)await c.query('CREATE UNIQUE INDEX pedidos_v2_requisicao_uidx ON erp_operacional.pedidos_v2(requisicao_id) WHERE requisicao_id IS NOT NULL');
  const inconsistencias=await c.query(`SELECT
   EXISTS(SELECT 1 FROM erp_operacional.pedidos_v2 v LEFT JOIN erp_operacional.mapa_numero_pedido m ON m.numero_pedido=v.numero_pedido WHERE (m.numero_pedido IS NULL)<>(v.saida_compat IS NOT NULL)) AS pedidos,
   EXISTS(SELECT 1 FROM erp_operacional.pedidos_itens_v2 v LEFT JOIN erp_operacional.mapa_itens_pedido m ON m.numero_pedido=v.numero_pedido AND m.sequencia_nova=v.sequencia WHERE (m.numero_pedido IS NULL)<>(v.saidaitem_compat IS NOT NULL)) AS itens,
   EXISTS(SELECT 1 FROM erp_operacional.pedidos_v2 v JOIN fbw_9d6c6c740c584d28."SAIDAS" o ON o."SAIDA"=v.saida_compat) AS colisoes_pedidos,
   EXISTS(SELECT 1 FROM erp_operacional.pedidos_itens_v2 v JOIN fbw_9d6c6c740c584d28."SAIDASITENS" o ON o."SAIDAITEM"=v.saidaitem_compat) AS colisoes_itens`);
  if(Object.values(inconsistencias.rows[0]).some(Boolean))throw new Error('Identificadores de compatibilidade inconsistentes; revisão necessária, sem remapeamento automático.');
  const maximos=await limites(c);
  for(let n=0;n<SPEC.length;n++){
   const spec=SPEC[n],limite=maximos[n];
   if(!Number.isSafeInteger(limite)||limite>=2147483647)throw new Error('Identificadores de compatibilidade esgotados.');
   const seq=await c.query('SELECT to_regclass($1) IS NOT NULL AS existe',['erp_operacional.'+spec.sequencia]);
   if(!seq.rows[0].existe)await c.query('CREATE SEQUENCE erp_operacional.'+spec.sequencia+' AS integer START WITH '+(limite+1)+' NO CYCLE');
  }
  await c.query('COMMIT');
  return {preparado:true,maxSaida:maximos[0],maxItem:maximos[1]};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
// Executar dentro da transação de pedido, protegida pelo lock 78219404.
async function alocar(c,quantidade){
 if(!Number.isSafeInteger(quantidade)||quantidade<1)throw new Error('Quantidade de itens inválida.');
 const maximos=await limites(c);
 const r=await c.query("SELECT nextval('erp_operacional.pedidos_v2_saida_compat_seq') AS saida,ARRAY(SELECT nextval('erp_operacional.pedidos_itens_v2_saidaitem_compat_seq') FROM generate_series(1,$1::integer)) AS itens",[quantidade]);
 const saida=Number(r.rows[0].saida),itens=r.rows[0].itens.map(Number);
 const valido=(id,limite)=>Number.isSafeInteger(id)&&id>limite&&id<=2147483647;
 if(!valido(saida,maximos[0])||itens.length!==quantidade||new Set(itens).size!==quantidade||!itens.every(id=>valido(id,maximos[1])))throw new Error('Sequência de compatibilidade atrás dos dados existentes ou esgotada.');
 return {saida,itens};
}
async function alocarItens(c,quantidade){
 if(!Number.isSafeInteger(quantidade)||quantidade<1)throw new Error('Quantidade de itens inválida.');
 const [,limite]=await limites(c);
 const r=await c.query("SELECT ARRAY(SELECT nextval('erp_operacional.pedidos_itens_v2_saidaitem_compat_seq') FROM generate_series(1,$1::integer)) AS itens",[quantidade]);
 const itens=r.rows[0].itens.map(Number);
 if(itens.length!==quantidade||new Set(itens).size!==quantidade||!itens.every(id=>Number.isSafeInteger(id)&&id>limite&&id<=2147483647))throw new Error('Sequência de itens atrás dos dados existentes ou esgotada.');
 return itens;
}
module.exports={preparar,alocar,alocarItens};
