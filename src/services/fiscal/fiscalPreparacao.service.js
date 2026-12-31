'use strict';

const fs = require('node:fs');
const produtoNcm = require('../produto/produtoNcm.service');
const path = require('node:path');
const { FiscalPreparacaoError, validarEmitente, validarVinculo, validarBusca } = require('./fiscalPreparacao.validator');
const SQL = fs.readFileSync(path.join(__dirname, '../../../db/sql/20261208_fiscal_preparacao.sql'), 'utf8');
const SCHEMA_LOCK = 67491028;
const { criarServico: criarDiagnostico } = require('./fiscalCertificado.service');

function conflito(message) { throw new FiscalPreparacaoError(message, 409, 'VERSAO_CONFLITANTE'); }
function atorValido(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new FiscalPreparacaoError('Sessão administrativa obrigatória.', 401, 'SESSAO_OBRIGATORIA');
  return value.trim();
}
function emitente(row) {
  return row ? { id: row.id, versao: row.versao, dados: row.dados, ambiente: '2', status: 'rascunho',
    atualizadoEm: row.atualizado_em instanceof Date ? row.atualizado_em.toISOString() : row.atualizado_em } : null;
}
function vinculo(row) {
  return { id: row.id, versao: row.versao, codigoExterno: row.codigo_externo, produtoId: row.produto_id,
    produtoNome: row.produto_nome ?? null, ncmCadastro: produtoNcm.ncmValido(row.ncm_cadastro) ? row.ncm_cadastro : null, itemLegado: row.item_legado ?? null, perfil: row.perfil, status: 'pendente_revisao',
    produtoDisponivel: row.produto_id != null && row.produto_ativo === true };
}
function pendencias(config, vinculos) {
  const out = [];
  if (!config) out.push({ codigo: 'EMITENTE_AUSENTE', mensagem: 'Cadastre o emitente para preparar a emissão em homologação.' });
  else {
    const d = config.dados, e = d.endereco || {};
    const falta = [['razaoSocial', 'razão social'], ['ie', 'inscrição estadual'], ['crt', 'regime tributário']].filter(([key]) => !d[key]).map(([, label]) => label);
    for (const [key, label] of [['logradouro', 'logradouro'], ['numero', 'número'], ['bairro', 'bairro'], ['codigoMunicipio', 'código IBGE'], ['municipio', 'município'], ['uf', 'UF'], ['cep', 'CEP']]) if (!e[key]) falta.push(label);
    if (falta.length) out.push({ codigo: 'CADASTRO_INCOMPLETO', mensagem: `Complete o cadastro: ${falta.join(', ')}.` });
    if (!d.serieHomologacao || !d.numeroInicialHomologacao) out.push({ codigo: 'NUMERACAO_HOMOLOGACAO', mensagem: 'Defina a série e a numeração inicial de homologação. A nota de referência não determina a próxima numeração.' });
    if (!d.vigenciaInicio) out.push({ codigo: 'VIGENCIA_PENDENTE', mensagem: 'Informe a data prevista para início desta configuração fiscal.' });
    if (d.regimeIbsCbs === 'nao_definido') out.push({ codigo: 'REGIME_IBSCBS_PENDENTE', mensagem: 'Confirme com a contabilidade o regime de IBS/CBS aplicável ao período de emissão.' });
  }
  if (!vinculos.length) out.push({ codigo: 'PRODUTOS_SEM_VINCULO', mensagem: 'Vincule os códigos dos produtos do XML aos produtos do cadastro.' });
  else out.push({ codigo: 'PERFIS_PENDENTES', mensagem: `${vinculos.length} vínculo(s) com perfil observado pendente de revisão tributária.` });
  const indisponiveis = vinculos.filter(item => !item.produtoDisponivel).length;
  if (indisponiveis) out.push({ codigo: 'PRODUTO_INDISPONIVEL', mensagem: `${indisponiveis} vínculo(s) apontam para produto excluído ou inativo. Selecione um produto ativo antes de continuar.` });
  out.push({ codigo: 'EMISSAO_EM_DESENVOLVIMENTO', mensagem: 'O ensaio local e o teste de autorização na SEFAZ estão na prévia por pedido. A emissão real usa configuração fiscal separada na consulta de pedidos.' });
  return out;
}

function criarServico({ pool } = {}) {
  if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') throw new TypeError('Pool PostgreSQL obrigatório.');
  let schemaReady = null;
  async function criarEstrutura() {
    if (!schemaReady) schemaReady = (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_LOCK]);
        await client.query(SQL);
        await client.query('COMMIT');
      } catch (error) {
        try { await client.query('ROLLBACK'); } catch {}
        throw error;
      } finally { client.release(); }
    })().catch(error => { schemaReady = null; throw error; });
    return schemaReady;
  }
  async function transacao(fn) {
    await criarEstrutura();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch {}
      if (error.code === '23505') conflito('O cadastro foi alterado em outra sessão. Recarregue os dados antes de salvar.');
      if (error.code === '23503') throw new FiscalPreparacaoError('O produto ou emitente selecionado não está disponível.', 409, 'CADASTRO_INDISPONIVEL');
      throw error;
    } finally { client.release(); }
  }
  async function registrarHistorico(client, tipo, id, version, dados, autor) {
    await client.query('INSERT INTO public.fiscal_preparacao_historico (tipo,entidade_id,versao,dados,autor) VALUES ($1,$2,$3,$4::jsonb,$5)',
      [tipo, id, version, JSON.stringify(dados), autor]);
  }
  async function obterPreparacao() {
    await produtoNcm.criarEstrutura(pool);
    await criarEstrutura();
    const [company, links] = await Promise.all([
      pool.query('SELECT id,dados,versao,atualizado_em FROM public.fiscal_preparacao_emitente WHERE id=1'),
      pool.query('SELECT v.id,v.versao,v.codigo_externo,v.produto_id,v.perfil,p.nome AS produto_nome,p.ncm AS ncm_cadastro,p.item_legado,p.ativo AS produto_ativo FROM public.fiscal_preparacao_vinculos v LEFT JOIN public.produtos p ON p.id=v.produto_id WHERE v.emitente_id=1 ORDER BY v.codigo_externo,v.id'),
    ]);
    const config = emitente(company.rows[0]);
    const list = links.rows.map(vinculo);
    const { configurado } = await criarDiagnostico().configuracao();
    return { emitente: config, vinculos: list, limites: { emissaoHabilitada: false, certificadoConfigurado: configurado }, pendencias: pendencias(config, list) };
  }
  async function salvarEmitente(input, ator) {
    const valid = validarEmitente(input), autor = atorValido(ator);
    return transacao(async client => {
      const { rows: [current] } = await client.query('SELECT id,dados,versao FROM public.fiscal_preparacao_emitente WHERE id=1 FOR UPDATE');
      let saved;
      if (!current) {
        if (valid.versao !== 0) conflito('O cadastro do emitente não existe mais. Recarregue a página.');
        const result = await client.query('INSERT INTO public.fiscal_preparacao_emitente (id,dados,ambiente,status,versao,criado_por,atualizado_por) VALUES (1,$1::jsonb,\'2\',\'rascunho\',1,$2,$2) ON CONFLICT (id) DO NOTHING RETURNING id,dados,versao,atualizado_em', [JSON.stringify(valid.dados), autor]);
        if (!result.rows.length) conflito('O emitente foi cadastrado em outra sessão. Recarregue a página.');
        saved = result.rows[0];
      } else {
        if (valid.versao !== current.versao) conflito('O cadastro do emitente mudou. Recarregue os dados antes de salvar.');
        if (current.dados.cnpj !== valid.dados.cnpj) {
          const links = await client.query('SELECT 1 FROM public.fiscal_preparacao_vinculos WHERE emitente_id=1 LIMIT 1');
          if (links.rows.length) throw new FiscalPreparacaoError('O CNPJ não pode ser trocado enquanto houver produtos vinculados a este emitente.', 409, 'EMITENTE_COM_VINCULOS');
        }
        const result = await client.query('UPDATE public.fiscal_preparacao_emitente SET dados=$1::jsonb,versao=versao+1,atualizado_por=$2,atualizado_em=NOW() WHERE id=1 AND versao=$3 RETURNING id,dados,versao,atualizado_em', [JSON.stringify(valid.dados), autor, valid.versao]);
        if (!result.rows.length) conflito('O cadastro do emitente mudou. Recarregue a página.');
        saved = result.rows[0];
      }
      await registrarHistorico(client, 'emitente', saved.id, saved.versao, { dados: saved.dados, ambiente: '2', status: 'rascunho' }, autor);
      return emitente(saved);
    });
  }
  async function buscarProdutos(busca) {
    const valid = validarBusca(busca);
    // Não chama produto.service.listar(): essa função executa migrações de outro módulo.
    const escaped = valid.texto.replace(/[\\%_]/g, '\\$&');
    const { rows } = await pool.query('SELECT id,nome,item_legado FROM public.produtos WHERE ativo=TRUE AND (nome ILIKE $1 ESCAPE \'\\\' OR id=$2) ORDER BY nome,id LIMIT 30', [`%${escaped}%`, valid.id]);
    return rows.map(row => ({ id: row.id, nome: row.nome, itemLegado: row.item_legado ?? null }));
  }
  async function salvarVinculo(codigoExterno, input, ator) {
    await produtoNcm.criarEstrutura(pool);
    const valid = validarVinculo(codigoExterno, input), autor = atorValido(ator);
    return transacao(async client => {
      const { rows: [company] } = await client.query('SELECT id,dados,versao FROM public.fiscal_preparacao_emitente WHERE id=1 FOR UPDATE');
      if (!company) throw new FiscalPreparacaoError('Cadastre o emitente antes de vincular produtos.', 409, 'EMITENTE_AUSENTE');
      if (company.versao !== valid.emitenteVersao || company.dados.cnpj !== valid.emitenteCnpj) conflito('O emitente mudou desde a leitura do formulário. Recarregue os dados.');
      const { rows: [product] } = await client.query('SELECT id,nome,item_legado,ncm FROM public.produtos WHERE id=$1 AND ativo=TRUE FOR SHARE', [valid.produtoId]);
      if (!product) throw new FiscalPreparacaoError('O produto selecionado não existe ou está inativo.', 400, 'PRODUTO_INVALIDO');
      const { rows: [current] } = await client.query('SELECT id,versao FROM public.fiscal_preparacao_vinculos WHERE emitente_id=1 AND codigo_externo=$1 FOR UPDATE', [valid.codigoExterno]);
      let saved;
      if (!current) {
        if (valid.versao !== 0) conflito('O vínculo não existe mais. Recarregue a página.');
        const result = await client.query('INSERT INTO public.fiscal_preparacao_vinculos (emitente_id,emitente_cnpj,codigo_externo,produto_id,perfil,status,versao,criado_por,atualizado_por) VALUES (1,$1,$2,$3,$4::jsonb,\'pendente_revisao\',1,$5,$5) RETURNING id,versao,codigo_externo,produto_id,perfil',
          [valid.emitenteCnpj, valid.codigoExterno, valid.produtoId, JSON.stringify(valid.perfil), autor]);
        saved = result.rows[0];
      } else {
        if (current.versao !== valid.versao) conflito('Este vínculo mudou ou já existe. Recarregue os dados antes de salvar.');
        const result = await client.query('UPDATE public.fiscal_preparacao_vinculos SET produto_id=$1,perfil=$2::jsonb,versao=versao+1,atualizado_por=$3,atualizado_em=NOW() WHERE id=$4 AND versao=$5 RETURNING id,versao,codigo_externo,produto_id,perfil',
          [valid.produtoId, JSON.stringify(valid.perfil), autor, current.id, valid.versao]);
        if (!result.rows.length) conflito('O vínculo foi atualizado em outra sessão. Recarregue a página.');
        saved = result.rows[0];
      }
      await registrarHistorico(client, 'vinculo', saved.id, saved.versao, {
        emitenteId: 1, emitenteCnpj: valid.emitenteCnpj, codigoExterno: saved.codigo_externo,
        produtoId: saved.produto_id, perfil: saved.perfil, status: 'pendente_revisao',
      }, autor);
      return vinculo({ ...saved, produto_nome: product.nome, ncm_cadastro: product.ncm, item_legado: product.item_legado, produto_ativo: true });
    });
  }
  return { obterPreparacao, salvarEmitente, buscarProdutos, salvarVinculo };
}

module.exports = { criarServico };

