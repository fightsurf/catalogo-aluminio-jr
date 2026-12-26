'use strict';
const pool=require('../../../db/connection');
const crypto=require('node:crypto');
const OPERACOES='erp_operacional.pagamentos_v2_operacoes';
const ORIGEM='fbw_9d6c6c740c584d28';
function validar(p){
 const numero=Number(p.numero_pedido),valor=Number(p.valor),condicao=String(p.condicao||'').trim().toUpperCase();
 if(!Number.isSafeInteger(numero)||numero===0||numero<-2147483648||numero>2147483647||!Number.isFinite(valor)||valor<=0||!Number.isSafeInteger(Math.round(valor*100))||Math.abs(valor*100-Math.round(valor*100))>0.000001||!['C','V'].includes(condicao))throw new Error('Dados de pagamento inválidos.');
 const data=condicao==='C'?p.dataVencimento:p.dataPgto;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(data||'')))throw new Error('Data de pagamento ou vencimento inválida.');
 if(p.prestacaoId!=null||p.prestacao_id!=null||p.adicionarPrestacao||p.adicionar_prestacao)throw new Error('Vínculo com prestação ainda não integrado.');
 return {numero,valor:valor.toFixed(2),condicao,data,observacao:String(p.observacao||''),titular:String(p.titularCheque||''),cheque:String(p.numeroCheque||'')};
}
// Uma sequência nativa não reutiliza códigos após DELETE, ROLLBACK ou reinício.
async function limiteCodigo(c){
 const r=await c.query(`SELECT GREATEST(26698::bigint,
  (SELECT max(codigo) FROM erp_operacional.pagamentos_v2),
  (SELECT max("CODIGO") FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO"),
  (SELECT max(origem_pagamento_codigo) FROM public.prestacao_pagamentos),
  (SELECT max(origem_pagamento_codigo) FROM public.prestacao_pagamento_origens),
  (SELECT max(CASE WHEN origem_id ~ '^[0-9]{1,10}$' THEN origem_id::bigint END) FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO')) AS limite`);
 return Number(r.rows[0].limite);
}
async function prepararSequencia(){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
  const existe=await c.query("SELECT to_regclass('erp_operacional.pagamentos_v2_codigo_seq') IS NOT NULL AS existe");
  if(!existe.rows[0].existe){
   const limite=await limiteCodigo(c);
   if(!Number.isSafeInteger(limite)||limite>=2147483647)throw new Error('Limite de códigos de pagamentos inválido ou esgotado.');
   await c.query('CREATE SEQUENCE erp_operacional.pagamentos_v2_codigo_seq AS integer START WITH '+(limite+1)+' NO CYCLE');
  }
  const coluna=await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema='erp_operacional' AND table_name='pagamentos_v2' AND column_name='versao_operacao'");
  if(!coluna.rowCount)await c.query('ALTER TABLE erp_operacional.pagamentos_v2 ADD COLUMN IF NOT EXISTS versao_operacao uuid');
  await c.query(`CREATE TABLE IF NOT EXISTS ${OPERACOES} (
    requisicao_id uuid PRIMARY KEY, hash text NOT NULL, acao text NOT NULL CHECK (acao IN ('incluir','editar','excluir','distribuir','baixa_credito')),
    codigo integer, numero_pedido integer, recibo jsonb NOT NULL, criado_em timestamptz NOT NULL DEFAULT NOW()
  )`);
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserirNaTransacao(c,payload){
 const d=validar(payload);
 const pedido=await c.query("SELECT favorecido FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1 AND trim(coalesce(situacao,''))<>'C' FOR UPDATE",[d.numero]);
 if(pedido.rowCount!==1)throw new Error('Pedido inexistente ou cancelado.');
 await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const limite=await limiteCodigo(c);
 const codigo=Number((await c.query("SELECT nextval('erp_operacional.pagamentos_v2_codigo_seq') AS codigo")).rows[0].codigo);
 if(!Number.isSafeInteger(codigo)||codigo<=limite||codigo>2147483647)throw new Error('Sequência de pagamentos atrás dos códigos existentes ou esgotada; revisão necessária.');
 const resultado=await c.query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[codigo,d.numero,pedido.rows[0].favorecido,d.condicao,d.condicao==='C'?d.data:null,d.condicao==='C'?'N':'S',d.condicao==='V'?d.data:null,d.valor,d.titular,d.observacao,d.cheque,'direto']);
 return resultado.rows[0];
}
async function alterarNaTransacao(c,codigo,payload,{excluir=false}={}){
 const id=Number(codigo),numero=Number(payload.numero_pedido);
 if(!Number.isInteger(id)||id<=0||!Number.isInteger(numero)||numero===0)throw new Error('Identificação inválida.');
 const d=excluir?null:validar(payload);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const anterior=await c.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 AND numero_pedido=$2 FOR UPDATE',[id,numero]);
 if(anterior.rowCount!==1)throw new Error('Pagamento não encontrado no pedido.');
 // Por enquanto somente registros novos, sem dependências históricas ou cheques.
 const p=anterior.rows[0];
 if(p.condicao!=='V'||(!excluir&&d.condicao!=='V'))throw new Error('Alteração de cheque ainda não integrada.');
 if(p.pago!=='S'||p.classificacao!=='direto')throw new Error('Pagamento fora do fluxo direto à vista.');
 const bloqueio=await c.query(`SELECT EXISTS(SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id::text=($1::bigint)::text UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=$1::bigint) AS bloqueado`,[id]);
 if(bloqueio.rows[0].bloqueado)throw new Error('Pagamento histórico ou vinculado: alteração bloqueada até integração completa.');
 const resultado=excluir?await c.query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 RETURNING *',[id]):await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_pgto=$3,observacao=$4 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao]);
 return resultado.rows[0];
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();let erroConexao;
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  await c.query("SET LOCAL statement_timeout = '30s'");
  const pagamento=await operacao(c);
  await c.query(testeReversao?'ROLLBACK':'COMMIT');
  return {testeReversao,pagamento};
 }catch(e){
  try{await c.query('ROLLBACK');}catch(rollbackError){e.pagamentoNaoGravado=false;erroConexao=rollbackError;throw e;}
  throw e;
 }finally{c.release(erroConexao);}
}
async function inserir(payload,opcoes={}){
 return transacao(c=>inserirNaTransacao(c,payload),opcoes);
}
async function alterar(codigo,payload,{excluir=false,testeReversao=false}={}){
 return transacao(c=>alterarNaTransacao(c,codigo,payload,{excluir}),{testeReversao});
}
// API nativa: a chave técnica é empresa/saída/PDV, não o número comercial.
// O diário de operações conserva o recibo mesmo após excluir um pagamento.
function erroDireto(mensagem,status=400,code='REQUISICAO_NAO_GRAVADA'){
 return Object.assign(new Error(mensagem),{status,statusCode:status,code,pagamentoNaoGravado:code==='REQUISICAO_NAO_GRAVADA'});
}
function inteiroExato(v,campo,{positivo=false}={}){
 if(!['number','string'].includes(typeof v)||String(v).trim()===''||!/^[-]?\d+$/.test(String(v)))throw erroDireto('Campo inválido: '+campo);
 const n=Number(v);
 if(!Number.isSafeInteger(n)||n<-2147483648||n>2147483647||(positivo&&n<=0))throw erroDireto('Campo inválido: '+campo);
 return n;
}
function centavosExatos(v){
 if(!['number','string'].includes(typeof v))throw erroDireto('Valor inválido.');
 const texto=String(v).trim().replace(',','.');
 if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(texto))throw erroDireto('Valor inválido: informe reais e até dois centavos, sem separador de milhar.');
 const [reais,cent='']=texto.split('.'),n=Number(reais)*100+Number(cent.padEnd(2,'0'));
 if(!Number.isSafeInteger(n)||n<=0)throw erroDireto('Valor inválido.');
 return n;
}
function centavosBanco(v){
 const n=Number(v);
 if(v==null||!Number.isFinite(n)||!Number.isSafeInteger(Math.round(n*100))||Math.abs(n*100-Math.round(n*100))>0.0001)throw erroDireto('Valor histórico requer revisão.',409);
 return Math.round(n*100);
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function normalizarDireto(acao,codigo,p){
 if(!p||typeof p!=='object'||Array.isArray(p)||!['incluir','editar','excluir'].includes(acao))throw erroDireto('Operação inválida.');
 const aceitos=new Set(['empresa','saida','pdv','condicao','valor','dataPgto','observacao','requisicaoId','versaoOperacao','autorizarExcedente','prestacaoId','prestacao_id','adicionarPrestacao','adicionar_prestacao']);
 if(Object.keys(p).some(k=>!aceitos.has(k)))throw erroDireto('Campos não integrados para pagamento direto.');
 if(p.prestacaoId!=null||p.prestacao_id!=null||p.adicionarPrestacao||p.adicionar_prestacao)throw erroDireto('Vínculo com prestação ainda não integrado.',409);
 if(!uuid.test(p.requisicaoId||''))throw erroDireto('Identificador de requisição UUID obrigatório.');
 const empresa=inteiroExato(p.empresa??-1,'empresa'),saida=inteiroExato(p.saida,'saída',{positivo:true}),pdv=inteiroExato(p.pdv??0,'PDV');
 const d={acao,empresa,saida,pdv,codigo:acao==='incluir'?null:inteiroExato(codigo,'código',{positivo:true})};
 if(acao!=='incluir'){
  if(!uuid.test(p.versaoOperacao||''))throw erroDireto('Releia o pagamento antes de alterar: versão obrigatória.',409);
  d.versaoOperacao=p.versaoOperacao.toLowerCase();
 }
 if(acao!=='excluir'){
  if(p.condicao!=='V')throw erroDireto('Somente pagamento direto à vista está integrado nesta etapa.',409);
  const data=String(p.dataPgto??'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(data)||!Number.isFinite(Date.parse(data+'T00:00:00Z'))||new Date(data+'T00:00:00Z').toISOString().slice(0,10)!==data)throw erroDireto('Data de pagamento inválida.');
  const obs=String(p.observacao??'');
  if(obs.length>4000)throw erroDireto('Observação muito extensa.');
  Object.assign(d,{condicao:'V',centavos:centavosExatos(p.valor),dataPgto:data,observacao:obs,autorizarExcedente:p.autorizarExcedente===true});
 }
 const hash=crypto.createHash('sha256').update(JSON.stringify(['pagamento-direto-v1',d])).digest('hex');
 return {d,id:p.requisicaoId.toLowerCase(),hash};
}
async function resolverPedido(c,d){
 const ref=await c.query(`SELECT numero_pedido FROM erp_operacional.mapa_numero_pedido WHERE empresa_origem=$1 AND saida_origem=$2 AND pdv_origem=$3
 UNION ALL SELECT h.numero_pedido FROM erp_operacional.pedidos_v2 h WHERE $1=-1 AND $3=0 AND h.saida_compat=$2 AND NOT EXISTS(SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido)`,[d.empresa,d.saida,d.pdv]);
 if(ref.rowCount!==1)throw erroDireto('Pedido inexistente ou referência ambígua. Não é possível gravar.',409);
 const r=await c.query('SELECT numero_pedido,numero,favorecido,total,situacao FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1 FOR UPDATE',[ref.rows[0].numero_pedido]);
 if(r.rowCount!==1||r.rows[0].situacao!=='N'||!Number.isSafeInteger(r.rows[0].favorecido)||r.rows[0].favorecido<=0)throw erroDireto('Pedido cancelado, inválido ou em situação não integrada.',409);
 const h=r.rows[0],m=await c.query('SELECT count(*)::int AS n FROM erp_operacional.mapa_numero_pedido WHERE numero_pedido=$1',[h.numero_pedido]);
 if(m.rows[0].n>1)throw erroDireto('Pedido com múltiplas referências históricas.',409);
 return h;
}
const assinatura=lista=>lista.map(p=>JSON.stringify([Number(p.codigo),centavosBanco(p.valor),String(p.pago??'').trim(),String(p.condicao??'').trim()])).sort().join('|');
async function detalheNaTransacao(c,d,numeroPedido=d.numeroPedido){
 const preparar=require('../legado/postgres-leitura/query').prepare;
 const tx={query:async(sql,params)=>{const x=preparar(sql,params,ORIGEM,{v2:true,vendedores:true});return (await c.query(x.text,x.values)).rows;}};
 const detalhe=await require('../legado/postgres-leitura/pagamentos.service').buscarDetalhePedidoComPagamentos(d,tx);
 if(detalhe&&numeroPedido!=null){
  const carradas=await c.query('SELECT DISTINCT codigo_carrada FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido=$1',[numeroPedido]);
  if(carradas.rowCount===1)detalhe.pedido.carradaAtual={codigo:carradas.rows[0].codigo_carrada};
 }
 return detalhe;
}
async function conferirSaldo(c,d,h,{permitirBaixa=false}={}){
 const ativos=await c.query(`SELECT p.*,a.revisao_cliente FROM erp_operacional.pagamentos_v2 p
 LEFT JOIN erp_operacional.auditoria_vinculos_financeiros_v2 a ON a.codigo=p.codigo WHERE p.numero_pedido=$1 ORDER BY p.codigo`,[h.numero_pedido]);
 if(ativos.rows.some(p=>p.cliente_id!==h.favorecido||p.classificacao==='revisar'||(p.revisao_cliente&&p.revisao_cliente!=='cliente_coincidente')))throw erroDireto('Pedido possui divergência financeira em revisão.',409);
 const detalhe=await detalheNaTransacao(c,d,h.numero_pedido);
 if(!detalhe?.pedido||Number(detalhe.pedido.favorecido)!==h.favorecido||centavosBanco(detalhe.pedido.total)!==centavosBanco(h.total)||assinatura(detalhe.pagamentos)!==assinatura(ativos.rows)||new Set(detalhe.pagamentos.map(p=>p.codigo)).size!==detalhe.pagamentos.length)throw erroDireto('Saldo projetado diverge do financeiro PostgreSQL. Consulte antes de gravar.',409);
 const baixa=await c.query(`SELECT 1 FROM public.cliente_credito_lancamentos WHERE tipo='BAIXA_PARA_CREDITO' AND cancelado_em IS NULL AND origem_empresa=$1 AND origem_saida=$2 AND origem_pdv=$3 LIMIT 1`,[d.empresa,d.saida,d.pdv]);
 if(baixa.rowCount&&!permitirBaixa)throw erroDireto('Pedido baixado para crédito. Integração financeira pendente.',409);
 const total=centavosBanco(h.total),lancado=ativos.rows.reduce((n,p)=>n+centavosBanco(p.valor),0);
 if(!Number.isSafeInteger(lancado)||!Number.isSafeInteger(total-lancado))throw erroDireto('Saldo fora do limite seguro.',409);
 return {total,lancado,ativos:ativos.rows,detalhe};
}
async function guardarRecibo(c,id,hash,recibo){
 await c.query('INSERT INTO '+OPERACOES+'(requisicao_id,hash,acao,codigo,numero_pedido,recibo) VALUES($1::uuid,$2,$3,$4,$5,$6::jsonb)',[id,hash,recibo.acao,recibo.codigo,recibo.numeroPedido,JSON.stringify(recibo)]);
}
async function operarDiretoNaTransacao(c,acao,codigo,payload){
 const {d,id,hash}=normalizarDireto(acao,codigo,payload);
 const anterior=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1::uuid',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador de requisição já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  const recibo=anterior.rows[0].recibo;
  return {recibo,reutilizada:true,detalhe:await detalheNaTransacao(c,recibo)};
 }
 // Serializa com os demais fluxos financeiros e mutações do pedido.
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const h=await resolverPedido(c,d);
 const saldo=await conferirSaldo(c,d,h);
 const operacao={numero_pedido:h.numero_pedido,valor:d.centavos==null?undefined:(d.centavos/100).toFixed(2),condicao:'V',dataPgto:d.dataPgto,observacao:d.observacao};
 let existente=null;
 if(acao!=='incluir'){
  existente=saldo.ativos.find(p=>p.codigo===d.codigo);
  if(!existente||existente.versao_operacao!==d.versaoOperacao)throw erroDireto('Pagamento histórico, inexistente ou versão desatualizada; releia o pedido.',409);
 }
 const proximo=saldo.lancado-(existente?centavosBanco(existente.valor):0)+(d.centavos??0);
 // O sistema histórico permitia excedente com aviso. Agora exige confirmação
 // explícita somente quando a operação aumenta o saldo credor.
 if(acao!=='excluir'&&proximo>saldo.total&&proximo>saldo.lancado&&!d.autorizarExcedente)throw erroDireto('Valor supera o saldo do pedido. Confirme o excedente antes de gravar.',409);
 let pagamento;
 try{
  if(acao==='incluir'){
   pagamento=await inserirNaTransacao(c,operacao);
   await c.query('UPDATE erp_operacional.pagamentos_v2 SET versao_operacao=$2::uuid WHERE codigo=$1',[pagamento.codigo,crypto.randomUUID()]);
  }else{
   pagamento=await alterarNaTransacao(c,d.codigo,operacao,{excluir:acao==='excluir'});
   if(acao==='editar')await c.query('UPDATE erp_operacional.pagamentos_v2 SET versao_operacao=$2::uuid WHERE codigo=$1',[pagamento.codigo,crypto.randomUUID()]);
  }
 }catch(e){if(!e.code&&/Pagamento histórico ou vinculado|Alteração de cheque|fora do fluxo/.test(e.message))throw erroDireto(e.message,409);throw e;}
 const confirmado=await conferirSaldo(c,d,h);
 if(confirmado.lancado!==proximo)throw new Error('Saldo após operação não corresponde ao valor esperado.');
 const recibo={requisicaoId:id,acao,codigo:pagamento.codigo,numeroPedido:h.numero_pedido,empresa:d.empresa,saida:d.saida,pdv:d.pdv};
 await guardarRecibo(c,id,hash,recibo);
 return {recibo,reutilizada:false,detalhe:confirmado.detalhe};
}
async function operarDireto(acao,codigo,payload,opcoes={}){
 const r=await transacao(c=>operarDiretoNaTransacao(c,acao,codigo,payload),opcoes);
 return r.pagamento;
}
// Baixa para crédito: saldo confirmado e lançamento no mesmo commit do recibo.
function normalizarBaixa(p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['empresa','saida','pdv','observacao','saldoEsperado','requisicaoId'].includes(k)))throw erroDireto('Campos inválidos para baixa.');
 if(!uuid.test(p.requisicaoId||''))throw erroDireto('Identificador de requisição UUID obrigatório.');
 const d={empresa:inteiroExato(p.empresa??-1,'empresa'),saida:inteiroExato(p.saida,'saída',{positivo:true}),pdv:inteiroExato(p.pdv??0,'PDV'),saldoEsperado:centavosExatos(p.saldoEsperado),observacao:String(p.observacao??'').trim()};
 if(d.observacao.length>4000)throw erroDireto('Observação muito extensa.');
 return {d,id:p.requisicaoId.toLowerCase(),hash:crypto.createHash('sha256').update(JSON.stringify(['baixa-credito-v1',d])).digest('hex')};
}
async function baixarCreditoNaTransacao(c,payload){
 const {d,id,hash}=normalizarBaixa(payload);
 const anterior=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1::uuid',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador de requisição já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  const recibo=anterior.rows[0].recibo;
  return {recibo,reutilizada:true,detalhe:await detalheNaTransacao(c,recibo)};
 }
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const h=await resolverPedido(c,d);
 const saldo=await conferirSaldo(c,d,h);
 const restante=saldo.total-saldo.lancado;
 if(restante<=0||restante!==d.saldoEsperado)throw erroDireto('Saldo mudou ou não há saldo devedor. Releia e confirme novamente.',409);
 const pedido=saldo.detalhe.pedido,numero=String(pedido.numero??'').slice(0,50)||null,cliente=String(pedido.cliente?.nome??'').trim().slice(0,200)||null;
 const valor=(restante/100).toFixed(2);
 const resultado=await c.query(`INSERT INTO public.cliente_credito_lancamentos(favorecido,cliente_nome_snapshot,data_lancamento,tipo,descricao,numero_pedido,origem_tipo,origem_empresa,origem_saida,origem_pdv,valor_debito,valor_credito,observacao)
 VALUES($1,$2,(NOW() AT TIME ZONE 'America/Fortaleza')::date,'BAIXA_PARA_CREDITO',$3,$4,'PEDIDO',$5,$6,$7,$8,0,$9) RETURNING id,valor_debito,valor_credito`,[h.favorecido,cliente,'Baixa para crédito do pedido '+(numero||d.saida),numero,d.empresa,d.saida,d.pdv,valor,d.observacao||null]);
 const linha=resultado.rows[0],codigo=Number(linha.id);
 if(!Number.isInteger(codigo)||codigo<=0||codigo>2147483647||centavosBanco(linha.valor_debito)!==restante||centavosBanco(linha.valor_credito)!==0)throw Error('Baixa gravada com dados divergentes.');
 const recibo={requisicaoId:id,acao:'baixa_credito',codigo,numeroPedido:h.numero_pedido,empresa:d.empresa,saida:d.saida,pdv:d.pdv,valorBaixado:valor};
 await guardarRecibo(c,id,hash,recibo);
 return {recibo,reutilizada:false,detalhe:saldo.detalhe};
}
async function baixarCredito(payload,opcoes={}){
 const r=await transacao(c=>baixarCreditoNaTransacao(c,payload),opcoes);
 return r.pagamento;
}
async function testarBaixaCredito(ref){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const h=await resolverPedido(c,ref),s=await conferirSaldo(c,ref,h),restante=s.total-s.lancado;
  assert.ok(restante>1);
  const p={...ref,saldoEsperado:(restante/100).toFixed(2),observacao:'TESTE_REVERSAO_BAIXA_CREDITO',requisicaoId:crypto.randomUUID()};
  await assert.rejects(()=>baixarCreditoNaTransacao(c,{...p,saldoEsperado:((restante-1)/100).toFixed(2)}),/Saldo mudou/);
  const a=await baixarCreditoNaTransacao(c,p),b=await baixarCreditoNaTransacao(c,p);
  assert.equal(b.reutilizada,true);assert.deepEqual(a.recibo,b.recibo);
  await assert.rejects(()=>baixarCreditoNaTransacao(c,{...p,observacao:'diferente'}),/já utilizado/);
  await assert.rejects(()=>baixarCreditoNaTransacao(c,{...p,requisicaoId:crypto.randomUUID()}),/baixado para crédito/);
  await assert.rejects(()=>operarDiretoNaTransacao(c,'incluir',null,{...ref,condicao:'V',valor:'1,00',dataPgto:'2026-12-25',requisicaoId:crypto.randomUUID()}),/baixado para crédito/);
  return {codigo:a.recibo.codigo,id:p.requisicaoId,saldoConfirmado:true,baixaIdempotente:true,duplicacaoBloqueada:true,pagamentoAposBaixaBloqueado:true};
 },{testeReversao:true});
 const x=await pool.query('SELECT (SELECT count(*) FROM public.cliente_credito_lancamentos WHERE id=$1) baixas,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=$2::uuid) operacoes',[r.pagamento.codigo,r.pagamento.id]);
 assert.ok(Object.values(x.rows[0]).every(n=>Number(n)===0));
 return {...r.pagamento,semPersistencia:true};
}
// Distribuição à vista: os pedidos e a ordem confirmada são parte do recibo.
// Não gera excedente nem crédito. Nenhum lançamento parcial sobrevive à falha.
function normalizarDistribuicao(p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['favorecido','valor','dataPgto','observacao','pedidos','requisicaoId'].includes(k)))throw erroDireto('Campos não integrados para distribuição direta.');
 if(!uuid.test(p.requisicaoId||''))throw erroDireto('Identificador UUID obrigatório.');
 const favorecido=inteiroExato(p.favorecido,'cliente',{positivo:true}),valor=centavosExatos(p.valor),dataPgto=String(p.dataPgto??''),observacao=String(p.observacao??'');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(dataPgto)||!Number.isFinite(Date.parse(dataPgto+'T00:00:00Z'))||new Date(dataPgto+'T00:00:00Z').toISOString().slice(0,10)!==dataPgto)throw erroDireto('Data de pagamento inválida.');
 if(observacao.length>4000)throw erroDireto('Observação muito extensa.');
 if(!Array.isArray(p.pedidos)||p.pedidos.length<1||p.pedidos.length>100)throw erroDireto('Informe de 1 a 100 pedidos.');
 const pedidos=p.pedidos.map(x=>{
  if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['empresa','saida','pdv','saldoEsperado'].includes(k)))throw erroDireto('Referência de pedido inválida.');
  return {empresa:inteiroExato(x.empresa??-1,'empresa'),saida:inteiroExato(x.saida,'saída',{positivo:true}),pdv:inteiroExato(x.pdv??0,'PDV'),saldoEsperado:centavosExatos(x.saldoEsperado)};
 });
 if(new Set(pedidos.map(x=>[x.empresa,x.saida,x.pdv].join(':'))).size!==pedidos.length)throw erroDireto('Pedido repetido na distribuição.');
 const d={favorecido,valor,dataPgto,observacao,pedidos};
 return {d,id:p.requisicaoId.toLowerCase(),hash:crypto.createHash('sha256').update(JSON.stringify(['distribuicao-direta-v1',d])).digest('hex')};
}
async function distribuirNaTransacao(c,payload){
 const {d,id,hash}=normalizarDistribuicao(payload);
 const anterior=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1::uuid',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador de requisição já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  return {recibo:anterior.rows[0].recibo,reutilizada:true};
 }
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const plano=[],vistos=new Set();let restante=d.valor,nome=null;
 for(const ref of d.pedidos){
  const h=await resolverPedido(c,ref);
  if(h.favorecido!==d.favorecido||vistos.has(h.numero_pedido))throw erroDireto('Pedido pertence a outro cliente ou foi repetido.',409);
  vistos.add(h.numero_pedido);
  const saldo=await conferirSaldo(c,ref,h),aberto=saldo.total-saldo.lancado;
  if(aberto<=0||aberto!==ref.saldoEsperado)throw erroDireto('Saldo dos pedidos mudou. Releia e confirme a distribuição novamente.',409);
  const aplicar=Math.min(restante,aberto);restante-=aplicar;
  nome??=saldo.detalhe.pedido.cliente?.nome||null;
  if(aplicar>0)plano.push({ref,h,aplicar,antes:saldo.lancado,aberto});
 }
 if(restante!==0||!plano.length)throw erroDireto('Valor recebido supera o saldo selecionado.',409);
 const aplicacoes=[];
 for(const {ref,h,aplicar,antes,aberto} of plano){
  // Pagamentos de distribuição não recebem versão editável individual:
  // a reversão futura deverá tratar o grupo inteiro e seu recibo.
  const pg=await inserirNaTransacao(c,{numero_pedido:h.numero_pedido,condicao:'V',valor:(aplicar/100).toFixed(2),dataPgto:d.dataPgto,observacao:d.observacao});
  const conferir=await conferirSaldo(c,ref,h);
  if(conferir.lancado!==antes+aplicar)throw Error('Saldo divergente após distribuição.');
  aplicacoes.push({empresa:ref.empresa,saida:ref.saida,pdv:ref.pdv,numero:h.numero,codigoCarrada:conferir.detalhe.pedido.carradaAtual?.codigo??null,codigo:pg.codigo,valorAplicado:aplicar/100,saldoAntes:aberto/100,saldoApos:(aberto-aplicar)/100});
 }
 const recibo={requisicaoId:id,acao:'distribuir',codigo:aplicacoes[0].codigo,numeroPedido:null,cliente:{favorecido:d.favorecido,nome},valorRecebido:d.valor/100,dataPgto:d.dataPgto,observacao:d.observacao,aplicacoes};
 await guardarRecibo(c,id,hash,recibo);
 return {recibo,reutilizada:false};
}
async function distribuirDireto(payload,opcoes={}){
 const r=await transacao(c=>distribuirNaTransacao(c,payload),opcoes);
 return r.pagamento;
}
async function testarDistribuicao(refs){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const hs=[];for(const ref of refs){const h=await resolverPedido(c,ref),saldo=await conferirSaldo(c,ref,h);hs.push({h,aberto:saldo.total-saldo.lancado});}
  assert.equal(hs[0].h.favorecido,hs[1].h.favorecido);assert.ok(hs.every(x=>x.aberto>1));
  const p={favorecido:hs[0].h.favorecido,valor:((hs[0].aberto+1)/100).toFixed(2),dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_DISTRIBUICAO',pedidos:refs.map((ref,i)=>({...ref,saldoEsperado:(hs[i].aberto/100).toFixed(2)})),requisicaoId:crypto.randomUUID()};
  await assert.rejects(()=>distribuirNaTransacao(c,{...p,pedidos:[p.pedidos[0],{...p.pedidos[1],saldoEsperado:((hs[1].aberto-1)/100).toFixed(2)}]}),/Saldo dos pedidos mudou/);
  const a=await distribuirNaTransacao(c,p),b=await distribuirNaTransacao(c,p);
  assert.equal(b.reutilizada,true);assert.deepEqual(a.recibo,b.recibo);
  assert.equal(a.recibo.aplicacoes.length,2);assert.equal(a.recibo.aplicacoes[0].saldoApos,0);assert.equal(a.recibo.aplicacoes[1].valorAplicado,0.01);
  await assert.rejects(()=>distribuirNaTransacao(c,{...p,observacao:'diferente'}),/já utilizado/);
  return {id:p.requisicaoId,codigos:a.recibo.aplicacoes.map(x=>x.codigo),distribuicaoIdempotente:true,saldoConferido:true,ordemPreservada:true};
 },{testeReversao:true});
 const x=await pool.query('SELECT (SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::int[])) pagamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=$2::uuid) operacoes',[r.pagamento.codigos,r.pagamento.id]);
 assert.ok(Object.values(x.rows[0]).every(n=>Number(n)===0));
 return {...r.pagamento,semPersistencia:true};
}
async function testarFluxoDireto(ref){
 const assert=require('node:assert/strict');
 const base={...ref,condicao:'V',valor:'10,00',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_DIRETO',requisicaoId:crypto.randomUUID()};
 const r=await transacao(async c=>{
  const a=await operarDiretoNaTransacao(c,'incluir',null,base);
  const b=await operarDiretoNaTransacao(c,'incluir',null,base);
  assert.equal(b.reutilizada,true);assert.deepEqual(b.recibo,a.recibo);
  await assert.rejects(()=>operarDiretoNaTransacao(c,'incluir',null,{...base,valor:'11,00'}),/já utilizado/);
  const linha=a.detalhe.pagamentos.find(p=>p.codigo===a.recibo.codigo);
  assert.ok(uuid.test(linha.versaoOperacao));
  const novo={...base,valor:'12,35',versaoOperacao:linha.versaoOperacao,requisicaoId:crypto.randomUUID()};
  const editado=await operarDiretoNaTransacao(c,'editar',a.recibo.codigo,novo);
  const reeditado=await operarDiretoNaTransacao(c,'editar',a.recibo.codigo,novo);
  assert.equal(reeditado.reutilizada,true);
  const linhaEditada=editado.detalhe.pagamentos.find(p=>p.codigo===a.recibo.codigo);
  assert.equal(linhaEditada.valor,12.35);assert.notEqual(linhaEditada.versaoOperacao,linha.versaoOperacao);
  await assert.rejects(()=>operarDiretoNaTransacao(c,'editar',a.recibo.codigo,{...novo,requisicaoId:crypto.randomUUID()}),/versão desatualizada/);
  const del={...ref,versaoOperacao:linhaEditada.versaoOperacao,requisicaoId:crypto.randomUUID()};
  const excluido=await operarDiretoNaTransacao(c,'excluir',a.recibo.codigo,del);
  assert.equal(excluido.detalhe.pagamentos.some(p=>p.codigo===a.recibo.codigo),false);
  const repetido=await operarDiretoNaTransacao(c,'excluir',a.recibo.codigo,del);
  assert.equal(repetido.reutilizada,true);assert.deepEqual(repetido.recibo,excluido.recibo);
  return {codigo:a.recibo.codigo,ids:[base.requisicaoId,novo.requisicaoId,del.requisicaoId],inclusaoIdempotente:true,edicaoIdempotente:true,exclusaoIdempotente:true,versaoProtegida:true,conflitoBloqueado:true,saldoValidado:true};
 },{testeReversao:true});
 const x=await pool.query('SELECT (SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=$1) pagamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=ANY($2::uuid[])) operacoes',[r.pagamento.codigo,r.pagamento.ids]);
 assert.ok(Object.values(x.rows[0]).every(n=>Number(n)===0));
 return {...r.pagamento,semPersistencia:true};
}
async function testarCiclo(numeroPedido){
 const assert=require('node:assert/strict');
 const payload={numero_pedido:numeroPedido,valor:10,condicao:'V',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PG_V2'};
 const resultado=await transacao(async c=>{
  // Limita o tempo de espera por locks para não interromper a operação.
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const historico=await c.query(`SELECT p.codigo,p.numero_pedido FROM erp_operacional.pagamentos_v2 p JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" h ON h."CODIGO"=p.codigo WHERE p.condicao='V' AND p.pago='S' AND p.classificacao='direto' AND p.numero_pedido IS NOT NULL AND p.numero_pedido<>0 AND p.codigo>0 LIMIT 1`);
  assert.equal(historico.rowCount,1);
  await assert.rejects(()=>alterarNaTransacao(c,historico.rows[0].codigo,{...payload,numero_pedido:historico.rows[0].numero_pedido},{excluir:true}),/Pagamento histórico ou vinculado/);
  const novo=await inserirNaTransacao(c,payload);
  assert.equal(Number(novo.valor),10);
  assert.equal(novo.pago,'S');
  const editado=await alterarNaTransacao(c,novo.codigo,{...payload,valor:12.35,observacao:'TESTE_EDITADO'});
  assert.equal(Number(editado.valor),12.35);
  assert.equal(editado.observacao,'TESTE_EDITADO');
  assert.equal(editado.codigo,novo.codigo);
  assert.equal(editado.cliente_id,novo.cliente_id);
  const excluido=await alterarNaTransacao(c,novo.codigo,payload,{excluir:true});
  assert.equal(excluido.codigo,novo.codigo);
  assert.equal((await c.query('SELECT 1 FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[novo.codigo])).rowCount,0);
  const cheque=await inserirNaTransacao(c,{...payload,condicao:'C',dataVencimento:payload.dataPgto,titularCheque:'TESTE',numeroCheque:'TESTE'});
  assert.equal(cheque.pago,'N');
  assert.ok(cheque.codigo>novo.codigo,'Código excluído reutilizado');
  await assert.rejects(()=>alterarNaTransacao(c,cheque.codigo,payload,{excluir:true}),/Alteração de cheque/);
  // Este cheque fica dentro da transação para comprovar que o ROLLBACK remove uma inserção real.
  return {codigo:cheque.codigo,codigoExcluido:novo.codigo,inclusao:true,edicao:true,exclusao:true,chequeProtegido:true,historicoProtegido:true};
 },{testeReversao:true});
 const ausente=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[resultado.pagamento.codigo]);
 assert.equal(Number(ausente.rows[0].quantidade),0);
 const proximo=await inserir(payload,{testeReversao:true});
 assert.ok(proximo.pagamento.codigo>resultado.pagamento.codigo,'Código revertido reutilizado');
 const ausentes=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::integer[])',[[resultado.pagamento.codigoExcluido,resultado.pagamento.codigo,proximo.pagamento.codigo]]);
 assert.equal(Number(ausentes.rows[0].quantidade),0);
 return {...resultado.pagamento,codigoAposRollback:proximo.pagamento.codigo,reversao:true,sequenciaSemReuso:true};
}
module.exports={inserir,alterar,testarCiclo,prepararSequencia,operarDireto,testarFluxoDireto,baixarCredito,testarBaixaCredito,distribuirDireto,testarDistribuicao};
