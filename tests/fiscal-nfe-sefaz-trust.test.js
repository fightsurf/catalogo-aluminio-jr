'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const { cadeiaSefaz, validarCadeia, ARQUIVO_CA, FINGERPRINTS } = require('../src/services/fiscal/fiscalSefazTrust');
const bundle = fs.readFileSync(ARQUIVO_CA, 'utf8');

test('valida as cinco autoridades públicas oficiais e o encadeamento SERPRO v5 e v10', () => {
  const pems = validarCadeia(bundle);
  assert.deepEqual(pems.map(p => new X509Certificate(p).fingerprint256.replace(/:/g, '')), FINGERPRINTS);
  assert.ok(pems.every(p => new X509Certificate(p).ca));
  assert.doesNotMatch(bundle, /PRIVATE KEY/);
});

test('recusa troca, adulteração ou ausência de certificados da cadeia pública', () => {
  const pems = validarCadeia(bundle);
  assert.throws(() => validarCadeia(''));
  assert.throws(() => validarCadeia([pems[1], pems[0], ...pems.slice(2)].join('\n')));
  assert.throws(() => validarCadeia([...pems.slice(0, 4), pems[0]].join('\n')));
  assert.throws(() => validarCadeia(bundle + '\n-----BEGIN PRIVATE KEY-----\nFICTICIO\n-----END PRIVATE KEY-----'));
});

test('cria contexto TLS com raízes padrão e extras sem alterar a confiança global', () => {
  const obter = () => typeof tls.getCACertificates === 'function' ? tls.getCACertificates('default') : tls.rootCertificates;
  const antes = [...obter()];
  const envAntes = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  const ca = cadeiaSefaz();
  assert.ok(antes.every(pem => ca.includes(pem)));
  assert.equal(ca.length, antes.length + FINGERPRINTS.length);
  assert.ok(tls.createSecureContext({ ca, minVersion: 'TLSv1.2', allowPartialTrustChain: false }));
  assert.deepEqual(obter(), antes);
  assert.equal(process.env.NODE_TLS_REJECT_UNAUTHORIZED, envAntes);
});
