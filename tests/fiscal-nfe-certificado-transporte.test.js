'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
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
  assert.equal(opcoes.minVersion, 'TLSv1.2');
  assert.equal(opcoes.agent, false);
  assert.equal(opcoes.method, 'POST');
  for (const [status, resposta] of [
    [302, soap()], [200, soap('1')], [200, soap('2', 'xxx')],
    [200, '<fake><tpAmb>2</tpAmb><cStat>107</cStat></fake>'],
    [200, soap().replace('<cStat>107</cStat>', '<cStat>107</cStat><cStat>108</cStat>')],
    [200, 'X'.repeat(128 * 1024 + 1)],
  ]) {
    codigo = status; xml = resposta;
    await assert.rejects(enviarStatus(req), { codigo: 'SEFAZ_INDISPONIVEL' });
  }
  assert.equal(spy.mock.callCount(), 7);
});
