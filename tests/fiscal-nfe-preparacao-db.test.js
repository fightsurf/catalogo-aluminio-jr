'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { criarServico } = require('../src/services/fiscal/fiscalPreparacao.service');
const { criarBancoFiscalFicticio, emitenteFicticio, vinculoFicticio } = require('./helpers/fiscalPg.fixture');

test('preparação fiscal persiste rascunhos e histórico em PostgreSQL isolado', { timeout: 30000 }, async t => {
  const banco = await criarBancoFiscalFicticio();
  const service = criarServico({ pool: banco.pool });
  const autor = 'administrador-ficticio';
  let companyVersion = 1;
  try {
    await t.test('inicia as tabelas isoladas e mantém emissão indisponível', async () => {
      const data = await service.obterPreparacao();
      assert.equal(data.emitente, null);
      assert.deepEqual(data.vinculos, []);
      assert.equal(data.limites.emissaoHabilitada, false);
      assert.equal(data.limites.certificadoConfigurado, false);
      assert.ok(data.pendencias.some(item => item.codigo === 'EMITENTE_AUSENTE'));
      const tables = await banco.pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
      assert.deepEqual(tables.rows.map(row => row.tablename), [
        'fiscal_preparacao_emitente', 'fiscal_preparacao_historico', 'fiscal_preparacao_vinculos', 'produtos',
      ]);
    });

    await t.test('salva emitente somente em homologação e cria snapshot do cadastro', async () => {
      const saved = await service.salvarEmitente(emitenteFicticio(), autor);
      assert.equal(saved.versao, 1);
      assert.equal(saved.ambiente, '2');
      assert.equal(saved.status, 'rascunho');
      assert.equal(saved.dados.cnpj, '12ABC34501DE35');
      const history = await banco.pool.query("SELECT tipo,versao,dados,autor FROM fiscal_preparacao_historico WHERE tipo='emitente'");
      assert.equal(history.rows.length, 1);
      assert.equal(history.rows[0].dados.dados.cnpj, saved.dados.cnpj);
      assert.equal(history.rows[0].autor, autor);
      await assert.rejects(service.salvarEmitente(emitenteFicticio(), autor), error => error.status === 409);
    });

    await t.test('edições concorrentes com a mesma versão produzem apenas uma atualização', async () => {
      const other = criarServico({ pool: banco.pool });
      const a = emitenteFicticio(1), b = emitenteFicticio(1);
      a.dados.nomeFantasia = 'EDICAO A'; b.dados.nomeFantasia = 'EDICAO B';
      const results = await Promise.allSettled([service.salvarEmitente(a, autor), other.salvarEmitente(b, 'segundo-administrador-ficticio')]);
      assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
      const rejected = results.find(result => result.status === 'rejected');
      assert.equal(rejected.reason.status, 409);
      const data = await service.obterPreparacao();
      companyVersion = data.emitente.versao;
      assert.equal(companyVersion, 2);
      const versions = await banco.pool.query("SELECT versao FROM fiscal_preparacao_historico WHERE tipo='emitente' ORDER BY versao");
      assert.deepEqual(versions.rows.map(row => row.versao), [1, 2]);
    });

    await t.test('pesquisa produtos reais ativos com parâmetro e limite de resultados', async () => {
      const products = await service.buscarProdutos('fictício');
      assert.deepEqual(products.map(row => row.id).sort(), [101, 103]);
      const byId = await service.buscarProdutos('101');
      assert.equal(byId[0].itemLegado, 9001);
      assert.deepEqual(await service.buscarProdutos("%' OR TRUE --"), []);
      await banco.pool.query("INSERT INTO produtos (id,nome,ativo,item_legado) SELECT n,'Lote fictício '||n,TRUE,NULL FROM generate_series(200,239) n");
      assert.equal((await service.buscarProdutos('Lote fictício')).length, 30);
      await assert.rejects(service.buscarProdutos('a'), error => error.status === 400);
    });

    await t.test('exige versão e CNPJ atuais, produto ativo e vínculo explícito', async () => {
      await assert.rejects(service.salvarVinculo('000123', vinculoFicticio(1), autor), error => error.status === 409);
      const wrongCompany = vinculoFicticio(companyVersion);
      wrongCompany.emitenteCnpj = '12345678000195';
      await assert.rejects(service.salvarVinculo('000123', wrongCompany, autor), error => error.status === 409);
      await assert.rejects(service.salvarVinculo('000123', vinculoFicticio(companyVersion, 0, 102), autor), error => error.status === 400);
      await assert.rejects(service.salvarVinculo('000123', vinculoFicticio(companyVersion, 0, 9999), autor), error => error.status === 400);
      const saved = await service.salvarVinculo('000123', vinculoFicticio(companyVersion), autor);
      assert.equal(saved.codigoExterno, '000123');
      assert.equal(saved.produtoId, 101);
      assert.equal(saved.produtoDisponivel, true);
      assert.equal(saved.ncmCadastro,null);
      await banco.pool.query("UPDATE produtos SET ncm='76151000' WHERE id=101");
      const fixo=(await service.obterPreparacao()).vinculos[0];
      assert.equal(fixo.ncmCadastro,'76151000');
      assert.equal(fixo.perfil.ncm,'00000000');
      assert.equal(saved.perfil.pIBSUFObservada, '0.10');
      assert.equal(saved.perfil.cClassTribObservada, '000001');
      assert.equal(saved.status, 'pendente_revisao');
      await assert.rejects(service.salvarVinculo('000123', vinculoFicticio(companyVersion), autor), error => error.status === 409);
      const base = await banco.pool.query('SELECT nome,item_legado,ativo FROM produtos WHERE id=101');
      assert.deepEqual(base.rows[0], { nome: 'Produto fictício ativo', item_legado: 9001, ativo: true });
    });

    await t.test('preserva histórico quando outro perfil é observado para o mesmo código', async () => {
      const update = vinculoFicticio(companyVersion, 1);
      update.perfil.cfopObservado = '5101';
      update.perfil.ufDestinoObservado = 'SP';
      const saved = await service.salvarVinculo('000123', update, autor);
      assert.equal(saved.versao, 2);
      assert.equal(saved.perfil.cfopObservado, '5101');
      const history = await banco.pool.query("SELECT versao,dados FROM fiscal_preparacao_historico WHERE tipo='vinculo' ORDER BY versao");
      assert.deepEqual(history.rows.map(row => row.dados.perfil.cfopObservado), ['6101', '5101']);
      assert.ok(history.rows.every(row => row.dados.status === 'pendente_revisao'));
    });

    await t.test('rollback mantém cadastro e versão se o histórico não puder ser gravado', async () => {
      const before = (await service.obterPreparacao()).vinculos[0];
      const update = vinculoFicticio(companyVersion, before.versao, 103);
      banco.falharProximoHistorico();
      await assert.rejects(service.salvarVinculo('000123', update, autor), /Falha fictícia/);
      const after = (await service.obterPreparacao()).vinculos[0];
      assert.deepEqual(after, before);
      assert.equal((await banco.pool.query("SELECT id FROM fiscal_preparacao_historico WHERE tipo='vinculo'")).rows.length, 2);
    });

    await t.test('não troca a empresa silenciosamente quando já existem vínculos', async () => {
      const update = emitenteFicticio(companyVersion);
      update.dados.cnpj = '12345678000195';
      await assert.rejects(service.salvarEmitente(update, autor), error => error.status === 409 && error.code === 'EMITENTE_COM_VINCULOS');
      const data = await service.obterPreparacao();
      assert.equal(data.emitente.dados.cnpj, '12ABC34501DE35');
      assert.equal(data.emitente.versao, companyVersion);
    });

    await t.test('produto inativo ou excluído fica pendente sem bloquear o catálogo', async () => {
      await banco.pool.query('UPDATE produtos SET ativo=FALSE WHERE id=101');
      let data = await service.obterPreparacao();
      assert.equal(data.vinculos[0].produtoDisponivel, false);
      assert.ok(data.pendencias.some(item => item.codigo === 'PRODUTO_INDISPONIVEL'));
      await banco.pool.query('DELETE FROM produtos WHERE id=101');
      data = await service.obterPreparacao();
      assert.equal(data.vinculos.length, 1);
      assert.equal(data.vinculos[0].produtoId, null);
      assert.equal(data.limites.emissaoHabilitada, false);
      assert.equal(data.vinculos[0].perfil.cfopObservado, '5101');
      assert.equal(data.pendencias.some(item => item.codigo === 'PRODUTO_INDISPONIVEL'), true);
      const history = await banco.pool.query("SELECT dados FROM fiscal_preparacao_historico WHERE tipo='vinculo' ORDER BY versao DESC LIMIT 1");
      assert.equal(history.rows[0].dados.produtoId, 101);
    });
  } finally { await banco.close(); }
});

