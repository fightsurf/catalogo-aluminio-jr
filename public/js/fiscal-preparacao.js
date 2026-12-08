'use strict';

(() => {
  const BASE = '/api/fiscal/nfe/preparacao';
  const $ = id => document.getElementById(id);
  const form = $('empresaFiscalForm');
  const fieldset = $('empresaFiscalCampos');
  const labels = {
    cnpj: 'CNPJ', razaoSocial: 'Razão social', nomeFantasia: 'Nome fantasia', ie: 'Inscrição estadual', crt: 'Regime tributário',
    'endereco.logradouro': 'Logradouro', 'endereco.numero': 'Número', 'endereco.complemento': 'Complemento',
    'endereco.bairro': 'Bairro', 'endereco.codigoMunicipio': 'Código IBGE', 'endereco.municipio': 'Município',
    'endereco.uf': 'UF', 'endereco.cep': 'CEP', serieHomologacao: 'Série para homologação',
    numeroInicialHomologacao: 'Número inicial para homologação', regimeIbsCbs: 'Enquadramento IBS/CBS', vigenciaInicio: 'Início da vigência',
  };
  const state = { emitente: null, vinculos: [], analise: null, loaded: false, loading: false, saving: false, pendingLinks: 0, dirty: false, baseline: null, rows: new Map() };
  const text = value => value == null || value === '' ? 'Não informado' : String(value);
  const cleanDocument = value => String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  function el(tag, content, className) {
    const node = document.createElement(tag);
    if (content !== undefined) node.textContent = text(content);
    if (className) node.className = className;
    return node;
  }
  function message(target, value, error = false) {
    const node = typeof target === 'string' ? $(target) : target;
    node.textContent = value;
    node.className = 'message' + (error ? ' error' : '');
    node.hidden = !value;
    node.setAttribute('role', error ? 'alert' : 'status');
  }
  async function request(path, options = {}) {
    const response = await fetch(BASE + path, { credentials: 'same-origin', cache: 'no-store', ...options });
    let body;
    try { body = await response.json(); }
    catch { throw new Error('O servidor retornou uma resposta inesperada. Tente novamente.'); }
    if (!response.ok || body.ok !== true) {
      const error = new Error(response.status === 401 ? 'Sua sessão expirou. Faça login novamente.' : body.erro || body.message || 'Não foi possível concluir a operação.');
      error.status = response.status;
      throw error;
    }
    return body;
  }
  function put(path, body) {
    return request(path, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Fiscal-Request': '1' }, body: JSON.stringify(body) });
  }
  function flat(data) {
    const d = data || {};
    return Object.fromEntries(Object.keys(labels).map(key => {
      const value = key.startsWith('endereco.') ? d.endereco?.[key.slice(9)] : d[key];
      return [key, value == null ? '' : String(value)];
    }));
  }
  function writeForm(data) {
    const values = flat(data);
    for (const key of Object.keys(labels)) form.elements.namedItem(key).value = values[key] || (key === 'regimeIbsCbs' ? 'nao_definido' : '');
  }
  function readForm() {
    const data = { endereco: {} };
    for (const key of Object.keys(labels)) {
      let value = form.elements.namedItem(key).value.trim();
      if (key === 'cnpj') value = cleanDocument(value);
      if (key === 'endereco.cep') value = value.replace(/\D/g, '');
      if (key === 'ie') value = /^[\d.\-/\s]+$/.test(value) ? value.replace(/\D/g, '') : value.toUpperCase();
      if (key.startsWith('endereco.')) data.endereco[key.slice(9)] = value || null;
      else data[key] = value || null;
    }
    data.regimeIbsCbs = data.regimeIbsCbs || 'nao_definido';
    return data;
  }
  function canLink() {
    return state.loaded && !state.loading && !state.saving && !state.pendingLinks && !state.dirty && !!state.emitente
      && !!state.analise?.emitente?.cnpj
      && cleanDocument(state.emitente.dados?.cnpj) === cleanDocument(state.analise.emitente.cnpj);
  }
  function availability() {
    fieldset.disabled = !state.loaded || state.loading || state.saving || !!state.pendingLinks;
    $('recarregarPreparacao').disabled = state.loading || state.saving || !!state.pendingLinks;
    $('preencherEmpresaXml').disabled = !state.loaded || state.loading || state.saving || !!state.pendingLinks || !state.analise?.emitente;
    $('salvarEmpresaFiscal').textContent = state.saving ? 'Salvando cadastro…' : 'Salvar cadastro da empresa';
    for (const row of state.rows.values()) if (row.button) row.button.disabled = !canLink() || !row.selected || row.busy || row.ambiguous;
  }
  function describeCompany() {
    if (!state.emitente) $('empresaSituacao').textContent = state.loaded ? 'Cadastro ainda não salvo' : 'Cadastro indisponível';
    else $('empresaSituacao').textContent = 'Rascunho salvo · revisão tributária pendente';
  }
  function recentChanges(previous, current) {
    const list = $('empresaAlteracoesLista');
    list.replaceChildren();
    const before = previous || {};
    const after = flat(current);
    const changed = Object.keys(labels).filter(key => before[key] !== after[key]);
    for (const key of changed) {
      const group = el('div');
      group.append(el('dt', labels[key]), el('dd', 'Salvo agora: ' + text(after[key])));
      list.append(group);
    }
    $('empresaAlteracoesRecentes').hidden = !changed.length;
    $('empresaAlteracoesRecentes').open = !!changed.length;
    return changed.length;
  }
  function renderSavedLinks() {
    const target = $('vinculosSalvosLista');
    target.replaceChildren();
    $('vinculosSalvosTitulo').textContent = 'Vínculos cadastrados (' + state.vinculos.length + ')';
    if (!state.vinculos.length) { target.append(el('p', 'Nenhum vínculo cadastrado.', 'hint')); return; }
    const list = el('div', undefined, 'fiscal-saved-list');
    for (const link of state.vinculos) {
      const row = el('div', undefined, 'fiscal-saved-row');
      row.append(el('strong', text(link.codigoExterno) + ' → ' + (link.produtoNome ? text(link.produtoNome) : 'Produto indisponível')),
        el('p', 'NCM observado: ' + text(link.perfil?.ncm) + ' · CFOP observado: ' + text(link.perfil?.cfopObservado)),
        el('p', 'Revisão tributária pendente', 'hint'));
      if (link.produtoDisponivel === false) row.append(el('p', 'O produto foi excluído ou está inativo. Selecione um produto disponível para atualizar este vínculo.', 'hint'));
      list.append(row);
    }
    target.append(list);
  }
  function renderPending(list) {
    const target = $('preparacaoPendencias');
    target.replaceChildren();
    for (const pending of Array.isArray(list) ? list : []) {
      target.append(el('li', pending.mensagem));
    }
  }
  async function refreshPending() {
    try { const body = await request('/'); renderPending(body.pendencias); }
    catch { message('preparacaoMensagem', 'Os dados foram salvos, mas o resumo das pendências não pôde ser atualizado. Use “Recarregar dados salvos”.'); }
  }
  async function load({ preserve = false } = {}) {
    if (state.loading || state.saving || state.pendingLinks) return;
    state.loading = true;
    availability();
    message('preparacaoMensagem', 'Carregando dados fiscais salvos…');
    try {
      const previous = state.baseline;
      const body = await request('/');
      state.emitente = body.emitente || null;
      state.vinculos = Array.isArray(body.vinculos) ? body.vinculos : [];
      state.loaded = true;
      if (!preserve || !state.dirty) {
        writeForm(state.emitente?.dados);
        state.dirty = false;
        $('empresaAlteracoesRecentes').hidden = true;
        message('preparacaoMensagem', 'Cadastros carregados. Ambiente de homologação; emissão ainda indisponível.');
      } else {
        const changes = recentChanges(previous, state.emitente?.dados);
        message('preparacaoMensagem', changes
          ? 'O cadastro salvo foi atualizado. Sua edição foi mantida. Compare as alterações abaixo antes de salvar.'
          : 'Dados salvos recarregados. Sua edição no formulário foi mantida.');
      }
      state.baseline = flat(state.emitente?.dados);
      describeCompany();
      renderPending(body.pendencias);
      renderSavedLinks();
      renderXmlRows();
    } catch (error) {
      message('preparacaoMensagem', error.message || 'Não foi possível carregar a preparação fiscal.', true);
      describeCompany();
    } finally { state.loading = false; availability(); }
  }
  function observedProfile(analysis, item) {
    const g = item.ibsCbs?.gIBSCBS;
    const fields = {
      descricaoXml: item.descricao, ncm: item.ncm, cest: item.cest, origem: item.origem,
      unidadeComercial: item.unidade, unidadeTributavel: item.produto?.uTrib, gtin: item.gtin,
      cfopObservado: item.cfop, csosnObservado: item.csosn, cstIcmsObservado: item.cstIcms,
      cstIpiObservado: item.ipi?.CST, cEnqIpiObservado: item.ipi?.cEnq, cstPisObservado: item.pis?.CST,
      cstCofinsObservado: item.cofins?.CST, cstIbsCbsObservado: item.ibsCbs?.CST, cClassTribObservada: item.ibsCbs?.cClassTrib,
      pIBSUFObservada: g?.gIBSUF?.pIBSUF, pIBSMunObservada: g?.gIBSMun?.pIBSMun, pCBSObservada: g?.gCBS?.pCBS,
      crtObservado: analysis.emitente?.crt, ufOrigemObservada: analysis.emitente?.endereco?.UF,
      ufDestinoObservado: analysis.destinatario?.endereco?.UF, dataEmissaoObservada: analysis.nota?.emissao,
      fonteSha256: analysis.arquivo?.sha256,
    };
    return Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value == null || value === '' ? null : String(value)]));
  }
  function findSaved(code) { return state.vinculos.find(link => link.codigoExterno === code); }
  function profileDetails(profile) {
    const details = el('details', undefined, 'details-block');
    details.append(el('summary', 'Dados fiscais observados que serão guardados'));
    const values = [
      ['NCM', profile.ncm], ['CEST', profile.cest], ['Origem', profile.origem], ['Unidade comercial', profile.unidadeComercial],
      ['Unidade tributável', profile.unidadeTributavel], ['GTIN', profile.gtin], ['CFOP', profile.cfopObservado],
      ['CSOSN / CST do ICMS', profile.csosnObservado || profile.cstIcmsObservado], ['CST do IPI', profile.cstIpiObservado],
      ['Enquadramento IPI', profile.cEnqIpiObservado], ['CST do PIS', profile.cstPisObservado], ['CST da COFINS', profile.cstCofinsObservado],
      ['CST do IBS/CBS', profile.cstIbsCbsObservado], ['Classificação IBS/CBS', profile.cClassTribObservada],
      ['IBS estadual (%)', profile.pIBSUFObservada], ['IBS municipal (%)', profile.pIBSMunObservada], ['CBS (%)', profile.pCBSObservada],
      ['UF de origem', profile.ufOrigemObservada], ['UF de destino', profile.ufDestinoObservado],
    ];
    const dl = el('dl', undefined, 'data-grid');
    for (const [label, value] of values) { const group = el('div'); group.append(el('dt', label), el('dd', value)); dl.append(group); }
    details.append(dl);
    return details;
  }
  function selectedLabel(product) {
    if (!product) return 'Nenhum produto selecionado.';
    return text(product.nome) + ' · ID ' + text(product.id) + (product.itemLegado == null ? '' : ' · Código no legado: ' + text(product.itemLegado));
  }
  function renderXmlRows() {
    const target = $('produtosXmlPreparacao');
    target.replaceChildren();
    message('vinculosFiscalMensagem', '');
    if (!state.analise) { target.append(el('p', 'Os produtos aparecerão aqui depois da análise de um XML.', 'hint')); return; }
    if (!state.emitente) message('vinculosFiscalMensagem', 'Salve primeiro o cadastro da empresa para vincular os produtos.');
    else if (cleanDocument(state.emitente.dados?.cnpj) !== cleanDocument(state.analise.emitente?.cnpj)) {
      message('vinculosFiscalMensagem', 'O CNPJ do emitente deste XML é diferente do cadastro salvo. Os vínculos não podem ser gravados para outra empresa.', true);
    }
    const groups = new Map();
    for (const item of state.analise.itens || []) {
      const code = item.codigo == null ? '' : String(item.codigo);
      const profile = observedProfile(state.analise, item);
      if (!groups.has(code)) groups.set(code, { item, profile, ambiguous: !code });
      else if (JSON.stringify(groups.get(code).profile) !== JSON.stringify(profile)) groups.get(code).ambiguous = true;
    }
    for (const [code, group] of groups) {
      const saved = findSaved(code);
      let row = state.rows.get(code);
      if (!row) {
        row = { selected: saved && saved.produtoId != null && saved.produtoDisponivel !== false
          ? { id: saved.produtoId, nome: saved.produtoNome, itemLegado: saved.itemLegado } : null, busy: false, searchTerm: '', searchId: 0 };
        state.rows.set(code, row);
      }
      if (saved?.produtoDisponivel === false && String(row.selected?.id) === String(saved.produtoId)) row.selected = null;
      row.profile = group.profile;
      row.ambiguous = group.ambiguous;
      const card = el('article', undefined, 'fiscal-product');
      card.append(el('h3', group.item.descricao), el('p', 'Código no XML: ' + text(code), 'hint'));
      if (saved?.produtoDisponivel === false) card.append(el('p', 'O vínculo salvo aponta para um produto indisponível. Busque e selecione um produto ativo.', 'hint'));
      if (row.ambiguous) card.append(el('p', code
        ? 'Este código aparece com dados fiscais diferentes no mesmo XML. Use uma amostra sem essa ambiguidade para guardar o vínculo.'
        : 'Este item não possui código externo. O vínculo não pode ser salvo.', 'hint'));
      const search = el('div', undefined, 'fiscal-product-search');
      const input = el('input');
      input.type = 'search'; input.maxLength = 80; input.placeholder = 'Nome ou ID do produto no sistema';
      input.setAttribute('aria-label', 'Buscar produto correspondente a ' + text(code)); input.value = row.searchTerm;
      const buttonSearch = el('button', 'Buscar produto', 'button secondary'); buttonSearch.type = 'button';
      search.append(input, buttonSearch);
      const options = el('ul', undefined, 'fiscal-product-results');
      const selected = el('p', selectedLabel(row.selected), 'fiscal-product-selection');
      const actions = el('div', undefined, 'actions');
      const save = el('button', saved ? 'Atualizar vínculo e dados observados' : 'Salvar vínculo e dados observados', 'button primary'); save.type = 'button';
      row.button = save;
      const rowMessage = el('div', '', 'message'); rowMessage.hidden = true; rowMessage.setAttribute('aria-live', 'polite');
      async function searchProducts() {
        const query = input.value.trim(); row.searchTerm = query;
        if (query.length < 2 && !/^\d+$/.test(query)) { message(rowMessage, 'Digite ao menos duas letras ou o ID do produto.', true); return; }
        const token = ++row.searchId;
        buttonSearch.disabled = true; options.replaceChildren(); message(rowMessage, 'Buscando produtos…');
        try {
          const body = await request('/produtos?busca=' + encodeURIComponent(query));
          if (state.rows.get(code) !== row || token !== row.searchId || !card.isConnected) return;
          const products = Array.isArray(body.produtos) ? body.produtos : [];
          if (!products.length) { message(rowMessage, 'Nenhum produto encontrado. Tente parte do nome ou o ID.'); return; }
          message(rowMessage, 'Escolha o produto que corresponde a este item.');
          for (const product of products) {
            const option = el('li'); const choice = el('button', selectedLabel(product)); choice.type = 'button';
            choice.addEventListener('click', () => { row.selected = product; selected.textContent = selectedLabel(product); options.replaceChildren(); message(rowMessage, 'Produto selecionado. Confira e salve o vínculo.'); availability(); });
            option.append(choice); options.append(option);
          }
        } catch (error) { if (token === row.searchId && card.isConnected) message(rowMessage, error.message, true); }
        finally { if (token === row.searchId) buttonSearch.disabled = false; }
      }
      input.addEventListener('input', () => { row.searchTerm = input.value; row.searchId++; options.replaceChildren(); buttonSearch.disabled = false; });
      input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); searchProducts(); } });
      buttonSearch.addEventListener('click', searchProducts);
      save.addEventListener('click', async () => {
        if (!canLink() || !row.selected || row.busy || row.ambiguous) { message(rowMessage, 'Salve o cadastro da empresa, confira o CNPJ do XML e selecione um produto.', true); return; }
        const stored = findSaved(code);
        const sourceAnalysis = state.analise;
        const payload = { versao: stored?.versao ?? 0, emitenteVersao: state.emitente.versao,
          emitenteCnpj: cleanDocument(state.emitente.dados?.cnpj), produtoId: row.selected.id, perfil: row.profile };
        row.busy = true; state.pendingLinks++; availability(); message(rowMessage, 'Salvando vínculo…');
        try {
          const body = await put('/vinculos/' + encodeURIComponent(code), payload);
          state.vinculos = [...state.vinculos.filter(link => link.codigoExterno !== code), body.vinculo];
          renderSavedLinks();
          if (state.analise === sourceAnalysis && card.isConnected) {
            message(rowMessage, 'Vínculo salvo. Os dados fiscais continuam pendentes de revisão.');
            save.textContent = 'Atualizar vínculo e dados observados';
          }
          await refreshPending();
        } catch (error) {
          if (card.isConnected) message(rowMessage, error.status === 409
            ? 'Os dados salvos foram alterados em outra edição. Sua seleção foi mantida. Clique em “Recarregar dados salvos” antes de tentar novamente.' : error.message, true);
        } finally { row.busy = false; state.pendingLinks--; availability(); }
      });
      actions.append(save);
      card.append(search, options, selected, profileDetails(row.profile), actions, rowMessage);
      target.append(card);
    }
    availability();
  }
  form.addEventListener('input', () => { state.dirty = true; availability(); });
  form.addEventListener('change', () => { state.dirty = true; availability(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.loaded || state.loading || state.saving || state.pendingLinks) return;
    const payload = { versao: state.emitente?.versao ?? 0, dados: readForm() };
    state.saving = true; availability(); message('empresaFiscalMensagem', 'Salvando cadastro…');
    try {
      const body = await put('/emitente', payload);
      state.emitente = body.emitente;
      state.baseline = flat(state.emitente.dados);
      writeForm(state.emitente.dados);
      state.dirty = false;
      $('empresaAlteracoesRecentes').hidden = true;
      describeCompany();
      message('empresaFiscalMensagem', 'Cadastro salvo como rascunho para homologação. A revisão tributária continua pendente.');
      renderXmlRows();
      await refreshPending();
    } catch (error) {
      message('empresaFiscalMensagem', error.status === 409
        ? 'O cadastro foi alterado em outra edição. Seus campos foram preservados. Clique em “Recarregar dados salvos” e confira as alterações antes de salvar.' : error.message, true);
    } finally { state.saving = false; availability(); }
  });
  $('preencherEmpresaXml').addEventListener('click', () => {
    const source = state.analise?.emitente;
    if (!source || !state.loaded || state.loading || state.saving || state.pendingLinks) return;
    const current = readForm();
    const address = source.endereco || {};
    writeForm({ ...current, cnpj: source.cnpj, razaoSocial: source.nome, nomeFantasia: source.nomeFantasia, ie: source.ie, crt: source.crt,
      endereco: { logradouro: address.xLgr, numero: address.nro, complemento: address.xCpl, bairro: address.xBairro,
        codigoMunicipio: address.cMun, municipio: address.xMun, uf: address.UF, cep: address.CEP } });
    state.dirty = true;
    message('empresaFiscalMensagem', 'Dados do emitente preenchidos para conferência. Série, número inicial e enquadramento de IBS/CBS foram preservados. Salve quando terminar a revisão.');
    availability();
    $('empresaTitulo').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('recarregarPreparacao').addEventListener('click', () => load({ preserve: true }));
  window.addEventListener('fiscal:xml-analisado', event => {
    state.analise = event.detail;
    state.rows = new Map();
    renderXmlRows(); availability();
    if (canLink()) message('vinculosFiscalMensagem', 'XML analisado. Escolha os produtos correspondentes e salve os vínculos.');
    else if (!$('vinculosFiscalMensagem').textContent) message('vinculosFiscalMensagem', 'XML analisado. Confira e salve o cadastro da empresa antes de vincular produtos.');
  });
  window.addEventListener('fiscal:xml-limpo', () => {
    state.analise = null;
    state.rows = new Map();
    renderXmlRows(); availability();
  });
  load();
})();
