'use strict';

// HTTP, sessão e validação reais. Persistência simulada; sem acesso a banco ou SEFAZ.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { authRoutes, requireAuth } = require('../src/middlewares/adminAuth.middleware');
const { criarRouter } = require('../src/routes/fiscal/preparacao.routes');
const { FiscalPreparacaoError, validarEmitente, validarVinculo, validarBusca } = require('../src/services/fiscal/fiscalPreparacao.validator');

function cnpjFicticio() {
  const dv = (base, pesos) => {
    const resto = [...base].reduce((total, char, index) => total + Number(char) * pesos[index], 0) % 11;
    return resto < 2 ? '0' : String(11 - resto);
  };
  const base = '835602940003';
  const primeiro = dv(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return base + primeiro + dv(base + primeiro, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
}
const CNPJ = cnpjFicticio();
const emitente = () => ({ versao: 0, dados: { cnpj: CNPJ, razaoSocial: 'Empresa fictícia de teste' } });
const vinculo = () => ({ versao: 0, emitenteVersao: 1, emitenteCnpj: CNPJ, produtoId: 17, perfil: { cstIcmsObservado: '00', pCBSObservada: '0.9000' } });

test('preparação fiscal exige sessão e protege gravações e contratos HTTP', async t => {
  const vars = ['ADMIN_USER', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'];
  const anteriores = new Map(vars.map(name => [name, process.env[name]]));
  const usuario = 'usuario-ficticio-preparacao-fiscal';
  const senha = 'senha-ficticia-exclusiva-do-teste-http';
  process.env.ADMIN_USER = usuario;
  process.env.ADMIN_PASSWORD = senha;
  process.env.ADMIN_SESSION_SECRET = 'segredo-ficticio-de-sessao-para-testes-locais';
  const chamadas = [], gravacoes = [];
  const service = {
    async obterPreparacao() {
      chamadas.push({ nome: 'obterPreparacao' });
      return { emitente: null, vinculos: [], limites: { emissaoHabilitada: false, certificadoConfigurado: false }, pendencias: [{ codigo: 'EMITENTE_AUSENTE', mensagem: 'Cadastre o emitente.' }] };
    },
    async salvarEmitente(body, ator) {
      chamadas.push({ nome: 'salvarEmitente', body, ator });
      const valid = validarEmitente(body);
      gravacoes.push({ nome: 'emitente', valid, ator });
      return { id: 1, versao: valid.versao + 1, dados: valid.dados, ambiente: '2', status: 'rascunho' };
    },
    async buscarProdutos(busca) {
      chamadas.push({ nome: 'buscarProdutos', busca });
      validarBusca(busca);
      return [{ id: 17, nome: 'Perfil fictício de teste', itemLegado: '00071' }];
    },
    async salvarVinculo(codigoExterno, body, ator) {
      chamadas.push({ nome: 'salvarVinculo', codigoExterno, body, ator });
      const valid = validarVinculo(codigoExterno, body);
      gravacoes.push({ nome: 'vinculo', valid, ator });
      return { id: 1, versao: valid.versao + 1, codigoExterno: valid.codigoExterno, produtoId: valid.produtoId, perfil: valid.perfil, status: 'pendente_revisao' };
    },
  };
  let server;
  try {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use(authRoutes);
    app.use('/api/fiscal/nfe/preparacao', requireAuth, criarRouter({ service }));
    await new Promise((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', resolve);
      server.once('error', reject);
    });
    const base = 'http://127.0.0.1:' + server.address().port;
    let cookie = '';
    async function enviar(path = '', { method = 'GET', body, autenticado = true, headers = {}, cookieOverride } = {}) {
      const finalHeaders = { Accept: 'application/json', ...(autenticado ? { Cookie: cookieOverride ?? cookie } : {}) };
      if (method === 'PUT') Object.assign(finalHeaders, { 'Content-Type': 'application/json', 'X-Fiscal-Request': '1', Origin: base });
      for (const [key, value] of Object.entries(headers)) {
        if (value == null) delete finalHeaders[key];
        else finalHeaders[key] = value;
      }
      const response = await fetch(base + '/api/fiscal/nfe/preparacao' + path, {
        method, headers: finalHeaders,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10000),
      });
      const text = await response.text();
      return { response, body: response.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text };
    }
    function semCache(response) {
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.match(response.headers.get('content-type'), /application\/json/);
    }
    function erro(result, status, codigo) {
      assert.equal(result.response.status, status);
      semCache(result.response);
      assert.equal(result.body.ok, false);
      if (codigo) assert.equal(result.body.codigo, codigo);
    }

    await t.test('sessão ausente bloqueia leitura, busca e gravação antes do serviço', async () => {
      for (const [path, method, body] of [['', 'GET'], ['/produtos?busca=perfil', 'GET'], ['/emitente', 'PUT', { certificado: 'ficticio' }], ['/vinculos/00017', 'PUT', {}]]) {
        const result = await enviar(path, { method, body, autenticado: false });
        assert.equal(result.response.status, 401);
        assert.match(result.body.erro, /[Ss]ess[aã]o/);
      }
      assert.equal(chamadas.length, 0);
      assert.equal(gravacoes.length, 0);
    });

    const login = await fetch(base + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ usuario, senha }),
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(login.status, 200);
    await login.json();
    cookie = login.headers.get('set-cookie')?.split(';')[0];
    assert.match(cookie || '', /^ajr_admin_session=/);

    await t.test('cookie adulterado não substitui a sessão assinada', async () => {
      const antes = chamadas.length;
      const result = await enviar('', { cookieOverride: cookie + 'alterado' });
      assert.equal(result.response.status, 401);
      assert.equal(chamadas.length, antes);
    });

    await t.test('leitura devolve preparação e limites sem habilitar emissão ou certificado', async () => {
      const result = await enviar();
      assert.equal(result.response.status, 200);
      semCache(result.response);
      assert.equal(result.body.ok, true);
      assert.equal(result.body.emitente, null);
      assert.deepEqual(result.body.vinculos, []);
      assert.deepEqual(result.body.limites, { emissaoHabilitada: false, certificadoConfigurado: false });
      assert.equal(result.body.pendencias[0].codigo, 'EMITENTE_AUSENTE');
    });

    await t.test('gravação exige JSON e cabeçalho próprio antes de executar o serviço', async () => {
      const antes = chamadas.length;
      for (const path of ['/emitente', '/vinculos/00017']) {
        erro(await enviar(path, { method: 'PUT', body: {}, headers: { 'X-Fiscal-Request': null } }), 403, 'ORIGEM_INVALIDA');
        erro(await enviar(path, { method: 'PUT', body: {}, headers: { 'X-Fiscal-Request': 'true' } }), 403, 'ORIGEM_INVALIDA');
        erro(await enviar(path, { method: 'PUT', body: {}, headers: { 'Content-Type': 'text/plain' } }), 415, 'FORMATO_INVALIDO');
        erro(await enviar(path, { method: 'PUT', body: {}, headers: { 'Content-Type': null } }), 415, 'FORMATO_INVALIDO');
      }
      assert.equal(chamadas.length, antes);
    });

    await t.test('origem cruzada, origem nula e Sec-Fetch-Site cross-site são recusados', async () => {
      const antes = chamadas.length;
      const origens = ['https://site-ficticio.invalid', 'null', 'origem-invalida', base.replace('://', '://usuario:senha@')];
      for (const path of ['/emitente', '/vinculos/00017']) {
        for (const Origin of origens) erro(await enviar(path, { method: 'PUT', body: {}, headers: { Origin } }), 403, 'ORIGEM_INVALIDA');
        erro(await enviar(path, { method: 'PUT', body: {}, headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'ORIGEM_INVALIDA');
      }
      assert.equal(chamadas.length, antes);
    });

    await t.test('emitente parcial é salvo como rascunho com ator da sessão real', async () => {
      const body = emitente();
      const result = await enviar('/emitente', { method: 'PUT', body });
      assert.equal(result.response.status, 200);
      semCache(result.response);
      assert.equal(result.body.ok, true);
      assert.equal(result.body.emitente.dados.cnpj, CNPJ);
      assert.equal(result.body.emitente.dados.crt, null);
      assert.equal(result.body.emitente.status, 'rascunho');
      assert.equal(result.body.emitente.ambiente, '2');
      assert.equal(result.body.emitente.versao, 1);
      assert.deepEqual(chamadas.at(-1), { nome: 'salvarEmitente', body, ator: usuario });
    });

    await t.test('cliente API sem Origin e mesma origem HTTPS atrás de proxy são aceitos', async () => {
      const semOrigin = await enviar('/emitente', { method: 'PUT', body: emitente(), headers: { Origin: null } });
      assert.equal(semOrigin.response.status, 200);
      const https = await enviar('/emitente', { method: 'PUT', body: emitente(), headers: { Origin: base.replace('http:', 'https:'), 'X-Forwarded-Proto': 'https' } });
      assert.equal(https.response.status, 200);
    });

    await t.test('vínculo recebe código da URL, snapshot do emitente e decimais sem perder zeros', async () => {
      const body = vinculo();
      const codigo = '000Ab/07';
      const result = await enviar('/vinculos/' + encodeURIComponent(codigo), { method: 'PUT', body });
      assert.equal(result.response.status, 200);
      semCache(result.response);
      assert.equal(result.body.vinculo.codigoExterno, codigo);
      assert.equal(result.body.vinculo.status, 'pendente_revisao');
      assert.equal(result.body.vinculo.versao, 1);
      assert.equal(result.body.vinculo.perfil.cstIcmsObservado, '00');
      assert.equal(result.body.vinculo.perfil.pCBSObservada, '0.9000');
      assert.deepEqual(chamadas.at(-1), { nome: 'salvarVinculo', codigoExterno: codigo, body, ator: usuario });
      assert.equal(gravacoes.at(-1).valid.emitenteCnpj, CNPJ);
      assert.equal(gravacoes.at(-1).valid.emitenteVersao, 1);
    });

    await t.test('campos perigosos e CNPJ ausente viram 400 sem gravar ou devolver os valores', async () => {
      const antes = gravacoes.length;
      const marcador = 'conteudo-confidencial-ficticio-nao-devolver';
      const campos = { certificado: marcador, senha: marcador, token: marcador, ambiente: '1', status: 'aprovado', usuario: marcador };
      for (const [key, value] of Object.entries(campos)) {
        const empresa = emitente();
        for (const body of [{ ...empresa, [key]: value }, { ...empresa, dados: { ...empresa.dados, [key]: value } }]) {
          const result = await enviar('/emitente', { method: 'PUT', body });
          erro(result, 400, 'DADOS_INVALIDOS');
          assert.equal(JSON.stringify(result.body).includes(marcador), false);
        }
        const produto = vinculo();
        for (const body of [{ ...produto, [key]: value }, { ...produto, perfil: { ...produto.perfil, [key]: value } }]) {
          const result = await enviar('/vinculos/00017', { method: 'PUT', body });
          erro(result, 400, 'DADOS_INVALIDOS');
          assert.equal(JSON.stringify(result.body).includes(marcador), false);
        }
      }
      erro(await enviar('/emitente', { method: 'PUT', body: { versao: 0, dados: {} } }), 400, 'DADOS_INVALIDOS');
      erro(await enviar('/vinculos/00017', { method: 'PUT', body: { ...vinculo(), emitenteVersao: 0 } }), 400, 'DADOS_INVALIDOS');
      assert.equal(gravacoes.length, antes);
    });

    await t.test('busca aceita texto limitado e rejeita busca vazia, longa ou query composta', async () => {
      const result = await enviar('/produtos?busca=perfil');
      assert.equal(result.response.status, 200);
      semCache(result.response);
      assert.deepEqual(result.body.produtos, [{ id: 17, nome: 'Perfil fictício de teste', itemLegado: '00071' }]);
      assert.deepEqual(chamadas.at(-1), { nome: 'buscarProdutos', busca: 'perfil' });
      for (const query of ['', '?busca=', '?busca=a', '?busca=' + 'x'.repeat(81), '?busca=perfil&busca=outro', '?busca[nome]=perfil']) {
        erro(await enviar('/produtos' + query), 400, 'DADOS_INVALIDOS');
      }
    });

    await t.test('conflito 409 preserva código e mensagem para a tela pedir recarregamento', async () => {
      const original = service.salvarEmitente;
      service.salvarEmitente = async () => { throw new FiscalPreparacaoError('O cadastro mudou. Recarregue os dados.', 409, 'VERSAO_CONFLITANTE'); };
      try {
        const result = await enviar('/emitente', { method: 'PUT', body: emitente() });
        erro(result, 409, 'VERSAO_CONFLITANTE');
        assert.match(result.body.erro, /Recarregue/);
        assert.equal(result.body.emitente, undefined);
      } finally { service.salvarEmitente = original; }
    });

    await t.test('falha inesperada não expõe erro SQL, stack ou credenciais', async () => {
      const original = service.obterPreparacao;
      service.obterPreparacao = async () => { throw Object.assign(new Error('SQL SELECT senha-ficticia-secreta FROM tabela'), { status: 409, code: 'ERRO_PRIVADO' }); };
      try {
        const result = await enviar();
        erro(result, 500, 'FALHA_INTERNA');
        assert.equal(result.body.stack, undefined);
        assert.doesNotMatch(JSON.stringify(result.body), /senha-ficticia|SELECT|tabela|ERRO_PRIVADO/);
      } finally { service.obterPreparacao = original; }
    });

    await t.test('esta etapa não oferece endpoint para certificado ou emissão', async () => {
      const antes = chamadas.length;
      assert.equal((await enviar('/certificado', { method: 'PUT', body: {} })).response.status, 404);
      assert.equal((await enviar('/emitir', { method: 'POST', body: {} })).response.status, 404);
      assert.equal(chamadas.length, antes);
    });
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    for (const name of vars) {
      if (anteriores.get(name) === undefined) delete process.env[name];
      else process.env[name] = anteriores.get(name);
    }
  }
});
