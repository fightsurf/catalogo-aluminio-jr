'use strict';
const pool=require('../../../db/connection');
const identificadores=require('./identificadores-compat.service');
const p=String.fromCharCode(36);
const H='erp_operacional.pedidos_v2', I='erp_operacional.pedidos_itens_v2';
const VERSAO_NOVA="greatest(clock_timestamp()::timestamp,dtmodificacao+interval '1 microsecond')";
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
async function buscarCarrada(c,codigo,{exigirDisponivel=false}={}){
 if(!Number.isSafeInteger(codigo)||codigo<=0||codigo>2147483647)throw new Error('Carrada inválida.');
 const r=await c.query("SELECT codigo,data,motorista FROM erp_operacional.carradas_v2 WHERE codigo="+p+"1 FOR KEY SHARE",[codigo]);
 if(r.rowCount!==1)throw new Error('Carrada inexistente.');
 if(exigirDisponivel){
  await c.query('LOCK TABLE public.carradas_status_resumo IN SHARE MODE');
  const bloqueio=await c.query('SELECT vendas_bloqueadas FROM public.carradas_status_resumo WHERE codigo_carrada=$1',[codigo]);
  if(bloqueio.rows.some(x=>x.vendas_bloqueadas===true))throw new Error('Carrada de destino bloqueada para vendas.');
 }
 return r.rows[0];
}
function descricaoCarrada(carrada){
 const motorista=carrada.motorista;
 return (motorista instanceof Uint8Array?Buffer.from(motorista).toString('latin1'):String(motorista??'')).trim();
}
async function vincularNaTransacao(c,numero,carrada,volumes){
 await c.query('SELECT pg_advisory_xact_lock(78219403)');
 const destino=await buscarCarrada(c,carrada,{exigirDisponivel:true});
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
  await buscarCarrada(c,carrada,{exigirDisponivel:true});
  await c.query('UPDATE erp_operacional.carradas_pedidos_v2 SET codigo_carrada='+p+'2 WHERE codigo='+p+'1',[atual.codigo,carrada]);
  await c.query('UPDATE '+H+' SET dtmodificacao='+VERSAO_NOVA+' WHERE numero_pedido='+p+'1',[numero]);
 }
 return {sucesso:true,codigo:carrada,codigoVinculo:atual.codigo,carradaAnterior:atual.codigo_carrada,volumes:atual.qtde_volume,data:destino.data,descricao:descricaoCarrada(destino)};
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query("SET LOCAL statement_timeout = '30s'");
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
 const itens=[];
 let totalCentavos=0;
 for(const item of payload.itens){
  const i=await normalizarLinha(c,item);
  totalCentavos+=i.centavos;
  itens.push({item:i.item,quantidade:i.quantidade,preco:i.preco,descricao:i.descricao,sequencia:itens.length+1,subtotal:i.centavos/100});
 }
 const total=totalValido(totalCentavos);
 const volumes=Number(payload.volumes??0);
 if(!Number.isSafeInteger(volumes)||volumes<0||volumes>2147483647)throw new Error('Volumes inválidos.');
 if(payload.total!=null&&(!Number.isFinite(Number(payload.total))||Math.abs(Number(payload.total)-total)>0.01))throw new Error('Total divergente.');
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
 const versao=(await c.query('INSERT INTO '+H+' ('+cols.join(',')+',dtmodificacao) VALUES ('+cols.map((_,i)=>p+(i+1)).join(',')+',clock_timestamp()::timestamp) RETURNING dtmodificacao::text AS versao',[numero,numeroFormatado,data,favorecido,vendedor,String(payload.obs??''),volumes,total,total,total,'N',1,compat.saida])).rows[0].versao;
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
 return {carradaVinculada,valorEmbutido:valorNormalizado,pedido:{numero,numeroFormatado,saidaCompat:compat.saida,versao,data,favorecido,vendedor,total,volumes,itens,carrada_codigo:carrada}};
}
async function inserir(payload,{testeReversao=false,valorEmbutido=null}={}){
 return transacao(c=>inserirNaTransacao(c,payload,{valorEmbutido}),{testeReversao});
}
// O hash é dos dados recebidos, antes de resolver o catálogo. Uma nova leitura de
// preço, descrição, estado do cliente ou data não pode invalidar um recibo salvo.
function identificarInsercao(solicitacao){
 if(!solicitacao||typeof solicitacao!=='object'||Array.isArray(solicitacao))throw Object.assign(new Error('Pedido inválido.'),{isValidation:true,pedidoNaoGravado:true});
 const {requisicaoId,...dados}=solicitacao;
 if(typeof requisicaoId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requisicaoId))throw Object.assign(new Error('Identificador de requisição obrigatório e inválido se não for UUID.'),{isValidation:true,pedidoNaoGravado:true});
 // Ordena somente chaves de objetos; a ordem das linhas do pedido continua significativa.
 const serial=JSON.stringify(['inserir-v1',dados],(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
 const hash=require('node:crypto').createHash('sha256').update(serial).digest('hex');
 return {requisicaoId,hash};
}
async function reciboInsercao(c,{requisicaoId,hash}){
 const r=await c.query('SELECT saida_compat,numero_pedido,requisicao_hash,requisicao_resultado FROM '+H+' WHERE requisicao_id=$1::uuid',[requisicaoId]);
 if(!r.rowCount)return null;
 const anterior=r.rows[0],recibo=anterior.requisicao_resultado;
 if(r.rowCount!==1||anterior.requisicao_hash!==hash||!anterior.saida_compat||!recibo||recibo.pedido?.saidaCompat!==anterior.saida_compat||recibo.pedido?.numero!==anterior.numero_pedido){
  throw Object.assign(new Error('Identificador de requisição já utilizado com outros dados ou operação. Consulte o pedido antes de repetir.'),{status:409,code:'REQUISICAO_CONFLITANTE'});
 }
 return {...recibo,reutilizada:true};
}
async function inserirComRequisicaoNaTransacao(c,solicitacao,preparar){
 const identidade=identificarInsercao(solicitacao);
 const anterior=await reciboInsercao(c,identidade);
 if(anterior)return anterior;
 let dados;
 try{dados=await preparar(c,solicitacao);}catch(e){
  // Apenas este ponto comprova que a chave ainda não tinha pedido E nenhuma
  // gravação foi tentada. Um erro de COMMIT não recebe esta marca.
  if(e.isValidation)Object.assign(e,{pedidoNaoGravado:true,code:'REQUISICAO_NAO_GRAVADA'});
  throw e;
 }
 let resultado;
 try{
  resultado=await inserirNaTransacao(c,dados,{valorEmbutido:solicitacao.valorEmbutido??null});
 }catch(e){
  // A validação do valor embutido marca explicitamente que nenhuma escrita
  // aconteceu. Como o recibo foi consultado sob o lock, o cliente pode corrigir.
  if(e.isValidation&&e.pedidoNaoGravado)e.code='REQUISICAO_NAO_GRAVADA';
  throw e;
 }
 const r=await c.query('UPDATE '+H+' SET requisicao_id=$2::uuid,requisicao_hash=$3,requisicao_resultado=$4::jsonb WHERE numero_pedido=$1 RETURNING numero_pedido',[resultado.pedido.numero,identidade.requisicaoId,identidade.hash,JSON.stringify(resultado)]);
 if(r.rowCount!==1)throw new Error('Não foi possível guardar o recibo da requisição.');
 return {...resultado,reutilizada:false};
}
async function inserirComRequisicao(solicitacao,preparar,{testeReversao=false}={}){
 return transacao(c=>inserirComRequisicaoNaTransacao(c,solicitacao,preparar),{testeReversao});
}
// Consulta não grava e não dispara aviso. Não interpreta ausência como falha definitiva
// (uma transação concorrente ainda pode não ter confirmado).
async function consultarInsercao(solicitacao){
 const identidade=identificarInsercao(solicitacao);
 const c=await pool.connect();
 try{return await reciboInsercao(c,identidade);}finally{c.release();}
}
async function testarCicloInsercaoIdempotente(payload){
 const assert=require('node:assert/strict');
 const solicitacao={...payload,requisicaoId:require('node:crypto').randomUUID(),aviso_whatsapp_carrada:false};
 const r=await transacao(async c=>{
  let preparacoes=0;
  const preparar=async()=>{preparacoes++;return payload;};
  const a=await inserirComRequisicaoNaTransacao(c,solicitacao,preparar);
  const b=await inserirComRequisicaoNaTransacao(c,Object.fromEntries(Object.entries(solicitacao).reverse()),async()=>{throw new Error('Não deve consultar cadastro de novo');});
  assert.equal(a.reutilizada,false);
  assert.equal(b.reutilizada,true);
  assert.equal(preparacoes,1);
  assert.deepEqual(b.pedido,a.pedido);
  assert.equal(b.carradaVinculada.codigoVinculo,a.carradaVinculada.codigoVinculo);
  await assert.rejects(()=>inserirComRequisicaoNaTransacao(c,{...solicitacao,obs:'DADOS ALTERADOS'},preparar),/já utilizado/);
  const quantidade=await c.query('SELECT count(*) AS total FROM '+H+' WHERE requisicao_id=$1::uuid',[solicitacao.requisicaoId]);
  assert.equal(Number(quantidade.rows[0].total),1);
  // O comprovante é imutável mesmo após alterações posteriores.
  await c.query('UPDATE '+H+' SET obs=$2 WHERE numero_pedido=$1',[a.pedido.numero,'ALTERAÇÃO POSTERIOR TESTE']);
  const replay=await inserirComRequisicaoNaTransacao(c,solicitacao,preparar);
  assert.deepEqual(replay.pedido,a.pedido);
  assert.equal(preparacoes,1);
  return {numero:a.pedido.numero,saida:a.pedido.saidaCompat,itens:a.pedido.itens.map(i=>i.saidaItem),vinculo:a.carradaVinculada.codigoVinculo,reenvioMesmaChave:true,conflitoBloqueado:true,comprovanteImutavel:true,cadastroNaoReconsultado:true};
 },{testeReversao:true});
 const v=await pool.query('SELECT (SELECT count(*) FROM '+H+' WHERE saida_compat=$1 OR requisicao_id=$2::uuid) AS pedidos,(SELECT count(*) FROM '+I+' WHERE saidaitem_compat=ANY($3::integer[])) AS itens,(SELECT count(*) FROM erp_operacional.carradas_pedidos_v2 WHERE codigo=$4) AS vinculos',[r.saida,solicitacao.requisicaoId,r.itens,r.vinculo]);
 assert.ok(Object.values(v.rows[0]).every(x=>Number(x)===0),'Teste deixou registros persistentes');
 return {...r,semPersistencia:true};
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

// Mutações nativas, deliberadamente restritas a pedidos novos, sem efeitos externos.
// A versão exata do banco impede gravar por cima de uma edição ou movimentação concorrente.
// O bloqueio de dependências protege edições e cópias; cancelamento preserva os vínculos existentes.
const DEPENDENCIAS=[
 ['erp_operacional.pagamentos_v2','numero_pedido=$1'],
 ['erp_operacional.pedido_valor_embutido_v2','numero_pedido=$1'],
 ['public.cliente_credito_lancamentos','origem_saida=$2 OR trim(numero_pedido) IN ($3,$4)'],
 ['public.prestacao_pagamentos','origem_saida=$2'],
 ['public.prestacao_pagamento_origens','origem_saida=$2'],
 ['public.carradas_pedidos_fases','saida=$2 OR trim(numero_pedido) IN ($3,$4)'],
 ['public.carradas_pedidos_etiquetas_volumes','saida=$2 OR trim(numero_pedido) IN ($3,$4)'],
 ['public.carradas_pedidos_local_entrega','saida=$2 OR trim(numero_pedido) IN ($3,$4)'],
 ['public.carradas_pedidos_fases_notificacoes','trim(numero_pedido) IN ($3,$4)'],
 ['public.pedido_promocoes_posvenda','pedido_ref=$2 OR trim(pedido_numero) IN ($3,$4)'],
 ['public.pedido_valor_embutido_operacoes','pedido_ref=$2 OR trim(pedido_numero) IN ($3,$4)']
];
function validarCampos(obj,campos){
 if(!obj||typeof obj!=='object'||Array.isArray(obj)||Object.keys(obj).some(k=>!campos.includes(k)))throw new Error('Campos não suportados nesta etapa.');
}
async function carregarMutavel(c,id,versao,{editarValorEmbutido=false,permitirHistorico=false,testeHistorico=false,permitirDependencias=false,trocarClienteExpedido=false,editarExpedido=false}={}){
 if(!Number.isSafeInteger(id)||id<1||id>2147483647)throw new Error('Identificador técnico inválido.');
 await c.query('SELECT pg_advisory_xact_lock(78219406)');
 let r=await c.query('SELECT *,dtmodificacao::text AS versao FROM '+H+' WHERE saida_compat=$1 FOR UPDATE',[id]);
 let mapa=null;
 if(!r.rowCount&&permitirHistorico&&(testeHistorico||process.env.PEDIDOS_V2_HISTORICO_EDICAO==='1')){
  mapa=await require('./pedidos-v2-leitura.service').identificarHistorico(c,id);
  if(mapa)r=await c.query('SELECT *,dtmodificacao::text AS versao FROM '+H+' WHERE numero_pedido=$1 AND saida_compat IS NULL FOR UPDATE',[mapa.numero_pedido]);
 }
 if(r.rowCount!==1){
  const hist=await c.query('SELECT 1 FROM erp_operacional.mapa_numero_pedido WHERE saida_origem=$1 UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."SAIDAS" WHERE "SAIDA"=$1',[id]);
  if(hist.rowCount)throw new Error('Pedido histórico: mutação não integrada.');
  throw new Error('Pedido nativo inexistente.');
 }
 const h=r.rows[0],n=h.numero_pedido;
 const hist=await c.query('SELECT 1 FROM erp_operacional.mapa_numero_pedido WHERE numero_pedido=$1 OR saida_origem=$2',[n,id]);
 if(mapa){
  if(hist.rowCount!==1||h.tipopadrao!==1||String(h.numero??'').trim()!==String(mapa.numero_original).trim())throw new Error('Identidade histórica ambígua ou divergente.');
 }else if(hist.rowCount)throw new Error('Pedido histórico: mutação não integrada.');
 // A edição de um pedido expedido preserva seus movimentos anteriores e
 // não reaproveita essa exceção para cancelamento, partição ou cópia.
 const expedido=Boolean(String(h.campo01??'').trim());
 const edicaoExpedida=editarExpedido&&expedido;
 const excecaoExpedicao=(trocarClienteExpedido||editarExpedido)&&expedido;
 if(h.situacao!=='N'||h.datacancelamento!=null||(!edicaoExpedida&&(h.dataentregue!=null||h.dataentrega!=null||(expedido&&!excecaoExpedicao)||String(h.nf_cupom??'').trim()||String(h.numremessa??'').trim()||Number(h.totalpgtos??0)!==0)))throw new Error('Pedido cancelado, entregue ou com movimentação.');
 if(typeof versao!=='string'||!h.versao||h.versao!==versao)throw new Error('Versão desatualizada; releia o pedido.');
 const itens=(await c.query('SELECT * FROM '+I+' WHERE numero_pedido=$1 ORDER BY sequencia FOR UPDATE',[n])).rows;
 if(mapa){
  const originais=(await c.query('SELECT sequencia_nova,saidaitem_origem,sequencia_original FROM erp_operacional.mapa_itens_pedido WHERE numero_pedido=$1',[n])).rows;
  const porSeq=new Map(originais.map(i=>[i.sequencia_nova,i]));
  for(const i of itens){
   const original=porSeq.get(i.sequencia);
   if(Boolean(original)===Boolean(i.saidaitem_compat))throw new Error('Identidade de item histórico divergente.');
   i.id_edicao=original?.saidaitem_origem??i.saidaitem_compat;
  }
 }else for(const i of itens)i.id_edicao=i.saidaitem_compat;
 if(!itens.length||new Set(itens.map(i=>i.id_edicao)).size!==itens.length||itens.some(i=>i.situacao!=='N'||!i.id_edicao||(!edicaoExpedida&&['qtdfaturada','qtddevolvido','qtdacertado','qtdmontagem','producao','funcproducao'].some(k=>Number(i[k]??0)!==0))))throw new Error('Itens com movimentação ou sem identificação.');
 await c.query('SELECT pg_advisory_xact_lock(78219403)');
 await c.query('LOCK TABLE erp_operacional.carradas_pedidos_v2,'+DEPENDENCIAS.map(x=>x[0]).join(',')+' IN SHARE ROW EXCLUSIVE MODE');
 const links=(await c.query('SELECT * FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido=$1 FOR UPDATE',[n])).rows;
 if(links.length>1||links.some(l=>l.classificacao!=='direto'||(!edicaoExpedida&&(l.entrega!=null||String(l.obs_entrega??'').trim()||String(l.observacao??'').trim()))))throw new Error('Vínculo de carrada em revisão ou com informação de entrega.');
 if(links.length){
  const origem=await c.query('SELECT "SAIDA" AS saida,"EMPRESA" AS empresa,"PDV" AS pdv,"NUMERO" AS numero FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" WHERE "CODIGO"=$1',[links[0].codigo]);
  if(origem.rowCount){
   const o=origem.rows[0];
   if(!mapa||origem.rowCount!==1||o.saida!==id||o.empresa!==mapa.empresa_origem||o.pdv!==mapa.pdv_origem||Buffer.from(o.numero??[]).toString('latin1').trim()!==String(mapa.numero_original).trim())throw new Error('Vínculo histórico divergente.');
  }
 }
 const dependencias=await c.query('SELECT EXISTS(SELECT 1 WHERE $1::integer IS NULL UNION ALL '+DEPENDENCIAS.filter(([t])=>(!editarValorEmbutido||t!=='erp_operacional.pedido_valor_embutido_v2')&&
  !(excecaoExpedicao&&['public.carradas_pedidos_fases','public.carradas_pedidos_fases_notificacoes'].includes(t))&&
   (!edicaoExpedida||['erp_operacional.pedido_valor_embutido_v2','public.pedido_valor_embutido_operacoes'].includes(t))).map(([t,f])=>'SELECT 1 FROM '+t+' WHERE '+f).join(' UNION ALL ')+') AS bloqueado',[n,id,String(h.numero).trim(),String(n)]);
 if(dependencias.rows[0].bloqueado&&!permitirDependencias)throw new Error('Pedido com dependências financeiras, fiscais, comerciais ou de expedição.');
 return {h,itens,link:links[0]??null,mapa};
}
function totalValido(centavos){
 // numeric(19,6): 13 dígitos inteiros; acumulador inteiro, sem arredondamento binário.
 if(!Number.isSafeInteger(centavos)||centavos<0||centavos>=1000000000000000)throw new Error('Total inválido.');
 return centavos/100;
}
async function normalizarLinha(c,i){
 const valores=[i.item,i.quantidade,i.preco];
 if(valores.some(v=>!['number','string'].includes(typeof v)||String(v).trim()===''))throw new Error('Item inválido.');
 const item=Number(i.item),quantidade=Number(i.quantidade),preco=Number(i.preco),descricao=String(i.descricao??'').trim();
 if(!Number.isSafeInteger(item)||item<=0||item>2147483647||!Number.isFinite(quantidade)||quantidade<=0||quantidade>=1e13||!Number.isFinite(preco)||preco<0||preco>=1e14||!descricao)throw new Error('Item inválido.');
 // Usa o decimal do PostgreSQL para o mesmo arredondamento no inserir, editar e copiar.
 // Rejeita precisão não representável para não gravar quantidade/preço arredondados.
 const r=await c.query('SELECT $1::numeric=round($1::numeric,6) AND $2::numeric=round($2::numeric,5) AS escala,round($1::numeric*$2::numeric,2)*100 AS centavos',[String(quantidade),String(preco)]);
 const centavos=Number(r.rows[0].centavos);
 if(!r.rows[0].escala)throw new Error('Precisão de quantidade ou preço não suportada.');
 totalValido(centavos);
 return {item,quantidade,preco,descricao,centavos,saidaItem:i.saidaItem==null?null:Number(i.saidaItem)};
}
async function editarNaTransacao(c,id,payload,{testeHistorico=false}={}){
 validarCampos(payload,['versao','obs','volumes','itens','data','vendedor','carrada_codigo','valorEmbutido']);
 const editarValorEmbutido=Object.hasOwn(payload,'valorEmbutido');
 const {h,itens,link,mapa}=await carregarMutavel(c,id,payload.versao,{editarValorEmbutido,permitirHistorico:true,testeHistorico,editarExpedido:true});
 const valorService=require('../legado/pedido/valor-embutido.service');
 const anteriorValor=editarValorEmbutido?(await c.query('SELECT valor_embutido FROM erp_operacional.pedido_valor_embutido_v2 WHERE numero_pedido=$1 FOR UPDATE',[h.numero_pedido])).rows[0]?.valor_embutido:null;
 if(anteriorValor!=null)valorService.normalizarValorEmbutido(anteriorValor,itens);
 if(editarValorEmbutido&&(anteriorValor!=null||payload.valorEmbutido!=null)&&!Array.isArray(payload.itens))throw new Error('Informe todos os itens para alterar ou retirar o valor embutido.');
 const n=h.numero_pedido;
 if(mapa){
  const conferido=(await c.query('SELECT round(COALESCE(sum(subtotalitem),0),2)=round($2::numeric,2) AS total_ok FROM '+I+' WHERE numero_pedido=$1',[n,h.total])).rows[0].total_ok;
  if(!conferido||h.totalitens==null||Number(h.totalitens)!==Number(h.total)||!(h.totalprodutos==null||Number(h.totalprodutos)===0||Number(h.totalprodutos)===Number(h.total)))throw new Error('Totais históricos não correspondem ao cálculo simples. Revisão necessária.');
 }
 const data=payload.data===undefined?null:String(payload.data??'');
 if(data!==null&&!/^\d{4}-\d{2}-\d{2}$/.test(data))throw new Error('Data do pedido inválida.');
 const vendedor=payload.vendedor===undefined?h.vendedor:Number(payload.vendedor);
 if(!Number.isSafeInteger(vendedor)||vendedor<1||vendedor>2147483647)throw new Error('Vendedor inválido.');
 if(vendedor!==h.vendedor&&(await c.query('SELECT id FROM public.vendedores WHERE id=$1 AND ativo=true FOR SHARE',[vendedor])).rowCount!==1)throw new Error('Vendedor inválido.');
 const carrada=payload.carrada_codigo===undefined?undefined:Number(payload.carrada_codigo);
 if(carrada!==undefined){
  if(!Number.isSafeInteger(carrada)||carrada<1||carrada>2147483647)throw new Error('Retirar vínculo de carrada ainda não integrado.');
  await buscarCarrada(c,carrada,{exigirDisponivel:link?.codigo_carrada!==carrada});
 }
 const volumes=payload.volumes===undefined?Number(h.volumes):Number(payload.volumes);
 if(!Number.isSafeInteger(volumes)||volumes<0||volumes>2147483647||payload.volumes===null)throw new Error('Volumes inválidos.');
 const obs=payload.obs===undefined?h.obs:String(payload.obs??'');
 if(payload.itens!==undefined&&(!Array.isArray(payload.itens)||!payload.itens.length))throw new Error('Informe todos os itens.');
 const lista=[];
 for(const i of payload.itens??itens.map(i=>({saidaItem:i.id_edicao,item:i.item,descricao:i.descricao,quantidade:i.quantidade,preco:i.preco}))){
  validarCampos(i,['saidaItem','item','descricao','quantidade','preco']);
  lista.push(await normalizarLinha(c,i));
 }
 const anteriores=new Map(itens.map(i=>[i.id_edicao,i]));
 const vistos=new Set(),novos=[];
 for(const i of lista){
  if(i.saidaItem===null){novos.push(i);continue;}
  const anterior=anteriores.get(i.saidaItem);
  if(!anterior||vistos.has(i.saidaItem)||anterior.item!==i.item)throw new Error('Identificador de item inválido, repetido ou produto alterado.');
  vistos.add(i.saidaItem);
  i.sequencia=anterior.sequencia;
 }
 const removidos=itens.filter(i=>!vistos.has(i.id_edicao));
 // Conferir o rateio na mesma ordem em que as linhas serão persistidas.
 const ordemLista=[...lista.filter(i=>i.saidaItem!==null).sort((a,b)=>a.sequencia-b.sequencia),...novos];
 if(editarValorEmbutido && payload.valorEmbutido!==null && payload.valorEmbutido===undefined)throw new Error('Valor embutido inválido.');
 // A interface envia as linhas na ordem atual do pedido. Impede que uma
 // reordenação associe o acréscimo a um produto diferente.
 const valorNormalizado=editarValorEmbutido&&payload.valorEmbutido!==null
  ?valorService.normalizarValorEmbutido(payload.valorEmbutido,lista):null;
 if(valorNormalizado&&ordemLista.some((i,k)=>i!==lista[k]))throw new Error('Mantenha a ordem dos itens ao editar o valor embutido.');
 const totalCentavos=lista.reduce((acc,i)=>acc+i.centavos,0);
 const total=totalValido(totalCentavos);
 for(const i of novos){
  if((await c.query('SELECT 1 FROM fbw_9d6c6c740c584d28."ITENS" WHERE "ITEM"=$1',[i.item])).rowCount!==1)throw new Error('Produto inexistente.');
 }
 const ids=novos.length?await identificadores.alocarItens(c,novos.length):[];
 let seq=Math.max(...itens.map(i=>i.sequencia));
 if(mapa){
  const teto=(await c.query('SELECT GREATEST(COALESCE(max(sequencia_nova),0),COALESCE(max(sequencia_original),0)) AS teto FROM erp_operacional.mapa_itens_pedido WHERE numero_pedido=$1',[n])).rows[0].teto;
  seq=Math.max(seq,Number(teto));
 }
 if(removidos.length){
  // Arquivo operacional, não modifica o snapshot da migração. O mesmo
  // commit exclui as linhas ativas e guarda seu conteúdo integral.
  await c.query('CREATE TABLE IF NOT EXISTS erp_operacional.pedido_itens_excluidos_v2 (numero_pedido integer NOT NULL,saidaitem integer PRIMARY KEY,versao_pedido text NOT NULL,item_anterior jsonb NOT NULL,excluido_em timestamptz NOT NULL DEFAULT now())');
  for(const i of removidos){
   await c.query('INSERT INTO erp_operacional.pedido_itens_excluidos_v2(numero_pedido,saidaitem,versao_pedido,item_anterior) SELECT numero_pedido,$3,$4,to_jsonb(v) FROM '+I+' v WHERE numero_pedido=$1 AND sequencia=$2',[n,i.sequencia,i.id_edicao,h.versao]);
   await c.query('DELETE FROM '+I+' WHERE numero_pedido=$1 AND sequencia=$2',[n,i.sequencia]);
  }
 }
 for(const i of lista){
  if(i.saidaItem!==null){
   await c.query('UPDATE '+I+' SET descricao=$3,quantidade=$4,preco=$5,subtotalitem=$6 WHERE numero_pedido=$1 AND sequencia=$2',[n,i.sequencia,i.descricao,i.quantidade,i.preco,i.centavos/100]);
  }else{
   i.sequencia=++seq;
   i.saidaItem=ids.shift();
   await c.query('INSERT INTO '+I+' (numero_pedido,sequencia,item,descricao,quantidade,preco,subtotalitem,situacao,saidaitem_compat) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',[n,i.sequencia,i.item,i.descricao,i.quantidade,i.preco,i.centavos/100,'N',i.saidaItem]);
  }
 }
 if(editarValorEmbutido){
  if(valorNormalizado){
   valorNormalizado.linhas.forEach((linha,k)=>{linha.saidaItem=ordemLista[k].saidaItem;});
   await c.query('INSERT INTO erp_operacional.pedido_valor_embutido_v2(numero_pedido,valor_embutido) VALUES ($1,$2::jsonb) ON CONFLICT(numero_pedido) DO UPDATE SET valor_embutido=excluded.valor_embutido,atualizado_em=now()',[n,JSON.stringify(valorNormalizado)]);
  }else if(anteriorValor!=null)await c.query('DELETE FROM erp_operacional.pedido_valor_embutido_v2 WHERE numero_pedido=$1',[n]);
 }
 let codigoVinculo=link?.codigo??null;
 if(link)await c.query('UPDATE erp_operacional.carradas_pedidos_v2 SET qtde_volume=$2,codigo_carrada=$3 WHERE codigo=$1',[link.codigo,volumes,carrada??link.codigo_carrada]);
 else if(carrada!==undefined)codigoVinculo=(await vincularNaTransacao(c,n,carrada,volumes)).codigoVinculo;
 const versao=(await c.query('UPDATE '+H+' SET obs=$2,volumes=$3,total=$4,totalitens=$4,totalprodutos=$7,data=coalesce($5::date,data),vendedor=$6,dtmodificacao='+VERSAO_NOVA+' WHERE numero_pedido=$1 RETURNING dtmodificacao::text AS versao',[n,obs,volumes,total,data,vendedor,mapa&&(h.totalprodutos==null||Number(h.totalprodutos)===0)?h.totalprodutos:total])).rows[0].versao;
 return {sucesso:true,numero:n,saidaCompat:id,versao,total,volumes,codigoVinculo,itens:lista.map(i=>({saidaItem:i.saidaItem,sequencia:i.sequencia,item:i.item,descricao:i.descricao,quantidade:i.quantidade,preco:i.preco,subtotal:i.centavos/100})).sort((a,b)=>a.sequencia-b.sequencia)};
}
async function trocarClienteNaTransacao(c,id,payload,{testeHistorico=false}={}){
 validarCampos(payload,['versao','favorecidoAtual','novoFavorecido']);
 const {h}=await carregarMutavel(c,id,payload.versao,{permitirHistorico:true,testeHistorico,trocarClienteExpedido:true});
 const atual=Number(payload.favorecidoAtual),novo=Number(payload.novoFavorecido);
 if(!Number.isSafeInteger(atual)||atual!==h.favorecido)throw new Error('Cliente atual divergente. Reabra o pedido.');
 if(!Number.isSafeInteger(novo)||novo<=0||novo>2147483647||novo===atual)throw new Error('Informe outro cliente válido.');
 if((await c.query('SELECT id FROM public.clientes WHERE id=$1 AND ativo=true FOR SHARE',[novo])).rowCount!==1)throw new Error('Cliente inválido ou inativo.');
 const versao=(await c.query('UPDATE '+H+' SET favorecido=$2,dtmodificacao='+VERSAO_NOVA+' WHERE numero_pedido=$1 RETURNING dtmodificacao::text AS versao',[h.numero_pedido,novo])).rows[0].versao;
 return {sucesso:true,numero:h.numero_pedido,saidaCompat:id,versao};
}
async function copiarNaTransacao(c,id,payload,{usarOrigemLeitura=process.env.PEDIDOS_V2_COPIA_LEITURA==='1'}={}){
 validarCampos(payload,['versao','carrada_codigo','data','requisicaoId']);
 const carrada=Number(payload.carrada_codigo);
 if(!Number.isSafeInteger(carrada)||carrada<1||carrada>2147483647)throw new Error('Informe a carrada de destino.');
 const requisicaoId=payload.requisicaoId;
 let hash=null;
 if(requisicaoId!==undefined){
  if(typeof requisicaoId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requisicaoId))throw new Error('Identificador de requisição inválido.');
  if(!Number.isSafeInteger(id)||id<=0||id>2147483647||typeof payload.versao!=='string'||!payload.versao)throw new Error('Identificador ou versão inválida.');
  hash=require('node:crypto').createHash('sha256').update(JSON.stringify(['copiar',id,payload.versao,carrada,payload.data??null])).digest('hex');
  const anterior=await c.query('SELECT saida_compat,requisicao_hash FROM '+H+' WHERE requisicao_id=$1::uuid',[requisicaoId]);
  if(anterior.rowCount){
   if(anterior.rowCount!==1||anterior.rows[0].requisicao_hash!==hash||!anterior.rows[0].saida_compat)throw new Error('Identificador de requisição já utilizado com outros dados.');
   return {pedido:{saidaCompat:anterior.rows[0].saida_compat},reutilizada:true,precosAtualizados:0,itensSemPrecoAtual:0};
  }
 }
 let origem;
 if(usarOrigemLeitura){
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  origem=await require('./pedidos-v2-leitura.service').consultarOrigemCopiaNaTransacao(c,id,{bloquear:true});
  if(!origem||origem.versaoCopia!==payload.versao)throw new Error('Origem da cópia indisponível ou desatualizada. Reabra o pedido.');
 }else origem=await carregarMutavel(c,id,payload.versao);
 const {h,itens}=origem;
 const data=payload.data??(await c.query("SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS data")).rows[0].data;
 const lista=[];
 let precosAtualizados=0;
 for(const item of itens){
  const r=await c.query('SELECT preco FROM public.produtos WHERE ativo=true AND item_legado=$1 FOR SHARE',[item.item]);
  if(r.rowCount!==1||r.rows[0].preco==null||!Number.isFinite(Number(r.rows[0].preco))||Number(r.rows[0].preco)<0)throw new Error('Produto sem preço ativo único.');
  if(Number(r.rows[0].preco)!==Number(item.preco))precosAtualizados++;
  lista.push({item:item.item,descricao:item.descricao,quantidade:Number(item.quantidade),preco:Number(r.rows[0].preco)});
 }
 const copia=await inserirNaTransacao(c,{data,favorecido:h.favorecido,vendedor:h.vendedor,obs:h.obs,volumes:0,carrada_codigo:carrada,itens:lista});
 if(hash)await c.query('UPDATE '+H+' SET requisicao_id=$2::uuid,requisicao_hash=$3 WHERE numero_pedido=$1',[copia.pedido.numero,requisicaoId,hash]);
 return {...copia,precosAtualizados,itensSemPrecoAtual:0,reutilizada:false};
}
async function particionarNaTransacao(c,id,payload){
 validarCampos(payload,['versao','codigoCarrada','itens','requisicaoId']);
 if(typeof payload.requisicaoId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payload.requisicaoId))throw new Error('Identificador de requisição obrigatório e inválido se não for UUID.');
 if(!Number.isSafeInteger(id)||id<=0||typeof payload.versao!=='string'||!payload.versao)throw new Error('Identidade ou versão inválida.');
 const carrada=Number(payload.codigoCarrada);
 if(!Number.isSafeInteger(carrada)||carrada<=0||carrada>2147483647)throw new Error('Carrada de destino inválida.');
 if(!Array.isArray(payload.itens)||!payload.itens.length)throw new Error('Informe os itens a dividir.');
 const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(['particionar',id,payload.versao,carrada,payload.itens])).digest('hex');
 const recibo=await c.query('SELECT requisicao_hash,requisicao_resultado FROM '+H+' WHERE requisicao_id=$1::uuid',[payload.requisicaoId]);
 if(recibo.rowCount){
  if(recibo.rowCount!==1||recibo.rows[0].requisicao_hash!==hash||!recibo.rows[0].requisicao_resultado?.pedidoOriginal||!recibo.rows[0].requisicao_resultado?.pedidoNovo)throw new Error('Identificador de requisição já utilizado com outros dados.');
  return {...recibo.rows[0].requisicao_resultado,reutilizada:true};
 }
 // Somente pedidos sem pagamentos, créditos, produção, expedição,
 // etiquetas ou valor embutido. Não transfere ou divide movimentações.
 const {h,itens}=await carregarMutavel(c,id,payload.versao,{permitirHistorico:true});
 const porId=new Map(itens.map(i=>[i.id_edicao,i])),selecionados=new Map();
 for(const i of payload.itens){
  validarCampos(i,['saidaItem','quantidade']);
  const chave=Number(i.saidaItem),q=Number(i.quantidade),orig=porId.get(chave);
  if(!orig||selecionados.has(chave)||!Number.isFinite(q)||q<=0||q>Number(orig.quantidade))throw new Error('Item ou quantidade de divisão inválida.');
  selecionados.set(chave,q);
 }
 const restante=[],novo=[];
 for(const i of itens){
  const q=selecionados.get(i.id_edicao)??0;
  const dados={item:i.item,descricao:i.descricao,preco:Number(i.preco)};
  const original=Number(i.quantidade);
  if(q>0)novo.push({...dados,quantidade:q});
  // Subtração decimal exata no banco, não em ponto flutuante.
  const saldo=(await c.query('SELECT $1::numeric-$2::numeric AS saldo',[String(original),String(q)])).rows[0].saldo;
  if(Number(saldo)>0)restante.push({...dados,saidaItem:i.id_edicao,quantidade:Number(saldo)});
 }
 if(!restante.length)throw new Error('O pedido original precisa manter ao menos um item.');
 const editado=await mutacaoDetalheNaTransacao(c,id,'editar',{versao:h.versao,volumes:0,itens:restante});
 const data=(await c.query("SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date::text AS data")).rows[0].data;
 const inserido=await inserirNaTransacao(c,{data,favorecido:h.favorecido,vendedor:h.vendedor,obs:h.obs,volumes:0,carrada_codigo:carrada,itens:novo});
 if(Math.round(editado.total*100)+Math.round(inserido.pedido.total*100)!==Math.round(Number(h.total)*100))throw new Error('A divisão alteraria o total por arredondamento. Ajuste as quantidades.');
 const detalhe=await require('./pedidos-v2-leitura.service').consultarDetalheNativoNaTransacao(c,inserido.pedido.saidaCompat);
 if(!detalhe)throw new Error('Novo pedido não confirmado.');
 const resultado={pedidoOriginal:editado.detalhe,pedidoNovo:detalhe,pagamentos:{totalOriginal:0,totalNovo:0},reutilizada:false};
 await c.query('UPDATE '+H+' SET requisicao_id=$2::uuid,requisicao_hash=$3,requisicao_resultado=$4::jsonb WHERE numero_pedido=$1',[inserido.pedido.numero,payload.requisicaoId,hash,JSON.stringify(resultado)]);
 return resultado;
}
async function particionar(id,payload,{testeReversao=false}={}){return transacao(c=>particionarNaTransacao(c,Number(id),payload),{testeReversao});}

async function cancelarNaTransacao(c,id,payload,{testeHistorico=false}={}){
 validarCampos(payload,['versao','motivo']);
 const motivo=String(payload.motivo??'').trim();
 if(!motivo||motivo.length>500)throw new Error('Informe o motivo do cancelamento (até 500 caracteres).');
 // Cancelamento altera somente a situação e os dados de cancelamento; não apaga dependências.
 const {h,link,mapa}=await carregarMutavel(c,id,payload.versao,{permitirHistorico:true,testeHistorico,permitirDependencias:true});
 const r=await c.query("UPDATE "+H+" SET situacao='C',datacancelamento=(now() AT TIME ZONE 'America/Sao_Paulo')::date,motivocancelamento=$2,dtmodificacao="+VERSAO_NOVA+" WHERE numero_pedido=$1 RETURNING dtmodificacao::text AS versao",[h.numero_pedido,motivo]);
 await c.query("UPDATE "+I+" SET situacao='C' WHERE numero_pedido=$1",[h.numero_pedido]);
 return {sucesso:true,numero:h.numero_pedido,saidaCompat:id,versao:r.rows[0].versao,codigoVinculo:link?.codigo??null,situacao:'C',historico:!!mapa};
}
async function editar(id,payload,{testeReversao=false}={}){return transacao(c=>editarNaTransacao(c,Number(id),payload),{testeReversao});}
async function copiar(id,payload,{testeReversao=false}={}){return transacao(c=>copiarNaTransacao(c,Number(id),payload),{testeReversao});}
async function cancelar(id,payload,{testeReversao=false}={}){return transacao(c=>cancelarNaTransacao(c,Number(id),payload),{testeReversao});}
// O DTO é montado antes do COMMIT: falha ao carregar a resposta reverte a mutação.
async function mutacaoDetalheNaTransacao(c,id,acao,payload,{testeHistorico=false}={}){
 let resultado;
 if(acao==='editar')resultado=await editarNaTransacao(c,id,payload,{testeHistorico});
 else if(acao==='copiar')resultado=await copiarNaTransacao(c,id,payload);
 else if(acao==='cancelar')resultado=await cancelarNaTransacao(c,id,payload,{testeHistorico});
 else if(acao==='trocar_cliente')resultado=await trocarClienteNaTransacao(c,id,payload,{testeHistorico});
 else throw new Error('Mutação inválida.');
 const saida=resultado.pedido?.saidaCompat??resultado.saidaCompat;
 const leitor=require('./pedidos-v2-leitura.service');
 const detalhe=(testeHistorico||(acao==='cancelar'&&resultado.historico))?await leitor.consultarDetalheHistoricoNaTransacao(c,saida,{permitirCancelado:acao==='cancelar'}):await leitor.consultarDetalheEditavelNaTransacao(c,saida);
 if(!detalhe)throw new Error('Não foi possível confirmar a mutação no PostgreSQL.');
 return {...resultado,detalhe};
}
async function mutarComDetalhe(id,acao,payload,{testeReversao=false}={}){
 return transacao(c=>mutacaoDetalheNaTransacao(c,Number(id),acao,payload),{testeReversao});
}
async function testarCicloMutacoes(payload,saidaHistorica){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  await assert.rejects(()=>carregarMutavel(c,saidaHistorica,'historico'),/histórico/);
  const original=await inserirNaTransacao(c,payload);
  const a=original.pedido, linha=a.itens[0];
  const editado=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'editar',{versao:a.versao,volumes:a.volumes+1,obs:'TESTE REVERSÍVEL',itens:[{saidaItem:linha.saidaItem,item:linha.item,descricao:linha.descricao,quantidade:linha.quantidade+1,preco:linha.preco},{item:linha.item,descricao:linha.descricao,quantidade:1,preco:linha.preco}]});
  assert.notEqual(editado.versao,a.versao);
  assert.equal(editado.itens[0].saidaItem,linha.saidaItem);
  assert.ok(editado.itens[1].saidaItem>linha.saidaItem);
  assert.equal(editado.codigoVinculo,original.carradaVinculada.codigoVinculo);
  const lido=await require('./pedidos-v2-leitura.service').consultarItensLegadoNaTransacao(c,a.saidaCompat);
  assert.deepEqual(lido.itens,editado.itens);
  assert.equal(Number(lido.carradas[0].qtde_volume),editado.volumes);
  const detalhe=editado.detalhe;
  assert.equal(detalhe.versao,editado.versao);
  assert.equal(detalhe.idMestre,a.saidaCompat);
  assert.equal(detalhe.numero,a.numeroFormatado);
  assert.equal(detalhe.cliente.favorecido,payload.favorecido);
  assert.equal(detalhe.vendedor.favorecido,payload.vendedor);
  assert.equal(detalhe.carradaAtual.codigo,payload.carrada_codigo);
  assert.equal(detalhe.total,editado.total);
  assert.equal(detalhe.saldoRestante,editado.total);
  assert.equal(detalhe.totalPago,0);
  assert.deepEqual(detalhe.itens,editado.itens);
  await assert.rejects(()=>editarNaTransacao(c,a.saidaCompat,{versao:a.versao,volumes:7}),/Versão desatualizada/);
  const removido=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'editar',{versao:editado.versao,itens:[{saidaItem:linha.saidaItem,item:linha.item,descricao:linha.descricao,quantidade:1,preco:linha.preco}]});
 assert.equal(removido.itens.length,1);
 assert.equal(removido.itens[0].saidaItem,linha.saidaItem);
 assert.equal((await c.query('SELECT count(*) AS total FROM erp_operacional.pedido_itens_excluidos_v2 WHERE saidaitem=$1',[editado.itens[1].saidaItem])).rows[0].total.toString(),'1');
  const outroCliente=(await c.query('SELECT id FROM public.clientes WHERE ativo=true AND id<>$1 ORDER BY id LIMIT 1',[payload.favorecido])).rows[0];
 assert.ok(outroCliente,'O teste exige outro cliente ativo');
 const troca=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'trocar_cliente',{versao:removido.versao,favorecidoAtual:payload.favorecido,novoFavorecido:outroCliente.id});
 assert.equal(troca.detalhe.cliente.favorecido,outroCliente.id);
 await assert.rejects(()=>trocarClienteNaTransacao(c,a.saidaCompat,{versao:removido.versao,favorecidoAtual:payload.favorecido,novoFavorecido:outroCliente.id}),/Versão desatualizada/);
 const linhaRateio={saidaItem:linha.saidaItem,item:linha.item,descricao:linha.descricao,quantidade:1,preco:12};
 const valorRateio={versao:1,produto:{id:1,itemLegado:linha.item,nome:'TESTE REVERSÍVEL'},valor:2,quantidadeTotal:1,acrescimoUnitario:2,totalDistribuido:2,diferenca:0,linhas:[{item:linha.item,quantidade:1,precoBase:10,precoAplicado:12,acrescimoUnitario:2}]};
 const embutido=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'editar',{versao:troca.versao,itens:[linhaRateio],valorEmbutido:valorRateio});
 assert.equal(embutido.detalhe.valorEmbutido.totalDistribuido,2);
 assert.equal(embutido.detalhe.total,12);
 await assert.rejects(()=>editarNaTransacao(c,a.saidaCompat,{versao:embutido.versao,itens:[linhaRateio],valorEmbutido:{...valorRateio,totalDistribuido:3}}),/não confere/);
 const semEmbutido=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'editar',{versao:embutido.versao,itens:[{...linhaRateio,preco:10}],valorEmbutido:null});
 assert.equal(semEmbutido.detalhe.valorEmbutido,null);
 assert.equal(semEmbutido.detalhe.total,10);
 const dadosCopia={versao:semEmbutido.versao,carrada_codigo:payload.carrada_codigo,data:payload.data,requisicaoId:require('node:crypto').randomUUID()};
  const copia=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'copiar',dadosCopia);
  const repetida=await mutacaoDetalheNaTransacao(c,a.saidaCompat,'copiar',dadosCopia);
  assert.equal(repetida.reutilizada,true);
  assert.equal(repetida.detalhe.idMestre,copia.detalhe.idMestre);
  await assert.rejects(()=>mutacaoDetalheNaTransacao(c,a.saidaCompat,'copiar',{...dadosCopia,versao:'outra'}),/já utilizado/);
  const b=copia.pedido;
  assert.notEqual(a.saidaCompat,b.saidaCompat);
  assert.equal(copia.detalhe.idMestre,b.saidaCompat);
  assert.equal(copia.detalhe.versao,b.versao);
  assert.equal(b.volumes,0);
  assert.equal(b.carrada_codigo,payload.carrada_codigo);
  assert.ok(b.itens.every(i=>!editado.itens.some(j=>i.saidaItem===j.saidaItem)));
  const preco=(await c.query('SELECT preco FROM public.produtos WHERE ativo AND item_legado=$1',[linha.item])).rows[0].preco;
  assert.ok(b.itens.every(i=>i.preco===Number(preco)));
  const cancelado=await mutacaoDetalheNaTransacao(c,b.saidaCompat,'cancelar',{versao:b.versao,motivo:'TESTE REVERSÍVEL'});
  assert.equal(cancelado.codigoVinculo,copia.carradaVinculada.codigoVinculo);
  assert.equal(cancelado.detalhe.situacao,'C');
  assert.equal(cancelado.detalhe.motivoCancelamento,'TESTE REVERSÍVEL');
  const estado=await c.query('SELECT situacao,motivocancelamento FROM '+H+' WHERE numero_pedido=$1',[b.numero]);
  assert.deepEqual(estado.rows,[{situacao:'C',motivocancelamento:'TESTE REVERSÍVEL'}]);
  assert.ok((await c.query('SELECT situacao FROM '+I+' WHERE numero_pedido=$1',[b.numero])).rows.every(i=>i.situacao==='C'));
  await assert.rejects(()=>editarNaTransacao(c,b.saidaCompat,{versao:cancelado.versao,volumes:1}),/cancelado/);
  assert.equal((await c.query('SELECT situacao FROM '+H+' WHERE numero_pedido=$1',[a.numero])).rows[0].situacao,'N');
  return {edicao:true,remocao:true,trocaCliente:true,valorEmbutido:true,copia:true,cancelamento:true,versaoProtegida:true,historicoProtegido:true,vinculoPreservado:true,precoAtual:true,detalheNativo:true,detalheAtomico:true,copiaIdempotente:true,ids:[a.saidaCompat,b.saidaCompat],numeros:[a.numero,b.numero],itens:[...editado.itens,...b.itens].map(i=>i.saidaItem),vinculos:[editado.codigoVinculo,cancelado.codigoVinculo]};
 },{testeReversao:true});
 const v=await pool.query('SELECT (SELECT count(*) FROM '+H+' WHERE saida_compat=ANY($1::integer[])) AS pedidos,(SELECT count(*) FROM '+I+' WHERE saidaitem_compat=ANY($2::integer[])) AS itens,(SELECT count(*) FROM erp_operacional.carradas_pedidos_v2 WHERE codigo=ANY($3::integer[])) AS vinculos',[r.ids,r.itens,r.vinculos]);
 assert.ok(Object.values(v.rows[0]).every(x=>Number(x)===0),'Teste deixou registros persistentes');
 const arquivo=(await pool.query("SELECT to_regclass('erp_operacional.pedido_itens_excluidos_v2') AS tabela")).rows[0].tabela;
 if(arquivo)assert.equal(Number((await pool.query('SELECT count(*) AS n FROM erp_operacional.pedido_itens_excluidos_v2 WHERE saidaitem=ANY($1::int[])',[r.itens])).rows[0].n),0);
 return {...r,semPersistencia:true};
}

// Teste interno antes da liberação: somente pedido sem movimentação,
// com edição e troca de cliente inteiramente revertidas. Nenhuma flag pública
// é alterada durante o teste e nenhum identificador pessoal é registrado.
async function testarCicloHistorico(){
 const assert=require('node:assert/strict');
 const leitor=require('./pedidos-v2-leitura.service');
 const candidatos=await pool.query(`SELECT DISTINCT m.saida_origem
 FROM erp_operacional.pedidos_v2 h JOIN erp_operacional.mapa_numero_pedido m USING(numero_pedido)
 JOIN erp_operacional.carradas_pedidos_v2 v USING(numero_pedido)
 JOIN erp_operacional.carradas_v2 c ON c.codigo=v.codigo_carrada
 WHERE c.data::date BETWEEN current_date-7 AND current_date+1
 AND h.tipopadrao=1 AND h.situacao='N' AND h.datacancelamento IS NULL AND h.dataentregue IS NULL AND h.dataentrega IS NULL
 AND COALESCE(trim(h.campo01),'')='' AND COALESCE(h.totalpgtos,0)=0
 AND NOT EXISTS(SELECT 1 FROM erp_operacional.pagamentos_v2 p WHERE p.numero_pedido=h.numero_pedido)
 AND NOT EXISTS(SELECT 1 FROM public.carradas_pedidos_fases f WHERE f.saida=m.saida_origem OR trim(f.numero_pedido) IN(trim(h.numero),h.numero_pedido::text))
 ORDER BY m.saida_origem DESC LIMIT 20`);
 for(const candidato of candidatos.rows){
  const id=candidato.saida_origem;
  const cliente=await pool.connect();
  let antes;
  try{await cliente.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');antes=await leitor.consultarDetalheHistoricoNaTransacao(cliente,id);await cliente.query('COMMIT');}
  catch(e){await cliente.query('ROLLBACK').catch(()=>{});throw e;}finally{cliente.release();}
  if(!antes||antes.valorEmbutido||!antes.itens.length)continue;
  let r;
  try{
   r=await transacao(async c=>{
    // A elegibilidade completa é confirmada antes de qualquer alteração.
    const {h}=await carregarMutavel(c,id,antes.versao,{permitirHistorico:true,testeHistorico:true});
    const linhas=antes.itens.map(({saidaItem,item,descricao,quantidade,preco})=>({saidaItem,item,descricao,quantidade,preco}));
    const editado=await mutacaoDetalheNaTransacao(c,id,'editar',{versao:h.versao,itens:linhas,obs:'TESTE REVERSÍVEL'},{testeHistorico:true});
    assert.equal(editado.detalhe.idMestre,id);
    assert.equal(editado.detalhe.empresa,antes.empresa);
    assert.equal(editado.detalhe.pdv,antes.pdv);
    assert.deepEqual(editado.detalhe.itens.map(i=>i.saidaItem),antes.itens.map(i=>i.saidaItem));
    assert.equal(editado.detalhe.total,antes.total);
    const outro=await c.query('SELECT id FROM public.clientes WHERE ativo AND id<>$1 ORDER BY id LIMIT 1',[h.favorecido]);
    assert.equal(outro.rowCount,1);
    const trocado=await mutacaoDetalheNaTransacao(c,id,'trocar_cliente',{versao:editado.versao,favorecidoAtual:h.favorecido,novoFavorecido:outro.rows[0].id},{testeHistorico:true});
    assert.equal(trocado.detalhe.cliente.favorecido,outro.rows[0].id);
    await assert.rejects(()=>editarNaTransacao(c,id,{versao:h.versao,obs:'NÃO'},{testeHistorico:true}),/Versão desatualizada/);
    const ampliado=await mutacaoDetalheNaTransacao(c,id,'editar',{versao:trocado.versao,itens:[...linhas,{item:linhas[0].item,descricao:linhas[0].descricao,quantidade:1,preco:1}]},{testeHistorico:true});
    assert.equal(ampliado.detalhe.itens.length,linhas.length+1);
    const removido=await mutacaoDetalheNaTransacao(c,id,'editar',{versao:ampliado.versao,itens:linhas},{testeHistorico:true});
    assert.equal(removido.detalhe.total,antes.total);
    assert.deepEqual(removido.detalhe.itens.map(i=>i.saidaItem),antes.itens.map(i=>i.saidaItem));
    const cancelado=await mutacaoDetalheNaTransacao(c,id,'cancelar',{versao:removido.versao,motivo:'TESTE REVERSÍVEL'},{testeHistorico:true});
    assert.equal(cancelado.detalhe.situacao,'C');assert.equal(cancelado.detalhe.idMestre,id);
    assert.equal(cancelado.detalhe.motivoCancelamento,'TESTE REVERSÍVEL');
    assert.equal(cancelado.detalhe.numero,antes.numero);
    assert.deepEqual(cancelado.detalhe.itens.map(i=>i.saidaItem),antes.itens.map(i=>i.saidaItem));
    assert.equal((await c.query('SELECT count(*) AS n FROM '+I+" WHERE numero_pedido=$1 AND situacao<>'C'",[h.numero_pedido])).rows[0].n.toString(),'0');
    await assert.rejects(()=>cancelarNaTransacao(c,id,{versao:cancelado.versao,motivo:'NOVO'},{testeHistorico:true}),/cancelado/);
    return {edicao:true,trocaCliente:true,inclusaoItem:true,remocaoItem:true,cancelamento:true,identidadePreservada:true,versaoProtegida:true};
   },{testeReversao:true});
  }catch(e){
   // Candidato com dados de produção, identificação ou totais não elegíveis
   // continua bloqueado; erro de SQL, assert ou falha inesperada não é omitido.
   if(/dependências|Vínculo histórico divergente|Vínculo de carrada em revisão|Itens com movimentação|Totais históricos|Pedido cancelado, entregue ou com movimentação/.test(e.message))continue;
   throw e;
  }
  const verif=await pool.connect();
  try{await verif.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.deepEqual(await leitor.consultarDetalheHistoricoNaTransacao(verif,id),antes);await verif.query('COMMIT');}
  catch(e){await verif.query('ROLLBACK').catch(()=>{});throw e;}finally{verif.release();}
  return {...r,semPersistencia:true};
 }
 return {semCandidatoSeguro:true,semPersistencia:true};
}

// Testa as etapas comerciais e de progresso na mesma transação de
// PostgreSQL, com pedido sintético e sem executar notificações.
async function testarCicloOperacional(payload){
 const assert=require('node:assert/strict');
 const volumes=require('../legado/carradas-progresso/volumes-v2.service');
 const expedicao=require('../legado/carradas-progresso/expedicao-v2.service');
 const r=await transacao(async c=>{
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  const a=await inserirNaTransacao(c,{...payload,volumes:0,itens:[{...payload.itens[0],quantidade:4}]});
  const pedido=a.pedido;
  const divisao={versao:pedido.versao,codigoCarrada:payload.carrada_codigo,itens:[{saidaItem:pedido.itens[0].saidaItem,quantidade:1}],requisicaoId:require('node:crypto').randomUUID()};
  const separado=await particionarNaTransacao(c,pedido.saidaCompat,divisao);
  const replay=await particionarNaTransacao(c,pedido.saidaCompat,divisao);
  assert.equal(replay.reutilizada,true);assert.equal(replay.pedidoNovo.idMestre,separado.pedidoNovo.idMestre);
  assert.equal(separado.pedidoOriginal.total+separado.pedidoNovo.total,pedido.total);
  await assert.rejects(()=>particionarNaTransacao(c,pedido.saidaCompat,{...divisao,itens:[{saidaItem:pedido.itens[0].saidaItem,quantidade:2}]}),/já utilizado/);
  await c.query('LOCK TABLE public.carradas_pedidos_fases,public.carradas_pedidos_etiquetas_volumes IN SHARE ROW EXCLUSIVE MODE');
  const d=separado.pedidoOriginal;
  const identidade={codigoCarrada:payload.carrada_codigo,numeroPedido:d.numero,saida:d.idMestre,empresa:d.empresa,pdv:d.pdv,versao:d.versao};
  const auto=await volumes.salvarNaTransacao(c,{...identidade,automatico:true,concluido:false});
  assert.ok(Number.isSafeInteger(auto.quantidade));assert.equal(auto.concluido,false);
  const conf=await volumes.salvarNaTransacao(c,{...identidade,versao:auto.versao,quantidade:auto.quantidade,concluido:true});
  assert.equal(conf.confirmacaoNova,true);
  const repetida=await volumes.salvarNaTransacao(c,{...identidade,versao:conf.versao,quantidade:auto.quantidade,concluido:true});
  assert.equal(repetida.alterado,false);assert.equal(repetida.confirmacaoNova,false);
  const exp=await expedicao.salvarNaTransacao(c,{...identidade,versao:conf.versao,dataAnterior:'',dataExpedicao:'26/12/2026'});
  assert.equal(exp.alterado,true);assert.equal(exp.dataExpedicao,'26/12/2026');
  const expReplay=await expedicao.salvarNaTransacao(c,{...identidade,versao:exp.versao,dataAnterior:exp.dataExpedicao,dataExpedicao:exp.dataExpedicao});
  assert.equal(expReplay.alterado,false);
  const volExpedido=await volumes.salvarNaTransacao(c,{...identidade,versao:exp.versao,quantidade:2,concluido:false});
  assert.equal(volExpedido.alterado,true);assert.equal(volExpedido.quantidade,2);
  const aposVolumes=await c.query('SELECT campo01 FROM '+H+' WHERE saida_compat=$1',[d.idMestre]);
  assert.equal(aposVolumes.rows[0].campo01,exp.dataExpedicao);
  const leitor=require('./pedidos-v2-leitura.service');
  const antesEdicao=await leitor.consultarDetalheNativoNaTransacao(c,d.idMestre);
  const linhaExpedida=antesEdicao.itens[0];
  const edicaoExpedida=await mutacaoDetalheNaTransacao(c,d.idMestre,'editar',{
   versao:antesEdicao.versao,obs:'EDIÇÃO REVERSÍVEL APÓS EXPEDIÇÃO',itens:[{saidaItem:linhaExpedida.saidaItem,item:linhaExpedida.item,descricao:linhaExpedida.descricao,quantidade:linhaExpedida.quantidade+1,preco:linhaExpedida.preco+1}]
  });
  assert.equal(edicaoExpedida.detalhe.dataExpedicao,exp.dataExpedicao);
  assert.equal(edicaoExpedida.detalhe.itens[0].quantidade,linhaExpedida.quantidade+1);
  assert.equal(edicaoExpedida.detalhe.itens[0].preco,linhaExpedida.preco+1);
  assert.equal(edicaoExpedida.detalhe.carradaAtual.codigo,antesEdicao.carradaAtual.codigo);
  await assert.rejects(()=>editarNaTransacao(c,d.idMestre,{versao:antesEdicao.versao,obs:'VERSÃO ANTIGA'}),/Versão desatualizada/);
  const origem=await leitor.consultarOrigemCopiaNaTransacao(c,d.idMestre);
  assert.ok(origem?.versaoCopia);
  const pedidoCopia={versao:origem.versaoCopia,carrada_codigo:payload.carrada_codigo,data:payload.data,requisicaoId:require('node:crypto').randomUUID()};
  const copia=await copiarNaTransacao(c,d.idMestre,pedidoCopia,{usarOrigemLeitura:true});
  const copiaReplay=await copiarNaTransacao(c,d.idMestre,pedidoCopia,{usarOrigemLeitura:true});
  assert.equal(copiaReplay.reutilizada,true);assert.equal(copiaReplay.pedido.saidaCompat,copia.pedido.saidaCompat);
  const detalheCopia=await leitor.consultarDetalheNativoNaTransacao(c,copia.pedido.saidaCompat);
  assert.equal(detalheCopia.totalPago,0);assert.ok(!detalheCopia.dataExpedicao);assert.equal(detalheCopia.volumes,0);
  assert.equal((await leitor.consultarOrigemCopiaNaTransacao(c,d.idMestre)).versaoCopia,origem.versaoCopia);
  return {particao:true,particaoIdempotente:true,automatico:true,confirmacaoVolumes:true,semAvisoDuplicado:true,expedicao:true,expedicaoIdempotente:true,copia:true,copiaIdempotente:true,ids:[d.idMestre,separado.pedidoNovo.idMestre,copia.pedido.saidaCompat],numeros:[pedido.numero,Number(separado.pedidoNovo.numero),copia.pedido.numero],chaves:[divisao.requisicaoId,pedidoCopia.requisicaoId]};
 },{testeReversao:true});
 const v=await pool.query('SELECT (SELECT count(*) FROM '+H+' WHERE saida_compat=ANY($1::int[]) OR requisicao_id=ANY($3::uuid[])) AS pedidos,(SELECT count(*) FROM '+I+' WHERE numero_pedido=ANY($2::int[])) AS itens,(SELECT count(*) FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido=ANY($2::int[])) AS vinculos,(SELECT count(*) FROM public.carradas_pedidos_fases WHERE saida=ANY($1::int[])) AS fases',[r.ids,r.numeros,r.chaves]);
 assert.ok(Object.values(v.rows[0]).every(x=>Number(x)===0),'Teste operacional deixou resíduos');
 return {particao:r.particao,particaoIdempotente:r.particaoIdempotente,automatico:r.automatico,confirmacaoVolumes:r.confirmacaoVolumes,semAvisoDuplicado:r.semAvisoDuplicado,expedicao:r.expedicao,expedicaoIdempotente:r.expedicaoIdempotente,copia:r.copia,copiaIdempotente:r.copiaIdempotente,semPersistencia:true};
}
module.exports={inserir,inserirComRequisicao,consultarInsercao,testarCicloInsercaoIdempotente,moverCarrada,editar,copiar,cancelar,mutarComDetalhe,prepararSequenciaVinculos,testarCicloCarradas,testarCicloMutacoes,testarCicloHistorico,particionar,testarCicloOperacional};
