'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DefaultXmlBuilder } = require('@brasil-fiscal/nfe');
const { verificar } = require('./fiscalXmlAssinatura');
const { validateXML } = require('xmllint-wasm');
const { FiscalPreparacaoError, validarEmitente } = require('./fiscalPreparacao.validator');
const { decimal } = require('./fiscalRascunho.service');
const {ncmValido} = require('../produto/produtoNcm.service');

// Os cinco XSD do pacote oficial SVRS PL_010i_v1.02 (07/12/2026), comparados byte a byte
// com @brasil-fiscal/nfe 2.0.9. Falha fechada caso o pacote instalado seja diferente.
const SCHEMA = 'PL_010i_v1.02';
// O invólucro enviNFe é do pacote da biblioteca e referencia o leiaute oficial verificado.
const HASHES = {
  'procNFe_v4.00.xsd': 'd61d15303f8ccf77e6e5d77a8153255a6906e0d00385dc5000db19ed3bfa96e0',
  'enviNFe_v4.00.xsd': '2abfc6198ece784e7a6a4bd1093002d1513d3dbecd4b51d9a207d4ae81ffc2ef',
  'nfe_v4.00.xsd': 'adce3646c13ceb54922ec3142fc1dc45bd4fb839ac35ad583e86c733c07d27df',
  'leiauteNFe_v4.00.xsd': '920eaf722fb4bf1dc807ae23629cc6dca2829a5db46661f635392a1e32cd44ea',
  'DFeTiposBasicos_v1.00.xsd': 'e7e675cf0be2842487ed2b50da946f1acc1d9a527d981b6e47bc3f761af3e851',
  'tiposBasico_v4.00.xsd': '772619c85723e598840667ca66e7298a250442df47eeb94b397d2a333ce62047',
  'xmldsig-core-schema_v1.01.xsd': 'f56744a5f51c03f027de13f39f869307091781a9ef1d91b1ebe14719ce28e1ac',
};
function falhar(msg, codigo = 'DADOS_XML_INVALIDOS', status = 422) { throw new FiscalPreparacaoError(msg, status, codigo); }
function objeto(v, keys) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype ||
      Object.keys(v).some(k => !keys.includes(k))) falhar('Campos de teste inválidos.');
  return v;
}
function campo(v, nome, max, regex = null, min = 1) {
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max ||
      /[\u0000-\u001f\u007f]/.test(v) || (regex && !regex.test(v.trim()))) falhar('Confira ' + nome + '.');
  return v.trim();
}
function opcao(v, nome, opcoes) { if (!opcoes.includes(v)) falhar('Selecione ' + nome + '.'); return v; }
function endereco(e, municipio, uf, codigoMunicipio) {
  return { logradouro: campo(e.logradouro, 'logradouro', 60, null, 2), numero: campo(e.numero, 'número do endereço', 60),
    bairro: campo(e.bairro, 'bairro', 60, null, 2), municipio: campo(municipio, 'município', 60, null, 2),
    uf: campo(uf, 'UF', 2, /^[A-Z]{2}$/), codigoMunicipio: campo(String(codigoMunicipio || ''), 'código IBGE', 7, /^\d{7}$/),
    cep: campo(e.cep, 'CEP', 8, /^\d{8}$/), codigoPais: '1058', pais: 'BRASIL' };
}
function documento(v) {
  const s = campo(v, 'CNPJ/CPF do destinatário', 14, /^(?:\d{11}|\d{14})$/);
  if (/^(\d)\1+$/.test(s)) falhar('Documento do destinatário inválido.');
  if (s.length === 14) { validarEmitente({ versao: 0, dados: { cnpj: s } }); return { cnpj: s }; }
  const dv = base => { const soma = [...base].reduce((total, x, i) => total + Number(x) * (base.length + 1 - i), 0); return String((soma * 10 % 11) % 10); };
  if (s.slice(9) !== dv(s.slice(0, 9)) + dv(s.slice(0, 10))) falhar('CPF do destinatário inválido.');
  return { cpf: s };
}
function valorExato(s, escala, nome) {
  const inteiro = decimal(s, escala);
  // Limites deliberados do ensaio em razão da precisão de Number no gerador.
  if (inteiro === null || inteiro <= 0n || inteiro > 9007199254740991n ||
      Number(s).toFixed(escala) !== s) falhar('Valor ou precisão não suportados: ' + nome + '.');
  return Number(s);
}
function montarNota({ rascunho: r, emitente: e }, entrada, agora = new Date()) {
  objeto(entrada, ['revisaoXml','confirmado','destinatario','itens','consumidorFinal','presenca','frete','pagamento','prazo','ajustes']);
  if (entrada.confirmado !== true || entrada.revisaoXml !== r.revisaoXml) falhar('Confirme o cenário de teste ou gere novamente a prévia atualizada.', 'REVISAO_XML', 409);
  const fiscal = r.destinatarioFiscal;
  if (fiscal?.status !== 'disponivel' || !fiscal.dados?.codigoMunicipio) falhar('Complete e confira o cadastro fiscal do destinatário. O endereço comercial não será usado no XML.', 'DESTINATARIO_FISCAL_PENDENTE', 409);
  const f = fiscal.dados;
  if (r.ambiente !== '2' || r.modelo !== '55' || r.pedido.cancelado || !r.pedido.situacao || !r.totais.conciliado ||
      !r.operacao || !r.itens.length || r.itens.length > 100) falhar('Pedido não apto ao ensaio técnico. Confira situação, município fiscal, itens e total.');
  if (!e || e.crt !== '1' || e.regimeIbsCbs !== 'simples' || e.endereco?.uf !== 'PB' ||
      !e.serieHomologacao || !e.numeroInicialHomologacao || !e.vigenciaInicio ||
      e.vigenciaInicio > new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(agora)) {
    falhar('Configure emitente PB, CRT 1, IBS/CBS no Simples, série, número inicial e vigência de homologação. Este ensaio não atende outros regimes.', 'EMITENTE_PENDENTE', 409);
  }
  const emit = validarEmitente({ versao: 0, dados: e }).dados;
  const camposDest = ['documento','indicadorIE','ie','logradouro','numero','bairro','cep'];
  const informado = objeto(entrada.destinatario, camposDest);
  if (camposDest.some(k => typeof informado[k] !== 'string' || informado[k].trim() !== (f[k] || ''))) {
    falhar('Os dados informados não coincidem com o cadastro fiscal salvo. Atualize o cadastro e gere nova prévia.', 'DESTINATARIO_FISCAL_DIVERGENTE', 409);
  }
  const d = f;
  const operacaoFiscal = emit.endereco.uf === f.uf ? 'interna' : 'interestadual';
  if (r.operacao !== operacaoFiscal) falhar('Operação incompatível com a UF fiscal. Gere nova prévia.', 'DESTINATARIO_FISCAL_DIVERGENTE', 409);
  const doc = documento(d.documento);
  if (doc.cnpj === emit.cnpj) falhar('Destinatário e emitente devem ser distintos neste ensaio.');
  const ind = opcao(d.indicadorIE, 'indicador de IE', ['1','2','9']);
  if (ind !== '1' && d.ie) falhar('Informe IE apenas para contribuinte com inscrição.');
  const final = opcao(entrada.consumidorFinal, 'consumidor final', ['0','1']);
  if (ind === '9' && final !== '1') falhar('Este ensaio exige consumidor final para destinatário não contribuinte.');
  if (!Array.isArray(entrada.itens) || entrada.itens.length !== r.itens.length) falhar('Revise todos os itens.');
  const produtos = r.itens.map((i, idx) => {
    const p = objeto(entrada.itens[idx], ['linha','ncm','cfop','origem','unidade']);
    if (p.linha !== i.linha || i.status !== 'pendente_revisao' || !i.perfil || !i.itemLegado ||
        !i.descricao || i.subtotal !== i.subtotalCalculado) falhar('Revise vínculo e subtotal da linha ' + i.linha + '.');
    if (!ncmValido(i.perfil.ncmCadastro) || p.ncm !== i.perfil.ncmCadastro) falhar('Confira o NCM salvo no cadastro do produto da linha ' + i.linha + '. Gere novamente a prévia após corrigir.','NCM_CADASTRO',409);
    const cfop = opcao(p.cfop, 'CFOP da linha ' + i.linha, r.operacao === 'interna' ? ['5101','5102'] : ['6101','6102','6107','6108']);
    if (r.operacao === 'interestadual' && ((ind === '9') !== ['6107','6108'].includes(cfop))) falhar('Confira CFOP e indicador de IE da linha ' + i.linha + '.');
    return { numero: i.linha, codigo: campo(i.perfil.codigoExterno, 'código externo', 60), descricao: campo(i.descricao, 'descrição', 120, null, 2),
      ncm: campo(i.perfil.ncmCadastro, 'NCM da linha ' + i.linha, 8, /^\d{8}$/), cfop,
      unidade: campo(p.unidade, 'unidade', 6, /^[A-Za-z0-9]{1,6}$/),
      quantidade: valorExato(i.quantidade, 4, 'quantidade'), valorUnitario: valorExato(i.preco, 10, 'preço'), valorTotal: valorExato(i.subtotal, 2, 'subtotal'),
      ean: 'SEM GTIN', icms: { origem: Number(opcao(p.origem, 'origem', ['0','1','2','3','4','5','6','7','8'])), csosn: '102' },
      ipi: { cst: '99', cEnq: '999', quantidade: 0, valorPorUnidade: 0, valor: 0 },
      pis: { cst: '49', quantidade: 0, aliquotaPorUnidade: 0, valor: 0 },
      cofins: { cst: '49', quantidade: 0, aliquotaPorUnidade: 0, valor: 0 } };
  });
  const total = valorExato(r.totais.totalAjustado ?? r.totais.totalPedido, 2, 'total');
  // Registro manual de pagamento: não há integração bancária neste ensaio.
  // 17 (Pix dinâmico) utiliza o grupo card com tpIntegra=2; 20 (Pix chave/estático) não.
  const formaPagamento = opcao(entrada.pagamento, 'pagamento', ['01','14','15','17','20']);
  const pagamento = { formaPagamento, indicadorPagamento: Number(opcao(entrada.prazo,'prazo',['0','1'])),
    valor: total, ...(formaPagamento === '17' ? { tipoIntegracao: 2 } : {}) };
  return {
    identificacao: { modelo: '55', ambiente: 2, naturezaOperacao: 'VENDA DE MERCADORIA TESTE', tipoOperacao: 1,
      destinoOperacao: r.operacao === 'interna' ? 1 : 2, finalidade: 1, consumidorFinal: Number(final),
      presencaComprador: Number(opcao(entrada.presenca,'presença',['0','1','2','3','5','9'])), indicadorIntermediador: 0,
      uf: 'PB', municipio: campo(emit.endereco.codigoMunicipio,'município do emitente',7,/^25\d{5}$/),
      serie: Number(emit.serieHomologacao), numero: Number(emit.numeroInicialHomologacao), dataEmissao: agora },
    emitente: { cnpj: campo(emit.cnpj,'CNPJ do emitente',14,/^\d{14}$/), razaoSocial: campo(emit.razaoSocial,'razão social',60,null,2),
      nomeFantasia: emit.nomeFantasia || undefined, inscricaoEstadual: campo(emit.ie,'IE do emitente',14,/^\d{2,14}$/), regimeTributario: 1,
      endereco: { ...endereco(emit.endereco,emit.endereco.municipio,'PB',emit.endereco.codigoMunicipio), complemento: emit.endereco.complemento || undefined } },
    destinatario: { ...doc, nome: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL', indicadorIE: Number(ind),
      inscricaoEstadual: ind === '1' ? campo(d.ie,'IE do destinatário',14,/^\d{2,14}$/) : undefined,
      endereco: { ...endereco(d,f.municipio,f.uf,f.codigoMunicipio),
        complemento: f.complemento ? campo(f.complemento,'complemento fiscal',60) : undefined },
      email: f.emailNfe ? campo(f.emailNfe,'e-mail fiscal',60) : undefined },
    produtos, transporte: { modalidadeFrete: Number(opcao(entrada.frete,'modalidade do frete',['0','1','2','3','4','9'])) },
    pagamento: { pagamentos: [pagamento] },
    informacoesComplementares: 'ENSAIO TECNICO - SEM VALOR FISCAL - NAO TRANSMITIR - TRIBUTOS NAO APROVADOS',
  };
}
let schemas;
async function validarXsd(xml, raiz = 'nfe_v4.00.xsd') {
  try {
    if (!schemas) {
      const dir = path.join(path.dirname(require.resolve('@brasil-fiscal/nfe')), '..', 'schemas');
      const files = await Promise.all(Object.entries(HASHES).map(async ([fileName, hash]) => {
        const buf = await fs.readFile(path.join(dir,fileName));
        if (createHash('sha256').update(buf).digest('hex') !== hash) throw new Error('XSD divergente');
        return { fileName, contents: buf.toString('utf8') };
      }));
      schemas = files;
    }
    if (/<!DOCTYPE|<!ENTITY/.test(xml)) throw new Error('DTD proibido');
    if (!['nfe_v4.00.xsd','enviNFe_v4.00.xsd','procNFe_v4.00.xsd'].includes(raiz)) throw new Error('Raiz inválida');
    const r = await validateXML({ xml: [{ fileName:'nfe.xml', contents:xml }], schema: [schemas.find(s=>s.fileName===raiz)], preload: schemas.filter(s=>s.fileName!==raiz), maxMemoryPages: 512 });
    if (!r.valid) falhar('O XML não passou no XSD oficial de homologação. Confira os dados do ensaio.', 'XML_XSD_INVALIDO');
  } catch (e) {
    if (e instanceof FiscalPreparacaoError) throw e;
    falhar('Validador XSD indisponível ou versão de schema divergente. XML bloqueado.', 'XML_XSD_INDISPONIVEL', 503);
  }
}
async function gerarXml({ contexto, entrada, certificado, agora = new Date(), numeroAutorizacao = null }) {
  const nota = montarNota(contexto, entrada, agora);
  if (numeroAutorizacao !== null) {
    if (!Number.isSafeInteger(numeroAutorizacao)||numeroAutorizacao<1||numeroAutorizacao>999999999) falhar('Numeração de homologação inválida.');
    nota.identificacao.numero=numeroAutorizacao;
    nota.informacoesComplementares='ENSAIO DE AUTORIZACAO EM HOMOLOGACAO - SEM VALOR FISCAL - TRIBUTOS NAO APROVADOS';
  }
  let xml;
  try { xml = new DefaultXmlBuilder().build(nota); }
  catch { falhar('Não foi possível montar o XML deste cenário. Confira os dados.', 'XML_GERACAO'); }
  const chave = xml.match(/Id="NFe(\d{44})"/)?.[1];
  if (!chave || !xml.includes('<tpAmb>2</tpAmb>') || !xml.includes('<vNF>' + (contexto.rascunho.totais.totalAjustado ?? contexto.rascunho.totais.totalPedido) + '</vNF>')) falhar('Divergência no XML gerado.', 'XML_GERACAO');
  const assinado = await certificado.assinarXmlHomologacao(xml, nota.emitente.cnpj);
  await validarXsd(assinado);
  const certBase64 = assinado.match(/<X509Certificate>([A-Za-z0-9+/=\s]+)<\/X509Certificate>/)?.[1];
  if (!certBase64 || !verificar(assinado, '-----BEGIN CERTIFICATE-----\n' + certBase64 + '\n-----END CERTIFICATE-----')) {
    falhar('Assinatura local inválida.', 'XML_ASSINATURA');
  }
  return { status: 'xml_teste_assinado', ambiente: '2', emissaoHabilitada: false, autorizado: false,
    transmitido: false, persistido: false, assinaturaVerificada: true, xsdValidado: true, schema: SCHEMA,
    chave, serie: nota.identificacao.serie, numero: nota.identificacao.numero, xml: assinado };
}
module.exports = { montarNota, validarXsd, gerarXml, SCHEMA };


