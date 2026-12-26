'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const { createDispatcher, assertReadOnly } = require('../src/services/legado/postgres-leitura/dispatcher');

test('itens e preços preservam preferência da tabela zero, filtros literais e item sem preço', async t => {
  const f = await createFixture(); t.after(() => f.close());
  await f.insert('PRODUTOSPRECO', { PRODUTOPRECO: 2, ITEM: 14, TABELAPRECO: 0, PRECO: '27.125', PRECOPROMOCAO: '25.5', UNIDADE: 'UN ' });
  await f.insert('PRODUTOSPRECO', { PRODUTOPRECO: 3, ITEM: 14, TABELAPRECO: 2, PRECO: '50' });
  await f.insert('ITENS', { ITEM: 99, DESCRICAO: "Peça %_D'Ávila", CODIGO: '00099 ', DESATIVADO: 'S ' });
  const service = f.loadService('itens');
  const item = await service.buscarItem('0014');
  assert.equal(item.item, 14); assert.equal(item.produtoPrecoId, 2); assert.equal(item.tabelaPrecoAtual, 0);
  assert.equal(item.precoAtual, 27.125); assert.equal(item.precoPromocionalAtual, 25.5); assert.equal(item.unidadePrecoAtual, 'UN');
  const noPrice = await service.buscarItem(99);
  assert.equal(noPrice.codigo, '00099'); assert.equal(noPrice.desativado, 'S'); assert.equal(noPrice.precoAtual, null);
  assert.equal(noPrice.produtoPrecoId, null); assert.equal(noPrice.unidadePrecoAtual, '');
  assert.equal((await service.listarItens({ descricao: '%_' })).length, 1);
  assert.equal((await service.listarItens({ descricao: "d'Ávila" }))[0].item, 99);
  assert.equal((await service.listarItens({ descricao: 'PANELA', limite: 1 })).length, 1);
  assert.deepEqual(await service.listarItens({ descricao: "' OR 1=1 --" }), []);
  await assert.rejects(service.buscarItem(9999), error => error.status === 404);
  await assert.rejects(service.buscarItem(-1), error => error.status === 400);
  assert.equal(f.errors.length, 0);
});

test('itens recusam cópia incompleta e não produzem lista vazia em falha de banco', async t => {
  const f = await createFixture(); t.after(() => f.close());
  const service = f.loadService('itens');
  await f.pg.query(`UPDATE migracao_web_firebird_v1.jobs SET tables =
    (SELECT jsonb_agg(CASE WHEN t->>'nome'='PRODUTOSPRECO' THEN jsonb_set(t,'{copied}','0') ELSE t END)
      FROM jsonb_array_elements(tables) t)`);
  await assert.rejects(service.listarItens({}), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
});

test('dispatcher entrega todos os contratos restantes e trata POST do painel como consulta', async () => {
  const calls = [];
  const record = (name, result) => async (...args) => { calls.push({ name, args }); return result; };
  const { dispatch } = createDispatcher({ services: {
    itens: { listarItens: record('items', [{ item: 14 }]), buscarItem: record('item', { item: 14 }) },
    funcionarios: { listar: record('employees', [{ id: 4, nome: 'José' }]), buscarPorId: record('employee', { id: 4, nome: 'José' }) },
    custos: { listarUltimosSalarios: record('cost', { total: 12.5 }) },
    'fechamento-mensal': { itensVendidosPorMes: record('month', { itens: [] }) },
    'termometro-vendas': { carregarVendasMensaisPorItem: record('sales', { itens: [] }),
      carregarHistoricoItem: record('history', { meses: [] }), carregarPainelCarradas: record('panel', { itens: [] }) },
  } });
  assert.deepEqual(await dispatch('GET', '/api/itens?descricao=panela&limite=20'), { total: 1, dados: [{ item: 14 }] });
  assert.deepEqual(calls.at(-1).args, [{ descricao: 'panela', limite: '20' }]);
  assert.deepEqual(await dispatch('GET', '/api/itens/0014'), { dado: { item: 14 } });
  assert.deepEqual(await dispatch('GET', '/api/funcionarios?ativo=S', { query: { nome: 'José' } }), [{ id: 4, nome: 'José' }]);
  assert.deepEqual(calls.at(-1).args, [{ ativo: 'S', nome: 'José' }]);
  assert.deepEqual(await dispatch('GET', '/api/funcionarios/4'), { id: 4, nome: 'José' });
  assert.deepEqual(await dispatch('GET', '/api/custos/salarios'), { success: true, data: { total: 12.5 } });
  assert.deepEqual(await dispatch('GET', '/api/fechamento-mensal/itens-vendidos?mes=12&ano=2026'), { dados: { itens: [] } });
  assert.deepEqual(calls.at(-1).args, [{ mes: '12', ano: '2026' }]);
  assert.deepEqual(await dispatch('GET', '/api/vendas/termometro-vendas/itens-mes', { query: { mes: 12, ano: 2026 } }), { dados: { itens: [] } });
  assert.deepEqual(await dispatch('GET', '/api/vendas/termometro-vendas/historico-item?item=14&meses=6'), { dados: { meses: [] } });
  const body = { mes: 12, ano: 2026, itens: [14, 19] };
  assert.deepEqual(await dispatch('POST', '/api/vendas/termometro-vendas/painel-carradas', { body }), { dados: { itens: [] } });
  assert.deepEqual(calls.at(-1).args, [body]);
  const missingEmployee = createDispatcher({ services: { funcionarios: { buscarPorId: async () => null } } });
  await assert.rejects(missingEmployee.dispatch('GET', '/api/funcionarios/999'), error => error.status === 404);
  for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const url of ['/api/itens', '/api/funcionarios/4']) {
      await assert.rejects(dispatch(verb, url), error => error.code === 'FIREBIRD_SOMENTE_LEITURA');
    }
  }
});

test('bridge usa PostgreSQL para os novos acessos mesmo sem URL ou acesso à rede', async () => {
  const dispatcher = createDispatcher({ services: {
    funcionarios: { listar: async () => [] }, custos: { listarUltimosSalarios: async () => ({ total: 0 }) },
    'fechamento-mensal': { itensVendidosPorMes: async () => ({ itens: [] }) },
    'termometro-vendas': { carregarVendasMensaisPorItem: async () => ({ itens: [] }), carregarHistoricoItem: async () => ({ meses: [] }),
      carregarPainelCarradas: async () => { throw Object.assign(new Error('Banco indisponível'), { status: 503 }); } },
  } });
  const filename = path.join(__dirname, '../src/services/legado/legadoBridge.service.js');
  const module = { exports: {} }; let network = 0;
  new Function('require', 'module', 'exports', 'fetch', 'process', 'URL', fs.readFileSync(filename, 'utf8'))(
    () => dispatcher, module, module.exports, async () => { network++; throw Error('HTTP proibido'); }, { env: {} }, URL);
  assert.deepEqual(await module.exports.get('/api/funcionarios'), []);
  assert.deepEqual(await module.exports.get('/api/custos/salarios'), { success: true, data: { total: 0 } });
  assert.deepEqual(await module.exports.get('/api/fechamento-mensal/itens-vendidos', { mes: 12, ano: 2026 }), { dados: { itens: [] } });
  await module.exports.get('/api/vendas/termometro-vendas/itens-mes');
  await module.exports.get('/api/vendas/termometro-vendas/historico-item');
  await assert.rejects(module.exports.post('/api/vendas/termometro-vendas/painel-carradas', { itens: [14] }), error => error.status === 503);
  assert.equal(network, 0);
});

test('itens, preços e associação em uma única transação PostgreSQL, inclusive falha após atualizar preços', async t => {
  const {PGlite}=require('@electric-sql/pglite');
  const pg=new PGlite();
  const dbPath=require.resolve('../db/connection');
  const schema='fbw_9d6c6c740c584d28';
  const query=async(sql,args=[])=>{const r=await pg.query(sql.replace(/'LATIN1'/g,"'UTF8'"),args);return {...r,rowCount:r.rows.length};};
  const pool={query,connect:async()=>({query,release(){}})};
  require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:pool};
  t.after(async()=>{delete require.cache[dbPath];await pg.close();});
  await pg.exec(`CREATE SCHEMA erp_operacional;CREATE SCHEMA ${schema};CREATE SCHEMA migracao_web_firebird_v1;
    CREATE TABLE migracao_web_firebird_v1.jobs(contract_hash text,target_schema text,tables jsonb);
    CREATE TABLE public.produtos(id integer PRIMARY KEY,nome text,preco numeric,item_legado integer UNIQUE,ativo boolean,updated_at timestamptz,CHECK(id<>3 OR item_legado IS NULL));
    INSERT INTO public.produtos VALUES(1,'Panela nova',35,NULL,true,now()),(2,'Produto 2',42,19,true,now()),(3,'Falha destino',70,NULL,true,now());`);
  const {CONTRACT_HASH}=require('../src/services/legado/postgres-leitura/query');
  const c=require('../src/services/admin/migracao-firebird/contrato.json');
  for(const name of ['ITENS','PRODUTOSPRECO']){
    const cols=c.tabelas.find(t=>t.nome===name).colunas.map(col=>'"'+col.nome+'" '+col.tipo_pg).join(',');
    await pg.exec('CREATE TABLE '+schema+'."'+name+'"('+cols+')');
  }
  await pg.exec(`INSERT INTO ${schema}."ITENS"("ITEM","CODIGO","DESCRICAO","DESATIVADO") VALUES
    (14,convert_to('014','UTF8'),convert_to('Panela','UTF8'),convert_to('N','UTF8')),
    (19,convert_to('019','UTF8'),convert_to('Item 19','UTF8'),convert_to('N','UTF8'));
    INSERT INTO ${schema}."PRODUTOSPRECO"("PRODUTOPRECO","ITEM","TABELAPRECO","UNIDADE","PRECO")
    SELECT i,14,i-1,convert_to('UN','UTF8'),30 FROM generate_series(1,13) i;
    INSERT INTO ${schema}."PRODUTOSPRECO"("PRODUTOPRECO","ITEM","TABELAPRECO","UNIDADE","PRECO")
    SELECT i+100,19,i-1,convert_to('UN','UTF8'),42 FROM generate_series(1,14) i;`);
  const states=n=>JSON.stringify([{nome:'ITENS',total:2,copied:2},{nome:'PRODUTOSPRECO',total:n,copied:n}]);
  await query('INSERT INTO migracao_web_firebird_v1.jobs VALUES($1,$2,$3)',[CONTRACT_HASH,schema,states(27)]);
  const service=require('../src/services/legado/itens/itens.service');
  const list=await service.listarItens();
  assert.equal(list.total,2);assert.equal(list.dados.find(x=>x.item===14).precoAtual,30);
  assert.equal((await service.buscarItem('0014')).dado.codigo,'014');
  await service.atualizarDescricaoItem({item:14,descricao:'Descrição revisada'});
  for(const action of [
    ()=>service.atualizarPrecoItem({item:14,preco:40}),
    ()=>service.sincronizarDescricaoProduto({produtoId:1,item:14}),
    ()=>service.associarProdutoAoItemLegado({produtoId:1,item:14}),
    ()=>service.transferirAssociacaoProdutoAoItemLegado({produtoId:1,item:14})
  ]) await assert.rejects(action,/14 tabelas/);
  assert.equal((await query('SELECT item_legado FROM public.produtos WHERE id=1')).rows[0].item_legado,null);
  assert.equal((await query('SELECT descricao FROM erp_operacional.item_edicoes WHERE item=14')).rows[0].descricao,'Descrição revisada');
  assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.preco_edicoes')).rows[0].n,0);
  await pg.exec(`INSERT INTO ${schema}."PRODUTOSPRECO"("PRODUTOPRECO","ITEM","TABELAPRECO","UNIDADE","PRECO") VALUES(14,14,13,convert_to('UN','UTF8'),30)`);
  await query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1',[states(28)]);
  const result=await service.associarProdutoAoItemLegado({produtoId:1,item:14});
  assert.equal(result.dado.quantidadeTabelasAtualizadas,14);
  assert.equal(result.dado.precoAtual,35);
  assert.equal(result.produto.item_legado,14);
  const snapshot=async()=>({
    produtos:(await query('SELECT id,item_legado FROM public.produtos ORDER BY id')).rows,
    descricoes:(await query('SELECT * FROM erp_operacional.item_edicoes ORDER BY item')).rows,
    precos:(await query('SELECT * FROM erp_operacional.preco_edicoes ORDER BY produtopreco')).rows
  });
  const before=await snapshot();
  await assert.rejects(service.associarProdutoAoItemLegado({produtoId:2,item:14}),/já está associado/);
  // The destination constraint fails after both the new price and removal of the old association.
  await assert.rejects(service.transferirAssociacaoProdutoAoItemLegado({produtoId:3,item:14}),e=>e.code==='23514');
  assert.deepEqual(await snapshot(),before);
  const smoke=await service.testarCicloPostgres();
  assert.equal(smoke.tabelasAtualizadas,14);assert.equal(smoke.semPersistencia,true);
  assert.deepEqual(await snapshot(),before);
  const moved=await service.transferirAssociacaoProdutoAoItemLegado({produtoId:2,item:14});
  assert.equal(moved.produtoAnterior.id,1);assert.equal(moved.produto.item_legado,14);assert.equal(moved.dado.precoAtual,42);
  assert.equal((await query('SELECT item_legado FROM public.produtos WHERE id=1')).rows[0].item_legado,null);
  assert.equal((await query('SELECT convert_from("DESCRICAO",\'UTF8\') AS descricao FROM '+schema+'."ITENS" WHERE "ITEM"=14')).rows[0].descricao,'Panela');
  assert.equal((await query('SELECT min("PRECO")::int AS preco FROM '+schema+'."PRODUTOSPRECO" WHERE "ITEM"=14')).rows[0].preco,30);
  const des=await service.desassociarProdutoDoItemLegado({produtoId:2});assert.equal(des.itemAnterior,14);assert.equal(des.produto.item_legado,null);
  const settings={ADMIN_USER:'teste-itens',ADMIN_PASSWORD:'teste-interno',ADMIN_SESSION_SECRET:'chave-ficticia'};
  const prev=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));Object.assign(process.env,settings);
  t.after(()=>{for(const k of Object.keys(prev)){if(prev[k]===undefined)delete process.env[k];else process.env[k]=prev[k];}});
  const app=require('express')();app.use(require('express').json());
  app.use(require('../src/middlewares/adminAuth.middleware').authRoutes);
  app.use('/api/legado/itens',require('../src/routes/legado/itens/itens.routes'));
  const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const post=(headers)=>fetch(url+'/api/legado/itens/associar',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({produtoId:1,item:14})});
  assert.equal((await post({})).status,401);
  const login=await fetch(url+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({usuario:settings.ADMIN_USER,senha:settings.ADMIN_PASSWORD})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await post({cookie,origin:'https://outro.site'})).status,403);
  assert.equal((await post({cookie,origin:url})).status,200);
});
