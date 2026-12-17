'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { FiscalPreparacaoError, validarEmitente } = require('./fiscalPreparacao.validator');
const { getMunicipiosDaUf } = require('@brasil-fiscal/nfe');
const SQL = fs.readFileSync(path.join(__dirname, '../../../db/sql/20261217_fiscal_clientes.sql'), 'utf8');
const UFS = 'AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' ');
const CAMPOS = {
  documento: ['CPF/CNPJ', 30], razaoSocial: ['Razão social / nome completo', 60], nomeFantasia: ['Nome fantasia', 60],
  indicadorIE: ['Indicador de IE', 1], ie: ['Inscrição estadual', 30], im: ['Inscrição municipal', 30],
  logradouro: ['Logradouro', 60], numero: ['Número', 60], complemento: ['Complemento', 60], bairro: ['Bairro', 60],
  cep: ['CEP', 12], municipio: ['Município', 60], uf: ['UF', 2], codigoMunicipio: ['Código IBGE', 7],
  emailNfe: ['E-mail para NF-e', 254],
};
const erro = (msg, status = 400, code = 'DADOS_INVALIDOS') => new FiscalPreparacaoError(msg, status, code);
const normalizarNome = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
function idCliente(valor) {
  const id = String(valor ?? '').trim();
  if (!/^\d{1,30}$/.test(id) || /^0+$/.test(id)) throw erro('Código do cliente inválido.');
  return id.replace(/^0+/, '');
}
function documento(val) {
  const v = val.replace(/[.\/\-\s]/g, '').toUpperCase();
  if (v.length !== 11) return validarEmitente({ versao: 0, dados: { cnpj: v } }).dados.cnpj;
  if (!/^\d{11}$/.test(v) || /^(\d)\1{10}$/.test(v)) throw erro('CPF inválido.');
  const dv = base => {
    const resto = [...base].reduce((sum, d, i) => sum + Number(d) * (base.length + 1 - i), 0) % 11;
    return resto < 2 ? '0' : String(11 - resto);
  };
  if (v.slice(9) !== dv(v.slice(0,9)) + dv(v.slice(0,10))) throw erro('Os dígitos verificadores do CPF não conferem.');
  return v;
}
function validarCampo(chave, value) {
  const [label, max] = CAMPOS[chave];
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw erro(label + ' inválido.');
  let v = value.trim();
  if (!v) return null;
  if (chave === 'documento') return documento(v);
  if (chave === 'uf') { v = v.toUpperCase(); if (!UFS.includes(v)) throw erro('UF inválida.'); }
  if (chave === 'indicadorIE' && !['1','2','9'].includes(v)) throw erro('Indicador de IE inválido.');
  if (chave === 'ie' || chave === 'cep') {
    v = v.replace(/[.\-\/\s]/g, '');
    if (!(chave === 'ie' ? /^\d{2,14}$/ : /^\d{8}$/).test(v)) throw erro(label + ' inválido.');
  }
  if (chave === 'codigoMunicipio' && !/^\d{7}$/.test(v)) throw erro('Código IBGE inválido.');
  if (chave === 'emailNfe' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw erro('E-mail inválido.');
  return v;
}
function validarDados(input, municipios = getMunicipiosDaUf) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !Object.hasOwn(CAMPOS,k))) throw erro('Dados fiscais inválidos.');
  const d = Object.fromEntries(Object.keys(CAMPOS).map(k => [k, validarCampo(k, input[k])]));
  if (['2','9'].includes(d.indicadorIE) && d.ie) throw erro('Remova a IE se o indicador for isento ou não contribuinte.');
  if (d.uf && d.municipio) {
    const matches = municipios(d.uf).filter(m => normalizarNome(m.nome) === normalizarNome(d.municipio));
    if (matches.length === 1) {
      const codigo = String(matches[0].codigo);
      if (!/^\d{7}$/.test(codigo)) throw erro('Código do município indisponível.');
      if (d.codigoMunicipio && d.codigoMunicipio !== codigo) throw erro('Município, UF e código IBGE não conferem.');
      d.codigoMunicipio = codigo; d.municipio = matches[0].nome;
    } else if (d.codigoMunicipio) throw erro('Município não encontrado para o código IBGE informado.');
  } else if (d.codigoMunicipio) throw erro('Informe município e UF para conferir o código IBGE.');
  return d;
}
function cadastro(row) {
  return row ? { favorecido: row.favorecido, dados: row.dados, versao: row.versao, atualizadoEm: row.atualizado_em } : null;
}
function criarServico({ pool, buscarCliente } = {}) {
  let ready;
  async function estrutura() {
    if (!ready) ready = (async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [67491030]);
        await client.query(SQL);
        await client.query('COMMIT');
      } catch(e) { try { await client.query('ROLLBACK'); } catch {} throw e; }
      finally { client.release(); }
    })().catch(e => { ready = null; throw e; });
    return ready;
  }
  async function obterCadastro(favorecido) {
    const id = idCliente(favorecido);
    await estrutura();
    return cadastro((await pool.query('SELECT favorecido,dados,versao,atualizado_em FROM public.fiscal_clientes WHERE favorecido=$1', [id])).rows[0]);
  }
  async function salvar(favorecido, entrada, autor) {
    const id = idCliente(favorecido);
    if (typeof autor !== 'string' || !autor.trim() || autor.length > 200) throw erro('Sessão administrativa obrigatória.', 401);
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada) || Object.keys(entrada).some(k => !['dados','versao'].includes(k)) || !Number.isInteger(entrada.versao) || entrada.versao < 0 || entrada.versao >= 2147483647) throw erro('Versão inválida. Recarregue o cadastro.');
    const dados = validarDados(entrada.dados);
    let cliente;
    try { cliente = await buscarCliente(id); } catch { throw erro('Não foi possível confirmar o cliente no legado.', 503, 'LEGADO_INDISPONIVEL'); }
    const codigo = cliente?.favorecido ?? cliente?.Favorecido ?? cliente?.FAVORECIDO;
    if (codigo == null || !/^\d+$/.test(String(codigo)) || idCliente(codigo) !== id) throw erro('Cliente não encontrado no legado.', 404);
    await estrutura();
    const args = [id, JSON.stringify(dados), autor];
    const result = entrada.versao === 0
      ? await pool.query('INSERT INTO public.fiscal_clientes (favorecido,dados,atualizado_por) VALUES ($1,$2::jsonb,$3) ON CONFLICT DO NOTHING RETURNING favorecido,dados,versao,atualizado_em', args)
      : await pool.query('UPDATE public.fiscal_clientes SET dados=$2::jsonb,atualizado_por=$3,atualizado_em=now(),versao=versao+1 WHERE favorecido=$1 AND versao=$4 RETURNING favorecido,dados,versao,atualizado_em', [...args, entrada.versao]);
    if (!result.rows.length) throw erro('O cadastro mudou em outra sessão. Recarregue antes de salvar.', 409, 'VERSAO_CONFLITANTE');
    return cadastro(result.rows[0]);
  }
  return { obterCadastro, salvar };
}
let padrao;
function obterPadrao() {
  if (!padrao) padrao = criarServico({
    pool: require('../../../db/connection'),
    buscarCliente: id => require('../legado/clientes/clientes.service').buscarCliente(id)
  });
  return padrao;
}
module.exports = { CAMPOS, idCliente, validarCampo, validarDados, criarServico, obterPadrao };
