'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createFixture } = require('./helpers/favorecidosPg.fixture');

test('salários no PostgreSQL com o contrato da migração e sessão administrativa', async t => {
  const f = await createFixture({ tables: ['FUNCIONARIOS','GEORGE_FUNC_SAL','GEORGE_FUNC_HORAS_REG','GEORGE_FUNC_SAL_REG'] });
  const { pg, today, SCHEMA } = f;
  const db = require.resolve('../db/connection');
  const query = pg.query.bind(pg);
  const anterior = require.cache[db];
  require.cache[db] = { id: db, filename: db, loaded: true, exports: { query, connect: async () => ({ query, release() {} }) } };
  const ambiente = { ADMIN_USER: 'admin-teste', ADMIN_PASSWORD: 'teste-local', ADMIN_SESSION_SECRET: 'teste-isolado' };
  const env = { ...process.env };
  Object.assign(process.env, ambiente);
  t.after(async () => {
    for (const k of Object.keys(ambiente)) if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k];
    if (anterior) require.cache[db] = anterior; else delete require.cache[db];
    await f.close();
  });

  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 7, NOME: 'João', ATIVO: 1 });
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 8, NOME: 'Ana', ATIVO: 0 });
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 9, NOME: 'Sem base', ATIVO: 1 });
  await f.insert('GEORGE_FUNC_SAL', { CODIGO: 1, FUNCIONARIO: 7, SALARIO_BRUTO: '1500.15',
    GRATIFICACAO: '20.10', SAL_FAMILIA: '30.05', INSALUBRIDADE: '40.20', INSS: 1 });
  await f.insert('GEORGE_FUNC_SAL', { CODIGO: 2, FUNCIONARIO: 8, SALARIO_BRUTO: '0.00', GRATIFICACAO: -1 });
  const dia = '2020-12-01';
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 4, FUNCIONARIO: 7, DATA: dia, DESCRICAO_PGTO: 'Bônus', VALOR_PGTO: '500.05' });
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 5, FUNCIONARIO: 7, DATA: dia, DESCRICAO_PGTO: 'INSS', VALOR_PGTO: '-11.01' });
  await f.insert('GEORGE_FUNC_HORAS_REG', { CODIGO: 6, FUNCIONARIO_COD: 7, DATA_SALARIO: dia, DATA_INICIAL: dia,
    DATA_FINAL: dia, HORAS_A_TRABALHAR: 9, HORAS_TRABALHADAS: '7.50', HORAS_EXTRAS_TOTAL: 0,
    HORAS_TOTAL: '7.50', HORAS_DIFERENCA: '-1.50', VALOR_DESCONTAR: '11.01' });
  await pg.exec(`CREATE SCHEMA erp_operacional;
    CREATE TABLE erp_operacional.pedidos_v2(numero_pedido integer PRIMARY KEY, numero text, favorecido integer,
      total numeric(19,6), data date, situacao text, datacancelamento date);
    INSERT INTO erp_operacional.pedidos_v2 VALUES
      (201,'0000201',101,45.50,'2020-12-02','N',NULL), (202,'0000202',101,40,'2020-12-03','C',NULL),
      (203,'0000203',101,40,'2020-12-03','N',NULL), (-2,'0203',101,40,'2020-12-03','N',NULL)`);
  for (const [nome, n] of Object.entries({ FUNCIONARIOS:3, GEORGE_FUNC_SAL:2, GEORGE_FUNC_SAL_REG:2, GEORGE_FUNC_HORAS_REG:1 })) {
    Object.assign(f.tableStates.find(r => r.nome === nome), { total:n, copied:n, verified:n });
  }
  const atualizar = () => query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1', [f.tableStates]);
  await atualizar();

  const custos = f.loadService('custos');
  const auth = require('../src/middlewares/adminAuth.middleware');
  const app = express();
  app.use(express.json(), auth.authRoutes);
  app.use('/api/salarios', require('../src/routes/funcionario/salarios.routes'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const root = origin + '/api/salarios/';
  assert.equal((await fetch(root + '7')).status, 401);
  const login = await fetch(origin + '/auth/login', { method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({usuario:ambiente.ADMIN_USER,senha:ambiente.ADMIN_PASSWORD}) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const api = async (path, body, status = 200, site = origin) => {
    const res = await fetch(root + path, { headers:{cookie,origin:site,'content-type':'application/json'},
      ...(body ? {method:'POST', body:JSON.stringify(body)} : {}) });
    const resposta = await res.json();
    assert.equal(res.status, status, JSON.stringify(resposta));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return resposta;
  };
  const rota = '7/' + today;
  let folha;
  const lancar = item => ({ versao:folha.versao, operacao:'insereRegistro', item });
  await t.test('autenticação, origem, datas civis e leitura do histórico sem escrita', async () => {
    await api('7/abrir', {}, 403, 'https://externo.invalid');
    await api('7/2026-02-29', undefined, 400);
    await api('999', undefined, 404);
    await api('7/2021-01-01', {versao:0,operacao:'insereRegistro'}, 404);
    await api('9/abrir', {}, 409);
    assert.deepEqual((await api('7')).datas, [{data:dia,total:489.04}]);
    const antiga = await api('7/' + dia);
    assert.equal(antiga.itens[0].descricao, 'Bônus');
    assert.equal(antiga.versao, 0);
    assert.equal(antiga.horas.trabalhadasMin, 450);
    assert.equal(antiga.horas.diferencaMin, -90);
    assert.equal(antiga.total, 489.04);
    assert.equal((await query("SELECT to_regclass('erp_operacional.salarios_revisoes') AS tabela")).rows[0].tabela, null);
  });

  await t.test('abertura e reabertura, salário zero, INSS do cadastro e INSS manual', async () => {
    const zero = await api('8/abrir', {});
    assert.deepEqual(zero.itens, [{tipo:'base',descricao:'Salário bruto',valor:0}]);
    assert.equal((await api('8/'+today, {operacao:'excluiRegistro',versao:1,indice:0})).itens.length, 0);
    assert.deepEqual((await api('8')).datas, []);
    folha = await api('7/abrir', {});
    assert.deepEqual(folha.itens.map(i => i.valor), [1500.15,20.10,30.05,40.20,1]);
    assert.equal(folha.total, 1591.50);
    assert.deepEqual(await api('7/abrir', {}), folha);
    const pedido = lancar({tipo:'inss',valor:-15.20});
    folha = await api(rota, pedido);
    assert.equal(folha.total, 1576.30);
    await api(rota, pedido, 409);
    await api(rota, lancar({tipo:'inss',valor:17}), 400);
    await api(rota, lancar({tipo:'base',valor:123}), 400);
    await api(rota, lancar({tipo:'manual',descricao:'',valor:12}), 400);
    folha = await api(rota, lancar({tipo:'manual',descricao:'Adiantamento',valor:'-50,30'}));
    assert.equal(folha.total,1526);
  });

  await t.test('pedido é localizado por número e conferido no servidor sem baixar o pedido', async () => {
    const pedido = await api('pedidos/201');
    assert.deepEqual(pedido, { numero:'0000201',cliente:"José %_D'Ávila",data:'2020-12-02',total:45.50 });
    await api('pedidos/202', undefined, 409);
    await api('pedidos/203', undefined, 409);
    await api('pedidos/204', undefined, 404);
    await api(rota, lancar({tipo:'pedido', numero:pedido.numero, valor:-41}), 409);
    folha = await api(rota, lancar({tipo:'pedido', numero:pedido.numero, valor:-pedido.total}));
    assert.equal(folha.itens.at(-1).descricao, 'Compra 0000201');
    assert.equal(folha.total, 1480.50);
  });

  await t.test('falta, exclusão, recálculo com extra e integração com custos sem duplicar histórico', async () => {
    const horas = {inicio:'2026-12-28',fim:'2026-12-28',trabalhadas:'07:00',extras:['00:10','00:05','00:15'],valorHoraExtra:20};
    const calcular = () => ({versao:folha.versao, operacao:'calculaHoras', horas});
    folha = await api(rota,calcular());
    assert.equal(folha.total,1469.49);
    assert.equal(folha.itens.at(-1).valor,-11.01);
    await api(rota,calcular(),409);
    assert.deepEqual(await api(rota), folha);
    assert.equal((await custos.listarUltimosSalarios()).total, folha.total);
    folha = await api(rota,{versao:folha.versao,operacao:'excluiRegistroSalarioHoras'});
    assert.equal(folha.horas,null);
    assert.equal(folha.total,1469.49);
    folha = await api(rota,{versao:folha.versao,operacao:'excluiRegistro',indice:folha.itens.length-1});
    horas.trabalhadas='09:00';
    folha = await api(rota,calcular());
    assert.equal(folha.horas.valorExtra,10);
    assert.equal(folha.total,1480.50);
    assert.deepEqual((await api('7')).datas, [{data:today,total:1480.50},{data:dia,total:489.04}]);
    const alterada = await api('7/'+dia, {versao:0,operacao:'excluiRegistro',indice:1});
    assert.equal(alterada.total,500.05);
    assert.equal((await api('7/'+dia)).horas.historico, true);
    assert.equal((await custos.listarUltimosSalarios()).total,1480.50);
    assert.equal((await query('SELECT count(*)::int AS n FROM '+SCHEMA+'."GEORGE_FUNC_SAL_REG"')).rows[0].n,2);
    assert.equal((await query('SELECT count(*)::int AS n FROM erp_operacional.salarios_revisoes WHERE autor=$1',[ambiente.ADMIN_USER])).rows[0].n,11);
  });

  await t.test('cópia incompleta impede a gravação sem usar Firebird', async () => {
    f.tableStates.find(r => r.nome === 'GEORGE_FUNC_HORAS_REG').copied = 0;
    await atualizar();
    await api(rota, lancar({tipo:'manual',descricao:'Teste',valor:10}),503);
    await api('7', undefined,503);
  });
});
