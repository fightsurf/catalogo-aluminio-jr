'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite'),Module=require('node:module');
test('itens e cabeçalho da prestação usam transação única e respeitam encerramento',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`
 CREATE TABLE prestacoes(id int primary key, titulo text,data_referencia date,fornecedor_id int,status text,total_material numeric,total_pago numeric,saldo_restante numeric);
 CREATE TABLE prestacao_itens(id serial primary key,prestacao_id int REFERENCES prestacoes(id),descricao_material text,peso_kg numeric,preco_por_kg numeric,unidade text,total_item numeric,movimentado_em timestamp);
 CREATE TABLE prestacao_pagamentos(id serial primary key,prestacao_id int,valor numeric);
 CREATE TABLE prestacao_logs(id serial primary key,prestacao_id int,tipo text,descricao text);
 INSERT INTO prestacoes VALUES(1,'ABERTA','2026-12-25',1,'ABERTA',0,0,0),(2,'FECHADA','2026-12-25',1,'CONCLUIDA',0,0,0);
 `);
 const registro=[],query=async(sql,args=[])=>{registro.push(sql.trim());const r=await db.query(sql,args);return {...r,rowCount:r.rows.length};};
 const pool={query,connect:async()=>({query,release(){}})};
 const svcPath=require.resolve('../src/services/prestacao_contas/prestacao_contas.service');
 const old=Module._load;let svc;
 try{Module._load=function(req,parent,isMain){
  if(parent?.filename===svcPath){
   if(req==='../../../db/connection')return pool;
   if(req==='../whatsapp/envio-whatsapp.service'||req==='./prestacaoPdf.service')return {};
  }
  return old.call(this,req,parent,isMain);
 };svc=require(svcPath);}finally{Module._load=old;}
 svc._ensureSchema=async()=>{};
 const dados={material:'ALUMINIO',peso_kg:2,preco_por_kg:10,unidade:'KG'};
 const a=await svc.criarItem(1,dados);assert.equal(Number(a.total_item),20);
 let p=(await query('SELECT * FROM prestacoes WHERE id=1')).rows[0];assert.equal(Number(p.saldo_restante),20);
 assert.ok(registro.findIndex(x=>x==='BEGIN')<registro.findIndex(x=>x.includes('FOR UPDATE')));
 await svc.atualizarItem(1,a.id,{...dados,peso_kg:3});p=(await query('SELECT * FROM prestacoes WHERE id=1')).rows[0];assert.equal(Number(p.saldo_restante),30);
 await svc.atualizar(1,{titulo:'EDITADO',data_referencia:'2026-12-25',fornecedor_id:1});
 assert.equal((await query('SELECT titulo FROM prestacoes WHERE id=1')).rows[0].titulo,'EDITADO');
 // Falha depois do INSERT/recálculo deve reverter ambos.
 await db.exec("ALTER TABLE prestacao_logs ADD CONSTRAINT recusa_teste CHECK (tipo<>'CRIAR_ITEM') NOT VALID");
 await assert.rejects(()=>svc.criarItem(1,dados));
 assert.equal((await query('SELECT count(*)::int n FROM prestacao_itens WHERE prestacao_id=1')).rows[0].n,1);
 assert.equal(Number((await query('SELECT saldo_restante FROM prestacoes WHERE id=1')).rows[0].saldo_restante),30);
 await svc.deletarItem(1,a.id);assert.equal(Number((await query('SELECT saldo_restante FROM prestacoes WHERE id=1')).rows[0].saldo_restante),0);
 await assert.rejects(()=>svc.criarItem(2,dados),/concluída/);
 await assert.rejects(()=>svc.atualizar(2,{titulo:'NÃO ALTERAR',data_referencia:'2026-12-25',fornecedor_id:1}),/concluída/);
 assert.equal((await query('SELECT titulo FROM prestacoes WHERE id=2')).rows[0].titulo,'FECHADA');
});
