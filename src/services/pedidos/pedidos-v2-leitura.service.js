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
module.exports={consultar};
