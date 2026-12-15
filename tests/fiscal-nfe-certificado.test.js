'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { X509Certificate } = require('node:crypto');
const { criarServico, cnpjDoCertificado, URL_HOMOLOGACAO } = require('../src/services/fiscal/fiscalCertificado.service');
const CNPJ = '12345678000195'; // Fictício; não representa cliente.
const SENHA = 'senha-ficticia-teste';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'certificado-fiscal-'));
const arquivo = path.join(dir, 'ficticio.b64');
function criarFixture(nome, cnpj, cn = CNPJ, dupla = false) {
  const key = path.join(dir, nome + '.key'), cert = path.join(dir, nome + '.crt'), pfx = path.join(dir, nome + '.pfx');
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2',
    '-subj', '/CN=FICTICIO:' + cn, '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'keyUsage=digitalSignature'];
  if (cnpj) args.push('-addext', 'subjectAltName=otherName:2.16.76.1.3.3;UTF8:' + cnpj + (dupla ? ',otherName:2.16.76.1.3.3;UTF8:' + cnpj : ''));
  execFileSync('openssl', args, { stdio: 'ignore' });
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', key, '-in', cert, '-out', pfx, '-passout', 'pass:' + SENHA], { stdio: 'ignore' });
  return { certificado: new X509Certificate(fs.readFileSync(cert)), base64: fs.readFileSync(pfx).toString('base64') };
}
let fixture;
test.before(() => { fixture = criarFixture('principal', CNPJ); fs.writeFileSync(arquivo, fixture.base64); });
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
function svc(opts = {}) {
  return criarServico({ arquivo, obterSenha: () => SENHA,
    obterEmitente: async () => ({ cnpj: CNPJ, endereco: { uf: 'PB' } }), ...opts });
}
function bloqueado(p, codigo) {
  return assert.rejects(p, e => {
    assert.equal(e.codigo, codigo);
    assert.ok(!e.message.includes(SENHA));
    assert.ok(!e.message.includes('PRIVATE KEY'));
    return true;
  });
}
test('sem arquivo ou senha, não carrega nem consulta', async () => {
  const s = svc({ arquivo: path.join(dir, 'ausente'), obterSenha: () => undefined, enviar: async () => assert.fail() });
  assert.deepEqual(await s.configuracao(), { configurado: false, arquivoPresente: false, senhaPresente: false, ambiente: 'homologacao', emissaoHabilitada: false });
  await bloqueado(s.consultarSefaz(), 'CERTIFICADO_AUSENTE');
});
test('A1 fictício: verifica senha, chave, CNPJ ICP-Brasil, validade e assinatura local sem vazamento', async () => {
  const r = await svc().validar();
  assert.equal(r.configurado, true);
  assert.equal(r.cnpjConfere, true);
  assert.equal(r.senhaValida, true);
  assert.equal(r.assinaturaLocal, true);
  assert.equal(r.cadeiaRevogacaoVerificada, false);
  assert.equal(r.emissaoHabilitada, false);
  assert.equal(r.sefaz, null);
  assert.ok(r.diasParaVencer >= 0);
  const json = JSON.stringify(r);
  for (const segredo of [SENHA, fixture.base64, CNPJ, 'PRIVATE KEY']) assert.ok(!json.includes(segredo));
});
test('CNPJ precisa estar em otherName ICP-Brasil e ser único, não no CN', () => {
  assert.equal(cnpjDoCertificado(fixture.certificado), CNPJ);
  assert.equal(cnpjDoCertificado(criarFixture('cn', null).certificado), null);
  assert.equal(cnpjDoCertificado(criarFixture('duplo', CNPJ, CNPJ, true).certificado), null);
  assert.equal(cnpjDoCertificado(criarFixture('cn-diverge', '98765432000100', CNPJ).certificado), '98765432000100');
});
test('senha errada, arquivo adulterado e divergência de CNPJ falham fechados', async () => {
  await bloqueado(svc({ obterSenha: () => 'errada' }).validar(), 'PFX_INVALIDO');
  const ruim = path.join(dir, 'ruim'); fs.writeFileSync(ruim, '!!');
  await bloqueado(svc({ arquivo: ruim }).validar(), 'PFX_INVALIDO');
  await bloqueado(svc({ obterEmitente: async () => ({ cnpj: '98765432000100', endereco: { uf: 'PB' } }) }).consultarSefaz(), 'CNPJ_DIVERGENTE');
  await bloqueado(svc({ obterEmitente: async () => ({ cnpj: CNPJ, endereco: { uf: 'SP' } }) }).consultarSefaz(), 'EMITENTE_PENDENTE');
});
test('certificado vencido ou ainda não válido não consulta a SEFAZ', async () => {
  for (const instante of [new Date('2000-01-01'), new Date('2099-01-01')]) {
    await bloqueado(svc({ agora: () => instante, enviar: async () => assert.fail() }).consultarSefaz(), 'FORA_DA_VALIDADE');
  }
});
test('consulta simulada envia exclusivamente o serviço de status PB em homologação, sem NF-e', async () => {
  for (const cStat of ['107', '108', '109']) {
    let chamadas = 0;
    const r = await svc({ enviar: async req => {
      chamadas++;
      assert.equal(req.url, URL_HOMOLOGACAO);
      assert.match(req.xml, /<tpAmb>2<\/tpAmb><cUF>25<\/cUF><xServ>STATUS<\/xServ>/);
      assert.match(req.soapAction, /NFeStatusServico4\/nfeStatusServicoNF$/);
      assert.doesNotMatch(req.xml, /<NFe\b|<enviNFe\b|<infNFe\b/);
      assert.equal(req.password, SENHA);
      assert.ok(Buffer.isBuffer(req.pfx));
      return { statusCode: 200, xml: '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><retConsStatServ><tpAmb>2</tpAmb><cStat>' + cStat + '</cStat></retConsStatServ></soap:Body></soap:Envelope>' };
    } }).consultarSefaz();
    assert.equal(chamadas, 1);
    assert.equal(r.sefaz.cStat, cStat);
    assert.equal(r.sefaz.emOperacao, cStat === '107');
    assert.equal(r.emissaoHabilitada, false);
  }
});
test('erros de transporte não vazam senha ou conteúdo do PFX', async () => {
  await bloqueado(svc({ enviar: async () => { throw new Error(SENHA + fixture.base64); } }).consultarSefaz(), 'SEFAZ_INDISPONIVEL');
});
