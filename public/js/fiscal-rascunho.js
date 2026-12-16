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
  const teste = $('xmlTesteSecao'), testeForm = $('xmlTesteForm'), testeMsg = $('xmlTesteMensagem');
  const testeDados = $('xmlTesteDados'), testeBaixar = $('xmlTesteBaixar'), testeGerar = $('xmlTesteGerar');
  let testeSnapshot = null, testeXml = null, testeController = null, testeVersao = 0;
  function limparXml() {
    testeVersao++; testeController?.abort(); testeController = null; testeXml = null;
    if (!teste) return;
    testeDados.hidden = true; testeDados.replaceChildren(); testeBaixar.hidden = true; testeGerar.disabled = false;
    testeMsg.hidden = true; testeMsg.textContent = '';
  }
  function msgXml(texto, erro = false) {
    testeMsg.hidden = false; testeMsg.textContent = texto; testeMsg.className = 'message' + (erro ? ' error' : '');
  }
  function campoTeste(container, nome, label, { options, pattern, max = 60, placeholder, required = true } = {}) {
    const wrapper = el('label', label);
    const input = el(options ? 'select' : 'input');
    input.name = nome; input.required = required;
    if (options) {
      const vazio = el('option', 'Selecione'); vazio.value = ''; input.append(vazio);
      for (const [v,t] of options) { const opt = el('option', t); opt.value = v; input.append(opt); }
    } else { input.type = 'text'; input.maxLength = max; if (pattern) input.pattern = pattern; if (placeholder) input.placeholder = placeholder; }
    wrapper.append(input); container.append(wrapper);
    return input;
  }
  function prepararXml(d) {
    if (!teste) return;
    limparXml(); testeSnapshot = null; teste.hidden = true;
    if (!d.revisaoXml) return;
    teste.hidden = false;
    const destinatario = $('xmlTesteDest'), linhas = $('xmlTesteItens'), cond = $('xmlTesteCondicoes');
    destinatario.replaceChildren(); linhas.replaceChildren(); cond.replaceChildren(); $('xmlTesteConfirmar').checked = false;
    const apto = d.emitente?.crt === '1' && d.totais.conciliado && d.pedido.situacao &&
      d.pedido.cliente.codigoMunicipio && d.operacao && d.itens.length <= 100 &&
      d.itens.every(i => i.status === 'pendente_revisao' && i.perfil && i.subtotal === i.subtotalCalculado);
    testeForm.hidden = !apto;
    if (!apto) { msgXml('Revise a situação, o regime, o município, os vínculos e os subtotais antes de gerar o XML.', true); return; }
    testeSnapshot = d;
    campoTeste(destinatario,'documento','CPF/CNPJ (somente números)',{pattern:'[0-9]{11}|[0-9]{14}',max:14});
    const indicador = campoTeste(destinatario,'indicadorIE','Indicador de IE',{options:[['1','Contribuinte com IE'],['2','Contribuinte isento'],['9','Não contribuinte']]});
    const ie = campoTeste(destinatario,'ie','Inscrição estadual (se contribuinte)',{pattern:'[0-9]{2,14}',max:14,required:false});
    ie.disabled = true; indicador.addEventListener('change',()=>{ie.required = indicador.value === '1'; ie.disabled = !ie.required; if (!ie.required) ie.value = '';});
    campoTeste(destinatario,'logradouro','Logradouro'); campoTeste(destinatario,'numero','Número'); campoTeste(destinatario,'bairro','Bairro');
    campoTeste(destinatario,'cep','CEP (somente números)',{pattern:'[0-9]{8}',max:8});
    for (const i of d.itens) {
      const card = el('article',null,'fiscal-pedido-item'), grid = el('div',null,'fiscal-form-grid');
      card.append(el('h4',i.linha + '. ' + valor(i.descricao)),grid); linhas.append(card);
      campoTeste(grid,'ncm_'+i.linha,'NCM',{pattern:'[0-9]{8}',max:8,placeholder:i.perfil.ncm ? 'Observado: '+i.perfil.ncm : ''});
      campoTeste(grid,'cfop_'+i.linha,'CFOP',{options:d.operacao==='interna' ? [['5101','5101 · produção própria'],['5102','5102 · revenda']] : [['6101','6101 · produção própria'],['6102','6102 · revenda'],['6107','6107 · produção própria para não contribuinte'],['6108','6108 · revenda para não contribuinte']]});
      campoTeste(grid,'origem_'+i.linha,'Origem',{options:[['0','0 · Nacional'],['1','1 · Estrangeira, importação direta'],['2','2 · Estrangeira, mercado interno'],['3','3'],['4','4'],['5','5'],['6','6'],['7','7'],['8','8']]});
      campoTeste(grid,'unidade_'+i.linha,'Unidade comercial/tributável',{pattern:'[A-Za-z0-9]{1,6}',max:6,placeholder:i.perfil.unidade ? 'Observada: '+i.perfil.unidade : ''});
    }
    campoTeste(cond,'consumidorFinal','Consumidor final',{options:[['0','Não'],['1','Sim']]});
    campoTeste(cond,'presenca','Presença do comprador',{options:[['0','Não se aplica'],['1','Presencial'],['2','Internet'],['3','Telefone'],['5','Fora do estabelecimento'],['9','Outros']]});
    campoTeste(cond,'frete','Modalidade de frete (sem valor cobrado)',{options:[['0','Emitente'],['1','Destinatário'],['2','Terceiros'],['3','Próprio emitente'],['4','Próprio destinatário'],['9','Sem transporte']]});
    campoTeste(cond,'pagamento','Pagamento',{options:[['01','Dinheiro'],['14','Duplicata mercantil'],['15','Boleto']]});
    campoTeste(cond,'prazo','Prazo',{options:[['0','À vista'],['1','A prazo']]});
  }
  if (testeForm) {
    testeForm.addEventListener('input', limparXml);
    testeForm.addEventListener('change', limparXml);
    testeForm.addEventListener('submit', async e => {
      e.preventDefault(); if (!testeSnapshot || !testeForm.reportValidity()) return;
      limparXml();
      const d = testeSnapshot, formData = new FormData(testeForm), get = k => String(formData.get(k) || '').trim();
      const body = { revisaoXml:d.revisaoXml, confirmado:$('xmlTesteConfirmar').checked,
        destinatario:Object.fromEntries(['documento','indicadorIE','ie','logradouro','numero','bairro','cep'].map(k=>[k,get(k)])),
        itens:d.itens.map(i=>({linha:i.linha,...Object.fromEntries(['ncm','cfop','origem','unidade'].map(k=>[k,get(k+'_'+i.linha)]))})),
        ...Object.fromEntries(['consumidorFinal','presenca','frete','pagamento','prazo'].map(k=>[k,get(k)])) };
      const ctrl = new AbortController(), seq = testeVersao; testeController = ctrl; testeGerar.disabled = true;
      msgXml('Gerando, assinando e validando o XML localmente…');
      try {
        const resp = await fetch(api+'/'+encodeURIComponent(d.pedido.id)+'/xml-homologacao?numero='+encodeURIComponent(d.pedido.numero),
          {method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json',Accept:'application/json','X-Fiscal-Request':'1'},body:JSON.stringify(body),signal:ctrl.signal});
        const data = await resp.json();
        if (seq !== testeVersao) return;
        const r = data.resultado;
        if (!resp.ok || !data.ok) throw new Error(data.erro || 'Não foi possível gerar o XML.');
        if (r?.ambiente !== '2' || r.autorizado !== false || r.transmitido !== false || !r.xsdValidado ||
            !r.assinaturaVerificada || r.emissaoHabilitada !== false || typeof r.xml !== 'string' || !/^\d{44}$/.test(r.chave)) throw new Error('Resultado de teste inválido.');
        testeXml = r; campos(testeDados,[['Chave de teste',r.chave],['Série / número (não consumidos)',r.serie+' / '+r.numero],
          ['XSD oficial',r.schema+' · válido'],['Assinatura local','Verificada'],['Autorização','Não transmitido / não autorizado']]);
        testeDados.hidden = false; testeBaixar.hidden = false;
        msgXml('XML de homologação assinado e validado. Nenhuma NF-e foi transmitida ou autorizada.');
      } catch (e) { if (seq === testeVersao && e.name !== 'AbortError') msgXml(e.message,true); }
      finally { if (seq === testeVersao) { testeController = null; testeGerar.disabled = false; } }
    });
    testeBaixar.addEventListener('click', () => {
      if (!testeXml) return;
      const url = URL.createObjectURL(new Blob([testeXml.xml],{type:'application/xml;charset=utf-8'}));
      const a = el('a'); a.href = url; a.download = 'homologacao-sem-autorizacao-'+testeXml.chave+'.xml';
      document.body.append(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
  }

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
    limparXml(); testeSnapshot = null; if (teste) { teste.hidden = true; testeForm.reset(); }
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
    prepararXml(d);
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
