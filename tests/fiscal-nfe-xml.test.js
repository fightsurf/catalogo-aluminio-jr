'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const {
  analisarNfeXml, NfeXmlError, MAX_XML_BYTES,
} = require('../src/services/fiscal/nfeXml.service');
const {
  criarXmlFicticio, chaveFicticia, NFE_NAMESPACE, CERTIFICATE_MARKER, SIGNATURE_MARKER,
} = require('./helpers/fiscalNfe.fixture');

const analisar = xml => analisarNfeXml(Buffer.from(xml, 'utf8'));
const divergencias = result => result.verificacoes.filter(item => item.resultado === 'diverge');

function rejeitar(xml) {
  const input = Buffer.isBuffer(xml) ? xml : Buffer.from(xml, 'utf8');
  assert.throws(() => analisarNfeXml(input), error => {
    assert.ok(error instanceof NfeXmlError, 'Rejeições devem usar o erro de domínio');
    assert.ok(error.code, 'O erro deve ter código estável para a API');
    assert.ok(error.status >= 400 && error.status < 500, 'Entrada inválida é erro do cliente');
    return true;
  });
}

test('extrai NF-e fictícia preservando códigos, zeros, precisão e caracteres XML', () => {
  const result = analisar(criarXmlFicticio());
  assert.equal(result.nota.chave, chaveFicticia());
  assert.equal(String(result.nota.numero), '42');
  assert.equal(String(result.nota.serie), '7');
  assert.equal(String(result.nota.modelo), '55');
  assert.equal(result.nota.versao, '4.00');
  assert.equal(result.nota.emissao, '2026-10-09T12:00:00-03:00');
  assert.equal(result.emitente.cnpj, '11111111111111');
  assert.equal(String(result.emitente.crt), '1');
  assert.equal(result.emitente.endereco.UF, 'SP');
  assert.equal(result.itens.length, 1);
  const item = result.itens[0];
  assert.equal(item.codigo, '000123');
  assert.equal(item.descricao, 'Produto fictício & exemplo <sem valor fiscal>');
  assert.equal(item.ncm, '00000000');
  assert.equal(item.cest, '0000000');
  assert.equal(item.cfop, '6101');
  assert.equal(item.origem, '0');
  assert.equal(item.csosn, '102');
  assert.equal(item.quantidade, '3.0000');
  assert.equal(item.valorUnitario, '0.1000000000');
  assert.equal(item.valorProdutos, '0.30');
  assert.equal(item.gtin, 'SEM GTIN');
  assert.equal(item.ipi.CST, '99');
  assert.equal(item.ipi.vIPI, '0.00');
  assert.equal(item.pis.CST, '49');
  assert.equal(item.pis.vPIS, '0');
  assert.equal(item.cofins.vCOFINS, '0');
  assert.equal(item.ibsCbs.CST, '000');
  assert.equal(item.ibsCbs.cClassTrib, '000001');
  assert.equal(item.ibsCbs.gIBSCBS.gIBSMun.pIBSMun, '0.00');
  assert.equal(result.totais.icms.vNF, '0.30');
  assert.equal(result.protocolo.codigo, '100');
  assert.equal(result.protocolo.autorizacaoInformada, true);
  assert.equal(result.resumo.itens, 1);
  assert.equal(divergencias(result).length, 0);
});

test('calcula hash e tamanho sobre os bytes originais, sem reserializar', () => {
  const buffer = Buffer.from('\uFEFF' + criarXmlFicticio().replace(/></g, '>\r\n<'), 'utf8');
  const before = Buffer.from(buffer);
  const result = analisarNfeXml(buffer);
  assert.equal(result.arquivo.sha256, createHash('sha256').update(buffer).digest('hex'));
  assert.equal(result.arquivo.tamanhoBytes, buffer.length);
  assert.deepEqual(buffer, before, 'O documento original não deve ser alterado');
});

test('informa limites sem afirmar validação criptográfica, fiscal ou consulta atual', () => {
  const result = analisar(criarXmlFicticio());
  assert.deepEqual(result.limites, {
    assinatura: 'nao_verificada', schema: 'nao_validado', sefaz: 'nao_consultada',
    tributacao: 'nao_validada', emissaoHabilitada: false,
  });
  for (const check of result.verificacoes) {
    assert.ok(['erro', 'atencao', 'info'].includes(check.nivel));
    assert.ok(['confere', 'diverge', 'nao_verificado'].includes(check.resultado));
  }
  assert.equal(result.resumo.divergencias, divergencias(result).length);
  assert.equal(result.resumo.verificacoesConferem,
    result.verificacoes.filter(item => item.resultado === 'confere').length);
});

test('não expõe XML bruto, certificado ou conteúdo da assinatura no relatório', () => {
  const result = JSON.stringify(analisar(criarXmlFicticio()));
  assert.ok(!result.includes(CERTIFICATE_MARKER));
  assert.ok(!result.includes(SIGNATURE_MARKER));
  assert.ok(!result.includes('RElHRVNUX0ZJQ1RJQ0lP'));
  assert.ok(!result.includes('<nfeProc'));
  assert.ok(!result.includes('<Signature'));
  assert.ok(!result.includes('X509Certificate'));
});

test('arredonda multiplicação decimal em centavos sem erro de ponto flutuante', () => {
  for (const item of [
    { qCom: '1.0000', vUnCom: '1.0050000000', vProd: '1.01', ibsCbs: false },
    { qCom: '3.0000', vUnCom: '0.3333333333', vProd: '1.00', ibsCbs: false },
    { qCom: '0.5000', vUnCom: '0.0500000000', vProd: '0.03', ibsCbs: false },
  ]) {
    const result = analisar(criarXmlFicticio({ itens: [item] }));
    assert.equal(divergencias(result).length, 0, JSON.stringify(divergencias(result)));
    assert.ok(result.resumo.verificacoesConferem > 0);
  }
});

test('soma vários itens e exclui indTot=0 do total de produtos', () => {
  const result = analisar(criarXmlFicticio({ itens: [
    {},
    { cProd: '000124', qCom: '2.0000', vUnCom: '0.20', vProd: '0.40', ibsCbs: false },
    { cProd: '000125', qCom: '1.0000', vUnCom: '49.99', vProd: '49.99', indTot: '0', ibsCbs: false },
  ] }));
  assert.equal(result.itens.length, 3);
  assert.equal(result.totais.icms.vProd, '0.70');
  assert.equal(result.totais.icms.vNF, '0.70');
  assert.equal(result.itens[2].produto.indTot, '0');
  assert.equal(divergencias(result).length, 0, JSON.stringify(divergencias(result)));
});

test('identifica diferença material no produto e no total declarado', () => {
  const productMismatch = analisar(criarXmlFicticio({ itens: [{ vProd: '0.90' }] }));
  assert.ok(divergencias(productMismatch).length > 0);
  const totalMismatch = analisar(criarXmlFicticio({ totais: { vProd: '9.00', vNF: '9.00' } }));
  assert.ok(divergencias(totalMismatch).length > 0);
});

test('não substitui campos numéricos ausentes por zero', () => {
  const result = analisar(criarXmlFicticio({ itens: [{ qCom: null, vProd: null, ibsCbs: false }] }));
  assert.equal(result.itens[0].quantidade == null, true);
  assert.equal(result.itens[0].valorProdutos == null, true);
  assert.ok(result.verificacoes.some(item => item.resultado === 'nao_verificado'));
});

test('confere IBS e CBS informados com percentuais e centavos', () => {
  const item = {
    qCom: '7.0000', vUnCom: '12.34', vProd: '86.38',
    ibsCbs: {
      CST: '000', cClassTrib: '000001', vBC: '86.38',
      pIBSUF: '0.10', vIBSUF: '0.09', pIBSMun: '0.00', vIBSMun: '0.00',
      vIBS: '0.09', pCBS: '0.90', vCBS: '0.78',
    },
  };
  const correct = analisar(criarXmlFicticio({ itens: [item] }));
  assert.equal(divergencias(correct).length, 0, JSON.stringify(divergencias(correct)));
  const wrong = analisar(criarXmlFicticio({ itens: [{
    ...item, ibsCbs: { ...item.ibsCbs, vCBS: '7.80' },
  }] }));
  assert.ok(divergencias(wrong).length > 0);
});

test('detecta dígito verificador da chave incorreto', () => {
  const key = chaveFicticia();
  const altered = key.slice(0, -1) + ((Number(key.at(-1)) + 1) % 10);
  const result = analisar(criarXmlFicticio({ chave: altered }));
  assert.ok(divergencias(result).length > 0);
});

test('detecta chave válida que diverge dos campos do cabeçalho', () => {
  const result = analisar(criarXmlFicticio({ numero: '43', chave: chaveFicticia({ numero: '42' }) }));
  assert.ok(divergencias(result).length > 0);
});

test('detecta chave e ambiente divergentes entre nota e protocolo', () => {
  const wrongKey = analisar(criarXmlFicticio({ protocolo: { chave: chaveFicticia({ numero: '99' }) } }));
  assert.ok(divergencias(wrongKey).length > 0);
  const wrongEnvironment = analisar(criarXmlFicticio({ protocolo: { ambiente: '2' } }));
  assert.ok(divergencias(wrongEnvironment).length > 0);
});

test('aceita raiz NFe sem protocolo sem afirmar autorização', () => {
  const result = analisar(criarXmlFicticio({ semProtocolo: true }));
  assert.equal(result.nota.chave, chaveFicticia());
  assert.equal(result.protocolo, null);
  assert.equal(result.limites.sefaz, 'nao_consultada');
  assert.equal(result.limites.emissaoHabilitada, false);
});

test('código de protocolo sem autorização não é apresentado como autorizado', () => {
  const result = analisar(criarXmlFicticio({ protocolo: { codigo: '110', motivo: 'Teste de código sem autorização' } }));
  assert.equal(result.protocolo.autorizacaoInformada, false);
});

test('rejeita modelo 65 porque o analisador é exclusivamente de NF-e modelo 55', () => {
  rejeitar(criarXmlFicticio({ modelo: '65' }));
});

test('rejeita namespace falso ou ausente no documento fiscal', () => {
  rejeitar(criarXmlFicticio().replace(`xmlns="${NFE_NAMESPACE}"`, 'xmlns="urn:documento-falso"'));
  rejeitar(criarXmlFicticio().replace(` xmlns="${NFE_NAMESPACE}"`, ''));
  rejeitar(criarXmlFicticio().replace('<NFe>', '<NFe xmlns="urn:documento-falso">'));
});

test('rejeita XML vazio, quebrado ou com mais de uma raiz', () => {
  rejeitar('');
  rejeitar(criarXmlFicticio().replace('</infNFe>', '</outraTag>'));
  rejeitar(criarXmlFicticio() + '<outraRaiz/>');
});

test('rejeita DOCTYPE e entidades externas ou internas', () => {
  const xml = criarXmlFicticio();
  const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
  rejeitar(xml.replace(declaration, declaration + '<!DOCTYPE nfeProc>'));
  rejeitar(xml.replace(declaration, declaration
    + '<!DOCTYPE nfeProc [<!ENTITY dado SYSTEM "file:///fiscal-test-inexistent">]>'));
  rejeitar(xml.replace(declaration, declaration
    + '<!DOCTYPE nfeProc [<!ENTITY dado "conteudo ficticio">]>').replace('EMITENTE FICTICIO', '&dado;'));
});

test('rejeita entrada acima de 5 MiB antes de interpretar XML', () => {
  assert.equal(MAX_XML_BYTES, 5 * 1024 * 1024);
  rejeitar(Buffer.alloc(MAX_XML_BYTES + 1, 0x20));
});

test('limita profundidade para impedir expansão excessiva da árvore', () => {
  const nested = '<extra>'.repeat(512) + 'x' + '</extra>'.repeat(512);
  rejeitar(criarXmlFicticio().replace('</ide>', nested + '</ide>'));
});

test('rejeita campos singulares duplicados em vez de escolher um silenciosamente', () => {
  rejeitar(criarXmlFicticio().replace('<nNF>42</nNF>', '<nNF>42</nNF><nNF>43</nNF>'));
  rejeitar(criarXmlFicticio().replace('<vNF>0.30</vNF>', '<vNF>0.30</vNF><vNF>9.00</vNF>'));
  rejeitar(criarXmlFicticio().replace('<vCBS>0.00</vCBS>', '<vCBS>0.00</vCBS><vCBS>9.00</vCBS>'));
  rejeitar(criarXmlFicticio().replace('</gIBSCBS>', '</gIBSCBS><gIBSCBS><vBC>9.00</vBC></gIBSCBS>'));
});

test('rejeita conteúdo misto nos grupos e índices de item fora do intervalo', () => {
  rejeitar(criarXmlFicticio().replace('<ide>', '<ide>texto solto'));
  rejeitar(criarXmlFicticio().replace('nItem="1"', 'nItem="0"'));
  rejeitar(criarXmlFicticio().replace('nItem="1"', 'nItem="991"'));
});

test('preserva o total RTC vItem no nível det sem aplicar regra histórica a ele', () => {
  const result = analisar(criarXmlFicticio().replace('</det>', '<vItem>0.31</vItem></det>'));
  assert.equal(result.itens[0].valorTotalRTC, '0.31');
  assert.ok(result.verificacoes.some(item => item.codigo === 'RTC_NOVOS_TOTAIS' && item.resultado === 'nao_verificado'));
});

test('não aponta falso erro de vNF em operação com PIS-ST fora da soma comum suportada', () => {
  const xml = criarXmlFicticio({ totais: { vNF: '1.30' } })
    .replace('</imposto>', '<PISST><vBC>10.00</vBC><pPIS>10.00</pPIS><vPIS>1.00</vPIS><indSomaPISST>1</indSomaPISST></PISST></imposto>');
  const result = analisar(xml);
  assert.equal(result.itens[0].pisSt.vPIS, '1.00');
  assert.ok(result.verificacoes.some(item => item.codigo === 'TOTAL_NOTA_ESPECIAL' && item.resultado === 'nao_verificado'));
  assert.equal(result.verificacoes.some(item => item.codigo === 'TOTAL_NOTA'), false);
});

test('marca composição de IBS com crédito presumido como cálculo específico', () => {
  const xml = criarXmlFicticio().replace('</gIBSCBS>', '<gIBSCredPres><cCredPres>01</cCredPres><pCredPres>1.00</pCredPres><vCredPres>0.01</vCredPres></gIBSCredPres></gIBSCBS>');
  const result = analisar(xml);
  assert.ok(result.verificacoes.some(item => item.codigo === 'IBS_COMPONENTES_ESPECIAL' && item.resultado === 'nao_verificado'));
  assert.equal(result.verificacoes.some(item => item.codigo === 'IBS_COMPONENTES'), false);
});
