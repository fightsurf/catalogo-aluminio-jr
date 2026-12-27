'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const dbPath = require.resolve('../db/connection');
const vendedoresPath = require.resolve('../src/services/legado/vendedores/vendedores.service');
const clientes = require('../src/services/legado/clientes/clientes.service');

async function fixture(t, { falharConexao = 0 } = {}) {
  const db = new PGlite();
  const consultas = [];
  const query = async (sql, params = []) => {
    consultas.push(sql);
    const r = await db.query(sql, params);
    return { ...r, rowCount: r.rows.length };
  };
  let conexoes = 0;
  const pool = { query, connect: async () => {
    if (++conexoes === falharConexao) throw new Error('Conexão fictícia privada: dados que não podem sair no retorno.');
    return { query, release() {} };
  } };
  const anterior = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  delete require.cache[vendedoresPath];
  t.after(async () => {
    if (anterior) require.cache[dbPath] = anterior; else delete require.cache[dbPath];
    delete require.cache[vendedoresPath];
    await db.close();
  });
  await db.exec(`
    CREATE SCHEMA erp_legado;
    CREATE TABLE erp_legado.favorecidos_origem(favorecido integer PRIMARY KEY, dados jsonb);
    CREATE TABLE public.clientes(
      id integer PRIMARY KEY, nome text, razao text, codigo text,
      telefone_principal text, cidade text, uf text, ativo boolean,
      desativado text, tipofavorecido integer, cidade_id integer,
      geografia_status text, geografia_motivo text, datacadastro date
    );
    CREATE TABLE public.vendedores(id integer PRIMARY KEY, nome text NOT NULL, codigo text,
      comissao numeric NOT NULL DEFAULT 0, ativo boolean NOT NULL DEFAULT true);
    INSERT INTO erp_legado.favorecidos_origem VALUES (1000, '{}');
    INSERT INTO public.clientes(id,nome,ativo,desativado,tipofavorecido)
      VALUES (900,'CLIENTE HISTORICO',true,'N',1);
    INSERT INTO public.vendedores(id,nome) VALUES (950,'VENDEDOR HISTORICO');
  `);
  return { db, query, consultas, clientes: clientes.criarServico({ pool }), vendedores: require(vendedoresPath) };
}

test('clientes e vendedores compartilham identidade: vendedor novo antes de cliente não colide', async t => {
  const f = await fixture(t);
  const vendedor = await f.vendedores.criarVendedor({ nome: 'Vendedor novo', comissao: 5 });
  const cliente = await f.clientes.criarCliente({ nome: 'Cliente novo', cidade: 'Catole', uf: 'pb' });
  assert.notEqual(cliente.favorecido, vendedor.favorecido, 'A projeção FAVORECIDOS não pode trocar cliente pelo vendedor com mesmo ID');
  assert.ok(cliente.favorecido > vendedor.favorecido);
  const outroVendedor = await f.vendedores.criarVendedor({ nome: 'Segundo vendedor' });
  const outroCliente = await f.clientes.criarCliente({ nome: 'Segundo cliente' });
  assert.equal(new Set([vendedor.favorecido, cliente.favorecido, outroVendedor.favorecido, outroCliente.favorecido]).size, 4);
  assert.ok(vendedor.favorecido > 1000);
  assert.deepEqual((await f.query('SELECT id,nome FROM public.clientes WHERE id=900')).rows,
    [{ id: 900, nome: 'CLIENTE HISTORICO' }]);
  assert.deepEqual((await f.query('SELECT id,nome FROM public.vendedores WHERE id=950')).rows,
    [{ id: 950, nome: 'VENDEDOR HISTORICO' }]);
  assert.equal((await f.query('SELECT count(*)::int n FROM public.clientes c JOIN public.vendedores v ON c.id=v.id')).rows[0].n, 0);
});

test('cadastro cliente preserva edição, desativação e geografia pendente no PostgreSQL', async t => {
  const f = await fixture(t);
  const criado = await f.clientes.criarCliente({ nome: 'Cliente', cidade: 'Cidade', uf: 'pb', telefonePrincipal: '123' });
  assert.equal(criado.uf, 'PB');
  const alterado = await f.clientes.atualizarCliente(criado.favorecido, { nome: 'Cliente alterado', cidade: 'Outra cidade' });
  assert.equal(alterado.nome, 'Cliente alterado');
  assert.equal((await f.clientes.desativarCliente(criado.favorecido)).ativo, false);
  assert.equal((await f.clientes.reativarCliente(criado.favorecido)).ativo, true);
  const row = (await f.query('SELECT geografia_status,geografia_motivo,cidade_id FROM public.clientes WHERE id=$1', [criado.favorecido])).rows[0];
  assert.deepEqual(row, { geografia_status: 'pendente', geografia_motivo: 'cadastro_alterado', cidade_id: null });
  await assert.rejects(f.clientes.criarCliente({ nome: '' }), { code: 'CLIENTE_DADOS_INVALIDOS' });
  assert.equal(await f.clientes.buscarCliente(123), null);
});

test('cliente criado antes da preparação de vendedores continua com identidade exclusiva', async t => {
  const f = await fixture(t);
  await f.db.exec('DROP TABLE public.vendedores');
  const cliente = await f.clientes.criarCliente({ nome: 'Cliente antes do cadastro de vendedores' });
  assert.ok(cliente.favorecido > 1000);
  await f.db.exec(`CREATE TABLE public.vendedores(id integer PRIMARY KEY, nome text NOT NULL, codigo text,
    comissao numeric NOT NULL DEFAULT 0, ativo boolean NOT NULL DEFAULT true)`);
  const vendedor = await f.vendedores.criarVendedor({ nome: 'Vendedor depois da preparação' });
  assert.ok(vendedor.favorecido > cliente.favorecido);
  assert.equal((await f.clientes.buscarCliente(cliente.favorecido)).nome, 'Cliente antes do cadastro de vendedores');
});

test('falha na criação não grava parcialmente nem impede outra reserva de identidade', async t => {
  const f = await fixture(t);
  await f.db.exec(`ALTER TABLE public.clientes ADD CONSTRAINT nome_cliente_aceito CHECK (nome <> 'Falha simulada')`);
  await assert.rejects(f.clientes.criarCliente({ nome: 'Falha simulada' }), { code: 'CLIENTES_INDISPONIVEIS' });
  assert.deepEqual((await f.query('SELECT id,nome FROM public.clientes ORDER BY id')).rows,
    [{ id: 900, nome: 'CLIENTE HISTORICO' }]);
  const vendedor = await f.vendedores.criarVendedor({ nome: 'Vendedor após falha' });
  const cliente = await f.clientes.criarCliente({ nome: 'Cliente após falha' });
  assert.notEqual(cliente.favorecido, vendedor.favorecido);
  assert.ok(cliente.favorecido > vendedor.favorecido);
  assert.deepEqual((await f.query('SELECT favorecido,dados FROM erp_legado.favorecidos_origem')).rows,
    [{ favorecido: 1000, dados: {} }]);
});

test('criação de vendedor sanitiza falha de conexão na preparação e na escrita', async t => {
  for (const falharConexao of [1, 2]) {
    await t.test(`falha da conexão ${falharConexao}`, async t => {
      const f = await fixture(t, { falharConexao });
      await assert.rejects(f.vendedores.criarVendedor({ nome: 'Vendedor teste' }), error => {
        assert.equal(error.status, 503);
        assert.equal(error.code, 'VENDEDORES_INDISPONIVEIS');
        assert.equal(error.message, 'Não foi possível acessar os vendedores. Tente novamente.');
        assert.equal(error.cause, undefined);
        assert.ok(!error.stack.includes('Conexão fictícia privada'));
        return true;
      });
      assert.deepEqual((await f.query('SELECT id,nome FROM public.vendedores ORDER BY id')).rows,
        [{ id: 950, nome: 'VENDEDOR HISTORICO' }]);
      const vendedor = await f.vendedores.criarVendedor({ nome: 'Vendedor após recuperação' });
      assert.ok(vendedor.favorecido > 1000);
    });
  }
});

test('falha SQL ao criar vendedor é sanitizada e reverte a transação', async t => {
  const f = await fixture(t);
  await f.db.exec("ALTER TABLE public.vendedores ADD CONSTRAINT nome_vendedor_aceito CHECK (nome <> 'Falha simulada')");
  await assert.rejects(f.vendedores.criarVendedor({ nome: 'Falha simulada' }), error => {
    assert.equal(error.status, 503);
    assert.equal(error.code, 'VENDEDORES_INDISPONIVEIS');
    assert.equal(error.cause, undefined);
    assert.ok(!error.message.includes('nome_vendedor_aceito'));
    assert.ok(!error.stack.includes('nome_vendedor_aceito'));
    return true;
  });
  assert.deepEqual((await f.query('SELECT id,nome FROM public.vendedores ORDER BY id')).rows,
    [{ id: 950, nome: 'VENDEDOR HISTORICO' }]);
  assert.ok((await f.vendedores.criarVendedor({ nome: 'Vendedor após rollback' })).favorecido > 1000);
  await assert.rejects(f.vendedores.criarVendedor({ nome: '' }), { status: 400, message: 'Nome obrigatório.' });
});
