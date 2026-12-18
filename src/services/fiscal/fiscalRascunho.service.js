'use strict';

const { createHash } = require('node:crypto');
const {ncmValido}=require('../produto/produtoNcm.service');
const { FiscalPreparacaoError } = require('./fiscalPreparacao.validator');
const { validarDados, CAMPOS } = require('./fiscalClientes.service');
const UFS = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));
const MAX_ITENS = 2000;
const MAX_RESULTADOS = 30;
const MAX_DIGITOS = 15;

function erro(mensagem, status = 400, codigo = 'DADOS_INVALIDOS') {
  return new FiscalPreparacaoError(mensagem, status, codigo);
}
function texto(v, max = 200) {
  if (typeof v !== 'string' && !(typeof v === 'number' && Number.isSafeInteger(v))) return null;
  const s = String(v).trim();
  return s && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s) ? s : null;
}
function numeroValido(v, nome = 'número do pedido') {
  if (typeof v !== 'string' || !new RegExp('^\\d{1,' + MAX_DIGITOS + '}$').test(v.trim()) || /^0+$/.test(v.trim())) {
    throw erro('Informe o ' + nome + ' válido, somente números.');
  }
  return v.trim();
}
function chaveNumerica(v) {
  const s = texto(v, MAX_DIGITOS);
  if (!s || !/^\d+$/.test(s) || /^0+$/.test(s)) return null;
  return s.replace(/^0+/, '');
}
function codigoItem(v) {
  const s = texto(v, 80);
  // Códigos numéricos do legado com ou sem zeros à esquerda identificam o mesmo item.
  // Não usa descrição, ID do catálogo ou código do XML como alternativa.
  return s && (/^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, '') : s);
}
function uf(v) {
  const s = texto(v, 2)?.toUpperCase();
  return UFS.has(s) ? s : null;
}
function nomeNormalizado(v) {
  return typeof v === 'string' ? v.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ') : '';
}

// Converte a origem em inteiro escalado, sem arredondar dados desconhecidos.
function decimal(v, escala) {
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const s = String(v).trim();
  const m = /^(\d{1,15})(?:\.(\d{1,18}))?$/.exec(s);
  if (!m) return null;
  const f = m[2] || '';
  if (f.slice(escala).replace(/0/g, '')) return null;
  return BigInt(m[1]) * (10n ** BigInt(escala)) + BigInt(f.slice(0, escala).padEnd(escala, '0') || '0');
}
function formatar(v, escala) {
  if (v === null) return null;
  if (!escala) return String(v);
  const s = v.toString().padStart(escala + 1, '0');
  return s.slice(0, -escala) + '.' + s.slice(-escala);
}
function multiplicarCentavos(q, preco) {
  // q = 4 casas; preço = 10 casas; resultado = 2 casas.
  const divisor = 10n ** 12n;
  return q === null || preco === null ? null : (q * preco + divisor / 2n) / divisor;
}

function resumirPedido(p) {
  const c = p?.cliente && typeof p.cliente === 'object' ? p.cliente : {};
  const id = chaveNumerica(p?.idMestre ?? p?.IDMESTRE ?? p?.idmestre ?? p?.saida ?? p?.SAIDA);
  const numero = texto(p?.numero ?? p?.NUMERO, MAX_DIGITOS);
  const situacao = texto(p?.situacao ?? p?.SITUACAO, 30);
  const cancelado = ['C', 'CANCELADO', 'CANCELADA'].includes(situacao?.toUpperCase())
    || Boolean(p?.dataCancelamento ?? p?.DATACANCELAMENTO ?? p?.datacancelamento)
    || Boolean(p?.motivoCancelamento ?? p?.MOTIVOCANCELAMENTO ?? p?.motivocancelamento);
  return {
    id, numero, data: texto(p?.data ?? p?.DATA, 50), situacao, cancelado,
    total: formatar(decimal(p?.total ?? p?.TOTAL, 2), 2),
    cliente: {
      codigo: texto(c.favorecido ?? p?.FAVORECIDO ?? p?.favorecido, 40),
      nome: texto(c.nome ?? p?.F_NOME ?? p?.f_nome),
      cidade: texto(c.cidade ?? p?.F_CIDADE ?? p?.f_cidade),
      uf: uf(c.uf ?? p?.F_UF ?? p?.f_uf),
    },
  };
}
function perfilObservado(v) {
  const p = v.perfil || {};
  return {
    codigoExterno: texto(v.codigoExterno, 80),
    produtoId: v.produtoId, produtoNome: texto(v.produtoNome), itemLegado: texto(v.itemLegado, 80),
    versao: v.versao, status: 'pendente_revisao',
    ncmCadastro: ncmValido(v.ncmCadastro) ? v.ncmCadastro : null,
    ncm: texto(p.ncm, 8), cfop: texto(p.cfopObservado, 4), csosn: texto(p.csosnObservado, 3),
    cstIcms: texto(p.cstIcmsObservado, 2), origem: texto(p.origem, 1),
    unidade: texto(p.unidadeComercial, 6), ufOrigem: uf(p.ufOrigemObservada),
    ufDestino: uf(p.ufDestinoObservado), crt: texto(p.crtObservado, 1),
    cstIpi: texto(p.cstIpiObservado, 2), cstPis: texto(p.cstPisObservado, 2),
    cstCofins: texto(p.cstCofinsObservado, 2), cstIbsCbs: texto(p.cstIbsCbsObservado, 3),
    cClassTrib: texto(p.cClassTribObservada, 6), dataEmissao: texto(p.dataEmissaoObservada, 35)
  };
}
function prepararDestinatarioFiscal(cadastro, municipiosDaUf) {
  if (!cadastro) return { status: 'ausente' };
  let dados;
  try { dados = validarDados(cadastro.dados, municipiosDaUf); }
  catch { return { status: 'incompleto', versao: cadastro.versao, pendencias: ['Dados fiscais inválidos. Confira o cadastro do cliente.'] }; }
  const obrigatorios = ['documento','razaoSocial','indicadorIE','logradouro','numero','bairro','cep','municipio','uf','codigoMunicipio'];
  if (dados.indicadorIE === '1') obrigatorios.push('ie');
  const pendencias = obrigatorios.filter(k => !dados[k]).map(k => 'Informe '+CAMPOS[k][0]+'.');
  if (dados.documento && !/^\d{11}$|^\d{14}$/.test(dados.documento)) pendencias.push('O ensaio ainda não suporta documento alfanumérico.');
  for (const k of ['logradouro','bairro','municipio']) if (dados[k] && dados[k].length < 2) pendencias.push('Confira '+CAMPOS[k][0]+'.');
  if (dados.emailNfe && dados.emailNfe.length > 60) pendencias.push('O e-mail da NF-e deve ter até 60 caracteres.');
  return { status: pendencias.length ? 'incompleto' : 'disponivel', versao: cadastro.versao, dados, pendencias };
}
function criarRascunho({ pedidoBruto, preparacao, municipiosDaUf, destinatarioFiscal }) {
  const pedido = resumirPedido(pedidoBruto);
  if (pedido.cancelado) throw erro('Pedido cancelado não pode gerar rascunho fiscal.', 409, 'PEDIDO_CANCELADO');
  if (!Array.isArray(pedidoBruto.itens) || !pedidoBruto.itens.length) {
    throw erro('O pedido não possui itens disponíveis para conferência.', 409, 'PEDIDO_SEM_ITENS');
  }
  if (pedidoBruto.itens.length > MAX_ITENS) throw erro('Pedido muito extenso para esta prévia.', 413, 'PEDIDO_EXTENSO');
  const e = preparacao?.emitente;
  const dados = e?.dados || {};
  const origem = uf(dados.endereco?.uf);
  const ufComercial = pedido.cliente.uf;
  const municipioNome = nomeNormalizado(pedido.cliente.cidade);
  const municipios = ufComercial && municipioNome
    ? municipiosDaUf(ufComercial).filter(m => nomeNormalizado(m.nome) === municipioNome) : [];
  pedido.cliente.codigoMunicipio = municipios.length === 1 ? municipios[0].codigo : null;
  const enderecoFiscal = destinatarioFiscal?.dados;
  // A cidade do pedido é comercial: nunca é a fonte do endereço do XML.
  // Sem a dependência fiscal, a função pura ainda permite conferir o pedido comercial.
  const destino = destinatarioFiscal === undefined ? ufComercial
    : enderecoFiscal?.codigoMunicipio ? uf(enderecoFiscal.uf) : null;
  const pendencias = [
    { codigo: 'CLIENTE_FISCAL', mensagem: 'Conferir os dados fiscais cadastrados do destinatário. O município comercial do pedido não define o endereço da NF-e.' },
    { codigo: 'CONDICOES_FISCAIS', mensagem: 'Revisar finalidade, contribuinte/consumidor final, frete, descontos, pagamento e eventuais tributos. O total comercial não é o valor fiscal aprovado.' },
    { codigo: 'REVISAO_TRIBUTARIA', mensagem: 'Revisar os perfis observados e aprovar as regras para esta operação, regime e vigência. Nenhum imposto foi calculado.' },
    { codigo: 'EMISSAO_BLOQUEADA', mensagem: 'Esta prévia e o ensaio local não reservam número nem transmitem. A autorização de homologação exige preparação e confirmação separadas.' },
  ];
  for (const p of (preparacao?.pendencias || [])) {
    // Alertas existentes de cadastro; evita duplicar o aviso genérico de emissão.
    if (p.codigo !== 'EMISSAO_EM_DESENVOLVIMENTO') pendencias.push(p);
  }
  if (destinatarioFiscal === undefined && !pedido.cliente.codigoMunicipio) pendencias.push({ codigo: 'MUNICIPIO_PENDENTE', mensagem: 'Não foi possível identificar inequivocamente o município comercial na tabela IBGE.' });
  if (destinatarioFiscal) {
    if (destinatarioFiscal.status === 'disponivel') {
      pendencias.push({ codigo: 'CADASTRO_FISCAL_CLIENTE', mensagem: 'O endereço e os dados do destinatário serão obtidos do cadastro fiscal salvo. Confira antes de autorizar o teste.' });
    } else {
      const msg = destinatarioFiscal.status === 'ausente' ? 'Cadastre os dados fiscais do cliente antes de gerar o XML.'
        : destinatarioFiscal.status === 'indisponivel' ? 'Não foi possível carregar o cadastro fiscal. Tente novamente; o XML não será gerado com dados comerciais.'
        : 'Complete o cadastro fiscal do cliente antes de gerar o XML: '+(destinatarioFiscal.pendencias || []).join(' ');
      pendencias.push({ codigo:'CADASTRO_FISCAL_PENDENTE', mensagem:msg });
    }
    if (enderecoFiscal?.codigoMunicipio && (ufComercial !== enderecoFiscal.uf || String(pedido.cliente.codigoMunicipio || '') !== String(enderecoFiscal.codigoMunicipio))) {
      pendencias.push({ codigo:'ENDERECO_FISCAL_DIFERENTE', mensagem:'Município comercial e destino fiscal são diferentes. O XML utilizará o endereço fiscal cadastrado; o pedido comercial não será alterado. Confira separadamente o local da entrega.' });
      if (ufComercial && ufComercial !== enderecoFiscal.uf) pendencias.push({ codigo:'UF_FISCAL_DIFERENTE', mensagem:'As UFs comercial e fiscal são diferentes. Revise local de entrega e tratamento tributário com a contabilidade; este ensaio não calcula tributos nem informa local de entrega separado.' });
    }
  }
  if (!pedido.situacao) pendencias.push({ codigo: 'SITUACAO_AUSENTE', mensagem: 'Situação do pedido não informada pela origem; revisar antes de emitir.' });

  const linksPorItem = new Map();
  for (const v of preparacao?.vinculos || []) {
    const chave = codigoItem(v.itemLegado);
    if (!chave) continue;
    if (!linksPorItem.has(chave)) linksPorItem.set(chave, []);
    linksPorItem.get(chave).push(v);
  }
  let soma = 0n, somaCompleta = true;
  const itens = pedidoBruto.itens.map((i, index) => {
    const itemLegado = texto(i?.item ?? i?.ITEM, 80);
    const q = decimal(i?.quantidade, 4);
    const preco = decimal(i?.preco, 10);
    const subtotal = decimal(i?.subtotal ?? i?.subtotalitem, 2);
    const calculado = q === null || q <= 0n ? null : multiplicarCentavos(q, preco);
    const alertas = [];
    if (q === null || q <= 0n || preco === null || subtotal === null) alertas.push('Quantidade, preço ou subtotal ausente/inválido na origem.');
    else if (calculado !== subtotal) alertas.push('Subtotal informado diverge da multiplicação (quantidade × preço).');
    if (subtotal === null) somaCompleta = false;
    else soma += subtotal;
    const candidatos = linksPorItem.get(codigoItem(itemLegado)) || [];
    const validos = candidatos.filter(v => v.produtoDisponivel === true && v.produtoId != null);
    let status = 'sem_vinculo', perfil = null;
    if (validos.length === 1) {
      status = 'pendente_revisao';
      perfil = perfilObservado(validos[0]);
      if (!perfil.ncmCadastro) alertas.push('Cadastre o NCM no produto antes de gerar o XML.');
      else if (perfil.ncm && perfil.ncmCadastro !== perfil.ncm) alertas.push('NCM cadastrado difere do observado no XML de referência; confira a classificação.');
      if (!perfil.ncm || !perfil.unidade) alertas.push('NCM ou unidade não informado no perfil observado.');
      if (perfil.ufOrigem !== origem || perfil.ufDestino !== destino || perfil.crt !== texto(dados.crt, 1)) {
        alertas.push('Contexto fiscal desta venda não coincide integralmente com o perfil observado.');
      }
    } else if (validos.length > 1) {
      status = 'ambiguo'; alertas.push('Mais de um perfil ativo para este item; escolha fiscal pendente.');
    } else {
      status = candidatos.length ? 'indisponivel' : 'sem_vinculo';
      alertas.push(candidatos.length ? 'O produto vinculado está inativo ou indisponível.' : 'Sem vínculo explícito com item do legado.');
    }
    return {
      linha: index + 1, itemLegado, descricao: texto(i?.descricao ?? i?.DESCRICAO),
      quantidade: formatar(q, 4), preco: formatar(preco, 10), subtotal: formatar(subtotal, 2),
      subtotalCalculado: formatar(calculado, 2), status, perfil, alertas,
    };
  });
  const totalPedido = decimal(pedido.total, 2);
  const somaItens = somaCompleta ? formatar(soma, 2) : null;
  if (!somaCompleta || totalPedido === null || soma !== totalPedido) {
    pendencias.push({ codigo: 'TOTAL_COMERCIAL_PENDENTE', mensagem: 'A soma dos itens não foi conciliada com o total do pedido. Revise valores, descontos ou acréscimos na origem.' });
  }
  if (itens.some(i => i.status !== 'pendente_revisao')) pendencias.push({ codigo: 'VINCULOS_PENDENTES', mensagem: 'Existem itens sem vínculo inequívoco ou com produto indisponível.' });
  if (itens.some(i => i.alertas.length)) pendencias.push({ codigo: 'ITENS_PENDENTES', mensagem: 'Confira os avisos exibidos nas linhas do pedido.' });
  return {
    status: 'rascunho_conferencia', ambiente: '2', modelo: '55', emissaoHabilitada: false,
    xmlDisponivel: false, persistido: false,
    pedido, ...(destinatarioFiscal !== undefined ? { destinatarioFiscal } : {}), emitente: e ? { razaoSocial: texto(dados.razaoSocial), uf: origem, crt: texto(dados.crt, 1), versao: e.versao } : null,
    operacao: origem && destino ? (origem === destino ? 'interna' : 'interestadual') : null,
    itens, totais: { totalPedido: pedido.total, somaItens, conciliado: somaCompleta && totalPedido !== null && soma === totalPedido, valorNfe: null },
    pendencias,
  };
}

// Ajustes exclusivamente para a NF-e de teste, sem alterar o pedido comercial.
function aplicarAjustes(contexto, ajustes) {
  if (ajustes === undefined) return contexto;
  const r = contexto.rascunho;
  const invalido = msg => erro(msg, 422, 'AJUSTES_FISCAIS_INVALIDOS');
  const objeto = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length === keys.length && Object.keys(v).every(k => keys.includes(k));
  if (!objeto(ajustes, ['revisaoOriginal','itens']) || !Array.isArray(ajustes.itens)) throw invalido('Ajustes fiscais inválidos.');
  if (ajustes.revisaoOriginal !== r.revisaoXml) throw erro('Pedido ou cadastro mudou. Abra novamente a prévia fiscal do pedido.', 409, 'REVISAO_XML');
  if (r.ambiente !== '2' || r.emissaoHabilitada !== false || r.pedido.cancelado || !r.totais.conciliado ||
      !r.itens.length || r.itens.length > 100 || r.itens.length !== ajustes.itens.length ||
      r.itens.some(i => i.subtotal !== i.subtotalCalculado || i.subtotal == null)) {
    throw invalido('Revise os itens e o total comercial antes de ajustar a NF-e de teste.');
  }
  let soma = 0n;
  const linhas = r.itens.map((i, idx) => {
    const a = ajustes.itens[idx];
    if (!objeto(a, ['linha','quantidade','preco']) || a.linha !== i.linha ||
        typeof a.quantidade !== 'string' || typeof a.preco !== 'string') throw invalido('Confira a linha ' + i.linha + '.');
    const q = decimal(a.quantidade,4), p = decimal(a.preco,10);
    if (q === null || p === null || q <= 0n || p <= 0n || q > 99999999999999n || p > 9007199254740991n ||
        Number(formatar(q,4)).toFixed(4) !== formatar(q,4) || Number(formatar(p,10)).toFixed(10) !== formatar(p,10)) {
      throw invalido('Quantidade ou preço inválido na linha ' + i.linha + '.');
    }
    const subtotal = multiplicarCentavos(q,p);
    if (subtotal <= 0n || subtotal > 999999999999999n) throw invalido('Subtotal inválido na linha ' + i.linha + '.');
    soma += subtotal;
    return {...i, original:{quantidade:i.quantidade,preco:i.preco,subtotal:i.subtotal},
      quantidade:formatar(q,4), preco:formatar(p,10), subtotal:formatar(subtotal,2), subtotalCalculado:formatar(subtotal,2)};
  });
  if (soma > 999999999999999n) throw invalido('Total fiscal fora do limite.');
  const canon = {revisaoOriginal:r.revisaoXml,itens:linhas.map(i=>({linha:i.linha,quantidade:i.quantidade,preco:i.preco}))};
  const revisaoXml = createHash('sha256').update(JSON.stringify(canon)).digest('hex');
  return {...contexto, rascunho:{...r, revisaoXml, ajustes:canon, itens:linhas,
    totais:{...r.totais,totalAjustado:formatar(soma,2)},
    pendencias:[...r.pendencias,{codigo:'VALORES_AJUSTADOS',mensagem:'Quantidades e preços da prévia fiscal foram ajustados separadamente do pedido comercial. Confira os valores reais da operação antes de emitir.'}]}};
}

function criarServico({ bridge, obterPreparacao, municipiosDaUf, obterCadastroFiscal } = {}) {
  if (!bridge?.get || typeof obterPreparacao !== 'function' || typeof municipiosDaUf !== 'function') throw new TypeError('Dependências obrigatórias.');
  async function consultar(path, query) {
    try { return await bridge.get(path, query); }
    catch { throw erro('Não foi possível consultar a origem dos pedidos. Tente novamente.', 502, 'LEGADO_INDISPONIVEL'); }
  }
  async function pesquisar(numero) {
    const informado = numeroValido(numero);
    const chave = chaveNumerica(informado);
    async function buscar(filtro) {
      const resposta = await consultar('/api/legado/pedidos', { numero: filtro });
      if (!Array.isArray(resposta?.data)) throw erro('Resposta de pedidos indisponível.', 502, 'LEGADO_INDISPONIVEL');
      return resposta.data.map(resumirPedido).filter(p => p.id && chaveNumerica(p.numero) === chave);
    }
    let resultados = await buscar(informado);
    if (!resultados.length && informado.length < 7) resultados = await buscar(informado.padStart(7, '0'));
    const ids = new Set();
    for (const p of resultados) {
      if (ids.has(p.id)) throw erro('A origem retornou identificadores de pedido duplicados. Revise a pesquisa.', 409, 'PEDIDO_AMBIGUO');
      ids.add(p.id);
    }
    if (resultados.length > MAX_RESULTADOS) throw erro('Há muitos pedidos com este número. Revise a origem.', 409, 'PEDIDO_AMBIGUO');
    return resultados;
  }
  async function gerarContexto(id, numero) {
    const idValido = chaveNumerica(numeroValido(id, 'identificador do pedido'));
    const numeroEsperado = chaveNumerica(numeroValido(numero));
    const resposta = await consultar('/api/legado/pedidos/' + idValido + '/detalhe');
    if (!resposta?.data) throw erro('Pedido não encontrado.', 404, 'PEDIDO_NAO_ENCONTRADO');
    const pedido = resumirPedido(resposta.data);
    if (pedido.id !== idValido || chaveNumerica(pedido.numero) !== numeroEsperado) {
      throw erro('O pedido retornado não coincide com a seleção. Pesquise novamente.', 409, 'PEDIDO_DIVERGENTE');
    }
    if (pedido.cancelado) throw erro('Pedido cancelado não pode gerar rascunho fiscal.', 409, 'PEDIDO_CANCELADO');
    const preparacao = await obterPreparacao();
    let destinatarioFiscal;
    if (typeof obterCadastroFiscal === 'function') {
      try {
        const fiscal = pedido.cliente.codigo ? await obterCadastroFiscal(pedido.cliente.codigo) : null;
        destinatarioFiscal = prepararDestinatarioFiscal(fiscal, municipiosDaUf);
      } catch { destinatarioFiscal = { status:'indisponivel' }; }
    }
    const rascunho = criarRascunho({ pedidoBruto: resposta.data, preparacao, municipiosDaUf, destinatarioFiscal });
    const emitente = preparacao?.emitente?.dados;
    rascunho.revisaoXml = createHash('sha256').update(JSON.stringify({ rascunho, emitente })).digest('hex');
    return { rascunho, emitente };
  }
  return { pesquisar, gerar: async (id, numero) => (await gerarContexto(id, numero)).rascunho, gerarContexto };
}
module.exports = { criarServico, criarRascunho, decimal, formatar, multiplicarCentavos, aplicarAjustes };


