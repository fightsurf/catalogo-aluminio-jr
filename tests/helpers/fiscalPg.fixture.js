'use strict';

const { PGlite } = require('@electric-sql/pglite');

// PostgreSQL em memória, sem DATABASE_URL e sem acesso ao banco do aplicativo.
// Um cliente por vez imita um pool de tamanho 1 e mantém transações indivisíveis.
async function criarBancoFiscalFicticio() {
  const db = new PGlite();
  await db.exec(`CREATE TABLE public.produtos (
    id INTEGER PRIMARY KEY, nome TEXT NOT NULL, ativo BOOLEAN NOT NULL,
    item_legado INTEGER
  );
  INSERT INTO public.produtos VALUES
    (101,'Produto fictício ativo',TRUE,9001),
    (102,'Produto fictício inativo',FALSE,9002),
    (103,'Outro produto fictício',TRUE,NULL);`);
  let queue = Promise.resolve();
  let failHistory = false;
  const statements = [];
  async function acquire() {
    const previous = queue;
    let unlock;
    queue = new Promise(resolve => { unlock = resolve; });
    await previous;
    let released = false;
    return () => { if (!released) { released = true; unlock(); } };
  }
  async function execute(sql, params) {
    statements.push(sql);
    if (failHistory && /^INSERT INTO public\.fiscal_preparacao_historico/.test(sql)) {
      failHistory = false;
      throw new Error('Falha fictícia na gravação do histórico.');
    }
    const result = params?.length ? await db.query(sql, params) : (await db.exec(sql)).at(-1);
    return { ...result, rowCount: result.affectedRows ?? result.rows?.length ?? 0 };
  }
  const pool = {
    async connect() {
      const release = await acquire();
      return { query: execute, release };
    },
    async query(sql, params) {
      const release = await acquire();
      try { return await execute(sql, params); } finally { release(); }
    },
  };
  return {
    pool, statements, falharProximoHistorico() { failHistory = true; },
    async close() { await queue; await db.close(); },
  };
}

function emitenteFicticio(versao = 0) {
  return {
    versao,
    dados: {
      // Exemplo alfanumérico publicado no manual de DV da Receita Federal.
      cnpj: '12ABC34501DE35', razaoSocial: 'EMPRESA FICTICIA PARA TESTES',
      nomeFantasia: 'EXEMPLO SEM VALOR FISCAL', ie: '000000000000', crt: '1',
      endereco: { logradouro: 'RUA FICTICIA', numero: '1', complemento: null,
        bairro: 'EXEMPLO', codigoMunicipio: '3550308', municipio: 'São Paulo', uf: 'SP', cep: '00000000' },
      serieHomologacao: '7', numeroInicialHomologacao: '42',
      regimeIbsCbs: 'nao_definido', vigenciaInicio: '2026-12-08',
    },
  };
}

function vinculoFicticio(emitenteVersao = 1, versao = 0, produtoId = 101) {
  return {
    versao, emitenteVersao, emitenteCnpj: '12ABC34501DE35', produtoId,
    perfil: { descricaoXml: 'DESCRICAO FICTICIA NO XML', ncm: '00000000',
      cest: null, origem: '0', unidadeComercial: 'UN', unidadeTributavel: 'UN',
      gtin: 'SEM GTIN', cfopObservado: '6101', csosnObservado: '102',
      cstIpiObservado: '99', cEnqIpiObservado: '999', cstPisObservado: '49',
      cstCofinsObservado: '49', cstIbsCbsObservado: '000', cClassTribObservada: '000001',
      pIBSUFObservada: '0.10', pIBSMunObservada: '0.00', pCBSObservada: '0.90',
      crtObservado: '1', ufOrigemObservada: 'SP', ufDestinoObservado: 'RJ',
      dataEmissaoObservada: '2026-10-09T12:00:00-03:00', fonteSha256: 'a'.repeat(64) },
  };
}

module.exports = { criarBancoFiscalFicticio, emitenteFicticio, vinculoFicticio };
