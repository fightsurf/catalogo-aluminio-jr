'use strict';
const pool=require('../../../db/connection');
async function consultarNaTransacao(client,n){
 const pedido=await client.query('SELECT *,dtmodificacao::text AS versao FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1',[n]);
 if(!pedido.rowCount)return null;
 const itens=await client.query('SELECT * FROM erp_operacional.pedidos_itens_v2 WHERE numero_pedido=$1 ORDER BY sequencia',[n]);
 const pagamentos=await client.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE numero_pedido=$1 ORDER BY codigo',[n]);
 const carradas=await client.query('SELECT v.*,c.data AS data_carrada FROM erp_operacional.carradas_pedidos_v2 v JOIN erp_operacional.carradas_v2 c ON c.codigo=v.codigo_carrada WHERE v.numero_pedido=$1 ORDER BY v.codigo',[n]);
 const existe=await client.query("SELECT to_regclass('erp_operacional.pedido_valor_embutido_v2') AS tabela");
 const valor=existe.rows[0].tabela?await client.query('SELECT valor_embutido FROM erp_operacional.pedido_valor_embutido_v2 WHERE numero_pedido=$1',[n]):{rows:[]};
 return {pedido:pedido.rows[0],itens:itens.rows,pagamentos:pagamentos.rows,carradas:carradas.rows,valorEmbutido:valor.rows[0]?.valor_embutido??null};
}
async function leitura(operacao){
 const client=await pool.connect();
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const dados=await operacao(client);
  await client.query('COMMIT');
  return dados;
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
async function consultar(numero){
 const n=Number(numero);
 if(!Number.isSafeInteger(n)||n===0||n<-2147483648||n>2147483647)throw Object.assign(new Error('Número de pedido inválido'),{status:400});
 return leitura(c=>consultarNaTransacao(c,n));
}
// Mapeia somente SAIDA original ou o identificador técnico reservado; nunca adivinha pelo número comercial.
async function consultarItensLegadoNaTransacao(c,idMestre){
 const id=Number(idMestre);
 if(!Number.isSafeInteger(id)||id<-2147483648||id>2147483647)throw Object.assign(new Error('Identificador inválido'),{status:400});
 const mapa=await c.query('SELECT numero_pedido FROM erp_operacional.mapa_numero_pedido WHERE saida_origem=$1',[id]);
 // As leituras históricas continuam disponíveis mesmo antes da preparação da estrutura nova.
 const pronto=await c.query("SELECT to_regclass('erp_operacional.pedidos_v2_saida_compat_seq') IS NOT NULL AS existe");
 const nativo=pronto.rows[0].existe?await c.query('SELECT numero_pedido FROM erp_operacional.pedidos_v2 WHERE saida_compat=$1',[id]):{rows:[],rowCount:0};
 if(mapa.rowCount+nativo.rowCount!==1)return null;
 const historico=mapa.rowCount===1;
 const n=(historico?mapa:nativo).rows[0].numero_pedido;
 const dados=await consultarNaTransacao(c,n);
 if(!dados)return null;
 const itens=historico?(await c.query('SELECT v.*,m.saidaitem_origem AS saida_item,m.sequencia_original AS sequencia_exibida FROM erp_operacional.pedidos_itens_v2 v JOIN erp_operacional.mapa_itens_pedido m ON m.numero_pedido=v.numero_pedido AND m.sequencia_nova=v.sequencia WHERE v.numero_pedido=$1 ORDER BY v.sequencia',[n])).rows:dados.itens.map(i=>({...i,saida_item:i.saidaitem_compat,sequencia_exibida:i.sequencia}));
 if(itens.length!==dados.itens.length||itens.some(i=>i.saida_item==null))return null;
 return {numero_pedido:n,itens:itens.map(i=>({saidaItem:i.saida_item,sequencia:i.sequencia_exibida,item:i.item,descricao:String(i.descricao||'').trim(),quantidade:Number(i.quantidade),preco:Number(i.preco),subtotal:Number(i.subtotalitem)})),carradas:dados.carradas};
}
async function consultarItensLegado(idMestre){
 return leitura(c=>consultarItensLegadoNaTransacao(c,idMestre));
}
module.exports={consultar,consultarItensLegado,consultarItensLegadoNaTransacao};
