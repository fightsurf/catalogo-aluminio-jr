'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, dirname } = require('node:path');
const { DefaultXmlBuilder, DefaultXmlSigner, A1CertificateProvider,
  verificarAssinatura, UF_AUTORIZADOR, getSefazUrl } = require('@brasil-fiscal/nfe');
const { criarNotaFicticia } = require('./fixture');

const schema = join(dirname(require.resolve('@brasil-fiscal/nfe')), '..', 'schemas', 'nfe_v4.00.xsd');
const criarXml = opcoes => new DefaultXmlBuilder().build(criarNotaFicticia(opcoes));

function campo(xml, nome) {
  const match = xml.match(new RegExp('<' + nome + '>([^<]*)</' + nome + '>'));
  assert.ok(match, 'Campo ausente: ' + nome);
  return match[1];
}

// Caminho principal: xmllint. Alternativa local: libxml2 através de Python/lxml.
// Sem ferramenta XSD o teste falha; não há aprovação silenciosa.
function validarXsd(xml) {
  const probe = spawnSync('xmllint', ['--version'], { stdio: 'ignore' });
  if (probe.error?.code === 'ENOENT') {
    return execFileSync('python3', ['-c', [
      'import sys',
      'from lxml import etree',
      'p = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)',
      'schema = etree.XMLSchema(etree.parse(sys.argv[1], p))',
      'schema.assertValid(etree.fromstring(sys.stdin.buffer.read(), p))',
    ].join('\n'), schema], { input: xml, stdio: ['pipe', 'pipe', 'pipe'] });
  }
  if (probe.error) throw probe.error;
  return execFileSync('xmllint', ['--nonet', '--noout', '--schema', schema, '-'],
    { input: xml, stdio: ['pipe', 'pipe', 'pipe'] });
}

async function assinarNotaFicticia(xml) {
  const dir = mkdtempSync(join(tmpdir(), 'nfe-lab-'));
  const senha = 'apenas-certificado-ficticio';
  try {
    const key = join(dir, 'ficticio.key');
    const cert = join(dir, 'ficticio.crt');
    const pfx = join(dir, 'ficticio.pfx');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
      '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=TESTE SEM VALOR FISCAL'],
    { stdio: 'ignore' });
    execFileSync('openssl', ['pkcs12', '-export', '-inkey', key, '-in', cert,
      '-out', pfx, '-passout', 'pass:' + senha], { stdio: 'ignore' });
    const certificado = await new A1CertificateProvider(readFileSync(pfx), senha).load();
    return new DefaultXmlSigner().sign(xml, certificado);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('usa modelo 55, homologação, PB e operação interestadual', () => {
  const xml = criarXml();
  for (const [nome, valor] of Object.entries({
    mod: '55', tpAmb: '2', cUF: '25', idDest: '2', CRT: '1', CFOP: '6101',
    NCM: '76151000', CSOSN: '102', cEAN: 'SEM GTIN', indIntermed: '0',
  })) assert.equal(campo(xml, nome), valor);
});

test('calcula totais do item, IBS/CBS e pagamento sem arredondamento divergente', () => {
  const xml = criarXml();
  for (const [nome, valor] of Object.entries({
    vProd: '150.00', vNF: '150.00', vPag: '150.00',
    vIBS: '0.15', vCBS: '1.35', vBCIBSCBS: '150.00',
  })) assert.equal(campo(xml, nome), valor);
});

test('permite omitir IBS/CBS até conclusão da revisão fiscal', () => {
  const xml = criarXml({ comIbsCbs: false });
  assert.doesNotMatch(xml, /<IBSCBS(?:Tot)?>/);
  assert.equal(campo(xml, 'vNF'), '150.00');
});

test('chave de acesso tem 44 dígitos, UF/modelo e DV corretos', () => {
  const xml = criarXml();
  const chave = xml.match(/Id="NFe(\d{44})"/)?.[1];
  assert.ok(chave);
  assert.equal(chave.slice(0, 2), '25');
  assert.equal(chave.slice(20, 22), '55');
  let soma = 0;
  for (let i = 0; i < 43; i++) soma += Number(chave[42-i]) * (2 + i % 8);
  const dv = soma % 11 < 2 ? 0 : 11 - soma % 11;
  assert.equal(chave[43], String(dv));
  assert.equal(campo(xml, 'cDV'), String(dv));
});

test('rejeita entradas fictícias inválidas', () => {
  assert.throws(() => criarXml({ quantidade: 0 }));
  assert.throws(() => criarXml({ unitarioCentavos: -1 }));
  assert.throws(() => criarXml({ quantidade: 1.5 }));
});

test('roteamento da Paraíba para homologação da SVRS (sem conexão)', () => {
  assert.equal(UF_AUTORIZADOR.PB, 'SVRS');
  const url = getSefazUrl('PB', 'homologacao', 'NFeAutorizacao');
  assert.equal(new URL(url).hostname, 'nfe-homologacao.svrs.rs.gov.br');
});

test('assina A1 fictício, verifica assinatura, valida XSD e detecta adulteração', async () => {
  const xml = await assinarNotaFicticia(criarXml());
  assert.match(xml, /<Signature\b/);
  assert.equal(verificarAssinatura(xml).valida, true);
  validarXsd(xml);
  const adulterado = xml.replace('<vProd>150.00</vProd>', '<vProd>151.00</vProd>');
  assert.equal(verificarAssinatura(adulterado).valida, false);
  assert.throws(() => validarXsd(xml.replace('<NCM>76151000</NCM>', '<NCM>INVALIDO</NCM>')));
});

test('XML assinado sem IBS/CBS passa no XSD da biblioteca', async () => {
  const xml = await assinarNotaFicticia(criarXml({ comIbsCbs: false }));
  validarXsd(xml);
});
