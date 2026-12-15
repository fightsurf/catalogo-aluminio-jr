'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const form = $('rascunhoBusca');
  if (!form) return;
  const numero = $('rascunhoNumero'), pesquisar = $('rascunhoPesquisar');
  const escolha = $('rascunhoEscolha'), pedidoSelect = $('rascunhoPedido'), gerar = $('rascunhoGerar');
  const mensagem = $('rascunhoMensagem'), resultado = $('rascunhoResultado');
  const resumo = $('rascunhoResumo'), itens = $('rascunhoItens'), pendencias = $('rascunhoPendencias');
  const api = '/api/fiscal/nfe/rascunho/pedidos';
  let encontrados = [], versao = 0, controller = null;

  function el(tipo, texto, classe) {
    const node = document.createElement(tipo);
    if (texto != null) node.textContent = String(texto);
    if (classe) node.className = classe;
    return node;
  }
  const valor = v => v == null || v === '' ? 'Não informado' : String(v);
  function moeda(v) {
    if (typeof v !== 'string' || !/^\d+\.\d{2}$/.test(v)) return 'Não informado';
    const [inteiro, decimal] = v.split('.');
    return 'R$ ' + inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + decimal;
  }
  function decimal(v, moedaUnitaria = false) {
    if (typeof v !== 'string' || !/^\d+\.\d+$/.test(v)) return 'Não informado';
    const [inteiro, fracao] = v.split('.');
    const casas = moedaUnitaria ? fracao.replace(/0+$/, '').padEnd(2, '0') : fracao.replace(/0+$/, '');
    return (moedaUnitaria ? 'R$ ' : '') + inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (casas ? ',' + casas : '');
  }
  function mostrar(msg, erro = false) {
    mensagem.hidden = !msg;
    mensagem.textContent = msg || '';
    mensagem.className = 'message' + (erro ? ' error' : '');
  }
  function limparResultado() {
    resultado.hidden = true;
    resumo.replaceChildren(); itens.replaceChildren(); pendencias.replaceChildren();
  }
  function invalidar() {
    versao++;
    controller?.abort();
    controller = null;
    pesquisar.disabled = false;
    gerar.disabled = true;
    escolha.hidden = true;
    pedidoSelect.replaceChildren();
    encontrados = [];
    limparResultado();
    mostrar('');
  }
  function campos(dl, lista) {
    for (const [label, val] of lista) {
      const div = el('div');
      div.append(el('dt', label), el('dd', valor(val)));
      dl.append(div);
    }
  }
  async function consultar(url, signal) {
    const r = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', signal });
    let data;
    try { data = await r.json(); } catch { throw new Error('Resposta indisponível. Reabra a página e tente novamente.'); }
    if (!r.ok || !data?.ok) throw new Error(data?.erro || 'Não foi possível consultar o pedido.');
    return data;
  }
  function habilitarGerar() {
    gerar.disabled = !encontrados.some(p => p.id === pedidoSelect.value && !p.cancelado);
  }
  function renderizar(d) {
    const p = d.pedido, c = p.cliente;
    campos(resumo, [
      ['Pedido', p.numero], ['Cliente', c.nome], ['Código do cliente', c.codigo],
      ['Município / UF', [c.cidade, c.uf].filter(Boolean).join(' / ') || null],
      ['Código IBGE encontrado', c.codigoMunicipio], ['Operação', d.operacao],
      ['Emitente', d.emitente?.razaoSocial], ['Valor comercial do pedido', moeda(d.totais.totalPedido)],
      ['Soma dos subtotais', moeda(d.totais.somaItens)], ['Conciliação comercial', d.totais.conciliado ? 'Confere' : 'Revisar'],
      ['Valor fiscal da NF-e', 'Ainda não definido'],
    ]);
    const status = { pendente_revisao: 'Perfil vinculado · revisão pendente', sem_vinculo: 'Sem vínculo fiscal',
      ambiguo: 'Vínculo ambíguo', indisponivel: 'Produto vinculado indisponível' };
    for (const i of d.itens) {
      const art = el('article', null, 'fiscal-pedido-item');
      const cab = el('div', null, 'section-heading');
      cab.append(el('h4', i.linha + '. ' + valor(i.descricao)), el('span', status[i.status] || 'Revisar', 'pill'));
      const dl = el('dl', null, 'data-grid');
      campos(dl, [
        ['Código do legado', i.itemLegado], ['Quantidade', decimal(i.quantidade)],
        ['Preço unitário', decimal(i.preco, true)], ['Subtotal do pedido', moeda(i.subtotal)],
        ['Subtotal calculado', moeda(i.subtotalCalculado)],
        ...(i.perfil ? [
          ['Produto vinculado', i.perfil.produtoNome], ['Código externo do XML', i.perfil.codigoExterno],
          ['NCM observado', i.perfil.ncm], ['CFOP observado', i.perfil.cfop],
          ['CSOSN / CST observado', i.perfil.csosn || i.perfil.cstIcms],
          ['Unidade observada', i.perfil.unidade], ['Origem / destino observados', [i.perfil.ufOrigem, i.perfil.ufDestino].filter(Boolean).join(' → ')],
          ['Classificação IBS/CBS observada', i.perfil.cClassTrib],
        ] : []),
      ]);
      art.append(cab, dl);
      if (i.alertas?.length) {
        const ul = el('ul', null, 'checks');
        for (const a of i.alertas) ul.append(el('li', a));
        art.append(ul);
      }
      itens.append(art);
    }
    for (const p of d.pendencias) pendencias.append(el('li', p.mensagem));
    resultado.hidden = false;
  }

  numero.addEventListener('input', invalidar);
  pedidoSelect.addEventListener('change', () => {
    versao++; controller?.abort(); controller = null;
    limparResultado(); mostrar(''); habilitarGerar();
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    invalidar();
    const n = numero.value.trim();
    if (!/^\d{1,15}$/.test(n) || /^0+$/.test(n)) { mostrar('Informe o número do pedido.', true); return; }
    const atual = versao, ctrl = new AbortController();
    controller = ctrl; pesquisar.disabled = true; mostrar('Consultando pedidos…');
    try {
      const data = await consultar(api + '?numero=' + encodeURIComponent(n), ctrl.signal);
      if (atual !== versao) return;
      if (!Array.isArray(data.pedidos)) throw new Error('Lista de pedidos inválida.');
      encontrados = data.pedidos;
      if (!encontrados.length) { mostrar('Nenhum pedido encontrado com esse número.'); return; }
      const placeholder = el('option', 'Selecione o pedido');
      placeholder.value = ''; pedidoSelect.append(placeholder);
      for (const p of encontrados) {
        const option = el('option', [p.numero, p.cliente?.nome, p.data, moeda(p.total), p.cancelado ? 'Cancelado' : null].filter(Boolean).join(' · '));
        option.value = p.id; option.disabled = Boolean(p.cancelado); pedidoSelect.append(option);
      }
      escolha.hidden = false;
      if (encontrados.length === 1 && !encontrados[0].cancelado) pedidoSelect.value = encontrados[0].id;
      habilitarGerar();
      mostrar(encontrados.every(p => p.cancelado) ? 'O pedido está cancelado.' : 'Selecione o pedido e gere a prévia.');
    } catch (e) {
      if (atual === versao && e.name !== 'AbortError') mostrar(e.message, true);
    } finally {
      if (atual === versao) { pesquisar.disabled = false; controller = null; }
    }
  });

  gerar.addEventListener('click', async () => {
    const selecionado = encontrados.find(p => p.id === pedidoSelect.value && !p.cancelado);
    if (!selecionado) return;
    limparResultado(); controller?.abort();
    const atual = ++versao, ctrl = new AbortController();
    controller = ctrl; gerar.disabled = true; mostrar('Montando prévia fiscal…');
    try {
      const data = await consultar(api + '/' + encodeURIComponent(selecionado.id) + '?numero=' + encodeURIComponent(selecionado.numero), ctrl.signal);
      if (atual !== versao) return;
      if (!data.rascunho || data.rascunho.emissaoHabilitada !== false) throw new Error('Prévia fiscal inválida.');
      renderizar(data.rascunho);
      mostrar('Rascunho preparado para conferência. Nenhuma nota foi emitida.');
    } catch (e) {
      if (atual === versao && e.name !== 'AbortError') { limparResultado(); mostrar(e.message, true); }
    } finally {
      if (atual === versao) { controller = null; habilitarGerar(); }
    }
  });
})();
