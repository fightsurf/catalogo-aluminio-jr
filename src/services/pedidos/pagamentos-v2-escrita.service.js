'use strict';
const pool=require('../../../db/connection');
function validar(p){
 const numero=Number(p.numero_pedido),valor=Number(p.valor),condicao=String(p.condicao||'').trim().toUpperCase();
 if(!Number.isSafeInteger(numero)||numero===0||numero<-2147483648||numero>2147483647||!Number.isFinite(valor)||valor<=0||!Number.isSafeInteger(Math.round(valor*100))||Math.abs(valor*100-Math.round(valor*100))>0.000001||!['C','V'].includes(condicao))throw new Error('Dados de pagamento inválidos.');
 const data=condicao==='C'?p.dataVencimento:p.dataPgto;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(data||'')))throw new Error('Data de pagamento ou vencimento inválida.');
 if(p.prestacaoId!=null||p.prestacao_id!=null||p.adicionarPrestacao||p.adicionar_prestacao)throw new Error('Vínculo com prestação ainda não integrado.');
 return {numero,valor:valor.toFixed(2),condicao,data,observacao:String(p.observacao||''),titular:String(p.titularCheque||''),cheque:String(p.numeroCheque||'')};
}
async function inserir(payload,{testeReversao=false}={}){
 const d=validar(payload),c=await pool.connect();
 try{
 await c.query('BEGIN');
 await c.query('SELECT pg_advisory_xact_lock(78219406)');
 const pedido=await c.query("SELECT favorecido FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1 AND trim(coalesce(situacao,''))<>'C' FOR UPDATE",[d.numero]);
 if(pedido.rowCount!==1)throw new Error('Pedido inexistente ou cancelado.');
 await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const codigo=(await c.query('SELECT COALESCE(max(codigo),0)+1 AS codigo FROM erp_operacional.pagamentos_v2')).rows[0].codigo;
 const resultado=await c.query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[codigo,d.numero,pedido.rows[0].favorecido,d.condicao,d.condicao==='C'?d.data:null,d.condicao==='C'?'N':'S',d.condicao==='V'?d.data:null,d.valor,d.titular,d.observacao,d.cheque,'direto']);
 await c.query(testeReversao?'ROLLBACK':'COMMIT');
 return {testeReversao,pagamento:resultado.rows[0]};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
module.exports={inserir};
