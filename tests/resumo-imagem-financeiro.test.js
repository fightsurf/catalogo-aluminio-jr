'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs');
const path=require('node:path');
const {conferir}=require('../src/services/legado/pedidos-cliente/resumo-imagem-financeiro.service');
const pedido={empresa:-1,saida:9,pdv:0,numero:'00009',total:100,totalPago:40,saldoRestante:60};
const row={...pedido,numero_pedido:19,favorecido:10,situacao:'N',tipopadrao:1,total:'100.00',data:'2026-12-22',
  pagamentos:[{codigo:1,cliente_id:10,valor:'40.00',classificacao:'direto',revisao_cliente:null}],baixas:[]};
const mock=(rows)=>({query:async(sql,args)=>{assert.match(sql,/erp_operacional\.pagamentos_v2/);assert.deepEqual(JSON.parse(args[0]),[{empresa:-1,saida:9,pdv:0}]);return {rows};}});
const credito={_avaliarBaixaPedido:()=>{throw Error('baixa inesperada');}};
const historicoConfirmado = async () => [
  {...pedido,saldoConfirmado:true,resumoFinanceiroDisponivel:true},
  {empresa:-1,saida:10,pdv:0,total:50,totalPago:0,saldoRestante:50,saldoConfirmado:true,resumoFinanceiroDisponivel:true}
];
test('imagem: apenas valores confirmados e ordem da seleção',async()=>{
  assert.deepEqual(await conferir(10,[pedido],mock([row]),credito,historicoConfirmado),[{numero:'00009',data:'2026-12-22',total:100,totalPago:40,saldoRestante:60}]);
});
test('imagem: bloqueia valores ausentes, revisão, chaves ausentes e repetidas antes da consulta',async()=>{
  for(const p of [{...pedido,saida:null},{...pedido,pdv:null},{...pedido,totalPago:null},{...pedido,saldoRestante:''},{...pedido,saldoRestante:NaN},{...pedido,baixaCreditoEmRevisao:true},{...pedido,saldoConfirmado:false}])
    await assert.rejects(conferir(10,[p],{query:async()=>assert.fail('não consultar')},credito),/confirmada|indisponível/);
  await assert.rejects(conferir(10,[pedido,pedido],{query:async()=>assert.fail('não consultar')},credito),/repetido/);
});
test('imagem: backend recusa pendência sem vínculo mesmo com indicadores adulterados no payload',async()=>{
  const adulterado={...pedido,saldoConfirmado:true,resumoFinanceiroDisponivel:true,baixaCreditoEmRevisao:false};
  for(const historico of [
    [{...pedido,totalPago:null,saldoRestante:null,saldoConfirmado:false,resumoFinanceiroDisponivel:false,motivoRevisaoFinanceiro:'VINCULO_HISTORICO_EM_REVISAO'}],
    [],
    [{...pedido,saldoConfirmado:true,resumoFinanceiroDisponivel:true},{...pedido,saldoConfirmado:true,resumoFinanceiroDisponivel:true}]
  ]) {
    await assert.rejects(conferir(10,[adulterado],{query:async()=>assert.fail('não confirmar nem enviar')},credito,
      async(cliente,opcoes)=>{assert.equal(cliente,10);assert.equal(opcoes.incluirCancelados,true);return historico;}),/histórico em revisão/);
  }
});
test('imagem: recusa outro cliente, cancelamento, chave ambígua, valor stale e pagamento em revisão',async()=>{
  for(const rows of [[],[row,row],[{...row,favorecido:11}],[{...row,situacao:'C'}],[{...row,total:'101.00'}],
    [{...row,pagamentos:[{...row.pagamentos[0],cliente_id:11}]}],
    [{...row,pagamentos:[{...row.pagamentos[0],valor:null}]}],
    [{...row,pagamentos:[{...row.pagamentos[0],classificacao:'via_venda',revisao_cliente:'cliente_distinto_revisar'}]}],
    [{...row,pagamentos:[row.pagamentos[0],row.pagamentos[0]]}],[{...row,baixas:[{},{}]}]])
    await assert.rejects(conferir(10,[pedido],mock(rows),credito,historicoConfirmado),/ambígua|corresponde|mudaram|revisão/);
});
test('imagem: baixa validada tem saldo zero; baixa divergente impede envio',async()=>{
  const p={...pedido,saldoRestante:0}; const b={id:1};
  const c={_avaliarBaixaPedido:(key,resumo,baixa)=>{assert.equal(key.favorecido,10);assert.equal(resumo.saldoRestante,60);assert.equal(baixa,b);return {financeiro:{saldoConfirmado:true,baixadoParaCredito:true,saldoRestante:0}};}};
  assert.equal((await conferir(10,[p],mock([{...row,baixas:[b]}]),c,historicoConfirmado))[0].saldoRestante,0);
  await assert.rejects(conferir(10,[p],mock([{...row,baixas:[b]}]),{_avaliarBaixaPedido:()=>({financeiro:{saldoConfirmado:false,baixaCreditoEmRevisao:true}})},historicoConfirmado),/revisão/);
});
test('imagem: SQL real isolado preserva identidade histórica e compatível nativa',async()=>{
  const db=new PGlite();
  try{
    await db.exec("CREATE SCHEMA erp_operacional; CREATE TABLE erp_operacional.pedidos_v2(numero_pedido int, numero text, data date, favorecido int,situacao text,tipopadrao int,total numeric,saida_compat int); CREATE TABLE erp_operacional.mapa_numero_pedido(empresa_origem int,saida_origem int,pdv_origem int,numero_pedido int,numero_original text); CREATE TABLE erp_operacional.pagamentos_v2(codigo int,numero_pedido int,cliente_id int,valor numeric,classificacao text); CREATE TABLE erp_operacional.auditoria_vinculos_financeiros_v2(codigo int,revisao_cliente text); CREATE TABLE public.cliente_credito_lancamentos(tipo text,cancelado_em timestamp,origem_empresa int,origem_saida int,origem_pdv int); INSERT INTO erp_operacional.pedidos_v2 VALUES (19,'00009','2026-12-22',10,'N',1,100,90),(20,'00010','2026-12-22',10,'N',1,50,10); INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,9,0,19,'00009'); INSERT INTO erp_operacional.pagamentos_v2 VALUES(1,19,10,40,'direto');");
    const native={empresa:-1,saida:10,pdv:0,numero:'00010',total:50,totalPago:0,saldoRestante:50};
    assert.deepEqual((await conferir(10,[native,pedido],db,credito,historicoConfirmado)).map(p=>[p.numero,p.saldoRestante]),[['00010',50],['00009',60]]);
    await db.exec("INSERT INTO erp_operacional.mapa_numero_pedido VALUES(-1,9,0,20,'00010')");
    await assert.rejects(conferir(10,[pedido],db,credito,historicoConfirmado),/ambígua/);
  }finally{await db.close();}
});
test('imagem: endpoint não chama sharp nem Z-API sem confirmação',async()=>{
  const src=fs.readFileSync(path.join(__dirname,'../src/services/legado/pedidos-cliente/pedidos-cliente.service.js'),'utf8');
  const m={exports:{}};
  const deps={sharp:()=>assert.fail('não renderizar'),'../../integracoes/zapi.service':{normalizarTelefone:()=> '5584999999999',enviarImagem:()=>assert.fail('não enviar')},'../clientes-creditos/clientes-creditos.service':{},'../legadoBridge.service':{},'./resumo-imagem-financeiro.service':{conferir:async(f,p)=>{assert.equal(f,10);assert.deepEqual(p,[pedido]);throw Error('saldo em revisão');}}};
  new Function('require','module','exports',src)(n=>deps[n],m,m.exports);
  await assert.rejects(m.exports.enviarResumoImagemWhatsapp({pedidos:[pedido],telefone:'5584999999999'},10),/revisão/);
});
