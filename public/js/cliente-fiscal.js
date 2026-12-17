'use strict';
(() => {
  const panel=document.getElementById('clienteFiscal');
  const abrir=document.getElementById('btnAbrirClienteFiscal');
  if (!panel || !abrir) return;
  const campos=[
    ['documento','CPF/CNPJ',30],['razaoSocial','Razão social / nome completo',60],['nomeFantasia','Nome fantasia',60],
    ['indicadorIE','Indicador de IE', [['','Não informado'],['1','Contribuinte com IE'],['2','Contribuinte isento'],['9','Não contribuinte']]],
    ['ie','Inscrição estadual',30],['im','Inscrição municipal',30],['logradouro','Logradouro',60],['numero','Número',60],
    ['complemento','Complemento',60],['bairro','Bairro',60],['cep','CEP',12],['municipio','Município fiscal',60],
    ['uf','UF',['','AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO'].map(v=>[v,v||'Selecione'])],
    ['codigoMunicipio','Código IBGE (automático, se identificado)',7],['emailNfe','E-mail para NF-e',254]
  ];
  const el=(tag,txt)=>{const n=document.createElement(tag);if(txt)n.textContent=txt;return n;};
  const btn=(txt)=>{const n=el('button',txt);n.type='button';n.className='cf-button';return n;};
  const heading=el('h3','Dados fiscais para NFE'), actions=el('div');
  heading.id='cf-titulo';
  const header=el('div'); header.className='cf-header';
  const fechar=btn('Fechar'); fechar.classList.add('cf-secondary');
  header.append(heading,fechar);
  actions.className='cf-actions';
  const ia=btn('✦ IA · Ler imagem'), save=btn('Salvar dados fiscais'), reload=btn('Recarregar dados fiscais');
  const file=el('input'); file.type='file';file.accept='image/jpeg,image/png,image/webp';file.hidden=true;
  const paste=el('div','Clique aqui e cole a imagem (Ctrl+V ou Cmd+V).');
  paste.className='cf-paste';paste.id='cf-colar-imagem';paste.contentEditable='true';paste.tabIndex=0;
  paste.setAttribute('role','textbox');paste.setAttribute('aria-label','Colar imagem para leitura por IA');paste.setAttribute('aria-multiline','false');
  const note=el('p','Todos os dados fiscais são opcionais no cadastro do cliente. Use uma imagem do cartão CNPJ, ficha cadastral ou documento fiscal de uma única empresa (JPG, PNG ou WEBP, até 8 MB). A imagem será enviada à IA para leitura, sem ser armazenada pelo sistema.');
  note.className='cf-note';
  const status=el('p');status.className='cf-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const grid=el('div');grid.className='cf-grid';
  const review=el('div');review.className='cf-review';review.hidden=true;
  const inputs={};
  for (const [key,label,spec] of campos) {
    const wrap=el('label',label);wrap.className='cf-field';
    const input=el(Array.isArray(spec)?'select':'input');input.id='cf-'+key;wrap.htmlFor=input.id;
    if(Array.isArray(spec)){for(const [value,text] of spec){const o=el('option',text);o.value=value;input.append(o);}}
    else{input.type='text';input.maxLength=spec;if(['cep','codigoMunicipio'].includes(key))input.inputMode='numeric';}
    wrap.append(input);grid.append(wrap);inputs[key]=input;
  }
  actions.append(ia,reload,file);
  const footer=el('div');footer.className='cf-actions cf-footer';footer.append(save);
  panel.append(header,note,actions,paste,status,review,grid,footer);
  const aberto=()=>panel.hasAttribute('open');
  function abrirModal(){
    if(aberto()||blocked)return;
    if(typeof panel.showModal==='function')panel.showModal();else panel.setAttribute('open','');
    fechar.focus();
  }
  function fecharModal(){
    if(!aberto()||reading||saving)return;
    if(!review.hidden){limparReview();msg('Leitura descartada.');}
    if(typeof panel.close==='function')panel.close();else panel.removeAttribute('open');
    abrir.focus();
  }
  abrir.addEventListener('click',abrirModal);
  fechar.addEventListener('click',fecharModal);
  panel.addEventListener('cancel',e=>{e.preventDefault();fecharModal();});
  let id='',versao=0,epoch=0,dirty=false,ready=true,reading=false,saving=false,blocked=false,controller;
  const msg=(text,error=false)=>{status.textContent=text;status.classList.toggle('cf-error',error);};
  const sync=()=>{
    const lock=!ready||reading||saving||blocked;
    for(const input of Object.values(inputs))input.disabled=lock;
    abrir.disabled=blocked;fechar.disabled=reading||saving;
    ia.disabled=lock;save.disabled=lock||!dirty||!review.hidden;reload.disabled=reading||saving||blocked||!id;
    save.textContent=id?'Salvar dados fiscais':'Aplicar ao cadastro do cliente';
    file.disabled=lock;paste.contentEditable=lock?'false':'true';paste.setAttribute('aria-disabled',String(lock));
  };
  const values=()=>Object.fromEntries(Object.entries(inputs).map(([k,n])=>[k,n.value.trim()||null]));
  function preencher(dados={}){for(const [k,n] of Object.entries(inputs))n.value=dados[k]??'';}
  function limparReview(){review.hidden=true;review.replaceChildren();}
  function reset(manterAberto=false){
    if(!manterAberto&&aberto()){if(typeof panel.close==='function')panel.close();else panel.removeAttribute('open');}
    controller?.abort();epoch++;id='';versao=0;dirty=false;ready=true;reading=false;saving=false;blocked=false;file.value='';limparReview();preencher();msg('Preencha os dados fiscais ou use a IA. Salve o cliente para vincular as informações.');sync();
  }
  async function request(url,options={}) {
    const response=await fetch('/api/fiscal/clientes'+url,{credentials:'same-origin',cache:'no-store',...options,headers:{'X-Fiscal-Request':'1',...options.headers}});
    const data=await response.json().catch(()=>null);
    if(!response.ok||!data?.ok)throw new Error(data?.erro||'Entre no sistema ou recarregue a página para acessar os dados fiscais.');
    return data;
  }
  async function selecionar(codigo,manterAberto=false) {
    reset(manterAberto);id=String(codigo||'').trim();
    if(!id)return;
    const token=epoch;ready=false;controller=new AbortController();msg('Carregando dados fiscais...');sync();
    try {
      const {cadastro}=await request('/'+encodeURIComponent(id),{signal:controller.signal});
      if(token!==epoch)return;
      versao=cadastro?.versao||0;preencher(cadastro?.dados);ready=true;
      msg(cadastro?'Dados fiscais carregados. Confira antes de emitir.':'Nenhum dado fiscal cadastrado. Preencha ou use a IA.');
    } catch(e){if(token===epoch)msg(e.message,true);}
    finally{if(token===epoch)sync();}
  }
  grid.addEventListener('input',e=>{
    if([inputs.municipio,inputs.uf].includes(e.target))inputs.codigoMunicipio.value='';
    dirty=true;msg('Dados fiscais alterados. Salve após conferir.');sync();
  });
  ia.addEventListener('click',()=>file.click());
  file.addEventListener('change',()=>{
    const image=file.files[0];file.value='';
    if(image)lerImagem(image);
  });
  paste.addEventListener('beforeinput',e=>e.preventDefault());
  paste.addEventListener('paste',e=>{
    e.preventDefault();
    if(!aberto()||!ready||reading||saving||blocked)return;
    const data=e.clipboardData;
    const image=Array.from(data?.items||[]).find(item=>item.kind==='file'&&item.type.startsWith('image/'))?.getAsFile()
      ||Array.from(data?.files||[]).find(f=>f.type.startsWith('image/'));
    if(!image){msg('Nenhuma imagem encontrada na área de transferência. Copie uma imagem e cole aqui.',true);return;}
    lerImagem(image);
  });
  async function lerImagem(image){
    if(!aberto()||!ready||reading||saving||blocked)return;
    if(!['image/jpeg','image/png','image/webp'].includes(image.type)){msg('Formato não suportado. Use JPG, PNG ou WEBP.',true);return;}
    if(image.size>8*1024*1024){msg('A imagem excede 8 MB.',true);return;}
    const token=epoch;reading=true;limparReview();msg('IA analisando a imagem...');sync();
    try {
      const form=new FormData();form.append('imagem',image);
      const {dados,avisos}=await request('/extrair-imagem',{method:'POST',body:form});
      if(token!==epoch)return;
      review.hidden=false;
      review.append(el('strong','Confira os dados extraídos'));
      if(avisos?.length)for(const aviso of avisos)review.append(el('p',aviso));
      const selections=[];
      for(const [key,label] of campos){
        if(!dados?.[key])continue;
        const wrap=el('label');wrap.className='cf-suggestion';
        const check=el('input');check.type='checkbox';
        const old=inputs[key].value.trim(), next=dados[key];
        check.checked=!old||old===next;
        const value=el('span',label+': '+next+(old&&old!==next?' (atual: '+old+')':''));
        wrap.append(check,value);review.append(wrap);selections.push({key,check,next});
      }
      const cancelar=btn('Descartar leitura');
      cancelar.addEventListener('click',()=>{limparReview();msg('Leitura descartada.');sync();});
      if(selections.length){
        const aplicar=btn('Aplicar dados selecionados');
        aplicar.addEventListener('click',()=>{
          if(token!==epoch)return;
          if(selections.some(x=>x.check.checked&&['municipio','uf'].includes(x.key)&&inputs[x.key].value!==x.next))inputs.codigoMunicipio.value='';
          for(const {key,check,next} of selections)if(check.checked){inputs[key].value=next;dirty=true;}
          limparReview();msg('Dados aplicados ao formulário. Confira e salve.');sync();
        });
        review.append(aplicar);
      }
      review.append(cancelar);msg('Leitura concluída. Nenhum dado foi salvo.');
    } catch(e){if(token===epoch)msg(e.message,true);}
    finally{if(token===epoch){reading=false;sync();}}
  }
  function capturar(){
    if(reading||saving||!review.hidden)throw new Error('Finalize ou descarte a leitura e aguarde a gravação fiscal antes de salvar.');
    if(!dirty)return null;
    if(!ready)throw new Error('Recarregue os dados fiscais antes de salvar.');
    return {versao,dados:values(),epoch,favorecido:id};
  }
  async function salvarPara(codigo,draft) {
    if(!draft)return;
    if(!/^\d+$/.test(String(codigo||''))||Number(codigo)<=0)throw new Error('O código do cliente não foi retornado. Localize o cliente antes de gravar os dados fiscais.');
    if(draft.favorecido && String(draft.favorecido).replace(/^0+/,'')!==String(codigo).replace(/^0+/,''))throw new Error('O cliente retornado diverge da seleção. Dados fiscais não gravados.');
    const same=draft.epoch===epoch;
    if(same){id=String(codigo);saving=true;sync();msg('Salvando dados fiscais...');}
    try {
      const {cadastro}=await request('/'+encodeURIComponent(codigo),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({versao:draft.versao,dados:draft.dados})});
      if(draft.epoch===epoch){versao=cadastro.versao;preencher(cadastro.dados);dirty=false;msg('Dados fiscais salvos. Confira antes de emitir.');}
    } catch(e){if(draft.epoch===epoch)msg(e.message,true);throw e;}
    finally{if(draft.epoch===epoch){saving=false;sync();}}
  }
  save.addEventListener('click',async()=>{
    try{
      const draft=capturar();
      if(id){await salvarPara(id,draft);}
      else{msg('Dados fiscais preparados. Serão vinculados ao salvar o cliente.');}
      fecharModal();
    }catch(e){msg(e.message,true);}
  });
  reload.addEventListener('click',()=>{if(!dirty||window.confirm('Descartar alterações fiscais não salvas?'))selecionar(id,true);});
  window.ClienteFiscal={reset,selecionar,capturar,salvarPara,bloquear(v){blocked=v;sync();}};
  reset();
})();
