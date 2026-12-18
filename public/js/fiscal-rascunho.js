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
  let encontrados = [], versao = 0, controller = null, ajustesAtivos = null;
  const teste = $('xmlTesteSecao'), testeForm = $('xmlTesteForm'), testeMsg = $('xmlTesteMensagem');
  const testeDados = $('xmlTesteDados'), testeBaixar = $('xmlTesteBaixar'), testeGerar = $('xmlTesteGerar');
  let testeSnapshot = null, testeXml = null, testeController = null, testeVersao = 0;
  const autSecao=$('autSecao'), autPreparar=$('autPreparar'), autDados=$('autDados'), autLista=$('autLista'), autAcoes=$('autAcoes'), autMsg=$('autMensagem');
  let autSnapshot=null, autAtual=null, autVersao=0, autOcupado=false;
  function limparAut(){
    autVersao++;autSnapshot=null;autAtual=null;autOcupado=false;
    if(!autSecao)return;autSecao.hidden=true;autDados.hidden=true;autAcoes.hidden=true;autDados.replaceChildren();autLista.replaceChildren();
    autMsg.hidden=true;autMsg.textContent='';autPreparar.disabled=false;$('autConfirmarDest').checked=false;
  }
  function msgAut(t,erro=false){autMsg.hidden=false;autMsg.textContent=t;autMsg.className='message'+(erro?' error':'');}
  const autBase=api.replace(/\/pedidos$/,'')+'/autorizacoes';
  function autPedido(d){return api+'/'+encodeURIComponent(d.pedido.id)+'/autorizacoes?numero='+encodeURIComponent(d.pedido.numero);}
  function entradaTeste(d){
    const fd=new FormData(testeForm),get=k=>String(fd.get(k)||'').trim();
    return { revisaoXml:d.revisaoXml, ...(d.ajustes ? {ajustes:d.ajustes} : {}), confirmado:$('xmlTesteConfirmar').checked,
      destinatario:Object.fromEntries(['documento','indicadorIE','ie','logradouro','numero','bairro','cep'].map(k=>[k,d.destinatarioFiscal?.dados?.[k] || ''])),
      itens:d.itens.map(i=>({linha:i.linha,...Object.fromEntries(['ncm','cfop','origem','unidade'].map(k=>[k,get(k+'_'+i.linha)]))})),
      ...Object.fromEntries(['consumidorFinal','presenca','frete','pagamento','prazo'].map(k=>[k,get(k)])) };
  }
  function autBotao(id,visivel){const b=$(id);b.hidden=!visivel;b.disabled=autOcupado;}
  function mostrarAut(r){
    if(!r||r.ambiente!=='2'||r.emissaoProducao!==false||!/^25\d{42}$/.test(r.chave))throw new Error('Retorno de homologação inválido.');
    autAtual=r;autDados.replaceChildren();autDados.hidden=false;autAcoes.hidden=false;
    const estados={preparado:'Preparado, ainda não enviado',enviando:'Envio registrado; aguardar consulta',incerto:'Resultado inconclusivo; consultar chave',rejeitado:'Rejeitado',autorizado:'Autorizado em homologação',descartado:'Descartado antes do envio'};
    campos(autDados,[['Ambiente','Homologação (sem valor fiscal)'],['Chave',r.chave],['Série / número de teste',r.serie+' / '+r.numero],
      ['Pedido',r.pedido],['Documento do destinatário',r.resumoXml?.documento],['Município / UF',r.resumoXml?[r.resumoXml.municipio,r.resumoXml.uf].join(' / '):null],['Itens',r.resumoXml?.itens],['Valor do XML',moeda(r.resumoXml?.total)],['Situação',estados[r.estado]||r.estado],['Código SEFAZ',r.cStat],['Código do lote',r.cStatLote],['Motivo',r.motivo],['Protocolo',r.protocolo],['Recebimento',r.recebidoEm]]);
    autBotao('autEnviar',r.estado==='preparado');autBotao('autDescartar',r.estado==='preparado');
    autBotao('autConsultar',['enviando','incerto'].includes(r.estado));autBotao('autXml',typeof r.xml==='string');autBotao('autRetorno',typeof r.retornoXml==='string');
    msgAut(r.estado==='preparado'?'XML preparado e reservado. Confira os dados acima. Alterações no formulário não modificam este XML.':estados[r.estado]||'Tentativa registrada.',r.estado==='incerto'||r.estado==='rejeitado');
  }
  async function autFetch(url,body){
    const opts={credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}};
    if(body!==undefined){opts.method='POST';opts.headers['Content-Type']='application/json';opts.headers['X-Fiscal-Request']='1';opts.body=JSON.stringify(body);}
    const resp=await fetch(url,opts),d=await resp.json();
    if(!resp.ok||d?.ok!==true)throw new Error(d?.erro||'Não foi possível acessar a autorização.');
    return d;
  }
  async function autExecutar(fn){
    if(autOcupado||!autSnapshot)return;
    const seq=autVersao;autOcupado=true;autPreparar.disabled=true;
    for(const id of ['autEnviar','autConsultar','autDescartar','autHistorico'])$(id).disabled=true;
    msgAut('Aguarde a conclusão da operação...');
    try{const d=await fn();if(seq!==autVersao)return;if(d.resultado)mostrarAut(d.resultado);
      else if(Array.isArray(d.tentativas)){
        autLista.replaceChildren();
        if(!d.tentativas.length)msgAut('Nenhuma tentativa registrada.');
        else msgAut('Selecione uma tentativa para consultar os detalhes.');
        for(const r of d.tentativas){
          const b=el('button','Série '+r.serie+' / número '+r.numero+' · '+r.estado,'button secondary');b.type='button';
          b.addEventListener('click',()=>autExecutar(()=>autFetch(autBase+'/'+encodeURIComponent(r.chave))));autLista.append(b);
        }
      }
    }catch(e){if(seq===autVersao)msgAut(e.message+' Se um envio foi iniciado, consulte as tentativas antes de qualquer nova ação.',true);}
    finally{if(seq===autVersao){autOcupado=false;autPreparar.disabled=false;for(const id of ['autEnviar','autConsultar','autDescartar','autHistorico'])$(id).disabled=false;}}
  }
  if(autSecao){
    autPreparar.addEventListener('click',()=>{
      if(!testeSnapshot||!testeForm.reportValidity())return;
      if(!$('autConfirmarDest').checked){msgAut('Confirme os dados fiscais do destinatário antes de preparar o envio.',true);return;}
      const d=testeSnapshot;
      if(!window.confirm('Reservar um número de homologação e gravar o XML assinado? Ainda não haverá transmissão.'))return;
      autExecutar(()=>autFetch(autPedido(d),{confirmacaoDestinatario:true,entrada:entradaTeste(d)}));
    });
    $('autHistorico').addEventListener('click',()=>autExecutar(()=>autFetch(autPedido(autSnapshot))));
    for(const [id,acao,confirmacao] of [['autEnviar','transmitir','TRANSMITIR_HOMOLOGACAO'],['autConsultar','consultar',null],['autDescartar','descartar','DESCARTAR_HOMOLOGACAO']]){
      $(id).addEventListener('click',()=>{
        if(!autAtual)return;
        const msg=acao==='transmitir'?'Transmitir esta NF-e à SEFAZ em HOMOLOGAÇÃO? O envio não será repetido automaticamente.':'Descartar este XML sem enviar? O número não será reutilizado.';
        if(confirmacao&&!window.confirm(msg))return;
        const chave=autAtual.chave;
        autExecutar(()=>autFetch(autBase+'/'+encodeURIComponent(chave)+'/'+acao,confirmacao?{confirmacao}:{}));
      });
    }
    function baixar(conteudo,nome){
      if(typeof conteudo!=='string')return;
      const url=URL.createObjectURL(new Blob([conteudo],{type:'application/xml;charset=utf-8'}));const a=el('a');a.href=url;a.download=nome;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    $('autXml').addEventListener('click',()=>{if(autAtual)baixar(autAtual.xml,'homologacao-'+autAtual.chave+'-assinado.xml');});
    $('autRetorno').addEventListener('click',()=>{if(autAtual)baixar(autAtual.retornoXml,'homologacao-'+autAtual.chave+'-retorno-sefaz.xml');});
  }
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
  const ncmCadastrado = i => typeof i?.perfil?.ncmCadastro === 'string' && /^\d{8}$/.test(i.perfil.ncmCadastro) && i.perfil.ncmCadastro !== '00000000';
  function prepararXml(d) {
    if (!teste) return;
    limparXml(); testeSnapshot = null; teste.hidden = true;
    if (!d.revisaoXml) return;
    teste.hidden = false;
    const destinatario = $('xmlTesteDest'), linhas = $('xmlTesteItens'), cond = $('xmlTesteCondicoes');
    destinatario.replaceChildren(); linhas.replaceChildren(); cond.replaceChildren(); $('xmlTesteConfirmar').checked = false;
    const fiscal = d.destinatarioFiscal;
    const dados = fiscal?.dados || {};
    const apto = d.emitente?.crt === '1' && d.totais.conciliado && d.pedido.situacao &&
      fiscal?.status === 'disponivel' && dados.codigoMunicipio && d.operacao && d.itens.length <= 100 &&
      d.itens.every(i => i.status === 'pendente_revisao' && i.perfil && i.subtotal === i.subtotalCalculado && ncmCadastrado(i));
    testeForm.hidden = !apto;
    if (!apto) {
      if (fiscal?.status !== 'disponivel') msgXml('Complete ou recarregue o cadastro fiscal do cliente antes de gerar o XML. '+(fiscal?.pendencias || []).join(' '),true);
      else if(d.itens.some(i=>i.perfil && !ncmCadastrado(i))) msgXml('Cadastre o NCM nos produtos indicados acima e gere novamente a prévia.',true);
      else msgXml('Revise a situação, o regime, o município fiscal, os vínculos e os subtotais antes de gerar o XML.', true);
      return;
    }
    testeSnapshot = d;
    const aviso = el('p','Dados fiscais de '+dados.razaoSocial+'. Para alterar, edite o cadastro do cliente e gere novamente o rascunho.');
    destinatario.append(aviso);
    const camposFiscais = [
      ['documento','CPF/CNPJ'],['razaoSocial','Razão social / nome completo'],
      ['ie','Inscrição estadual'],['logradouro','Logradouro'],['numero','Número'],
      ['complemento','Complemento'],['bairro','Bairro'],['cep','CEP'],
      ['municipio','Município fiscal'],['uf','UF fiscal'],['codigoMunicipio','Código IBGE fiscal'],['emailNfe','E-mail para NF-e']
    ];
    for (const [key,label] of camposFiscais) {
      const input = campoTeste(destinatario,key,label,{required:false,max:key==='emailNfe'?254:60});
      input.value = dados[key] || ''; input.readOnly = true;
    }
    const indicador = campoTeste(destinatario,'indicadorIE','Indicador de IE',{required:false,options:[['1','Contribuinte com IE'],['2','Contribuinte isento'],['9','Não contribuinte']]});
    indicador.value = dados.indicadorIE; indicador.disabled = true;
    for (const i of d.itens) {
      const card = el('article',null,'fiscal-pedido-item'), grid = el('div',null,'fiscal-form-grid');
      card.append(el('h4',i.linha + '. ' + valor(i.descricao)),grid); linhas.append(card);
      const ncm = campoTeste(grid,'ncm_'+i.linha,'NCM (cadastro do produto)',{pattern:'[0-9]{8}',max:8});
      ncm.value = i.perfil.ncmCadastro; ncm.readOnly = true;
      campoTeste(grid,'cfop_'+i.linha,'CFOP',{options:d.operacao==='interna' ? [['5101','5101 · produção própria'],['5102','5102 · revenda']] : [['6101','6101 · produção própria'],['6102','6102 · revenda'],['6107','6107 · produção própria para não contribuinte'],['6108','6108 · revenda para não contribuinte']]});
      campoTeste(grid,'origem_'+i.linha,'Origem',{options:[['0','0 · Nacional'],['1','1 · Estrangeira, importação direta'],['2','2 · Estrangeira, mercado interno'],['3','3'],['4','4'],['5','5'],['6','6'],['7','7'],['8','8']]});
      campoTeste(grid,'unidade_'+i.linha,'Unidade comercial/tributável',{pattern:'[A-Za-z0-9]{1,6}',max:6,placeholder:i.perfil.unidade ? 'Observada: '+i.perfil.unidade : ''});
    }
    campoTeste(cond,'consumidorFinal','Consumidor final',{options:[['0','Não'],['1','Sim']]});
    campoTeste(cond,'presenca','Presença do comprador',{options:[['0','Não se aplica'],['1','Presencial'],['2','Internet'],['3','Telefone'],['5','Fora do estabelecimento'],['9','Outros']]});
    campoTeste(cond,'frete','Modalidade de frete (sem valor cobrado)',{options:[['0','Emitente'],['1','Destinatário'],['2','Terceiros'],['3','Próprio emitente'],['4','Próprio destinatário'],['9','Sem transporte']]});
    campoTeste(cond,'pagamento','Pagamento',{options:[['01','Dinheiro'],['14','Duplicata mercantil'],['15','Boleto'],['20','Pix — chave ou QR estático'],['17','Pix — QR dinâmico (não integrado)']]});
    campoTeste(cond,'prazo','Prazo',{options:[['0','À vista'],['1','A prazo']]});
  }
  if (testeForm) {
    testeForm.addEventListener('input', e=>{limparXml();if(e.target!==$('autConfirmarDest')&&$('autConfirmarDest'))$('autConfirmarDest').checked=false;});
    testeForm.addEventListener('change', e=>{limparXml();if(e.target!==$('autConfirmarDest')&&$('autConfirmarDest'))$('autConfirmarDest').checked=false;});
    testeForm.addEventListener('submit', async e => {
      e.preventDefault(); if (!testeSnapshot || !testeForm.reportValidity()) return;
      limparXml();
      const d = testeSnapshot, body = entradaTeste(d);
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
    limparAut(); limparXml(); testeSnapshot = null; if (teste) { teste.hidden = true; testeForm.reset(); }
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
    encontrados = []; ajustesAtivos = null;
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
    const p = d.pedido, c = p.cliente, fiscal = d.destinatarioFiscal?.dados;
    campos(resumo, [
      ['Pedido', p.numero], ['Cliente', c.nome], ['Código do cliente', c.codigo],
      ['Município / UF comercial', [c.cidade, c.uf].filter(Boolean).join(' / ') || null],
      ['Código IBGE comercial', c.codigoMunicipio],
      ['Município / UF fiscal (NF-e)', [fiscal?.municipio, fiscal?.uf].filter(Boolean).join(' / ') || 'Cadastro fiscal pendente'],
      ['Código IBGE fiscal', fiscal?.codigoMunicipio], ['Operação (destino fiscal)', d.operacao],
      ['Emitente', d.emitente?.razaoSocial], ['Valor comercial do pedido', moeda(d.totais.totalPedido)],
      [d.ajustes ? 'Soma dos subtotais originais' : 'Soma dos subtotais', moeda(d.totais.somaItens)], ['Conciliação comercial', d.totais.conciliado ? 'Confere' : 'Revisar'],
      ...(d.ajustes ? [['Total ajustado para a prévia fiscal', moeda(d.totais.totalAjustado)]] : []),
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
        ['Preço unitário', decimal(i.preco, true)], [d.ajustes ? 'Subtotal ajustado' : 'Subtotal do pedido', moeda(i.subtotal)],
        ...(i.original ? [['Quantidade original',decimal(i.original.quantidade)],['Preço original',decimal(i.original.preco,true)],['Subtotal original',moeda(i.original.subtotal)]] : []),
        ['Subtotal calculado', moeda(i.subtotalCalculado)],
        ...(i.perfil ? [
          ['Produto vinculado', i.perfil.produtoNome], ['Código externo do XML', i.perfil.codigoExterno],
          ['NCM cadastrado', i.perfil.ncmCadastro], ['NCM observado', i.perfil.ncm], ['CFOP observado', i.perfil.cfop],
          ['CSOSN / CST observado', i.perfil.csosn || i.perfil.cstIcms],
          ['Unidade observada', i.perfil.unidade], ['Origem / destino observados', [i.perfil.ufOrigem, i.perfil.ufDestino].filter(Boolean).join(' → ')],
          ['Classificação IBS/CBS observada', i.perfil.cClassTrib],
        ] : []),
      ]);
      art.append(cab, dl);
      if(i.perfil?.produtoId != null && /^\d+$/.test(String(i.perfil.produtoId))) {
        const link=el('a',ncmCadastrado(i)?'Editar NCM no cadastro do produto':'Cadastrar NCM no produto');
        link.href='/admin-produtos?produto_id='+encodeURIComponent(i.perfil.produtoId);link.target='_blank';link.rel='noopener';art.append(link);
      }
      if (i.alertas?.length) {
        const ul = el('ul', null, 'checks');
        for (const a of i.alertas) ul.append(el('li', a));
        art.append(ul);
      }
      itens.append(art);
    }
    for (const p of d.pendencias) pendencias.append(el('li', p.mensagem));
    prepararXml(d);
    if(autSecao&&d.revisaoXml&&d.pedido.id){autSnapshot=d;autSecao.hidden=false;}
    resultado.hidden = false;
  }

  numero.addEventListener('input', invalidar);
  pedidoSelect.addEventListener('change', () => {
    versao++; controller?.abort(); controller = null;
    ajustesAtivos = null; limparResultado(); mostrar(''); habilitarGerar();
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

  async function consultarAjustada(p, ajustes, signal) {
    const resp = await fetch(api+'/'+encodeURIComponent(p.id)+'/previa-ajustada?numero='+encodeURIComponent(p.numero), {
      method:'POST',credentials:'same-origin',cache:'no-store',signal,
      headers:{Accept:'application/json','Content-Type':'application/json','X-Fiscal-Request':'1'},
      body:JSON.stringify({ajustes})
    });
    const d = await resp.json();
    if (!resp.ok || !d.ok || !d.rascunho?.ajustes || d.rascunho.emissaoHabilitada !== false) {
      throw new Error(d.erro || 'Não foi possível carregar os valores ajustados.');
    }
    return d;
  }
  gerar.addEventListener('click', async () => {
    const selecionado = encontrados.find(p => p.id === pedidoSelect.value && !p.cancelado);
    if (!selecionado) return;
    limparResultado(); controller?.abort();
    const atual = ++versao, ctrl = new AbortController();
    controller = ctrl; gerar.disabled = true; mostrar('Montando prévia fiscal…');
    try {
      const data = ajustesAtivos ? await consultarAjustada(selecionado, ajustesAtivos, ctrl.signal) : await consultar(api + '/' + encodeURIComponent(selecionado.id) + '?numero=' + encodeURIComponent(selecionado.numero), ctrl.signal);
      if (atual !== versao) return;
      if (!data.rascunho || data.rascunho.emissaoHabilitada !== false) throw new Error('Prévia fiscal inválida.');
      renderizar(data.rascunho);
      mostrar(data.rascunho.ajustes ? 'Prévia ajustada do pedido carregada. Os valores comerciais foram preservados. Nenhuma nota foi emitida.' : 'Rascunho preparado para conferência. Nenhuma nota foi emitida.');
    } catch (e) {
      if (atual === versao && e.name !== 'AbortError') { limparResultado(); mostrar(e.message, true); }
    } finally {
      if (atual === versao) { controller = null; habilitarGerar(); }
    }
  });
  async function receberAjustesPedido() {
    if (new URLSearchParams(location.search).get('pedidoFiscal') !== '1') return;
    let dados;
    try {
      const chave = 'aluminio-jr:nfe-pedido-v1';
      const bruto = sessionStorage.getItem(chave);
      sessionStorage.removeItem(chave);
      dados = JSON.parse(bruto || 'null');
    } catch {}
    if (!dados || !/^\d{1,15}$/.test(dados.id) || !/^\d{1,15}$/.test(dados.numero) || !dados.ajustes) {
      mostrar('Prévia ajustada indisponível. Volte à consulta do pedido para preparar os valores novamente.', true);
      return;
    }
    numero.value = dados.numero;
    const atual = ++versao, ctrl = new AbortController();
    controller = ctrl; pesquisar.disabled = true; gerar.disabled = true;
    mostrar('Carregando os ajustes da consulta do pedido…');
    try {
      const data = await consultarAjustada(dados,dados.ajustes,ctrl.signal);
      if (atual !== versao) return;
      const d = data.rascunho, p = d.pedido;
      if (p.id !== dados.id || p.numero !== dados.numero || p.cancelado) throw new Error('Pedido divergente.');
      encontrados = [p];
      const option = el('option',[p.numero,p.cliente?.nome,moeda(p.total)].filter(Boolean).join(' · '));
      option.value = p.id; pedidoSelect.replaceChildren(option); pedidoSelect.value = p.id;
      escolha.hidden = false; ajustesAtivos = d.ajustes;
      renderizar(d);
      mostrar('Prévia ajustada do pedido carregada. Os valores comerciais foram preservados. Nenhuma nota foi emitida.');
    } catch (e) {
      if (atual === versao && e.name !== 'AbortError') { limparResultado(); mostrar(e.message+' Volte à consulta do pedido e confira os ajustes.',true); }
    } finally {
      if (atual === versao) { controller = null; pesquisar.disabled = false; habilitarGerar(); }
    }
  }
  receberAjustesPedido();
})();

