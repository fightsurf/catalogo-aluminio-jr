'use strict';
const fs=require('node:fs');
const path=require('node:path');
const pool=require('../../../../db/connection');
const scripts=['mapa_numero_pedido_inteiro.sql','mapa_vinculos_pedido.sql','mapa_itens_pedido.sql','auditoria_excecoes_pedidos.sql','pagamentos_migracao.sql','cliente_credito_migracao.sql','pagamentos_operacionais_v2.sql','pedidos_itens_v2.sql','carradas_v2.sql','valor_embutido_v2.sql','auditoria_vinculos_financeiros_v2.sql'];
async function executar(){
 const client=await pool.connect();
 try{
 await client.query('SELECT pg_advisory_lock(78219405)');
 for(const script of scripts){
 const sql=fs.readFileSync(path.resolve(__dirname,'../../../../db/sql',script),'utf8');
 try{await client.query(sql);}catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
 }
 if(!(await client.query("SELECT to_regclass('public.vendedores') AS tabela")).rows[0].tabela){
 try{await client.query(fs.readFileSync(path.resolve(__dirname,'../../../../db/sql','normalizacao_vendedores.sql'),'utf8'));}catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
 }
 const pedidos=await client.query('SELECT motivo,count(*)::integer AS quantidade FROM erp_operacional.mapa_numero_pedido GROUP BY motivo ORDER BY motivo');
 const vinculos=await client.query('SELECT tabela,status,count(*)::integer AS quantidade FROM erp_operacional.mapa_vinculos_pedido GROUP BY tabela,status ORDER BY tabela,status');
 const itens=await client.query('SELECT status,count(*)::integer AS quantidade FROM erp_operacional.mapa_itens_pedido GROUP BY status ORDER BY status');
 return {pedidos:pedidos.rows,vinculos:vinculos.rows,itens:itens.rows};
 }finally{try{await client.query('SELECT pg_advisory_unlock(78219405)');}finally{client.release();}}
}
module.exports={executar};
