'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const routeFile = path.join(__dirname, '../src/routes/fornecedor/migracao.routes.js');
const clone = rows => rows.map(row => ({ ...row }));

function fornecedor(codigo, extra = {}) {
  return { codigo, nome: `Fornecedor ${codigo}`, tipo: 2, desativado: 'N', historico: false, ...extra };
}

function ambiente({ legado = [], existentes = [], respostaLegada = null } = {}) {
  const routes = new Map();
  const chamadas = [];
  const erros = [];
  const falhas = new Map();
  let salvos = clone(existentes);
  let transacao = null;
  let savepoint = null;
  let proximoId = Math.max(1000, ...salvos.map(row => row.id)) + 1;
  let liberacoes = 0;

  const resultado = rows => ({ rows, rowCount: rows.length });
  const dados = () => transacao || salvos;
  const client = {
    async query(sql, params = []) {
      const normalizado = sql.replace(/\s+/g, ' ').trim();
      chamadas.push({ origem: 'postgres', sql: normalizado, params });
      if (normalizado === 'BEGIN') {
        assert.equal(transacao, null, 'não deve abrir transações sobrepostas');
        transacao = clone(salvos);
        return resultado([]);
      }
      if (normalizado === 'COMMIT') {
        assert.ok(transacao, 'COMMIT precisa de transação');
        salvos = transacao;
        transacao = null;
        return resultado([]);
      }
      if (normalizado === 'ROLLBACK') {
        transacao = null;
        return resultado([]);
      }
      if (/^SAVEPOINT /i.test(normalizado)) {
        savepoint = clone(dados());
        return resultado([]);
      }
      if (/^ROLLBACK TO (?:SAVEPOINT )?/i.test(normalizado)) {
        assert.ok(savepoint, 'rollback individual precisa de savepoint');
        transacao = clone(savepoint);
        return resultado([]);
      }
      if (/^RELEASE SAVEPOINT /i.test(normalizado)) {
        savepoint = null;
        return resultado([]);
      }
      if (/^SELECT /i.test(normalizado) && /WHERE referencia_firebird\s*=\s*\$1/i.test(normalizado)) {
        return resultado(clone(dados().filter(row => row.referencia_firebird === params[0])));
      }
      if (/^INSERT INTO public\.fornecedores/i.test(normalizado)) {
        assert.match(normalizado, /fornecedores\s*\(\s*nome\s*,\s*referencia_firebird\s*\)/i,
          'novo cadastro deve receber somente nome e referência; ID vem da sequência');
        assert.match(normalizado, /ON CONFLICT\s*\(\s*referencia_firebird\s*\) DO NOTHING/i);
        const [nome, codigo] = params;
        if (falhas.has(codigo)) throw falhas.get(codigo);
        if (dados().some(row => row.referencia_firebird === codigo)) return resultado([]);
        const row = { id: proximoId++, nome, referencia_firebird: codigo };
        dados().push(row);
        return resultado([{ id: row.id }]);
      }
      if (/^UPDATE public\.fornecedores/i.test(normalizado)) {
        assert.match(normalizado, /SET referencia_firebird\s*=\s*\$1/i);
        assert.match(normalizado, /referencia_firebird IS NULL OR referencia_firebird\s*=\s*\$1/i,
          'não deve sobrescrever o código legado de outro fornecedor');
        const [codigo, id] = params;
        if (falhas.has(codigo)) throw falhas.get(codigo);
        const row = dados().find(item => item.id === id && (item.referencia_firebird == null || item.referencia_firebird === codigo));
        if (!row) return resultado([]);
        if (dados().some(item => item.id !== id && item.referencia_firebird === codigo)) {
          throw Object.assign(new Error('chave única'), { code: '23505' });
        }
        row.referencia_firebird = codigo;
        return resultado([{ id }]);
      }
      throw new Error(`SQL PostgreSQL não simulado: ${normalizado}`);
    },
    release() { liberacoes++; }
  };

  const pool = {
    async query(sql, params) {
      return client.query(sql, params);
    },
    async connect() {
      chamadas.push({ origem: 'connect' });
      return client;
    }
  };
  const terminal = {
    async executarConsulta(sql) {
      chamadas.push({ origem: 'firebird', sql });
      assert.match(sql, /f\.tipofavorecido\s*=\s*2/i);
      assert.match(sql, /f\.desativado\s*=\s*'N'\s+OR EXISTS/i);
      assert.match(sql, /george_cheques_encaminha.*gce\.favorecido\s*=\s*f\.favorecido/i);
      if (respostaLegada) return respostaLegada;
      const consultaIndividual = sql.match(/AND f\.favorecido\s*=\s*(\d+)\s*$/i);
      const limite = consultaIndividual ? 1 : Number(sql.match(/FIRST\s+(\d+)/i)?.[1]);
      const apos = consultaIndividual ? 0 : Number(sql.match(/f\.favorecido\s*>\s*(\d+)/i)?.[1]);
      if (!consultaIndividual) {
        assert.equal(limite, 101, 'consulta precisa da linha extra para detectar próxima página');
        assert.ok(Number.isInteger(apos));
      }
      const linhas = legado
        .filter(row => row.tipo === 2 && (row.desativado === 'N' || row.historico) &&
          (consultaIndividual ? row.codigo === Number(consultaIndividual[1]) : row.codigo > apos))
        .sort((a, b) => a.codigo - b.codigo)
        .slice(0, limite)
        .map(row => ({ CODIGO: row.codigo, NOME: row.nome, DESATIVADO: row.desativado }));
      return { linhas, quantidade_linhas: linhas.length, truncado: false };
    }
  };

  const router = {
    get(route, handler) { routes.set(`GET ${route}`, handler); },
    post(route, handler) { routes.set(`POST ${route}`, handler); }
  };
  const deps = {
    express: { Router: () => router },
    '../../../db/connection': pool,
    '../../services/admin/sql-terminal.service': terminal,
    '../../services/fornecedor/migracaoSchema.service': {
      async criarEstrutura() { chamadas.push({ origem: 'schema' }); }
    }
  };
  const module = { exports: {} };
  new Function('require', 'module', 'exports', 'console', fs.readFileSync(routeFile, 'utf8'))(
    name => {
      assert.ok(name in deps, `Dependência não simulada: ${name}`);
      return deps[name];
    },
    module,
    module.exports,
    { error: (...args) => erros.push(args) }
  );

  async function post(route, body = {}) {
    const handler = routes.get('POST ' + route);
    assert.equal(typeof handler, 'function', 'rota de importação deve existir');
    const resposta = { status: 200, body: null };
    const res = {
      status(code) { resposta.status = code; return this; },
      json(value) { resposta.body = value; return this; }
    };
    await handler({ body }, res);
    return resposta;
  }

  return {
    lote: body => post('/lote', body),
    individual: body => post('/', body),
    chamadas, erros, falhas,
    get salvos() { return clone(salvos); },
    get liberacoes() { return liberacoes; }
  };
}

test('importa todas as páginas sem cortar a 101ª linha e reinicia sem duplicar códigos', async () => {
  const a = ambiente({ legado: Array.from({ length: 205 }, (_, i) => fornecedor(i + 1)) });
  let apos = 0;
  const paginas = [];
  do {
    const resposta = await a.lote({ apos });
    assert.equal(resposta.status, 200);
    paginas.push(resposta.body);
    apos = resposta.body.proximo;
  } while (apos !== null);
  assert.deepEqual(paginas.map(pagina => pagina.processados), [100, 100, 5]);
  assert.deepEqual(paginas.map(pagina => pagina.proximo), [100, 200, null]);
  assert.equal(paginas.reduce((total, pagina) => total + pagina.importados, 0), 205);
  assert.equal(a.salvos.length, 205);
  assert.deepEqual(a.salvos.map(row => row.referencia_firebird), Array.from({ length: 205 }, (_, i) => i + 1));
  assert.ok(a.salvos.every(row => row.id > 1000));
  const repeticao = await a.lote({ apos: 0 });
  assert.equal(repeticao.status, 200);
  assert.equal(repeticao.body.importados, 0);
  assert.equal(repeticao.body.ignorados, 100);
  assert.equal(a.salvos.length, 205);
  assert.equal(a.liberacoes, 4);
});

test('mantém filtro de fornecedor ativo ou com histórico e não importa clientes', async () => {
  const a = ambiente({ legado: [
    fornecedor(1),
    fornecedor(2, { tipo: 1 }),
    fornecedor(3, { desativado: 'S' }),
    fornecedor(4, { desativado: 'S', historico: true }),
    fornecedor(5, { tipo: 1, historico: true })
  ] });
  const resposta = await a.lote();
  assert.equal(resposta.status, 200);
  assert.equal(resposta.body.importados, 2);
  assert.deepEqual(a.salvos.map(row => row.referencia_firebird), [1, 4]);
});

test('bloqueia cursores e vínculos inválidos antes de gravar', async () => {
  const invalidos = [
    { apos: -1 }, { apos: 0.5 }, { apos: '0 OR 1=1' }, { apos: 2147483648 },
    { vinculos: '1:2' }, { vinculos: [{}] }, { vinculos: [{ codigo: 1, id: 0 }] },
    { vinculos: [{ codigo: 0, id: 2 }] },
    { vinculos: [{ codigo: 1, id: 2 }, { codigo: 1, id: 3 }] }
  ];
  for (const body of invalidos) {
    const a = ambiente({ legado: [fornecedor(1)] });
    const resposta = await a.lote(body);
    assert.equal(resposta.status, 400, JSON.stringify(body));
    assert.equal(a.salvos.length, 0);
    assert.equal(a.chamadas.filter(chamada => chamada.origem === 'postgres').length, 0);
  }
});

test('recusa consulta truncada, códigos duplicados e ordem inválida sem importação parcial', async () => {
  const respostas = [
    { linhas: [{ CODIGO: 1, NOME: 'Um' }], truncado: true },
    { linhas: [{ CODIGO: 1, NOME: 'Um' }], quantidade_linhas: 2 },
    { linhas: [{ CODIGO: 2, NOME: 'Dois' }, { CODIGO: 1, NOME: 'Um' }] },
    { linhas: [{ CODIGO: 1, NOME: 'Um' }, { CODIGO: 1, NOME: 'Duplicado' }] },
    { linhas: [{ CODIGO: 0, NOME: 'Zero' }] }
  ];
  for (const respostaLegada of respostas) {
    const a = ambiente({ respostaLegada });
    const resposta = await a.lote();
    assert.equal(resposta.status, 502);
    assert.equal(a.salvos.length, 0);
    assert.equal(a.chamadas.filter(chamada => /^(INSERT|UPDATE) /i.test(chamada.sql || '')).length, 0);
  }
});

test('relata nome vazio e continua com os demais fornecedores', async () => {
  const a = ambiente({ legado: [fornecedor(1), fornecedor(2, { nome: '  ' }), fornecedor(3)] });
  const resposta = await a.lote();
  assert.equal(resposta.status, 200);
  assert.equal(resposta.body.processados, 3);
  assert.equal(resposta.body.importados, 2);
  assert.equal(resposta.body.falhas.length, 1);
  assert.equal(resposta.body.falhas[0].codigo, 2);
  assert.ok(resposta.body.falhas[0].erro);
  assert.deepEqual(a.salvos.map(row => row.referencia_firebird), [1, 3]);
});

test('aplica vínculo explícito sem renomear cadastro e sem sobrescrever outro código', async () => {
  const a = ambiente({
    legado: [fornecedor(1), fornecedor(2), fornecedor(3), fornecedor(4)],
    existentes: [
      { id: 10, nome: 'Cadastro existente', referencia_firebird: null },
      { id: 11, nome: 'Outro fornecedor', referencia_firebird: 99 },
      { id: 12, nome: 'Já vinculado', referencia_firebird: 4 }
    ]
  });
  const resposta = await a.lote({ vinculos: [
    { codigo: 1, id: 10 }, { codigo: 2, id: 11 }, { codigo: 4, id: 12 }
  ] });
  assert.equal(resposta.status, 200);
  assert.equal(resposta.body.vinculados, 1);
  assert.equal(resposta.body.importados, 1);
  assert.equal(resposta.body.ignorados, 1);
  assert.deepEqual(resposta.body.falhas.map(row => row.codigo), [2]);
  assert.deepEqual(a.salvos.find(row => row.id === 10), {
    id: 10, nome: 'Cadastro existente', referencia_firebird: 1
  });
  assert.equal(a.salvos.find(row => row.id === 11).referencia_firebird, 99);
  assert.equal(a.salvos.length, 4);
});

test('não troca referência já vinculada quando a seleção aponta para outro cadastro', async () => {
  const a = ambiente({ legado: [fornecedor(1)], existentes: [
    { id: 10, nome: 'Correto', referencia_firebird: 1 },
    { id: 11, nome: 'Outro', referencia_firebird: null }
  ] });
  const resposta = await a.lote({ vinculos: [{ codigo: 1, id: 11 }] });
  assert.equal(resposta.status, 200);
  assert.equal(resposta.body.vinculados, 0);
  assert.equal(resposta.body.falhas.length, 1);
  assert.equal(a.salvos.find(row => row.id === 10).referencia_firebird, 1);
  assert.equal(a.salvos.find(row => row.id === 11).referencia_firebird, null);
});

test('isola restrição individual com savepoint e conclui os registros válidos', async () => {
  const casos = [
    { code: '23514', mensagem: /regra de validação do PostgreSQL/ },
    { code: '22001', mensagem: /tamanho permitido/ },
    { code: '22021', mensagem: /caractere inválido/ }
  ];
  for (const { code, mensagem } of casos) {
    const a = ambiente({ legado: [fornecedor(1), fornecedor(2), fornecedor(3)] });
    a.falhas.set(2, Object.assign(new Error('restrição do cadastro'), { code }));
    const resposta = await a.lote();
    assert.equal(resposta.status, 200, code);
    assert.equal(resposta.body.importados, 2, code);
    assert.deepEqual(resposta.body.falhas.map(row => row.codigo), [2], code);
    assert.match(resposta.body.falhas[0].erro, mensagem, code);
    assert.deepEqual(a.salvos.map(row => row.referencia_firebird), [1, 3], code);
    assert.ok(a.chamadas.some(chamada => /^ROLLBACK TO /i.test(chamada.sql || '')), code);
    assert.equal(a.liberacoes, 1, code);
  }
});

test('falha de infraestrutura desfaz o lote e permite repetir sem duplicação', async () => {
  const a = ambiente({ legado: [fornecedor(1), fornecedor(2), fornecedor(3)] });
  a.falhas.set(2, Object.assign(new Error('conexão perdida'), { code: '08006' }));
  const falhou = await a.lote();
  assert.equal(falhou.status, 502);
  assert.equal(a.salvos.length, 0);
  assert.equal(a.liberacoes, 1);
  a.falhas.clear();
  const repeticao = await a.lote();
  assert.equal(repeticao.status, 200);
  assert.equal(repeticao.body.importados, 3);
  assert.equal(a.salvos.length, 3);
  assert.equal(new Set(a.salvos.map(row => row.referencia_firebird)).size, 3);
  assert.equal(a.liberacoes, 2);
});

test('repetir importação individual retorna o mesmo cadastro sem duplicar', async () => {
  const a = ambiente({ legado: [fornecedor(1)] });
  const primeira = await a.individual({ codigo: 1 });
  assert.equal(primeira.status, 200);
  assert.ok(Number.isInteger(primeira.body.id));
  const repeticao = await a.individual({ codigo: 1 });
  assert.equal(repeticao.status, 200);
  assert.equal(repeticao.body.id, primeira.body.id);
  assert.equal(a.salvos.length, 1);
  assert.equal(a.salvos[0].referencia_firebird, 1);
});

test('vínculo individual preserva dados e não permite transferir a referência', async () => {
  const cadastro = { id: 10, nome: 'Nome cadastrado', referencia_firebird: null,
    contato_principal: 'Contato cadastrado', telefone: 'Telefone cadastrado', cidade_id: 4 };
  const a = ambiente({ legado: [fornecedor(1)], existentes: [cadastro,
    { id: 11, nome: 'Outro cadastro', referencia_firebird: null }
  ] });
  const primeira = await a.individual({ codigo: 1, id: 10 });
  assert.equal(primeira.status, 200);
  const repeticao = await a.individual({ codigo: 1, id: 10 });
  assert.equal(repeticao.status, 200);
  assert.equal(repeticao.body.id, 10);
  assert.deepEqual(a.salvos[0], { ...cadastro, referencia_firebird: 1 });
  const conflito = await a.individual({ codigo: 1, id: 11 });
  assert.equal(conflito.status, 409);
  assert.equal(a.salvos[0].referencia_firebird, 1);
  assert.equal(a.salvos[1].referencia_firebird, null);
});

test('importação individual também recusa cliente e fornecedor inativo sem histórico', async () => {
  const a = ambiente({ legado: [fornecedor(1, { tipo: 1 }), fornecedor(2, { desativado: 'S' })] });
  for (const codigo of [1, 2]) {
    const resposta = await a.individual({ codigo });
    assert.equal(resposta.status, 409);
  }
  assert.equal(a.salvos.length, 0);
});

test('erro NOT NULL identifica o campo sem expor dados do registro', async () => {
  for (const metodo of ['individual', 'lote']) {
    const a = ambiente({ legado: [fornecedor(1)] });
    a.falhas.set(1, Object.assign(new Error('violação NOT NULL com DADO_PRIVADO'), {
      code: '23502', schema: 'public', table: 'fornecedores', column: 'telefone',
      detail: 'Failing row contains DADO_PRIVADO'
    }));
    const resposta = await a[metodo]({ codigo: 1 });
    const mensagem = metodo === 'individual' ? resposta.body.erro : resposta.body.falhas[0].erro;
    assert.match(mensagem, /telefone/i);
    assert.doesNotMatch(mensagem, /DADO_PRIVADO|Failing row/i);
    assert.equal(a.salvos.length, 0);
    const log = JSON.stringify(a.erros);
    assert.match(log, /23502/);
    assert.match(log, /telefone/);
    assert.doesNotMatch(log, /DADO_PRIVADO|Failing row/i);
  }
});
