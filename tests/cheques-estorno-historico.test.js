'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const historico=require('../src/services/pedidos/cheques-historicos.sql');
const source=fs.readFileSync(path.join(__dirname,'../src/services/pedidos/pagamentos-v2-escrita.service.js'),'utf8');
function fixture(){
 const group={codigo:2001,data_iso:'2026-12-20',descricao:'Teste legado',favorecido:3001};
 const base={condicao:'C',pago:'C',data_pgto:null,origem_valida:true,sem_dependencias:true,escolhas_origem:1,colisao_escolha:false,tem_prestacao:false,vendedor_id:4001,cliente_id:5001,cliente_venda:5001,versao_operacao:null,data_vencimento:'2027-01-01',titular_cheque:'Teste'};
 const items=[
  {...base,escolha:6001,codigo:7001,codigo_origem:7001,codigo_historico:7001,venda_historica:8001,numero_original:'1001',numero_pedido:1001,classificacao:'direto',valor:'12.50',numero_cheque:'1',credito_lancamento_id:null},
  {...base,escolha:6002,codigo:7002,codigo_origem:7002,codigo_historico:7002,venda_historica:8002,numero_original:null,numero_pedido:null,classificacao:'financeiro_cliente',valor:'23.75',numero_cheque:'2',credito_lancamento_id:9001}
 ];
 const ledger={id:9001,favorecido:5001,valor_credito:'23.75',valor_debito:'0.00',data_iso:'2026-12-19',tipo:'PAGAMENTO_CLIENTE'};
 let archive=null,operation=null,omitReturned=false;
 const archivedItems=[];
 const writes=[];
 const rs=rows=>({rows,rowCount:rows.length});
 const ctl={listarCheques:async({codigosInternos})=>items.filter(x=>codigosInternos.includes(x.codigo)&&x.pago==='N'&&(!omitReturned||x.codigo===7001)).map(x=>({codigo:x.codigo,pago:x.pago,valor:Number(x.valor),chequeEncaminhaCod:null,versaoOperacao:x.versao_operacao,disponivelEncaminhamento:true}))};
 const c={query:async(sql,params=[])=>{
  const q=sql.replace(/\s+/g,' ').trim();
  if(q.startsWith('SELECT hash,recibo FROM erp_operacional.pagamentos_v2_operacoes'))return rs(operation?.id===params[0]?[{hash:operation.hash,recibo:operation.recibo}]:[]);
  if(q.startsWith('SELECT *,data::text AS data_iso FROM erp_operacional.cheques_encaminhamentos_v2'))return rs(archive?[{...archive}]:[]);
  if(q.startsWith('LOCK TABLE'))return rs([]);
  if(q.startsWith('SELECT g."CODIGO" AS codigo,g."DATA"::text'))return rs(archive?[]:[{...group}]);
  if(q.startsWith('SELECT ce."CODIGO" AS escolha,')){
   assert.match(q,/LEFT JOIN erp_operacional.pagamentos_v2/);
   assert.match(q,/sem_dependencias/);
   return rs(items.map(x=>({...x})));
  }
  if(q.startsWith('SELECT F.FAVORECIDO,F.NOME FROM FAVORECIDOS'))return rs([{favorecido:4001,nome:'Vendedor'},{favorecido:5001,nome:'Cliente'}]);
  if(q.startsWith('SELECT l.*,l.data_lancamento::text AS data_iso')){
   assert.match(q,/trim\(convert_from\(o\."PAGO",'LATIN1'\)\)='C'/);
   assert.match(q,/FOR UPDATE OF p,l/);
   assert.deepEqual(params,[7002]);
   return rs([{...ledger}]);
  }
  if(q.startsWith('INSERT INTO erp_operacional.pagamentos_v2_operacoes(')){
   operation={id:params[0],hash:params[1],recibo:JSON.parse(params[5])};
   writes.push('recibo');return rs([]);
  }
  if(q.startsWith('INSERT INTO erp_operacional.cheques_encaminhamentos_v2(')){
   assert.equal(operation.id,params[7]);
   archive={codigo:params[0],data_iso:params[1],favorecido:params[3],requisicao_id:params[4],recibo:JSON.parse(params[6]),estornado_em:'2026-12-28'};
   writes.push('grupo');return rs([{codigo:params[0]}]);
  }
  if(q.startsWith('INSERT INTO erp_operacional.cheques_encaminhamentos_itens_v2(')){
   archivedItems.push({codigo:params[0],pagamento:params[1],grupo:params[2],valor:params[3],token:params[4],snapshot:JSON.parse(params[5])});
   writes.push('item');return rs([{codigo:params[0]}]);
  }
  if(q.startsWith("UPDATE erp_operacional.pagamentos_v2 SET pago='N'")){
   const p=items.find(x=>x.codigo===params[0]);
   assert.equal(p.pago,'C');assert.equal(p.valor,params[2]);assert.equal(p.versao_operacao,params[3]);
   p.pago='N';p.versao_operacao=params[1];writes.push('N');return rs([{codigo:p.codigo}]);
  }
  if(q.startsWith('SELECT E.CODIGO FROM GEORGE_CHEQUES_ESCOLHA'))return rs(archivedItems.length===items.length?[]:[{codigo:6001}]);
  throw Error('SQL imprevisto no teste: '+q);
 }};
 const req=id=>{
  if(id==='../../../db/connection')return c;
  if(id==='./cheques-historicos.sql')return historico;
  if(id==='../legado/postgres-leitura/query')return {prepare:(text,values)=>({text,values})};
  if(id==='../legado/postgres-leitura/cheques.service')return ctl;
  if(id==='node:crypto')return crypto;
  throw Error('Importação imprevista: '+id);
 };
 const m={exports:{}};
 const service=vm.compileFunction(source+'\nreturn {consultarEncaminhamentoHistoricoEstornavel,estornarEncaminhamentoNaTransacao};',['require','module','exports'])(req,m,m.exports);
 const payload=async()=>{
  const pre=await service.consultarEncaminhamentoHistoricoEstornavel(group.codigo);
  assert.equal(pre.podeEstornar,true);
  return {requisicaoId:crypto.randomUUID(),encaminhamentoId:pre.encaminhamentoId,quantidadeEsperada:pre.quantidade,valorEsperado:pre.valorTotal,motivo:'Teste',confirmarEstorno:true};
 };
 return {service,c,group,items,ledger,writes,payload,archivedItems,getArchive:()=>archive,omitReturned:()=>{omitReturned=true;}};
}

test('exclusão lógica de grupo legado inteiro arquiva códigos originais, devolve todos e preserva crédito',async()=>{
 const f=fixture(),before={...f.ledger},p=await f.payload();
 assert.equal(p.quantidadeEsperada,2);assert.equal(p.valorEsperado,36.25);
 const result=await f.service.estornarEncaminhamentoNaTransacao(f.c,f.group.codigo,p);
 assert.equal(result.origemHistorica,true);
 assert.deepEqual(result.creditosClientePreservados,[{codigo:7002,lancamentoId:9001,clienteId:5001,valor:23.75}]);
 assert.deepEqual(f.ledger,before);
 assert.ok(f.items.every(x=>x.pago==='N'&&x.versao_operacao));
 assert.deepEqual(f.writes,['recibo','grupo','item','N','item','N']);
 const archive=f.getArchive();
 assert.equal(archive.codigo,f.group.codigo);assert.equal(archive.recibo.origemHistorica,true);
 assert.equal(archive.recibo.quantidade,2);assert.equal(archive.recibo.valorTotal,36.25);
 assert.equal(archive.requisicao_id,p.encaminhamentoId);
 assert.deepEqual(f.archivedItems.map(x=>x.codigo),[6001,6002]);
 assert.ok(f.archivedItems.every(x=>x.grupo===f.group.codigo&&x.snapshot.origemHistorica===true&&x.snapshot.versaoOperacaoOriginal===null&&x.snapshot.tokenSnapshot===x.token));
 const replay=await f.service.estornarEncaminhamentoNaTransacao(f.c,f.group.codigo,p);
 assert.equal(replay.reutilizada,true);assert.equal(f.writes.length,6);
 await assert.rejects(()=>f.service.estornarEncaminhamentoNaTransacao(f.c,f.group.codigo,{...p,requisicaoId:crypto.randomUUID()}),/estornado/);
});

test('grupo legado bloqueia divergência, cheque pago/devolvido/duplicado e dependência de prestação antes de qualquer escrita',async()=>{
 for(const [alterar,regex] of [
  [f=>{f.items[1].pago='S';},/liquidado/],
  [f=>{f.items[1].pago='D';},/devolvido/],
  [f=>{f.items[1].escolhas_origem=2;},/duplicados/],
  [f=>{f.items[1].codigo=null;},/ausentes/],
  [f=>{f.items[1].classificacao='revisar';},/revisão/],
  [f=>{f.items[1].tem_prestacao=true;},/prestação/],
  [f=>{f.items[1].sem_dependencias=false;},/dependência financeira/],
  [f=>{f.items[1].versao_operacao=crypto.randomUUID();},/desatualizado/],
  [f=>{f.items[1].valor='99.00';},/desatualizado/]
 ]){
  const f=fixture(),p=await f.payload();
  alterar(f);
  await assert.rejects(()=>f.service.estornarEncaminhamentoNaTransacao(f.c,f.group.codigo,p),regex);
  assert.deepEqual(f.writes,[]);
 }
});

test('conferência final rejeita retorno parcial na projeção (transação externa deve reverter tudo)',async()=>{
 const f=fixture(),p=await f.payload();
 f.omitReturned();
 await assert.rejects(()=>f.service.estornarEncaminhamentoNaTransacao(f.c,f.group.codigo,p),/Retorno integral/);
 // O mock não implementa ROLLBACK; o serviço público chama transacao().
 assert.ok(f.writes.includes('grupo'));
});
