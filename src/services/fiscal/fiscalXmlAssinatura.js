'use strict';
const { SignedXml } = require('xml-crypto');

const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const DS = 'http://www.w3.org/2000/09/xmldsig#';
const INF = "/*[local-name()='NFe' and namespace-uri()='http://www.portalfiscal.inf.br/nfe']/*[local-name()='infNFe' and namespace-uri()='http://www.portalfiscal.inf.br/nfe']";

// O leiaute NF-e 4.00 exige RSA-SHA1 e SHA1 para XMLDSig. Não reutilizar
// estes algoritmos em outros protocolos (TLS, credenciais etc.).
function assinar(xml, key, certPem) {
  const assinatura = new SignedXml({ privateKey:key, publicCert:certPem,
    signatureAlgorithm:DS+'rsa-sha1', canonicalizationAlgorithm:C14N });
  assinatura.addReference({ xpath:INF, transforms:[DS+'enveloped-signature',C14N], digestAlgorithm:DS+'sha1' });
  assinatura.computeSignature(xml,{location:{reference:INF,action:'after'}});
  return assinatura.getSignedXml();
}
function verificar(xml, certPem) {
  // O certificado esperado é fornecido pelo chamador, sem confiar no KeyInfo.
  const signatures = xml.match(/<Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#">[\s\S]*?<\/Signature>/g);
  if (signatures?.length !== 1) return false;
  try {
    const verifier = new SignedXml({ publicCert:certPem, getCertFromKeyInfo:()=>null });
    verifier.loadSignature(signatures[0]);
    return verifier.checkSignature(xml) && verifier.getSignedReferences().length === 1;
  } catch { return false; }
}
module.exports = { assinar, verificar };
