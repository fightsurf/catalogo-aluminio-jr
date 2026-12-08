'use strict';

// Dados inteiramente fictícios. Esta fixture não representa documento fiscal válido.
// O CNPJ repetido é um marcador de teste, nunca um cadastro a ser utilizado.
const NFE_NAMESPACE = 'http://www.portalfiscal.inf.br/nfe';
const CERTIFICATE_MARKER = 'Q0VSVElGSUNBRE9fRklDVElDSU9fTkFPX1VUSUxJWkFS';
const SIGNATURE_MARKER = 'QVNTTkFUVVJBX0ZJQ1RJQ0lBX05BT19VVElMSVpBUg==';

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function tag(name, value) {
  return value == null ? '' : `<${name}>${escapeXml(value)}</${name}>`;
}

function tags(values) {
  return Object.entries(values).map(([name, value]) => tag(name, value)).join('');
}

// Implementação independente do serviço, usada exclusivamente para montar a chave.
function chaveFicticia(options = {}) {
  const values = {
    uf: '35', anoMes: '2610', cnpj: '11111111111111', modelo: '55',
    serie: '7', numero: '42', emissao: '1', codigo: '12345678', ...options,
  };
  const prefix = values.uf + values.anoMes + values.cnpj + values.modelo
    + String(values.serie).padStart(3, '0') + String(values.numero).padStart(9, '0')
    + values.emissao + values.codigo;
  if (!/^\d{43}$/.test(prefix)) throw new Error('Prefixo fictício inválido');
  let sum = 0;
  for (let position = prefix.length - 1; position >= 0; position -= 1) {
    const weight = 2 + ((prefix.length - 1 - position) % 8);
    sum += Number(prefix[position]) * weight;
  }
  const remainder = sum % 11;
  return prefix + (remainder < 2 ? '0' : String(11 - remainder));
}

function itemFicticio(overrides = {}) {
  const item = {
    cProd: '000123', xProd: 'Produto fictício & exemplo <sem valor fiscal>',
    NCM: '00000000', CEST: '0000000', CFOP: '6101', cEAN: 'SEM GTIN',
    uCom: 'UN', qCom: '3.0000', vUnCom: '0.1000000000', vProd: '0.30',
    indTot: '1', orig: '0', CSOSN: '102', ...overrides,
  };
  if (!Object.hasOwn(overrides, 'qTrib')) item.qTrib = item.qCom;
  if (!Object.hasOwn(overrides, 'vUnTrib')) item.vUnTrib = item.vUnCom;
  if (!Object.hasOwn(overrides, 'ibsCbs')) {
    item.ibsCbs = {
      CST: '000', cClassTrib: '000001', vBC: item.vProd,
      pIBSUF: '0.10', vIBSUF: '0.00', pIBSMun: '0.00', vIBSMun: '0.00',
      vIBS: '0.00', pCBS: '0.90', vCBS: '0.00',
    };
  }
  return item;
}

function itemXml(source, index) {
  const item = itemFicticio(source);
  const product = tags({
    cProd: item.cProd, cEAN: item.cEAN, xProd: item.xProd, NCM: item.NCM,
    CEST: item.CEST, CFOP: item.CFOP, uCom: item.uCom, qCom: item.qCom,
    vUnCom: item.vUnCom, vProd: item.vProd, cEANTrib: item.cEAN,
    uTrib: item.uCom, qTrib: item.qTrib, vUnTrib: item.vUnTrib, indTot: item.indTot,
  });
  let ibs = '';
  if (item.ibsCbs) {
    const tax = item.ibsCbs;
    ibs = `<IBSCBS>${tags({ CST: tax.CST, cClassTrib: tax.cClassTrib })}<gIBSCBS>`
      + tag('vBC', tax.vBC)
      + `<gIBSUF>${tags({ pIBSUF: tax.pIBSUF, vIBSUF: tax.vIBSUF })}</gIBSUF>`
      + `<gIBSMun>${tags({ pIBSMun: tax.pIBSMun, vIBSMun: tax.vIBSMun })}</gIBSMun>`
      + tag('vIBS', tax.vIBS)
      + `<gCBS>${tags({ pCBS: tax.pCBS, vCBS: tax.vCBS })}</gCBS></gIBSCBS></IBSCBS>`;
  }
  return `<det nItem="${index + 1}"><prod>${product}</prod><imposto>`
    + `<ICMS><ICMSSN102>${tags({ orig: item.orig, CSOSN: item.CSOSN })}</ICMSSN102></ICMS>`
    + '<IPI><cEnq>999</cEnq><IPITrib><CST>99</CST><qUnid>0.0000</qUnid><vUnid>0.0000</vUnid><vIPI>0.00</vIPI></IPITrib></IPI>'
    + '<PIS><PISOutr><CST>49</CST><qBCProd>0.0000</qBCProd><vAliqProd>0.0000</vAliqProd><vPIS>0</vPIS></PISOutr></PIS>'
    + '<COFINS><COFINSOutr><CST>49</CST><qBCProd>0.0000</qBCProd><vAliqProd>0.0000</vAliqProd><vCOFINS>0</vCOFINS></COFINSOutr></COFINS>'
    + `${ibs}</imposto></det>`;
}

function centavos(value) {
  if (value == null) return 0n;
  const [integer, fraction = ''] = String(value).split('.');
  return BigInt(integer) * 100n + BigInt(fraction.padEnd(2, '0'));
}

function dinheiro(value) {
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

function criarXmlFicticio(options = {}) {
  const numero = options.numero || '42';
  const serie = options.serie || '7';
  const modelo = options.modelo || '55';
  const ambiente = options.ambiente || '1';
  const chave = options.chave || chaveFicticia({ numero, serie, modelo });
  const items = (options.itens || [{}]).map(itemFicticio);
  const sumProducts = items.filter(item => item.indTot !== '0')
    .reduce((sum, item) => sum + centavos(item.vProd), 0n);
  const totalValues = {
    vBC: '0.00', vICMS: '0.00', vICMSDeson: '0.00', vFCP: '0.00',
    vBCST: '0.00', vST: '0.00', vFCPST: '0.00', vFCPSTRet: '0.00',
    vProd: dinheiro(sumProducts), vFrete: '0.00', vSeg: '0.00', vDesc: '0.00',
    vII: '0.00', vIPI: '0.00', vIPIDevol: '0.00', vPIS: '0.00', vCOFINS: '0.00',
    vOutro: '0.00', vNF: dinheiro(sumProducts), ...options.totais,
  };
  const sumTax = name => dinheiro(items.reduce((sum, item) => sum + centavos(item.ibsCbs?.[name]), 0n));
  const ibsTotal = items.some(item => item.ibsCbs)
    ? `<IBSCBSTot>${tag('vBCIBSCBS', sumTax('vBC'))}<gIBS>`
      + `<gIBSUF><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib>${tag('vIBSUF', sumTax('vIBSUF'))}</gIBSUF>`
      + `<gIBSMun><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib>${tag('vIBSMun', sumTax('vIBSMun'))}</gIBSMun>`
      + `${tag('vIBS', sumTax('vIBS'))}<vCredPres>0.00</vCredPres><vCredPresCondSus>0.00</vCredPresCondSus></gIBS>`
      + `<gCBS><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib>${tag('vCBS', sumTax('vCBS'))}`
      + '<vCredPres>0.00</vCredPres><vCredPresCondSus>0.00</vCredPresCondSus></gCBS></IBSCBSTot>'
    : '';
  const ide = tags({
    cUF: '35', cNF: '12345678', natOp: 'OPERACAO FICTICIA PARA TESTE', mod: modelo,
    serie, nNF: numero, dhEmi: '2026-10-09T12:00:00-03:00', tpNF: '1', idDest: '2',
    cMunFG: '3550308', tpImp: '1', tpEmis: '1', cDV: chave.slice(-1), tpAmb: ambiente,
    finNFe: '1', indFinal: '0', indPres: '1', indIntermed: '0', procEmi: '0', verProc: 'TESTE',
  });
  const emit = '<CNPJ>11111111111111</CNPJ><xNome>EMITENTE FICTICIO</xNome>'
    + '<enderEmit><xLgr>RUA EXEMPLO</xLgr><nro>1</nro><xBairro>EXEMPLO</xBairro>'
    + '<cMun>3550308</cMun><xMun>São Paulo</xMun><UF>SP</UF><CEP>00000000</CEP>'
    + '<cPais>1058</cPais><xPais>Brasil</xPais></enderEmit><IE>000000000000</IE><CRT>1</CRT>';
  const dest = '<CNPJ>22222222222222</CNPJ><xNome>DESTINATARIO FICTICIO</xNome>'
    + '<enderDest><xLgr>RUA EXEMPLO</xLgr><nro>2</nro><xBairro>EXEMPLO</xBairro>'
    + '<cMun>3304557</cMun><xMun>Rio de Janeiro</xMun><UF>RJ</UF><CEP>00000000</CEP>'
    + '<cPais>1058</cPais><xPais>Brasil</xPais></enderDest><indIEDest>1</indIEDest><IE>00000000</IE>';
  const signature = options.assinatura === false ? ''
    : '<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><SignedInfo>'
      + `<Reference URI="#NFe${chave}"><DigestValue>RElHRVNUX0ZJQ1RJQ0lP</DigestValue></Reference>`
      + `</SignedInfo><SignatureValue>${SIGNATURE_MARKER}</SignatureValue><KeyInfo><X509Data>`
      + `<X509Certificate>${CERTIFICATE_MARKER}</X509Certificate></X509Data></KeyInfo></Signature>`;
  const nfe = `<NFe><infNFe versao="4.00" Id="NFe${chave}"><ide>${ide}</ide><emit>${emit}</emit>`
    + `<dest>${dest}</dest>${items.map(itemXml).join('')}<total><ICMSTot>${tags(totalValues)}</ICMSTot>${ibsTotal}</total>`
    + '<transp><modFrete>0</modFrete><vol><qVol>1</qVol><pesoL>1.000</pesoL><pesoB>1.000</pesoB></vol></transp>'
    + `<pag><detPag><indPag>1</indPag><tPag>14</tPag>${tag('vPag', options.pagamento ?? totalValues.vNF)}</detPag></pag>`
    + '<infAdic><infCpl>EXEMPLO FICTICIO SEM VALOR FISCAL</infCpl></infAdic></infNFe>'
    + `${signature}</NFe>`;
  if (options.semProtocolo) {
    return `<?xml version="1.0" encoding="UTF-8"?>${nfe.replace('<NFe>', `<NFe xmlns="${NFE_NAMESPACE}">`)}`;
  }
  const protocol = options.protocolo || {};
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NFE_NAMESPACE}" versao="4.00">`
    + nfe + `<protNFe versao="4.00"><infProt>${tags({
      tpAmb: protocol.ambiente ?? ambiente, verAplic: 'TESTE', chNFe: protocol.chave ?? chave,
      dhRecbto: '2026-10-09T12:00:05-03:00', nProt: '135260000000001',
      digVal: 'RElHRVNUX0ZJQ1RJQ0lP', cStat: protocol.codigo ?? '100',
      xMotivo: protocol.motivo ?? 'Autorizado o uso da NF-e (fixture fictícia)',
    })}</infProt></protNFe></nfeProc>`;
}

module.exports = {
  criarXmlFicticio, itemFicticio, chaveFicticia, NFE_NAMESPACE,
  CERTIFICATE_MARKER, SIGNATURE_MARKER,
};
