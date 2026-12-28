'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const historico=require('../src/services/pedidos/cheques-historicos.sql');

const serviceFile=path.join(__dirname,'../src/services/pedidos/pagamentos-v2-escrita.service.js');
const serviceSource=fs.readFileSync(serviceFile,'utf8');
const privateMethods='\nreturn {conferirCreditoChequeMovimento,conferirCreditoCliente,origensCheques,encaminharChequesNaTransacao,estornarEncaminhamentoNaTransacao,liquidarChequeNaTransacao};';
function fixture(){
 const payment={codigo:9001,codigo_historico:9001,venda_historica:8001,cliente_venda:7001,cliente_id:7001,classificacao:'financeiro_cliente',numero_pedido:null,condicao:'C',pago:'N',valor:'125.00',versao_operacao:null,data_pgto:null,numero_cheque:'TESTE',titular_cheque:'Teste',data_vencimento:'2027-01-01'};
 const ledger={id:6001,favorecido:7001,valor_credito:'125.00',valor_debito:'0.00',data_iso:'2026-12-21',tipo:'PAGAMENTO_CLIENTE',cancelado_em:null,numero_pedido:null,origem_empresa:null,origem_saida:null,origem_pdv:null};
 const historicalToken=crypto.randomUUID();
 let group=null,item=null,sequence=50000,ledgerValid=true;
 const written=[];
 const rs=rows=>({rows,rowCount:rows.length});
 const projection=()=>({codigo:payment.codigo,codVenda:payment.venda_historica,clienteId:payment.cliente_id,numeroPedido:'',disponivelEncaminhamento:payment.pago==='N'&&ledgerValid,versaoEncaminhamento:payment.versao_operacao||historicalToken,versaoOperacao:payment.versao_operacao,chequeEncaminhaCod:item&&!item.estornado_em?item.cheque_encaminha_cod:null,pago:payment.pago,valor:Number(payment.valor)});
 const ctl={listarCheques:async({codigo,pago,disponiveis})=>((codigo!=null&&codigo!==payment.codigo)||(pago&&pago!==payment.pago)||(disponiveis&&payment.pago!=='N'))?[]:[projection()]};
 const c={query:async(sql,params=[])=>{
  const q=sql.replace(/\s+/g,' ').trim();
  if(q.startsWith('LOCK TABLE'))return rs([]);
  if(q.startsWith('SELECT hash,recibo FROM'))return rs([]);
  if(q.startsWith('SELECT id,nome FROM public.fornecedores'))return rs([{id:11,nome:'Fornecedor de teste'}]);
  if(q.startsWith('SELECT p.*,o."CODIGO" AS codigo_historico'))return rs(payment.pago==='N'&&ledgerValid?[{...payment}]:[]);
  if(q.startsWith('SELECT l.*,l.data_lancamento::text AS data_iso')){
   assert.match(q,/FOR UPDATE OF p,l/);
   assert.match(q,/l\.tipo='PAGAMENTO_CLIENTE' AND l\.cancelado_em IS NULL/);
   assert.deepEqual(params,[payment.codigo]);
   return rs(ledgerValid?[{...ledger}]:[]);
  }
  if(q.startsWith('SELECT *,data_lancamento::text AS data_iso'))return rs([{...ledger}]);
  if(q.startsWith('SELECT recibo FROM erp_operacional.pagamentos_v2_operacoes'))return rs([]);
  if(q.startsWith('SELECT F.FAVORECIDO,F.NOME FROM FAVORECIDOS'))return rs([{favorecido:payment.cliente_id,nome:'Cliente de teste'}]);
  if(q.startsWith('SELECT GREATEST(0, (SELECT max(codigo) FROM '))return rs([{maior:0}]);
  if(q.startsWith('SELECT nextval('))return rs([{codigo:++sequence}]);
  if(q.startsWith('INSERT INTO erp_operacional.cheques_encaminhamentos_v2(')){
   group={codigo:params[0],data_iso:params[1],requisicao_id:params[4],recibo:JSON.parse(params[6]),estornado_em:null};
   written.push('grupo');return rs([]);
  }
  if(q.startsWith('INSERT INTO erp_operacional.cheques_encaminhamentos_itens_v2(')){
   item={codigo:params[0],cheque_encaminha_cod:params[2],valor:params[3],versao_encaminhada:params[5],snapshot:JSON.parse(params[6]),estornado_em:null};
   written.push('item');return rs([]);
  }
  if(q.startsWith("UPDATE erp_operacional.pagamentos_v2 SET pago='C'")){
   payment.pago='C';payment.versao_operacao=params[1];written.push('C');return rs([{codigo:payment.codigo}]);
  }
  if(q.startsWith('SELECT GVP.CODIGO,GVP.PAGO,GVP.DATA_PGTO,GVP.VALOR'))return rs([{...payment}]);
  if(q.startsWith('SELECT *,data::text AS data_iso FROM erp_operacional.cheques_encaminhamentos_v2'))return rs(group?[{...group}]:[]);
  if(q.startsWith('SELECT i.codigo AS escolha,')){
   return rs(group&&!group.estornado_em&&payment.pago==='C'&&ledgerValid?
    [{...payment,escolha:item.codigo,valor_encaminhado:item.valor,versao_encaminhada:item.versao_encaminhada}]:[]);
  }
  if(q.startsWith('INSERT INTO erp_operacional.pagamentos_v2_operacoes(')){written.push('recibo');return rs([]);}
  if(q.startsWith("UPDATE erp_operacional.pagamentos_v2 SET pago='N'")){
   payment.pago='N';payment.versao_operacao=params[1];written.push('N');return rs([{codigo:payment.codigo}]);
  }
  if(q.startsWith('UPDATE erp_operacional.cheques_encaminhamentos_itens_v2 SET estornado_em=now()')){
   item.estornado_em='2026-12-28';written.push('estorno_item');return rs([{codigo:item.codigo}]);
  }
  if(q.startsWith('UPDATE erp_operacional.cheques_encaminhamentos_v2 SET estornado_em=now()')){
   group.estornado_em='2026-12-28';written.push('estorno_grupo');return rs([{codigo:group.codigo}]);
  }
  if(q.startsWith('SELECT E.CODIGO FROM GEORGE_CHEQUES_ESCOLHA'))return rs(item&&!item.estornado_em?[{codigo:item.codigo}]:[]);
  if(q.startsWith('SELECT e.*,e.data::text AS data_iso FROM erp_operacional.cheques_encaminhamentos_v2'))return rs(group&&!group.estornado_em?[{...group}]:[]);
  if(q.startsWith('SELECT p.*,i.cheque_encaminha_cod,'))return rs(ledgerValid?[{...payment,cheque_encaminha_cod:item.cheque_encaminha_cod,versao_encaminhada:item.versao_encaminhada,valor_encaminhado:item.valor,data_encaminhamento:group.data_iso,grupo_estornado:group.estornado_em}]:[]);
  if(q.startsWith("SELECT (now() AT TIME ZONE 'America/Fortaleza')"))return rs([{hoje:'2026-12-28'}]);
  if(q.startsWith("UPDATE erp_operacional.pagamentos_v2 SET pago='S'")){
   payment.pago='S';payment.data_pgto=params[1];payment.versao_operacao=params[2];written.push('S');return rs([{...payment}]);
  }
  throw Error('SQL imprevisto no teste: '+q);
 }};
 const req=id=>{
  if(id==='../../../db/connection')return {};
  if(id==='./cheques-historicos.sql')return historico;
  if(id==='../legado/postgres-leitura/query')return {prepare:(text,values)=>({text,values})};
  if(id==='../legado/postgres-leitura/cheques.service')return ctl;
  if(id==='node:crypto')return crypto;
  throw Error('Importação imprevista: '+id);
 };
 const m={exports:{}};
 const service=vm.compileFunction(serviceSource+privateMethods,['require','module','exports'])(req,m,m.exports);
 const payload=()=>({data:'2026-12-28',fornecedorPostgresId:11,confirmarSemPrestacao:true,observacao:'Teste',requisicaoId:crypto.randomUUID(),cheques:[{codigo:payment.codigo,versaoOperacao:projection().versaoEncaminhamento,valorEsperado:payment.valor}]});
 const estorno=()=>({requisicaoId:crypto.randomUUID(),encaminhamentoId:group.requisicao_id,quantidadeEsperada:1,valorEsperado:payment.valor,motivo:'Teste',confirmarEstorno:true});
 const liquidacao=()=>({requisicaoId:crypto.randomUUID(),versaoOperacao:payment.versao_operacao,valorEsperado:payment.valor,situacaoEsperada:'C',dataPgto:'2026-12-28',observacao:'Teste',confirmarLiquidacao:true});
 return {service,c,payment,ledger,written,payload,estorno,liquidacao,setLedgerValid:v=>{ledgerValid=v;}};
}

test('eligibilidade exige crédito legado único, ativo, exato, sem chave de pedido nem comprovante nativo',()=>{
 const sql=historico.creditoHistoricoValido('p','o','fbw_0123456789abcdef');
 for(const constraint of [
  "p.classificacao='financeiro_cliente'",'p.numero_pedido IS NULL','o."EMPRESA" IS NULL','o."SAIDA" IS NULL','o."PDV" IS NULL',
  'vh."FAVORECIDO"=p.cliente_id',"='C'||p.cliente_id::text",'(SELECT count(*) FROM public.cliente_credito_lancamentos',
  "l.tipo='PAGAMENTO_CLIENTE'",'l.cancelado_em IS NULL','l.favorecido=p.cliente_id','l.valor_credito=p.valor','l.valor_debito=0','l.data_lancamento IS NOT NULL',
  'l.numero_pedido IS NULL','l.origem_empresa IS NULL','l.origem_saida IS NULL','l.origem_pdv IS NULL',"op.acao='credito_cliente_incluir'"
 ])assert.ok(sql.includes(constraint),constraint);
 const deps=historico.semDependencias('p','o','fbw_0123456789abcdef',2);
 assert.ok(deps.includes(sql));
 assert.ok(deps.includes("p.classificacao IS DISTINCT FROM 'financeiro_cliente' AND NOT EXISTS"));
 assert.ok(deps.includes('pp.prestacao_pagamento_id<>$2'));
 assert.ok(deps.includes("l.tipo='BAIXA_PARA_CREDITO'"));
});

test('movimento do histórico valida o lançamento; edição/nativo continua exigindo comprovante V2',async()=>{
 const f=fixture();
 assert.equal((await f.service.conferirCreditoChequeMovimento(f.c,f.payment)).id,f.ledger.id);
 await assert.rejects(()=>f.service.conferirCreditoCliente(f.c,f.payment),/alteração bloqueada/);
 await assert.rejects(()=>f.service.conferirCreditoChequeMovimento(f.c,{...f.payment,codigo_historico:null}),/alteração bloqueada/);
 f.ledger.valor_credito='124.00';
 await assert.rejects(()=>f.service.conferirCreditoChequeMovimento(f.c,f.payment),/divergente/);
 f.ledger.valor_credito='125.00';f.setLedgerValid(false);
 await assert.rejects(()=>f.service.conferirCreditoChequeMovimento(f.c,f.payment),/divergente/);
 assert.deepEqual(f.written,[]);
});

test('encaminhamento guarda crédito histórico; estorno e liquidação conferem recibo e não mudam crédito',async()=>{
 const f=fixture(),before={...f.ledger};
 assert.deepEqual(await f.service.origensCheques(f.c,[f.payment]),[{codigo:9001,empresa:null,saida:null,pdv:null,clienteId:7001,creditoLancamentoId:6001,origemHistorica:true,codVenda:8001}]);
 const early=f.payload();early.data='2026-12-20';
 await assert.rejects(()=>f.service.encaminharChequesNaTransacao(f.c,early),/anterior ao recebimento/);
 assert.deepEqual(f.written,[]);
 f.setLedgerValid(false);
 await assert.rejects(()=>f.service.encaminharChequesNaTransacao(f.c,f.payload()),/indisponível/);
 f.setLedgerValid(true);
 const first=await f.service.encaminharChequesNaTransacao(f.c,f.payload());
 assert.deepEqual(first.creditosCliente,[{codigo:9001,lancamentoId:6001,clienteId:7001,valor:125}]);
 assert.equal(f.payment.pago,'C');
 await assert.rejects(()=>f.service.encaminharChequesNaTransacao(f.c,f.payload()),/indisponível/);
 const writesBefore=f.written.length;
 f.ledger.id=6002;
 await assert.rejects(()=>f.service.estornarEncaminhamentoNaTransacao(f.c,first.codigo,f.estorno()),/diverge do comprovante/);
 await assert.rejects(()=>f.service.liquidarChequeNaTransacao(f.c,f.payment.codigo,f.liquidacao()),/diverge do comprovante/);
 assert.equal(f.written.length,writesBefore);
 f.ledger.id=6001;
 const reversed=await f.service.estornarEncaminhamentoNaTransacao(f.c,first.codigo,f.estorno());
 assert.equal(f.payment.pago,'N');
 assert.deepEqual(reversed.creditosClientePreservados,first.creditosCliente);
 const second=await f.service.encaminharChequesNaTransacao(f.c,f.payload());
 assert.notEqual(second.codigo,first.codigo);
 const settled=await f.service.liquidarChequeNaTransacao(f.c,f.payment.codigo,f.liquidacao());
 assert.equal(f.payment.pago,'S');
 assert.deepEqual(settled.creditoClientePreservado,{id:6001,clienteId:7001,valor:125});
 assert.deepEqual(f.ledger,before);
});
