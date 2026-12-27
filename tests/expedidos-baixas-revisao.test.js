'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function load(p, deps) {
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', p), 'utf8'), { module, require: deps, process: { env: {} } });
  return module.exports;
}
test('expedidos: valida todas as baixas antes do filtro de saldo e mantém revisão separada', async () => {
  const credito = load('src/services/legado/clientes-creditos/clientes-creditos.service.js', () => ({}));
  const data = new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Fortaleza'}).format(new Date());
  const pedidos = [1,2,3,4,5,6,7].map(saida => ({empresa:-1,pdv:0,saida,numero:String(saida),total:100,favorecido:10,data_expedicao:data}));
  pedidos[5].total = null;
  credito.buscarBaixasPedidos = async lista => {
    assert.equal(lista.length,7);
    const baixa = (saida, valor, favorecido=10) => ({id:saida,origem_empresa:-1,origem_saida:saida,origem_pdv:0,favorecido,valor_debito:valor,valor_credito:0});
    return new Map([['-1|1|0',baixa(1,100)],['-1|2|0',baixa(2,100)],['-1|3|0',baixa(3,100,11)],['-1|4|0',baixa(4,60)]]);
  };
  const db = { query: async sql => {
    if(sql.includes('FROM SAIDAS S')) return pedidos;
    if(sql.includes('FROM GEORGE_CARRADA_PEDIDOS')) return [];
    if(sql.includes('FROM GEORGE_VENDAS_PGTO GVP')) return [{empresa:-1,saida:2,pdv:0,total_pago:100},{empresa:-1,saida:4,pdv:0,total_pago:40},{empresa:-1,saida:7,pdv:0,total_pago:null,pagamentos_sem_valor:1}];
    if(sql.includes('FROM GEORGE_VENDAS GV')) return [];
    throw Error(sql);
  }};
  const service = load('src/services/legado/postgres-leitura/performance-expedicao.service.js', id => id === './query' ? db : credito);
  const resultado = await service.listarExpedidosPagamentoPendente();
  assert.equal(resultado.quantidade_pedidos,5);
  assert.equal(resultado.quantidade_em_revisao,4);
  assert.equal(resultado.total_pendente,null);
  assert.equal(resultado.total_pendente_confirmado,100);
  const porSaida = new Map(resultado.pedidos.map(p=>[p.saida,p]));
  assert.equal(porSaida.has(1),false);
  assert.equal(porSaida.has(4),false);
  assert.equal(porSaida.get(2).valor,null);
  assert.equal(porSaida.get(3).motivoRevisaoBaixa,'CLIENTE_DIVERGENTE');
  assert.equal(porSaida.get(5).valor,100);
  assert.equal(porSaida.get(6).valor,null);
  assert.equal(porSaida.get(7).valor,null);
  const wrapper = load('src/services/vendas/performance-expedicao.service.js', () => ({get:async()=>({dados:resultado})}));
  assert.equal(await wrapper.listarExpedidosPagamentoPendente(),resultado);
});

test('expedidos: pagamento sem chave direta e dois candidatos iguais exige revisão, não associação dupla', async () => {
  const credito = { aplicarBaixasEmPedidos: async lista => lista };
  const data = new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Fortaleza'}).format(new Date());
  const comum = {empresa:-1,pdv:0,numero:'00001',total:100,favorecido:10,vendedor:20,data,data_expedicao:data};
  const db = { query: async sql => {
    if(sql.includes('FROM SAIDAS S')) return [{...comum,saida:1},{...comum,saida:2}];
    if(sql.includes('FROM GEORGE_CARRADA_PEDIDOS')) return [];
    if(sql.includes('FROM GEORGE_VENDAS_PGTO GVP')) return [];
    if(sql.includes('FROM GEORGE_VENDAS GV')) return [{...comum,total_pago:100}];
    throw Error(sql);
  }};
  const service = load('src/services/legado/postgres-leitura/performance-expedicao.service.js', id => id === './query' ? db : credito);
  const resultado = await service.listarExpedidosPagamentoPendente();
  assert.equal(resultado.quantidade_em_revisao,2);
  assert.equal(resultado.total_pendente,null);
  assert.equal(resultado.total_pendente_confirmado,0);
  assert.ok(resultado.pedidos.every(p=>p.valor===null));
});
