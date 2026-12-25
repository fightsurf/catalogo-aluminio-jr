'use strict';
const pool=require('../../../../db/connection');
const {criarConsulta}=require('./http');
async function executar(){
 const consultar=criarConsulta();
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
module.exports={executar};
