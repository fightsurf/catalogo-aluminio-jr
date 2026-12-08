'use strict';

(() => {
  const byId = id => document.getElementById(id);
  const form = byId('formXml');
  const arquivo = byId('arquivo');
  const botao = byId('analisar');
  const limpar = byId('limpar');
  const mensagem = byId('mensagem');
  const resultado = byId('resultado');
  const LIMITE_XML = 5 * 1024 * 1024;
  // Apenas referências oficiais fixas do serviço; nenhum link é extraído do XML.
  const FONTES_PERMITIDAS = new Set([
    'https://moc.sped.fazenda.pr.gov.br/NFe_NFCe/Leiaute.html',
    'https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html',
    'https://www.confaz.fazenda.gov.br/legislacao/ajustes/2005/AJ007_05',
  ]);
  let requisicao = null;

  function texto(value, fallback = 'Não informado') {
    return value === null || value === undefined || value === '' ? fallback : String(value);
  }
  function elemento(tag, value, className) {
    const el = document.createElement(tag);
    if (value !== undefined) el.textContent = texto(value);
    if (className) el.className = className;
    return el;
  }
  // Formata a representação decimal sem passar o valor por ponto flutuante.
  function decimal(value, casasMinimas = 0) {
    if (value === null || value === undefined || value === '') return 'Não informado';
    const raw = String(value);
    if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return raw;
    const [inteiro, fracao = ''] = raw.split('.');
    const parteDecimal = fracao.padEnd(casasMinimas, '0');
    return inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (parteDecimal ? ',' + parteDecimal : '');
  }
  function dinheiro(value) {
    return value === null || value === undefined || value === '' ? 'Não informado' : 'R$ ' + decimal(value, 2);
  }
  function percentual(value) {
    return value === null || value === undefined || value === '' ? 'Não informado' : decimal(value) + '%';
  }
  function data(value) {
    const raw = texto(value);
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}:\d{2}))?/.exec(raw);
    return match ? match[3] + '/' + match[2] + '/' + match[1] + (match[4] ? ' às ' + match[4] : '') : raw;
  }
  function codigo(value, mapa) {
    if (value === null || value === undefined || value === '') return 'Não informado';
    const label = Object.prototype.hasOwnProperty.call(mapa, String(value)) ? mapa[String(value)] : '';
    return label ? label + ' (' + value + ')' : String(value);
  }
  function campo(dl, label, value, wide = false) {
    const group = elemento('div', undefined, wide ? 'wide' : '');
    group.append(elemento('dt', label), elemento('dd', value));
    dl.append(group);
  }
  function campos(target, fields) {
    const dl = typeof target === 'string' ? byId(target) : target;
    dl.replaceChildren();
    for (const [label, value, wide] of fields) campo(dl, label, value, wide);
    return dl;
  }
  function resumo(label, value) {
    const card = elemento('div', undefined, 'summary-card');
    card.append(elemento('span', label), elemento('strong', value));
    return card;
  }
  function informar(value, erro = false) {
    mensagem.textContent = value;
    mensagem.className = 'message' + (erro ? ' error' : '');
    mensagem.hidden = !value;
    mensagem.setAttribute('role', erro ? 'alert' : 'status');
  }
  function ocupado(active) {
    botao.disabled = active;
    arquivo.disabled = active;
    botao.textContent = active ? 'Analisando XML…' : 'Analisar XML';
    form.setAttribute('aria-busy', String(active));
  }
  function limparResultado() {
    window.dispatchEvent(new CustomEvent('fiscal:xml-limpo'));
    resultado.hidden = true;
    for (const id of ['resumoNota', 'identificacao', 'emitente', 'destinatario', 'verificacoesPendentes',
      'verificacoesConferem', 'itens', 'totais', 'complementos', 'dadosExtraidos']) byId(id).replaceChildren();
    for (const id of ['protocoloTitulo', 'protocoloDetalhe', 'ambiente', 'quantidadeItens', 'resumoVerificacoes']) byId(id).textContent = '';
  }
  function mostrarPessoa(id, pessoa, emitente) {
    const p = pessoa || {};
    const endereco = p.endereco || {};
    const local = [endereco.xMun, endereco.UF].filter(Boolean).join(' / ');
    const rua = [endereco.xLgr, endereco.nro, endereco.xCpl, endereco.xBairro].filter(Boolean).join(', ');
    const rows = [['Nome', p.nome, true], ['CNPJ / CPF', p.cnpj || p.cpf], ['Inscrição estadual', p.ie]];
    if (emitente) rows.push(['Regime informado', codigo(p.crt, {'1': 'Simples Nacional', '2': 'Simples com excesso do sublimite', '3': 'Regime normal', '4': 'MEI'}), true]);
    else rows.push(['Indicador de IE', codigo(p.indicadorIE, {'1': 'Contribuinte', '2': 'Contribuinte isento', '9': 'Não contribuinte'}), true]);
    rows.push(['Município / UF', local], ['CEP', endereco.CEP], ['Endereço', rua, true]);
    campos(id, rows);
  }
  function mostrarVerificacoes(lista) {
    const all = Array.isArray(lista) ? lista : [];
    const conferidas = all.filter(v => v.resultado === 'confere');
    const pendentes = all.filter(v => v.resultado !== 'confere');
    const divergencias = all.filter(v => v.resultado === 'diverge').length;
    byId('resumoVerificacoes').textContent = conferidas.length + ' conferidas · ' + divergencias + ' divergências';
    byId('tituloConferencias').textContent = 'Ver conferências concluídas (' + conferidas.length + ')';
    byId('conferenciasConcluidas').hidden = !conferidas.length;
    byId('conferenciasConcluidas').open = false;
    function linha(v) {
      const classe = v.resultado === 'confere' ? 'ok' : v.resultado === 'diverge' || v.nivel === 'erro' ? 'error' : v.nivel === 'info' ? 'info' : '';
      const titulo = v.resultado === 'confere' ? 'Conferido no arquivo' : v.resultado === 'diverge' ? 'Divergência' : 'Ponto para revisar';
      const li = elemento('li', undefined, classe);
      li.append(elemento('span', titulo, 'check-label'), elemento('p', v.mensagem));
      const detalhes = [];
      if (v.campo) detalhes.push('Campo: ' + texto(v.campo));
      if (v.esperado !== undefined && v.esperado !== null) detalhes.push('Esperado: ' + texto(v.esperado));
      if (v.encontrado !== undefined && v.encontrado !== null) detalhes.push('Encontrado: ' + texto(v.encontrado));
      if (detalhes.length) li.append(elemento('p', detalhes.join(' · '), 'check-values'));
      if (typeof v.fonte === 'string' && v.fonte.startsWith('https://') && FONTES_PERMITIDAS.has(v.fonte)) {
        const link = elemento('a', 'Consultar fonte oficial', 'official-source');
        link.href = v.fonte;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        li.append(link);
      }
      return li;
    }
    const pendentesEl = byId('verificacoesPendentes');
    pendentesEl.replaceChildren(...pendentes.map(linha));
    if (!pendentes.length) pendentesEl.append(elemento('li', 'Nenhum ponto adicional foi apontado pelas conferências locais. Isso não equivale à validação fiscal ou à consulta da SEFAZ.', 'info'));
    byId('verificacoesConferem').replaceChildren(...conferidas.map(linha));
  }
  function cardImposto(title, rows, wide = false) {
    const card = elemento('section', undefined, 'tax-card' + (wide ? ' wide' : ''));
    const dl = elemento('dl', undefined, 'data-grid');
    card.append(elemento('h4', title), campos(dl, rows));
    return card;
  }
  function mostrarItem(item, index) {
    const card = elemento('article', undefined, 'card');
    const title = elemento('div', undefined, 'product-title');
    const heading = elemento('div');
    heading.append(elemento('h3', item.descricao), elemento('p', 'Código no XML: ' + texto(item.codigo)));
    title.append(elemento('span', item.numero || String(index + 1), 'item-index'), heading);
    card.append(title);
    const dl = elemento('dl', undefined, 'data-grid');
    campos(dl, [
      ['NCM', item.ncm], ['CFOP', item.cfop], ['CEST', item.cest],
      ['Quantidade', decimal(item.quantidade) + (item.unidade ? ' ' + item.unidade : '')],
      ['Valor unitário', dinheiro(item.valorUnitario)], ['Total dos produtos', dinheiro(item.valorProdutos)],
    ]);
    card.append(dl);
    const details = elemento('details', undefined, 'details-block');
    details.open = index === 0;
    details.append(elemento('summary', 'Ver códigos e valores dos impostos'));
    const taxes = elemento('div', undefined, 'tax-grid');
    const icms = item.icms || {};
    taxes.append(cardImposto('ICMS', [
      ['Grupo informado', icms.tipo], ['Origem', item.origem ?? icms.orig],
      ['CSOSN / CST', item.csosn || item.cstIcms || icms.CSOSN || icms.CST],
      ['Base de cálculo', dinheiro(icms.vBC)], ['Alíquota', percentual(icms.pICMS)], ['Valor', dinheiro(icms.vICMS)],
    ]));
    const ipi = item.ipi || {};
    taxes.append(cardImposto('IPI', [
      ['CST', ipi.CST], ['Enquadramento', ipi.cEnq], ['Base de cálculo', dinheiro(ipi.vBC)],
      ['Alíquota percentual', percentual(ipi.pIPI)], ['Quantidade por unidade', decimal(ipi.qUnid)],
      ['Valor por unidade', dinheiro(ipi.vUnid)], ['Valor', dinheiro(ipi.vIPI)],
    ]));
    for (const [titleTax, obj, amount, rate] of [['PIS', item.pis || {}, 'vPIS', 'pPIS'], ['COFINS', item.cofins || {}, 'vCOFINS', 'pCOFINS']]) {
      taxes.append(cardImposto(titleTax, [
        ['CST', obj.CST], ['Base de cálculo', dinheiro(obj.vBC)], ['Alíquota percentual', percentual(obj[rate])],
        ['Quantidade da base', decimal(obj.qBCProd)], ['Alíquota por unidade', dinheiro(obj.vAliqProd)], ['Valor', dinheiro(obj[amount])],
      ]));
    }
    if (item.ibsCbs) {
      const ibs = item.ibsCbs;
      const group = ibs.gIBSCBS || {};
      taxes.append(cardImposto('IBS e CBS', [
        ['CST', ibs.CST], ['Classificação tributária', ibs.cClassTrib], ['Base de cálculo', dinheiro(group.vBC)],
        ['IBS estadual · alíquota', percentual(group.gIBSUF?.pIBSUF)], ['IBS estadual · valor', dinheiro(group.gIBSUF?.vIBSUF)],
        ['IBS municipal · alíquota', percentual(group.gIBSMun?.pIBSMun)], ['IBS municipal · valor', dinheiro(group.gIBSMun?.vIBSMun)],
        ['IBS total', dinheiro(group.vIBS)], ['CBS · alíquota', percentual(group.gCBS?.pCBS)], ['CBS · valor', dinheiro(group.gCBS?.vCBS)],
      ], true));
    } else {
      const absent = elemento('p', 'O grupo IBS/CBS não foi informado neste item.', 'hint');
      taxes.append(absent);
    }
    details.append(taxes);
    card.append(details);
    return card;
  }
  function mostrarComplementos(a) {
    const el = byId('complementos');
    el.replaceChildren();
    const pagamentos = elemento('section', undefined, 'subsection');
    pagamentos.append(elemento('h3', 'Pagamento'));
    const formas = {'01': 'Dinheiro', '02': 'Cheque', '03': 'Cartão de crédito', '04': 'Cartão de débito', '14': 'Duplicata mercantil', '15': 'Boleto bancário', '16': 'Depósito bancário', '17': 'PIX', '18': 'Transferência bancária / carteira digital', '90': 'Sem pagamento', '99': 'Outros'};
    const lista = Array.isArray(a.pagamentos) ? a.pagamentos : [];
    if (!lista.length) pagamentos.append(elemento('p', 'Não informado.'));
    for (const pag of lista) {
      const dl = elemento('dl', undefined, 'data-grid');
      pagamentos.append(campos(dl, [['Forma', codigo(pag.tPag, formas)], ['Valor', dinheiro(pag.vPag)], ['Condição', codigo(pag.indPag, {'0': 'À vista', '1': 'A prazo'})]]));
    }
    if (a.troco !== null && a.troco !== undefined && a.troco !== '') {
      pagamentos.append(campos(elemento('dl', undefined, 'data-grid'), [['Troco informado', dinheiro(a.troco)]]));
    }
    el.append(pagamentos);
    const transporte = elemento('section', undefined, 'subsection');
    transporte.append(elemento('h3', 'Transporte'));
    const t = a.transporte || {};
    const transportadora = t.transporta || {};
    const volumes = Array.isArray(t.vol) ? t.vol : t.vol ? [t.vol] : [];
    const dl = elemento('dl', undefined, 'data-grid');
    transporte.append(campos(dl, [['Modalidade do frete', codigo(t.modFrete, {'0': 'Por conta do remetente', '1': 'Por conta do destinatário', '2': 'Por conta de terceiros', '3': 'Próprio do remetente', '4': 'Próprio do destinatário', '9': 'Sem transporte'})], ['Transportador', transportadora.xNome], ['Documento do transportador', transportadora.CNPJ || transportadora.CPF]]));
    volumes.forEach((vol, i) => {
      const volumeDl = elemento('dl', undefined, 'data-grid');
      transporte.append(campos(volumeDl, [['Volumes · grupo ' + (i + 1), decimal(vol.qVol)], ['Peso líquido (kg)', decimal(vol.pesoL)], ['Peso bruto (kg)', decimal(vol.pesoB)]]));
    });
    el.append(transporte);
    const inter = a.intermediador;
    if (inter) {
      const sec = elemento('section', undefined, 'subsection');
      sec.append(elemento('h3', 'Intermediador informado'));
      sec.append(campos(elemento('dl', undefined, 'data-grid'), [['CNPJ', inter.CNPJ], ['Identificação cadastral', inter.idCadIntTran]]));
      el.append(sec);
    }
    const adic = a.informacoesAdicionais || {};
    for (const [title, value] of [['Informações complementares', adic.infCpl], ['Informações de interesse do Fisco', adic.infAdFisco]]) {
      if (value) {
        const sec = elemento('section', undefined, 'subsection');
        sec.append(elemento('h3', title), elemento('p', value));
        el.append(sec);
      }
    }
  }
  function mostrar(a) {
    limparResultado();
    const n = a.nota || {};
    const total = a.totais?.icms || {};
    const ibs = a.totais?.ibsCbs || {};
    const items = Array.isArray(a.itens) ? a.itens : [];
    byId('note-title').textContent = 'NF-e ' + texto(n.numero) + ' · série ' + texto(n.serie);
    byId('ambiente').textContent = codigo(n.ambiente, {'1': 'Produção', '2': 'Homologação'});
    const origem = a.emitente?.endereco?.UF;
    const destino = a.destinatario?.endereco?.UF;
    byId('resumoNota').append(resumo('Valor da nota', dinheiro(total.vNF)), resumo('Emissão', data(n.emissao)),
      resumo('Origem / destino', texto(origem, '—') + ' → ' + texto(destino, '—')), resumo('Linhas de produtos', String(items.length)));
    campos('identificacao', [['Chave de acesso', n.chave, true], ['Natureza da operação', n.naturezaOperacao, true],
      ['Modelo / versão', texto(n.modelo) + ' / ' + texto(n.versao)], ['Operação', codigo(n.tipoOperacao, {'0': 'Entrada', '1': 'Saída'})],
      ['Destino', codigo(n.destinoOperacao, {'1': 'Interna', '2': 'Interestadual', '3': 'Exterior'})]]);
    const prot = a.protocolo;
    if (prot) {
      byId('protocoloTitulo').textContent = 'Protocolo no arquivo: ' + texto(prot.motivo) + ' (' + texto(prot.codigo) + ')';
      byId('protocoloDetalhe').textContent = 'Número ' + texto(prot.numero) + ' · Recebido em ' + data(prot.recebimento);
    } else {
      byId('protocoloTitulo').textContent = 'O arquivo não contém protocolo de autorização.';
      byId('protocoloDetalhe').textContent = 'Os dados extraídos não demonstram a autorização desta NF-e.';
    }
    mostrarPessoa('emitente', a.emitente, true);
    mostrarPessoa('destinatario', a.destinatario, false);
    mostrarVerificacoes(a.verificacoes);
    byId('quantidadeItens').textContent = items.length + (items.length === 1 ? ' item' : ' itens');
    const fragment = document.createDocumentFragment();
    items.forEach((item, index) => fragment.append(mostrarItem(item, index)));
    byId('itens').append(fragment);
    campos('totais', [
      ['Produtos', dinheiro(total.vProd)], ['Frete', dinheiro(total.vFrete)], ['Seguro', dinheiro(total.vSeg)],
      ['Descontos', dinheiro(total.vDesc)], ['Outras despesas', dinheiro(total.vOutro)], ['ICMS', dinheiro(total.vICMS)],
      ['ICMS-ST', dinheiro(total.vST)], ['IPI', dinheiro(total.vIPI)], ['PIS', dinheiro(total.vPIS)], ['COFINS', dinheiro(total.vCOFINS)],
      ['IBS', dinheiro(ibs.gIBS?.vIBS)], ['CBS', dinheiro(ibs.gCBS?.vCBS)], ['Total da NF-e', dinheiro(total.vNF)],
      ['Valor aproximado dos tributos', dinheiro(total.vTotTrib)],
    ]);
    if (a.totais?.valorTotalRTC !== null && a.totais?.valorTotalRTC !== undefined && a.totais?.valorTotalRTC !== '') {
      campo(byId('totais'), 'Total geral informado (vNFTot)', dinheiro(a.totais.valorTotalRTC));
    }
    mostrarComplementos(a);
    byId('dadosExtraidos').textContent = JSON.stringify(a, null, 2);
    resultado.hidden = false;
    window.dispatchEvent(new CustomEvent('fiscal:xml-analisado', { detail: a }));
  }

  arquivo.addEventListener('change', () => { limparResultado(); informar(''); });
  limpar.addEventListener('click', () => {
    if (requisicao) requisicao.abort();
    requisicao = null;
    form.reset();
    limparResultado();
    informar('');
    ocupado(false);
    arquivo.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const file = arquivo.files?.[0];
    if (!file) return informar('Selecione um arquivo XML de NF-e.', true);
    if (file.size > LIMITE_XML) return informar('O XML deve ter no máximo 5 MB.', true);
    if (!file.size) return informar('O arquivo selecionado está vazio.', true);
    if (!/\.xml$/i.test(file.name)) return informar('Selecione o arquivo XML original da NF-e.', true);
    if (requisicao) return;
    const control = new AbortController();
    requisicao = control;
    limparResultado();
    ocupado(true);
    informar('Conferindo os dados do XML…');
    const formData = new FormData();
    formData.append('arquivo', file);
    try {
      const response = await fetch('/api/fiscal/nfe/analisar-xml', {
        method: 'POST', body: formData, credentials: 'same-origin', headers: { Accept: 'application/json' },
        cache: 'no-store', signal: control.signal,
      });
      let body;
      try { body = await response.json(); } catch { throw new Error('O servidor retornou uma resposta inesperada. Recarregue a página e tente novamente.'); }
      if (response.status === 401) throw new Error('Sua sessão expirou. Volte ao sistema, faça login e abra esta página novamente.');
      if (!response.ok || body.ok !== true) throw new Error(body.erro || 'Não foi possível analisar o XML.');
      if (!body.analise || typeof body.analise !== 'object') throw new Error('O servidor não retornou os dados da análise.');
      if (requisicao !== control) return;
      mostrar(body.analise);
      informar('Leitura concluída. Confira abaixo os dados e os pontos para revisar.');
      resultado.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (error) {
      if (error.name !== 'AbortError' && requisicao === control) informar(error.message || 'Falha de conexão. Tente novamente.', true);
    } finally {
      if (requisicao === control) {
        requisicao = null;
        ocupado(false);
      }
    }
  });
})();
