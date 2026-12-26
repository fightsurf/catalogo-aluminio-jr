'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {CONTRACT_HASH}=require('../src/services/legado/postgres-leitura/query');
const {conferirPersistida}=require('../src/services/admin/migracao-firebird/auditoria-pagamentos-origem.service');
test('conferência de pagamentos usa evidência persistida, preserva nulos e não aciona o Firebird',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 const schema='fbw_0123456789abcdef';
 await pg.exec(`CREATE SCHEMA erp_operacional;CREATE SCHEMA migracao_web_firebird_v1;CREATE SCHEMA ${schema};
  CREATE TABLE erp_operacional.auditoria_pagamentos_firebird(id integer PRIMARY KEY,consultado_em timestamptz,resultado jsonb);
  CREATE TABLE erp_operacional.pagamentos_migracao(codigo integer,numero_pedido integer,cliente_origem integer);
  INSERT INTO erp_operacional.pagamentos_migracao VALUES(23907,NULL,NULL),(23908,NULL,NULL),(1,5,7);
  CREATE TABLE ${schema}."GEORGE_VENDAS_PGTO"("CODIGO" integer,"COD_VENDA" integer,"EMPRESA" integer,"SAIDA" integer,"PDV" integer,"VALOR" numeric);
  CREATE TABLE ${schema}."GEORGE_VENDAS"("CODIGO" integer,"FAVORECIDO" integer);
  INSERT INTO ${schema}."GEORGE_VENDAS_PGTO" VALUES(23907,10,-1,50,0,100.05),(23908,NULL,NULL,NULL,NULL,2.35);
  INSERT INTO ${schema}."GEORGE_VENDAS" VALUES(10,99);
  CREATE TABLE migracao_web_firebird_v1.jobs(contract_hash text,target_schema text,tables jsonb);`);
 await pg.query('INSERT INTO migracao_web_firebird_v1.jobs VALUES($1,$2,$3)',[CONTRACT_HASH,schema,JSON.stringify([{nome:'GEORGE_VENDAS_PGTO',total:2,copied:2},{nome:'GEORGE_VENDAS',total:1,copied:1}])]);
 const evidencia={solicitados:[23907,23908],linhas:[
  {codigo:23907,cod_venda:10,empresa:-1,saida:50,pdv:0,valor:'100.05',venda_encontrada:10,cliente:99},
  {codigo:23908,cod_venda:null,empresa:null,saida:null,pdv:null,valor:'2.35',venda_encontrada:null,cliente:null}
 ]};
 const query=(sql,params=[])=>pg.query(sql,params);
 const pool={connect:async()=>({query,release(){}})};
 await pg.query('INSERT INTO erp_operacional.auditoria_pagamentos_firebird VALUES (1,$1,$2)',['2026-12-25T20:00:00Z',JSON.stringify(evidencia)]);
 const before=(await pg.query('SELECT * FROM erp_operacional.auditoria_pagamentos_firebird')).rows;
 const r=await conferirPersistida({pool});
 assert.equal(r.solicitados,2);assert.equal(r.retornados,2);assert.equal(r.divergencias,0);
 assert.equal(r.semConsultaFirebird,true);assert.equal(r.fonte,'postgresql');
 assert.deepEqual((await pg.query('SELECT * FROM erp_operacional.auditoria_pagamentos_firebird')).rows,before);
 // Dados de origem divergentes exigem intervenção; nenhuma tentativa de corrigir ou consultar Firebird.
 await pg.query('UPDATE '+schema+'."GEORGE_VENDAS_PGTO" SET "PDV"=0 WHERE "CODIGO"=23908');
 await assert.rejects(conferirPersistida({pool}),{code:'AUDITORIA_ORIGEM_EM_REVISAO'});
 assert.deepEqual((await pg.query('SELECT * FROM erp_operacional.auditoria_pagamentos_firebird')).rows,before);
 await pg.query('UPDATE '+schema+'."GEORGE_VENDAS_PGTO" SET "PDV"=NULL WHERE "CODIGO"=23908');
 await pg.query('UPDATE erp_operacional.auditoria_pagamentos_firebird SET resultado=$1',[JSON.stringify({...evidencia,linhas:[evidencia.linhas[0],evidencia.linhas[0]]})]);
 await assert.rejects(conferirPersistida({pool}),{code:'AUDITORIA_ORIGEM_EM_REVISAO'});
 await pg.query('DELETE FROM erp_operacional.auditoria_pagamentos_firebird');
 await assert.rejects(conferirPersistida({pool}),{code:'AUDITORIA_ORIGEM_EM_REVISAO'});
});
