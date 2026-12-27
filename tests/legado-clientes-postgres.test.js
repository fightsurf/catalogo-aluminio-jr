'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const clientesModule = require('../src/services/legado/clientes/clientes.service');
const { criarServico, ClientesError } = clientesModule;

const CAMPOS = ['favorecido', 'nome', 'razao', 'codigo', 'telefonePrincipal', 'cidade', 'uf', 'ativo', 'desativado'];
const MUTACOES = ['criarCliente', 'atualizarCliente', 'desativarCliente', 'reativarCliente'];
const ids = rows => rows.map(row => row.favorecido);

async function criarFixture() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE public.clientes (
    id integer PRIMARY KEY, tipofavorecido integer NOT NULL,
    nome text COLLATE "C", razao text COLLATE "C", codigo text COLLATE "C",
    telefone_principal text COLLATE "C", telefone_secundario text, celular text,
    cidade text COLLATE "C", uf text COLLATE "C", desativado text COLLATE "C",
    ativo boolean NOT NULL, cidade_id integer, cpf_cnpj text, observacoes text
  );`);
  const base = (id, dados = {}) => ({
    id, tipofavorecido: 1, nome: `Fictício ${id}`, razao: null, codigo: null,
    telefone_principal: null, telefone_secundario: null, celular: null,
    cidade: null, uf: null, desativado: 'N', ativo: true, cidade_id: null,
    cpf_cnpj: 'DOCUMENTO FICTICIO PRIVADO', observacoes: 'CAMPO NÃO PROJETADO', ...dados
  });
  const linhas = [
    base(1, { nome: '  ÁRVORE TESTE  ', razao: 'Razão Um', codigo: '000042',
      telefone_principal: ' (11) 90000-0001 ', cidade: ' São João  ', uf: 'PE' }),
    base(2, { nome: 'Beta Teste', razao: 'Árvore Empresarial', codigo: '000007',
      telefone_principal: '+55 (11) 90000-0001', cidade: 'Campina', uf: 'PB', desativado: 'S', ativo: false }),
    base(3, { nome: 'Cedro Teste', razao: 'Empresa Comercial', codigo: 'ACENTUAÇÃO',
      telefone_principal: '(11) 90000-0003', cidade: 'Joaçaba', uf: 'SC', desativado: null }),
    base(4, { nome: 'Literal_100%\\fim', codigo: '' }),
    base(5, { nome: null }),
    base(6, { nome: 'Telefone alternativo', telefone_principal: '11900000006',
      telefone_secundario: '11900000001', celular: '5511900000001' }),
    base(7, { nome: 'Telefone com barra', telefone_principal: '11/900000001' }),
    base(8, { nome: 'Inativo Fictício', desativado: 'S', ativo: false }),
    // A origem da consulta continua restrita ao tipo 1.
    base(9, { nome: 'Outro tipo de favorecido', tipofavorecido: 2 }),
    ...Array.from({ length: 600 }, (_, indice) => base(1000 + indice, {
      nome: `Zzz ${String(indice).padStart(4, '0')}`, codigo: `L${indice}`
    }))
  ];
  await db.query(`INSERT INTO public.clientes
    SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(
      id integer, tipofavorecido integer, nome text, razao text, codigo text,
      telefone_principal text, telefone_secundario text, celular text,
      cidade text, uf text, desativado text, ativo boolean, cidade_id integer,
      cpf_cnpj text, observacoes text
    )`, [JSON.stringify(linhas)]);
  const consultas = [];
  const pool = { query: async (sql, params) => {
    consultas.push({ sql, params });
    return db.query(sql, params);
  } };
  return { db, consultas, service: criarServico({ pool }) };
}

test('leitura nativa executa SQL PostgreSQL com o contrato e os filtros anteriores', async t => {
  const f = await criarFixture();
  t.after(() => f.db.close());

  await t.test('lista preserva os nove campos, zeros no código e cidade/UF originais', async () => {
    const rows = await f.service.listarClientes({ nome: '000042' });
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]), CAMPOS);
    assert.deepEqual(rows[0], {
      favorecido: 1, nome: 'ÁRVORE TESTE', razao: 'Razão Um', codigo: '000042',
      telefonePrincipal: '(11) 90000-0001', cidade: 'São João', uf: 'PE',
      ativo: true, desativado: 'N'
    });
    // Nenhuma tabela de cidades foi criada: geografia pendente não remove o cadastro.
    const vazio = await f.service.buscarCliente(5);
    assert.deepEqual(vazio, {
      favorecido: 5, nome: '', razao: '', codigo: '', telefonePrincipal: '',
      cidade: '', uf: '', ativo: true, desativado: 'N'
    });
    const armazenado = (await f.db.query('SELECT nome,cidade FROM public.clientes WHERE id=1')).rows[0];
    assert.equal(armazenado.nome, '  ÁRVORE TESTE  ');
    assert.equal(armazenado.cidade, ' São João  ');
  });

  await t.test('pesquisa sem acentos em nome, razão, código e cidade; UF exata', async () => {
    assert.deepEqual(ids(await f.service.listarClientes({ nome: ' aRvOrE ', status: 'todos' })), [1, 2]);
    assert.deepEqual(ids(await f.service.listarClientes({ nome: 'acentuacao' })), [3]);
    assert.deepEqual(ids(await f.service.listarClientes({ nome: 'razao um' })), [1]);
    assert.deepEqual(ids(await f.service.listarClientes({ cidade: 'sao joao', uf: 'pe' })), [1]);
    assert.deepEqual(ids(await f.service.listarClientes({ cidade: 'joacaba' })), [3]);
    assert.deepEqual(await f.service.listarClientes({ cidade: 'sao joao', uf: 'PB' }), []);
  });

  await t.test('LIKE mantém curingas, barra invertida literal e parâmetros separados', async () => {
    assert.deepEqual(ids(await f.service.listarClientes({ nome: 'Literal_100%' })), [4]);
    assert.deepEqual(ids(await f.service.listarClientes({ nome: '\\fim' })), [4]);
    const entrada = "x%' OR 1=1 --";
    assert.deepEqual(await f.service.listarClientes({ nome: entrada, cidade: 'qualquer' }), []);
    const ultima = f.consultas.at(-1);
    assert.ok(ultima.params.includes(`%${entrada.toUpperCase()}%`));
    assert.ok(!ultima.sql.includes(entrada));
  });

  await t.test('telefone compara somente FONE1, exato, com a regra anterior do DDI 55', async () => {
    assert.deepEqual(ids(await f.service.listarClientes({ telefone: '+55 (11) 90000-0001', status: 'todos' })), [1, 2]);
    assert.deepEqual(ids(await f.service.listarClientes({ telefone: '11900000001', status: 'todos' })), [1]);
    assert.deepEqual(ids(await f.service.listarClientes({ telefone: '11.90000.0001', status: 'todos' })), [1]);
    assert.deepEqual(await f.service.listarClientes({ telefone: '900000001', status: 'todos' }), []);
    assert.deepEqual(ids(await f.service.listarClientes({ telefone: '11900000003' })), [3]);
    // FONE2/celular do ID 6 e a barra no FONE1 do ID 7 não ampliam a correspondência.
  });

  await t.test('status default ativo, inativo, todos e incluirInativos permanecem compatíveis', async () => {
    const ativos = await f.service.listarClientes();
    assert.equal(ativos.length, 606);
    assert.equal(ativos[0].favorecido, 5); // NULL primeiro na ordem ascendente.
    assert.ok(ativos.every(c => c.ativo && c.desativado === 'N'));
    assert.deepEqual(ids(await f.service.listarClientes({ status: 'inativo' })), [2, 8]);
    assert.deepEqual(ids(await f.service.listarClientes({ status: 'inativos' })), [2, 8]);
    assert.equal((await f.service.listarClientes({ status: 'todos' })).length, 608);
    assert.equal((await f.service.listarClientes({ status: 'all' })).length, 608);
    assert.equal((await f.service.listarClientes({ incluirInativos: 'sim' })).length, 608);
    assert.equal((await f.service.listarClientes({ incluirInativos: 'false' })).length, 606);
    assert.equal((await f.service.listarClientes({ status: 'ativos', incluirInativos: true })).length, 606);
    assert.equal((await f.service.listarClientes({ status: 'desconhecido' })).length, 606);
  });

  await t.test('limite é opcional; positivo tem teto 500, nunca limite padrão implícito', async () => {
    assert.equal((await f.service.listarClientes({ limite: 1000 })).length, 500);
    assert.equal((await f.service.listarClientes({ limite: '2' })).length, 2);
    for (const limite of [undefined, '', 0, -1, 'invalido', 1.5]) {
      assert.equal((await f.service.listarClientes({ limite })).length, 606);
    }
  });

  await t.test('por ID preserva ID numérico, inclui inativo e retorna null se inexistente', async () => {
    const inativo = await f.service.buscarCliente('0002');
    assert.equal(inativo.favorecido, 2);
    assert.equal(inativo.codigo, '000007');
    assert.equal(inativo.ativo, false);
    assert.equal(inativo.desativado, 'S');
    assert.equal(await f.service.buscarCliente(987654321), null);
    assert.equal(await f.service.buscarCliente(9), null);
    assert.ok(f.consultas.every(({ sql }) => /^SELECT\s/.test(sql)));
  });
});

test('ID inválido falha antes de consultar o banco', async () => {
  let consultas = 0;
  const service = criarServico({ pool: { query: async () => { consultas++; return { rows: [] }; } } });
  for (const id of ['', 'x', 0, -1, 1.5, Infinity, 2147483648, null, undefined]) {
    await assert.rejects(service.buscarCliente(id), error => {
      assert.ok(error instanceof ClientesError);
      assert.equal(error.status, 400);
      assert.equal(error.code, 'CLIENTE_ID_INVALIDO');
      assert.equal(error.message, 'Favorecido inválido.');
      return true;
    });
  }
  assert.equal(consultas, 0);
});

test('falha PostgreSQL vira 503 sanitizado, sem rede ou fallback', async t => {
  let rede = 0;
  t.mock.method(globalThis, 'fetch', async () => { rede++; throw new Error('Rede não permitida no teste.'); });
  const service = criarServico({ pool: { query: async () => {
    throw new Error('SQL e dados de conexão fictícios que não podem sair no retorno.');
  } } });
  for (const executar of [() => service.listarClientes(), () => service.buscarCliente(1)]) {
    await assert.rejects(executar(), error => {
      assert.ok(error instanceof ClientesError);
      assert.equal(error.status, 503);
      assert.equal(error.code, 'CLIENTES_INDISPONIVEIS');
      assert.equal(error.message, 'Não foi possível consultar os clientes. Tente novamente.');
      assert.equal(error.cause, undefined);
      assert.ok(!error.stack.includes('dados de conexão fictícios'));
      return true;
    });
  }
  assert.equal(rede, 0);
});

test('as quatro mutações sanitizam falha PostgreSQL e não recorrem à ponte ou ao Firebird', async t => {
  let acessos = 0, rede = 0, fallback = 0;
  const falhar = async () => { acessos++; throw new Error('SQL e dados de conexão fictícios que não podem sair no retorno.'); };
  const pool = { query: falhar, connect: falhar };
  const dbPath = require.resolve('../db/connection');
  const cacheAnterior = require.cache[dbPath];
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: pool };
  t.after(() => { if (cacheAnterior) require.cache[dbPath] = cacheAnterior; else delete require.cache[dbPath]; });
  t.mock.method(globalThis, 'fetch', async () => { rede++; throw new Error('Rede não deve ser acessada.'); });
  const ponte = require('../src/services/legado/legadoBridge.service');
  for (const method of Object.keys(ponte)) {
    t.mock.method(ponte, method, async () => { fallback++; throw new Error('Fallback não deve ser acessado.'); });
  }
  const argumentos = {
    criarCliente: [{ nome: 'Exemplo fictício' }],
    atualizarCliente: [1, { nome: 'Exemplo alterado' }],
    desativarCliente: [1],
    reativarCliente: [1]
  };
  for (const service of [criarServico({ pool }), clientesModule]) {
    for (const nome of MUTACOES) {
      await assert.rejects(service[nome](...argumentos[nome]), error => {
        assert.ok(error instanceof ClientesError);
        assert.equal(error.status, 503);
        assert.equal(error.code, 'CLIENTES_INDISPONIVEIS');
        assert.equal(error.message, 'Não foi possível consultar os clientes. Tente novamente.');
        assert.equal(error.cause, undefined);
        assert.ok(!error.stack.includes('dados de conexão fictícios'));
        return true;
      });
    }
  }
  assert.equal(acessos, MUTACOES.length * 2);
  assert.equal(rede, 0);
  assert.equal(fallback, 0);
});
