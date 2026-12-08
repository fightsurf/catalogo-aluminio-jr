'use strict';

class FiscalPreparacaoError extends Error {
  constructor(message, status = 400, code = 'DADOS_INVALIDOS') {
    super(message);
    this.name = 'FiscalPreparacaoError';
    this.status = status;
    this.code = code;
  }
}

function falhar(message) { throw new FiscalPreparacaoError(message); }
function objeto(value, keys, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) falhar(`${field} deve ser um objeto.`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) falhar(`Há campo não permitido em ${field}.`);
  return value;
}
function texto(value, field, max, pattern = null) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') falhar(`${field} deve ser informado como texto.`);
  const clean = value.trim();
  if (!clean) return null;
  if (clean.length > max || /[\u0000-\u001f\u007f]/.test(clean) || (pattern && !pattern.test(clean))) {
    falhar(`${field} possui formato inválido.`);
  }
  return clean;
}
function versao(value, field = 'versao', min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value > 2147483646) falhar(`${field} deve ser uma versão inteira válida.`);
  return value;
}
function cnpj(value, required = false) {
  let clean = texto(value, 'CNPJ', 30);
  if (!clean) {
    if (required) falhar('Informe o CNPJ do emitente.');
    return null;
  }
  clean = clean.replace(/[.\/\-\s]/g, '').toUpperCase();
  if (!/^[A-Z0-9]{12}\d{2}$/.test(clean) || /^(\d)\1{13}$/.test(clean)) falhar('CNPJ inválido.');
  const digito = base => {
    let weight = 2, sum = 0;
    for (let i = base.length - 1; i >= 0; i--) {
      sum += (base.charCodeAt(i) - 48) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }
    const remainder = sum % 11;
    return remainder < 2 ? '0' : String(11 - remainder);
  };
  const first = digito(clean.slice(0, 12));
  if (clean.slice(12) !== first + digito(clean.slice(0, 12) + first)) falhar('Os dígitos verificadores do CNPJ não conferem.');
  return clean;
}
function data(value, field) {
  const clean = texto(value, field, 10, /^\d{4}-\d{2}-\d{2}$/);
  if (!clean) return null;
  const date = new Date(`${clean}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== clean) falhar(`${field} deve ser uma data válida.`);
  return clean;
}
function dataEmissao(value) {
  const clean = texto(value, 'Data de emissão observada', 35);
  if (!clean) return null;
  data(clean.slice(0, 10), 'Data de emissão observada');
  if (clean.length === 10) return clean;
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00)$/.test(clean)) {
    falhar('Data de emissão observada deve seguir o formato do XML.');
  }
  return clean;
}
const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
function uf(value, field = 'UF') {
  const clean = texto(value, field, 2)?.toUpperCase() || null;
  if (clean && !UFS.includes(clean)) falhar(`${field} inválida.`);
  return clean;
}
function enumOpcional(value, field, options) {
  const clean = texto(value, field, 30);
  if (clean && !options.includes(clean)) falhar(`${field} inválido.`);
  return clean;
}
function numeroTexto(value, field, digits, min, max) {
  const clean = texto(value, field, digits, /^\d+$/);
  if (clean && (Number(clean) < min || Number(clean) > max)) falhar(`${field} fora do intervalo permitido.`);
  return clean;
}
function percentual(value, field) {
  const clean = texto(value, field, 8, /^\d{1,3}(?:\.\d{1,4})?$/);
  if (clean && Number(clean) > 100) falhar(`${field} deve estar entre 0 e 100.`);
  return clean;
}

const EMITENTE_KEYS = ['cnpj', 'razaoSocial', 'nomeFantasia', 'ie', 'crt', 'endereco', 'serieHomologacao', 'numeroInicialHomologacao', 'regimeIbsCbs', 'vigenciaInicio'];
const ENDERECO_KEYS = ['logradouro', 'numero', 'complemento', 'bairro', 'codigoMunicipio', 'municipio', 'uf', 'cep'];
function validarEmitente(input) {
  objeto(input, ['versao', 'dados'], 'cadastro do emitente');
  const d = objeto(input.dados, EMITENTE_KEYS, 'dados do emitente');
  const e = d.endereco == null ? {} : objeto(d.endereco, ENDERECO_KEYS, 'endereço');
  return {
    versao: versao(input.versao),
    dados: {
      cnpj: cnpj(d.cnpj, true),
      razaoSocial: texto(d.razaoSocial, 'Razão social', 60),
      nomeFantasia: texto(d.nomeFantasia, 'Nome fantasia', 60),
      ie: texto(d.ie, 'Inscrição estadual', 20, /^(?:\d{1,14}|ISENTO)$/),
      crt: enumOpcional(d.crt, 'CRT', ['1', '2', '3', '4']),
      endereco: {
        logradouro: texto(e.logradouro, 'Logradouro', 60), numero: texto(e.numero, 'Número do endereço', 60),
        complemento: texto(e.complemento, 'Complemento', 60), bairro: texto(e.bairro, 'Bairro', 60),
        codigoMunicipio: texto(e.codigoMunicipio, 'Código IBGE do município', 7, /^\d{7}$/),
        municipio: texto(e.municipio, 'Município', 60), uf: uf(e.uf),
        cep: texto(e.cep, 'CEP', 8, /^\d{8}$/),
      },
      serieHomologacao: numeroTexto(d.serieHomologacao, 'Série de homologação', 3, 0, 889),
      numeroInicialHomologacao: numeroTexto(d.numeroInicialHomologacao, 'Número inicial de homologação', 9, 1, 999999999),
      regimeIbsCbs: enumOpcional(d.regimeIbsCbs, 'Regime de IBS/CBS', ['nao_definido', 'simples', 'regular']) || 'nao_definido',
      vigenciaInicio: data(d.vigenciaInicio, 'Início de vigência'),
    },
  };
}

const PERFIL_KEYS = ['descricaoXml', 'ncm', 'cest', 'origem', 'unidadeComercial', 'unidadeTributavel', 'gtin', 'cfopObservado', 'csosnObservado', 'cstIcmsObservado', 'cstIpiObservado', 'cEnqIpiObservado', 'cstPisObservado', 'cstCofinsObservado', 'cstIbsCbsObservado', 'cClassTribObservada', 'pIBSUFObservada', 'pIBSMunObservada', 'pCBSObservada', 'crtObservado', 'ufOrigemObservada', 'ufDestinoObservado', 'dataEmissaoObservada', 'fonteSha256'];
function validarVinculo(codigoExterno, input) {
  const codigo = texto(codigoExterno, 'Código externo', 60);
  if (!codigo) falhar('Informe o código do produto no XML.');
  objeto(input, ['versao', 'emitenteVersao', 'emitenteCnpj', 'produtoId', 'perfil'], 'vínculo do produto');
  const p = objeto(input.perfil, PERFIL_KEYS, 'perfil observado');
  const produtoId = input.produtoId;
  if (!Number.isSafeInteger(produtoId) || produtoId < 1 || produtoId > 2147483647) falhar('Selecione um produto válido do cadastro.');
  const perfil = {
    descricaoXml: texto(p.descricaoXml, 'Descrição no XML', 120),
    ncm: texto(p.ncm, 'NCM', 8, /^(?:\d{8}|00)$/), cest: texto(p.cest, 'CEST', 7, /^\d{7}$/),
    origem: enumOpcional(p.origem, 'Origem', ['0', '1', '2', '3', '4', '5', '6', '7', '8']),
    unidadeComercial: texto(p.unidadeComercial, 'Unidade comercial', 6),
    unidadeTributavel: texto(p.unidadeTributavel, 'Unidade tributável', 6),
    gtin: texto(p.gtin, 'GTIN', 14, /^(?:SEM GTIN|\d{8}|\d{12,14})$/),
    cfopObservado: texto(p.cfopObservado, 'CFOP observado', 4, /^[123567]\d{3}$/),
    csosnObservado: texto(p.csosnObservado, 'CSOSN observado', 3, /^\d{3}$/),
    cstIcmsObservado: texto(p.cstIcmsObservado, 'CST ICMS observado', 2, /^\d{2}$/),
    cstIpiObservado: texto(p.cstIpiObservado, 'CST IPI observado', 2, /^\d{2}$/),
    cEnqIpiObservado: texto(p.cEnqIpiObservado, 'Enquadramento IPI observado', 3, /^\d{3}$/),
    cstPisObservado: texto(p.cstPisObservado, 'CST PIS observado', 2, /^\d{2}$/),
    cstCofinsObservado: texto(p.cstCofinsObservado, 'CST COFINS observado', 2, /^\d{2}$/),
    cstIbsCbsObservado: texto(p.cstIbsCbsObservado, 'CST IBS/CBS observado', 3, /^\d{3}$/),
    cClassTribObservada: texto(p.cClassTribObservada, 'Classificação tributária observada', 6, /^\d{6}$/),
    pIBSUFObservada: percentual(p.pIBSUFObservada, 'Percentual IBS estadual observado'),
    pIBSMunObservada: percentual(p.pIBSMunObservada, 'Percentual IBS municipal observado'),
    pCBSObservada: percentual(p.pCBSObservada, 'Percentual CBS observado'),
    crtObservado: enumOpcional(p.crtObservado, 'CRT observado', ['1', '2', '3', '4']),
    ufOrigemObservada: uf(p.ufOrigemObservada, 'UF de origem observada'),
    ufDestinoObservado: p.ufDestinoObservado === 'EX' ? 'EX' : uf(p.ufDestinoObservado, 'UF de destino observada'),
    dataEmissaoObservada: dataEmissao(p.dataEmissaoObservada),
    fonteSha256: texto(p.fonteSha256, 'Identificador SHA-256 da fonte', 64, /^[a-fA-F0-9]{64}$/)?.toLowerCase() || null,
  };
  return { codigoExterno: codigo, versao: versao(input.versao), emitenteVersao: versao(input.emitenteVersao, 'emitenteVersao', 1),
    emitenteCnpj: cnpj(input.emitenteCnpj, true), produtoId, perfil };
}

function validarBusca(value) {
  const clean = texto(value, 'Busca de produtos', 80);
  if (!clean || (clean.length < 2 && !/^\d+$/.test(clean))) falhar('Informe ao menos dois caracteres ou o ID do produto.');
  const id = /^\d+$/.test(clean) && Number(clean) > 0 && Number(clean) <= 2147483647 ? Number(clean) : null;
  return { texto: clean, id };
}

module.exports = { FiscalPreparacaoError, validarEmitente, validarVinculo, validarBusca };
