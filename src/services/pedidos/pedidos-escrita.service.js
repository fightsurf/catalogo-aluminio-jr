'use strict';
const pool=require('../../../db/connection');
const identificadores=require('./identificadores-compat.service');
const p=String.fromCharCode(36);
const H='erp_operacional.pedidos_v2', I='erp_operacional.pedidos_itens_v2';
// Serviço interno: não ativa a migração nem expõe rota até os testes de integração.
// Vínculos de carrada têm sequência própria e não reutilizam códigos de operações revertidas.
async function limiteVinculo(c){
 const r=await c.query('SELECT GREATEST(COALESCE((SELECT max(codigo) FROM erp_operacional.carradas_pedidos_v2),0),COALESCE((SELECT max("CODIGO") FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"),0)) AS limite');
 return Number(r.rows[0].limite);
}
async function prepararSequenciaVinculos(){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219403)');
  await c.query('LOCK TABLE erp_operacional.carradas_pedidos_v2 IN SHARE ROW EXCLUSIVE MODE');
  const r=await c.query("SELECT to_regclass('erp_operacional.carradas_pedidos_v2_codigo_seq') IS NOT NULL AS existe");
  if(!r.rows[0].existe){
   const limite=await limiteVinculo(c);
   if(!Number.isSafeInteger(limite)||limite>=2147483647)throw new Error('Limite de códigos de carrada inválido.');
   await c.query('CREATE SEQUENCE erp_operacional.carradas_pedidos_v2_codigo_seq AS integer START WITH '+(limite+1)+' NO CYCLE');
  }
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function buscarCarrada(c,codigo){
 if(!Number.isSafeInteger(codigo)||codigo<=0||codigo>2147483647)throw new Error('Carrada inválida.');
 const r=await c.query("SELECT codigo,data,motorista FROM erp_operacional.carradas_v2 WHERE codigo="+p+"1 FOR KEY SHARE",[codigo]);
 if(r.rowCount!==1)throw new Error('Carrada inexistente.');
 return r.rows[0];
}
function descricaoCarrada(carrada){
 const motorista=carrada.motorista;
 return (motorista instanceof Uint8Array?Buffer.from(motorista).toString('latin1'):String(motorista??'')).trim();
}
async function vincularNaTransacao(c,numero,carrada,volumes){
 await c.query('SELECT pg_advisory_xact_lock(78219403)');
 const destino=await buscarCarrada(c,carrada);
 await c.query('LOCK TABLE erp_operacional.carradas_pedidos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const limite=await limiteVinculo(c);
 const codigo=Number((await c.query("SELECT nextval('erp_operacional.carradas_pedidos_v2_codigo_seq') AS codigo")).rows[0].codigo);
 if(!Number.isSafeInteger(codigo)||codigo<=limite||codigo>2147483647)throw new Error('Sequência de vínculos de carrada atrás dos códigos existentes.');
 await c.query('INSERT INTO erp_operacional.carradas_pedidos_v2 (codigo,codigo_carrada,numero_pedido,qtde_volume,classificacao) VALUES ('+[1,2,3,4,5].map(k=>p+k).join(',')+')',[codigo,carrada,numero,volumes,'direto']);
 return {sucesso:true,codigo:carrada,codigoVinculo:codigo,data:destino.data,descricao:descricaoCarrada(destino)};
}
async function moverNaTransacao(c,numero,carrada){
 if(!Number.isSafeInteger(numero)||numero<=0||numero>9999999)throw new Error('Número de pedido inválido.');
 const historico=await c.query('SELECT 1 FROM erp_operacional.mapa_numero_pedido WHERE numero_pedido='+p+'1',[numero]);
 if(historico.rowCount)throw new Error('Pedido histórico: movimentação não integrada.');
 const pedido=await c.query("SELECT numero_pedido,situacao,dataentregue,datacancelamento FROM "+H+" WHERE numero_pedido="+p+"1 FOR UPDATE",[numero]);
 if(pedido.rowCount!==1||pedido.rows[0].situacao!=='N'||pedido.rows[0].dataentregue!=null||pedido.rows[0].datacancelamento!=null)throw new Error('Pedido inexistente, cancelado ou já entregue.');
 await c.query('SELECT pg_advisory_xact_lock(78219403)');
 const destino=await buscarCarrada(c,carrada);
 const links=await c.query('SELECT * FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido='+p+'1 FOR UPDATE',[numero]);
 if(links.rowCount!==1)throw new Error('Movimentação exige exatamente um vínculo de carrada.');
 const atual=links.rows[0];
 if(atual.classificacao!=='direto'||atual.entrega!=null||String(atual.obs_entrega??'').trim())throw new Error('Vínculo em revisão ou com informação de entrega.');
 const origem=await c.query('SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" WHERE "CODIGO"='+p+'1',[atual.codigo]);
 if(origem.rowCount)throw new Error('Vínculo histórico: movimentação não integrada.');
 if(atual.codigo_carrada!==carrada){
  await c.query('UPDATE erp_operacional.carradas_pedidos_v2 SET codigo_carrada='+p+'2 WHERE codigo='+p+'1',[atual.codigo,carrada]);
 }
 return {sucesso:true,codigo:carrada,codigoVinculo:atual.codigo,carradaAnterior:atual.codigo_carrada,volumes:atual.qtde_volume,data:destino.data,descricao:descricaoCarrada(destino)};
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219404)');
  const resultado=await operacao(c);
  await c.query(testeReversao?'ROLLBACK':'COMMIT');
  return {testeReversao,...resultado};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserirNaTransacao(c,payload,{valorEmbutido=null}={}){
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
 const numeroFormatado=String(numero).padStart(7,'0');
 const duplicado=await c.query('SELECT 1 FROM '+H+' WHERE numero_pedido='+p+'1 OR trim(numero)='+p+'2',[numero,numeroFormatado]);
 if(duplicado.rowCount)throw new Error('Número de pedido já existente; revisar sequência.');
 const compat=await identificadores.alocar(c,itens.length);
 const cols=['numero_pedido','numero','data','favorecido','vendedor','obs','volumes','total','totalitens','totalprodutos','situacao','tipopadrao','saida_compat'];
 await c.query('INSERT INTO '+H+' ('+cols.join(',')+') VALUES ('+cols.map((_,i)=>p+(i+1)).join(',')+')',[numero,numeroFormatado,data,favorecido,vendedor,String(payload.obs??''),volumes,total,total,total,'N',1,compat.saida]);
 for(const i of itens){
 const existe=await c.query('SELECT 1 FROM fbw_9d6c6c740c584d28."ITENS" WHERE "ITEM"='+p+'1',[i.item]);
 if(existe.rowCount!==1)throw new Error('Produto inexistente.');
 i.saidaItem=compat.itens[i.sequencia-1];
 const cols=['numero_pedido','sequencia','item','descricao','quantidade','preco','subtotalitem','situacao','saidaitem_compat'];
 await c.query('INSERT INTO '+I+' ('+cols.join(',')+') VALUES ('+cols.map((_,k)=>p+(k+1)).join(',')+')',[numero,i.sequencia,i.item,i.descricao,i.quantidade,i.preco,i.subtotal,'N',i.saidaItem]);
 }
 let carradaVinculada=null;
 if(carrada!==null) carradaVinculada=await vincularNaTransacao(c,numero,carrada,volumes);
 if(valorNormalizado){
 await c.query('CREATE TABLE IF NOT EXISTS erp_operacional.pedido_valor_embutido_v2 (numero_pedido integer PRIMARY KEY REFERENCES erp_operacional.pedidos_v2(numero_pedido), valor_embutido jsonb NOT NULL, atualizado_em timestamptz NOT NULL DEFAULT now())');
 await c.query('INSERT INTO erp_operacional.pedido_valor_embutido_v2(numero_pedido,valor_embutido) VALUES ('+p+'1,'+p+'2::jsonb)',[numero,JSON.stringify(valorNormalizado)]);
 }
 return {carradaVinculada,valorEmbutido:valorNormalizado,pedido:{numero,numeroFormatado,saidaCompat:compat.saida,data,favorecido,vendedor,total,volumes,itens,carrada_codigo:carrada}};
}
async function inserir(payload,{testeReversao=false,valorEmbutido=null}={}){
 return transacao(c=>inserirNaTransacao(c,payload,{valorEmbutido}),{testeReversao});
}
async function moverCarrada(numero,carrada,{testeReversao=false}={}){
 return transacao(c=>moverNaTransacao(c,Number(numero),Number(carrada)),{testeReversao});
}
async function testarCicloCarradas(payload,destino,numeroHistorico){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  await assert.rejects(()=>moverNaTransacao(c,numeroHistorico,destino),/Pedido histórico/);
  const pedido=await inserirNaTransacao(c,payload);
  const n=pedido.pedido.numero;
  const consulta=await c.query('SELECT numero,volumes,total FROM '+H+' WHERE numero_pedido='+p+'1',[n]);
  assert.equal(consulta.rows[0].numero,String(n).padStart(7,'0'));
  assert.equal(Number(consulta.rows[0].total),pedido.pedido.total);
  assert.equal(Number(consulta.rows[0].volumes),pedido.pedido.volumes);
  const movido=await moverNaTransacao(c,n,destino);
  assert.equal(movido.codigoVinculo,pedido.carradaVinculada.codigoVinculo);
  assert.equal(movido.codigo,destino);
  assert.equal(movido.volumes,pedido.pedido.volumes);
  const vinculo=await c.query('SELECT codigo_carrada,qtde_volume FROM erp_operacional.carradas_pedidos_v2 WHERE codigo='+p+'1',[movido.codigoVinculo]);
  assert.equal(vinculo.rows[0].codigo_carrada,destino);
  assert.equal(vinculo.rows[0].qtde_volume,pedido.pedido.volumes);
  const itens=await c.query('SELECT count(*) AS quantidade FROM '+I+' WHERE numero_pedido='+p+'1',[n]);
  assert.equal(Number(itens.rows[0].quantidade),payload.itens.length);
  const dados=await require('./pedidos-v2-leitura.service').consultarItensLegadoNaTransacao(c,pedido.pedido.saidaCompat);
  assert.equal(dados.numero_pedido,n);
  assert.deepEqual(dados.itens.map(i=>i.saidaItem),pedido.pedido.itens.map(i=>i.saidaItem));
  // Testa o mesmo compilador que as rotas antigas vão usar, sem ativá-lo em produção.
  const preparar=require('../legado/postgres-leitura/query').prepare;
  const legado=async(sql,valores)=>{
   const q=preparar(sql,valores,'fbw_9d6c6c740c584d28',{v2:true});
   return (await c.query(q.text,q.values)).rows;
  };
  const cabecalho=await legado('SELECT SAIDA,NUMERO FROM SAIDAS WHERE SAIDA=?',[pedido.pedido.saidaCompat]);
  assert.deepEqual(cabecalho,[{saida:pedido.pedido.saidaCompat,numero:pedido.pedido.numeroFormatado}]);
  const itensProjetados=await legado('SELECT SAIDAITEM,SAIDA,SEQUENCIA FROM SAIDASITENS WHERE SAIDA=? ORDER BY SEQUENCIA',[pedido.pedido.saidaCompat]);
  assert.deepEqual(itensProjetados.map(i=>i.saidaitem),pedido.pedido.itens.map(i=>i.saidaItem));
  assert.ok(itensProjetados.every(i=>i.saida===pedido.pedido.saidaCompat));
  const carradas=await legado('SELECT SAIDA,CODIGO_CARRADA FROM GEORGE_CARRADA_PEDIDOS WHERE CODIGO=?',[movido.codigoVinculo]);
  assert.deepEqual(carradas,[{saida:pedido.pedido.saidaCompat,codigo_carrada:destino}]);
  return {numero:n,codigoVinculo:movido.codigoVinculo,numeroComercial:true,movimento:true,historicoProtegido:true,saidaCompat:pedido.pedido.saidaCompat,itensCompat:pedido.pedido.itens.map(i=>i.saidaItem),leituraCompat:true};
 },{testeReversao:true});
 const repetido=await inserir(payload,{testeReversao:true});
 assert.ok(repetido.carradaVinculada.codigoVinculo>r.codigoVinculo,'Identificador do vínculo revertido foi reutilizado');
 assert.ok(repetido.pedido.saidaCompat>r.saidaCompat,'Identificador técnico do pedido reutilizado');
 assert.ok(repetido.pedido.itens.every(i=>i.saidaItem>Math.max(...r.itensCompat)),'Identificador técnico de item reutilizado');
 const verificado=await pool.query('SELECT (SELECT count(*) FROM '+H+' WHERE numero_pedido=ANY('+p+'1::integer[]) OR saida_compat=ANY('+p+'3::integer[])) AS pedidos,(SELECT count(*) FROM '+I+' WHERE numero_pedido=ANY('+p+'1::integer[]) OR saidaitem_compat=ANY('+p+'4::integer[])) AS itens,(SELECT count(*) FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido=ANY('+p+'1::integer[]) OR codigo=ANY('+p+'2::integer[])) AS vinculos',[[r.numero,repetido.pedido.numero],[r.codigoVinculo,repetido.carradaVinculada.codigoVinculo],[r.saidaCompat,repetido.pedido.saidaCompat],[...r.itensCompat,...repetido.pedido.itens.map(i=>i.saidaItem)]]);
 assert.ok(Object.values(verificado.rows[0]).every(v=>Number(v)===0),'Teste deixou registros persistentes');
 return {...r,codigoAposRollback:repetido.carradaVinculada.codigoVinculo,saidaAposRollback:repetido.pedido.saidaCompat,itensAposRollback:repetido.pedido.itens.map(i=>i.saidaItem),sequenciaSemReuso:true};
}
module.exports={inserir,moverCarrada,prepararSequenciaVinculos,testarCicloCarradas};
