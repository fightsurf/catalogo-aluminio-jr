'use strict';
const pool = require('../../../../db/connection');
const fs = require('node:fs');
const path = require('node:path');
const p = String.fromCharCode(36);
const C = 'erp_operacional.carradas_operacionais';
const V = 'erp_operacional.carradas_pedidos_operacionais';
let ready;
function preparar(){
 if(!ready) ready=(async()=>{const c=await pool.connect();try{await c.query(fs.readFileSync(path.resolve(__dirname,'../../../../db/sql/carradas_operacionais.sql'),'utf8'));}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}})().catch(e=>{ready=null;throw e;});
 return ready;
}
function validarId(v){const n=Number(v);if(!Number.isInteger(n)||n<=0)throw new Error('Código inválido.');return n;}
async function transacao(fn){await preparar();const c=await pool.connect();try{await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(78219403)');const r=await fn(c);await c.query('COMMIT');return r;}catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}}
async function vincular(c,codigo,numero){
 const n=String(numero??'').trim();if(!n)throw new Error('Número do pedido obrigatório.');
 const exists=await c.query('SELECT codigo_carrada FROM '+V+' WHERE trim(numero)='+p+'1',[n]);
 if(exists.rows.length){if(exists.rows.length===1&&exists.rows[0].codigo_carrada===codigo)return;throw new Error('Pedido já vinculado a uma carrada.');}
 const s=await c.query('SELECT "EMPRESA" AS empresa,"SAIDA" AS saida,"PDV" AS pdv,convert_from("NUMERO",\'LATIN1\') AS numero FROM fbw_9d6c6c740c584d28."SAIDAS" WHERE trim(convert_from("NUMERO",\'LATIN1\'))='+p+'1 AND COALESCE(trim(convert_from("SITUACAO",\'LATIN1\')),\'\')<>\'C\' AND "TIPOPADRAO"=1',[n]);
 if(s.rows.length!==1)throw new Error('Pedido inexistente ou ambíguo.');
 const r=s.rows[0];
 await c.query('INSERT INTO '+V+' (codigo,numero,codigo_carrada,empresa,saida,pdv,qtde_volume) SELECT COALESCE(max(codigo),0)+1,'+[1,2,3,4,5].map(i=>p+i).join(',')+',0 FROM '+V,[r.numero,codigo,r.empresa,r.saida,r.pdv]);
}
async function salvar(codigo,payload){
 const data=String(payload.data??'');const descricao=String(payload.descricao??'').trim();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(data)||!descricao)throw new Error('Data e descrição obrigatórias.');
 return transacao(async c=>{
 let id=codigo==null?null:validarId(codigo);
 if(id===null){id=(await c.query('INSERT INTO '+C+' (codigo,data,motorista,analisado) SELECT COALESCE(max(codigo),0)+1,'+p+'1::date,'+p+"2,'N' FROM "+C+' RETURNING codigo',[data,descricao])).rows[0].codigo;}
 else{const r=await c.query('UPDATE '+C+' SET data='+p+'1::date,motorista='+p+'2 WHERE codigo='+p+'3',[data,descricao,id]);if(!r.rowCount)throw new Error('Carrada não encontrada.');}
 if(Array.isArray(payload.pedidos)){
 const numeros=[...new Set(payload.pedidos.map(x=>String(x.numero??'').trim()))];if(numeros.some(x=>!x))throw new Error('Pedido inválido.');
 // Não remover vínculos existentes automaticamente até validar as regras de exclusão.
 const existentes=await c.query('SELECT numero FROM '+V+' WHERE codigo_carrada='+p+'1',[id]);
 if(existentes.rows.some(x=>!numeros.includes(String(x.numero??'').trim())))throw new Error('Remoção de pedidos ainda não habilitada.');
 for(const n of numeros)await vincular(c,id,n);
 }
 return id;
 });
}
async function exigirCarrada(c,id){
 const r=await c.query('SELECT codigo FROM '+C+' WHERE codigo='+p+'1 FOR UPDATE',[id]);
 if(!r.rowCount)throw new Error('Carrada não encontrada.');
}
async function adicionar(codigo,payload){
 const id=validarId(codigo);
 return transacao(async c=>{await exigirCarrada(c,id);await vincular(c,id,payload.numero);return id;});
}
async function mover(origem,destino,numero){
 const a=validarId(origem),b=validarId(destino),n=String(numero??'').trim();
 if(a===b||!n)throw new Error('Destino ou pedido inválido.');
 return transacao(async c=>{
 await exigirCarrada(c,a);await exigirCarrada(c,b);
 const rows=await c.query('SELECT codigo,codigo_carrada FROM '+V+' WHERE trim(numero)='+p+'1 FOR UPDATE',[n]);
 if(rows.rowCount!==1||rows.rows[0].codigo_carrada!==a)throw new Error('Vínculo inexistente ou ambíguo.');
 await c.query('UPDATE '+V+' SET codigo_carrada='+p+'1 WHERE codigo='+p+'2',[b,rows.rows[0].codigo]);
 return {origem:a,destino:b,numero:n};
 });
}
async function remover(codigo,numero){
 const id=validarId(codigo),n=String(numero??'').trim();if(!n)throw new Error('Pedido inválido.');
 return transacao(async c=>{await exigirCarrada(c,id);const r=await c.query('DELETE FROM '+V+' WHERE codigo_carrada='+p+'1 AND trim(numero)='+p+'2 RETURNING codigo',[id,n]);if(r.rowCount!==1)throw new Error('Vínculo inexistente ou ambíguo.');return id;});
}
async function excluir(codigo){
 const id=validarId(codigo);
 return transacao(async c=>{await exigirCarrada(c,id);await c.query('DELETE FROM '+V+' WHERE codigo_carrada='+p+'1',[id]);await c.query('DELETE FROM '+C+' WHERE codigo='+p+'1',[id]);return id;});
}
module.exports={preparar,salvar,adicionar,mover,remover,excluir};

