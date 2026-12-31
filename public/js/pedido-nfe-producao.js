'use strict';
(()=>{
  const $=id=>document.getElementById(id),modal=$('modalPedidoNfe'),sec=$('pedidoNfeProducao');
  if(!modal||!sec)return;
  const form=$('nfeProdForm'),status=$('nfeProdStatus'),historico=$('nfeProdHistorico'),resumo=$('nfeProdResumo'),acoes=$('nfeProdAcoes');
  const base='/api/fiscal/nfe/rascunho';let pedido,geracao=0,ocupado=false,previa=null,ativo=null;
  const labels={preparado:'Preparada, não enviada',enviando:'Envio registrado; consulte a chave',incerto:'Resultado inconclusivo; não reenvie',autorizado:'Autorizada pela SEFAZ',rejeitado:'Rejeitada',descartado:'Descartada'};
  function msg(t){status.textContent=t;}
  function el(tag,text){const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;}
  function button(text,fn){const b=el('button',text);b.type='button';b.className='btn btn-primary';b.addEventListener('click',fn);return b;}
  function link(text,r,t){const a=el('a',text);a.className='btn btn-secondary';a.href=base+'/producao/'+encodeURIComponent(r.chave)+'/documento/'+t;a.target='_blank';a.rel='noopener';return a;}
  function limpar(){geracao++;pedido=null;previa=null;ativo=null;ocupado=false;sec.hidden=true;form.hidden=true;form.reset();historico.replaceChildren();resumo.replaceChildren();resumo.hidden=true;acoes.replaceChildren();}
  function endpoint(s=''){return base+'/pedidos/'+encodeURIComponent(pedido.id)+'/producao'+s+'?numero='+encodeURIComponent(pedido.numero);}
  async function request(url,body){
    const opt={credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'}};
    if(body!==undefined){opt.method='POST';opt.headers['Content-Type']='application/json';opt.headers['X-Fiscal-Request']='1';opt.body=JSON.stringify(body);}
    const r=await fetch(url,opt),j=await r.json();if(!r.ok||j.ok!==true)throw new Error(j.erro||'Falha ao acessar emissão real.');return j;
  }
  function registro(r){
    if(r.ambiente!=='1'||!/^25\d{42}$/.test(r.chave))throw new Error('Retorno inválido da emissão real.');
    const item=el('div');item.append(el('p',r.serie+' / '+r.numero+' — '+(labels[r.estado]||r.estado)+(r.protocolo?' · Protocolo '+r.protocolo:'')+(r.motivo?' · '+r.motivo:'')));
    if(r.estado==='autorizado')item.append(link('XML autorizado',r,'xml'),link('DANFE (PDF)',r,'danfe'));
    else if(['preparado','enviando','incerto'].includes(r.estado)){
      if(r.estado==='preparado'){
        item.append(button('Transmitir NF-e real',()=>acao(r,'transmitir','TRANSMITIR_NFE_REAL','Emitir a NF-e REAL nº '+r.numero+', série '+r.serie+'? A autorização terá valor fiscal.')));
        item.append(button('Descartar sem enviar',()=>acao(r,'descartar','DESCARTAR_NFE_REAL','Descartar a preparação? Revise a inutilização do número com a contabilidade.')));
      }else item.append(button('Consultar autorização',()=>acao(r,'consultar',null,null)));
    }
    return item;
  }
  async function carregar(){
    const g=geracao;form.hidden=true;msg('Consultando emissor de produção…');
    try{
      const j=await request(endpoint());if(g!==geracao)return;
      historico.replaceChildren();ativo=j.tentativas.find(r=>['preparado','enviando','incerto','autorizado'].includes(r.estado));
      for(const r of j.tentativas)historico.append(registro(r));
      form.hidden=!j.disponivel||Boolean(ativo);previa=null;resumo.hidden=true;acoes.replaceChildren();
      msg(ativo?'Confira a situação registrada abaixo.':j.disponivel?'Selecione as condições reais da venda.':j.motivo);
    }catch(e){if(g===geracao)msg(e.message);}
  }
  async function acao(r,tipo,confirmacao,pergunta){
    if(ocupado||!pedido||(pergunta&&!window.confirm(pergunta)))return;
    const g=geracao;ocupado=true;msg('Processando…');
    try{
      const j=await request(base+'/producao/'+encodeURIComponent(r.chave)+'/'+tipo,confirmacao?{confirmacao}:{});
      if(g!==geracao)return;
      await carregar();
      if(g===geracao)msg((labels[j.resultado.estado]||j.resultado.estado)+(j.resultado.motivo?' · '+j.resultado.motivo:''));
    }catch(e){if(g===geracao){await carregar();if(g===geracao)msg(e.message+' · Confira o histórico antes de tentar outra ação.');}}
    finally{if(g===geracao)ocupado=false;}
  }
  function mostrarPrevia(d,entrada){
    previa={d,entrada};resumo.replaceChildren(el('h4','Conferência final antes de reservar número'),el('p',d.emitente+' → '+d.cliente+' | '+d.documento+' | IE '+d.ie),el('p',[d.endereco.logradouro,d.endereco.numero,d.endereco.complemento,d.endereco.bairro,d.endereco.municipio,d.uf,d.endereco.cep].filter(Boolean).join(' · ')),el('p','Série '+d.serie+' · Total R$ '+d.total+' · Perfil: '+d.referenciaContabil));
    const tabela=el('table'),thead=el('thead'),tr=el('tr');for(const h of ['Produto','Qtd. / un.','Preço','Subtotal','NCM','CFOP','Origem/CSOSN','IPI (CST/enq.) / PIS / COFINS','Trib. aprox.'])tr.append(el('th',h));thead.append(tr);tabela.append(thead);
    const tb=el('tbody');for(const i of d.itens){const row=el('tr');for(const x of [i.descricao,i.quantidade+' '+i.unidade,i.preco,i.subtotal,i.ncm,i.cfop,i.origem+'/'+i.csosn,[i.ipi+'-'+i.cEnqIpi,i.pis,i.cofins].join('/'),Number(i.tributos).toFixed(2)])row.append(el('td',x));tb.append(row);}tabela.append(tb);
    const box=el('div');box.className='nfe-tabela';box.append(tabela);resumo.append(box,el('p','Informações complementares: '+d.informacoesComplementares),el('p','Pagamento: '+({'01':'Dinheiro','20':'Pix chave/estático'}[entrada.pagamento])+' à vista · Presença: '+({1:'Presencial',2:'Internet',3:'Teleatendimento',9:'Outros'}[entrada.presenca])+' · Frete: '+({1:'Contratado pelo cliente',4:'Transporte próprio do cliente'}[entrada.frete])+' · '+entrada.volumes+' '+entrada.especie+' · Peso bruto '+entrada.pesoBruto+' kg / líquido '+entrada.pesoLiquido+' kg'));resumo.hidden=false;
    acoes.replaceChildren(button('Preparar NF-e real',async()=>{
      if(ocupado||!previa||!window.confirm('Confirma os dados fiscais, o valor integral da venda e que nenhuma outra NF-e foi emitida para este pedido? A preparação reservará um número real.'))return;
      const g=geracao;ocupado=true;msg('Preparando e assinando XML…');
      try{
        const r=await request(endpoint('/preparar'),{confirmacao:'PREPARAR_NFE_REAL',entrada:previa.entrada,revisao:previa.d.revisao});
        if(g!==geracao)return;await carregar();if(g===geracao)msg('NF-e preparada; ainda não foi transmitida. Confira e confirme a transmissão.');
      }catch(e){if(g===geracao){await carregar();if(g===geracao)msg(e.message);}}
      finally{if(g===geracao)ocupado=false;}
    }));
  }
  form.addEventListener('input',()=>{previa=null;resumo.hidden=true;acoes.replaceChildren();});
  form.addEventListener('submit',async e=>{
    e.preventDefault();if(ocupado||!pedido||!form.reportValidity())return;
    const f=new FormData(form),entrada={pagamento:f.get('pagamento'),presenca:f.get('presenca'),frete:f.get('frete'),volumes:Number(f.get('volumes')),especie:f.get('especie'),pesoBruto:String(f.get('pesoBruto')).replace(',','.'),pesoLiquido:String(f.get('pesoLiquido')).replace(',','.'),semNotaAnterior:f.get('semNotaAnterior')!==null};
    const g=geracao;ocupado=true;msg('Conferindo dados e regras aprovadas…');
    try{const j=await request(endpoint('/previa'),entrada);if(g===geracao){mostrarPrevia(j.resultado,entrada);msg('Confira os dados antes de reservar a numeração.');}}
    catch(e){if(g===geracao)msg(e.message);}finally{if(g===geracao)ocupado=false;}
  });
  modal.addEventListener('pedido-nfe-reset',limpar);
  modal.addEventListener('pedido-nfe-carregado',e=>{limpar();pedido=e.detail;sec.hidden=false;carregar();});
})();
