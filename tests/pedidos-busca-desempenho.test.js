'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { prepare } = require('../src/services/legado/postgres-leitura/query');
const schema = 'fbw_9d6c6c740c584d28';

function carregarFinanceiro(executor) {
  const filename = path.resolve(__dirname, '../src/services/legado/postgres-leitura/pagamentos.service.js');
  const mod = new Module(filename, module);
  mod.require = id => { assert.equal(id, './query'); return executor; };
  mod._compile(fs.readFileSync(filename, 'utf8'), filename);
  return mod.exports;
}

test('pesquisa financeira usa a chave V2 sem expor nem alterar o contrato', async () => {
  async function executar(v2) {
    const consultas = [];
    const service = carregarFinanceiro({
      projecaoV2Ativa: () => v2,
      async query(sql, params, options) {
        consultas.push({ sql, params, options });
        const preparada = prepare(sql, params, schema, { v2, ...options });
        if (consultas.length === 1) {
          assert.match(sql, /UPPER\(S\.NUMERO\) LIKE/);
          assert.deepEqual(params, [-1, 0, '0020215%']);
          if (v2) assert.match(preparada.text, /v\.numero_pedido AS chave_pedido_v2/);
          return [{ empresa: -1, saida: 271974, pdv: 0, numero: '0020215', total: 100, data: '2026-12-26', favorecido: 1, vendedor: 2, ...(v2 ? { chave_pedido_v2: 20215 } : {}) }];
        }
        assert.match(sql, /gvp\.COD_VENDA = gv\.CODIGO/);
        assert.match(sql, /gvp\.EMPRESA IS NULL OR gvp\.SAIDA IS NULL OR gvp\.PDV IS NULL/);
        assert.equal(sql.includes('gvp.NUMERO_PEDIDO = r.CHAVE_V2'), v2);
        if (v2) assert.equal(JSON.parse(params[0])[0].chave_v2, 20215);
        return [{ pedido_indice: 0, codigo: 1, valor: 30 }, { pedido_indice: 0, codigo: 2, valor: 10 }];
      }
    });
    const [pedido] = await service.listarPedidosPorNumero('0020215');
    assert.equal(consultas.length, 2);
    assert.equal(pedido.totalPago, 40);
    assert.equal(pedido.saldoRestante, 60);
    assert.equal(Object.hasOwn(pedido, 'chavePedidoV2'), false);
    return pedido;
  }
  assert.deepEqual(await executar(true), await executar(false));
});

test('escopo individual rejeita parâmetros de outros filtros', () => {
  assert.throws(() => prepare('SELECT T.SAIDA FROM SAIDAS T WHERE T.NUMERO = ?', ['0020215'], schema, { v2: true, porSaidaPedido: true }), /consultar os dados/);
  assert.throws(() => prepare('SELECT S.SAIDA FROM SAIDAS S WHERE S.SAIDA = ?', [10], schema, { v2: true, porFavorecidoPedido: true }), /consultar os dados/);
});

test('distribuição por cliente preserva pagamentos diretos e históricos sem misturar clientes', async t => {
  const { createFixture } = require('./helpers/favorecidosPg.fixture');
  const f = await createFixture();
  const anterior = process.env.PEDIDOS_V2_PROJECAO;
  process.env.PEDIDOS_V2_PROJECAO = '0';
  t.after(async () => {
    if (anterior === undefined) delete process.env.PEDIDOS_V2_PROJECAO;
    else process.env.PEDIDOS_V2_PROJECAO = anterior;
    await f.close();
  });
  const pedidos = await f.loadService('pagamentos').listarPedidosPorCliente(101);
  assert.deepEqual(Array.from(pedidos, p => [p.saida, p.totalPago, p.saldoRestante]), [[11, 50, 0], [10, 50, 50]]);
  assert.equal(f.calls.filter(c => c.sql.includes('origens_pagamentos AS MATERIALIZED')).length, 1);
});

test('busca exata reaproveita o resumo somente para identidade e situação elegíveis', async () => {
  const { createDispatcher } = require('../src/services/legado/postgres-leitura/dispatcher');
  const base = { saida: 271974, empresa: -1, pdv: 0, numero: '0020215', situacao: 'N',
    chave_pedido_v2: 20215, total: 100, favorecido: 10, vendedor: 11, data: '2026-12-23' };
  let rows = [base], calls = 0, falhar = false, recebeu = false;
  const dispatcher = createDispatcher({ services: {
    pedidos: {
      pesquisarPedidos: async (_, options) => { recebeu = options.referenciaFinanceira; return rows; },
      mapPedidoBase: ({ chave_pedido_v2, ...r }) => ({ ...r, idMestre: r.saida })
    },
    pagamentos: {
      enriquecerPedidosComResumo: async p => {
        calls++;
        assert.equal(p[0].chavePedidoV2, 20215);
        if (falhar) throw new Error('Falha de leitura');
        return [{ ...p[0], totalPago: 40, saldoRestante: 60 }];
      }
    }
  } });
  const buscar = (numero = '0020215', comResumoFinanceiro = true) => dispatcher.dispatch('GET', '/api/legado/pedidos', { query: { numero, comResumoFinanceiro } });
  const normal = await buscar();
  assert.equal(recebeu, true);
  assert.equal(calls, 1);
  assert.deepEqual(normal.resumoFinanceiro, { numero: '0020215', saida: 271974, empresa: -1, pdv: 0, totalPago: 40, saldoRestante: 60 });
  assert.doesNotMatch(JSON.stringify(normal), /chavePedidoV2|chave_pedido_v2/);
  assert.equal((await buscar('002021')).resumoFinanceiro, undefined);
  assert.equal((await buscar('0020215', false)).resumoFinanceiro, undefined);
  rows = [{ ...base, situacao: 'C' }];
  assert.equal((await buscar()).resumoFinanceiro, undefined);
  rows = [{ ...base, empresa: 3 }];
  assert.equal((await buscar()).resumoFinanceiro, undefined);
  rows = [base, { ...base, saida: 271975 }];
  assert.equal((await buscar()).resumoFinanceiro, undefined);
  assert.equal(calls, 1);
  rows = [base];
  falhar = true;
  assert.equal((await buscar()).resumoFinanceiro, undefined);
  assert.equal(calls, 2);
});

test('cabeçalhos V2 limitam os cadastros sem alterar mapeamento de identidades', async t => {
  const { createFixture } = require('./helpers/favorecidosPg.fixture');
  const contract = require('../src/services/admin/migracao-firebird/contrato.json');
  const f = await createFixture();
  const oldFlag = process.env.PEDIDOS_V2_PROJECAO;
  process.env.PEDIDOS_V2_PROJECAO = '1';
  t.after(async () => {
    if (oldFlag === undefined) delete process.env.PEDIDOS_V2_PROJECAO; else process.env.PEDIDOS_V2_PROJECAO = oldFlag;
    await f.close();
  });
  const cols = contract.tabelas.find(x=>x.nome==='SAIDAS').colunas
    .filter(x=>!['EMPRESA','SAIDA','PDV','NUMERO'].includes(x.nome))
    .map(x=>'"'+x.nome.toLowerCase()+'" '+(x.codec==='bytes'?'text':x.tipo_pg)).join(',');
  await f.pg.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE TABLE erp_operacional.pedidos_v2 (numero_pedido integer PRIMARY KEY, numero text, saida_compat int, ${cols});
    CREATE TABLE erp_operacional.mapa_numero_pedido (numero_pedido integer PRIMARY KEY, numero_original text, empresa_origem int, saida_origem int, pdv_origem int);
    CREATE TABLE public.vendedores (id int PRIMARY KEY, nome text, codigo text, comissao numeric, ativo boolean);
    INSERT INTO public.vendedores VALUES (201, 'Vendedor atualizado', '201', 9, true), (999, 'Vendedor nativo', '999', 8, true);
    UPDATE public.clientes SET id=1001 WHERE id=101;
    INSERT INTO public.clientes(id,nome) VALUES(1002,'Novo sem origem');
    INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,saida_compat,tipopadrao,situacao,favorecido,vendedor,total)
    VALUES (10,'0020215',NULL,1,'N',1001,201,100),
           (11,'0020216',NULL,1,'N',101,201,100),
           (12,'0020217',212,1,'N',1002,999,100),
           (13,'0020218',NULL,1,'C',301,202,100),
           (14,'0020219',NULL,1,'N',9999,NULL,100),
           (15,'OUTRO',NULL,1,'N',102,201,20);
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES
      (10,'0020215',-1,210,0),(11,'0020216',-1,211,0),(13,'0020218',-1,213,0),(14,'0020219',-1,214,0),(15,'0020220',-1,215,0);
  `);
  const base = 'SELECT T.SAIDA,T.NUMERO,F.NOME,F.RAZAO,F.CIDADE,V.NOME AS V_NOME FROM SAIDAS T LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO=T.FAVORECIDO LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO=T.VENDEDOR';
  for (const id of [1001,101,1002,301,9999,102,8888]) {
    const sql = base.replace(/\bT\b/g, 'S') + ' WHERE S.FAVORECIDO = ? ORDER BY S.SAIDA';
    const filtrados = await f.executor.query(sql, [id], { porFavorecidoPedido: true, leituraCompacta: true });
    assert.deepEqual(filtrados, await f.executor.query(sql, [id]));
  }
  for (const numero of ['002021%', '0020215%', '0020220%', '999999%']) {
    const sql = base + " WHERE UPPER(T.NUMERO) LIKE ? ESCAPE '' ORDER BY T.SAIDA";
    assert.deepEqual(await f.executor.query(sql,[numero],{porNumeroPedido:true,leituraCompacta:true}), await f.executor.query(sql,[numero]));
  }
  for (const id of [210,211,212,213,214,215,99999]) {
    const sql = base + ' WHERE T.SAIDA = ?';
    const first = f.calls.length;
    const scoped = await f.executor.query(sql,[id],{porSaidaPedido:true,leituraCompacta:true});
    const calls = f.calls.slice(first).map(c=>c.sql);
    assert.equal(calls.filter(s=>s.startsWith('SELECT set_config')).length,1);
    assert.ok(calls.some(s=>s.includes('refs_favorecidos_pedido')));
    assert.equal(calls.filter(s=>s.startsWith('SET LOCAL')).length,0);
    assert.deepEqual(scoped,await f.executor.query(sql,[id]));
  }
  const rows = await f.loadService('pedidos').pesquisarPedidos({numero:'0020215'},{referenciaFinanceira:true});
  assert.equal(rows[0].chave_pedido_v2, 10);
  assert.equal(rows[0].f_nome,'José %_D\'Ávila');
  assert.equal(rows[0].v_nome,'Vendedor atualizado');
  const service = f.loadService('pedidos');
  assert.deepEqual((await service.consultarPorNumeroExato('0020215')).map(r=>r.saida), [210]);
  assert.equal((await service.consultarPorNumeroExato('002021')).length, 0, 'prefixo não abre pedido diferente');
  assert.equal((await service.consultarPorNumeroExato('9999999')).length, 0);
  await f.pg.exec(`
    INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,tipopadrao,situacao,favorecido,vendedor,total)
    VALUES (-21,'0020215',1,'N',1001,201,75);
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES (-21,'0020215',-1,221,0);
  `);
  assert.deepEqual(Array.from(await service.consultarPorNumeroExato('0020215'),r=>r.saida).sort(),[210,221]);

  // A venda 500 tem um pagamento por saída (900) e outro via venda (901).
  // Simula o resíduo decimal da importação sem alterar o valor pago.
  await f.pg.exec(`
    CREATE TABLE erp_operacional.pagamentos_v2 (
      codigo int PRIMARY KEY, numero_pedido int, cliente_id int, classificacao text,
      valor numeric, condicao text, data_vencimento date, pago text, data_pgto date,
      titular_cheque text, observacao text, numero_cheque text
    );
    CREATE TABLE erp_operacional.auditoria_vinculos_financeiros_v2 (codigo int PRIMARY KEY, revisao_cliente text);
    INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,saida_compat,tipopadrao,situacao,favorecido,vendedor,total,data)
      VALUES (30,'0010',10,1,'N',101,201,100,'${f.today}');
    INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,classificacao,valor)
      VALUES (900,30,101,'direto',40), (901,30,101,'via_venda',60);
    UPDATE "${f.SCHEMA}"."GEORGE_VENDAS" SET "TOTAL"=100.000195 WHERE "CODIGO"=500;
  `);
  const financeiro = f.loadService('pagamentos');
  async function conferirSaldo(esperado) {
    const lista = await financeiro.listarPedidosPorCliente(101);
    const pedido = lista.find(p => p.saida === 10);
    assert.equal(pedido.saldoRestante, esperado);
    assert.equal(Object.hasOwn(pedido, 'chavePedidoV2'), false);
  }
  await conferirSaldo(60);
  await f.pg.exec("INSERT INTO erp_operacional.auditoria_vinculos_financeiros_v2 VALUES (901,'cliente_coincidente')");
  await conferirSaldo(0);
  await f.pg.exec('UPDATE erp_operacional.pagamentos_v2 SET cliente_id=102 WHERE codigo=901');
  await conferirSaldo(60);
  await f.pg.exec('UPDATE erp_operacional.pagamentos_v2 SET cliente_id=101,numero_pedido=11 WHERE codigo=901');
  await conferirSaldo(60);
  await f.pg.exec(`
    UPDATE erp_operacional.pagamentos_v2 SET numero_pedido=30 WHERE codigo=901;
    UPDATE "${f.SCHEMA}"."GEORGE_VENDAS" SET "TOTAL"=100.01 WHERE "CODIGO"=500;
  `);
  await conferirSaldo(60);
});

test('serviço da tela evita a segunda busca de cabeçalho e preserva fallback', async () => {
  const filename = path.resolve(__dirname, '../src/services/legado/pedido/pedidosLegado.service.js');
  const mod = new Module(filename, module);
  let calls = [], resumoFinanceiro;
  const resumo = { numero: '0020215', saida: 271974, empresa: -1, pdv: 0, totalPago: 40, saldoRestante: 60 };
  const bridge = { async get(url, filters) {
    calls.push(url);
    if (url === '/api/legado/pedidos') {
      assert.equal(filters.comResumoFinanceiro, true);
      return { data: [{ idMestre: 271974, saida: 271974, empresa: -1, pdv: 0, numero: '0020215', total: 100 }], resumoFinanceiro };
    }
    return { dados: [resumo] };
  } };
  mod.require = id => id === '../legadoBridge.service' ? bridge : {};
  mod._compile(fs.readFileSync(filename, 'utf8'), filename);
  resumoFinanceiro = resumo;
  const otimizado = await mod.exports.pesquisarPedidos({numero:'0020215'});
  assert.deepEqual(calls, ['/api/legado/pedidos']);
  assert.equal(otimizado[0].totalPago, 40);
  assert.equal(otimizado[0].saldoRestante, 60);
  calls = [];
  resumoFinanceiro = { ...resumo, saida: 9999 };
  const anterior = await mod.exports.pesquisarPedidos({numero:'0020215'});
  assert.deepEqual(calls, ['/api/legado/pedidos','/api/pagamentos/pedidos/por-numero']);
  assert.deepEqual(anterior, otimizado);
});

test('pagamentos abrem pelo número exato e usam a chave real sem repetir o cabeçalho', async () => {
  const { createDispatcher } = require('../src/services/legado/postgres-leitura/dispatcher');
  const consultas = [];
  const linha = { numero: '0020215', chave_pedido_v2: 87, saida: 300, empresa: -1, pdv: 0,
    total: 100, favorecido: 101, vendedor: 201, data: '2026-12-26' };
  let linhas = [linha];
  const pagamentos = carregarFinanceiro({
    projecaoV2Ativa: () => true,
    async query(sql, params, options) {
      const preparada = prepare(sql, params, schema, { v2: true, ...options });
      consultas.push(preparada);
      if (options.porNumeroExato) {
        assert.deepEqual(params, ['0020215']);
        assert.match(preparada.text, /refs_favorecidos_pedido/);
        assert.match(sql, /TRIM\(T.NUMERO\) = \?/);
        return linhas;
      }
      if (options.porSaidaPedido) return linhas.filter(l => l.saida === params[0]);
      const refs = JSON.parse(params[0]);
      if (refs.length === 1) {
        assert.equal(refs[0].chave_v2, 87);
        assert.match(sql, /gvp.NUMERO_PEDIDO = r.CHAVE_V2/);
      }
      return [{ pedido_indice: 0, codigo: 999, valor: 20 }];
    }
  });
  const dispatcher = createDispatcher({ services: { pagamentos } });
  const modulo = new Module('pagamentos');
  modulo.require = id => {
    if (id === '../postgres-leitura/dispatcher') return dispatcher;
    if (id.includes('clientes-creditos')) return { aplicarBaixaEmDetalhe: async d => d, aplicarBaixasEmPedidos: async p => p };
    if (id.includes('prestacao_contas')) return { listarVinculosPagamentosPedido: async () => [] };
    if (id.includes('pagamentos-v2-escrita')) return { buscarDistribuicoesPorCodigos: async () => new Map() };
    assert.fail(id);
  };
  const arquivo = path.resolve(__dirname, '../src/services/legado/pagamentos/pagamentos.service.js');
  modulo._compile(fs.readFileSync(arquivo, 'utf8'), arquivo);
  const buscar = modulo.exports.buscarPedidoComPagamentos;
  const detalhe = await buscar({ numero: '0020215' });
  assert.equal(consultas.length, 2);
  assert.equal(detalhe.pedido.numero, linha.numero);
  assert.equal(detalhe.resumo.saldoRestante, 80);
  assert.doesNotMatch(JSON.stringify(detalhe), /chavePedidoV2|chave_pedido_v2/);
  assert.deepEqual(await buscar({ empresa: -1, saida: 300, pdv: 0 }), detalhe);
  await assert.rejects(buscar({ empresa: 2, saida: 300, pdv: 0 }), { statusCode: 404 });
  await assert.rejects(buscar({ numero: ['0020215', '0020216'] }), { statusCode: 400 });
  linhas = [linha, { ...linha, saida: 301, chave_pedido_v2: -87, favorecido: 102 }];
  const escolha = await buscar({ numero: '0020215' });
  assert.equal(escolha.pedido, undefined);
  assert.deepEqual(escolha.opcoes.map(p => [p.favorecido, p.saldoRestante]), [[101,80],[102,100]]);
});

test('links antigos redirecionam antes de servir a tela e links por número não consultam a base na rota HTML', async () => {
  const arquivo = path.resolve(__dirname, '../src/controllers/legado/pagamentos/pagamentos.view.controller.js');
  const modulo = new Module(arquivo);
  let leituras = 0;
  modulo.require = id => id === 'path' ? path : { numeroDoLinkAntigo: async q => {
    leituras++;
    return q.saida === '300' ? '0020215' : null;
  } };
  modulo._compile(fs.readFileSync(arquivo, 'utf8'), arquivo);
  const abrir = query => modulo.exports.abrirPaginaPagamentos({query}, {
    redirect: (status, url) => [status, url],
    sendFile: arquivo => path.basename(arquivo),
    status: code => ({send: () => code})
  }, e => { throw e; });
  assert.equal(await abrir({ numero: '0020215' }), 'pagamentos.html');
  assert.equal(await abrir({}), 'pagamentos.html');
  assert.equal(leituras, 0);
  assert.deepEqual(await abrir({ empresa: '-1', saida: '300', pdv: '0' }), [302, '/pagamentos?numero=0020215']);
  assert.equal(leituras, 1);
  assert.equal(await abrir({ empresa: '-1', saida: '301', pdv: '0' }), 404);
});
