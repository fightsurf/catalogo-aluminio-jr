'use strict';
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');

// Certificados PÚBLICOS, não o A1 do emitente. Obtidos do ZIP de cadeia vigente
// do ITI (08/12/2026) e conferidos pelo SHA-512 oficial. Ver docs/fiscal.
const ARQUIVO_CA = path.join(__dirname, 'certificados', 'svrs-icp-brasil.pem');
const FINGERPRINTS = Object.freeze([
  'CAA53FC6091C6951887C976E378F6EF89AA6377C55D97B6475422B71ED7E9B17', // raiz v5
  '35330581E9224B72CB340FA44B8F57DA79AC0A3C95160CBD4519ECC11BAB5C12', // SERPRO v4
  'A662265119E95E01B257A5AEFAC4B8E1C09725D8E59081B7785522F33B1A150F', // SERPRO Final SSL (v5)
  '6E0BFF069A26994C15DE2C4888CC54AF84882E5495B7FBF66BE9CCFFEC7489F6', // raiz v10
  '08FC942D5176E568ACBEF9C595F36A20DE6ACF9EA30C6F5FCEDD48216ED5B070', // SERPRO SSLv1 (v10)
]);

function validarCadeia(conteudo) {
  const pems = conteudo.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
  if (pems.length !== FINGERPRINTS.length || conteudo.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '').trim()) {
    throw new Error('Cadeia pública da SVRS inválida.');
  }
  const certs = pems.map(pem => new X509Certificate(pem));
  if (certs.some((cert, i) => !cert.ca || cert.fingerprint256.replace(/:/g, '') !== FINGERPRINTS[i])) {
    throw new Error('Integridade da cadeia pública da SVRS não confirmada.');
  }
  const [raiz5, serpro4, finalSsl, raiz10, serproSsl] = certs;
  if (!raiz5.checkIssued(raiz5) || !raiz5.verify(raiz5.publicKey) ||
      !serpro4.checkIssued(raiz5) || !serpro4.verify(raiz5.publicKey) ||
      !finalSsl.checkIssued(serpro4) || !finalSsl.verify(serpro4.publicKey) ||
      !raiz10.checkIssued(raiz10) || !raiz10.verify(raiz10.publicKey) ||
      !serproSsl.checkIssued(raiz10) || !serproSsl.verify(raiz10.publicKey)) {
    throw new Error('Assinaturas da cadeia pública da SVRS não confirmadas.');
  }
  return pems;
}

function cadeiaSefaz() {
  // Mantém a confiança padrão do Node e adiciona somente as duas cadeias
  // públicas SERPRO. Sem mudar NODE_EXTRA_CA_CERTS nem a configuração global.
  const adicionais = validarCadeia(fs.readFileSync(ARQUIVO_CA, 'utf8'));
  const padrao = typeof tls.getCACertificates === 'function' ? tls.getCACertificates('default') : tls.rootCertificates;
  return [...padrao, ...adicionais];
}

module.exports = { cadeiaSefaz, validarCadeia, ARQUIVO_CA, FINGERPRINTS };
