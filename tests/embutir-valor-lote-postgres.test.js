'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const { PGlite } = require('@electric-sql/pglite');

const dbPath = require.resolve('../db/connection');
const escritaPath = require.resolve('../src/services/pedidos/pedidos-escrita.service');
const leituraPath = require.resolve('../src/services/pedidos/pedidos-v2-leitura.service');
const idsPath = require.resolve('../src/services/pedidos/identificadores-compat.service');
const valorPath = require.resolve('../src/services/legado/pedido/valor-embutido.service');
const pedidosPath = require.resolve('../src/services/legado/pedido/pedidosLegado.service');
const lotePath = require.resolve('../src/services/legado/pedidos-cliente/embutir-valor-lote.service');

// Carrega os serviços de produção com leitura/escrita PostgreSQL reais. Somente
// os efeitos externos (WhatsApp, PDF e a antiga ponte HTTP) são substituídos.
function carregar(path, dependencias) {
  const modulo = new Module(path, module);
  modulo.filename = path;
  modulo.paths = Module._nodeModulePaths(require('node:path').dirname(path));
  const original = modulo.require.bind(modulo);
  modulo.require = nome => Object.hasOwn(dependencias, nome) ? dependencias[nome] : original(nome);
  modulo._compile(fs.readFileSync(path, 'utf8'), path);
  return modulo.exports;
}

test('rateio em lote grava no PostgreSQL e preserva concorrência, identidade e dependências', async t => {
  const db = new PGlite();
  const caminhos = [dbPath, escritaPath, leituraPath, idsPath, valorPath];
  const cacheAnterior = new Map(caminhos.map(p => [p, require.cache[p]]));
  const flags = ['PEDIDOS_V2_ESCRITA','PEDIDOS_V2_PROJECAO','PEDIDOS_V2_MUTACOES','PEDIDOS_V2_EDICAO_POSTGRES','PEDIDOS_V2_HISTORICO_EDICAO'];
  const envAnterior = Object.fromEntries(flags.map(k => [k, process.env[k]]));
  Object.assign(process.env, { PEDIDOS_V2_ESCRITA:'1', PEDIDOS_V2_PROJECAO:'1', PEDIDOS_V2_MUTACOES:'1', PEDIDOS_V2_EDICAO_POSTGRES:'1', PEDIDOS_V2_HISTORICO_EDICAO:'1' });
  t.after(async () => {
    for (const [p, anterior] of cacheAnterior) {
      if (anterior) require.cache[p] = anterior; else delete require.cache[p];
    }
    for (const [k, anterior] of Object.entries(envAnterior)) {
      if (anterior === undefined) delete process.env[k]; else process.env[k] = anterior;
    }
    await db.close();
  });
  await db.exec(`
    CREATE SCHEMA erp_operacional;
    CREATE SCHEMA fbw_9d6c6c740c584d28;
    CREATE TABLE public.clientes(id integer PRIMARY KEY,ativo boolean,nome text,cidade text,uf text,telefone_principal text);
    CREATE TABLE public.vendedores(id integer PRIMARY KEY,ativo boolean,nome text);
    CREATE TABLE public.produtos(id integer PRIMARY KEY,nome text,item_legado integer,preco numeric,ativo boolean);
    CREATE TABLE erp_operacional.pedidos_v2(numero_pedido integer PRIMARY KEY,numero text,data date,favorecido integer,vendedor integer,obs text,volumes numeric,total numeric,totalitens numeric,totalprodutos numeric,situacao text,tipopadrao integer,dataentregue date,dataentrega date,datacancelamento date,campo01 text,nf_cupom text,numremessa text,totalpgtos numeric,dtmodificacao timestamp,saida_compat integer UNIQUE);
    CREATE TABLE erp_operacional.pedidos_itens_v2(numero_pedido integer,sequencia integer,item integer,descricao text,quantidade numeric,preco numeric,subtotalitem numeric,situacao text,saidaitem_compat integer,PRIMARY KEY(numero_pedido,sequencia));
    CREATE TABLE erp_operacional.pedido_valor_embutido_v2(numero_pedido integer PRIMARY KEY,valor_embutido jsonb NOT NULL,atualizado_em timestamptz NOT NULL DEFAULT now());
    CREATE TABLE erp_operacional.pagamentos_v2(codigo integer PRIMARY KEY,numero_pedido integer,valor numeric,pago text);
    CREATE TABLE erp_operacional.carradas_v2(codigo integer PRIMARY KEY,data timestamp,motorista bytea);
    CREATE TABLE erp_operacional.carradas_pedidos_v2(codigo integer PRIMARY KEY,codigo_carrada integer,numero_pedido integer,qtde_volume integer,classificacao text,entrega bytea,obs_entrega text,observacao text);
    CREATE TABLE erp_operacional.mapa_numero_pedido(numero_pedido integer PRIMARY KEY,saida_origem integer,empresa_origem integer,pdv_origem integer,numero_original text);
    CREATE TABLE erp_operacional.mapa_itens_pedido(numero_pedido integer,sequencia_nova integer,saidaitem_origem integer,sequencia_original integer,linha_origem integer);
    CREATE TABLE public.cliente_credito_lancamentos(origem_saida bigint,numero_pedido text);
    CREATE TABLE public.prestacao_pagamentos(origem_saida bigint);
    CREATE TABLE public.prestacao_pagamento_origens(origem_saida bigint);
    CREATE TABLE public.carradas_pedidos_fases(saida integer,numero_pedido text);
    CREATE TABLE public.carradas_pedidos_etiquetas_volumes(saida integer,numero_pedido text);
    CREATE TABLE public.carradas_pedidos_local_entrega(saida integer,numero_pedido text);
    CREATE TABLE public.carradas_pedidos_fases_notificacoes(numero_pedido text);
    CREATE TABLE public.pedido_promocoes_posvenda(pedido_ref bigint,pedido_numero text);
    CREATE TABLE public.pedido_valor_embutido_operacoes(pedido_ref bigint,pedido_numero text);
    CREATE TABLE fbw_9d6c6c740c584d28."SAIDAS"("SAIDA" integer,"EMPRESA" integer,"PDV" integer,"NUMERO" bytea);
    CREATE TABLE fbw_9d6c6c740c584d28."SAIDASITENS"("SAIDAITEM" integer);
    CREATE TABLE fbw_9d6c6c740c584d28."ITENS"("ITEM" integer);
    CREATE TABLE fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"("CODIGO" integer,"SAIDA" integer,"EMPRESA" integer,"PDV" integer,"NUMERO" bytea);
    CREATE SEQUENCE erp_operacional.pedidos_v2_saida_compat_seq;
    INSERT INTO public.clientes VALUES(10,true,'CLIENTE','CIDADE','PB','');
    INSERT INTO public.vendedores VALUES(20,true,'VENDEDOR');
    INSERT INTO public.produtos VALUES(1,'VALOR EMBUTIDO',104635,1.00,true);
    INSERT INTO fbw_9d6c6c740c584d28."ITENS" VALUES(104635);
    INSERT INTO fbw_9d6c6c740c584d28."SAIDAS" VALUES(57,5,3,decode('30303537','hex'));
    INSERT INTO fbw_9d6c6c740c584d28."SAIDASITENS" VALUES(9007);
    INSERT INTO erp_operacional.mapa_numero_pedido VALUES(700,57,5,3,'0057');
    INSERT INTO erp_operacional.mapa_itens_pedido VALUES(700,1,9007,4,1);
  `);
  const consultas = [];
  let antesDaEscrita = null;
  let falharNoHistorico = false;
  const query = async (sql, params) => {
    consultas.push(sql);
    if (sql === 'BEGIN' && antesDaEscrita) {
      const executar = antesDaEscrita; antesDaEscrita = null; await executar();
    }
    if (falharNoHistorico && sql.startsWith('INSERT INTO erp_operacional.pedido_valor_embutido_v2')) {
      falharNoHistorico = false;
      throw new Error('Falha simulada ao persistir o histórico do rateio.');
    }
    const r = await db.query(sql, params ?? []);
    return { ...r, rowCount:r.rows.length };
  };
  const pool = { query, connect:async () => ({ query, release() {} }) };
  require.cache[dbPath] = { id:dbPath, filename:dbPath, loaded:true, exports:pool };
  for (const p of caminhos.slice(1)) delete require.cache[p];
  const escrita = require(escritaPath);
  const leitura = require(leituraPath);
  let chamadasExternas = 0;
  const externoProibido = () => { chamadasExternas++; throw new Error('Efeito externo proibido neste teste.'); };
  let alterarDetalhe = detalhe => detalhe;
  const pedidos = carregar(pedidosPath, {
    '../legadoBridge.service':{
      get:async rota => {
        const id = Number(rota.match(/^\/api\/legado\/pedidos\/(\d+)\/detalhe$/)?.[1]);
        assert.ok(id, 'somente a rota de detalhe local é permitida');
        return { data:alterarDetalhe(await leitura.consultarDetalheEditavel(id)) };
      }, post:externoProibido, put:externoProibido, delete:externoProibido
    },
    '../../whatsapp/envio-whatsapp.service':new Proxy({}, { get:() => externoProibido }),
    './pedidoPdf.service':new Proxy({}, { get:() => externoProibido }),
    '../../prestacao_contas/prestacao_contas.service':{},
    '../clientes-creditos/clientes-creditos.service':{},
    '../../volume/volume.service':{},
    '../../pedidos/pedidos-escrita.service':escrita
  });
  const lote = carregar(lotePath, { '../pedido/pedidosLegado.service':pedidos });
  const corpo = { pedidos:[10001,10002], produtoId:1 };
  const resetar = async () => {
    antesDaEscrita = null; falharNoHistorico = false; alterarDetalhe = detalhe => detalhe;
    await db.exec(`
      TRUNCATE erp_operacional.pedidos_v2,erp_operacional.pedidos_itens_v2,erp_operacional.pedido_valor_embutido_v2,erp_operacional.pagamentos_v2;
      UPDATE public.produtos SET preco=1.00;
      INSERT INTO erp_operacional.pedidos_v2(numero_pedido,numero,data,favorecido,vendedor,obs,volumes,total,totalitens,totalprodutos,situacao,tipopadrao,dtmodificacao,saida_compat) VALUES
        (110,'00110','2026-12-27',10,20,'OBS A',3,40,40,40,'N',1,'2026-12-27 08:00:00',10001),
        (111,'00111','2026-12-27',10,20,'OBS B',2,30,30,30,'N',1,'2026-12-27 08:00:00',10002),
        (700,'0057','2026-12-26',10,20,'HISTORICO',1,10,10,0,'N',1,'2026-12-27 08:00:00',NULL);
      INSERT INTO erp_operacional.pedidos_itens_v2 VALUES
        (110,1,104635,'PRODUTO A',2,10,20,'N',20001),(110,2,104635,'PRODUTO B',1,20,20,'N',20002),
        (111,1,104635,'PRODUTO C',2,15,30,'N',20003),(700,1,104635,'HISTORICO',2,5,10,'N',NULL);
    `);
  };
  const linhas = async () => (await query('SELECT numero_pedido,sequencia,saidaitem_compat,preco,subtotalitem FROM erp_operacional.pedidos_itens_v2 ORDER BY numero_pedido,sequencia')).rows;

  await t.test('lote completo preserva os IDs e registra cada rateio na mesma transação', async () => {
    await resetar();
    const antes = await linhas();
    const previa = await lote.previa(10, corpo);
    assert.equal(previa.acrescimoUnitario, 0.2);
    const resultado = await lote.aplicar(10, { ...corpo, token:previa.token });
    assert.equal(resultado.completo, true);
    assert.deepEqual(resultado.resultados.map(r => r.estado), ['gravado','gravado']);
    const depois = await linhas();
    assert.deepEqual(depois.map(i => [i.numero_pedido,i.sequencia,i.saidaitem_compat]), antes.map(i => [i.numero_pedido,i.sequencia,i.saidaitem_compat]));
    assert.deepEqual(depois.slice(0,3).map(i => Number(i.preco)), [10.2,20.2,15.2]);
    assert.deepEqual((await query('SELECT total,volumes,obs FROM erp_operacional.pedidos_v2 WHERE numero_pedido IN (110,111) ORDER BY numero_pedido')).rows.map(r => [Number(r.total),Number(r.volumes),r.obs]), [[40.6,3,'OBS A'],[30.4,2,'OBS B']]);
    const valores = (await query('SELECT valor_embutido FROM erp_operacional.pedido_valor_embutido_v2 ORDER BY numero_pedido')).rows;
    assert.deepEqual(valores.map(r => r.valor_embutido.linhas.map(i => i.saidaItem)), [[20001,20002],[20003]]);
    assert.deepEqual(valores.map(r => r.valor_embutido.linhas.map(i => i.precoBase)), [[10,20],[15]]);
    await assert.rejects(() => lote.aplicar(10, { ...corpo, token:previa.token }), /já possui valor embutido/);
    assert.deepEqual(await linhas(), depois, 'reenvio não duplica o acréscimo');
    assert.equal((await query("SELECT to_regclass('erp_operacional.pedido_itens_excluidos_v2') AS tabela")).rows[0].tabela, null);
  });

  await t.test('pedido migrado preserva mapa, saída técnica e número comercial original', async () => {
    await resetar();
    const origemAntes = (await query('SELECT * FROM fbw_9d6c6c740c584d28."SAIDAS"')).rows;
    const mapaAntes = (await query('SELECT * FROM erp_operacional.mapa_itens_pedido')).rows;
    const selecao = { pedidos:[57], produtoId:1 };
    const previa = await lote.previa(10, selecao);
    assert.equal(previa.pedidos[0].numero, '0057');
    assert.equal((await lote.aplicar(10, { ...selecao, token:previa.token })).completo, true);
    const detalhe = await pedidos.buscarDetalhePedido(57);
    assert.equal(detalhe.idMestre, 57);
    assert.equal(detalhe.numero, '0057');
    assert.equal(detalhe.total, 11);
    assert.equal(detalhe.itens[0].saidaItem, 9007);
    assert.equal(detalhe.itens[0].sequencia, 4);
    assert.equal(detalhe.valorEmbutido.linhas[0].saidaItem, 9007);
    assert.deepEqual((await query('SELECT * FROM erp_operacional.mapa_itens_pedido')).rows, mapaAntes);
    assert.deepEqual((await query('SELECT * FROM fbw_9d6c6c740c584d28."SAIDAS"')).rows, origemAntes);
    assert.equal((await query('SELECT totalprodutos FROM erp_operacional.pedidos_v2 WHERE numero_pedido=700')).rows[0].totalprodutos, '0');
  });

  await t.test('mudança de versão ou de preço invalida a prévia sem gravar', async () => {
    await resetar();
    const previa = await lote.previa(10, corpo);
    const antes = await linhas();
    await query("UPDATE erp_operacional.pedidos_v2 SET dtmodificacao=dtmodificacao+interval '1 microsecond' WHERE numero_pedido=110");
    await assert.rejects(() => lote.aplicar(10, { ...corpo, token:previa.token }), /mudaram.*nova prévia/);
    assert.deepEqual(await linhas(), antes);
    const outraPrevia = await lote.previa(10, corpo);
    await query('UPDATE public.produtos SET preco=2 WHERE id=1');
    await assert.rejects(() => lote.aplicar(10, { ...corpo, token:outraPrevia.token }), /mudaram.*nova prévia/);
    assert.equal((await query('SELECT * FROM erp_operacional.pedido_valor_embutido_v2')).rowCount, 0);
  });

  await t.test('concorrência após a conferência do lote ainda é bloqueada sob lock', async () => {
    await resetar();
    const previa = await lote.previa(10, corpo);
    const antes = await linhas();
    antesDaEscrita = () => db.exec("UPDATE erp_operacional.pedidos_v2 SET obs='EDICAO CONCORRENTE',dtmodificacao=dtmodificacao+interval '1 microsecond' WHERE numero_pedido=110");
    const resultado = await lote.aplicar(10, { ...corpo, token:previa.token });
    assert.equal(resultado.completo, false);
    assert.match(resultado.resultados[0].mensagem, /Versão desatualizada/);
    assert.equal(resultado.resultados[1].estado, 'nao_processado');
    assert.deepEqual(await linhas(), antes);
    assert.equal((await query('SELECT * FROM erp_operacional.pedido_valor_embutido_v2')).rowCount, 0);
    assert.equal((await query('SELECT obs FROM erp_operacional.pedidos_v2 WHERE numero_pedido=110')).rows[0].obs, 'EDICAO CONCORRENTE');
  });

  await t.test('dependência financeira interrompe o lote e conserva o primeiro pedido confirmado', async () => {
    await resetar();
    await query("INSERT INTO erp_operacional.pagamentos_v2 VALUES(1,111,5,'N')");
    const previa = await lote.previa(10, corpo);
    const resultado = await lote.aplicar(10, { ...corpo, token:previa.token });
    assert.equal(resultado.completo, false);
    assert.equal(resultado.resultados[0].estado, 'gravado');
    assert.notEqual(resultado.resultados[1].estado, 'gravado');
    assert.match(resultado.resultados[1].mensagem, /dependências financeiras/);
    assert.deepEqual((await query('SELECT total FROM erp_operacional.pedidos_v2 WHERE numero_pedido IN (110,111) ORDER BY numero_pedido')).rows.map(r => Number(r.total)), [40.6,30]);
    assert.deepEqual((await query('SELECT numero_pedido FROM erp_operacional.pedido_valor_embutido_v2')).rows, [{numero_pedido:110}]);
    assert.equal(Number((await query('SELECT valor FROM erp_operacional.pagamentos_v2 WHERE codigo=1')).rows[0].valor), 5);
  });

  await t.test('falha no histórico reverte também os preços e o total do pedido', async () => {
    await resetar();
    const previa = await lote.previa(10, corpo);
    const antes = await linhas();
    const cabecalhoAntes = (await query('SELECT total,dtmodificacao::text FROM erp_operacional.pedidos_v2 WHERE numero_pedido=110')).rows;
    falharNoHistorico = true;
    const resultado = await lote.aplicar(10, { ...corpo, token:previa.token });
    assert.equal(resultado.completo, false);
    assert.match(resultado.resultados[0].mensagem, /Falha simulada/);
    assert.equal(resultado.resultados[1].estado, 'nao_processado');
    assert.deepEqual(await linhas(), antes);
    assert.deepEqual((await query('SELECT total,dtmodificacao::text FROM erp_operacional.pedidos_v2 WHERE numero_pedido=110')).rows, cabecalhoAntes);
    assert.equal((await query('SELECT * FROM erp_operacional.pedido_valor_embutido_v2')).rowCount, 0);
  });

  await t.test('porta de edição desligada não chega à ponte nem ao histórico antigo', async () => {
    await resetar();
    const previa = await lote.previa(10, corpo);
    Object.assign(process.env, { PEDIDOS_V2_EDICAO_POSTGRES:'0', PEDIDOS_V2_ESCRITA:'0', PEDIDOS_V2_MUTACOES:'0' });
    try {
      const resultado = await lote.aplicar(10, { ...corpo, token:previa.token });
      assert.equal(resultado.resultados[0].estado, 'nao_gravado');
      assert.match(resultado.resultados[0].mensagem, /não habilitado/);
      assert.equal((await query('SELECT * FROM erp_operacional.pedido_valor_embutido_v2')).rowCount, 0);
      assert.equal((await query('SELECT * FROM public.pedido_valor_embutido_operacoes')).rowCount, 0);
    } finally { Object.assign(process.env, { PEDIDOS_V2_EDICAO_POSTGRES:'1', PEDIDOS_V2_ESCRITA:'1', PEDIDOS_V2_MUTACOES:'1' }); }
  });

  await t.test('edição parcial liberada não autoriza rateio sem todos os gates globais', async () => {
    await resetar();
    const previa = await lote.previa(10, corpo);
    const antes = await linhas();
    try {
      // Inclui o estado atual de produção: edição individual e projeção
      // liberadas, mas escrita global e mutações ainda desligadas.
      for (const [escrita, mutacoes, projecao] of [['0','0','1'],['1','0','1'],['0','1','1'],['1','1','0']]) {
        Object.assign(process.env, { PEDIDOS_V2_EDICAO_POSTGRES:'1', PEDIDOS_V2_ESCRITA:escrita, PEDIDOS_V2_MUTACOES:mutacoes, PEDIDOS_V2_PROJECAO:projecao });
        const resultado = await lote.aplicar(10, { ...corpo, token:previa.token });
        assert.equal(resultado.resultados[0].estado, 'nao_gravado');
        assert.match(resultado.resultados[0].mensagem, /não habilitado/);
        assert.equal(resultado.resultados[1].estado, 'nao_processado');
        assert.deepEqual(await linhas(), antes);
        assert.equal((await query('SELECT * FROM erp_operacional.pedido_valor_embutido_v2')).rowCount, 0);
      }
      Object.assign(process.env, { PEDIDOS_V2_ESCRITA:'0', PEDIDOS_V2_MUTACOES:'0', PEDIDOS_V2_PROJECAO:'1' });
      const detalhe = await pedidos.buscarDetalhePedido(10001);
      const editado = await pedidos.atualizarPedido(10001, { versao:detalhe.versao, obs:'EDICAO INDIVIDUAL LIBERADA' });
      assert.equal(editado.obs, 'EDICAO INDIVIDUAL LIBERADA');
      assert.equal(editado.total, 40);
      assert.deepEqual(await linhas(), antes);
    } finally { Object.assign(process.env, { PEDIDOS_V2_ESCRITA:'1', PEDIDOS_V2_MUTACOES:'1', PEDIDOS_V2_PROJECAO:'1' }); }
  });

  await t.test('identidade incompleta ou repetida impede a prévia', async () => {
    await resetar();
    // Testa o contrato recebido pelo lote sem acionar o enriquecimento antigo
    // do wrapper para dados que, deliberadamente, não se declaram nativos.
    const loteInvalido = carregar(lotePath, { '../pedido/pedidosLegado.service':{
      buscarDetalhePedido:async id => alterarDetalhe(await leitura.consultarDetalheEditavel(id))
    } });
    alterarDetalhe = detalhe => ({ ...detalhe, origemPostgresV2:false });
    await assert.rejects(() => loteInvalido.previa(10, corpo), /versão de edição PostgreSQL/);
    alterarDetalhe = detalhe => ({ ...detalhe, versao:'' });
    await assert.rejects(() => loteInvalido.previa(10, corpo), /versão de edição PostgreSQL/);
    alterarDetalhe = detalhe => ({ ...detalhe, itens:detalhe.itens.map(i => ({ ...i, saidaItem:null })) });
    await assert.rejects(() => loteInvalido.previa(10, corpo), /Identificador do item inválido/);
    alterarDetalhe = detalhe => ({ ...detalhe, itens:detalhe.itens.map(i => ({ ...i, saidaItem:20001 })) });
    await assert.rejects(() => loteInvalido.previa(10, corpo), /identificadores de itens repetidos/);
  });

  assert.equal(chamadasExternas, 0);
  assert.ok(!consultas.some(sql => /(?:UPDATE|INSERT INTO|DELETE FROM)\s+fbw_/i.test(sql)), 'snapshot Firebird permanece somente leitura');
});
