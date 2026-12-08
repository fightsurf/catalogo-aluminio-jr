'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  FiscalPreparacaoError, validarEmitente, validarVinculo, validarBusca,
} = require('../src/services/fiscal/fiscalPreparacao.validator');

// Bases inventadas para estes testes, sem consulta a cadastros ou XMLs de empresas.
function gerarCnpjFicticio(base) {
  const dv = (value, weights) => {
    const soma = [...value].reduce((total, char, index) => total + (char.charCodeAt(0) - 48) * weights[index], 0);
    const resto = soma % 11;
    return resto < 2 ? '0' : String(11 - resto);
  };
  const primeiro = dv(base, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return base + primeiro + dv(base + primeiro, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
}
const CNPJ = gerarCnpjFicticio('835602940003');
const CNPJ_ALFA = gerarCnpjFicticio('AB12CD34EF56');
const emitente = (dados = {}, versao = 0) => ({ versao, dados: { cnpj: CNPJ, ...dados } });
const vinculo = (perfil = {}, extras = {}) => ({
  versao: 0, emitenteVersao: 1, emitenteCnpj: CNPJ, produtoId: 17, perfil, ...extras,
});
const formatarCnpj = value => `${value.slice(0, 2)}.${value.slice(2, 5)}.${value.slice(5, 8)}/${value.slice(8, 12)}-${value.slice(12)}`;
function invalido(fn) {
  assert.throws(fn, error => error instanceof FiscalPreparacaoError
    && error.status === 400 && error.code === 'DADOS_INVALIDOS');
}

test('rascunho permite cadastro parcial com CNPJ válido e mantém campos pendentes', () => {
  const result = validarEmitente(emitente());
  assert.equal(result.versao, 0);
  assert.equal(result.dados.cnpj, CNPJ);
  assert.equal(result.dados.razaoSocial, null);
  assert.equal(result.dados.crt, null);
  assert.equal(result.dados.serieHomologacao, null);
  assert.equal(result.dados.regimeIbsCbs, 'nao_definido');
  assert.ok(Object.values(result.dados.endereco).every(value => value === null));
  assert.equal(result.ambiente, undefined);
  assert.equal(result.status, undefined);
  assert.equal(validarEmitente(emitente({ razaoSocial: '  Empresa fictícia de teste  ', endereco: { uf: 'pb' } })).dados.endereco.uf, 'PB');
});

test('salvar emitente exige CNPJ preenchido mesmo em rascunho', () => {
  for (const cnpj of [undefined, null, '', '   ']) invalido(() => validarEmitente(emitente({ cnpj })));
  invalido(() => validarEmitente({ versao: 0, dados: {} }));
});

test('CNPJ numérico e alfanumérico validam os dois dígitos e normalizam a máscara', () => {
  for (const cnpj of [CNPJ, formatarCnpj(CNPJ), CNPJ_ALFA, formatarCnpj(CNPJ_ALFA).toLowerCase()]) {
    const result = validarEmitente(emitente({ cnpj: ` ${cnpj} ` }));
    assert.equal(result.dados.cnpj, /[a-z]/i.test(cnpj) ? CNPJ_ALFA : CNPJ);
  }
  assert.equal(validarVinculo('000Ab-07', vinculo({}, { emitenteCnpj: formatarCnpj(CNPJ_ALFA) })).emitenteCnpj, CNPJ_ALFA);
});

test('CNPJ inválido, incompleto, repetido ou com DV alterado é recusado', () => {
  const dvAlterado = CNPJ.slice(0, -1) + String((Number(CNPJ.at(-1)) + 1) % 10);
  const alfaAlterado = CNPJ_ALFA.slice(0, -1) + String((Number(CNPJ_ALFA.at(-1)) + 1) % 10);
  for (const cnpj of [dvAlterado, alfaAlterado, '0'.repeat(14), '1'.repeat(14), CNPJ.slice(1), CNPJ + '0', 'AB12CD34EF56AA', CNPJ.replace('8', '@'), Number(CNPJ)]) {
    invalido(() => validarEmitente(emitente({ cnpj })));
  }
});

test('certificado, credenciais, ambiente e aprovação não entram em nenhum nível do emitente', () => {
  const campos = { certificado: 'conteudo-ficticio', senha: 'senha-ficticia', token: 'token-ficticio', ambiente: '1', status: 'aprovado', emissaoHabilitada: true, usuario: 'autor-injetado' };
  for (const [key, value] of Object.entries(campos)) {
    invalido(() => validarEmitente({ ...emitente(), [key]: value }));
    invalido(() => validarEmitente(emitente({ [key]: value })));
    invalido(() => validarEmitente(emitente({ endereco: { [key]: value } })));
  }
  invalido(() => validarEmitente(emitente({ dadosNaoReconhecidos: {} })));
  const poluido = JSON.parse(JSON.stringify(emitente()).replace('"dados":{', '"dados":{"__proto__":{"ambiente":"1"},'));
  invalido(() => validarEmitente(poluido));
  assert.equal({}.ambiente, undefined);
});

test('formatos de objeto e campos de texto não aceitam coerção ou estruturas inesperadas', () => {
  for (const value of [null, [], 'dados', 7, new Date(), Object.create({ dados: {} })]) invalido(() => validarEmitente(value));
  for (const dados of [null, [], 'dados', new Date()]) invalido(() => validarEmitente({ versao: 0, dados }));
  for (const endereco of [[], 'endereco', 42]) invalido(() => validarEmitente(emitente({ endereco })));
  for (const razaoSocial of [123, {}, 'x'.repeat(61), 'empresa\u0000teste', 'empresa\nteste']) invalido(() => validarEmitente(emitente({ razaoSocial })));
});

test('versões são explícitas e inteiras; criação usa zero e atualização preserva a versão recebida', () => {
  assert.equal(validarEmitente(emitente({}, 9)).versao, 9);
  assert.equal(validarEmitente(emitente({}, 2147483646)).versao, 2147483646);
  for (const versao of [undefined, null, '0', -1, 1.5, NaN, Infinity, 2147483647, Number.MAX_SAFE_INTEGER]) {
    invalido(() => validarEmitente({ ...emitente(), versao }));
    invalido(() => validarVinculo('00017', vinculo({}, { versao })));
  }
});

test('série, número e códigos mantêm zeros; regime e vigência não são inferidos', () => {
  const result = validarEmitente(emitente({
    ie: '001234567', crt: '1', serieHomologacao: '007', numeroInicialHomologacao: '000000042',
    vigenciaInicio: '2028-02-29', regimeIbsCbs: 'regular',
    endereco: { codigoMunicipio: '2500000', cep: '00012345' },
  }));
  assert.equal(result.dados.ie, '001234567');
  assert.equal(result.dados.serieHomologacao, '007');
  assert.equal(result.dados.numeroInicialHomologacao, '000000042');
  assert.equal(result.dados.endereco.cep, '00012345');
  assert.equal(result.dados.regimeIbsCbs, 'regular');
  assert.equal(result.dados.vigenciaInicio, '2028-02-29');
  for (const dados of [{ crt: '5' }, { regimeIbsCbs: 'aprovado' }, { vigenciaInicio: '2026-02-29' }, { vigenciaInicio: '2026-13-01' }, { serieHomologacao: '890' }, { serieHomologacao: 7 }, { numeroInicialHomologacao: '0' }, { endereco: { uf: 'ZZ' } }]) {
    invalido(() => validarEmitente(emitente(dados)));
  }
});

test('vínculo exige produto explícito e snapshot de CNPJ e versão do emitente', () => {
  const result = validarVinculo('00017', vinculo());
  assert.equal(result.emitenteCnpj, CNPJ);
  assert.equal(result.emitenteVersao, 1);
  assert.equal(result.produtoId, 17);
  assert.equal(result.versao, 0);
  assert.ok(Object.values(result.perfil).every(value => value === null));
  for (const emitenteCnpj of [undefined, null, '', CNPJ.slice(0, 12) + 'AA']) invalido(() => validarVinculo('00017', vinculo({}, { emitenteCnpj })));
  for (const emitenteVersao of [undefined, null, 0, -1, '1', 1.5]) invalido(() => validarVinculo('00017', vinculo({}, { emitenteVersao })));
  for (const produtoId of [undefined, null, 0, -1, '17', 1.5, 2147483648]) invalido(() => validarVinculo('00017', vinculo({}, { produtoId })));
});

test('código externo, códigos tributários e percentuais observados conservam seu texto exato', () => {
  const perfil = {
    ncm: '00123456', cest: '0001234', origem: '0', gtin: 'SEM GTIN',
    unidadeComercial: 'UN', unidadeTributavel: 'KG', cfopObservado: '5102', csosnObservado: '102',
    cstIcmsObservado: '00', cstIpiObservado: '01', cEnqIpiObservado: '001',
    cstPisObservado: '01', cstCofinsObservado: '01', cstIbsCbsObservado: '000', cClassTribObservada: '000001',
    pIBSUFObservada: '0.1000', pIBSMunObservada: '0.0000', pCBSObservada: '0.9000',
    crtObservado: '1', ufOrigemObservada: 'pb', ufDestinoObservado: 'EX',
    dataEmissaoObservada: '2026-12-08T10:20:30-03:00', fonteSha256: 'AB'.repeat(32),
  };
  const result = validarVinculo(' 000Ab/07 ', vinculo(perfil));
  assert.equal(result.codigoExterno, '000Ab/07');
  for (const key of ['ncm', 'cest', 'cstIcmsObservado', 'cEnqIpiObservado', 'cstIbsCbsObservado', 'cClassTribObservada', 'pIBSUFObservada', 'pIBSMunObservada', 'pCBSObservada']) {
    assert.equal(result.perfil[key], perfil[key], key);
  }
  assert.equal(result.perfil.ufOrigemObservada, 'PB');
  assert.equal(result.perfil.ufDestinoObservado, 'EX');
  assert.equal(result.perfil.fonteSha256, 'ab'.repeat(32));
  assert.equal(result.status, undefined);
});

test('vínculo não aceita campos adicionais nem elevação para produção ou aprovação', () => {
  for (const [key, value] of Object.entries({ certificado: 'ficticio', senha: 'ficticia', token: 'ficticio', ambiente: '1', status: 'aprovado', codigoExterno: 'outro', usuario: 'outro' })) {
    invalido(() => validarVinculo('00017', vinculo({}, { [key]: value })));
    invalido(() => validarVinculo('00017', vinculo({ [key]: value })));
  }
  for (const codigo of [null, '', ' ', 17, 'x'.repeat(61), 'produto\u0000teste']) invalido(() => validarVinculo(codigo, vinculo()));
  for (const perfil of [undefined, null, [], 'perfil']) invalido(() => validarVinculo('00017', vinculo({}, { perfil })));
});

test('percentuais não aceitam números binários, expoentes, vírgulas ou precisão acima de quatro casas', () => {
  for (const value of ['0', '0.0001', '100.0000']) assert.equal(validarVinculo('00017', vinculo({ pCBSObservada: value })).perfil.pCBSObservada, value);
  for (const pCBSObservada of [0.1, -1, '100.0001', '101', '-0.1', '0,1', '1e-3', '0.00001', 'NaN', Infinity]) {
    invalido(() => validarVinculo('00017', vinculo({ pCBSObservada })));
  }
  for (const perfil of [{ ncm: 12345678 }, { cstIcmsObservado: '0' }, { cClassTribObservada: '1' }, { cEnqIpiObservado: 1 }, { fonteSha256: 'nao-e-sha256' }]) {
    invalido(() => validarVinculo('00017', vinculo(perfil)));
  }
});

test('data observada não normaliza silenciosamente dias, horários ou fusos inválidos', () => {
  assert.equal(validarVinculo('00017', vinculo({ dataEmissaoObservada: '2028-02-29' })).perfil.dataEmissaoObservada, '2028-02-29');
  for (const dataEmissaoObservada of ['2026-02-29', '2026-12-08T24:00:00-03:00', '2026-12-08T10:20:30', '2026-12-08T10:20:30+14:01']) {
    invalido(() => validarVinculo('00017', vinculo({ dataEmissaoObservada })));
  }
});

test('busca limita o tamanho, aceita ID e não converte objetos de query em texto', () => {
  assert.deepEqual(validarBusca('  perfil fictício  '), { texto: 'perfil fictício', id: null });
  assert.deepEqual(validarBusca('0007'), { texto: '0007', id: 7 });
  assert.deepEqual(validarBusca('7'), { texto: '7', id: 7 });
  assert.equal(validarBusca('x'.repeat(80)).texto.length, 80);
  assert.equal(validarBusca('%_\\').texto, '%_\\');
  for (const busca of [undefined, null, '', ' ', 'a', 'x'.repeat(81), 'pe\nça', [], ['a', 'b'], { busca: 'produto' }, 17]) invalido(() => validarBusca(busca));
});
