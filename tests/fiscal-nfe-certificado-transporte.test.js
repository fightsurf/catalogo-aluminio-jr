'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { X509Certificate } = require('node:crypto');
const { FINGERPRINTS } = require('../src/services/fiscal/fiscalSefazTrust');
const { enviarStatus, URL_HOMOLOGACAO } = require('../src/services/fiscal/fiscalCertificado.service');
const req = {
  url: URL_HOMOLOGACAO,
  soapAction: 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4/nfeStatusServicoNF',
  xml: '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema"><soap:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4"><consStatServ versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>2</tpAmb><cUF>25</cUF><xServ>STATUS</xServ></consStatServ></nfeDadosMsg></soap:Body></soap:Envelope>',
  pfx: Buffer.from('ficticio'), password: 'ficticio',
};
const soap = (amb = '2', stat = '107') =>
  '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><retConsStatServ xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>' + amb + '</tpAmb><cStat>' + stat + '</cStat></retConsStatServ></soap:Body></soap:Envelope>';

test('transporte fixo não permite URL de produção, operação de emissão, nem tpAmb=1', async () => {
  for (const args of [{ url: 'https://nfe.svrs.rs.gov.br' }, { soapAction: 'NFeAutorizacao4' }, { xml: req.xml.replace('>2<', '>1<') }, { xml: req.xml + '<NFe/>' }]) {
    await assert.rejects(enviarStatus({ ...req, ...args }), { codigo: 'CONSULTA_BLOQUEADA' });
  }
});
test('transporte exige TLS válido, limita resposta e rejeita redirecionamento, XML inválido e ambiente incorreto', async t => {
  let codigo = 200, xml = soap(), opcoes;
  const spy = t.mock.method(https, 'request', (url, options, cb) => {
    assert.equal(url, URL_HOMOLOGACAO); opcoes = options;
    const request = new EventEmitter();
    request.destroy = () => {};
    request.end = () => {
      queueMicrotask(() => {
        const res = new EventEmitter();
        res.statusCode = codigo;
        res.destroy = () => {};
        cb(res);
        res.emit('data', Buffer.from(xml));
        res.emit('end');
      });
    };
    return request;
  });
  assert.equal((await enviarStatus(req)).statusCode, 200);
  assert.equal(opcoes.rejectUnauthorized, true);
  assert.equal(opcoes.allowPartialTrustChain, false);
  const fingerprints = opcoes.ca.map(pem => new X509Certificate(pem).fingerprint256.replace(/:/g, ''));
  assert.ok(FINGERPRINTS.every(f => fingerprints.includes(f)));
  assert.equal(opcoes.checkServerIdentity, undefined); // validação de hostname padrão do Node
  assert.equal(opcoes.minVersion, 'TLSv1.2');
  assert.equal(opcoes.agent, false);
  assert.equal(opcoes.method, 'POST');
  for (const [status, resposta, erroEsperado] of [
    [302, soap(), 'SEFAZ_HTTP'], [200, soap('1'), 'SEFAZ_RESPOSTA_INVALIDA'], [200, soap('2', 'xxx'), 'SEFAZ_RESPOSTA_INVALIDA'],
    [200, '<fake><tpAmb>2</tpAmb><cStat>107</cStat></fake>', 'SEFAZ_RESPOSTA_INVALIDA'],
    [200, soap().replace('<cStat>107</cStat>', '<cStat>107</cStat><cStat>108</cStat>'), 'SEFAZ_RESPOSTA_INVALIDA'],
    [200, 'X'.repeat(128 * 1024 + 1), 'SEFAZ_RESPOSTA_GRANDE'],
  ]) {
    codigo = status; xml = resposta;
    await assert.rejects(enviarStatus(req), { codigo: erroEsperado });
  }
  codigo = 200;
  xml = '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:n="http://www.portalfiscal.inf.br/nfe">' +
    '<soap:Body><wrapper><cStat>999</cStat><n:retConsStatServ><n:tpAmb>2</n:tpAmb><n:cStat>107</n:cStat>' +
    '</n:retConsStatServ></wrapper></soap:Body></soap:Envelope>';
  const projected = await enviarStatus(req);
  assert.match(projected.xml, /<cStat>107<\/cStat>/);
  assert.doesNotMatch(projected.xml, /999/);
  assert.equal(spy.mock.callCount(), 8);
});

test('classifica erros TLS e rede sem expor dados da exceção original', async t => {
  let failure;
  t.mock.method(https, 'request', () => {
    const request = new EventEmitter();
    request.destroy = () => {};
    request.end = () => queueMicrotask(() => request.emit('error', failure));
    return request;
  });
  for (const [code, expected] of [
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SEFAZ_TLS_CADEIA'],
    ['CERT_HAS_EXPIRED', 'SEFAZ_TLS_VIGENCIA'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'SEFAZ_TLS_NOME'],
    ['ERR_SSL_TLSV1_ALERT_UNKNOWN_CA', 'SEFAZ_TLS_CLIENTE'],
    ['ERR_OSSL_EVP_UNSUPPORTED', 'SEFAZ_TLS_PFX'],
    ['ENOTFOUND', 'SEFAZ_DNS'],
    ['ECONNRESET', 'SEFAZ_CONEXAO'],
    ['ETIMEDOUT', 'SEFAZ_TIMEOUT'],
    ['SEGREDO-INJETADO', 'SEFAZ_CONEXAO_DESCONHECIDA'],
  ]) {
    failure = Object.assign(Error('SENHA-EXEMPLO PFX-EXEMPLO'), { code });
    await assert.rejects(enviarStatus(req), e => {
      assert.equal(e.codigo, expected);
      assert.equal(e.status, 502);
      assert.doesNotMatch(e.message, /SENHA-EXEMPLO|PFX-EXEMPLO|SEGREDO-INJETADO/);
      return true;
    });
  }
});
test('erro síncrono ao carregar PFX no TLS é classificado sem expor segredo', async t => {
  t.mock.method(https, 'request', () => { throw Error('mac verify failure: segredo-ficticio'); });
  await assert.rejects(enviarStatus(req), e => {
    assert.equal(e.codigo, 'SEFAZ_TLS_PFX');
    assert.doesNotMatch(e.message, /segredo-ficticio/);
    return true;
  });
});
