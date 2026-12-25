'use strict';
const pool=require('../../../db/connection');
const p=String.fromCharCode(36);
const H='erp_operacional.pedidos_v2', I='erp_operacional.pedidos_itens_v2';
// Serviço interno: não ativa a migração nem expõe rota até os testes de integração.
async function inserir(payload, {testeReversao=false,valorEmbutido=null}={}){
 const data=String(payload.data??'');
 const favorecido=Number(payload.favorecido),vendedor=Number(payload.vendedor);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(data)||!Number.isInteger(favorecido)||favorecido<=0||!Number.isInteger(vendedor)||vendedor<=0)throw new Error('Dados do pedido inválidos.');
 if(!Array.isArray(payload.itens)||!payload.itens.length)throw new Error('Informe itens.');
 const itens=payload.itens.map((i,index)=>{
 const item=Number(i.item),quantidade=Number(i.quantidade),preco=Number(i.preco),descricao=String(i.descricao??'').trim();
 if(!Number.isInteger(item)||item<=0||!Number.isFinite(quantidade)||quantidade<=0||!Number.isFinite(preco)||preco<0||!descricao)throw new Error('Item inválido.');
 return {item,quantidade,preco,descricao,sequencia:index+1,subtotal:Math.round(quantidade*preco*100)/100};
 });
 const total=Math.round(itens.reduce((s,i)=>s+i.subtotal,0)*100)/100;
 const volumes=Number(payload.volumes??0);
 if(!Number.isFinite(volumes)||volumes<0)throw new Error('Volumes inválidos.');
 if(payload.total!=null&&Math.abs(Number(payload.total)-total)>0.01)throw new Error('Total divergente.');
 const carrada=payload.carrada_codigo==null?null:Number(payload.carrada_codigo);
 if(carrada!==null&&(!Number.isSafeInteger(carrada)||carrada<=0||!Number.isInteger(volumes)))throw new Error('Carrada ou volumes inválidos.');
 const valorNormalizado=valorEmbutido==null?null:require('../legado/pedido/valor-embutido.service').normalizarValorEmbutido(valorEmbutido,itens);
 const c=await pool.connect();
 try{
 await c.query('BEGIN');
 await c.query('SELECT pg_advisory_xact_lock(78219404)');
 const cliente=await c.query('SELECT id FROM public.clientes WHERE id='+p+'1 AND ativo=true',[favorecido]);
 if(cliente.rowCount!==1)throw new Error('Cliente inválido.');
 const vend=await c.query('SELECT id FROM public.vendedores WHERE id='+p+'1 AND ativo=true',[vendedor]);
 if(vend.rowCount!==1)throw new Error('Vendedor inválido.');
 // Sequência comercial independente dos números históricos.
 await c.query('CREATE TABLE IF NOT EXISTS erp_operacional.sequencia_pedido_comercial (id integer PRIMARY KEY CHECK(id=1), ultimo integer NOT NULL)');
 await c.query('INSERT INTO erp_operacional.sequencia_pedido_comercial VALUES (1,20215) ON CONFLICT DO NOTHING');
 const ids=await c.query('UPDATE erp_operacional.sequencia_pedido_comercial SET ultimo=ultimo+1 WHERE id=1 RETURNING ultimo');
 const numero=ids.rows[0].ultimo;
 if(numero>9999999)throw new Error('Sequência de pedidos esgotada.');
 const duplicado=await c.query('SELECT 1 FROM '+H+' WHERE numero_pedido='+p+'1',[numero]);
 if(duplicado.rowCount)throw new Error('Número de pedido já existente; revisar sequência.');
 const cols=['numero_pedido','data','favorecido','vendedor','obs','volumes','total','totalitens','totalprodutos','situacao','tipopadrao'];
 await c.query('INSERT INTO '+H+' ('+cols.join(',')+') VALUES ('+cols.map((_,i)=>p+(i+1)).join(',')+')',[numero,data,favorecido,vendedor,String(payload.obs??''),volumes,total,total,total,'N',1]);
 for(const i of itens){
 const existe=await c.query('SELECT 1 FROM fbw_9d6c6c740c584d28."ITENS" WHERE "ITEM"='+p+'1',[i.item]);
 if(existe.rowCount!==1)throw new Error('Produto inexistente.');
 const cols=['numero_pedido','sequencia','item','descricao','quantidade','preco','subtotalitem','situacao'];
 await c.query('INSERT INTO '+I+' ('+cols.join(',')+') VALUES ('+cols.map((_,k)=>p+(k+1)).join(',')+')',[numero,i.sequencia,i.item,i.descricao,i.quantidade,i.preco,i.subtotal,'N']);
 }
 let carradaVinculada=null;
 if(carrada!==null){
 await c.query('SELECT pg_advisory_xact_lock(78219403)');
 const existe=await c.query('SELECT codigo,data,motorista FROM erp_operacional.carradas_v2 WHERE codigo='+p+'1 FOR KEY SHARE',[carrada]);
 if(existe.rowCount!==1)throw new Error('Carrada inexistente.');
 carradaVinculada={sucesso:true,codigo:carrada,data:existe.rows[0].data,descricao:String(existe.rows[0].motorista??'').trim()};
 await c.query('LOCK TABLE erp_operacional.carradas_pedidos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const codigo=(await c.query('SELECT COALESCE(max(codigo),0)+1 AS codigo FROM erp_operacional.carradas_pedidos_v2')).rows[0].codigo;
 await c.query('INSERT INTO erp_operacional.carradas_pedidos_v2 (codigo,codigo_carrada,numero_pedido,qtde_volume,classificacao) VALUES ('+[1,2,3,4,5].map(k=>p+k).join(',')+')',[codigo,carrada,numero,volumes,'direto']);
 }
 if(valorNormalizado){
 await c.query('CREATE TABLE IF NOT EXISTS erp_operacional.pedido_valor_embutido_v2 (numero_pedido integer PRIMARY KEY REFERENCES erp_operacional.pedidos_v2(numero_pedido), valor_embutido jsonb NOT NULL, atualizado_em timestamptz NOT NULL DEFAULT now())');
 await c.query('INSERT INTO erp_operacional.pedido_valor_embutido_v2(numero_pedido,valor_embutido) VALUES ('+p+'1,'+p+'2::jsonb)',[numero,JSON.stringify(valorNormalizado)]);
 }
 await c.query(testeReversao?'ROLLBACK':'COMMIT');
 return {testeReversao,carradaVinculada,valorEmbutido:valorNormalizado,pedido:{numero,data,favorecido,vendedor,total,volumes,itens,carrada_codigo:carrada}};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
module.exports={inserir};
