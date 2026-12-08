'use strict';

const crypto = require('node:crypto');
const { TextDecoder } = require('node:util');
const sax = require('sax');

const MAX_XML_BYTES = 5 * 1024 * 1024;
const NFE_NS = 'http://www.portalfiscal.inf.br/nfe';
const DS_NS = 'http://www.w3.org/2000/09/xmldsig#';
const REPEATED_GROUPS = new Set(['DI', 'adi', 'detExport', 'rastro', 'med', 'arma', 'obsCont', 'obsFisco', 'procRef', 'vol', 'lacres', 'reboque', 'dup', 'detPag', 'forDia', 'deduc']);
const XML_CHARS = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const FONTES = Object.freeze({
  leiaute: 'https://moc.sped.fazenda.pr.gov.br/NFe_NFCe/Leiaute.html',
  simples2026: 'https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html',
  autorizacao: 'https://www.confaz.fazenda.gov.br/legislacao/ajustes/2005/AJ007_05',
});

class NfeXmlError extends Error {
  constructor(message, code = 'XML_INVALIDO', status = 400) {
    super(message);
    this.name = 'NfeXmlError';
    this.code = code;
    this.status = status;
  }
}

function invalid(message, code) { throw new NfeXmlError(message, code); }

// Somente leitura: nunca serializar este DOM para substituir o arquivo fiscal.
// O hash é calculado sobre os bytes originais, antes de qualquer interpretação.
function parseXml(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) invalid('Envie um arquivo XML da NF-e.', 'ARQUIVO_VAZIO');
  if (buffer.length > MAX_XML_BYTES) throw new NfeXmlError('O XML deve ter no máximo 5 MB.', 'ARQUIVO_GRANDE', 413);
  let xml;
  try { xml = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { invalid('O XML deve estar codificado em UTF-8.', 'CODIFICACAO_INVALIDA'); }
  if (XML_CHARS.test(xml)) invalid('O XML contém caracteres não permitidos.', 'CARACTERE_INVALIDO');
  const declaration = xml.match(/^\s*<\?xml\s+([^?]*)\?>/i);
  const encoding = declaration?.[1].match(/encoding\s*=\s*['"]([^'"]+)['"]/i)?.[1];
  if (encoding && !/^utf-8$/i.test(encoding)) invalid('O XML deve declarar codificação UTF-8.', 'CODIFICACAO_INVALIDA');

  const parser = sax.parser(true, { xmlns: true, strictEntities: true, trim: false, normalize: false });
  const stack = [];
  let root = null;
  let count = 0;
  let attributes = new Set();
  parser.onerror = () => invalid('O XML está malformado. Exporte novamente o arquivo no emissor.', 'XML_MALFORMADO');
  parser.ondoctype = parser.onsgmldeclaration = () => invalid('Declarações DTD e entidades externas não são aceitas.', 'XML_DTD_PROIBIDO');
  parser.onopentagstart = () => { attributes = new Set(); };
  parser.onattribute = attr => {
    const key = `${attr.uri || ''}|${attr.local || attr.name}`;
    if (attributes.has(key)) invalid('O XML contém atributos duplicados.', 'XML_AMBIGUO');
    attributes.add(key);
    if (XML_CHARS.test(attr.value)) invalid('O XML contém caracteres não permitidos.', 'CARACTERE_INVALIDO');
  };
  parser.onopentag = tag => {
    if (++count > 50000 || stack.length >= 64) invalid('O XML excede os limites de estrutura permitidos.', 'XML_COMPLEXO');
    if (tag.uri !== NFE_NS && tag.uri !== DS_NS) invalid('O arquivo possui um namespace incompatível com NF-e.', 'NAMESPACE_INVALIDO');
    const parent = stack[stack.length - 1];
    if (tag.uri === DS_NS && !((tag.local === 'Signature' && parent?.local === 'NFe') || parent?.uri === DS_NS)) {
      invalid('O bloco de assinatura está fora da estrutura esperada.', 'XML_AMBIGUO');
    }
    if (parent?.uri === DS_NS && tag.uri !== DS_NS) invalid('O bloco de assinatura contém estrutura incompatível.', 'XML_AMBIGUO');
    const node = { local: tag.local, uri: tag.uri, attrs: Object.create(null), children: [], text: '' };
    for (const attr of Object.values(tag.attributes)) {
      if (!attr.prefix) node.attrs[attr.local] = attr.value;
    }
    if (parent) parent.children.push(node);
    else if (root) invalid('Envie apenas uma NF-e por arquivo.', 'MULTIPLAS_NOTAS');
    else root = node;
    stack.push(node);
  };
  const onText = value => {
    if (XML_CHARS.test(value)) invalid('O XML contém caracteres não permitidos.', 'CARACTERE_INVALIDO');
    if (stack.length) stack[stack.length - 1].text += value;
    else if (value.trim()) invalid('Há conteúdo fora da raiz do XML.', 'XML_MALFORMADO');
  };
  parser.ontext = parser.oncdata = onText;
  parser.onclosetag = () => {
    const node = stack.pop();
    if (node?.children.length && node.text.trim()) invalid('O XML contém texto inesperado entre campos estruturados.', 'XML_AMBIGUO');
  };
  try { parser.write(xml).close(); }
  catch (error) {
    if (error instanceof NfeXmlError) throw error;
    invalid('Não foi possível interpretar a estrutura do XML.', 'XML_MALFORMADO');
  }
  if (!root || stack.length || root.uri !== NFE_NS || !['nfeProc', 'NFe'].includes(root.local)) {
    invalid('Envie um XML NFe ou nfeProc do modelo 55.', 'TIPO_DOCUMENTO_INVALIDO');
  }
  return root;
}

function children(node, name, ns = NFE_NS) {
  return node?.children.filter(child => child.local === name && child.uri === ns) || [];
}
function one(node, name, required = false, ns = NFE_NS) {
  const found = children(node, name, ns);
  if (found.length > 1) invalid(`O campo ${name} está duplicado.`, 'XML_AMBIGUO');
  if (!found.length && required) invalid(`O XML não contém o campo ${name}.`, 'CAMPO_OBRIGATORIO');
  return found[0] || null;
}
function scalar(node, name, required = false) {
  const child = one(node, name, required);
  if (child?.children.length) invalid(`O campo ${name} deve conter somente texto.`, 'XML_AMBIGUO');
  const value = child ? child.text.trim() : null;
  if (required && !value) invalid(`O campo ${name} está vazio.`, 'CAMPO_OBRIGATORIO');
  return value;
}
function object(node) {
  if (!node) return null;
  if (!node.children.length) return node.text.trim();
  if (node.text.trim()) invalid(`O grupo ${node.local} contém texto inesperado.`, 'XML_AMBIGUO');
  const result = Object.create(null);
  for (const child of node.children) {
    if (child.uri !== NFE_NS) continue;
    const value = object(child);
    if (Object.hasOwn(result, child.local)) {
      if (!child.children.length || !REPEATED_GROUPS.has(child.local)) {
        invalid(`O campo ${child.local} está duplicado ou sua repetição não é suportada.`, 'XML_AMBIGUO');
      }
      if (!Array.isArray(result[child.local])) result[child.local] = [result[child.local]];
      result[child.local].push(value);
    } else result[child.local] = value;
  }
  return result;
}
function taxGroup(imposto, name) {
  const node = one(imposto, name);
  if (!node) return null;
  const groups = node.children.filter(child => child.uri === NFE_NS && child.children.length);
  if (groups.length !== 1) invalid(`O grupo ${name} não contém uma única modalidade tributária.`, 'XML_AMBIGUO');
  const group = groups[0];
  const values = object(group);
  for (const value of Object.values(values)) {
    if (Array.isArray(value)) invalid(`O grupo ${name} contém campos duplicados.`, 'XML_AMBIGUO');
  }
  return { tipo: group.local, ...values, ...(name === 'IPI' ? { cEnq: scalar(node, 'cEnq') } : {}) };
}
function party(node, emit) {
  return {
    cnpj: scalar(node, 'CNPJ'), cpf: scalar(node, 'CPF'), nome: scalar(node, 'xNome'),
    ie: scalar(node, 'IE'), ...(emit ? { crt: scalar(node, 'CRT'), nomeFantasia: scalar(node, 'xFant') }
      : { indicadorIE: scalar(node, 'indIEDest'), idEstrangeiro: scalar(node, 'idEstrangeiro') }),
    endereco: object(one(node, emit ? 'enderEmit' : 'enderDest')),
  };
}

// Frações decimais com BigInt: sem ponto flutuante para cálculos fiscais.
function decimal(value, maxScale = 10) {
  if (typeof value !== 'string' || !/^\d{1,20}(?:\.\d{1,10})?$/.test(value)) return null;
  const [integer, fraction = ''] = value.split('.');
  if (fraction.length > maxScale) return null;
  return { n: BigInt(integer + fraction), d: 10n ** BigInt(fraction.length) };
}
function rounded(n, d) { return (n * 2n + d) / (2n * d); }
function cents(value) { const x = decimal(value, 2); return x ? x.n * 100n / x.d : null; }
function productCents(a, b, percentage = false) {
  const x = decimal(a), y = decimal(b);
  return x && y ? rounded(x.n * y.n * 100n, x.d * y.d * (percentage ? 100n : 1n)) : null;
}
function money(value) {
  const sign = value < 0n ? '-' : '';
  const n = value < 0n ? -value : value;
  return `${sign}${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
}
function at(obj, path) { return path.split('.').reduce((value, key) => value?.[key], obj); }
function digit(key43) {
  let sum = 0, weight = 2;
  for (let i = 42; i >= 0; i--) { sum += Number(key43[i]) * weight; weight = weight === 9 ? 2 : weight + 1; }
  const dv = 11 - sum % 11;
  return String(dv >= 10 ? 0 : dv);
}

function analisarNfeXml(buffer) {
  const root = parseXml(buffer);
  const nfe = root.local === 'NFe' ? root : one(root, 'NFe', true);
  const inf = one(nfe, 'infNFe', true);
  const ide = one(inf, 'ide', true);
  const emit = one(inf, 'emit', true);
  const dest = one(inf, 'dest');
  const total = one(inf, 'total', true);
  const icmsTotal = one(total, 'ICMSTot', true);
  if (scalar(ide, 'mod', true) !== '55') invalid('Esta análise aceita somente NF-e modelo 55.', 'MODELO_NAO_SUPORTADO');
  if (inf.attrs.versao !== '4.00') invalid('Esta análise aceita somente o leiaute NF-e 4.00.', 'VERSAO_NAO_SUPORTADA');
  const rows = children(inf, 'det');
  if (!rows.length || rows.length > 990) invalid('A NF-e deve conter entre 1 e 990 itens.', 'ITENS_INVALIDOS');
  const seenItems = new Set();
  const itens = rows.map(det => {
    const itemNumber = Number(det.attrs.nItem);
    if (!/^\d{1,3}$/.test(det.attrs.nItem || '') || itemNumber < 1 || itemNumber > 990 || seenItems.has(itemNumber)) {
      invalid('A numeração dos itens deve ser única e estar entre 1 e 990.', 'ITENS_INVALIDOS');
    }
    seenItems.add(Number(det.attrs.nItem));
    const prod = one(det, 'prod', true), imposto = one(det, 'imposto', true);
    const icms = taxGroup(imposto, 'ICMS');
    // Detectar duplicações nos campos usados, sem converter ausências em zero.
    const fields = ['cProd', 'xProd', 'NCM', 'CEST', 'CFOP', 'uCom', 'qCom', 'vUnCom', 'vProd', 'cEAN', 'indTot', 'uTrib', 'qTrib', 'vUnTrib'];
    const p = Object.fromEntries(fields.map(name => [name, scalar(prod, name)]));
    return {
      numero: det.attrs.nItem, codigo: p.cProd, descricao: p.xProd, ncm: p.NCM, cest: p.CEST,
      cfop: p.CFOP, origem: icms?.orig || null, csosn: icms?.CSOSN || null, cstIcms: icms?.CST || null,
      unidade: p.uCom, quantidade: p.qCom, valorUnitario: p.vUnCom, valorProdutos: p.vProd, gtin: p.cEAN,
      icms, ipi: taxGroup(imposto, 'IPI'), pis: taxGroup(imposto, 'PIS'), cofins: taxGroup(imposto, 'COFINS'),
      pisSt: object(one(imposto, 'PISST')), cofinsSt: object(one(imposto, 'COFINSST')),
      issqn: object(one(imposto, 'ISSQN')), impostoImportacao: object(one(imposto, 'II')),
      impostoDevolvido: object(one(det, 'impostoDevol')), valorTotalRTC: scalar(det, 'vItem'),
      ibsCbs: object(one(imposto, 'IBSCBS')), tributosAproximados: scalar(imposto, 'vTotTrib'),
      produto: object(prod),
    };
  });
  const proto = one(one(root, 'protNFe'), 'infProt');
  const signature = one(nfe, 'Signature', false, DS_NS);
  const result = {
    arquivo: { sha256: crypto.createHash('sha256').update(buffer).digest('hex'), tamanhoBytes: buffer.length },
    nota: {
      chave: inf.attrs.Id?.startsWith('NFe') ? inf.attrs.Id.slice(3) : null,
      numero: scalar(ide, 'nNF', true), serie: scalar(ide, 'serie', true), modelo: '55', versao: inf.attrs.versao,
      emissao: scalar(ide, 'dhEmi', true), ambiente: scalar(ide, 'tpAmb', true), naturezaOperacao: scalar(ide, 'natOp'),
      tipoOperacao: scalar(ide, 'tpNF'), destinoOperacao: scalar(ide, 'idDest'), finalidade: scalar(ide, 'finNFe'),
      consumidorFinal: scalar(ide, 'indFinal'), presenca: scalar(ide, 'indPres'), intermediador: scalar(ide, 'indIntermed'),
    },
    emitente: party(emit, true), destinatario: dest ? party(dest, false) : null, itens,
    totais: { icms: object(icmsTotal), ibsCbs: object(one(total, 'IBSCBSTot')), valorTotalRTC: scalar(total, 'vNFTot') },
    protocolo: proto ? {
      codigo: scalar(proto, 'cStat'), motivo: scalar(proto, 'xMotivo'), numero: scalar(proto, 'nProt'),
      recebimento: scalar(proto, 'dhRecbto'), ambiente: scalar(proto, 'tpAmb'), chave: scalar(proto, 'chNFe'),
      autorizacaoInformada: scalar(proto, 'cStat') === '100',
    } : null,
    pagamentos: children(one(inf, 'pag'), 'detPag').map(object), troco: scalar(one(inf, 'pag'), 'vTroco'),
    transporte: object(one(inf, 'transp')), cobranca: object(one(inf, 'cobr')),
    intermediador: object(one(inf, 'infIntermed')), responsavelTecnico: object(one(inf, 'infRespTec')),
    informacoesAdicionais: object(one(inf, 'infAdic')),
    verificacoes: [], limites: {
      assinatura: 'nao_verificada', schema: 'nao_validado', sefaz: 'nao_consultada', tributacao: 'nao_validada', emissaoHabilitada: false,
    },
  };
  const checks = result.verificacoes;
  const add = (codigo, nivel, resultado, mensagem, extra = {}) => checks.push({ codigo, nivel, resultado, mensagem, ...extra });
  const compare = (codigo, campo, actual, expected) => {
    const value = cents(actual);
    if (value === null || expected === null) {
      add(codigo, 'atencao', 'nao_verificado', 'Valor ausente ou formato decimal incompatível; cálculo não conferido.', { campo });
      return;
    }
    const ok = value === expected;
    add(codigo, ok ? 'info' : 'erro', ok ? 'confere' : 'diverge', ok ? 'O valor informado confere com o cálculo.' : 'O valor informado difere do cálculo.',
      { campo, esperado: money(expected), encontrado: actual });
  };
  const sum = (items, getter, optional = false) => {
    let value = 0n;
    for (const item of items) {
      const raw = getter(item);
      if (raw == null && optional) continue;
      const amount = cents(raw);
      if (amount === null) return null;
      value += amount;
    }
    return value;
  };

  const key = result.nota.chave;
  const keyNumeric = typeof key === 'string' && /^\d{44}$/.test(key);
  if (keyNumeric) {
    const ok = digit(key.slice(0, 43)) === key[43];
    add('CHAVE_DV', ok ? 'info' : 'erro', ok ? 'confere' : 'diverge', ok ? 'O dígito verificador da chave confere.' : 'O dígito verificador da chave não confere.');
    const issue = result.nota.emissao.match(/^(\d{4})-(\d{2})-\d{2}T/);
    const document = result.emitente.cnpj || result.emitente.cpf?.padStart(14, '0');
    const pieces = [scalar(ide, 'cUF'), issue ? issue[1].slice(2) + issue[2] : null, document,
      result.nota.modelo, result.nota.serie.padStart(3, '0'), result.nota.numero.padStart(9, '0'),
      scalar(ide, 'tpEmis'), scalar(ide, 'cNF'), scalar(ide, 'cDV')];
    const okHeader = pieces.every(value => value !== null) && pieces.join('') === key;
    add('CHAVE_CABECALHO', okHeader ? 'info' : 'erro', okHeader ? 'confere' : 'diverge',
      okHeader ? 'Os componentes da chave correspondem ao cabeçalho.' : 'A chave não corresponde integralmente aos campos do cabeçalho.');
  } else add('CHAVE_FORMATO', 'atencao', 'nao_verificado', 'Chave ausente ou fora do formato numérico de 44 posições suportado nesta etapa.');
  if (result.protocolo) {
    const same = result.protocolo.chave === key && result.protocolo.ambiente === result.nota.ambiente;
    add('PROTOCOLO_VINCULO', same ? 'info' : 'erro', same ? 'confere' : 'diverge',
      same ? 'A chave e o ambiente do protocolo correspondem à nota.' : 'O protocolo possui chave ou ambiente diferente da nota.');
    add('PROTOCOLO_SITUACAO', 'atencao', 'nao_verificado', result.protocolo.autorizacaoInformada
      ? 'O arquivo informa autorização de uso na emissão. A situação atual e eventos posteriores não foram consultados.'
      : 'O protocolo no arquivo não informa autorização normal de uso (cStat 100).');
  } else add('PROTOCOLO_AUSENTE', 'atencao', 'nao_verificado', 'O arquivo não contém protocolo de autorização.');
  add('ASSINATURA', 'atencao', 'nao_verificado', signature
    ? 'Há assinatura no XML; a assinatura, a cadeia do certificado e sua revogação não foram verificadas.'
    : 'O XML não contém assinatura digital.');

  for (const item of itens) {
    const field = `Item ${item.numero}`;
    compare('ITEM_VALOR', `${field}: quantidade × valor unitário`, item.valorProdutos, productCents(item.quantidade, item.valorUnitario));
    compare('ITEM_TRIBUTAVEL', `${field}: quantidade e valor tributáveis`, item.valorProdutos,
      productCents(item.produto.qTrib, item.produto.vUnTrib));
    for (const name of ['codigo', 'descricao', 'ncm', 'cfop', 'unidade']) {
      if (!item[name]) add('CADASTRO_INCOMPLETO', 'atencao', 'nao_verificado', 'Campo de identificação do produto ausente.', { campo: `${field}: ${name}` });
    }
    const g = item.ibsCbs?.gIBSCBS;
    if (g) {
      for (const [group, rate, amount] of [['gIBSUF', 'pIBSUF', 'vIBSUF'], ['gIBSMun', 'pIBSMun', 'vIBSMun'], ['gCBS', 'pCBS', 'vCBS']]) {
        const tax = g[group];
        if (!tax) continue;
        if (tax.gDif || tax.gDevTrib || tax.gRed || tax.gTribRegular || item.ibsCbs.gCredPresIBSZFM || item.ibsCbs.gCredPresOper) {
          add('RTC_CALCULO_ESPECIAL', 'atencao', 'nao_verificado', 'Cálculo com redução, diferimento, devolução ou crédito requer conferência específica.', { campo: `${field}: ${group}` });
        } else compare('RTC_CALCULO', `${field}: ${amount}`, tax[amount], productCents(g.vBC, tax[rate], true));
      }
      const credit = item.ibsCbs.gCredPresOper || item.ibsCbs.gCredPresIBSZFM || g.gIBSCredPres || g.gCBSCredPres;
      if (credit) add('IBS_COMPONENTES_ESPECIAL', 'atencao', 'nao_verificado', 'A composição do IBS com crédito presumido exige regra específica.', { campo: field });
      else compare('IBS_COMPONENTES', `${field}: IBS estadual + municipal`, g.vIBS,
        sum([g.gIBSUF?.vIBSUF, g.gIBSMun?.vIBSMun], value => value));
    }
  }
  const includeFlagsOk = itens.every(item => ['0', '1'].includes(item.produto.indTot));
  const included = itens.filter(item => item.produto.indTot === '1');
  compare('TOTAL_PRODUTOS', 'Total dos produtos (indTot=1)', result.totais.icms.vProd,
    includeFlagsOk ? sum(included, item => item.valorProdutos) : null);
  if (!includeFlagsOk) add('INDTOT_AUSENTE', 'atencao', 'nao_verificado', 'Há item sem indicador válido de composição do total.');
  const totalFields = ['vBC', 'vICMS', 'vProd', 'vFrete', 'vSeg', 'vDesc', 'vII', 'vIPI', 'vPIS', 'vCOFINS', 'vOutro', 'vST', 'vNF'];
  for (const field of totalFields) {
    if (cents(result.totais.icms[field]) === null) add('TOTAL_CAMPO_INVALIDO', 'atencao', 'nao_verificado', 'Campo de total ausente ou com formato incompatível.', { campo: field });
  }
  // Conferência limitada à soma comum, sem operações especiais, desoneração ou ISSQN.
  // vNFTot e vItem da RTC não são recalculados a partir da regra histórica de vNF.
  const totals = result.totais.icms;
  const special = result.nota.finalidade !== '1' || one(total, 'ISSQNtot') || itens.some(item =>
    item.cfop?.startsWith('3') || item.produto.veicProd || item.pisSt || item.cofinsSt || item.issqn
    || item.icms?.vICMSMonoReten != null)
    || (totals.vICMSDeson != null && cents(totals.vICMSDeson) !== 0n);
  if (special) add('TOTAL_NOTA_ESPECIAL', 'atencao', 'nao_verificado', 'O total desta operação exige regra específica; a soma comum não foi aplicada.');
  else {
    const components = ['vProd', 'vFrete', 'vSeg', 'vOutro', 'vII', 'vIPI', 'vST'];
    let expected = sum(components, name => totals[name]);
    const discount = cents(totals.vDesc);
    for (const name of ['vFCPST', 'vIPIDevol']) {
      if (totals[name] != null) {
        const amount = cents(totals[name]);
        expected = expected !== null && amount !== null ? expected + amount : null;
      }
    }
    compare('TOTAL_NOTA', 'Total NF-e (vNF)', totals.vNF, expected !== null && discount !== null ? expected - discount : null);
  }
  const rtcItems = itens.filter(item => item.ibsCbs?.gIBSCBS);
  if (rtcItems.length) {
    for (const [itemPath, totalPath] of [
      ['vBC', 'vBCIBSCBS'], ['gIBSUF.vIBSUF', 'gIBS.gIBSUF.vIBSUF'], ['gIBSMun.vIBSMun', 'gIBS.gIBSMun.vIBSMun'],
      ['vIBS', 'gIBS.vIBS'], ['gCBS.vCBS', 'gCBS.vCBS'],
    ]) compare('RTC_TOTAL', `Total IBS/CBS: ${totalPath}`, at(result.totais.ibsCbs, totalPath), sum(rtcItems, item => at(item.ibsCbs.gIBSCBS, itemPath)));
  }
  if (result.totais.valorTotalRTC != null || itens.some(item => item.valorTotalRTC != null)) {
    add('RTC_NOVOS_TOTAIS', 'atencao', 'nao_verificado', 'Os totais específicos da RTC foram preservados e precisam de regra versionada pela data de emissão.');
  }
  if (result.pagamentos.length && result.pagamentos.every(payment => payment.tPag !== '90')) {
    const sumPaid = sum(result.pagamentos, payment => payment.vPag);
    const change = result.troco == null ? 0n : cents(result.troco);
    const target = result.totais.valorTotalRTC ?? totals.vNF;
    compare('PAGAMENTO_TOTAL', 'Pagamentos menos troco', target, sumPaid !== null && change !== null ? sumPaid - change : null);
  }
  if (result.emitente.crt === '1' && result.nota.emissao.startsWith('2026-') && rtcItems.some(item => {
    const g = item.ibsCbs.gIBSCBS;
    return [g.gIBSUF?.vIBSUF, g.gIBSMun?.vIBSMun, g.gCBS?.vCBS].some(value => { const amount = cents(value); return amount !== null && amount > 0n; });
  })) add('SIMPLES_RTC_2026', 'atencao', 'nao_verificado',
    'O XML declara Simples Nacional e valores de IBS/CBS em 2026. Conferir com a contabilidade: o art. 348, III, c, da LC 214/2025 exclui operações do Simples das alíquotas de transição de 2026.', { fonte: FONTES.simples2026 });
  if (result.nota.intermediador === '1' || result.intermediador) add('INTERMEDIADOR', 'atencao', 'nao_verificado',
    'Há indicação de intermediador/marketplace. Confirme se isso corresponde à venda antes de usar como padrão.', { fonte: FONTES.leiaute });
  if (result.responsavelTecnico) add('RESPONSAVEL_TECNICO', 'atencao', 'nao_verificado', 'O responsável técnico pertence ao emissor de origem. O novo emissor precisa de configuração própria.');
  add('PERFIL_OBSERVADO', 'info', 'nao_verificado', 'NCM, CFOP, CSOSN/CST e alíquotas são dados observados neste documento, sem aprovação para outras vendas.');
  add('ESCOPO_ANALISE', 'info', 'nao_verificado', 'Análise local da estrutura e dos cálculos indicados; não valida XSD, enquadramento tributário, assinatura ou situação atual na SEFAZ.');
  result.resumo = {
    itens: itens.length, verificacoesConferem: checks.filter(check => check.resultado === 'confere').length,
    divergencias: checks.filter(check => check.resultado === 'diverge').length,
    atencoes: checks.filter(check => check.nivel === 'atencao').length,
  };
  return result;
}

module.exports = { analisarNfeXml, NfeXmlError, MAX_XML_BYTES };
