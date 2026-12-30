'use strict';
const pool=require('../../../db/connection');
const crypto=require('node:crypto');
const chequeHistorico=require('./cheques-historicos.sql');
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
  const check=await c.query("SELECT pg_get_constraintdef(oid) AS definicao FROM pg_constraint WHERE conrelid='erp_operacional.pagamentos_v2_operacoes'::regclass AND conname='pagamentos_v2_operacoes_acao_check'");
  if(check.rowCount!==1||!check.rows[0].definicao.includes('liquidar_cheque')||!check.rows[0].definicao.includes('estornar_encaminhamento')||!check.rows[0].definicao.includes('credito_cliente_incluir')||!check.rows[0].definicao.includes('credito_cliente_editar')||!check.rows[0].definicao.includes('credito_cliente_cheques_lote')){
   await c.query('ALTER TABLE '+OPERACOES+' DROP CONSTRAINT IF EXISTS pagamentos_v2_operacoes_acao_check');
   await c.query("ALTER TABLE "+OPERACOES+" ADD CONSTRAINT pagamentos_v2_operacoes_acao_check CHECK(acao IN ('incluir','editar','excluir','distribuir','baixa_credito','estornar_encaminhamento','liquidar_cheque','credito_cliente_incluir','credito_cliente_editar','credito_cliente_cheques_lote'))");
  }
  await c.query("CREATE UNIQUE INDEX IF NOT EXISTS uq_cliente_credito_pagamento_origem ON public.cliente_credito_lancamentos(origem_id) WHERE tipo='PAGAMENTO_CLIENTE' AND origem_tipo='GEORGE_VENDAS_PGTO'");
  await prepararEncaminhamentos(c);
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
async function alterarNaTransacao(c,codigo,payload,{excluir=false,prestacaoPagamentoId=null,permitirCheque=false}={}){
 const id=Number(codigo),numero=Number(payload.numero_pedido);
 if(!Number.isInteger(id)||id<=0||!Number.isInteger(numero)||numero===0)throw new Error('Identificação inválida.');
 const d=excluir?null:validar(payload);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const anterior=await c.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 AND numero_pedido=$2 FOR UPDATE',[id,numero]);
 if(anterior.rowCount!==1)throw new Error('Pagamento não encontrado no pedido.');
 // Por enquanto somente registros novos, sem dependências históricas ou cheques.
 const p=anterior.rows[0];
 const cheque=p.condicao==='C';
 if(cheque){
  if(!permitirCheque||(!excluir&&d.condicao!=='C'))throw new Error('Alteração de cheque ainda não integrada ou mudança de condição não permitida.');
  if(p.pago!=='N'||p.data_pgto!=null||prestacaoPagamentoId!=null||p.classificacao!=='direto')throw new Error('Cheque encaminhado, liquidado ou vinculado: alteração bloqueada.');
  const encaminhado=await c.query('SELECT 1 FROM '+ORIGEM+'."GEORGE_CHEQUES_ESCOLHA" WHERE "CARRADA_PEDIDOS_PGTO_COD"=$1 LIMIT 1',[id]);
  const nativo=await c.query('SELECT 1 FROM erp_operacional.cheques_encaminhamentos_itens_v2 WHERE carrada_pedidos_pgto_cod=$1',[id]);
  if(encaminhado.rowCount||nativo.rowCount)throw new Error('Cheque encaminhado, liquidado ou vinculado: alteração bloqueada.');
 }else if(p.condicao!=='V'||(!excluir&&d.condicao!=='V'))throw new Error('Alteração de cheque ou mudança de condição não permitida.');
 else if(p.pago!=='S'||p.classificacao!=='direto')throw new Error('Pagamento fora do fluxo direto à vista.');
 const bloqueio=await c.query(`SELECT EXISTS(SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1 AND ($2::integer IS NULL OR id<>$2) UNION ALL SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id::text=($1::bigint)::text UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=$1::bigint) AS bloqueado`,[id,prestacaoPagamentoId]);
 if(bloqueio.rows[0].bloqueado)throw new Error('Pagamento histórico ou vinculado: alteração bloqueada até integração completa.');
 const resultado=excluir?await c.query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 RETURNING *',[id]):cheque?await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_vencimento=$3,observacao=$4,titular_cheque=$5,numero_cheque=$6 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao,d.titular,d.cheque]):await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_pgto=$3,observacao=$4 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao]);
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
 const aceitos=new Set(['empresa','saida','pdv','condicao','valor','dataPgto','dataVencimento','numeroCheque','titularCheque','observacao','requisicaoId','versaoOperacao','autorizarExcedente','prestacaoId','prestacao_id','adicionarPrestacao','adicionar_prestacao']);
 if(Object.keys(p).some(k=>!aceitos.has(k)))throw erroDireto('Campos não integrados para pagamento direto.');
 const prestacaoId=normalizarPrestacao(p);
 if(acao!=='incluir'&&prestacaoId!==null)throw erroDireto('Não é permitido alterar a prestação de um pagamento existente.',409);
 if(!uuid.test(p.requisicaoId||''))throw erroDireto('Identificador de requisição UUID obrigatório.');
 const empresa=inteiroExato(p.empresa??-1,'empresa'),saida=inteiroExato(p.saida,'saída',{positivo:true}),pdv=inteiroExato(p.pdv??0,'PDV');
 const d={acao,empresa,saida,pdv,codigo:acao==='incluir'?null:inteiroExato(codigo,'código',{positivo:true})};
 if(prestacaoId!==null)d.prestacaoId=prestacaoId;
 if(acao!=='incluir'){
  if(!uuid.test(p.versaoOperacao||''))throw erroDireto('Releia o pagamento antes de alterar: versão obrigatória.',409);
  d.versaoOperacao=p.versaoOperacao.toLowerCase();
 }
 if(acao!=='excluir'){
  if(!['V','C'].includes(p.condicao))throw erroDireto('Somente pagamento direto à vista ou cheque novo está integrado.',409);
  if(p.condicao==='C'&&prestacaoId!==null)throw erroDireto('Cheque vinculado à prestação ainda não integrado.',409);
  if(p.condicao==='C'&&p.dataPgto!=null||p.condicao==='V'&&(p.dataVencimento!=null||p.numeroCheque!=null||p.titularCheque!=null))throw erroDireto('Campos incompatíveis com a condição de pagamento.');
  const data=String((p.condicao==='C'?p.dataVencimento:p.dataPgto)??'');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(data)||!Number.isFinite(Date.parse(data+'T00:00:00Z'))||new Date(data+'T00:00:00Z').toISOString().slice(0,10)!==data)throw erroDireto('Data de pagamento inválida.');
  const obs=String(p.observacao??'');
  if(obs.length>4000)throw erroDireto('Observação muito extensa.');
  if(p.condicao==='C'){
   const titularCheque=String(p.titularCheque??'').trim(),numeroCheque=String(p.numeroCheque??'').trim();
   if(!titularCheque||titularCheque.length>100||numeroCheque.length>10)throw erroDireto('Informe o titular do cheque (até 100 caracteres); número até 10 caracteres.');
   Object.assign(d,{condicao:'C',centavos:centavosExatos(p.valor),dataVencimento:data,titularCheque,numeroCheque,observacao:obs,autorizarExcedente:p.autorizarExcedente===true});
  }else Object.assign(d,{condicao:'V',centavos:centavosExatos(p.valor),dataPgto:data,observacao:obs,autorizarExcedente:p.autorizarExcedente===true});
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
 // A busca por chave não deve ocultar um pagamento cuja referência de
 // origem aponta para este pedido, mas cuja chave foi perdida ou trocada.
 const h=r.rows[0],m=await c.query(`SELECT count(*)::int AS n, EXISTS (
    SELECT 1 FROM ${ORIGEM}."GEORGE_VENDAS_PGTO" o
    JOIN erp_operacional.pagamentos_v2 p ON p.codigo=o."CODIGO"
    WHERE o."EMPRESA"=$2 AND o."SAIDA"=$3 AND o."PDV"=$4
      AND p.numero_pedido IS DISTINCT FROM $1
  ) AS divergente FROM erp_operacional.mapa_numero_pedido WHERE numero_pedido=$1`,
  [h.numero_pedido,d.empresa,d.saida,d.pdv]);
 if(m.rows[0].n>1)throw erroDireto('Pedido com múltiplas referências históricas.',409);
 if(m.rows[0].divergente)throw erroDireto('Saldo projetado diverge do financeiro PostgreSQL. Consulte antes de gravar.',409);
 return h;
}
const assinatura=lista=>lista.map(p=>JSON.stringify([Number(p.codigo),centavosBanco(p.valor),String(p.pago??'').trim(),String(p.condicao??'').trim()])).sort().join('|');
async function detalheNaTransacao(c,d,numeroPedido=d.numeroPedido){
 const preparar=require('../legado/postgres-leitura/query').prepare;
 // O leitor precisa da chave interna do cabeçalho e das opções de escopo
 // nas duas conferências de saldo, sempre na conexão da própria transação.
 const tx={
  projecaoV2Ativa:()=>true,
  async query(sql,params,opcoes={}){
   const x=preparar(sql,params,ORIGEM,{...opcoes,v2:true,vendedores:true});
   return (await c.query(x.text,x.values)).rows;
  }
 };
 const detalhe=await require('../legado/postgres-leitura/pagamentos.service').buscarDetalhePedidoComPagamentos(d,tx);
 if(detalhe&&numeroPedido!=null){
  const carradas=await c.query('SELECT DISTINCT codigo_carrada FROM erp_operacional.carradas_pedidos_v2 WHERE numero_pedido=$1',[numeroPedido]);
  if(carradas.rowCount===1)detalhe.pedido.carradaAtual={codigo:carradas.rows[0].codigo_carrada};
 }
 return detalhe;
}
async function conferirSaldo(c,d,h,{permitirBaixa=false}={}){
 const ativos=await c.query(`SELECT p.*,p.data_pgto::date::text AS data_pgto_iso,p.data_vencimento::date::text AS data_vencimento_iso,a.revisao_cliente FROM erp_operacional.pagamentos_v2 p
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
// A prestação é travada ANTES das tabelas filhas; jamais abre outra conexão
// ou faz DDL durante a transação financeira.
function normalizarPrestacao(p){
 const a=p.prestacaoId,b=p.prestacao_id;
 if(a!=null&&b!=null&&Number(a)!==Number(b))throw erroDireto('Identificadores da prestação conflitantes.');
 const id=a??b;
 const marcado=[p.adicionarPrestacao,p.adicionar_prestacao].some(v=>v===true||v==='true');
 if(id==null){if(marcado)throw erroDireto('Selecione a prestação aberta.');return null;}
 return inteiroExato(id,'prestação',{positivo:true});
}
async function bloquearPrestacao(c,id){
 if(id==null)return null;
 const x=await c.query('SELECT p.*, f.nome AS fornecedor_nome FROM public.prestacoes p LEFT JOIN public.fornecedores f ON f.id=p.fornecedor_id WHERE p.id=$1 FOR UPDATE OF p',[id]);
 if(x.rowCount!==1||String(x.rows[0].status??'').trim()!=='ABERTA')throw erroDireto('Prestação inexistente ou concluída. Selecione uma prestação aberta.',409);
 const credito=await c.query("SELECT 1 FROM public.prestacao_creditos_fornecedor WHERE prestacao_origem_id=$1 AND status IN ('PENDENTE','UTILIZADO') LIMIT 1",[id]);
 if(credito.rowCount)throw erroDireto('Prestação possui crédito ativo de encerramento; revisão necessária.',409);
 return x.rows[0];
}
async function totaisPrestacao(c,id){
 const r=await c.query(`SELECT p.total_material,p.total_pago,p.saldo_restante,
 COALESCE((SELECT sum(total_item) FROM public.prestacao_itens WHERE prestacao_id=p.id),0) AS material,
 COALESCE((SELECT sum(valor) FROM public.prestacao_pagamentos WHERE prestacao_id=p.id),0) AS pago
 FROM public.prestacoes p WHERE p.id=$1`,[id]);
 if(r.rowCount!==1)throw Error('Prestação desapareceu durante a operação.');
 const x=r.rows[0],material=centavosBanco(x.material),pago=centavosBanco(x.pago);
 return {material,pago,saldo:material-pago,correto:centavosBanco(x.total_material)===material&&centavosBanco(x.total_pago)===pago&&centavosBanco(x.saldo_restante)===material-pago};
}
async function conferirPrestacao(c,p){
 if(!p)return null;
 const r=await totaisPrestacao(c,p.id);
 if(!r.correto)throw erroDireto('Totais da prestação divergem dos lançamentos existentes. Revise antes de gravar.',409);
 return r;
}
async function fecharPrestacaoNaTransacao(c,p,antes,delta,acao,descricao){
 const r=await totaisPrestacao(c,p.id);
 if(r.material!==antes.material||r.pago!==antes.pago+delta)throw Error('Total da prestação divergiu após a operação.');
 const dinheiro=n=>(n/100).toFixed(2);
 await c.query('UPDATE public.prestacoes SET total_material=$2,total_pago=$3,saldo_restante=$4 WHERE id=$1',[p.id,dinheiro(r.material),dinheiro(r.pago),dinheiro(r.saldo)]);
 const x=await totaisPrestacao(c,p.id);
 if(!x.correto)throw Error('Saldo da prestação não conferiu após recálculo.');
 await c.query('INSERT INTO public.prestacao_logs(prestacao_id,tipo,descricao) VALUES($1,$2,$3)',[p.id,acao,descricao]);
}
function infoPrestacao(p,pg,valor,qtd=1){
 return {id:Number(p.id),pagamentoId:Number(pg.id),titulo:p.titulo||'',fornecedorNome:p.fornecedor_nome||'',valorTotal:valor/100,quantidadeLancamentos:1,quantidadeVinculosTecnicos:qtd};
}
function observacaoPrestacao(numero,nome,obs,distribuido=false){
 const prefixo=distribuido?'Pagamento de '+(nome||'Cliente não identificado')+' - Pedidos '+numero:'Pagamento do pedido '+(numero||'-')+' - '+(nome||'Cliente não identificado');
 return [prefixo,String(obs||'').trim()].filter(Boolean).join(' | ').slice(0,500);
}
async function inserirVinculoDireto(c,p,d,h,cliente,codigo){
 const x=await c.query(`INSERT INTO public.prestacao_pagamentos(prestacao_id,data_pagamento,valor,observacao,origem_sistema,origem_pagamento_codigo,origem_empresa,origem_saida,origem_pdv,origem_atualizado_em)
 VALUES($1,$2,$3,$4,'PEDIDO_LEGADO',$5,$6,$7,$8,NOW()) RETURNING *`,[p.id,d.dataPgto,(d.centavos/100).toFixed(2),observacaoPrestacao(h.numero,cliente,d.observacao),codigo,d.empresa,d.saida,d.pdv]);
 if(x.rowCount!==1||centavosBanco(x.rows[0].valor)!==d.centavos)throw Error('Vínculo da prestação não conferiu.');
 return x.rows[0];
}
async function reciboVinculoOriginal(c,codigo){
 const r=await c.query("SELECT recibo FROM "+OPERACOES+" WHERE acao='incluir' AND codigo=$1 AND recibo ? 'prestacaoVinculada'",[codigo]);
 if(r.rowCount>1)throw erroDireto('Mais de um recibo para o vínculo; revisão necessária.',409);
 return r.rows[0]?.recibo?.prestacaoVinculada??null;
}
async function conferirVinculoDireto(c,d,pg,prestacao,original){
 const r=await c.query("SELECT *, data_pagamento::text AS data_iso FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1",[d.codigo]);
 const m=await c.query('SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1',[d.codigo]);
 if(!original){
  if(r.rowCount||m.rowCount)throw erroDireto('Pagamento histórico ou vinculado sem recibo nativo: alteração bloqueada.',409);
  return null;
 }
 const x=r.rows[0];
 if(r.rowCount!==1||m.rowCount||!x||x.origem_sistema!=='PEDIDO_LEGADO'||Number(x.id)!==original.pagamentoId||Number(x.prestacao_id)!==Number(prestacao.id)||x.credito_origem_id!=null||Number(x.origem_empresa)!==d.empresa||Number(x.origem_saida)!==d.saida||Number(x.origem_pdv)!==d.pdv||x.origem_empresa==null||x.origem_saida==null||x.origem_pdv==null||centavosBanco(x.valor)!==centavosBanco(pg.valor)||String(x.data_iso).slice(0,10)!==String(pg.data_pgto_iso).slice(0,10))throw erroDireto('Vínculo do pagamento com a prestação diverge do recibo ou do pedido.',409);
 const credito=await c.query("SELECT 1 FROM public.prestacao_creditos_fornecedor WHERE pagamento_destino_id=$1 AND status='UTILIZADO'",[x.id]);
 if(credito.rowCount)throw erroDireto('Pagamento vinculado a crédito utilizado.',409);
 const origens=await c.query('SELECT 1 FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1',[x.id]);
 if(origens.rowCount)throw erroDireto('O pagamento pertence a distribuição; altere o conjunto.',409);
 return x;
}
async function operarDiretoNaTransacao(c,acao,codigo,payload){
 const {d,id,hash}=normalizarDireto(acao,codigo,payload);
 const anterior=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1::uuid',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador de requisição já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  const recibo=anterior.rows[0].recibo;
  return {recibo,reutilizada:true,detalhe:await detalheNaTransacao(c,recibo)};
 }
 // Recupera a prestação original antes de bloquear tabelas filhas.
 const origem=acao==='incluir'?null:await reciboVinculoOriginal(c,d.codigo);
 const prestacao=await bloquearPrestacao(c,d.prestacaoId??origem?.id);
 // Serializa com os demais fluxos financeiros e mutações do pedido.
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const totaisAntes=await conferirPrestacao(c,prestacao);
 const h=await resolverPedido(c,d);
 const saldo=await conferirSaldo(c,d,h);
 const operacao={numero_pedido:h.numero_pedido,valor:d.centavos==null?undefined:(d.centavos/100).toFixed(2),condicao:d.condicao??'V',dataPgto:d.dataPgto,dataVencimento:d.dataVencimento,titularCheque:d.titularCheque,numeroCheque:d.numeroCheque,observacao:d.observacao};
 let existente=null,vinculo=null;
 if(acao!=='incluir'){
  existente=saldo.ativos.find(p=>p.codigo===d.codigo);
  if(!existente||existente.versao_operacao!==d.versaoOperacao)throw erroDireto('Pagamento histórico, inexistente ou versão desatualizada; releia o pedido.',409);
  if(acao==='editar'&&existente.condicao!==d.condicao)throw erroDireto('Mudança de condição do pagamento não permitida.',409);
  if(existente.condicao==='C'&&origem)throw erroDireto('Cheque vinculado à prestação requer integração específica.',409);
  vinculo=await conferirVinculoDireto(c,d,existente,prestacao,origem);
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
   pagamento=await alterarNaTransacao(c,d.codigo,operacao,{excluir:acao==='excluir',prestacaoPagamentoId:vinculo?.id??null,permitirCheque:existente?.condicao==='C'});
   if(acao==='editar')await c.query('UPDATE erp_operacional.pagamentos_v2 SET versao_operacao=$2::uuid WHERE codigo=$1',[pagamento.codigo,crypto.randomUUID()]);
  }
 }catch(e){if(!e.code&&/Pagamento histórico ou vinculado|Alteração de cheque|Cheque encaminhado|fora do fluxo/.test(e.message))throw erroDireto(e.message,409);throw e;}
 let info=null;
 if(prestacao){
  const cliente=saldo.detalhe.pedido.cliente?.nome;
  if(acao==='incluir')vinculo=await inserirVinculoDireto(c,prestacao,d,h,cliente,pagamento.codigo);
  else if(acao==='editar'){
   const r=await c.query('UPDATE public.prestacao_pagamentos SET data_pagamento=$2,valor=$3,observacao=$4,origem_atualizado_em=NOW() WHERE id=$1 RETURNING *',[vinculo.id,d.dataPgto,(d.centavos/100).toFixed(2),observacaoPrestacao(h.numero,cliente,d.observacao)]);
   if(r.rowCount!==1||centavosBanco(r.rows[0].valor)!==d.centavos)throw Error('Atualização do vínculo não conferiu.');vinculo=r.rows[0];
  }else{
   const r=await c.query('DELETE FROM public.prestacao_pagamentos WHERE id=$1 RETURNING id',[vinculo.id]);if(r.rowCount!==1)throw Error('Exclusão do vínculo não conferiu.');
  }
  const delta=(d.centavos??0)-(existente?centavosBanco(existente.valor):0);
  await fecharPrestacaoNaTransacao(c,prestacao,totaisAntes,delta,({incluir:'CRIAR_PAGAMENTO_PEDIDO',editar:'ATUALIZAR_PAGAMENTO_PEDIDO',excluir:'DELETAR_PAGAMENTO_PEDIDO'})[acao], 'Pagamento do pedido '+pagamento.codigo+': '+acao+' (transação PostgreSQL)');
  info=infoPrestacao(prestacao,vinculo,d.centavos??0);
 }
 const confirmado=await conferirSaldo(c,d,h);
 if(confirmado.lancado!==proximo)throw new Error('Saldo após operação não corresponde ao valor esperado.');
 if(d.condicao==='C'&&acao!=='excluir'){
  const x=confirmado.ativos.find(v=>v.codigo===pagamento.codigo);
  if(!x||x.condicao!=='C'||x.pago!=='N'||x.data_pgto!=null||x.data_vencimento_iso!==d.dataVencimento||x.titular_cheque!==d.titularCheque||x.numero_cheque!==d.numeroCheque)throw Error('Cheque não conferiu após gravação.');
 }
 const recibo={requisicaoId:id,acao,codigo:pagamento.codigo,numeroPedido:h.numero_pedido,empresa:d.empresa,saida:d.saida,pdv:d.pdv};
 if(info)recibo.prestacaoVinculada=info;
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
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['favorecido','valor','dataPgto','observacao','pedidos','requisicaoId','prestacaoId','prestacao_id','adicionarPrestacao','adicionar_prestacao'].includes(k)))throw erroDireto('Campos não integrados para distribuição direta.');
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
 const prestacaoId=normalizarPrestacao(p);if(prestacaoId!==null)d.prestacaoId=prestacaoId;
 return {d,id:p.requisicaoId.toLowerCase(),hash:crypto.createHash('sha256').update(JSON.stringify(['distribuicao-direta-v1',d])).digest('hex')};
}
async function distribuirNaTransacao(c,payload){
 const {d,id,hash}=normalizarDistribuicao(payload);
 const anterior=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1::uuid',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador de requisição já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  return {recibo:anterior.rows[0].recibo,reutilizada:true};
 }
 const prestacao=await bloquearPrestacao(c,d.prestacaoId);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const totaisAntes=await conferirPrestacao(c,prestacao);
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
 if(prestacao){
  const x=await c.query(`INSERT INTO public.prestacao_pagamentos(prestacao_id,data_pagamento,valor,observacao,origem_sistema,origem_atualizado_em) VALUES($1,$2,$3,$4,'PEDIDO_LEGADO_DISTRIBUICAO',NOW()) RETURNING *`,[prestacao.id,d.dataPgto,(d.valor/100).toFixed(2),observacaoPrestacao(aplicacoes.map(a=>a.numero).join(', '),nome,d.observacao,true)]);
  if(x.rowCount!==1||centavosBanco(x.rows[0].valor)!==d.valor)throw Error('Valor original da prestação não conferiu.');
  for(const a of aplicacoes)await c.query('INSERT INTO public.prestacao_pagamento_origens(prestacao_pagamento_id,origem_pagamento_codigo,origem_empresa,origem_saida,origem_pdv) VALUES($1,$2,$3,$4,$5)',[x.rows[0].id,a.codigo,a.empresa,a.saida,a.pdv]);
  const qtd=await c.query('SELECT count(*)::int AS n FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1',[x.rows[0].id]);if(qtd.rows[0].n!==aplicacoes.length)throw Error('Origens da distribuição não conferiram.');
  await fecharPrestacaoNaTransacao(c,prestacao,totaisAntes,d.valor,'CRIAR_PAGAMENTO_DISTRIBUIDO','Pagamento distribuído em '+aplicacoes.length+' pedido(s) em transação PostgreSQL.');
  recibo.prestacaoVinculada=infoPrestacao(prestacao,x.rows[0],d.valor,aplicacoes.length);
 }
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
async function testarPrestacao(ref,refs,prestacaoId,prestacaoFechadaId){
 const assert=require('node:assert/strict');
 const rDireto=await transacao(async c=>{
  const p=await bloquearPrestacao(c,prestacaoId);
  const antes=await conferirPrestacao(c,p);
  const base={...ref,condicao:'V',valor:'1,00',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PRESTACAO',prestacaoId,requisicaoId:crypto.randomUUID()};
  await assert.rejects(()=>operarDiretoNaTransacao(c,'incluir',null,{...base,prestacaoId:prestacaoFechadaId}),/inexistente ou concluída/);
  const a=await operarDiretoNaTransacao(c,'incluir',null,base),b=await operarDiretoNaTransacao(c,'incluir',null,base);
  assert.deepEqual(a.recibo,b.recibo);assert.equal(b.reutilizada,true);assert.equal((await totaisPrestacao(c,prestacaoId)).pago,antes.pago+100);
  const linha=a.detalhe.pagamentos.find(x=>x.codigo===a.recibo.codigo);
  const {prestacaoId:_,...semPrestacao}=base;
  const edicao={...semPrestacao,valor:'2,35',requisicaoId:crypto.randomUUID(),versaoOperacao:linha.versaoOperacao};
  const editado=await operarDiretoNaTransacao(c,'editar',a.recibo.codigo,edicao);
  assert.equal(editado.recibo.prestacaoVinculada.pagamentoId,a.recibo.prestacaoVinculada.pagamentoId);
  assert.equal((await totaisPrestacao(c,prestacaoId)).pago,antes.pago+235);
  const atual=editado.detalhe.pagamentos.find(x=>x.codigo===a.recibo.codigo);
  const del={...ref,requisicaoId:crypto.randomUUID(),versaoOperacao:atual.versaoOperacao};
  const excluido=await operarDiretoNaTransacao(c,'excluir',a.recibo.codigo,del);
  assert.equal((await operarDiretoNaTransacao(c,'excluir',a.recibo.codigo,del)).reutilizada,true);assert.equal(excluido.recibo.prestacaoVinculada.pagamentoId,a.recibo.prestacaoVinculada.pagamentoId);
  assert.deepEqual(await totaisPrestacao(c,prestacaoId),antes);
  return {codigos:[a.recibo.codigo],ids:[base.requisicaoId,edicao.requisicaoId,del.requisicaoId],pagamentosPrestacao:[a.recibo.prestacaoVinculada.pagamentoId]};
 },{testeReversao:true});
 const rDistribuido=await transacao(async c=>{
  const p=await bloquearPrestacao(c,prestacaoId);
  const antes=await conferirPrestacao(c,p);
  const hs=[];for(const rr of refs){const h=await resolverPedido(c,rr),saldo=await conferirSaldo(c,rr,h);hs.push({h,aberto:saldo.total-saldo.lancado});}
  assert.equal(hs[0].h.favorecido,hs[1].h.favorecido);assert.ok(hs.every(x=>x.aberto>1));
  const dist={favorecido:hs[0].h.favorecido,valor:((hs[0].aberto+1)/100).toFixed(2),dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PRESTACAO_DISTRIBUICAO',prestacaoId,pedidos:refs.map((rr,i)=>({...rr,saldoEsperado:(hs[i].aberto/100).toFixed(2)})),requisicaoId:crypto.randomUUID()};
  const distribuido=await distribuirNaTransacao(c,dist),repetido=await distribuirNaTransacao(c,dist);
  assert.equal(repetido.reutilizada,true);assert.deepEqual(distribuido.recibo,repetido.recibo);
  const info=distribuido.recibo.prestacaoVinculada;
  assert.equal(info.quantidadeLancamentos,1);assert.equal(info.quantidadeVinculosTecnicos,2);
  assert.equal((await totaisPrestacao(c,prestacaoId)).pago,antes.pago+hs[0].aberto+1);
  const vinculos=await c.query('SELECT origem_pagamento_codigo FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1 ORDER BY origem_pagamento_codigo',[info.pagamentoId]);
  assert.deepEqual(vinculos.rows.map(x=>Number(x.origem_pagamento_codigo)),distribuido.recibo.aplicacoes.map(x=>x.codigo));
  const primeiro=distribuido.recibo.aplicacoes[0];
  const estorno={distribuicaoId:dist.requisicaoId,codigo:primeiro.codigo,empresa:primeiro.empresa,saida:primeiro.saida,pdv:primeiro.pdv,confirmarEstorno:true,requisicaoId:crypto.randomUUID()};
  await assert.rejects(()=>estornarDistribuicaoNaTransacao(c,{...estorno,saida:123}),/não corresponde/);
  const e=await estornarDistribuicaoNaTransacao(c,estorno),re=await estornarDistribuicaoNaTransacao(c,estorno);
  assert.equal(re.reutilizada,true);assert.deepEqual(e.recibo,re.recibo);assert.deepEqual(await totaisPrestacao(c,prestacaoId),antes);
  await assert.rejects(()=>estornarDistribuicaoNaTransacao(c,{...estorno,requisicaoId:crypto.randomUUID()}),/já foi estornada/);
  return {codigos:distribuido.recibo.aplicacoes.map(x=>x.codigo),ids:[dist.requisicaoId,estorno.requisicaoId],pagamentosPrestacao:[info.pagamentoId]};
 },{testeReversao:true});
 const out={prestacaoId,codigos:[...rDireto.pagamento.codigos,...rDistribuido.pagamento.codigos],ids:[...rDireto.pagamento.ids,...rDistribuido.pagamento.ids],pagamentosPrestacao:[...rDireto.pagamento.pagamentosPrestacao,...rDistribuido.pagamento.pagamentosPrestacao],direto:true,edicao:true,exclusao:true,prestacaoFechadaProtegida:true,distribuidoUnico:true,estornoConjunto:true,origensConferidas:true,totaisConferidos:true,reenvioIdempotente:true};
 const x=await pool.query('SELECT (SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::int[])) pagamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=ANY($2::uuid[])) operacoes,(SELECT count(*) FROM public.prestacao_pagamentos WHERE id=ANY($3::int[])) prestacoes,(SELECT count(*) FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=ANY($3::int[])) origens',[out.codigos,out.ids,out.pagamentosPrestacao]);
 assert.ok(Object.values(x.rows[0]).every(n=>Number(n)===0));
 return {...out,semPersistencia:true};
}
// Estorno de um grupo: o recibo original é a fonte de verdade. Um único
// pedido não pode ser excluído isoladamente da distribuição.
function normalizarEstorno(p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['distribuicaoId','codigo','empresa','saida','pdv','confirmarEstorno','requisicaoId'].includes(k)))throw erroDireto('Campos inválidos para estorno da distribuição.');
 if(!uuid.test(p.requisicaoId||'')||!uuid.test(p.distribuicaoId||'')||p.confirmarEstorno!==true)throw erroDireto('Confirme a distribuição original e o identificador da requisição.');
 const d={distribuicaoId:p.distribuicaoId.toLowerCase(),codigo:inteiroExato(p.codigo,'código',{positivo:true}),empresa:inteiroExato(p.empresa??-1,'empresa'),saida:inteiroExato(p.saida,'saída',{positivo:true}),pdv:inteiroExato(p.pdv??0,'PDV')};
 return {d,id:p.requisicaoId.toLowerCase(),hash:crypto.createHash('sha256').update(JSON.stringify(['estorno-distribuicao-v1',d])).digest('hex')};
}
async function estornarDistribuicaoNaTransacao(c,payload){
 const {d,id,hash}=normalizarEstorno(payload);
 const anterior=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1::uuid',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador de requisição já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  const recibo=anterior.rows[0].recibo;
  return {recibo,reutilizada:true,detalhe:await detalheNaTransacao(c,recibo)};
 }
 const origem=await c.query("SELECT recibo FROM "+OPERACOES+" WHERE requisicao_id=$1::uuid AND acao='distribuir'",[d.distribuicaoId]);
 const original=origem.rows[0]?.recibo,aplicacoes=original?.aplicacoes;
 if(origem.rowCount!==1||!Array.isArray(aplicacoes)||!aplicacoes.length||!aplicacoes.some(a=>a.codigo===d.codigo&&a.empresa===d.empresa&&a.saida===d.saida&&a.pdv===d.pdv))throw erroDireto('Distribuição original não corresponde ao pagamento selecionado.',409);
 const ja=await c.query("SELECT 1 FROM "+OPERACOES+" WHERE acao='excluir' AND recibo->>'distribuicaoOriginal'=$1",[d.distribuicaoId]);
 if(ja.rowCount)throw erroDireto('Esta distribuição já foi estornada.',409);
 const info=original.prestacaoVinculada,prestacao=await bloquearPrestacao(c,info?.id);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const totaisAntes=await conferirPrestacao(c,prestacao);
 const codigos=aplicacoes.map(a=>a.codigo);
 if(new Set(codigos).size!==codigos.length)throw erroDireto('Distribuição original contém códigos repetidos.',409);
 const diretos=await c.query('SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=ANY($1::bigint[])',[codigos]);
 if(diretos.rowCount)throw erroDireto('A distribuição possui vínculo direto inesperado; revisão necessária.',409);
 const origens=await c.query('SELECT * FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=ANY($1::bigint[])',[codigos]);
 if(!info&&origens.rowCount)throw erroDireto('Distribuição possui vínculos não registrados no recibo.',409);
 if(info){
  const r=await c.query('SELECT *,data_pagamento::text AS data_iso FROM public.prestacao_pagamentos WHERE id=$1 AND prestacao_id=$2',[info.pagamentoId,info.id]),pg=r.rows[0];
  const total=centavosBanco(original.valorRecebido);
  if(r.rowCount!==1||pg.origem_sistema!=='PEDIDO_LEGADO_DISTRIBUICAO'||pg.origem_pagamento_codigo!==null||pg.credito_origem_id!==null||pg.data_iso!==original.dataPgto||centavosBanco(pg.valor)!==total||origens.rowCount!==aplicacoes.length)throw erroDireto('Pagamento original da prestação diverge do recibo.',409);
  for(const a of aplicacoes){
   const matches=origens.rows.filter(o=>Number(o.origem_pagamento_codigo)===a.codigo);
   const o=matches[0];
   if(matches.length!==1||Number(o.prestacao_pagamento_id)!==info.pagamentoId||o.origem_empresa==null||o.origem_saida==null||o.origem_pdv==null||Number(o.origem_empresa)!==a.empresa||Number(o.origem_saida)!==a.saida||Number(o.origem_pdv)!==a.pdv)throw erroDireto('Origem da distribuição divergente; estorno bloqueado.',409);
  }
  const todas=await c.query('SELECT count(*)::int AS n FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1',[info.pagamentoId]);
  if(todas.rows[0].n!==aplicacoes.length)throw erroDireto('Prestação contém outras origens; estorno bloqueado.',409);
  const credito=await c.query("SELECT 1 FROM public.prestacao_creditos_fornecedor WHERE pagamento_destino_id=$1 AND status='UTILIZADO'",[info.pagamentoId]);
  if(credito.rowCount)throw erroDireto('Pagamento da prestação vinculado a crédito utilizado.',409);
 }
 const plano=[];let total=0,anchor=null;
 for(const a of aplicacoes){
  const h=await resolverPedido(c,a),saldo=await conferirSaldo(c,a,h),pg=saldo.ativos.find(x=>x.codigo===a.codigo);
  if(h.favorecido!==original.cliente.favorecido||!pg||pg.condicao!=='V'||pg.pago!=='S'||pg.classificacao!=='direto'||pg.versao_operacao!=null||pg.data_pgto_iso!==original.dataPgto||String(pg.observacao??'')!==String(original.observacao??'')||centavosBanco(pg.valor)!==centavosBanco(a.valorAplicado))throw erroDireto('Pagamento distribuído mudou ou não está disponível para estorno.',409);
  const valor=centavosBanco(pg.valor);total+=valor;plano.push({a,h,saldo,valor});
  if(a.codigo===d.codigo)anchor=h;
 }
 if(total!==centavosBanco(original.valorRecebido))throw erroDireto('Valor original da distribuição diverge da soma dos pagamentos.',409);
 if(info){
  const delOrigens=await c.query('DELETE FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1 RETURNING id',[info.pagamentoId]);
  const delPg=await c.query('DELETE FROM public.prestacao_pagamentos WHERE id=$1 RETURNING id',[info.pagamentoId]);
  if(delOrigens.rowCount!==aplicacoes.length||delPg.rowCount!==1)throw Error('Estorno da prestação incompleto.');
 }
 const atualizadas=[];
 for(const {a,h,saldo,valor} of plano){
  try{await alterarNaTransacao(c,a.codigo,{numero_pedido:h.numero_pedido},{excluir:true});}
  catch(e){if(!e.code&&/Pagamento histórico ou vinculado|Alteração de cheque|Cheque encaminhado|fora do fluxo/.test(e.message))throw erroDireto(e.message,409);throw e;}
  const novo=await conferirSaldo(c,a,h);
  if(novo.lancado!==saldo.lancado-valor)throw Error('Saldo do pedido não conferiu após estorno.');
  atualizadas.push({...a,codigoCarrada:novo.detalhe.pedido.carradaAtual?.codigo??null,saldoAposEstorno:(novo.total-novo.lancado)/100});
 }
 if(prestacao)await fecharPrestacaoNaTransacao(c,prestacao,totaisAntes,-total,'DELETAR_PAGAMENTO_DISTRIBUIDO','Estorno completo da distribuição '+d.distribuicaoId+' (transação PostgreSQL).');
 const recibo={requisicaoId:id,acao:'excluir',distribuicaoOriginal:d.distribuicaoId,codigo:d.codigo,numeroPedido:anchor.numero_pedido,empresa:d.empresa,saida:d.saida,pdv:d.pdv,valorEstornado:total/100,aplicacoes:atualizadas};
 if(info)recibo.prestacaoVinculada=info;
 await guardarRecibo(c,id,hash,recibo);
 return {recibo,reutilizada:false,detalhe:await detalheNaTransacao(c,recibo)};
}
async function estornarDistribuicao(payload,opcoes={}){
 const r=await transacao(c=>estornarDistribuicaoNaTransacao(c,payload),opcoes);
 return r.pagamento;
}
async function buscarDistribuicoesPorCodigos(codigos){
 if(!Array.isArray(codigos)||!codigos.length)return new Map();
 const res=await pool.query(`SELECT (a->>'codigo')::int AS codigo, o.requisicao_id::text AS id,
 o.recibo->'valorRecebido' AS valor, jsonb_array_length(o.recibo->'aplicacoes') AS quantidade,
 o.recibo->'prestacaoVinculada' AS prestacao
 FROM erp_operacional.pagamentos_v2_operacoes o
 CROSS JOIN LATERAL jsonb_array_elements(o.recibo->'aplicacoes') a
 WHERE o.acao='distribuir' AND (a->>'codigo')::int=ANY($1::int[])
 AND NOT EXISTS(SELECT 1 FROM erp_operacional.pagamentos_v2_operacoes e WHERE e.acao='excluir' AND e.recibo->>'distribuicaoOriginal'=o.requisicao_id::text)`,[codigos]);
 const mapa=new Map();
 for(const r of res.rows){if(mapa.has(r.codigo))throw Error('Pagamento em mais de uma distribuição.');mapa.set(r.codigo,{id:r.id,valor:Number(r.valor),quantidade:r.quantidade,prestacaoId:r.prestacao?.id??null,prestacaoTitulo:r.prestacao?.titulo??null});}
 return mapa;
}
// Encaminhamentos novos: preservar cabeçalhos e escolhas Firebird imutáveis.
const ENCAM='erp_operacional.cheques_encaminhamentos_v2';
const ESCOLHAS='erp_operacional.cheques_encaminhamentos_itens_v2';
async function prepararEncaminhamentos(c){
 await c.query(`CREATE TABLE IF NOT EXISTS ${ENCAM} (
  codigo integer PRIMARY KEY,data date NOT NULL,descricao text NOT NULL,favorecido integer NOT NULL,
  requisicao_id uuid NOT NULL UNIQUE,hash text NOT NULL,recibo jsonb NOT NULL,criado_em timestamptz NOT NULL DEFAULT now()
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS ${ESCOLHAS} (
  codigo integer PRIMARY KEY,carrada_pedidos_pgto_cod integer NOT NULL UNIQUE REFERENCES erp_operacional.pagamentos_v2(codigo),
  cheque_encaminha_cod integer NOT NULL REFERENCES ${ENCAM}(codigo),valor numeric(15,2) NOT NULL CHECK(valor>0),
  versao_anterior uuid NOT NULL
 )`);
 await c.query('ALTER TABLE '+ENCAM+' ADD COLUMN IF NOT EXISTS estornado_em timestamptz, ADD COLUMN IF NOT EXISTS estorno_requisicao_id uuid REFERENCES '+OPERACOES+'(requisicao_id), ADD COLUMN IF NOT EXISTS motivo_estorno text');
 await c.query('ALTER TABLE '+ENCAM+' ADD COLUMN IF NOT EXISTS fornecedor_id integer REFERENCES public.fornecedores(id), ALTER COLUMN favorecido DROP NOT NULL');
 const identidade=await c.query("SELECT 1 FROM pg_constraint WHERE conrelid='erp_operacional.cheques_encaminhamentos_v2'::regclass AND conname='cheques_enc_v2_fornecedor_exclusivo'");
 if(!identidade.rowCount)await c.query('ALTER TABLE '+ENCAM+' ADD CONSTRAINT cheques_enc_v2_fornecedor_exclusivo CHECK ((favorecido IS NOT NULL) <> (fornecedor_id IS NOT NULL))');
 await c.query('ALTER TABLE '+ESCOLHAS+' ADD COLUMN IF NOT EXISTS estornado_em timestamptz, ADD COLUMN IF NOT EXISTS versao_encaminhada uuid, ADD COLUMN IF NOT EXISTS snapshot jsonb');
 await c.query('CREATE UNIQUE INDEX IF NOT EXISTS uq_cheque_enc_v2_ativo ON '+ESCOLHAS+'(carrada_pedidos_pgto_cod) WHERE estornado_em IS NULL');
 await c.query('ALTER TABLE '+ESCOLHAS+' DROP CONSTRAINT IF EXISTS cheques_encaminhamentos_itens_v2_carrada_pedidos_pgto_cod_key');
 await c.query('CREATE INDEX IF NOT EXISTS ix_cheques_enc_v2_grupo ON '+ESCOLHAS+'(cheque_encaminha_cod)');
 for(const [t,orig,seq] of [[ENCAM,'GEORGE_CHEQUES_ENCAMINHA','cheques_encaminhamentos_v2_codigo_seq'],[ESCOLHAS,'GEORGE_CHEQUES_ESCOLHA','cheques_encaminhamentos_itens_v2_codigo_seq']]){
  const r=await c.query("SELECT to_regclass('erp_operacional."+seq+"') IS NOT NULL AS existe");
  if(!r.rows[0].existe){
   const max=await limiteEncaminhamento(c,t,orig);
   if(max>=2147483647)throw Error('Limite de encaminhamentos esgotado.');
   await c.query('CREATE SEQUENCE erp_operacional.'+seq+' AS integer START WITH '+(max+1)+' NO CYCLE');
  }
 }
}
async function limiteEncaminhamento(c,t,orig){
 return Number((await c.query('SELECT GREATEST(0, (SELECT max(codigo) FROM '+t+'), (SELECT max("CODIGO") FROM '+ORIGEM+'."'+orig+'")) AS maior')).rows[0].maior);
}
async function codigoEncaminhamento(c,t,orig,seq){
 const max=await limiteEncaminhamento(c,t,orig);
 const codigo=Number((await c.query("SELECT nextval('erp_operacional."+seq+"') AS codigo")).rows[0].codigo);
 if(!Number.isSafeInteger(codigo)||codigo<=max||codigo>2147483647)throw Error('Sequência de encaminhamentos divergente.');
 return codigo;
}
function normalizarEncaminhamento(p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['data','fornecedorId','fornecedorPostgresId','observacao','cheques','requisicaoId','prestacaoId','saldoEsperado','confirmarSemPrestacao'].includes(k))||!uuid.test(p.requisicaoId||''))throw erroDireto('Requisição UUID e dados do encaminhamento obrigatórios.');
 const data=p.data,dt=new Date(data+'T00:00:00Z');
 if(typeof data!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(data)||!Number.isFinite(+dt)||dt.toISOString().slice(0,10)!==data||Number(data.slice(0,4))<1900)throw erroDireto('Data inválida.');
 if((p.fornecedorId!=null)===(p.fornecedorPostgresId!=null))throw erroDireto('Informe uma única identidade de fornecedor.');
 const fornecedorId=p.fornecedorId!=null?inteiroExato(p.fornecedorId,'fornecedor',{positivo:true}):null,fornecedorPostgresId=p.fornecedorPostgresId!=null?inteiroExato(p.fornecedorPostgresId,'fornecedor PostgreSQL',{positivo:true}):null,observacao=p.observacao??'';
 if(typeof observacao!=='string'||observacao.length>100||!Array.isArray(p.cheques)||p.cheques.length<1||p.cheques.length>200)throw erroDireto('Informe de 1 a 200 cheques e observação de até 100 caracteres.');
 const cheques=p.cheques.map(x=>{
  if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['codigo','versaoOperacao','valorEsperado'].includes(k))||!uuid.test(x.versaoOperacao||''))throw erroDireto('Releia os cheques: versão obrigatória.',409);
  return {codigo:inteiroExato(x.codigo,'cheque',{positivo:true}),versao:x.versaoOperacao.toLowerCase(),centavos:centavosExatos(x.valorEsperado)};
 }).sort((a,b)=>a.codigo-b.codigo);
 if(new Set(cheques.map(x=>x.codigo)).size!==cheques.length)throw erroDireto('Cheques repetidos.');
 const d=fornecedorPostgresId==null?{data,fornecedorId,observacao,cheques}:{data,fornecedorPostgresId,observacao,cheques};
 if(p.prestacaoId!=null){
  if(p.confirmarSemPrestacao!=null)throw erroDireto('Escolha apenas uma opção de prestação.');
  d.prestacaoId=inteiroExato(p.prestacaoId,'prestação',{positivo:true});d.saldoEsperado=centavosExatos(p.saldoEsperado);
 }else if(p.confirmarSemPrestacao===true&&p.saldoEsperado==null)d.confirmarSemPrestacao=true;
 else if(p.saldoEsperado!=null||p.confirmarSemPrestacao!=null)throw erroDireto('Escolha uma prestação ou confirme sem vínculo.');
 const id=p.requisicaoId.toLowerCase(),hash=crypto.createHash('sha256').update(JSON.stringify(['cheques-encaminhamento-v1',d])).digest('hex');
 return {d,id,hash};
}
function txConsultaCheque(c){
 return {query:async(sql,params=[],opts={})=>{const q=require('../legado/postgres-leitura/query').prepare(sql,params,ORIGEM,{v2:true,vendedores:true,cheques:true,...opts});return (await c.query(q.text,q.values)).rows;}};
}
const ORIGEM_CHEQUE='PEDIDO_LEGADO_CHEQUE';
async function listarFornecedoresPostgresCheque(){
 const r=await pool.query(`SELECT f.id,f.nome,count(p.id) FILTER(WHERE p.status='ABERTA')::int AS abertas FROM public.fornecedores f LEFT JOIN public.prestacoes p ON p.fornecedor_id=f.id
 WHERE f.id>0 AND trim(coalesce(f.nome,''))<>'' GROUP BY f.id,f.nome ORDER BY (count(p.id) FILTER(WHERE p.status='ABERTA')>0) DESC,upper(f.nome),f.id`);
 return r.rows.map(v=>({id:Number(v.id),nome:v.nome,abertas:Number(v.abertas)}));
}
async function listarPrestacoesEncaminhamento(codigo,nativo=false){
 const fornecedorId=inteiroExato(codigo,'fornecedor',{positivo:true});
 const r=await pool.query(nativo?'SELECT id FROM public.fornecedores WHERE id=$1':'SELECT id FROM public.fornecedores WHERE referencia_firebird=$1',[fornecedorId]);
 if(r.rowCount!==1)return {mapeado:false,dados:[]};
 const x=await pool.query(`SELECT p.id,p.titulo,p.saldo_restante::text AS saldo FROM public.prestacoes p WHERE p.fornecedor_id=$1 AND p.status='ABERTA'
 AND p.saldo_restante>0 AND p.total_material=COALESCE((SELECT sum(i.total_item) FROM public.prestacao_itens i WHERE i.prestacao_id=p.id),0)
 AND p.total_pago=COALESCE((SELECT sum(g.valor) FROM public.prestacao_pagamentos g WHERE g.prestacao_id=p.id),0)
 AND p.saldo_restante=p.total_material-p.total_pago
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_creditos_fornecedor cr WHERE cr.prestacao_origem_id=p.id AND cr.status IN ('PENDENTE','UTILIZADO'))
 ORDER BY p.id DESC`,[r.rows[0].id]);
 return {mapeado:true,dados:x.rows.map(v=>({id:Number(v.id),titulo:v.titulo||'',saldo:v.saldo}))};
}
async function conferirFornecedorPrestacao(c,p,fornecedor){
 const f=await c.query('SELECT id FROM public.fornecedores WHERE referencia_firebird=$1 FOR SHARE',[fornecedor]);
 if(f.rowCount!==1||Number(f.rows[0].id)!==Number(p.fornecedor_id))throw erroDireto('Prestação não pertence ao fornecedor selecionado ou referência ambígua.',409);
}
async function origensCheques(c,rows){
 const origens=[];
 for(const p of rows){
  if(p.classificacao==='financeiro_cliente'){
   const l=await conferirCreditoChequeMovimento(c,p);
   const historico=p.codigo_historico!=null?{origemHistorica:true,codVenda:p.venda_historica}:{};
   origens.push({codigo:p.codigo,empresa:null,saida:null,pdv:null,clienteId:p.cliente_id,creditoLancamentoId:Number(l.id),...historico});continue;
  }
  if(p.codigo_historico!=null){
   // O cheque físico pode ter uma venda antiga sem mapeamento de pedido.
   // A origem financeira é o código do cheque, já verificado e único.
   // Só associe a referência técnica se o mapeamento canônico for válido.
   const refs=await c.query(`SELECT m.empresa_origem AS empresa,m.saida_origem AS saida,m.pdv_origem AS pdv
    FROM erp_operacional.mapa_numero_pedido m JOIN erp_operacional.pedidos_v2 h USING(numero_pedido)
    WHERE m.numero_pedido=$1 AND h.favorecido=$2 AND h.situacao='N'
    AND EXISTS(SELECT 1 FROM ${ORIGEM}."GEORGE_VENDAS" v WHERE v."CODIGO"=$3 AND trim(convert_from(v."NUMERO",'LATIN1'))=trim(m.numero_original))`,[p.numero_pedido,p.cliente_venda,p.venda_historica]);
   const ref=refs.rows[0],mapeado=refs.rowCount===1&&Object.values(ref).every(v=>v!=null&&Number.isSafeInteger(Number(v)))&&Number(ref.saida)>0;
   origens.push({codigo:p.codigo,empresa:mapeado?Number(ref.empresa):null,saida:mapeado?Number(ref.saida):null,pdv:mapeado?Number(ref.pdv):null,origemHistorica:true,codVenda:p.venda_historica});
   continue;
  }
  const refs=await c.query(`SELECT m.empresa_origem AS empresa,m.saida_origem AS saida,m.pdv_origem AS pdv FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=$1
 UNION ALL SELECT -1,h.saida_compat,0 FROM erp_operacional.pedidos_v2 h WHERE h.numero_pedido=$1 AND NOT EXISTS(SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido)`,[p.numero_pedido]);
  const ref=refs.rows[0];
  if(refs.rowCount!==1||!Object.values(ref).every(v=>v!=null&&Number.isSafeInteger(Number(v)))||Number(ref.saida)<=0)throw erroDireto('Referência técnica do cheque ausente ou ambígua.',409);
  for(const k of ['empresa','saida','pdv'])ref[k]=Number(ref[k]);
  const h=await resolverPedido(c,ref);
  if(h.numero_pedido!==p.numero_pedido||h.favorecido!==p.cliente_id)throw erroDireto('Referência técnica do cheque divergente.',409);
  origens.push({codigo:p.codigo,...ref});
 }
 return origens;
}
async function vincularPrestacaoCheque(c,p,antes,d,codigo,soma,rows){
 const origens=await origensCheques(c,rows);
 const x=await c.query(`INSERT INTO public.prestacao_pagamentos(prestacao_id,data_pagamento,valor,observacao,origem_sistema,origem_atualizado_em)
 VALUES($1,$2,$3,$4,$5,NOW()) RETURNING *`,[p.id,d.data,(soma/100).toFixed(2),('Encaminhamento de cheques #'+codigo+' | '+d.observacao).slice(0,500),ORIGEM_CHEQUE]);
 if(x.rowCount!==1||centavosBanco(x.rows[0].valor)!==soma)throw Error('Pagamento da prestação não conferiu.');
 for(const a of origens)await c.query('INSERT INTO public.prestacao_pagamento_origens(prestacao_pagamento_id,origem_pagamento_codigo,origem_empresa,origem_saida,origem_pdv) VALUES($1,$2,$3,$4,$5)',[x.rows[0].id,a.codigo,a.empresa,a.saida,a.pdv]);
 await fecharPrestacaoNaTransacao(c,p,antes,soma,'CRIAR_PAGAMENTO_PEDIDO','Encaminhamento de cheques #'+codigo+' (PostgreSQL).');
 return {...infoPrestacao(p,x.rows[0],soma,origens.length),fornecedorId:Number(p.fornecedor_id),origens,saldoAntes:antes.saldo/100,saldoApos:(antes.saldo-soma)/100};
}
async function conferirVinculoCheque(c,g,p){
 const a=g.recibo.prestacaoVinculada;
 if(!a)return null;
 if(!p||Number(p.id)!==a.id||Number(p.fornecedor_id)!==a.fornecedorId)throw erroDireto('Fornecedor da prestação diverge do comprovante.',409);
 if(g.fornecedor_id!=null){
  if(Number(g.fornecedor_id)!==Number(p.fornecedor_id)||Number(g.recibo.fornecedorPostgres?.id)!==Number(g.fornecedor_id))throw erroDireto('Identidade PostgreSQL do fornecedor diverge do comprovante.',409);
 }else await conferirFornecedorPrestacao(c,p,g.favorecido);
 const r=await c.query('SELECT *,data_pagamento::text AS data_iso FROM public.prestacao_pagamentos WHERE id=$1 FOR UPDATE',[a.pagamentoId]),x=r.rows[0];
 const m=await c.query('SELECT origem_pagamento_codigo AS codigo,origem_empresa AS empresa,origem_saida AS saida,origem_pdv AS pdv FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1 ORDER BY origem_pagamento_codigo',[a.pagamentoId]);
 const itens=await c.query('SELECT carrada_pedidos_pgto_cod AS codigo,valor FROM '+ESCOLHAS+' WHERE cheque_encaminha_cod=$1 AND estornado_em IS NULL ORDER BY carrada_pedidos_pgto_cod',[g.codigo]);
 const iguais=(m.rows.length===a.origens?.length&&m.rows.every((v,i)=>['codigo','empresa','saida','pdv'].every(k=>a.origens[i][k]===null?v[k]==null:v[k]!=null&&Number(v[k])===a.origens[i][k])));
 if(r.rowCount!==1||x.origem_sistema!==ORIGEM_CHEQUE||Number(x.prestacao_id)!==a.id||x.origem_pagamento_codigo!=null||x.credito_origem_id!=null||x.data_iso!==g.data_iso||centavosBanco(x.valor)!==centavosBanco(g.recibo.valorTotal)||centavosBanco(a.valorTotal)!==centavosBanco(x.valor)||!iguais||itens.rowCount!==g.recibo.quantidade||itens.rowCount!==m.rowCount||itens.rows.some((v,i)=>Number(v.codigo)!==Number(m.rows[i].codigo))||itens.rows.reduce((n,v)=>n+centavosBanco(v.valor),0)!==centavosBanco(x.valor))throw erroDireto('Vínculo do encaminhamento diverge do comprovante; revisão necessária.',409);
 return a;
}
async function encaminharChequesNaTransacao(c,p){
 const {d,id,hash}=normalizarEncaminhamento(p);
 const anterior=await c.query('SELECT hash,recibo FROM '+ENCAM+' WHERE requisicao_id=$1',[id]);
 if(anterior.rowCount){
  if(anterior.rows[0].hash!==hash)throw erroDireto('Identificador já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
  return {...anterior.rows[0].recibo,reutilizada:true};
 }
 if(!d.prestacaoId&&!d.confirmarSemPrestacao)throw erroDireto('Selecione a prestação ou confirme encaminhamento sem vínculo.',409);
 const prestacao=await bloquearPrestacao(c,d.prestacaoId);
 await bloquearDependenciasCheque(c);
 const antes=await conferirPrestacao(c,prestacao);
 if(prestacao){
  if(d.fornecedorPostgresId!=null){if(Number(prestacao.fornecedor_id)!==d.fornecedorPostgresId)throw erroDireto('Prestação não pertence ao fornecedor selecionado.',409);}
  else await conferirFornecedorPrestacao(c,prestacao,d.fornecedorId);
  if(antes.saldo!==d.saldoEsperado)throw erroDireto('Saldo da prestação mudou; releia.',409);
 }
 const tx=txConsultaCheque(c);
 let fornecedorPostgres=null;
 if(d.fornecedorPostgresId!=null){
  const f=await c.query("SELECT id,nome FROM public.fornecedores WHERE id=$1 AND trim(coalesce(nome,''))<>'' FOR SHARE",[d.fornecedorPostgresId]);
  if(f.rowCount!==1)throw erroDireto('Fornecedor PostgreSQL não encontrado.',409);
  fornecedorPostgres={id:Number(f.rows[0].id),nome:f.rows[0].nome};
 }else{
  const fornecedor=await tx.query("SELECT F.FAVORECIDO FROM FAVORECIDOS F WHERE F.FAVORECIDO=? AND F.TIPOFAVORECIDO=2 AND F.DESATIVADO='N'",[d.fornecedorId]);
  if(fornecedor.length!==1)throw erroDireto('Fornecedor não encontrado, inativo ou ambíguo.',409);
 }
 const ids=d.cheques.map(x=>x.codigo);
 const r=await c.query(`SELECT p.*,o."CODIGO" AS codigo_historico,o."COD_VENDA" AS venda_historica,v."FAVORECIDO" AS cliente_venda
 FROM erp_operacional.pagamentos_v2 p
 LEFT JOIN erp_operacional.pedidos_v2 h ON h.numero_pedido=p.numero_pedido AND h.favorecido=p.cliente_id AND h.situacao='N'
 LEFT JOIN ${ORIGEM}."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=p.codigo
 LEFT JOIN ${ORIGEM}."GEORGE_VENDAS" v ON v."CODIGO"=o."COD_VENDA"
 WHERE p.codigo=ANY($1::integer[]) AND p.condicao='C' AND p.pago='N' AND p.data_pgto IS NULL
 AND ((o."CODIGO" IS NULL AND p.versao_operacao IS NOT NULL AND ((p.classificacao='direto' AND h.numero_pedido IS NOT NULL) OR (p.classificacao='financeiro_cliente' AND p.numero_pedido IS NULL AND p.cliente_id>0)))
 OR (${chequeHistorico.origemValida('p','o',ORIGEM)} AND ${chequeHistorico.semDependencias('p','o',ORIGEM)} AND v."FAVORECIDO">0))
 AND ${chequeHistorico.semEncaminhamentoOriginal("p",ORIGEM)}
 AND NOT EXISTS(SELECT 1 FROM ${ESCOLHAS} i WHERE i.carrada_pedidos_pgto_cod=p.codigo AND i.estornado_em IS NULL)
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamentos pp WHERE pp.origem_pagamento_codigo=p.codigo)
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamento_origens pp WHERE pp.origem_pagamento_codigo=p.codigo)
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=p.codigo::text AND p.classificacao<>'financeiro_cliente')
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.tipo='BAIXA_PARA_CREDITO' AND l.cancelado_em IS NULL AND (
   EXISTS(SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido AND m.empresa_origem=l.origem_empresa AND m.saida_origem=l.origem_saida AND m.pdv_origem=l.origem_pdv)
   OR (NOT EXISTS(SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido) AND l.origem_empresa=-1 AND l.origem_saida=h.saida_compat AND l.origem_pdv=0)))
 ORDER BY p.codigo FOR UPDATE OF p`,[ids]);
 // Leia a elegibilidade legada novamente, DENTRO dos locks da gravação.
 // A venda, o comprador/vendedor reais e a versão/saldo devem conferir.
 const historicos=new Map();
 if(r.rows.some(x=>x.codigo_historico!=null)){
  const estoque=await require('../legado/postgres-leitura/cheques.service').listarCheques({disponiveis:true,codigosInternos:ids},tx);
  for(const x of estoque)if(x.disponivelEncaminhamento&&x.codVenda!=null){
   if(historicos.has(x.codigo))throw erroDireto('Cheque histórico com origem ambígua.',409);
   historicos.set(x.codigo,x);
  }
 }
 if(r.rowCount!==ids.length||r.rows.some((x,i)=>x.codigo!==d.cheques[i].codigo||
  (x.codigo_historico!=null?(historicos.get(x.codigo)?.versaoEncaminhamento!==d.cheques[i].versao||historicos.get(x.codigo)?.codVenda!==x.venda_historica||historicos.get(x.codigo)?.clienteId!==x.cliente_venda):x.versao_operacao!==d.cheques[i].versao)||
  centavosBanco(x.valor)!==d.cheques[i].centavos))throw erroDireto('Cheque histórico, vinculado, indisponível ou desatualizado. Releia a consulta.',409);
 const creditos=[];
 for(const x of r.rows)if(x.classificacao==='financeiro_cliente'){
  const l=await conferirCreditoChequeMovimento(c,x);
  if(d.data<l.data_iso)throw erroDireto('Encaminhamento anterior ao recebimento do cheque do crédito.',409);
  creditos.push({codigo:x.codigo,lancamentoId:Number(l.id),clienteId:x.cliente_id,valor:centavosBanco(l.valor_credito)/100});
 }
 const soma=d.cheques.reduce((a,x)=>a+x.centavos,0);
 if(!Number.isSafeInteger(soma))throw erroDireto('Total fora do limite seguro.');
 if(prestacao&&soma>antes.saldo)throw erroDireto('Valor dos cheques supera o saldo da prestação.',409);
 const clientes=[...new Set(r.rows.map(x=>x.codigo_historico!=null?x.cliente_venda:x.cliente_id))];
 const nomes=await tx.query('SELECT F.FAVORECIDO,F.NOME FROM FAVORECIDOS F WHERE F.FAVORECIDO IN ('+clientes.map(()=>'?').join(',')+')',clientes);
 if(nomes.length!==clientes.length||new Set(nomes.map(x=>x.favorecido)).size!==clientes.length)throw erroDireto('Cadastro de cliente ambíguo ou ausente.',409);
 const codigo=await codigoEncaminhamento(c,ENCAM,'GEORGE_CHEQUES_ENCAMINHA','cheques_encaminhamentos_v2_codigo_seq');
 const recibo={codigo,quantidade:ids.length,valorTotal:soma/100,requisicaoId:id};
 if(fornecedorPostgres)recibo.fornecedorPostgres=fornecedorPostgres;
 if(creditos.length)recibo.creditosCliente=creditos;
 await c.query('INSERT INTO '+ENCAM+'(codigo,data,descricao,favorecido,requisicao_id,hash,recibo,fornecedor_id) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)',[codigo,d.data,d.observacao,d.fornecedorId??null,id,hash,JSON.stringify(recibo),d.fornecedorPostgresId??null]);
 for(const x of d.cheques){
  const p=r.rows.find(v=>v.codigo===x.codigo),versao=crypto.randomUUID();
  const historico=p.codigo_historico!=null,clienteId=historico?p.cliente_venda:p.cliente_id;
  const snapshot={codigo:p.codigo,numeroCheque:p.numero_cheque,titularCheque:p.titular_cheque,dataVencimento:p.data_vencimento,cliente:nomes.find(v=>v.favorecido===clienteId)?.nome,clienteId,numeroPedido:historico?historicos.get(p.codigo)?.numeroPedido:p.numero_pedido,valor:x.centavos/100};
  if(historico){snapshot.origemHistorica=true;snapshot.codVenda=p.venda_historica;snapshot.numeroPedidoOperacional=p.numero_pedido;}
  const escolha=await codigoEncaminhamento(c,ESCOLHAS,'GEORGE_CHEQUES_ESCOLHA','cheques_encaminhamentos_itens_v2_codigo_seq');
  await c.query('INSERT INTO '+ESCOLHAS+'(codigo,carrada_pedidos_pgto_cod,cheque_encaminha_cod,valor,versao_anterior,versao_encaminhada,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[escolha,x.codigo,codigo,(x.centavos/100).toFixed(2),x.versao,versao,JSON.stringify(snapshot)]);
  const changed=await c.query("UPDATE erp_operacional.pagamentos_v2 SET pago='C',versao_operacao=$2 WHERE codigo=$1 AND pago='N' AND versao_operacao IS NOT DISTINCT FROM $3::uuid RETURNING codigo",[x.codigo,versao,p.versao_operacao]);
  if(changed.rowCount!==1)throw Error('Mudança de situação não conferiu.');
 }
 if(prestacao){
  recibo.prestacaoVinculada=await vincularPrestacaoCheque(c,prestacao,antes,d,codigo,soma,r.rows);
  await c.query('UPDATE '+ENCAM+' SET recibo=$2::jsonb WHERE codigo=$1',[codigo,JSON.stringify(recibo)]);
 }
 const ver=await tx.query('SELECT GVP.CODIGO,GVP.PAGO,GVP.DATA_PGTO,GVP.VALOR FROM GEORGE_CHEQUES_ESCOLHA E JOIN GEORGE_VENDAS_PGTO GVP ON GVP.CODIGO=E.CARRADA_PEDIDOS_PGTO_COD WHERE E.CHEQUE_ENCAMINHA_COD=? ORDER BY GVP.CODIGO',[codigo]);
 if(ver.length!==ids.length||ver.some((x,i)=>x.codigo!==ids[i]||x.pago!=='C'||x.data_pgto!=null||centavosBanco(x.valor)!==d.cheques[i].centavos))throw Error('Encaminhamento não conferiu na projeção.');
 return {...recibo,reutilizada:false};
}
async function encaminharCheques(p,opcoes={}){
 return (await transacao(c=>encaminharChequesNaTransacao(c,p),opcoes)).pagamento;
}
// O estorno não apaga o comprovante nem a associação original. A escolha
// estornada fica auditável, mas não participa mais da projeção de cheques.
function normalizarEstornoEncaminhamento(codigo,p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['requisicaoId','encaminhamentoId','quantidadeEsperada','valorEsperado','motivo','confirmarEstorno'].includes(k))||!uuid.test(p.requisicaoId||'')||!uuid.test(p.encaminhamentoId||'')||p.confirmarEstorno!==true)throw erroDireto('Confirme o estorno integral e informe o identificador.');
 const motivo=typeof p.motivo==='string'?p.motivo.trim():'';
 if(!motivo||motivo.length>500)throw erroDireto('Informe o motivo do estorno (até 500 caracteres).');
 const d={codigo:inteiroExato(codigo,'encaminhamento',{positivo:true}),encaminhamentoId:p.encaminhamentoId.toLowerCase(),quantidade:inteiroExato(p.quantidadeEsperada,'quantidade',{positivo:true}),centavos:centavosExatos(p.valorEsperado),motivo};
 if(d.quantidade>200)throw erroDireto('Quantidade inválida.');
 return {d,id:p.requisicaoId.toLowerCase(),hash:crypto.createHash('sha256').update(JSON.stringify(['estornar-encaminhamento-v1',d])).digest('hex')};
}
async function reciboMovimento(c,id,hash){
 const r=await c.query('SELECT hash,recibo FROM '+OPERACOES+' WHERE requisicao_id=$1',[id]);
 if(!r.rowCount)return null;
 if(r.rows[0].hash!==hash)throw erroDireto('Identificador já utilizado com outros dados.',409,'REQUISICAO_CONFLITANTE');
 return {...r.rows[0].recibo,reutilizada:true};
}
async function bloquearDependenciasCheque(c){
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
}
const CHEQUE_SEM_DEPENDENCIAS=n=>`
 AND ${chequeHistorico.semEncaminhamentoOriginal("p",ORIGEM)}
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamentos pp WHERE pp.origem_pagamento_codigo=p.codigo)
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamento_origens pp WHERE pp.origem_pagamento_codigo=p.codigo AND ($${n}::integer IS NULL OR pp.prestacao_pagamento_id<>$${n}))
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=p.codigo::text AND p.classificacao<>'financeiro_cliente')
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.tipo='BAIXA_PARA_CREDITO' AND l.cancelado_em IS NULL AND (
  EXISTS(SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido AND m.empresa_origem=l.origem_empresa AND m.saida_origem=l.origem_saida AND m.pdv_origem=l.origem_pdv)
  OR (NOT EXISTS(SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido) AND l.origem_empresa=-1 AND l.origem_saida=h.saida_compat AND l.origem_pdv=0)))`;
const CHEQUE_GRUPO_VALIDO=n=>`(
 (o."CODIGO" IS NULL AND ((p.classificacao='direto' AND h.numero_pedido IS NOT NULL) OR (p.classificacao='financeiro_cliente' AND p.numero_pedido IS NULL AND p.cliente_id>0)))
 OR (${chequeHistorico.origemValida('p','o',ORIGEM)} AND ${chequeHistorico.semDependencias('p','o',ORIGEM,n)}
 AND i.snapshot @> '{"origemHistorica":true}'::jsonb AND i.snapshot->>'codVenda'=o."COD_VENDA"::text)
)`;
// Encaminhamentos do Firebird não possuem UUID/recibo operacional. Um
// token derivado do cabeçalho e de TODOS os itens valida a seleção na tela
// e impede estorno de um conjunto diferente do conferido pelo usuário.
function uuidHash(h){return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20,32);}
function hashHistorico(v){return crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');}
async function lerEncaminhamentoHistorico(c,codigo){
 const grupos=await c.query(`SELECT g."CODIGO" AS codigo,g."DATA"::text AS data_iso,COALESCE(convert_from(g."DESCRICAO",'LATIN1'),'') AS descricao,g."FAVORECIDO" AS favorecido
  FROM ${ORIGEM}."GEORGE_CHEQUES_ENCAMINHA" g WHERE g."CODIGO"=$1
  AND NOT EXISTS(SELECT 1 FROM ${ENCAM} e WHERE e.codigo=g."CODIGO")`,[codigo]);
 const g=grupos.rows[0];
 if(grupos.rowCount!==1||!g.data_iso||!/^\d{4}-\d{2}-\d{2}$/.test(g.data_iso)||!Number.isSafeInteger(g.favorecido)||g.favorecido<=0)throw erroDireto('Encaminhamento histórico inexistente, estornado ou com cabeçalho divergente.',409);
 // LEFT JOIN mantém no conjunto os itens sem pagamento/venda reconciliados.
 // Nenhum item de um grupo pode ser descartado para permitir estorno parcial.
 const q=await c.query(`SELECT ce."CODIGO" AS escolha,ce."CARRADA_PEDIDOS_PGTO_COD" AS codigo_origem,
  p.*,o."CODIGO" AS codigo_historico,o."COD_VENDA" AS venda_historica,v."FAVORECIDO" AS cliente_venda,v."VENDEDOR" AS vendedor_id,
  CASE WHEN p.classificacao='financeiro_cliente' THEN NULL ELSE trim(convert_from(v."NUMERO",'LATIN1')) END AS numero_original,
  ${chequeHistorico.origemValidaParaEstorno('p','o',ORIGEM)} AS origem_valida,
  ${chequeHistorico.semDependenciasFinanceiras('p','o',ORIGEM)} AS sem_dependencias,
  (SELECT count(*)::int FROM ${ORIGEM}."GEORGE_CHEQUES_ESCOLHA" outra WHERE outra."CARRADA_PEDIDOS_PGTO_COD"=ce."CARRADA_PEDIDOS_PGTO_COD") AS escolhas_origem,
  EXISTS(SELECT 1 FROM ${ESCOLHAS} ei WHERE ei.codigo=ce."CODIGO" OR (ei.carrada_pedidos_pgto_cod=ce."CARRADA_PEDIDOS_PGTO_COD" AND ei.estornado_em IS NULL)) AS colisao_escolha,
  (EXISTS(SELECT 1 FROM public.prestacao_pagamentos pp WHERE pp.origem_pagamento_codigo=p.codigo)
   OR EXISTS(SELECT 1 FROM public.prestacao_pagamento_origens pp WHERE pp.origem_pagamento_codigo=p.codigo)) AS tem_prestacao,
  (SELECT l.id FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=p.codigo::text ORDER BY l.id LIMIT 1) AS credito_lancamento_id
  FROM ${ORIGEM}."GEORGE_CHEQUES_ESCOLHA" ce LEFT JOIN erp_operacional.pagamentos_v2 p ON p.codigo=ce."CARRADA_PEDIDOS_PGTO_COD"
  LEFT JOIN ${ORIGEM}."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=p.codigo
  LEFT JOIN ${ORIGEM}."GEORGE_VENDAS" v ON v."CODIGO"=o."COD_VENDA"
  WHERE ce."CHEQUE_ENCAMINHA_COD"=$1 ORDER BY ce."CODIGO"`,[codigo]);
 if(!q.rowCount||q.rowCount>200||new Set(q.rows.map(x=>x.escolha)).size!==q.rowCount||new Set(q.rows.map(x=>x.codigo_origem)).size!==q.rowCount||
  q.rows.some(x=>!Number.isSafeInteger(x.escolha)||x.escolha<=0||!Number.isSafeInteger(x.codigo)||x.codigo<=0||x.codigo!==x.codigo_origem||x.codigo!==x.codigo_historico||x.escolhas_origem!==1||x.colisao_escolha!==false))throw erroDireto('Encaminhamento histórico tem itens ausentes, duplicados, conflitantes ou fora do limite.',409);
 if(q.rows.some(x=>x.pago!=='C'||x.condicao!=='C'||x.data_pgto!=null||x.origem_valida!==true||!['direto','via_venda','financeiro_cliente'].includes(x.classificacao)||x.versao_operacao!=null&&!uuid.test(x.versao_operacao)||!Number.isSafeInteger(x.vendedor_id)||x.vendedor_id<=0))throw erroDireto('Encaminhamento histórico bloqueado: cheque liquidado, devolvido, sem origem íntegra ou em revisão.',409);
 // Não retire pagamentos de prestação antigos por aproximação de valor.
 // Eles não têm comprovante de vínculo com este grupo; exige revisão.
 if(q.rows.some(x=>x.tem_prestacao))throw erroDireto('Encaminhamento histórico possui pagamento de prestação sem comprovante de vínculo íntegro/reversível. Revise a prestação antes do estorno.',409);
 if(q.rows.some(x=>x.sem_dependencias!==true))throw erroDireto('Encaminhamento histórico possui dependência financeira ou vínculo de crédito divergente. Revise antes do estorno.',409);
 const idsNomes=[...new Set(q.rows.flatMap(x=>[x.cliente_id,x.vendedor_id]))];
 const nomes=await txConsultaCheque(c).query('SELECT F.FAVORECIDO,F.NOME FROM FAVORECIDOS F WHERE F.FAVORECIDO IN ('+idsNomes.map(()=>'?').join(',')+')',idsNomes);
 if(nomes.length!==idsNomes.length||new Set(nomes.map(x=>x.favorecido)).size!==idsNomes.length||nomes.some(x=>!idsNomes.includes(x.favorecido)||!String(x.nome||'').trim()))throw erroDireto('Encaminhamento histórico possui cadastro de cliente/vendedor ausente ou ambíguo.',409);
 const centavos=q.rows.reduce((s,x)=>s+centavosBanco(x.valor),0);
 if(!Number.isSafeInteger(centavos)||centavos<=0||q.rows.some(x=>centavosBanco(x.valor)<=0))throw erroDireto('Valor histórico inválido; revisão necessária.',409);
 const hash=hashHistorico(['encaminhamento-historico-v1',g.codigo,g.data_iso,g.descricao,g.favorecido,q.rows.map(x=>[x.escolha,x.codigo,x.venda_historica,x.cliente_id,x.vendedor_id,x.numero_pedido,x.classificacao,centavosBanco(x.valor),x.versao_operacao??null,x.credito_lancamento_id??null])]);
 return {g,itens:q.rows,nomes,centavos,hash,encaminhamentoId:uuidHash(hash)};
}
async function consultarEncaminhamentoHistoricoEstornavel(codigo){
 const id=inteiroExato(codigo,'encaminhamento',{positivo:true});
 try{
  const x=await lerEncaminhamentoHistorico(pool,id);
  return {encaminhamentoId:x.encaminhamentoId,quantidade:x.itens.length,valorTotal:x.centavos/100,podeEstornar:true,motivoBloqueio:null};
 }catch(e){
  if(e.status!==409)throw e;
  return {encaminhamentoId:null,podeEstornar:false,motivoBloqueio:e.message};
 }
}
async function estornarHistoricoNaTransacao(c,d,id,hash){
 // Locks já adquiridos: nenhuma gravação em cobranças, créditos ou pagamentos
 // pode invalidar a conferência até o fim da transação.
 const x=await lerEncaminhamentoHistorico(c,d.codigo);
 if(x.encaminhamentoId!==d.encaminhamentoId||x.itens.length!==d.quantidade||x.centavos!==d.centavos)throw erroDireto('Encaminhamento histórico divergente ou desatualizado; releia.',409);
 const creditos=[];
 for(const p of x.itens)if(p.classificacao==='financeiro_cliente'){
  const l=await conferirCreditoChequeMovimento(c,p,true);
  if(Number(l.id)!==Number(p.credito_lancamento_id))throw erroDireto('Crédito histórico mudou durante a conferência.',409);
  creditos.push({codigo:p.codigo,lancamentoId:Number(l.id),clienteId:p.cliente_id,valor:centavosBanco(p.valor)/100});
 }
 const recibo={acao:'estornar_encaminhamento',codigo:d.codigo,numeroPedido:null,encaminhamentoId:d.encaminhamentoId,requisicaoId:id,quantidade:d.quantidade,valorTotal:d.centavos/100,motivo:d.motivo,origemHistorica:true};
 if(creditos.length)recibo.creditosClientePreservados=creditos;
 const original={codigo:d.codigo,quantidade:d.quantidade,valorTotal:d.centavos/100,requisicaoId:d.encaminhamentoId,origemHistorica:true};
 if(creditos.length)original.creditosCliente=creditos;
 await guardarRecibo(c,id,hash,recibo);
 // Overlay arquivístico com os MESMOS códigos de origem; Firebird permanece
 // imutável. O histórico original só é ocultado pelo par cabeça/item válido.
 const g=await c.query(`INSERT INTO ${ENCAM}(codigo,data,descricao,favorecido,requisicao_id,hash,recibo,estornado_em,estorno_requisicao_id,motivo_estorno)
 VALUES($1,$2::date,$3,$4,$5,$6,$7::jsonb,now(),$8,$9) RETURNING codigo`,[d.codigo,x.g.data_iso,x.g.descricao,x.g.favorecido,x.encaminhamentoId,x.hash,JSON.stringify(original),id,d.motivo]);
 if(g.rowCount!==1||g.rows[0].codigo!==d.codigo)throw Error('Arquivo do encaminhamento histórico não conferiu.');
 const versoes=new Map();
 for(const p of x.itens){
  const versao=crypto.randomUUID();versoes.set(p.codigo,versao);
  // Quando o legado não possui versão, o UUID derivado identifica o
  // snapshot arquivado, NÃO uma versão operacional anterior inventada.
  const tokenOrigem=p.versao_operacao??uuidHash(hashHistorico(['cheque-legado-snapshot-v1',x.hash,p.escolha,p.codigo]));
  const snapshot={codigo:p.codigo,numeroCheque:p.numero_cheque,titularCheque:p.titular_cheque,dataVencimento:p.data_vencimento,cliente:x.nomes.find(n=>n.favorecido===p.cliente_id)?.nome,clienteId:p.cliente_id,numeroPedido:p.numero_original,valor:centavosBanco(p.valor)/100,origemHistorica:true,codVenda:p.venda_historica,numeroPedidoOperacional:p.numero_pedido,escolhaOrigem:p.escolha,encaminhamentoOrigem:d.codigo,versaoOperacaoOriginal:p.versao_operacao??null,tokenSnapshot:tokenOrigem,versaoEstorno:versao};
  const i=await c.query(`INSERT INTO ${ESCOLHAS}(codigo,carrada_pedidos_pgto_cod,cheque_encaminha_cod,valor,versao_anterior,versao_encaminhada,snapshot,estornado_em)
   VALUES($1,$2,$3,$4,$5,$5,$6::jsonb,now()) RETURNING codigo`,[p.escolha,p.codigo,d.codigo,(centavosBanco(p.valor)/100).toFixed(2),tokenOrigem,JSON.stringify(snapshot)]);
  if(i.rowCount!==1||i.rows[0].codigo!==p.escolha)throw Error('Arquivo do item histórico não conferiu.');
  const upd=await c.query("UPDATE erp_operacional.pagamentos_v2 SET pago='N',versao_operacao=$2 WHERE codigo=$1 AND pago='C' AND data_pgto IS NULL AND valor=$3::numeric AND versao_operacao IS NOT DISTINCT FROM $4::uuid RETURNING codigo",[p.codigo,versao,p.valor,p.versao_operacao]);
  if(upd.rowCount!==1||upd.rows[0].codigo!==p.codigo)throw Error('Retorno do cheque histórico não conferiu.');
 }
 const tx=txConsultaCheque(c);
 const ativos=await tx.query('SELECT E.CODIGO FROM GEORGE_CHEQUES_ESCOLHA E WHERE E.CHEQUE_ENCAMINHA_COD=?',[d.codigo]);
 if(ativos.length)throw Error('Escolhas históricas estornadas ainda estão na projeção ativa.');
 const devolvidos=await require('../legado/postgres-leitura/cheques.service').listarCheques({disponiveis:true,codigosInternos:x.itens.map(p=>p.codigo)},tx);
 if(devolvidos.length!==x.itens.length||new Set(devolvidos.map(p=>p.codigo)).size!==x.itens.length||devolvidos.some(p=>p.pago!=='N'||p.chequeEncaminhaCod!=null||!p.disponivelEncaminhamento||p.versaoOperacao!==versoes.get(p.codigo)||centavosBanco(p.valor)!==centavosBanco(x.itens.find(v=>v.codigo===p.codigo)?.valor)))throw Error('Retorno integral dos cheques históricos não conferiu na disponibilidade.');
 return {...recibo,reutilizada:false};
}
async function estornarEncaminhamentoNaTransacao(c,codigo,p){
 const {d,id,hash}=normalizarEstornoEncaminhamento(codigo,p),anterior=await reciboMovimento(c,id,hash);
 if(anterior)return anterior;
 const g=await c.query('SELECT *,data::text AS data_iso FROM '+ENCAM+' WHERE codigo=$1 FOR UPDATE',[d.codigo]);
 if(!g.rowCount){
  await bloquearDependenciasCheque(c);
  const anteriorBloqueado=await reciboMovimento(c,id,hash);
  if(anteriorBloqueado)return anteriorBloqueado;
  return estornarHistoricoNaTransacao(c,d,id,hash);
 }
 const h=g.rows[0];
 if(g.rowCount!==1||h.estornado_em!=null||h.requisicao_id!==d.encaminhamentoId||h.recibo.quantidade!==d.quantidade||centavosBanco(h.recibo.valorTotal)!==d.centavos)throw erroDireto('Encaminhamento histórico, inexistente, estornado ou divergente; releia.',409);
 const prestacao=await bloquearPrestacao(c,h.recibo.prestacaoVinculada?.id);
 await bloquearDependenciasCheque(c);
 const antes=await conferirPrestacao(c,prestacao),vinculo=await conferirVinculoCheque(c,h,prestacao);
 if(vinculo&&(await c.query("SELECT 1 FROM public.prestacao_creditos_fornecedor WHERE pagamento_destino_id=$1 AND status='UTILIZADO'",[vinculo.pagamentoId])).rowCount)throw erroDireto('Pagamento vinculado a crédito utilizado.',409);
 const itens=await c.query(`SELECT i.codigo AS escolha,i.valor AS valor_encaminhado,i.versao_encaminhada,p.codigo,p.valor,p.versao_operacao,p.pago,p.classificacao,p.cliente_id,p.numero_pedido,o."CODIGO" AS codigo_historico
 FROM ${ESCOLHAS} i JOIN erp_operacional.pagamentos_v2 p ON p.codigo=i.carrada_pedidos_pgto_cod
 LEFT JOIN erp_operacional.pedidos_v2 h ON h.numero_pedido=p.numero_pedido AND h.favorecido=p.cliente_id AND h.situacao='N'
 LEFT JOIN ${ORIGEM}."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=p.codigo
 WHERE i.cheque_encaminha_cod=$1 AND i.estornado_em IS NULL AND p.condicao='C' AND p.pago='C' AND ${CHEQUE_GRUPO_VALIDO(2)} AND p.data_pgto IS NULL
 AND i.versao_encaminhada IS NOT NULL AND i.snapshot IS NOT NULL AND p.versao_operacao=i.versao_encaminhada AND p.valor=i.valor ${CHEQUE_SEM_DEPENDENCIAS(2)}
 ORDER BY p.codigo FOR UPDATE OF i,p`,[d.codigo,vinculo?.pagamentoId??null]);
 if(itens.rowCount!==d.quantidade||itens.rows.reduce((n,x)=>n+centavosBanco(x.valor),0)!==d.centavos)throw erroDireto('Estorno integral bloqueado: cheque liquidado, devolvido, alterado ou vinculado.',409);
 const creditos=[];
 for(const x of itens.rows)if(x.classificacao==='financeiro_cliente'){
  const l=await conferirCreditoChequeMovimento(c,x),original=h.recibo.creditosCliente?.find(v=>v.codigo===x.codigo);
  if(!original||original.lancamentoId!==Number(l.id)||original.clienteId!==x.cliente_id||centavosBanco(original.valor)!==centavosBanco(x.valor))throw erroDireto('Crédito vinculado ao encaminhamento diverge do comprovante.',409);
  creditos.push(original);
 }
 const recibo={acao:'estornar_encaminhamento',codigo:d.codigo,numeroPedido:null,encaminhamentoId:d.encaminhamentoId,requisicaoId:id,quantidade:d.quantidade,valorTotal:d.centavos/100,motivo:d.motivo};
 if(creditos.length)recibo.creditosClientePreservados=creditos;
 if(vinculo){
  const o=await c.query('DELETE FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=$1 RETURNING origem_pagamento_codigo',[vinculo.pagamentoId]);
  const pg=await c.query('DELETE FROM public.prestacao_pagamentos WHERE id=$1 RETURNING id',[vinculo.pagamentoId]);
  if(o.rowCount!==d.quantidade||pg.rowCount!==1)throw Error('Estorno do vínculo da prestação não conferiu.');
  await fecharPrestacaoNaTransacao(c,prestacao,antes,-d.centavos,'DELETAR_PAGAMENTO_PEDIDO','Estorno integral do encaminhamento #'+d.codigo+' (PostgreSQL).');
  recibo.prestacaoEstornada={...vinculo,saldoAntes:antes.saldo/100,saldoApos:(antes.saldo+d.centavos)/100};
 }
 await guardarRecibo(c,id,hash,recibo);
 for(const x of itens.rows){
  const upd=await c.query("UPDATE erp_operacional.pagamentos_v2 SET pago='N',versao_operacao=$2 WHERE codigo=$1 AND pago='C' AND versao_operacao=$3 RETURNING codigo",[x.codigo,crypto.randomUUID(),x.versao_operacao]);
  if(upd.rowCount!==1)throw Error('Estorno de cheque não conferiu.');
 }
 const i=await c.query('UPDATE '+ESCOLHAS+' SET estornado_em=now() WHERE cheque_encaminha_cod=$1 AND estornado_em IS NULL RETURNING codigo',[d.codigo]);
 const e=await c.query('UPDATE '+ENCAM+' SET estornado_em=now(),estorno_requisicao_id=$2,motivo_estorno=$3 WHERE codigo=$1 AND estornado_em IS NULL RETURNING codigo',[d.codigo,id,d.motivo]);
 if(i.rowCount!==d.quantidade||e.rowCount!==1)throw Error('Estorno do grupo não conferiu.');
 const ver=await txConsultaCheque(c).query('SELECT E.CODIGO FROM GEORGE_CHEQUES_ESCOLHA E WHERE E.CHEQUE_ENCAMINHA_COD=?',[d.codigo]);
 if(ver.length)throw Error('Escolhas estornadas ainda estão na projeção ativa.');
 return {...recibo,reutilizada:false};
}
async function estornarEncaminhamento(codigo,p,opcoes={}){
 return (await transacao(c=>estornarEncaminhamentoNaTransacao(c,codigo,p),opcoes)).pagamento;
}
async function consultarItensEstornados(codigo){
 const r=await pool.query('SELECT e.estornado_em,i.snapshot,i.carrada_pedidos_pgto_cod AS codigo,i.valor FROM '+ENCAM+' e JOIN '+ESCOLHAS+' i ON i.cheque_encaminha_cod=e.codigo WHERE e.codigo=$1 AND e.estornado_em IS NOT NULL AND i.estornado_em IS NOT NULL ORDER BY i.codigo',[codigo]);
 return r.rows.map(x=>({...x.snapshot,codigo:x.codigo,valor:Number(x.valor),pago:null,estornado:true}));
}
function normalizarLiquidacaoCheque(codigo,p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['requisicaoId','versaoOperacao','valorEsperado','situacaoEsperada','dataPgto','observacao','confirmarLiquidacao'].includes(k))||!uuid.test(p.requisicaoId||'')||!uuid.test(p.versaoOperacao||'')||p.confirmarLiquidacao!==true||!['N','C'].includes(p.situacaoEsperada))throw erroDireto('Confirme a liquidação com a versão e situação do cheque.');
 const data=p.dataPgto,dt=new Date(data+'T00:00:00Z'),obs=p.observacao??'';
 if(typeof data!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(data)||!Number.isFinite(+dt)||dt.toISOString().slice(0,10)!==data||Number(data.slice(0,4))<1900||typeof obs!=='string'||obs.length>500)throw erroDireto('Data de pagamento ou observação inválida.');
 const d={codigo:inteiroExato(codigo,'cheque',{positivo:true}),versao:p.versaoOperacao.toLowerCase(),centavos:centavosExatos(p.valorEsperado),situacao:p.situacaoEsperada,data,obs};
 return {d,id:p.requisicaoId.toLowerCase(),hash:crypto.createHash('sha256').update(JSON.stringify(['liquidar-cheque-v1',d])).digest('hex')};
}
async function liquidarChequeNaTransacao(c,codigo,p){
 const {d,id,hash}=normalizarLiquidacaoCheque(codigo,p),anterior=await reciboMovimento(c,id,hash);
 if(anterior)return anterior;
 let grupo=null,prestacao=null;
 if(d.situacao==='C'){
  const r=await c.query('SELECT e.*,e.data::text AS data_iso FROM '+ENCAM+' e JOIN '+ESCOLHAS+' i ON i.cheque_encaminha_cod=e.codigo WHERE i.carrada_pedidos_pgto_cod=$1 AND i.estornado_em IS NULL AND e.estornado_em IS NULL FOR UPDATE OF e',[d.codigo]);
  if(r.rowCount!==1)throw erroDireto('Encaminhamento ativo não encontrado.',409);
  grupo=r.rows[0];
  if(grupo.recibo.prestacaoVinculada){
   const q=await c.query('SELECT p.* FROM public.prestacoes p WHERE p.id=$1 FOR UPDATE',[grupo.recibo.prestacaoVinculada.id]);
   if(q.rowCount!==1)throw erroDireto('Prestação vinculada não encontrada.',409);
   prestacao=q.rows[0];
  }
 }
 await bloquearDependenciasCheque(c);
 const vinculo=grupo?await conferirVinculoCheque(c,grupo,prestacao):null;
 const antes=await conferirPrestacao(c,prestacao);
 const r=await c.query(`SELECT p.*,i.cheque_encaminha_cod,i.versao_encaminhada,i.valor AS valor_encaminhado,e.data::text AS data_encaminhamento,e.estornado_em AS grupo_estornado,o."CODIGO" AS codigo_historico
 FROM erp_operacional.pagamentos_v2 p LEFT JOIN erp_operacional.pedidos_v2 h ON h.numero_pedido=p.numero_pedido AND h.favorecido=p.cliente_id AND h.situacao='N'
 LEFT JOIN ${ORIGEM}."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=p.codigo
 LEFT JOIN ${ESCOLHAS} i ON i.carrada_pedidos_pgto_cod=p.codigo AND i.estornado_em IS NULL
 LEFT JOIN ${ENCAM} e ON e.codigo=i.cheque_encaminha_cod
 WHERE p.codigo=$1 AND p.condicao='C' AND p.pago=$2 AND ${CHEQUE_GRUPO_VALIDO(4)} AND p.data_pgto IS NULL AND p.versao_operacao=$3 ${CHEQUE_SEM_DEPENDENCIAS(4)} FOR UPDATE OF p`,[d.codigo,d.situacao,d.versao,vinculo?.pagamentoId??null]);
 const x=r.rows[0];
 if(r.rowCount!==1||centavosBanco(x.valor)!==d.centavos|| (d.situacao==='N'&&x.cheque_encaminha_cod!=null) || (d.situacao==='C'&&(!x.cheque_encaminha_cod||x.grupo_estornado!=null||x.versao_encaminhada!==d.versao||centavosBanco(x.valor_encaminhado)!==d.centavos)))throw erroDireto('Cheque histórico, vinculado, indisponível ou desatualizado.',409);
 let credito=null;
 if(x.classificacao==='financeiro_cliente'){
  const l=await conferirCreditoChequeMovimento(c,x);
  if(d.data<l.data_iso)throw erroDireto('Liquidação anterior ao recebimento do cheque do crédito.',409);
  if(grupo){const original=grupo.recibo.creditosCliente?.find(v=>v.codigo===x.codigo);if(!original||original.lancamentoId!==Number(l.id)||original.clienteId!==x.cliente_id||centavosBanco(original.valor)!==centavosBanco(x.valor))throw erroDireto('Crédito vinculado ao encaminhamento diverge do comprovante.',409);}
  credito={id:Number(l.id),clienteId:x.cliente_id,valor:centavosBanco(l.valor_credito)/100};
 }
 const hoje=(await c.query("SELECT (now() AT TIME ZONE 'America/Fortaleza')::date::text AS hoje")).rows[0].hoje;
 if(d.data>hoje||(x.data_encaminhamento&&d.data<x.data_encaminhamento))throw erroDireto('Data de liquidação não pode ser futura ou anterior ao encaminhamento.',409);
 const versao=crypto.randomUUID();
 const upd=await c.query("UPDATE erp_operacional.pagamentos_v2 SET pago='S',data_pgto=$2::date,versao_operacao=$3 WHERE codigo=$1 AND pago=$4 AND versao_operacao=$5 RETURNING pago,valor,data_pgto::date::text AS data_pgto,versao_operacao",[d.codigo,d.data,versao,d.situacao,d.versao]);
 if(upd.rowCount!==1||upd.rows[0].pago!=='S'||upd.rows[0].data_pgto!==d.data||centavosBanco(upd.rows[0].valor)!==d.centavos)throw Error('Liquidação não conferiu.');
 const ver=await require('../legado/postgres-leitura/cheques.service').listarCheques({codigo:d.codigo,pago:'S'},txConsultaCheque(c));
 if(ver.length!==1||ver[0].chequeEncaminhaCod!==(x.cheque_encaminha_cod??null)||ver[0].versaoOperacao!==versao||centavosBanco(ver[0].valor)!==d.centavos)throw Error('Liquidação não conferiu na consulta.');
 const recibo={acao:'liquidar_cheque',codigo:d.codigo,numeroPedido:x.numero_pedido,requisicaoId:id,valorTotal:d.centavos/100,pago:'S',situacaoAnterior:d.situacao,dataPgto:d.data,encaminhamentoCodigo:x.cheque_encaminha_cod??null,observacao:d.obs};
 if(credito)recibo.creditoClientePreservado=credito;
 if(vinculo){
  const depois=await conferirPrestacao(c,prestacao);
  if(antes.pago!==depois.pago||antes.saldo!==depois.saldo)throw Error('Liquidação alterou indevidamente o saldo da prestação.');
  recibo.prestacaoVinculada=vinculo;recibo.prestacaoSemNovoAbatimento=true;
 }
 await guardarRecibo(c,id,hash,recibo);
 return {...recibo,reutilizada:false};
}
async function liquidarCheque(codigo,p,opcoes={}){
 return (await transacao(c=>liquidarChequeNaTransacao(c,codigo,p),opcoes)).pagamento;
}
async function testarEncaminhamentoCheque(ref){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  const tx=txConsultaCheque(c);
  const ctl=require('../legado/postgres-leitura/cheques.service');
  const pendentes=await ctl.listarCheques({pago:'N'},tx);
  const base=(await c.query("SELECT count(*)::int AS quantidade,COALESCE(sum(valor),0) AS valor FROM erp_operacional.pagamentos_v2 WHERE trim(condicao)='C' AND trim(pago)='N'")).rows[0];
  assert.equal(pendentes.length,base.quantidade);assert.equal(new Set(pendentes.map(x=>x.codigo)).size,base.quantidade);
  assert.equal(pendentes.reduce((a,x)=>a+centavosBanco(x.valor),0),centavosBanco(base.valor));
  const fs=await tx.query("SELECT F.FAVORECIDO FROM FAVORECIDOS F WHERE F.TIPOFAVORECIDO=2 AND F.DESATIVADO='N' AND F.FAVORECIDO>0 ORDER BY F.FAVORECIDO LIMIT 1");
  assert.equal(fs.length,1);
  const p={...ref,condicao:'C',valor:'1,25',dataVencimento:'2027-01-25',numeroCheque:'TESTE',titularCheque:'TESTE_REVERSAO_ENCAM',requisicaoId:crypto.randomUUID()};
  const a=await operarDiretoNaTransacao(c,'incluir',null,p),pg=a.detalhe.pagamentos.find(v=>v.codigo===a.recibo.codigo);
  const b={data:'2026-12-25',fornecedorId:fs[0].favorecido,confirmarSemPrestacao:true,observacao:'TESTE_REVERSAO_ENCAM',requisicaoId:crypto.randomUUID(),cheques:[{codigo:pg.codigo,versaoOperacao:pg.versaoOperacao,valorEsperado:'1,25'}]};
  assert.equal((await ctl.listarCheques({codigo:pg.codigo,pago:'N'},tx))[0].versaoOperacao,pg.versaoOperacao);
  await assert.rejects(()=>encaminharChequesNaTransacao(c,{...b,cheques:[{...b.cheques[0],valorEsperado:'1,26'}]}),/desatualizado/);
  const e=await encaminharChequesNaTransacao(c,b);assert.equal(e.valorTotal,1.25);assert.equal((await encaminharChequesNaTransacao(c,b)).reutilizada,true);
  await assert.rejects(()=>encaminharChequesNaTransacao(c,{...b,requisicaoId:crypto.randomUUID()}),/indisponível/);
  const rows=await ctl.listarCheques({codigo:pg.codigo,pago:'C'},tx);
  assert.equal(rows.length,1);assert.equal(rows[0].chequeEncaminhaCod,e.codigo);assert.equal(rows[0].pago,'C');assert.equal(rows[0].dataPgto,null);
  assert.equal((await ctl.listarCheques({codigo:pg.codigo,pago:'N'},tx)).length,0);
  await assert.rejects(()=>alterarNaTransacao(c,pg.codigo,{numero_pedido:a.recibo.numeroPedido},{excluir:true,permitirCheque:true}),/encaminhado/);
  return {disponiveis:base.quantidade,valorDisponivel:Number(base.valor),codigo:e.codigo,pagamento:pg.codigo,req:b.requisicaoId,reqPagamento:p.requisicaoId,encaminhado:true,statusC:true,valorConferido:true,reenvioIdempotente:true,duplicidadeBloqueada:true,edicaoBloqueada:true};
 },{testeReversao:true});
 const o=r.pagamento,v=await pool.query('SELECT (SELECT count(*) FROM '+ENCAM+' WHERE codigo=$1) grupos,(SELECT count(*) FROM '+ESCOLHAS+' WHERE cheque_encaminha_cod=$1) itens,(SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=$2) pagamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=$3) operacoes',[o.codigo,o.pagamento,o.reqPagamento]);
 assert.ok(Object.values(v.rows[0]).every(x=>Number(x)===0));
 return {...o,semPersistencia:true};
}
async function testarMovimentosCheque(ref,comPrestacao=false){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  const tx=txConsultaCheque(c),ctl=require('../legado/postgres-leitura/cheques.service');
  const fornecedores=await tx.query("SELECT F.FAVORECIDO FROM FAVORECIDOS F WHERE F.TIPOFAVORECIDO=2 AND F.DESATIVADO='N' AND F.FAVORECIDO>0 ORDER BY F.FAVORECIDO LIMIT 1");
  assert.equal(fornecedores.length,1);
  let selecao={confirmarSemPrestacao:true},saldoInicial=null,prestacaoTeste=false,identidadeFornecedor={fornecedorId:fornecedores[0].favorecido};
  if(comPrestacao){
   const nativo=comPrestacao==='nativa';
   const q=await c.query(`SELECT p.id,p.saldo_restante::text AS saldo,f.referencia_firebird AS codigo,f.id AS fornecedor_id FROM public.prestacoes p JOIN public.fornecedores f ON f.id=p.fornecedor_id WHERE p.status='ABERTA' AND p.saldo_restante>=3.60
    AND p.total_material=COALESCE((SELECT sum(total_item) FROM public.prestacao_itens WHERE prestacao_id=p.id),0) AND p.total_pago=COALESCE((SELECT sum(valor) FROM public.prestacao_pagamentos WHERE prestacao_id=p.id),0) AND p.saldo_restante=p.total_material-p.total_pago
    AND NOT EXISTS(SELECT 1 FROM public.prestacao_creditos_fornecedor WHERE prestacao_origem_id=p.id AND status IN ('PENDENTE','UTILIZADO'))
    ${nativo?'':'AND f.referencia_firebird>0 AND (SELECT count(*) FROM public.fornecedores f2 WHERE f2.referencia_firebird=f.referencia_firebird)=1'} ORDER BY p.id`);
   const ativos=await tx.query("SELECT F.FAVORECIDO FROM FAVORECIDOS F WHERE F.TIPOFAVORECIDO=2 AND F.DESATIVADO='N'");
   let x=nativo?q.rows[0]:q.rows.find(v=>ativos.some(f=>f.favorecido===v.codigo));
   // Se não existir prestação real vinculada, o teste cria uma prestação
   // artificial na mesma transação obrigatoriamente revertida, sem remapear ninguém.
   if(!x){
    const m=await c.query('SELECT id,referencia_firebird AS codigo FROM public.fornecedores f WHERE referencia_firebird>0 AND (SELECT count(*) FROM public.fornecedores f2 WHERE f2.referencia_firebird=f.referencia_firebird)=1 ORDER BY id');
    const f=m.rows.find(v=>ativos.some(a=>a.favorecido===v.codigo));assert.ok(f,'Fornecedor mapeado necessário para teste');
    const pp=await c.query("INSERT INTO public.prestacoes(titulo,data_referencia,fornecedor_id,status,total_material,total_pago,saldo_restante) VALUES('TESTE_REVERSAO_CHEQUE_PRESTACAO','2026-12-25',$1,'ABERTA',10,0,10) RETURNING id",[f.id]);
    await c.query("INSERT INTO public.prestacao_itens(prestacao_id,descricao_material,peso_kg,preco_por_kg,total_item) VALUES($1,'TESTE_REVERSAO',1,10,10)",[pp.rows[0].id]);
    x={id:pp.rows[0].id,codigo:f.codigo,fornecedor_id:f.id,saldo:'10.00'};prestacaoTeste=true;
   }
   identidadeFornecedor=nativo?{fornecedorPostgresId:x.fornecedor_id}:{fornecedorId:x.codigo};selecao={prestacaoId:x.id,saldoEsperado:x.saldo};saldoInicial=centavosBanco(x.saldo);
  }
  const saldo=async()=>selecao.prestacaoId?(await totaisPrestacao(c,selecao.prestacaoId)).saldo:null;
  const ids=[],requisicoes=[],vinculos=[];
  for(const [valor,numero] of [['1,25','TESTE1'],['2,35','TESTE2'],['0,01','TESTE3']]){
   const p={...ref,condicao:'C',valor,dataVencimento:'2027-01-25',numeroCheque:numero,titularCheque:'TESTE_REVERSAO_MOVIMENTO',requisicaoId:crypto.randomUUID()};
   const a=await operarDiretoNaTransacao(c,'incluir',null,p);ids.push(a.recibo.codigo);requisicoes.push(p.requisicaoId);
  }
  const cheques=async codigos=>Promise.all(codigos.map(async codigo=>{
   const x=(await ctl.listarCheques({codigo},tx))[0];return {codigo,versaoOperacao:x.versaoOperacao,valorEsperado:x.valor.toFixed(2)};
  }));
  const totalAntes=(await c.query('SELECT sum(valor)::text AS total FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::int[])',[ids])).rows[0].total;
  const enc={data:'2026-12-25',...identidadeFornecedor,...selecao,observacao:'TESTE_ESTORNO',requisicaoId:crypto.randomUUID(),cheques:await cheques(ids.slice(0,2))};
  if(comPrestacao){
   await assert.rejects(()=>encaminharChequesNaTransacao(c,{...enc,saldoEsperado:((saldoInicial-1)/100).toFixed(2)}),/Saldo da prestação mudou/);
   await assert.rejects(()=>encaminharChequesNaTransacao(c,{...enc,...(comPrestacao==='nativa'?{fornecedorPostgresId:2147483647}:{fornecedorId:2147483647})}),/não pertence/);
  }
  const e=await encaminharChequesNaTransacao(c,enc);
  if(comPrestacao){if(comPrestacao==='nativa')assert.equal(e.fornecedorPostgres.id,identidadeFornecedor.fornecedorPostgresId);vinculos.push(e.prestacaoVinculada.pagamentoId);assert.equal(await saldo(),saldoInicial-360);assert.equal(e.prestacaoVinculada.origens.length,2);assert.equal((await encaminharChequesNaTransacao(c,enc)).reutilizada,true);assert.equal(await saldo(),saldoInicial-360);}
  const p={encaminhamentoId:enc.requisicaoId,quantidadeEsperada:2,valorEsperado:'3,60',motivo:'TESTE ESTORNO',confirmarEstorno:true,requisicaoId:crypto.randomUUID()};requisicoes.push(p.requisicaoId);
  await assert.rejects(()=>estornarEncaminhamentoNaTransacao(c,e.codigo,{...p,valorEsperado:'3,59'}),/divergente/);
  assert.equal((await estornarEncaminhamentoNaTransacao(c,e.codigo,p)).quantidade,2);
  assert.equal((await estornarEncaminhamentoNaTransacao(c,e.codigo,p)).reutilizada,true);
  if(comPrestacao)assert.equal(await saldo(),saldoInicial);
  await assert.rejects(()=>estornarEncaminhamentoNaTransacao(c,e.codigo,{...p,requisicaoId:crypto.randomUUID()}),/estornado/);
  assert.equal((await c.query('SELECT count(*)::int AS n FROM '+ESCOLHAS+' WHERE cheque_encaminha_cod=$1 AND estornado_em IS NOT NULL',[e.codigo])).rows[0].n,2);
  const antigo=(await c.query('SELECT recibo,estorno_requisicao_id FROM '+ENCAM+' WHERE codigo=$1',[e.codigo])).rows[0];assert.equal(antigo.recibo.requisicaoId,enc.requisicaoId);assert.equal(antigo.estorno_requisicao_id,p.requisicaoId);
  for(const codigo of ids.slice(0,2)){const r=(await ctl.listarCheques({codigo,pago:'N'},tx))[0];assert.equal(r.chequeEncaminhaCod,null);assert.ok(r.versaoOperacao);}
  const reenvio={...enc,requisicaoId:crypto.randomUUID(),cheques:await cheques(ids.slice(0,2))};
  const e2=await encaminharChequesNaTransacao(c,reenvio);assert.ok(e2.codigo>e.codigo);if(comPrestacao){vinculos.push(e2.prestacaoVinculada.pagamentoId);assert.equal(await saldo(),saldoInicial-360);}
  const x=(await ctl.listarCheques({codigo:ids[0],pago:'C'},tx))[0],liq={requisicaoId:crypto.randomUUID(),versaoOperacao:x.versaoOperacao,valorEsperado:'1,25',situacaoEsperada:'C',dataPgto:'2026-12-25',observacao:'TESTE',confirmarLiquidacao:true};requisicoes.push(liq.requisicaoId);
  await assert.rejects(()=>liquidarChequeNaTransacao(c,x.codigo,{...liq,dataPgto:'2026-12-24'}),/anterior/);
  const l=await liquidarChequeNaTransacao(c,x.codigo,liq);assert.equal(l.pago,'S');assert.equal((await liquidarChequeNaTransacao(c,x.codigo,liq)).reutilizada,true);if(comPrestacao){assert.equal(l.prestacaoSemNovoAbatimento,true);assert.equal(await saldo(),saldoInicial-360);}
  assert.equal((await ctl.listarCheques({codigo:x.codigo,pago:'S'},tx))[0].chequeEncaminhaCod,e2.codigo);
  await assert.rejects(()=>estornarEncaminhamentoNaTransacao(c,e2.codigo,{...p,encaminhamentoId:reenvio.requisicaoId,requisicaoId:crypto.randomUUID()}),/liquidado/);
  assert.equal((await ctl.listarCheques({codigo:ids[1],pago:'C'},tx))[0].chequeEncaminhaCod,e2.codigo);
  const y=(await ctl.listarCheques({codigo:ids[2],pago:'N'},tx))[0],ln={...liq,requisicaoId:crypto.randomUUID(),versaoOperacao:y.versaoOperacao,valorEsperado:'0,01',situacaoEsperada:'N'};requisicoes.push(ln.requisicaoId);
  assert.equal((await liquidarChequeNaTransacao(c,y.codigo,ln)).encaminhamentoCodigo,null);
  const totalDepois=(await c.query('SELECT sum(valor)::text AS total FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::int[])',[ids])).rows[0].total;
  assert.equal(totalAntes,totalDepois);
  return {grupos:[e.codigo,e2.codigo],pagamentos:ids,requisicoes,vinculos,prestacaoId:selecao.prestacaoId??null,prestacaoTeste,saldoInicial,fornecedorPostgres:comPrestacao==='nativa',abatimentoNoEncaminhamento:Boolean(comPrestacao),estornoRestauraSaldo:Boolean(comPrestacao),liquidacaoSemNovoAbatimento:Boolean(comPrestacao),estornoIntegral:true,reciboOriginalPreservado:true,reenvioIdempotente:true,reencaminhamento:true,liquidacaoC:true,liquidacaoN:true,estornoAposLiquidacaoBloqueado:true,valorPedidoInalterado:true};
 },{testeReversao:true});
 const o=r.pagamento,v=await pool.query('SELECT (SELECT count(*) FROM '+ENCAM+' WHERE codigo=ANY($1::int[])) grupos,(SELECT count(*) FROM '+ESCOLHAS+' WHERE cheque_encaminha_cod=ANY($1::int[])) itens,(SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($2::int[])) pagamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=ANY($3::uuid[])) recibos',[o.grupos,o.pagamentos,o.requisicoes]);
 assert.ok(Object.values(v.rows[0]).every(n=>Number(n)===0));
 if(comPrestacao){const p=await pool.query('SELECT saldo_restante,(SELECT count(*) FROM public.prestacao_pagamentos WHERE id=ANY($2::int[])) AS pagamentos,(SELECT count(*) FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=ANY($2::int[])) AS origens FROM public.prestacoes WHERE id=$1',[o.prestacaoId,o.vinculos]);if(o.prestacaoTeste){assert.equal(p.rowCount,0);const z=await pool.query('SELECT (SELECT count(*) FROM public.prestacao_pagamentos WHERE id=ANY($2::int[])) pagamentos,(SELECT count(*) FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=ANY($2::int[])) origens,(SELECT count(*) FROM public.prestacao_itens WHERE prestacao_id=$1) itens,(SELECT count(*) FROM public.prestacao_logs WHERE prestacao_id=$1) logs',[o.prestacaoId,o.vinculos]);assert.ok(Object.values(z.rows[0]).every(n=>Number(n)===0));}
 else{assert.equal(centavosBanco(p.rows[0].saldo_restante),o.saldoInicial);assert.equal(Number(p.rows[0].pagamentos)+Number(p.rows[0].origens),0);}}
 return {...o,semPersistencia:true};
}
// Crédito do cliente não é pedido: pagamento e extrato são gravados juntos.
function centavosSaldo(v){
 if(!['string','number'].includes(typeof v)||!/^[-]?\d{1,12}(?:[.,]\d{1,2})?$/.test(String(v)))throw erroDireto('Saldo esperado inválido.');
 const n=Number(String(v).replace(',','.'));
 if(!Number.isSafeInteger(Math.round(n*100)))throw erroDireto('Saldo esperado inválido.');
 return Math.round(n*100);
}
function dataCredito(v){
 const dt=new Date(String(v)+'T00:00:00Z');
 if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(+dt)||dt.toISOString().slice(0,10)!==v||Number(v.slice(0,4))<1900)throw erroDireto('Data inválida.');
 return v;
}
function normalizarCreditoCliente(favorecido,lancamento,p){
 const editar=lancamento!=null,acao=editar?'credito_cliente_editar':'credito_cliente_incluir';
 const permitidos=editar?['requisicaoId','versaoOperacao','saldoEsperado','autorizarExcedente','valor','dataLancamento','descricao','observacao']:['requisicaoId','saldoEsperado','autorizarExcedente','valor','condicao','dataPgto','dataVencimento','numeroCheque','titularCheque','observacao'];
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!permitidos.includes(k))||!uuid.test(p.requisicaoId||''))throw erroDireto('Dados ou identificador de requisição inválidos.');
 const d={acao,favorecido:inteiroExato(favorecido,'cliente',{positivo:true}),lancamento:editar?inteiroExato(lancamento,'lançamento',{positivo:true}):null,centavos:centavosExatos(p.valor),saldoEsperado:centavosSaldo(p.saldoEsperado),autorizarExcedente:p.autorizarExcedente===true,observacao:String(p.observacao??'').trim()};
 if(d.observacao.length>300||d.centavos>99999999999999)throw erroDireto('Valor ou observação fora do limite.');
 if(editar){
  if(!uuid.test(p.versaoOperacao||''))throw erroDireto('Releia o lançamento: versão obrigatória.',409);
  d.versao=p.versaoOperacao.toLowerCase();d.dataLancamento=dataCredito(p.dataLancamento);d.descricao=String(p.descricao??'').trim();
  if(d.descricao.length>300)throw erroDireto('Descrição extensa.');
 }else{
  if(!['C','V'].includes(p.condicao))throw erroDireto('Condição inválida.');
  d.condicao=p.condicao;
  if(d.condicao==='C'){
   if(p.dataPgto!=null)throw erroDireto('Cheque não pode ter data de liquidação ao receber.');
   d.dataVencimento=dataCredito(p.dataVencimento);d.numeroCheque=String(p.numeroCheque??'').trim();d.titularCheque=String(p.titularCheque??'').trim();
   if(!d.titularCheque||d.titularCheque.length>100||d.numeroCheque.length>10)throw erroDireto('Informe titular do cheque e número de até 10 caracteres.');
  }else{
   if(p.dataVencimento!=null||p.numeroCheque!=null||p.titularCheque!=null)throw erroDireto('Campos de cheque incompatíveis com pagamento à vista.');
   d.dataPgto=dataCredito(p.dataPgto);
  }
 }
 const id=p.requisicaoId.toLowerCase(),hash=crypto.createHash('sha256').update(JSON.stringify(['credito-cliente-v1',d])).digest('hex');
 return {d,id,hash};
}
async function saldoCreditoCliente(c,favorecido){
 const r=await c.query('SELECT COALESCE(sum(valor_debito-valor_credito),0) AS saldo FROM public.cliente_credito_lancamentos WHERE favorecido=$1 AND cancelado_em IS NULL',[favorecido]);
 return centavosBanco(r.rows[0].saldo);
}
async function conferirCreditoCliente(c,p){
 const q=await c.query("SELECT *,data_lancamento::text AS data_iso FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id=$1 FOR UPDATE",[String(p.codigo)]);
 const l=q.rows[0];
 const r=await c.query("SELECT recibo FROM "+OPERACOES+" WHERE acao='credito_cliente_incluir' AND codigo=$1",[p.codigo]);
 const original=r.rows[0]?.recibo;
 if(q.rowCount!==1||r.rowCount!==1||!original||Number(original.lancamento.id)!==Number(l.id)||Number(original.lancamento.favorecido)!==Number(p.cliente_id)||p.classificacao!=='financeiro_cliente'||p.numero_pedido!=null||l.tipo!=='PAGAMENTO_CLIENTE'||l.cancelado_em!=null||Number(l.favorecido)!==Number(p.cliente_id)||centavosBanco(l.valor_credito)!==centavosBanco(p.valor)||centavosBanco(l.valor_debito)!==0||l.numero_pedido!=null||l.origem_empresa!=null||l.origem_saida!=null||l.origem_pdv!=null)throw erroDireto('Pagamento histórico ou vínculo do crédito divergente; alteração bloqueada.',409);
 return l;
}
// Histórico só pode movimentar o cheque físico, jamais editar o recebimento
// ou recriar o crédito. Revalida a origem imutável e bloqueia o lançamento
// migrado único na mesma transação que movimenta o cheque.
async function conferirCreditoChequeMovimento(c,p,paraEstornoHistorico=false){
 if(p.codigo_historico==null)return conferirCreditoCliente(c,p);
 // Exclusão inicial confere a origem C; demais movimentos só aceitam
 // origem N ou origem C após overlay íntegro.
 const origem=paraEstornoHistorico?chequeHistorico.origemValidaParaEstorno:chequeHistorico.origemValida;
 const q=await c.query(`SELECT l.*,l.data_lancamento::text AS data_iso
  FROM erp_operacional.pagamentos_v2 p JOIN ${ORIGEM}."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=p.codigo
  JOIN public.cliente_credito_lancamentos l ON l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=p.codigo::text
  WHERE p.codigo=$1 AND p.condicao='C' AND ${origem('p','o',ORIGEM)}
  AND ${chequeHistorico.creditoHistoricoValido('p','o',ORIGEM)} FOR UPDATE OF p,l`,[p.codigo]);
 const l=q.rows[0];
 if(q.rowCount!==1||p.classificacao!=='financeiro_cliente'||p.numero_pedido!=null||Number(l.favorecido)!==Number(p.cliente_id)||centavosBanco(l.valor_credito)!==centavosBanco(p.valor)||centavosBanco(l.valor_debito)!==0)throw erroDireto('Vínculo do crédito histórico divergente; movimento bloqueado.',409);
 return l;
}
async function operarCreditoClienteNaTransacao(c,favorecido,lancamento,payload){
 const {d,id,hash}=normalizarCreditoCliente(favorecido,lancamento,payload);
 const anterior=await reciboMovimento(c,id,hash);
 if(anterior)return anterior;
 await bloquearDependenciasCheque(c);
 const cliente=await c.query("SELECT id,nome FROM public.clientes WHERE id=$1 AND tipofavorecido=1 AND desativado='N' AND trim(coalesce(nome,''))<>'' FOR SHARE",[d.favorecido]);
 if(cliente.rowCount!==1)throw erroDireto('Cliente PostgreSQL não encontrado ou inativo.',409);
 const saldoAntes=await saldoCreditoCliente(c,d.favorecido);
 if(saldoAntes!==d.saldoEsperado)throw erroDireto('Saldo do cliente mudou. Releia o extrato.',409);
 const hoje=(await c.query("SELECT (now() AT TIME ZONE 'America/Fortaleza')::date::text AS hoje")).rows[0].hoje;
 let pg,l,anteriorValor=0,desc,dt;
 if(d.lancamento==null){
  dt=d.condicao==='C'?hoje:d.dataPgto;
  if(dt>hoje)throw erroDireto('Data de recebimento não pode ser futura.',409);
  if(d.centavos>Math.max(saldoAntes,0)&&!d.autorizarExcedente)throw erroDireto('Valor supera a dívida atual. Confirme o excedente de crédito.',409);
  const limite=await limiteCodigo(c),codigo=Number((await c.query("SELECT nextval('erp_operacional.pagamentos_v2_codigo_seq') AS codigo")).rows[0].codigo);
  if(!Number.isSafeInteger(codigo)||codigo<=limite||codigo>2147483647)throw Error('Sequência de pagamentos divergente.');
  const obs=d.observacao||'Pagamento de crédito do cliente',cheque=d.condicao==='C';
  const r=await c.query(`INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao,versao_operacao)
   VALUES($1,NULL,$2,$3,$4,$5,$6,$7,$8,$9,$10,'financeiro_cliente',$11) RETURNING *`,[codigo,d.favorecido,d.condicao,cheque?d.dataVencimento:null,cheque?'N':'S',cheque?null:dt,(d.centavos/100).toFixed(2),cheque?d.titularCheque:'',obs,cheque?d.numeroCheque:'',crypto.randomUUID()]);
  if(r.rowCount!==1)throw Error('Pagamento não conferiu.');pg=r.rows[0];
  desc=cheque?'Cheque recebido no crédito do cliente - vencimento '+d.dataVencimento.split('-').reverse().join('/'):'Pagamento recebido no crédito do cliente';
  const x=await c.query(`INSERT INTO public.cliente_credito_lancamentos(favorecido,cliente_nome_snapshot,data_lancamento,tipo,descricao,origem_tipo,origem_id,valor_debito,valor_credito,observacao)
    VALUES($1,$2,$3,'PAGAMENTO_CLIENTE',$4,'GEORGE_VENDAS_PGTO',$5,0,$6,$7) RETURNING *`,[d.favorecido,String(cliente.rows[0].nome).slice(0,200),dt,desc,String(codigo),(d.centavos/100).toFixed(2),obs]);
  if(x.rowCount!==1)throw Error('Lançamento não conferiu.');l=x.rows[0];
 }else{
  const r=await c.query(`SELECT p.*,p.data_pgto::date::text AS data_pgto_iso FROM public.cliente_credito_lancamentos l JOIN erp_operacional.pagamentos_v2 p ON l.origem_id=p.codigo::text WHERE l.id=$1 AND l.favorecido=$2 AND l.tipo='PAGAMENTO_CLIENTE' AND l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.cancelado_em IS NULL AND p.versao_operacao=$3 AND p.classificacao='financeiro_cliente' AND p.numero_pedido IS NULL AND p.cliente_id=$2 AND NOT EXISTS(SELECT 1 FROM ${ORIGEM}."GEORGE_VENDAS_PGTO" o WHERE o."CODIGO"=p.codigo) AND NOT EXISTS(SELECT 1 FROM ${ESCOLHAS} i WHERE i.carrada_pedidos_pgto_cod=p.codigo) AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamentos pp WHERE pp.origem_pagamento_codigo=p.codigo) AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamento_origens po WHERE po.origem_pagamento_codigo=p.codigo) FOR UPDATE OF p`,[d.lancamento,d.favorecido,d.versao]);
  if(r.rowCount!==1)throw erroDireto('Pagamento histórico, vinculado ou versão desatualizada.',409);
  pg=r.rows[0];l=await conferirCreditoCliente(c,pg);
  if((pg.condicao==='V'&&(pg.pago!=='S'||pg.data_pgto_iso!==l.data_iso))||(pg.condicao==='C'&&(pg.pago!=='N'||pg.data_pgto!=null))||!['C','V'].includes(pg.condicao))throw erroDireto('Cheque encaminhado/liquidado ou situação incompatível com alteração.',409);
  anteriorValor=centavosBanco(pg.valor);
  if(d.centavos-anteriorValor>Math.max(saldoAntes,0)&&!d.autorizarExcedente)throw erroDireto('Alteração gera crédito excedente; confirme.',409);
  dt=d.dataLancamento;
  if(dt>hoje)throw erroDireto('Data de recebimento não pode ser futura.',409);
  const v=await c.query("UPDATE erp_operacional.pagamentos_v2 SET valor=$2,observacao=$3,versao_operacao=$4,data_pgto=CASE WHEN condicao='V' THEN $5::date ELSE NULL END WHERE codigo=$1 RETURNING *",[pg.codigo,(d.centavos/100).toFixed(2),d.observacao,crypto.randomUUID(),dt]);
  if(v.rowCount!==1)throw Error('Alteração de pagamento não conferiu.');pg=v.rows[0];
  const x=await c.query("UPDATE public.cliente_credito_lancamentos SET valor_credito=$2,data_lancamento=$3,descricao=$4,observacao=$5,updated_at=NOW() WHERE id=$1 RETURNING *",[l.id,(d.centavos/100).toFixed(2),dt,d.descricao||null,d.observacao||null]);
  if(x.rowCount!==1)throw Error('Alteração de crédito não conferiu.');l=x.rows[0];
 }
 if(pg.cliente_id!==d.favorecido||pg.numero_pedido!=null||centavosBanco(pg.valor)!==d.centavos||Number(l.favorecido)!==d.favorecido||String(l.origem_id)!==String(pg.codigo)||centavosBanco(l.valor_credito)!==d.centavos||centavosBanco(l.valor_debito)!==0)throw Error('Pagamento e extrato divergentes.');
 const saldoApos=await saldoCreditoCliente(c,d.favorecido);
 if(saldoApos!==saldoAntes+anteriorValor-d.centavos)throw Error('Saldo do crédito não conferiu.');
 const recibo={acao:d.acao,codigo:pg.codigo,numeroPedido:null,requisicaoId:id,lancamento:l,pagamento:pg,saldoAntes:saldoAntes/100,saldoApos:saldoApos/100};
 await guardarRecibo(c,id,hash,recibo);
 return {...recibo,reutilizada:false};
}
async function operarCreditoCliente(favorecido,lancamento,p,opcoes={}){
 return (await transacao(c=>operarCreditoClienteNaTransacao(c,favorecido,lancamento,p),opcoes)).pagamento;
}
// Lote confirmado: mantém um recibo próprio e os recibos individuais usados
// para editar, encaminhar e liquidar cada cheque no fluxo financeiro existente.
const ACAO_LOTE_CHEQUES='credito_cliente_cheques_lote';
const MAX_CHEQUES_LOTE=24;
const chaveChequeLote=v=>String(v).trim().replace(/\s+/g,' ').toUpperCase().normalize('NFD').replace(/\p{M}/gu,'');
const chaveNumeroChequeLote=v=>chaveChequeLote(v).replace(/^0+(?=\d+$)/,'');
function normalizarLoteChequesCliente(favorecido,p){
 if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!['requisicaoId','saldoEsperado','autorizarExcedente','cheques'].includes(k))||!uuid.test(p.requisicaoId||'')||!Array.isArray(p.cheques)||!p.cheques.length||p.cheques.length>MAX_CHEQUES_LOTE)throw erroDireto('Informe de 1 a '+MAX_CHEQUES_LOTE+' cheques e o identificador do lote.');
 const id=p.requisicaoId.toLowerCase();
 const d={favorecido:inteiroExato(favorecido,'cliente',{positivo:true}),saldoEsperado:centavosSaldo(p.saldoEsperado),autorizarExcedente:p.autorizarExcedente===true,cheques:[]};
 const chaves=new Set();
 let total=0;
 for(const [i,cheque] of p.cheques.entries()){
  if(!cheque||typeof cheque!=='object'||Array.isArray(cheque)||Object.keys(cheque).some(k=>!['valor','numeroCheque','titularCheque','dataVencimento','observacao'].includes(k))||typeof cheque.numeroCheque!=='string'||!cheque.numeroCheque.trim()||typeof cheque.titularCheque!=='string'||(cheque.observacao!=null&&typeof cheque.observacao!=='string'))throw erroDireto('Cheque '+(i+1)+': informe número, titular, valor e vencimento.');
  let dados;
  try{dados=normalizarCreditoCliente(d.favorecido,null,{...cheque,condicao:'C',requisicaoId:id,saldoEsperado:p.saldoEsperado,autorizarExcedente:d.autorizarExcedente}).d;}
  catch(e){throw erroDireto('Cheque '+(i+1)+': '+e.message);}
  const item={centavos:dados.centavos,numeroCheque:dados.numeroCheque,titularCheque:dados.titularCheque,dataVencimento:dados.dataVencimento,observacao:dados.observacao};
  const chave=JSON.stringify([chaveNumeroChequeLote(item.numeroCheque),chaveChequeLote(item.titularCheque),item.dataVencimento,item.centavos]);
  if(chaves.has(chave))throw erroDireto('Cheque '+(i+1)+' duplicado no lote. Revise antes de salvar.',409);
  chaves.add(chave);total+=item.centavos;d.cheques.push(item);
 }
 if(!Number.isSafeInteger(total)||Math.abs(d.saldoEsperado-total)>99999999999999)throw erroDireto('Valor total ou saldo resultante fora do limite.');
 const hash=crypto.createHash('sha256').update(JSON.stringify(['credito-cliente-cheques-lote-v1',d])).digest('hex');
 return {d,id,hash,total};
}
function idChequeDoLote(id,i){
 // Chaves estáveis, distintas da chave principal e compatíveis com UUID.
 const b=crypto.createHash('sha256').update('credito-cliente-cheque-item-v1:'+id+':'+i).digest().subarray(0,16);
 b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;
 const h=b.toString('hex');
 return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
async function verificarDuplicadosChequesLote(c,cheques){
 // Não identifica cheques apenas pelo número: titulares e contas podem
 // ter numerações iguais. Bloqueia identificação coincidente nos 4 campos.
 const itens=cheques.map((x,i)=>({pos:i+1,numero:chaveNumeroChequeLote(x.numeroCheque),titular:chaveChequeLote(x.titularCheque),vencimento:x.dataVencimento,valor:(x.centavos/100).toFixed(2)}));
 const sqlChave=col=>`upper(btrim(regexp_replace(translate(coalesce(${col},''),'ÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇáàâãäéèêëíìîïóòôõöúùûüç','AAAAAEEEEIIIIOOOOOUUUUCaaaaaeeeeiiiiooooouuuuc'),'[[:space:]]+',' ','g')))`;
 const n=sqlChave('p.numero_cheque'),numeroSQL=`CASE WHEN ${n} ~ '^[0-9]+$' THEN COALESCE(NULLIF(ltrim(${n},'0'),''),'0') ELSE ${n} END`;
 const r=await c.query(`SELECT q.pos,p.codigo FROM jsonb_to_recordset($1::jsonb) AS q(pos int,numero text,titular text,vencimento date,valor numeric)
  JOIN erp_operacional.pagamentos_v2 p ON p.condicao='C' AND p.data_vencimento::date=q.vencimento AND p.valor=q.valor
   AND ${numeroSQL}=q.numero AND ${sqlChave('p.titular_cheque')}=q.titular
  ORDER BY q.pos,p.codigo LIMIT 1`,[JSON.stringify(itens)]);
 if(r.rowCount)throw erroDireto('Cheque '+r.rows[0].pos+' já consta nos pagamentos (código '+r.rows[0].codigo+'). Revise o lote.',409);
}
async function operarChequesLoteNaTransacao(c,favorecido,payload){
 const {d,id,hash,total}=normalizarLoteChequesCliente(favorecido,payload);
 const anterior=await reciboMovimento(c,id,hash);
 if(anterior)return anterior;
 await bloquearDependenciasCheque(c);
 const saldoAntes=await saldoCreditoCliente(c,d.favorecido);
 if(saldoAntes!==d.saldoEsperado)throw erroDireto('Saldo do cliente mudou. Releia o extrato.',409);
 if(total>Math.max(saldoAntes,0)&&!d.autorizarExcedente)throw erroDireto('Valor total supera a dívida atual. Confirme o excedente de crédito.',409);
 await verificarDuplicadosChequesLote(c,d.cheques);
 const cheques=[];
 let saldoRestante=saldoAntes;
 for(const [i,item] of d.cheques.entries()){
  const requisicaoId=idChequeDoLote(id,i);
  if(requisicaoId===id)throw Error('Identificadores do lote divergentes.');
  const r=await operarCreditoClienteNaTransacao(c,d.favorecido,null,{condicao:'C',requisicaoId,saldoEsperado:(saldoRestante/100).toFixed(2),autorizarExcedente:d.autorizarExcedente,valor:(item.centavos/100).toFixed(2),numeroCheque:item.numeroCheque,titularCheque:item.titularCheque,dataVencimento:item.dataVencimento,observacao:item.observacao});
  if(r.reutilizada)throw erroDireto('Identificador do cheque já utilizado em outra operação.',409,'REQUISICAO_CONFLITANTE');
  saldoRestante-=item.centavos;
  cheques.push({codigo:r.codigo,lancamento:r.lancamento,pagamento:r.pagamento});
 }
 const saldoApos=await saldoCreditoCliente(c,d.favorecido);
 if(saldoApos!==saldoAntes-total||saldoApos!==saldoRestante||new Set(cheques.map(x=>x.codigo)).size!==cheques.length)throw Error('Saldo ou recibos do lote não conferiram.');
 const recibo={acao:ACAO_LOTE_CHEQUES,codigo:null,numeroPedido:null,requisicaoId:id,favorecido:d.favorecido,valorTotal:total/100,saldoAntes:saldoAntes/100,saldoApos:saldoApos/100,cheques};
 await guardarRecibo(c,id,hash,recibo);
 return {...recibo,reutilizada:false};
}
async function operarChequesLote(favorecido,p,opcoes={}){
 return (await transacao(c=>operarChequesLoteNaTransacao(c,favorecido,p),opcoes)).pagamento;
}
async function testarCreditoCliente(favorecido){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  const saldo=await saldoCreditoCliente(c,favorecido),fmt=n=>(n/100).toFixed(2),req=()=>crypto.randomUUID();
  const hoje=(await c.query("SELECT (now() AT TIME ZONE 'America/Fortaleza')::date::text AS hoje")).rows[0].hoje;
  const p={valor:'1,25',condicao:'V',dataPgto:hoje,observacao:'TESTE_REVERSAO_CREDITO',saldoEsperado:fmt(saldo),autorizarExcedente:true,requisicaoId:req()};
  await assert.rejects(()=>operarCreditoClienteNaTransacao(c,favorecido,null,{...p,saldoEsperado:fmt(saldo+1)}),/Saldo do cliente mudou/);
  const a=await operarCreditoClienteNaTransacao(c,favorecido,null,p),rep=await operarCreditoClienteNaTransacao(c,favorecido,null,p);
  assert.equal(rep.reutilizada,true);assert.equal(rep.codigo,a.codigo);assert.equal(a.saldoApos,(saldo-125)/100);
  await assert.rejects(()=>operarCreditoClienteNaTransacao(c,favorecido,null,{...p,valor:'2,00'}),/já utilizado/);
  const e={valor:'2,35',dataLancamento:hoje,descricao:'TESTE_REVERSAO_CREDITO',observacao:'TESTE',saldoEsperado:fmt(saldo-125),autorizarExcedente:true,versaoOperacao:a.pagamento.versao_operacao,requisicaoId:req()};
  const b=await operarCreditoClienteNaTransacao(c,favorecido,a.lancamento.id,e);assert.equal(b.saldoApos,(saldo-235)/100);
  assert.equal((await operarCreditoClienteNaTransacao(c,favorecido,a.lancamento.id,e)).reutilizada,true);
  await assert.rejects(()=>operarCreditoClienteNaTransacao(c,favorecido,a.lancamento.id,{...e,requisicaoId:req(),saldoEsperado:fmt(saldo-235)}),/versão desatualizada/);
  const q={valor:'1,00',condicao:'C',dataVencimento:hoje,numeroCheque:'TESTE',titularCheque:'TESTE',saldoEsperado:fmt(saldo-235),autorizarExcedente:true,requisicaoId:req()};
  const cc=await operarCreditoClienteNaTransacao(c,favorecido,null,q);assert.equal(cc.pagamento.pago,'N');assert.equal(cc.pagamento.numero_pedido,null);
  const ce={...e,valor:'1,50',saldoEsperado:fmt(saldo-335),versaoOperacao:cc.pagamento.versao_operacao,requisicaoId:req()};
  const ed=await operarCreditoClienteNaTransacao(c,favorecido,cc.lancamento.id,ce);assert.equal(ed.pagamento.pago,'N');assert.equal(ed.pagamento.data_pgto,null);assert.equal(ed.saldoApos,(saldo-385)/100);
  const tx=txConsultaCheque(c),ctl=require('../legado/postgres-leitura/cheques.service');
  const disponivel=(await ctl.listarCheques({codigo:cc.codigo,pago:'N'},tx))[0];
  assert.ok(disponivel.disponivelEncaminhamento&&disponivel.cliente&&!disponivel.numeroPedido);
  const prest=await c.query(`SELECT p.id,p.fornecedor_id,p.saldo_restante::text AS saldo FROM public.prestacoes p JOIN public.fornecedores f ON f.id=p.fornecedor_id WHERE p.status='ABERTA' AND p.saldo_restante>=1.50
    AND p.total_material=COALESCE((SELECT sum(total_item) FROM public.prestacao_itens WHERE prestacao_id=p.id),0) AND p.total_pago=COALESCE((SELECT sum(valor) FROM public.prestacao_pagamentos WHERE prestacao_id=p.id),0) AND p.saldo_restante=p.total_material-p.total_pago AND NOT EXISTS(SELECT 1 FROM public.prestacao_creditos_fornecedor WHERE prestacao_origem_id=p.id AND status IN ('PENDENTE','UTILIZADO')) ORDER BY p.id LIMIT 1`);
  assert.equal(prest.rowCount,1);const ps=prest.rows[0],saldoPrest=centavosBanco(ps.saldo);
  const enc={data:hoje,fornecedorPostgresId:ps.fornecedor_id,prestacaoId:ps.id,saldoEsperado:ps.saldo,observacao:'TESTE_CREDITO_CHEQUE',requisicaoId:req(),cheques:[{codigo:cc.codigo,versaoOperacao:disponivel.versaoOperacao,valorEsperado:'1,50'}]};
  const g=await encaminharChequesNaTransacao(c,enc);
  assert.equal(g.creditosCliente[0].lancamentoId,Number(cc.lancamento.id));assert.equal(g.prestacaoVinculada.origens[0].saida,null);assert.equal((await totaisPrestacao(c,ps.id)).saldo,saldoPrest-150);assert.equal(await saldoCreditoCliente(c,favorecido),saldo-385);
  const est={encaminhamentoId:enc.requisicaoId,quantidadeEsperada:1,valorEsperado:'1,50',motivo:'TESTE',confirmarEstorno:true,requisicaoId:req()};
  const estRec=await estornarEncaminhamentoNaTransacao(c,g.codigo,est);assert.equal(estRec.creditosClientePreservados[0].lancamentoId,Number(cc.lancamento.id));assert.equal((await totaisPrestacao(c,ps.id)).saldo,saldoPrest);assert.equal(await saldoCreditoCliente(c,favorecido),saldo-385);
  const novo=(await ctl.listarCheques({codigo:cc.codigo,pago:'N'},tx))[0],enc2={...enc,requisicaoId:req(),cheques:[{...enc.cheques[0],versaoOperacao:novo.versaoOperacao}]};
  const g2=await encaminharChequesNaTransacao(c,enc2),pr=(await ctl.listarCheques({codigo:cc.codigo,pago:'C'},tx))[0],liq={requisicaoId:req(),versaoOperacao:pr.versaoOperacao,valorEsperado:'1,50',situacaoEsperada:'C',dataPgto:hoje,confirmarLiquidacao:true};
  const lq=await liquidarChequeNaTransacao(c,cc.codigo,liq);assert.equal(lq.creditoClientePreservado.id,Number(cc.lancamento.id));assert.ok(lq.prestacaoSemNovoAbatimento);assert.equal((await totaisPrestacao(c,ps.id)).saldo,saldoPrest-150);assert.equal(await saldoCreditoCliente(c,favorecido),saldo-385);
  await assert.rejects(()=>estornarEncaminhamentoNaTransacao(c,g2.codigo,{...est,requisicaoId:req(),encaminhamentoId:enc2.requisicaoId}),/liquidado/);
  const qn={...q,valor:'0,01',saldoEsperado:fmt(saldo-385),requisicaoId:req()};
  const n=await operarCreditoClienteNaTransacao(c,favorecido,null,qn),ln={...liq,requisicaoId:req(),versaoOperacao:n.pagamento.versao_operacao,valorEsperado:'0,01',situacaoEsperada:'N'};
  const nl=await liquidarChequeNaTransacao(c,n.codigo,ln);assert.equal(nl.creditoClientePreservado.id,Number(n.lancamento.id));assert.equal(await saldoCreditoCliente(c,favorecido),saldo-386);
  return {cliente:favorecido,saldoInicial:saldo,codigos:[a.codigo,cc.codigo,n.codigo],lancamentos:[a.lancamento.id,cc.lancamento.id,n.lancamento.id],requisicoes:[p.requisicaoId,e.requisicaoId,q.requisicaoId,ce.requisicaoId,est.requisicaoId,liq.requisicaoId,qn.requisicaoId,ln.requisicaoId],liquidacaoSemEncaminhamento:true,grupos:[g.codigo,g2.codigo],prestacao:ps.id,saldoPrestacaoInicial:saldoPrest,vinculos:[g.prestacaoVinculada.pagamentoId,g2.prestacaoVinculada.pagamentoId],avista:true,cheque:true,edicaoAtomica:true,reenvioIdempotente:true,saldoConferido:true,chequeSemPedido:true,encaminhamentoPrestacao:true,estornoRestauraPrestacao:true,liquidacaoSemNovoAbatimento:true,creditoClientePreservado:true};
 },{testeReversao:true});
 const o=r.pagamento,x=await pool.query('SELECT (SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::int[])) pagamentos,(SELECT count(*) FROM public.cliente_credito_lancamentos WHERE id=ANY($2::bigint[])) lancamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=ANY($3::uuid[])) recibos,(SELECT COALESCE(sum(valor_debito-valor_credito),0) FROM public.cliente_credito_lancamentos WHERE favorecido=$4 AND cancelado_em IS NULL) saldo',[o.codigos,o.lancamentos,o.requisicoes,favorecido]);
 assert.equal(Number(x.rows[0].pagamentos)+Number(x.rows[0].lancamentos)+Number(x.rows[0].recibos),0);assert.equal(centavosBanco(x.rows[0].saldo),o.saldoInicial);
 const z=await pool.query('SELECT (SELECT count(*) FROM '+ENCAM+' WHERE codigo=ANY($1::int[])) grupos,(SELECT count(*) FROM '+ESCOLHAS+' WHERE cheque_encaminha_cod=ANY($1::int[])) itens,(SELECT count(*) FROM public.prestacao_pagamentos WHERE id=ANY($2::int[])) pagamentos,(SELECT count(*) FROM public.prestacao_pagamento_origens WHERE prestacao_pagamento_id=ANY($2::int[])) origens,(SELECT saldo_restante FROM public.prestacoes WHERE id=$3) saldo',[o.grupos,o.vinculos,o.prestacao]);
 assert.equal(Object.entries(z.rows[0]).filter(([k])=>k!=='saldo').reduce((n,[,v])=>n+Number(v),0),0);assert.equal(centavosBanco(z.rows[0].saldo),o.saldoPrestacaoInicial);
 return {...o,semPersistencia:true};
}
async function testarCheque(ref){
 const assert=require('node:assert/strict');
 const r=await transacao(async c=>{
  const p={...ref,condicao:'C',valor:'1,00',dataVencimento:'2027-01-25',numeroCheque:'TESTE',titularCheque:'TESTE_REVERSAO_CHEQUE',observacao:'TESTE_REVERSAO_CHEQUE',requisicaoId:crypto.randomUUID()};
  const a=await operarDiretoNaTransacao(c,'incluir',null,p),re=await operarDiretoNaTransacao(c,'incluir',null,p);assert.equal(re.reutilizada,true);
  const pg=a.detalhe.pagamentos.find(v=>v.codigo===a.recibo.codigo);assert.equal(pg.condicao,'C');assert.equal(pg.pago,'N');assert.equal(pg.numeroCheque,'TESTE');
  const preparar=require('../legado/postgres-leitura/query').prepare,tx={query:async(sql,params)=>{const x=preparar(sql,params,ORIGEM,{v2:true,vendedores:true});return (await c.query(x.text,x.values)).rows;}};
  const ctl=require('../legado/postgres-leitura/cheques.service');
  const lista=await ctl.listarCheques({codigo:a.recibo.codigo},tx);assert.equal(lista.length,1);assert.equal(lista[0].numeroCheque,'TESTE');assert.equal(lista[0].pago,'N');assert.ok(lista[0].numeroPedido);assert.ok(lista[0].cliente);
  const ed={...p,valor:'2,35',numeroCheque:'TESTE2',requisicaoId:crypto.randomUUID(),versaoOperacao:pg.versaoOperacao};
  const b=await operarDiretoNaTransacao(c,'editar',a.recibo.codigo,ed),linha=b.detalhe.pagamentos.find(v=>v.codigo===a.recibo.codigo);assert.equal(linha.numeroCheque,'TESTE2');assert.equal(linha.valor,2.35);
  const del={...ref,requisicaoId:crypto.randomUUID(),versaoOperacao:linha.versaoOperacao};
  const e=await operarDiretoNaTransacao(c,'excluir',a.recibo.codigo,del);assert.ok(!e.detalhe.pagamentos.some(v=>v.codigo===a.recibo.codigo));assert.equal((await operarDiretoNaTransacao(c,'excluir',a.recibo.codigo,del)).reutilizada,true);
  assert.equal((await ctl.listarCheques({codigo:a.recibo.codigo},tx)).length,0);
  return {codigo:a.recibo.codigo,ids:[p.requisicaoId,ed.requisicaoId,del.requisicaoId],inclusao:true,edicao:true,exclusao:true,consultaControle:true,pagoN:true,reenvioIdempotente:true};
 },{testeReversao:true});
 const o=r.pagamento,x=await pool.query('SELECT (SELECT count(*) FROM erp_operacional.pagamentos_v2 WHERE codigo=$1) pagamentos,(SELECT count(*) FROM '+OPERACOES+' WHERE requisicao_id=ANY($2::uuid[])) operacoes',[o.codigo,o.ids]);assert.ok(Object.values(x.rows[0]).every(n=>Number(n)===0));
 return {...o,semPersistencia:true};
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
module.exports={inserir,alterar,testarCiclo,prepararSequencia,operarDireto,testarFluxoDireto,baixarCredito,testarBaixaCredito,distribuirDireto,testarDistribuicao,testarPrestacao,estornarDistribuicao,buscarDistribuicoesPorCodigos,testarCheque,encaminharCheques,testarEncaminhamentoCheque,estornarEncaminhamento,consultarEncaminhamentoHistoricoEstornavel,consultarItensEstornados,liquidarCheque,testarMovimentosCheque,listarPrestacoesEncaminhamento,listarFornecedoresPostgresCheque,operarCreditoCliente,testarCreditoCliente,operarChequesLote};
