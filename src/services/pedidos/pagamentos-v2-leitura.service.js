'use strict';
const pool=require('../../../db/connection');
async function consultar(numero){
 const n=Number(numero);
 if(!Number.isSafeInteger(n)||n===0||n<-2147483648||n>2147483647)throw Object.assign(new Error('Número inválido'),{status:400});
 const c=await pool.connect();
 try{
 await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const pedido=await c.query('SELECT numero_pedido,favorecido,total FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1',[n]);
 if(!pedido.rowCount){await c.query('COMMIT');return null;}
 const pagamentos=await c.query('SELECT v.*,a.revisao_cliente,a.data_divergente,a.vendedor_divergente,a.total_divergente FROM erp_operacional.pagamentos_v2 v LEFT JOIN erp_operacional.auditoria_vinculos_financeiros_v2 a ON a.codigo=v.codigo WHERE v.numero_pedido=$1 ORDER BY v.codigo',[n]);
 const resumo=await c.query("SELECT COALESCE(sum(valor),0)::numeric(20,2) AS total_lancado,COALESCE(sum(valor) FILTER(WHERE trim(upper(pago))='S'),0)::numeric(20,2) AS total_pago,COALESCE(sum(valor) FILTER(WHERE trim(upper(pago))='N'),0)::numeric(20,2) AS total_pendente FROM erp_operacional.pagamentos_v2 WHERE numero_pedido=$1",[n]);
 await c.query('COMMIT');
 return {pedido:pedido.rows[0],pagamentos:pagamentos.rows,resumo:resumo.rows[0],revisaoPendente:pagamentos.rows.some(p=>p.revisao_cliente&&p.revisao_cliente!=='cliente_coincidente')};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
module.exports={consultar};
