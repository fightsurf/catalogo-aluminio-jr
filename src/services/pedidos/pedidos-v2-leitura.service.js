'use strict';
const pool=require('../../../db/connection');
async function consultar(numero){
 const n=Number(numero);
 if(!Number.isSafeInteger(n)||n===0||n<-2147483648||n>2147483647)throw Object.assign(new Error('Número de pedido inválido'),{status:400});
 const client=await pool.connect();
 try{
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const pedido=await client.query('SELECT * FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1',[n]);
 if(!pedido.rowCount){await client.query('COMMIT');return null;}
 const itens=await client.query('SELECT * FROM erp_operacional.pedidos_itens_v2 WHERE numero_pedido=$1 ORDER BY sequencia',[n]);
 const pagamentos=await client.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE numero_pedido=$1 ORDER BY codigo',[n]);
 const carradas=await client.query('SELECT v.*,c.data AS data_carrada FROM erp_operacional.carradas_pedidos_v2 v JOIN erp_operacional.carradas_v2 c ON c.codigo=v.codigo_carrada WHERE v.numero_pedido=$1 ORDER BY v.codigo',[n]);
 await client.query('COMMIT');
 return {pedido:pedido.rows[0],itens:itens.rows,pagamentos:pagamentos.rows,carradas:carradas.rows};
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
// Adaptador de leitura para a interface antiga. Não altera identificadores usados em gravações.
async function consultarItensLegado(idMestre){
 const id=Number(idMestre);
 if(!Number.isSafeInteger(id))throw Object.assign(new Error('Identificador inválido'),{status:400});
 const mapa=await pool.query('SELECT numero_pedido FROM erp_operacional.mapa_numero_pedido WHERE saida_origem=$1',[id]);
 if(mapa.rowCount!==1)return null;
 const dados=await consultar(mapa.rows[0].numero_pedido);
 if(!dados)return null;
 const itens=await pool.query('SELECT v.*,m.saidaitem_origem,m.sequencia_original FROM erp_operacional.pedidos_itens_v2 v JOIN erp_operacional.mapa_itens_pedido m ON m.numero_pedido=v.numero_pedido AND m.sequencia_nova=v.sequencia WHERE v.numero_pedido=$1 ORDER BY v.sequencia',[mapa.rows[0].numero_pedido]);
 return {numero_pedido:mapa.rows[0].numero_pedido,itens:itens.rows.map(i=>({saidaItem:i.saidaitem_origem,sequencia:i.sequencia_original,item:i.item,descricao:String(i.descricao||'').trim(),quantidade:Number(i.quantidade),preco:Number(i.preco),subtotal:Number(i.subtotalitem)})),carradas:dados.carradas};
}
module.exports={consultar,consultarItensLegado};
