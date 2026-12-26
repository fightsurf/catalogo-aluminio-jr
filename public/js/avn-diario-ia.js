/* Diário alimentar: interpretação em texto e revisão obrigatória antes de gravar. */
(()=>{
'use strict';
const $=id=>document.getElementById(id),ctx=window.AVNNutricaoInterno;
if(!ctx||!$('modalDiarioIA'))return;
const {state,MEALS,api,send,loadDaily,show,userGuard}=ctx;
const modal=$('modalDiarioIA'),entrada=$('textoDiarioIA'),status=$('statusDiarioIA'),interpretar=$('interpretarDiarioIA'),revisao=$('formRevisaoDiarioIA'),lista=$('itensDiarioIA'),registrar=$('registrarDiarioIA'),fechar=$('fecharDiarioIA');
let sessao=null,linhas=[],versao=0,ocupado=false,salvando=false;
const atual=s=>s===sessao&&s.usuarioId===state.usuarioId&&s.data===state.data&&modal.open;
const nome=f=>[f.nome,f.preparo,f.marca].filter(Boolean).join(' · ');
const limpar=()=>{linhas=[];lista.replaceChildren();revisao.hidden=true;registrar.disabled=true;};
function validar(){
 registrar.disabled=ocupado||!linhas.length||linhas.some(l=>!l.alimento||!Number.isFinite(Number(l.peso.value))||Number(l.peso.value)<=0||Number(l.peso.value)>10000);
}
function bloquear(sim,salvamento=false){
 ocupado=sim;salvando=sim&&salvamento;interpretar.disabled=sim;entrada.disabled=sim||!modal.open;fechar.disabled=salvando;
 lista.querySelectorAll('input,button').forEach(e=>e.disabled=sim);
 validar();
}
function abrir(refeicao){
 try{userGuard();if(!Object.hasOwn(MEALS,refeicao))return;
  ++versao;sessao={usuarioId:state.usuarioId,data:state.data,refeicao};limpar();status.textContent='';entrada.value='';
  $('tituloDiarioIA').textContent='Adicionar alimentos com IA · '+MEALS[refeicao];
  modal.showModal();bloquear(false);entrada.focus();
 }catch(e){show(e.message,true);}
}
function criarLinha(item,s){
 const bloco=document.createElement('section');bloco.className='card stack';
 const original=document.createElement('strong');original.textContent=item.trecho;
 const selecao=document.createElement('p');selecao.setAttribute('aria-live','polite');
 const aviso=document.createElement('p');aviso.className='muted';aviso.textContent=item.observacao||'';
 const labelBusca=document.createElement('label');labelBusca.className='avn-field';labelBusca.textContent='Buscar outro alimento';
 const busca=document.createElement('input');busca.type='search';busca.placeholder=item.nome_busca||'Digite o nome do alimento';busca.autocomplete='off';labelBusca.append(busca);
 const resultado=document.createElement('div');resultado.setAttribute('role','group');resultado.setAttribute('aria-label','Alimentos encontrados');
 Object.assign(resultado.style,{display:'grid',gap:'4px',maxHeight:'180px',overflowY:'auto'});
 const msgBusca=document.createElement('small');msgBusca.className='muted';msgBusca.setAttribute('role','status');
 const labelPeso=document.createElement('label');labelPeso.className='avn-field';labelPeso.textContent='Quantidade (g)';
 const peso=document.createElement('input');peso.type='number';peso.min='0.1';peso.max='10000';peso.step='any';peso.required=true;peso.value=item.gramas??'';labelPeso.append(peso);
 const remover=document.createElement('button');remover.type='button';remover.className='secondary';remover.textContent='Remover item';
 const linha={alimento:item.alimento||null,peso,bloco};
 let timer,rev=0;
 const atualizarSelecao=()=>{selecao.textContent=linha.alimento?'Alimento selecionado: '+nome(linha.alimento):'Nenhum alimento selecionado';validar();};
 function escolher(f){if(!atual(s)||ocupado)return;rev++;clearTimeout(timer);linha.alimento=f;busca.value='';resultado.replaceChildren();msgBusca.textContent='';atualizarSelecao();}
 busca.addEventListener('input',()=>{
  clearTimeout(timer);const r=++rev,q=busca.value.trim();resultado.replaceChildren();msgBusca.textContent='';
  if(!q)return;
  linha.alimento=null;atualizarSelecao();
  msgBusca.textContent='Buscando no cadastro…';
  timer=setTimeout(async()=>{
   try{
    const alimentos=await api('/alimentos?usuarioId='+encodeURIComponent(s.usuarioId)+'&busca='+encodeURIComponent(q));
    if(!atual(s)||r!==rev||!bloco.isConnected||ocupado)return;
    const encontrados=alimentos.filter(f=>f.tipo!=='medicamento').slice(0,40);
    for(const f of encontrados){const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=nome(f);b.addEventListener('click',()=>escolher(f));resultado.append(b);}
    msgBusca.textContent=encontrados.length?'Selecione o alimento correto.':'Nenhum alimento encontrado.';
   }catch(e){if(atual(s)&&r===rev)msgBusca.textContent=e.message;}
  },180);
 });
 peso.addEventListener('input',validar);
 remover.addEventListener('click',()=>{if(ocupado)return;rev++;clearTimeout(timer);linhas=linhas.filter(l=>l!==linha);bloco.remove();validar();});
 bloco.append(original,selecao,aviso,labelBusca,msgBusca,resultado,labelPeso,remover);
 lista.append(bloco);linhas.push(linha);atualizarSelecao();
}
$('listaDiario').addEventListener('click',e=>{
 const b=e.target.closest('[data-diario-adicionar-ia]');if(b)abrir(b.dataset.diarioAdicionarIa);
});
fechar.addEventListener('click',()=>{if(!salvando)modal.close();});
modal.addEventListener('cancel',e=>{if(salvando)e.preventDefault();});
modal.addEventListener('close',()=>{++versao;sessao=null;limpar();bloquear(false);});
for(const id of ['usuario','dataDiario'])$(id).addEventListener('change',()=>{if(modal.open&&!salvando)modal.close();});
entrada.addEventListener('input',()=>{++versao;limpar();status.textContent='';});
$('formTextoDiarioIA').addEventListener('submit',async e=>{
 e.preventDefault();if(ocupado||!atual(sessao))return;
 const s=sessao,r=++versao,texto=entrada.value.trim();if(!texto)return;
 limpar();bloquear(true);status.textContent='Interpretando o texto e procurando no cadastro de alimentos…';
 try{
  const data=await api('/diario/'+encodeURIComponent(s.usuarioId)+'/interpretar-ia',{method:'POST',body:JSON.stringify({texto})});
  if(!atual(s)||r!==versao)return;
  if(!Array.isArray(data.itens)||!data.itens.length)throw Error('Nenhum alimento identificado.');
  data.itens.forEach(i=>criarLinha(i,s));revisao.hidden=false;
  status.textContent='Confirme cada alimento e peso. Nada foi registrado ainda.';
 }catch(err){if(atual(s)&&r===versao)status.textContent=err.message;}
 finally{if(atual(s)&&r===versao)bloquear(false);}
});
revisao.addEventListener('submit',async e=>{
 e.preventDefault();validar();if(registrar.disabled||!atual(sessao))return;
 const s=sessao,itens=linhas.map(l=>({alimento_id:String(l.alimento.id),quantidade_g:Number(l.peso.value)}));
 bloquear(true,true);status.textContent='Registrando alimentos confirmados…';
 let resposta;
 try{
  resposta=await send('/diario/'+encodeURIComponent(s.usuarioId)+'/registrar-lote','POST',{data:s.data,refeicao:s.refeicao,itens});
 }catch(err){
  if(atual(s)){status.textContent=err.message+' Se houve falha de conexão, atualize o diário e confira antes de tentar novamente.';bloquear(false);}
  return;
 }
 if(modal.open&&sessao===s){bloquear(false);modal.close();}
 if(s.usuarioId===state.usuarioId&&s.data===state.data){
  try{await loadDaily();}catch{show('Alimentos registrados. Atualize os totais para conferir.',true);return;}
 }
 show(resposta.inseridos+' alimento(s) registrados no diário.');
});
})();
