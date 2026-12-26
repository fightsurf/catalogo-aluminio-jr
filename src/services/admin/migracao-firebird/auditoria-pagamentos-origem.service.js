'use strict';
const pool=require('../../../../db/connection');
async function executar(){
 // Somente uma conferência explícita pode acessar a origem. Nunca é fallback da inicialização.
 const consultar=require('./http').criarConsulta();
 const {rows}=await pool.query("SELECT codigo FROM erp_operacional.pagamentos_migracao WHERE numero_pedido IS NULL AND cliente_origem IS NULL ORDER BY codigo");
 const ids=rows.map(r=>Number(r.codigo));
 if(!ids.length||ids.length>500||ids.some(n=>!Number.isSafeInteger(n)))throw new Error('LISTA_INVALIDA');
 const resultados=[];
 for(let i=0;i<ids.length;i+=50){
 const lote=ids.slice(i,i+50);
 const r=await consultar('SELECT P.CODIGO, P.COD_VENDA, P.EMPRESA, P.SAIDA, P.PDV, P.VALOR, V.CODIGO AS VENDA_ENCONTRADA, V.FAVORECIDO AS CLIENTE FROM GEORGE_VENDAS_PGTO P LEFT JOIN GEORGE_VENDAS V ON V.CODIGO=P.COD_VENDA WHERE P.CODIGO IN ('+lote.join(',')+')');
 resultados.push(...r.linhas);
 }
 await pool.query('CREATE TABLE IF NOT EXISTS erp_operacional.auditoria_pagamentos_firebird (id integer PRIMARY KEY, consultado_em timestamptz NOT NULL, resultado jsonb NOT NULL)');
 await pool.query('INSERT INTO erp_operacional.auditoria_pagamentos_firebird VALUES (1,now(),$1::jsonb) ON CONFLICT(id) DO UPDATE SET consultado_em=excluded.consultado_em,resultado=excluded.resultado',[JSON.stringify({solicitados:ids,linhas:resultados})]);
 return {solicitados:ids.length,retornados:resultados.length};
}
// O deploy não precisa consultar o Firebird novamente. A evidência previamente
// gravada é conferida contra a cópia privada, com os IDs e todos os campos originais.
async function conferirPersistida({pool:db=pool}={}){
 const c=await db.connect();
 const falha=message=>Object.assign(new Error(message),{code:'AUDITORIA_ORIGEM_EM_REVISAO'});
 try{
  await c.query('BEGIN READ ONLY');
  await c.query("SET LOCAL statement_timeout = '30s'");
  const {rows:auditorias}=await c.query('SELECT consultado_em,resultado FROM erp_operacional.auditoria_pagamentos_firebird WHERE id=1');
  if(auditorias.length!==1)throw falha('Não há conferência explícita do Firebird armazenada. Não foi feita nova consulta à origem.');
  const evidencia=auditorias[0].resultado;
  const {rows:pendentes}=await c.query('SELECT codigo FROM erp_operacional.pagamentos_migracao WHERE numero_pedido IS NULL AND cliente_origem IS NULL ORDER BY codigo');
  const ids=pendentes.map(r=>Number(r.codigo));
  const isId=n=>Number.isSafeInteger(n)&&n>0;
  const campos=['codigo','cod_venda','empresa','saida','pdv','valor','venda_encontrada','cliente'];
  if(!ids.length||ids.length>500||ids.some(n=>!isId(n))||new Set(ids).size!==ids.length||
     !Array.isArray(evidencia?.solicitados)||!Array.isArray(evidencia?.linhas)||
     evidencia.solicitados.length!==ids.length||evidencia.linhas.length!==ids.length||
     evidencia.solicitados.some(n=>!isId(n))||
     JSON.stringify([...evidencia.solicitados].sort((a,b)=>a-b))!==JSON.stringify(ids)||
     evidencia.linhas.some(r=>!r||typeof r!=='object'||!campos.every(k=>Object.hasOwn(r,k))||!isId(Number(r.codigo)))||
     JSON.stringify(evidencia.linhas.map(r=>Number(r.codigo)).sort((a,b)=>a-b))!==JSON.stringify(ids))
   throw falha('O conjunto de códigos ou campos da evidência diverge. Preservado para revisão.');
  const {CONTRACT_HASH}=require('../../legado/postgres-leitura/query');
  const {rows:jobs}=await c.query('SELECT target_schema,tables FROM migracao_web_firebird_v1.jobs WHERE contract_hash=$1',[CONTRACT_HASH]);
  const job=jobs[0];
  const copiaCompleta=name=>{
   const t=job?.tables?.find(x=>x.nome===name);
   return t&&/^\d+$/.test(String(t.total))&&/^\d+$/.test(String(t.copied))&&String(t.total)===String(t.copied)&&!t.error&&!Object.hasOwn(t,'waiver');
  };
  if(jobs.length!==1||!/^fbw_[0-9a-f]{16}$/.test(job?.target_schema||'')||!['GEORGE_VENDAS_PGTO','GEORGE_VENDAS'].every(copiaCompleta))
   throw falha('Cópia PostgreSQL de pagamentos ou vendas incompleta.');
  const q='"'+job.target_schema+'"';
  const {rows:[r]}=await c.query(`WITH evidencia AS (
    SELECT * FROM jsonb_to_recordset($1::jsonb) AS a(codigo int,cod_venda int,empresa int,saida int,pdv int,valor numeric,venda_encontrada int,cliente int)
   ), comparacao AS (
    SELECT a.*,p."CODIGO" AS codigo_origem,p."COD_VENDA" AS cod_venda_origem,p."EMPRESA" AS empresa_origem,
      p."SAIDA" AS saida_origem,p."PDV" AS pdv_origem,p."VALOR" AS valor_origem,v."CODIGO" AS venda_origem,v."FAVORECIDO" AS cliente_origem
    FROM evidencia a LEFT JOIN ${q}."GEORGE_VENDAS_PGTO" p ON p."CODIGO"=a.codigo
    LEFT JOIN ${q}."GEORGE_VENDAS" v ON v."CODIGO"=p."COD_VENDA"
   )
   SELECT count(*) AS linhas,count(DISTINCT codigo) AS distintos,
    count(*) FILTER(WHERE codigo_origem IS NULL) AS ausentes,
    count(*) FILTER(WHERE cod_venda IS DISTINCT FROM cod_venda_origem OR empresa IS DISTINCT FROM empresa_origem OR
      saida IS DISTINCT FROM saida_origem OR pdv IS DISTINCT FROM pdv_origem OR valor IS DISTINCT FROM valor_origem OR
      venda_encontrada IS DISTINCT FROM venda_origem OR cliente IS DISTINCT FROM cliente_origem) AS divergencias
   FROM comparacao`,[JSON.stringify(evidencia.linhas)]);
  if(Number(r.linhas)!==ids.length||Number(r.distintos)!==ids.length||Number(r.ausentes)!==0||Number(r.divergencias)!==0)
   throw falha('A cópia PostgreSQL não confere com a evidência original. Não houve atualização dos dados ou nova consulta Firebird.');
  await c.query('COMMIT');
  return {solicitados:ids.length,retornados:ids.length,divergencias:0,evidenciaConsultadaEm:auditorias[0].consultado_em,fonte:'postgresql',semConsultaFirebird:true};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}
 finally{c.release();}
}
module.exports={executar,conferirPersistida};
