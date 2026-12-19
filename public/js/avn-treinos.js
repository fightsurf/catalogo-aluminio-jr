/* AVN Treinamento — Render. Sem dependência do app Android. */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const page=document.body.dataset.page;
const API='/avn/sistema/api/treinos';
const NOMES=['Segunda','Terça','Quarta','Quinta','Sexta','Sábado','Domingo'];
const state={usuarios:[],grupos:[],exercicios:[],nomes:new Map(),planos:[],usuarioId:'',filtro:'',grupo:'',dia:0,plano:null,treino:null,treinoDia:0};
const esc = value => String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isId = v => /^\d+$/.test(String(v||''));
const formatCarga = x => x?.carga_unidade==='placas' ? (x.carga_placas??'-')+' placas' : (x?.carga_kg??'-')+' kg';
// A carga do último treino é sugerida na próxima execução; o valor planejado permanece intacto.
function cargaParaSessao(item) {
 const unidade=item?.ultima_carga_unidade;
 if(unidade!=='kg'&&unidade!=='placas')return {...item};
 return {...item,carga_unidade:unidade,
  carga_kg:unidade==='kg'?item.ultima_carga_kg:null,
  carga_placas:unidade==='placas'?item.ultima_carga_placas:null};
}
function nomeComCarga(nome,item){
 const x=cargaParaSessao(item||{}),placas=x.carga_unidade==='placas',valor=placas?x.carga_placas:x.carga_kg;
 return valor===null||valor===undefined||valor===''?nome:nome+' ('+valor+' '+(placas?'placas':'kg')+')';
}
const isAnimated = url => typeof url==='string' && /^\/avn\/sistema\/midias\/[a-z0-9-]+\/frame-1\.svg$/.test(url);
const isPngAnimated = url => typeof url==='string' && /^\/avn\/sistema\/midias\/[a-z0-9-]+\/frame-1\.png$/.test(url);
let frame=1;
function animateVisible(){if(document.hidden||window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;frame=frame===3?1:frame+1;document.querySelectorAll('img.avn-animated').forEach(img=>{const rect=img.getBoundingClientRect();if(rect.bottom<0||rect.top>innerHeight)return;const base=img.dataset.base;if(base)img.src=base.replace('/frame-1.svg','/frame-'+frame+'.svg');});}
setInterval(animateVisible,950);
let toastTimer;
function toast(message,error=false){const t=$('toast');t.textContent=message;t.className='toast'+(error?' error':'');t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,5000);}
async function fetchJSON(endpoint,options={}){
  const resp=await fetch(API+endpoint,{credentials:'same-origin',headers:{'Content-Type':'application/json'},...options});
  if(resp.redirected && resp.url.includes('/login'))throw Error('Sessão expirada: faça login novamente.');
  const data=await resp.json().catch(()=>{throw Error('Resposta inválida do servidor (HTTP '+resp.status+'). Atualize a página e tente novamente.');});
  if(!resp.ok)throw Error((data.erro||'Operação não concluída.')+' (HTTP '+resp.status+')');return data;
}
async function users(){
  const resp=await fetch('/api/avn/usuarios',{credentials:'same-origin'});
  if(!resp.ok)throw Error('Não foi possível carregar usuários.');state.usuarios=await resp.json();
  const stored=localStorage.getItem('avn_treinos_usuario')||'';
  state.usuarioId=state.usuarios.some(x=>String(x.id)===stored)?stored:String(state.usuarios[0]?.id||'');
  const select=$('usuario');select.innerHTML='<option value="">Selecione usuário</option>'+state.usuarios.map(u=>`<option value="${u.id}">${esc(u.nome)}</option>`).join('');select.value=state.usuarioId;
  select.addEventListener('change',async()=>{state.usuarioId=select.value;localStorage.setItem('avn_treinos_usuario',state.usuarioId);state.plano=null;state.treino=null;if(page==='montador'&&location.search)history.replaceState(null,'',location.pathname);try{await show();}catch(e){toast(e.message,true)}});
}
async function base(){state.grupos=await fetchJSON('/grupos');await buscarExercicios();}
async function buscarExercicios(){state.exercicios=await fetchJSON('/exercicios?busca='+encodeURIComponent(state.filtro)+'&grupo='+encodeURIComponent(state.grupo));state.exercicios.forEach(e=>state.nomes.set(Number(e.id),e.nome));}
// Fotos encontradas pelo servidor são reutilizadas no catálogo e nos snapshots desta sessão.
function aplicarMidiasWeb(midias,itens=[]){
 const map=new Map((midias||[]).map(x=>[Number(x.id),x]));
 for(const x of [...state.exercicios,...itens]){
  const m=map.get(Number(x.exercicio_id??x.id));
  if(m&&!String(x.midia_url||'').trim()){x.midia_url=m.midia_url;x.midia_tipo=m.midia_tipo;}
 }
}
async function buscarMidiasAusentes(itens){
 const ids=[...new Set(itens.filter(x=>!String(x.midia_url||'').trim()).map(x=>Number(x.exercicio_id??x.id)).filter(n=>Number.isSafeInteger(n)&&n>0))];
 if(!ids.length)return;
 try{
  for(let i=0;i<ids.length;i+=800){
   const r=await fetchJSON('/exercicios/midias-ausentes',{method:'POST',body:JSON.stringify({ids:ids.slice(i,i+800)})});
   aplicarMidiasWeb(r.midias,itens);
  }
 }catch(e){console.warn('AVN: busca de imagem indisponível',e.message);}
}
function media(ex,small=false){
 if(!ex?.midia_url)return `<div class="thumb" title="Sem mídia cadastrada">Sem mídia</div>`;
 const url=esc(ex.midia_url),name=esc(ex.nome);
 if(ex.midia_tipo==='video')return `<video class="thumb" src="${url}" autoplay muted loop playsinline preload="metadata" title="Demonstração: ${name}"></video>`;
 const anim=isAnimated(ex.midia_url);
 const img=`<img class="thumb ${anim?'avn-animated':''}" src="${url}" data-base="${url}" alt="Demonstração ilustrada: ${name}" loading="lazy" decoding="async" onerror="this.onerror=null;this.classList.add('media-missing');this.alt='Imagem indisponível';">`;
 return (anim||isPngAnimated(ex.midia_url))?`<span class="thumb-frame" title="Demonstração animada: ${name}">${img}</span>`:img;
}
function selectGrupos(){return `<option value="">Todos os grupos</option>`+state.grupos.map(g=>`<option value="${esc(g.slug)}" ${state.grupo===g.slug?'selected':''}>${esc(g.nome)}</option>`).join('');}
function usuarioGuard(){if(state.usuarioId)return false;$('conteudo').innerHTML='<div class="empty">Cadastre e selecione um usuário na Central AVN para começar.</div>';return true;}
function campo(nome,id,value='',type='text',extra=''){return `<label class="label">${nome}<input id="${id}" type="${type}" value="${esc(value)}" ${extra}></label>`;}
function preview(ex){if(!ex?.midia_url)return '<div class="empty">Sem demonstração cadastrada. Use somente mídia com licença de uso.</div>';
 const url=esc(ex.midia_url);
 if(ex.midia_tipo==='video')return `<video class="media-preview" src="${url}" controls playsinline preload="metadata"></video>`;
 const anim=isAnimated(ex.midia_url);
 const img=`<img class="media-preview ${anim?'avn-animated':''}" data-base="${url}" src="${url}" alt="Demonstração ilustrada" loading="lazy" decoding="async">`;
 return (anim||isPngAnimated(ex.midia_url))?`<div class="media-preview-frame">${img}</div>`:img;
}
function htmlExercicios(){
 $('conteudo').innerHTML=`<div class="avn-exercicios-centered"><section class="card stack">
 <div class="avn-action-header"><h2>Consultar exercícios</h2><div class="row"><button type="button" class="btn small" id="syncCatalog">Atualizar catálogo local</button><button type="button" class="btn primary" id="novoExercicio">+ Cadastrar exercício</button></div></div>
 <div class="filters">${campo('Pesquisar (ignora acentos)','busca',state.filtro,'search','placeholder="Ex.: rosca scott"')}<label class="label">Grupo muscular<select id="grupo">${selectGrupos()}</select></label></div>
 <span class="hint" id="quantidade"></span><div id="lista-exercicios" class="exercise-list"></div></section></div>
 <dialog id="modalExercicio" class="avn-dialog"><div class="avn-dialog-header"><h2 id="formTitle">Cadastrar exercício</h2><button type="button" class="btn ghost" id="fecharExercicio">Fechar ×</button></div>
 <form id="formExercicio" class="stack"><input type="hidden" id="exId"><label class="label">Nome<input id="exNome" maxlength="160" required></label>
 <div class="filters"><label class="label">Grupo<select id="exGrupo" required>${state.grupos.map(g=>`<option value="${g.id}">${esc(g.nome)}</option>`).join('')}</select></label>${campo('Equipamento','exEquip','Livre','text','maxlength="100"')}</div>
 <label class="label">Instruções<textarea id="exInstrucoes" maxlength="5000"></textarea></label>
 <div class="filters"><label class="label">Tipo de mídia<select id="exTipo"><option value="imagem">Imagem</option><option value="gif">GIF animado / SVG</option><option value="video">Vídeo MP4/WebM</option></select></label>${campo('URL HTTPS ou biblioteca AVN','exMidia','','text','placeholder="https://... ou /avn/sistema/midias/..."')}</div>
 <div class="ex-media-upload">
 <label class="label" for="exPaste">Colar imagem ou GIF</label>
 <textarea id="exPaste" rows="2" placeholder="Toque ou clique aqui e cole a imagem (Ctrl+V)." aria-describedby="exUploadHint"></textarea>
 <div class="row"><button type="button" class="btn small" id="exClipboard">Colar da área de transferência</button><button type="button" class="btn small" id="exChooseFile">Selecionar arquivo</button></div>
 <input type="file" id="exFile" accept="image/gif,image/png,image/jpeg,image/webp,.gif,.png,.jpg,.jpeg,.webp" hidden>
 <small class="hint" id="exUploadHint">GIF, PNG, JPG ou WebP até 10 MB. Se o navegador copiar apenas um quadro do GIF, selecione o arquivo GIF original.</small>
 <div id="exUploadStatus" role="status" aria-live="polite"></div></div>
 <div id="exPreview" class="empty">Demonstração não cadastrada</div><div class="row"><button type="submit" class="btn primary">Salvar exercício</button><button type="button" class="btn danger hide" id="exDesativar">Desativar</button></div></form>
 <p class="hint">Ilustrações originais licenciadas pelo Workout Guide / Bryl Lim (CC BY-SA 4.0).</p></dialog>`;
 $('busca').oninput=debounce(async()=>{state.filtro=$('busca').value;await buscarExercicios();renderExerciciosLista();},250);
 $('grupo').onchange=async()=>{state.grupo=$('grupo').value;await buscarExercicios();renderExerciciosLista();};
 $('syncCatalog').onclick=async()=>{const b=$('syncCatalog');b.disabled=true;try{const r=await fetchJSON('/catalogo/sincronizar',{method:'POST'});toast(r.total+' exercícios processados.');state.grupos=await fetchJSON('/grupos');await buscarExercicios();htmlExercicios();}catch(e){toast('Falha ao atualizar: '+e.message,true);b.disabled=false;}};
 $('novoExercicio').onclick=()=>{fillEx(null);$('modalExercicio').showModal();};
 $('fecharExercicio').onclick=()=>$('modalExercicio').close();
 $('formExercicio').onsubmit=salvarExercicio;
 $('exDesativar').onclick=desativarExercicio;
 $('exTipo').onchange=atualizarPreview;
 $('exMidia').oninput=atualizarPreview;
 configurarUploadExercicio();
 renderExerciciosLista();
}
function renderExerciciosLista(){
 const list=$('lista-exercicios');if(!list)return;
 $('quantidade').textContent=state.exercicios.length+' exercício(s) encontrado(s)';
 list.innerHTML=state.exercicios.length?state.exercicios.map(e=>`<div class="exercise">${media(e)}<div class="grow"><strong>${esc(e.nome)}</strong><small>${esc(e.grupo)} · ${esc(e.equipamento)}</small></div><button class="btn small" data-editar="${e.id}" aria-label="Editar ${esc(e.nome)}">Editar</button></div>`).join(''):'<div class="empty">Nenhum exercício encontrado.</div>';
 list.querySelectorAll('[data-editar]').forEach(b=>b.onclick=()=>{fillEx(state.exercicios.find(e=>String(e.id)===b.dataset.editar));$('modalExercicio').showModal();});
}
const EX_IMAGE_MIMES=['image/gif','image/png','image/jpeg','image/webp'];
function configurarUploadExercicio(){
 const modal=$('modalExercicio'),form=$('formExercicio'),input=$('exFile'),paste=$('exPaste');
 const status=$('exUploadStatus');
 const busy=()=>form.dataset.uploading==='true';
 modal.oncancel=event=>{if(busy())event.preventDefault();};
 $('exChooseFile').onclick=()=>input.click();
 input.onchange=()=>{const f=input.files?.[0];input.value='';if(f)enviarMidiaExercicio(f);};
 modal.addEventListener('paste',event=>{
  const clipboard=event.clipboardData;
  const items=Array.from(clipboard?.items||[]);
  const files=Array.from(clipboard?.files||[]);
  const images=[...items.filter(x=>x.kind==='file'&&EX_IMAGE_MIMES.includes(x.type)).map(x=>x.getAsFile()).filter(Boolean),...files.filter(x=>EX_IMAGE_MIMES.includes(x.type))];
  const image=images.find(x=>x.type==='image/gif')||images[0];
  if(image){event.preventDefault();if(!busy())enviarMidiaExercicio(image);}
 });
 paste.oninput=()=>{paste.value='';status.textContent='Cole uma imagem copiada ou selecione um arquivo. Para links, use o campo de URL.';};
 $('exClipboard').onclick=async()=>{
  if(busy())return;
  const version=form.dataset.mediaVersion;
  try{
   if(!navigator.clipboard?.read)throw Error('Leitura da área de transferência não disponível.');
   const items=await navigator.clipboard.read();
   if(!modal.open||busy()||form.dataset.mediaVersion!==version)return;
   for(const type of EX_IMAGE_MIMES){
    const item=items.find(x=>x.types.includes(type));
    if(item){const blob=await item.getType(type);if(modal.open&&!busy()&&form.dataset.mediaVersion===version)await enviarMidiaExercicio(blob);return;}
   }
   status.textContent='Nenhuma imagem disponível na área de transferência.';
  }catch(_){if(!modal.open||form.dataset.mediaVersion!==version)return;status.textContent='Clique na área de colagem e use Ctrl+V, ou selecione o arquivo.';paste.focus();}
 };
}
function exUploadControls(form,disabled){
 form.dataset.uploading=String(disabled);
 for(const id of ['exFile','exChooseFile','exClipboard','exPaste','exMidia','exTipo','fecharExercicio','exDesativar'])$(id).disabled=disabled;
 form.querySelector('button[type="submit"]').disabled=disabled;
}
async function enviarMidiaExercicio(file){
 const form=$('formExercicio'),status=$('exUploadStatus');
 if(form.dataset.uploading==='true')return;
 if(!file.size){status.textContent='Arquivo vazio.';return;}
 if(file.size>10*1024*1024){status.textContent='Arquivo maior que 10 MB.';return;}
 exUploadControls(form,true);
 status.textContent='Enviando imagem…';
 try{
  const body=new FormData();
  body.append('arquivo',file,file.name||'imagem');
  const result=await fetchJSON('/exercicios/midia-upload',{method:'POST',headers:{'Accept':'application/json','X-AVN-Upload':'1'},body});
  if($('formExercicio')!==form)return;
  $('exMidia').value=result.midia_url;
  $('exTipo').value=result.midia_tipo;
  atualizarPreview();
  status.textContent='Imagem enviada. Clique em Salvar exercício para vincular.';
 }catch(e){status.textContent='Falha no envio: '+e.message;}
 finally{if($('formExercicio')===form)exUploadControls(form,false);}
}
function fillEx(e){const form=$('formExercicio');form.dataset.mediaVersion=String(Number(form.dataset.mediaVersion||0)+1);$('exFile').value='';$('exPaste').value='';$('exUploadStatus').textContent='';$('formTitle').textContent=e?'Editar exercício':'Cadastrar exercício';$('exId').value=e?.id||'';$('exNome').value=e?.nome||'';$('exGrupo').value=e?.grupo_id||state.grupos[0]?.id||'';$('exEquip').value=e?.equipamento||'Livre';$('exInstrucoes').value=e?.instrucoes||'';$('exTipo').value=e?.midia_tipo||'imagem';$('exMidia').value=e?.midia_url||'';$('exDesativar').classList.toggle('hide',!e);atualizarPreview();}
function atualizarPreview(){const url=$('exMidia').value.trim();$('exPreview').innerHTML=(/^https:\/\//i.test(url)||isAnimated(url)||isPngAnimated(url))?preview({midia_url:url,midia_tipo:$('exTipo').value}):'<div class="empty">Informe a URL HTTPS de uma mídia licenciada.</div>';}
async function salvarExercicio(evt){evt.preventDefault();if($('formExercicio').dataset.uploading==='true')return;const id=$('exId').value;const body={nome:$('exNome').value,grupo_id:$('exGrupo').value,equipamento:$('exEquip').value,instrucoes:$('exInstrucoes').value,midia_tipo:$('exTipo').value,midia_url:$('exMidia').value};
 try{await fetchJSON('/exercicios'+(id?'/'+id:''),{method:id?'PUT':'POST',body:JSON.stringify(body)});toast('Exercício salvo.');await buscarExercicios();renderExerciciosLista();fillEx(null);$('modalExercicio')?.close();}catch(e){toast(e.message,true);}}
async function desativarExercicio(){const id=$('exId').value;if(!id||!confirm('Desativar este exercício? Ele permanecerá nos treinos históricos.'))return;
 try{await fetchJSON('/exercicios/'+id,{method:'DELETE'});await buscarExercicios();renderExerciciosLista();fillEx(null);$('modalExercicio')?.close();toast('Exercício desativado.');}catch(e){toast(e.message,true);}}
function novoPlano(){return {id:null,usuario_id:Number(state.usuarioId),nome:'Treino semanal',descricao:'',dias:NOMES.map((_,i)=>({dia_semana:i,exercicios:[]}))};}
function diaAtual(){return state.plano.dias.find(d=>Number(d.dia_semana)===state.dia);}
function getDia(exercicios,day){let d=exercicios.find(x=>Number(x.dia_semana)===day);if(!d){d={dia_semana:day,exercicios:[]};exercicios.push(d);}return d;}
function buscarNome(id){return state.nomes.get(Number(id)) || 'Exercício '+id;}
async function carregarPlano(id){const p=await fetchJSON('/planos/'+id);if(String(p.usuario_id)!==String(state.usuarioId))throw Error('Esse plano pertence a outro usuário.');state.plano=p;for(let i=0;i<7;i++)getDia(state.plano.dias,i);}
function listagemExerciciosMontador(){return state.exercicios.length?state.exercicios.map(e=>`<div class="exercise" draggable="true" data-exercicio="${e.id}">${media(e,true)}<div class="grow"><strong>${esc(e.nome)}</strong><small>${esc(e.grupo)} · ${esc(e.equipamento)}</small></div><button class="btn primary small" data-add="${e.id}" title="Selecionar exercício">Selecionar</button></div>`).join(''):'<div class="empty">Sem exercícios para este filtro.</div>';}
function htmlMontador(){
 $('conteudo').innerHTML=`<div class="avn-montador-centered"><section class="card stack">
 <div class="avn-action-header"><h2>Planejamento semanal</h2><div class="row"><button class="btn primary small" id="salvarPlano">Salvar treino</button><button class="btn small" id="limparDia">Limpar dia</button><button class="btn small" id="novoPlano">Novo plano</button><button class="btn primary small" id="abrirIA">✦ IA</button></div></div>
 <div class="row" style="align-items:end"><label class="label" style="flex:1;min-width:220px">Abrir programa salvo<select id="selecionarPlano"><option value="">Selecione um programa…</option></select></label><button type="button" class="btn danger" id="excluirPlano">Excluir programação</button></div>
 ${campo('Nome do plano','nomePlano',state.plano.nome,'text','maxlength="160" required')}
 <label class="label">Descrição<textarea id="descPlano" maxlength="4000" rows="4">${esc(state.plano.descricao)}</textarea></label>
 <div class="row between"><div class="day-tabs" id="dias"></div><button type="button" class="btn primary" id="abrirBiblioteca">+ Adicionar exercício</button></div>
 <p class="hint">Arraste ou use ↑ ↓ para reordenar exercícios.</p><div class="dropzone" id="itens"></div></section></div>
 <dialog id="avn-modal-biblioteca" class="avn-dialog"><div class="avn-dialog-header"><h2 id="bibliotecaTitulo">Biblioteca de exercícios</h2><button type="button" class="btn ghost" id="fecharBiblioteca">Fechar ×</button></div>
 <div class="filters">${campo('Buscar exercício','busca',state.filtro,'search','placeholder="Digite um nome"')}<label class="label">Grupo<select id="grupo">${selectGrupos()}</select></label></div><div class="exercise-list" id="listaMontador"></div></dialog>`;
 $('nomePlano').oninput=e=>state.plano.nome=e.target.value;
 $('descPlano').oninput=e=>state.plano.descricao=e.target.value;
 $('busca').oninput=debounce(async()=>{state.filtro=$('busca').value;try{await buscarExercicios();renderLibraryBuilder();}catch(e){toast(e.message,true);}},200);
 $('grupo').onchange=async()=>{state.grupo=$('grupo').value;try{await buscarExercicios();renderLibraryBuilder();}catch(e){toast(e.message,true);}};
 $('salvarPlano').onclick=salvarPlano;
 $('abrirIA').onclick=abrirModalIA;
 $('abrirBiblioteca').onclick=()=>abrirBiblioteca();
 $('fecharBiblioteca').onclick=()=>$('avn-modal-biblioteca').close();
 $('excluirPlano').disabled=!state.plano.id;
 $('excluirPlano').onclick=async()=>{
  if(!state.plano.id||!confirm('Excluir esta programação? Os treinos já registrados permanecerão no histórico.'))return;
  try{await fetchJSON('/planos/'+state.plano.id,{method:'DELETE',body:JSON.stringify({usuario_id:state.usuarioId})});state.plano=novoPlano();state.dia=0;htmlMontador();toast('Programação arquivada. Treinos realizados preservados.');}catch(e){toast(e.message,true);}
 };
 $('selecionarPlano').onchange=async e=>{if(!e.target.value)return;try{await carregarPlano(e.target.value);htmlMontador();toast('Programa carregado.');}catch(ex){toast(ex.message,true);}};
 atualizarSeletorPlanos();
 $('limparDia').onclick=()=>{if(confirm('Remover os exercícios deste dia?')){diaAtual().exercicios=[];renderDia();}};
 $('novoPlano').onclick=()=>{if(confirm('Começar novo plano sem salvar alterações pendentes?')){state.plano=novoPlano();state.dia=0;htmlMontador();}};
 renderLibraryBuilder();renderDia();
}
let bibliotecaSubstituirIndice=null,bibliotecaInserirIndice=null;
function abrirBiblioteca(index=null,inserirNaPosicao=null){
 bibliotecaSubstituirIndice=index;
 bibliotecaInserirIndice=inserirNaPosicao;
 $('bibliotecaTitulo').textContent=index!==null?'Trocar exercício (preservar configurações)':inserirNaPosicao!==null?'Adicionar exercício nesta posição':'Adicionar exercício';
 $('avn-modal-biblioteca').showModal();
 renderLibraryBuilder();
 $('busca').focus();
}
function renderLibraryBuilder(){const list=$('listaMontador');if(!list)return;list.innerHTML=listagemExerciciosMontador();list.querySelectorAll('[data-add]').forEach(b=>b.onclick=async()=>{const id=Number(b.dataset.add);if(bibliotecaSubstituirIndice===null)addExercicio(id,bibliotecaInserirIndice===null?undefined:bibliotecaInserirIndice);else{const item=diaAtual().exercicios[bibliotecaSubstituirIndice];if(item){item.exercicio_id=id;renderDia();}}$('avn-modal-biblioteca').close();bibliotecaSubstituirIndice=null;bibliotecaInserirIndice=null;state.filtro='';state.grupo='';try{await buscarExercicios();renderDia();}catch(e){toast(e.message,true);}});
 list.querySelectorAll('[data-exercicio]').forEach(el=>el.addEventListener('dragstart',e=>{e.dataTransfer.setData('text/avn-exercicio-id',el.dataset.exercicio);e.dataTransfer.effectAllowed='copy';}));}
function addExercicio(id,index){const a=diaAtual().exercicios;const i={exercicio_id:id,series:3,repeticoes:'10',carga_kg:null,carga_unidade:'kg',carga_placas:null,descanso_seg:60,observacoes:''};if(index===undefined)a.push(i);else a.splice(index,0,i);renderDia();}
function mover(from,to){const a=diaAtual().exercicios;if(from===to||from<0||to<0||from>=a.length||to>=a.length)return;const [x]=a.splice(from,1);a.splice(to,0,x);renderDia();}
function renderDia(){
 const tabs=$('dias');if(!tabs)return;tabs.innerHTML=NOMES.map((n,i)=>`<button class="btn small ${state.dia===i?'selected':''}" data-dia="${i}" aria-pressed="${state.dia===i}">${n.slice(0,3)}</button>`).join('');
 tabs.querySelectorAll('[data-dia]').forEach(b=>b.onclick=()=>{state.dia=Number(b.dataset.dia);renderDia();});
 const a=diaAtual().exercicios,board=$('itens');
 board.innerHTML=a.length?`<button type="button" class="avn-inserir-entre" data-montador-inserir="0">+ Adicionar exercício aqui</button>`+a.map((it,i)=>`<div class="item avn-workout-card" data-item-index="${i}" draggable="true"><div class="avn-workout-visual">${media(state.exercicios.find(e=>Number(e.id)===Number(it.exercicio_id)),true)}</div><div class="avn-workout-details"><div class="item-head"><span class="handle" title="Arrastar para reordenar" aria-label="Arrastar">⋮⋮</span><strong>${esc(buscarNome(it.exercicio_id))}</strong><button type="button" class="btn small avn-workout-action" data-trocar="${i}">Trocar exercício</button><button class="btn small ghost" data-up="${i}" aria-label="Mover para cima">↑</button><button class="btn small ghost" data-down="${i}" aria-label="Mover para baixo">↓</button><button class="btn danger small" data-del="${i}" aria-label="Remover">×</button></div><div class="fields">
 <label>Séries<input type="number" data-index="${i}" data-field="series" min="1" max="30" value="${it.series}"></label><label>Repetições<input data-index="${i}" data-field="repeticoes" maxlength="30" value="${esc(it.repeticoes)}"></label><label>Unidade<select data-index="${i}" data-field="carga_unidade"><option value="kg" ${it.carga_unidade!=='placas'?'selected':''}>kg</option><option value="placas" ${it.carga_unidade==='placas'?'selected':''}>Placas</option></select></label><label>Carga (${it.carga_unidade==='placas'?'placas':'kg'})<input type="number" data-index="${i}" data-field="${it.carga_unidade==='placas'?'carga_placas':'carga_kg'}" min="0" max="${it.carga_unidade==='placas'?200:2000}" step="${it.carga_unidade==='placas'?1:0.5}" value="${esc(it.carga_unidade==='placas'?(it.carga_placas??''):(it.carga_kg??''))}"></label><label>Descanso (s)<input type="number" data-index="${i}" data-field="descanso_seg" min="0" max="3600" value="${it.descanso_seg}"></label></div>
 <label class="label">Observações<input data-index="${i}" data-field="observacoes" maxlength="500" value="${esc(it.observacoes)}" placeholder="Ex.: execução controlada"></label></div></div><button type="button" class="avn-inserir-entre" data-montador-inserir="${i+1}">+ Adicionar exercício aqui</button>`).join(''):`<div class="empty">${NOMES[state.dia]}: nenhum exercício. <button type="button" class="avn-inserir-entre" data-montador-inserir="0">+ Adicionar exercício aqui</button></div>`;
 board.querySelectorAll('[data-montador-inserir]').forEach(b=>b.addEventListener('click',()=>abrirBiblioteca(null,Number(b.dataset.montadorInserir))));
 board.querySelectorAll('[data-field]').forEach(el=>el.addEventListener(el.dataset.field==='carga_unidade'?'change':'input',()=>{
  const it=diaAtual().exercicios[Number(el.dataset.index)],field=el.dataset.field;
  if(field==='carga_unidade'){it.carga_unidade=el.value;it.carga_kg=null;it.carga_placas=null;renderDia();return;}
  it[field]=['carga_kg','carga_placas'].includes(field)?(el.value===''?null:Number(el.value)):
   ['series','descanso_seg'].includes(field)?Number(el.value):el.value;
 }));
 board.querySelectorAll('[data-trocar]').forEach(b=>b.onclick=()=>abrirBiblioteca(Number(b.dataset.trocar)));
 board.querySelectorAll('[data-up]').forEach(b=>b.onclick=()=>mover(Number(b.dataset.up),Number(b.dataset.up)-1));
 board.querySelectorAll('[data-down]').forEach(b=>b.onclick=()=>mover(Number(b.dataset.down),Number(b.dataset.down)+1));
 board.querySelectorAll('[data-del]').forEach(b=>b.onclick=()=>{diaAtual().exercicios.splice(Number(b.dataset.del),1);renderDia();});
 board.ondragover=e=>{e.preventDefault();board.classList.add('over');};board.ondragleave=e=>{if(!board.contains(e.relatedTarget))board.classList.remove('over');};
 board.ondrop=e=>{e.preventDefault();board.classList.remove('over');const idx=Number(e.target.closest('[data-item-index]')?.dataset.itemIndex??a.length);const exId=e.dataTransfer.getData('text/avn-exercicio-id');const itemIndex=e.dataTransfer.getData('text/avn-item-index');if(exId&&isId(exId))addExercicio(Number(exId),idx);else if(itemIndex!==''){const from=Number(itemIndex);mover(from,Math.min(idx,a.length-1));}};
 board.querySelectorAll('[data-item-index]').forEach(el=>{
  el.addEventListener('dragstart',e=>{if(['INPUT','TEXTAREA','BUTTON'].includes(e.target.tagName)){e.preventDefault();return;}e.dataTransfer.setData('text/avn-item-index',el.dataset.itemIndex);e.dataTransfer.effectAllowed='move';el.classList.add('dragging');});
  el.addEventListener('dragend',()=>el.classList.remove('dragging'));
  const handle=el.querySelector('.handle');let startIdx=null,movedTo=null;
  handle.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse')return;startIdx=Number(el.dataset.itemIndex);movedTo=startIdx;handle.setPointerCapture(e.pointerId);e.preventDefault();});
  handle.addEventListener('pointermove',e=>{if(startIdx===null)return;const at=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-item-index]');if(at&&board.contains(at))movedTo=Number(at.dataset.itemIndex);});
  handle.addEventListener('pointerup',()=>{if(startIdx!==null){const from=startIdx,to=movedTo;startIdx=null;movedTo=null;if(from!==to)mover(from,to);}});
  handle.addEventListener('pointercancel',()=>{startIdx=null;movedTo=null;});
 });
}
async function salvarPlano(){if(!state.plano.nome.trim())return toast('Informe o nome do plano.',true);const id=state.plano.id;try{
  const url='/planos'+(id?'/'+id:'');const result=await fetchJSON(url,{method:id?'PUT':'POST',body:JSON.stringify(state.plano)});state.plano.id=result.id;aplicarMidiasWeb(result.midias);await atualizarSeletorPlanos();$('excluirPlano')&&($('excluirPlano').disabled=false);toast('Treino salvo no PostgreSQL.');
 }catch(e){toast(e.message,true);}}

async function atualizarSeletorPlanos(){try{const planos=await fetchJSON('/planos?usuario_id='+state.usuarioId);const sel=$('selecionarPlano');if(!sel)return;sel.innerHTML='<option value="">Selecione um programa salvo…</option>'+planos.map(p=>`<option value="${p.id}" ${String(p.id)===String(state.plano?.id)?'selected':''}>${esc(p.nome)}</option>`).join('');}catch(e){toast(e.message,true);}}
function abrirModalIA(){
 let modal=$('avn-modal-ia');if(!modal){modal=document.createElement('dialog');modal.id='avn-modal-ia';modal.className='avn-modal-ia';document.body.appendChild(modal);}
 modal.innerHTML=`<div class="avn-ai-head"><h2>✦ Assistente IA</h2><button class="btn ghost" id="fecharIaOpcoes">Fechar ×</button></div><p>Selecione uma ação para o planejamento semanal.</p><div class="row"><button class="btn primary" id="iaCriar">Criar treino</button><button class="btn primary" id="iaAvaliar">Avaliar treino aberto</button></div>`;
 modal.querySelector('#fecharIaOpcoes').onclick=()=>modal.close();
 modal.querySelector('#iaCriar').onclick=()=>abrirCriacaoIA();
 modal.querySelector('#iaAvaliar').onclick=()=>avaliarTreinoAberto();
 if(!modal.open)modal.showModal();
}
async function avaliarTreinoAberto(){
 const modal=$('avn-modal-ia'),copia=JSON.parse(JSON.stringify(state.plano));
 modal.innerHTML=`<div class="avn-ai-head"><h2>✦ Avaliação crítica do treino</h2><button type="button" class="btn ghost" id="fecharAvaliacao">Fechar ×</button></div><div id="resultadoAvaliacao" aria-live="polite">Analisando treino, perfil, medições, equipamentos e nutrição…</div>`;
 modal.querySelector('#fecharAvaliacao').onclick=()=>modal.close();
 const area=modal.querySelector('#resultadoAvaliacao');
 try{
  const result=await fetchJSON('/ia/avaliar',{method:'POST',body:JSON.stringify({usuario_id:state.usuarioId,plano:copia})});if(!modal.open)return;
  const applied=new Set();
  area.innerHTML=`<section class="avn-ai-report"><h3>Veredito: ${esc(result.veredito?.toUpperCase())}</h3><p>${esc(result.analise)}</p><h4>Nutrição e recuperação</h4><p>${esc(result.nutricao_e_recuperacao)}</p><h4>Pontos críticos</h4><ul>${(result.pontos_criticos||[]).map(x=>`<li>${esc(x)}</li>`).join('')||'<li>Nenhum informado.</li>'}</ul><h3>Sugestões aplicáveis</h3>${(result.sugestoes||[]).map((s,i)=>`<div class="avn-ai-recommendation"><div class="row"><strong>${esc(NOMES[s.dia_semana]||'Dia')} · ${esc(s.descricao)}</strong><button class="btn primary small" data-aplicar-dica="${i}">Aplicar</button></div><p>${esc(s.justificativa)}</p></div>`).join('')||'<p>Nenhuma alteração indicada.</p>'}<p class="hint">Cada sugestão altera apenas o editor; clique Salvar treino para persistir.</p></section>`;
  area.querySelectorAll('[data-aplicar-dica]').forEach(b=>b.onclick=()=>{
   const i=Number(b.dataset.aplicarDica),s=result.sugestoes[i];if(!s||applied.has(i))return;
   const day=state.plano.dias.find(d=>Number(d.dia_semana)===s.dia_semana),baseline=copia.dias.find(d=>Number(d.dia_semana)===s.dia_semana);
   if(!day){toast('Dia não encontrado.',true);return;}
   const items=day.exercicios,base=baseline?.exercicios[s.posicao];
   let pos=s.posicao;
   if(s.acao!=='adicionar'){
    if(!base){toast('Posição original não encontrada. Faça uma nova avaliação.',true);return;}
    pos=items.findIndex(x=>Number(x.exercicio_id)===Number(base.exercicio_id));
    if(pos<0){toast('Exercício já modificado. Reavalie para continuar.',true);return;}
   }
   if(s.acao==='adicionar'&&Number(s.exercicio_id)>0)items.splice(Math.min(pos,items.length),0,{exercicio_id:s.exercicio_id,series:s.series||3,repeticoes:s.repeticoes||'10',carga_kg:null,descanso_seg:s.descanso_seg??60,observacoes:''});
   else if(s.acao==='remover')items.splice(pos,1);
   else if(s.acao==='trocar'&&Number(s.exercicio_id)>0)items[pos].exercicio_id=s.exercicio_id;
   else if(s.acao==='ajustar'){if(s.series!=null)items[pos].series=s.series;if(s.repeticoes!=null)items[pos].repeticoes=s.repeticoes;if(s.descanso_seg!=null)items[pos].descanso_seg=s.descanso_seg;}
   else return;
   applied.add(i);state.dia=s.dia_semana;renderDia();b.disabled=true;b.textContent='Aplicada ✓';toast('Sugestão aplicada no editor. Salve o treino ao terminar.');
  });
 }catch(e){if(modal.open)area.textContent='Erro na avaliação: '+e.message;}
}
let sugestaoIA=null;
async function abrirCriacaoIA(){
 let modal=$('avn-modal-ia');if(!modal){modal=document.createElement('dialog');modal.id='avn-modal-ia';modal.className='avn-modal-ia';document.body.appendChild(modal);}
 sugestaoIA=null;
 modal.innerHTML=`<div class="avn-ai-head"><h2>✦ Análise física e sugestão de treino</h2><button type="button" class="btn ghost" id="fecharModalIA">Fechar ×</button></div><p>A IA usará o Perfil de Treinamento, a avaliação física registrada e somente exercícios compatíveis com Minha Academia. Não modificará o programa até você confirmar.</p><div id="avn-resposta-ia" aria-live="polite">Consultando suas medições e preparando sugestão…</div><div class="row" style="justify-content:flex-end;margin-top:16px"><button type="button" class="btn primary" id="aplicarSugestao" disabled>Aplicar programa</button></div>`;
 modal.querySelector('#fecharModalIA').onclick=()=>modal.close();if(!modal.open)modal.showModal();
 const saida=modal.querySelector('#avn-resposta-ia'),aplicar=modal.querySelector('#aplicarSugestao');
 aplicar.onclick=()=>{if(!sugestaoIA||!confirm('Substituir o programa atualmente aberto no Montador pela sugestão da IA? As alterações só serão gravadas ao clicar em Salvar treino.'))return;state.plano={...novoPlano(),nome:sugestaoIA.nome,descricao:sugestaoIA.descricao||'',dias:NOMES.map((_,d)=>({dia_semana:d,exercicios:(sugestaoIA.dias.find(x=>x.dia_semana===d)?.exercicios||[]).map(i=>({exercicio_id:i.exercicio_id,series:i.series,repeticoes:i.repeticoes,carga_kg:null,descanso_seg:i.descanso_seg,observacoes:i.observacoes||''}))}))};state.dia=0;modal.close();htmlMontador();toast('Sugestão aplicada no editor. Clique em Salvar treino para gravar.');};
 try {const result=await fetchJSON('/ia/sugerir',{method:'POST',body:JSON.stringify({usuario_id:state.usuarioId})});if(!modal.open)return;sugestaoIA=result.programa;saida.innerHTML=`<section class="avn-ai-report"><h3>Parecer sobre os dados atuais</h3><p>${esc(result.avaliacao.resumo)}</p><h4>Dados utilizados</h4><ul>${result.dados.map(x=>`<li>${esc(x.codigo)}: ${esc(x.valor)} (${esc(x.data_medicao)}; ${esc(x.origem)})</li>`).join('')||'<li>Sem medições recentes disponíveis</li>'}</ul><h4>Perfil de treinamento</h4><p>${esc(result.perfil?.nivel||'Não informado')} · ${esc(result.perfil?.regularidade||'')} · ${esc(result.perfil?.objetivo||'')}</p><p>${result.diagnostico_equipamentos?.exercicios_compativeis??0} exercícios compatíveis com o inventário.</p><h4>Limitações e pontos de atenção</h4><p>${esc(result.avaliacao.limitacoes)}</p><h3>Programa semanal sugerido</h3>${NOMES.map((nome,i)=>{const dia=result.programa.dias.find(x=>x.dia_semana===i);return `<div class="avn-ai-day"><strong>${nome}</strong><p>${esc(dia?.objetivo||'Recuperação')}</p>${(dia?.exercicios||[]).map(e=>`<div>${esc(buscarNome(e.exercicio_id))} · ${e.series} × ${esc(e.repeticoes)} · ${e.descanso_seg}s</div>`).join('')||'<small>Sem exercícios programados</small>'}</div>`}).join('')}</section>`;aplicar.disabled=false;
 }catch(e){if(modal.open)saida.textContent='Não foi possível gerar a sugestão: '+e.message;}
}

async function meusTreinos(){if(usuarioGuard())return;state.planos=await fetchJSON('/planos?usuario_id='+state.usuarioId);const r=$('conteudo');r.innerHTML=`<div class="card stack"><div class="row between"><h2>Planos de ${esc(state.usuarios.find(u=>String(u.id)===state.usuarioId)?.nome||'usuário')}</h2><a href="/avn/sistema/montador" class="btn primary">+ Criar treino</a></div><div class="list-rows" id="listaPlanos"></div></div>`;
 $('listaPlanos').innerHTML=state.planos.length?state.planos.map(p=>`<div class="plan"><div><strong>${esc(p.nome)}</strong><small>${esc(p.descricao||'Sem descrição')} · Atualizado em ${new Date(p.atualizado_em).toLocaleDateString('pt-BR')}</small></div><div class="row"><a class="btn small" href="/avn/sistema/montador?plano=${p.id}">Editar</a><a class="btn small primary" href="/avn/sistema/treinar?plano=${p.id}">Executar</a><button class="btn danger small" data-del="${p.id}">Excluir</button></div></div>`).join(''):'<div class="empty">Nenhum plano salvo. Crie o primeiro no Montador.</div>';
 document.querySelectorAll('#listaPlanos [data-del]').forEach(b=>b.onclick=async()=>{if(!confirm('Arquivar este treino? Sessões já registradas serão preservadas.'))return;try{await fetchJSON('/planos/'+b.dataset.del,{method:'DELETE',body:JSON.stringify({usuario_id:state.usuarioId})});toast('Plano arquivado.');await meusTreinos();}catch(e){toast(e.message,true);}});
}
async function treinoPlanos(){
 if(usuarioGuard())return;
 const usuarioAtual=state.usuarioId,versao=++selecaoTreinoVersao;
 webExecPendente=null;bloquearSelecaoTreino();
 const planos=await fetchJSON('/planos?usuario_id='+usuarioAtual);
 if(usuarioAtual!==state.usuarioId||versao!==selecaoTreinoVersao)return;
 state.planos=planos;
 const wanted=new URLSearchParams(location.search).get('plano'),planId=state.treino?.id||(state.planos.some(x=>String(x.id)===wanted)?wanted:state.planos[0]?.id);
 const r=$('conteudo');
 if(!planId){r.innerHTML='<div class="avn-registrar-centered card"><h2>Nenhum programa ativo</h2><button class="btn" id="verHistoricoSemPlano">Ver histórico recente</button></div>';$('verHistoricoSemPlano').onclick=abrirHistoricoTreinos;return;}
 if(await carregarTreino(planId)===false)return;
 r.innerHTML=`<div class="avn-registrar-centered"><section class="card stack"><div class="avn-action-header"><h2>Selecionar treino</h2><button type="button" class="btn" id="verHistoricoTreinos">Ver histórico recente</button></div><label class="label">Plano<select id="selectPlano">${state.planos.map(p=>`<option value="${p.id}" ${String(p.id)===String(planId)?'selected':''}>${esc(p.nome)}</option>`).join('')}</select></label><label class="label">Dia<select id="selectDia">${NOMES.map((n,i)=>`<option value="${i}">${n}</option>`).join('')}</select></label><div class="avn-exec-launch"><button type="button" id="iniciarExecucaoWeb" class="btn primary" data-execucao-unificada="true">▶ Iniciar treino</button><button type="button" id="iniciarDuplaWeb" class="btn primary" disabled>Iniciar treino em dupla</button><button type="button" id="retomarExecucaoWeb" class="btn primary" hidden>↻ Retomar treino em andamento</button><small>Musculação e circuitos seguem automaticamente a sequência e as configurações do plano selecionado.</small></div><div id="treinoItens"></div></section></div>`;
 $('verHistoricoTreinos').onclick=abrirHistoricoTreinos;
 $('iniciarExecucaoWeb').onclick=()=>iniciarExecucaoWeb().catch(e=>toast(e.message,true));
 $('retomarExecucaoWeb').onclick=()=>retomarExecucaoWeb().catch(e=>toast(e.message,true));
 $('iniciarDuplaWeb').onclick=()=>{try{duplaPreparar();}catch(e){toast(e.message,true);}};
 $('selectPlano').onchange=()=>alterarSelecaoTreino(true);
 $('selectDia').onchange=()=>alterarSelecaoTreino(false);
 $('selectDia').value=String(state.treinoDia);renderTreinoItens();bloquearSelecaoTreino();
 const statusPronto=await buscarExecucaoWeb();
 if(usuarioAtual===state.usuarioId&&versao===selecaoTreinoVersao)liberarSelecaoTreino(statusPronto===true);
}

/* Execução Web: relógio local e fila idempotente de eventos compartilhada com o Android. */
let webExec=null,webExecPendente=null,webTimer=null,webIniciando=false,webAudio=null,webAudioOutput=null,webSinoLivreEm=0,webConsultaVersao=0;
const webCriacoesPendentes=new Map();
const webSonsAtivos=new Set();
const webUuid=()=>crypto.randomUUID();
const webAPI=(uri,data,method='POST')=>fetchJSON('/mobile/web'+uri,method==='GET'?{}:{method,body:JSON.stringify({usuario_id:Number(state.usuarioId),...data})});
const webNumero=(valor,padrao,min,max)=>Number.isInteger(Number(valor))&&Number(valor)>=min&&Number(valor)<=max?Number(valor):padrao;
const webFormato=seg=>String(Math.floor(Math.max(0,seg)/60)).padStart(2,'0')+':'+String(Math.max(0,seg)%60).padStart(2,'0');
function blocosDiaTreino(){
 const dia=state.treino?.blocos_montador?.find(d=>Number(d.dia_semana)===Number(state.treinoDia));
 return Array.isArray(dia?.blocos)?dia.blocos:null;
}
function webIdsCircuito(bloco){
 return (bloco.exercicios||[]).map(x=>Number(typeof x==='object'?x.exercicio_id??x.id:x)).filter(x=>Number.isInteger(x)&&x>0);
}
function webItemSnapshot(original){
 const item=cargaParaSessao(original),catalogo=state.exercicios.find(x=>Number(x.id)===Number(item.exercicio_id))||{};
 const unidade=item.carga_unidade==='placas'?'placas':'kg';
 const carga=valor=>valor===null||valor===undefined||valor===''?null:Number(valor);
 return {exercicio_id:Number(item.exercicio_id),exercicio_nome:String(item.exercicio_nome||catalogo.nome||buscarNome(item.exercicio_id)).slice(0,300),
  series:webNumero(item.series,3,1,30),repeticoes:String(item.repeticoes??'10'),descanso_seg:webNumero(item.descanso_seg,0,0,3600),
  carga_unidade:unidade,carga_kg:unidade==='kg'?carga(item.carga_kg):null,carga_placas:unidade==='placas'?carga(item.carga_placas):null,
  midia_url:item.midia_url||catalogo.midia_url||null,midia_tipo:item.midia_tipo||catalogo.midia_tipo||null};
}
function webItensPlano(){
 const convencionais=state.treino?.dias?.find(x=>Number(x.dia_semana)===Number(state.treinoDia))?.exercicios||[];
 const blocos=blocosDiaTreino();
 if(!blocos?.length)return convencionais.map(webItemSnapshot);
 const porId=new Map();
 for(const ex of convencionais){const id=Number(ex.exercicio_id);if(!porId.has(id))porId.set(id,[]);porId.get(id).push(ex);}
 const saida=[];
 for(const [b,bloco] of blocos.entries()){
  if(bloco.tipo==='exercicio'){
   const ex=porId.get(Number(bloco.exercicio_id))?.shift()||bloco;
   saida.push(webItemSnapshot({...ex,...bloco,exercicio_nome:ex.exercicio_nome||buscarNome(bloco.exercicio_id)}));
  }else if(bloco.tipo==='circuito'){
   const ids=webIdsCircuito(bloco),voltas=webNumero(bloco.voltas,1,1,999),tempo=webNumero(bloco.tempo,45,1,999);
   if(saida.length+ids.length*voltas>5000)throw Error('Este dia ultrapassa 5.000 exercícios contando as voltas. Divida o plano em mais dias.');
   for(let volta=1;volta<=voltas;volta++)for(const [pos,id] of ids.entries()){
    const fimVolta=pos===ids.length-1,fimCircuito=fimVolta&&volta===voltas;
    const descanso=fimCircuito?bloco.apos:fimVolta?bloco.entreVoltas:bloco.descanso;
    const base=convencionais.find(x=>Number(x.exercicio_id)===id)||{};
    saida.push({...webItemSnapshot({...base,exercicio_id:id,series:1,repeticoes:'0',descanso_seg:webNumero(descanso,0,0,3600)}),
     circuito_nome:String(bloco.nome||'Circuito').slice(0,160),circuito_bloco:b,circuito_volta:volta,circuito_voltas:voltas,
     circuito_posicao:pos,circuito_exercicios:ids.length,circuito_tempo_seg:tempo,
     circuito_descanso_tipo:fimCircuito?'circuitos':fimVolta?'voltas':'exercicios'});
   }
  }
  if(saida.length>5000)throw Error('Este dia ultrapassa o limite de 5.000 exercícios.');
 }
 return saida;
}
function webPreparoInicial(){
 try{return webNumero(localStorage.getItem('avn_web_preparo_inicial')??30,30,0,3600);}catch(_){return 30;}
}

function webGravarPreparo(valor){
 const n=webNumero(valor,30,0,3600);
 try{localStorage.setItem('avn_web_preparo_inicial',String(n));}catch(_){}
 return n;
}

function webDuplaItensAtivos(itens,chaves,origens,descansoEntre){
 const saida=[];
 for(let i=0;i<itens.length;){
  const primeiro=itens[i];
  if(!primeiro.circuito_tempo_seg){saida.push({x:primeiro,k:chaves[i++]});continue;}
  let fim=i+1;
  while(fim<itens.length&&itens[fim].circuito_tempo_seg&&itens[fim].circuito_bloco===primeiro.circuito_bloco&&itens[fim].circuito_volta===primeiro.circuito_volta)fim++;
  const ultimo=itens[fim-1],ativos=[];
  for(let j=i;j<fim;j++)if(!origens.has(chaves[j]))ativos.push({x:itens[j],k:chaves[j]});
  if(!ativos.length)throw Error('O circuito precisa de pelo menos um exercício principal.');
  ativos.forEach(({x,k},pos)=>{
   const final=pos===ativos.length-1;
   saida.push({k,x:{...x,circuito_posicao:pos,circuito_exercicios:ativos.length,descanso_seg:final?ultimo.descanso_seg:descansoEntre(x),circuito_descanso_tipo:final?ultimo.circuito_descanso_tipo:'exercicios'}});
  });
  i=fim;
 }
 return saida;
}

function duplaPreparar(){
 if(webExec||webExecPendente||webIniciando)throw Error('Finalize o treino individual em andamento antes de iniciar em dupla.');
 const itens=webItensPlano();
 if(!itens.length)throw Error('Dia sem exercícios.');
 // Uma associação por posição de exercício no circuito, reutilizada em todas as voltas.
 const chaves=itens.map((x,i)=>x.circuito_tempo_seg?'c'+x.circuito_bloco+'_'+x.circuito_posicao:'e'+i);
 const unicos=new Map();itens.forEach((x,i)=>{if(!unicos.has(chaves[i]))unicos.set(chaves[i],x);});
 const pares=new Map(),origens=new Map(),vinculados=new Map(),tempos=new Map(),grupos=[];
 let circuitoNumero=0;
 for(const [k,x] of unicos){
  if(x.circuito_tempo_seg){
   let g=grupos[grupos.length-1];
   if(!g||g.bloco!==x.circuito_bloco){g={bloco:x.circuito_bloco,numero:++circuitoNumero,itens:[]};grupos.push(g);}
   g.itens.push([k,x]);
  }else{tempos.set(k,'45');grupos.push({bloco:null,itens:[[k,x]]});}
 }
 let grupoAtual=0,offset=0,capacidade=1,observador=null,preparando=false,buscaInicial=Promise.resolve();
 const contexto={usuario_id:Number(state.usuarioId),plano_id:Number(state.treino.id),dia_semana:Number(state.treinoDia)};
 const usuario=state.usuarios.find(u=>String(u.id)===String(state.usuarioId))?.nome||'';
 const m=document.createElement('dialog');m.className='avn-dialog avn-dupla-config';m.setAttribute('aria-label','Preparar treino em dupla');
 m.innerHTML='<form class="avn-dupla-form"><header class="avn-dupla-config-head"><h2>Preparar treino em dupla</h2><div class="avn-dupla-config-acoes"><button type="button" class="btn" data-config-anterior>← Anterior</button><button type="button" class="btn" data-config-proximo>Avançar →</button><button type="submit" class="btn primary" aria-label="Iniciar treino em dupla">Iniciar</button><button type="button" class="btn" data-fechar>Fechar ×</button></div></header><div class="avn-dupla-campos"><label><span>Participante 1</span><input id="duplaNomeA" required maxlength="80" value="'+esc(usuario.slice(0,80))+'"></label><label><span>Participante 2</span><input id="duplaNomeB" required maxlength="80"></label><label><span>Preparação inicial (s)</span><input id="duplaPreparo" type="number" min="0" max="3600" step="1" required value="'+webPreparoInicial()+'"></label></div><div class="avn-dupla-config-status"><strong id="duplaGrupo" aria-live="polite"></strong><span id="duplaErro" role="alert"></span></div><div id="duplaPares" class="avn-dupla-grade"></div></form>';
 document.body.appendChild(m);
 const remover=()=>{observador?.disconnect();window.removeEventListener('resize',ajustarGrade);m.close();m.remove();};
 m.querySelector('[data-fechar]').onclick=remover;
 m.addEventListener('cancel',e=>{e.preventDefault();remover();});
 const nome=x=>x.exercicio_nome||x.nome||buscarNome(x.exercicio_id||x.id);
 const imagem=x=>media({...x,nome:nome(x)},true);
 const ativos=g=>g.itens.filter(([k])=>!origens.has(k));
 const destinos=k=>{
  const g=grupos.find(g=>g.numero&&g.itens.some(([chave])=>chave===k));
  if(!g||pares.has(k)||origens.has(k))return [];
  return ativos(g).filter(([chave,x])=>chave!==k&&!pares.has(chave)&&Number(x.exercicio_id)!==Number(unicos.get(k).exercicio_id));
 };
 const desvincular=k=>{
  const origem=vinculados.get(k);
  if(!origem)return;
  origens.delete(origem);vinculados.delete(k);pares.delete(k);desenhar();
 };
 function tornarParalelo(k){
  if(preparando)return;
  const opcoes=destinos(k);if(!opcoes.length)return;
  const d=document.createElement('dialog');d.className='avn-dialog avn-dupla-biblioteca';d.setAttribute('aria-label','Tornar exercício paralelo');
  d.innerHTML='<div class="avn-dialog-header"><h2>Tornar paralelo</h2><button type="button" class="btn" data-fechar>Fechar ×</button></div><p>Vincular '+esc(nome(unicos.get(k)))+' a:</p><div class="exercise-list" data-destinos></div>';
  document.body.appendChild(d);
  const fechar=()=>{d.close();d.remove();};
  d.querySelector('[data-fechar]').onclick=fechar;
  d.addEventListener('cancel',e=>{e.preventDefault();fechar();});
  const lista=d.querySelector('[data-destinos]');
  lista.innerHTML=opcoes.map(([chave,x])=>'<button type="button" class="btn exercise" data-destino="'+chave+'">'+imagem(x)+'<span>'+esc(nome(x))+'</span></button>').join('');
  lista.querySelectorAll('[data-destino]').forEach(btn=>btn.onclick=()=>{
   const destino=btn.dataset.destino;
   if(!destinos(k).some(([chave])=>chave===destino)){fechar();return;}
   origens.set(k,destino);vinculados.set(destino,k);pares.set(destino,unicos.get(k));
   fechar();desenhar();
  });
  d.showModal();
 }
 const card=(x,k)=>{
  const p=pares.get(k),interno=vinculados.has(k);
  const acao=interno?'<button type="button" class="btn avn-dupla-vinculo avn-dupla-desvincular" data-desvincular="'+k+'">Desvincular</button>':x.circuito_tempo_seg?'<button type="button" class="btn avn-dupla-vinculo" data-tornar="'+k+'" '+(destinos(k).length?'':'disabled title="Remova o paralelo existente ou escolha um circuito com outro exercício livre"')+'>Tornar paralelo</button>':'';
  return '<article class="avn-dupla-card"><div class="avn-dupla-card-pares"><button class="btn avn-dupla-escolha" type="button" data-par="'+k+'" title="'+esc(nome(x))+'" aria-label="'+esc('Escolher exercício paralelo para '+nome(x))+'">'+imagem(x)+'<span>'+esc(nome(x))+'</span></button><button type="button" class="btn avn-dupla-escolha'+(p?' tem-par':'')+'" data-par="'+k+'" title="'+esc(p?nome(p):'Escolher paralelo')+'">'+(p?imagem(p)+'<span>'+esc(nome(p))+'</span>':'<span class="avn-dupla-mais">+</span><span>Paralelo</span>')+'</button>'+ (p&&!interno?'<button type="button" class="btn danger avn-dupla-remover" data-remover="'+k+'" aria-label="Remover paralelo">×</button>':'')+'</div><div class="avn-dupla-card-info">'+(x.circuito_tempo_seg?'<small>'+x.circuito_tempo_seg+' s</small>':'<small>'+webSerieTotal(x)+' × '+esc(x.repeticoes)+'</small><label>Tempo (s)<input data-tempo="'+k+'" type="number" min="1" max="3600" step="1" value="'+esc(tempos.get(k))+'"></label>')+acao+'</div></article>';
 };
 function biblioteca(k){
  if(preparando||vinculados.has(k))return;
  const original=unicos.get(k),d=document.createElement('dialog');d.className='avn-dialog avn-dupla-biblioteca';d.setAttribute('aria-label','Escolher exercício paralelo');
  d.innerHTML='<div class="avn-dialog-header"><h2>Exercício paralelo</h2><button class="btn" type="button" data-fechar>Fechar ×</button></div><p>Para '+esc(nome(original))+'</p><label class="label">Buscar exercício<input type="search" placeholder="Nome ou grupo muscular"></label><div class="exercise-list" data-lista></div>';
  document.body.appendChild(d);
  const fechar=()=>{d.close();d.remove();};d.querySelector('[data-fechar]').onclick=fechar;d.addEventListener('cancel',e=>{e.preventDefault();fechar();});
  const input=d.querySelector('input'),lista=d.querySelector('[data-lista]');
  const normal=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const render=()=>{
   const encontrados=state.exercicios.filter(x=>Number(x.id)!==Number(original.exercicio_id)&&normal(x.nome+' '+(x.grupo||'')).includes(normal(input.value)));
   lista.innerHTML=encontrados.map(x=>'<button type="button" class="btn exercise" data-id="'+Number(x.id)+'">'+imagem(x)+'<span>'+esc(x.nome)+'</span></button>').join('')||'<p>Nenhum exercício encontrado.</p>';
   lista.querySelectorAll('[data-id]').forEach(btn=>btn.onclick=()=>{const ex=encontrados.find(x=>Number(x.id)===Number(btn.dataset.id));if(!ex)return;pares.set(k,webItemSnapshot({exercicio_id:ex.id,exercicio_nome:ex.nome}));fechar();desenhar();});
  };
  input.oninput=render;render();d.showModal();input.focus();
 }
 const area=m.querySelector('#duplaPares'),form=m.querySelector('form');
 const anterior=m.querySelector('[data-config-anterior]'),proximo=m.querySelector('[data-config-proximo]');
 function desenhar(){
  const g=grupos[grupoAtual],visiveis=ativos(g),inicio=Math.min(Math.floor(offset/capacidade)*capacidade,Math.max(0,Math.floor((visiveis.length-1)/capacidade)*capacidade));
  offset=inicio;
  const fim=Math.min(inicio+capacidade,visiveis.length),x=visiveis[0][1];
  m.querySelector('#duplaGrupo').textContent=(g.numero?'Circuito '+g.numero+' de '+circuitoNumero+' · '+x.circuito_voltas+' voltas':'Exercício avulso')+' · Bloco '+(grupoAtual+1)+' de '+grupos.length+(visiveis.length>capacidade?' · Exercícios '+(inicio+1)+'–'+fim+' de '+visiveis.length:'');
  anterior.disabled=grupoAtual===0&&inicio===0;
  proximo.disabled=grupoAtual===grupos.length-1&&fim===visiveis.length;
  area.innerHTML=visiveis.slice(inicio,fim).map(([k,item])=>card(item,k)).join('');
  area.querySelectorAll('[data-par]').forEach(btn=>btn.onclick=()=>biblioteca(btn.dataset.par));
  area.querySelectorAll('[data-tornar]').forEach(btn=>btn.onclick=()=>tornarParalelo(btn.dataset.tornar));
  area.querySelectorAll('[data-desvincular]').forEach(btn=>btn.onclick=()=>{if(!preparando)desvincular(btn.dataset.desvincular);});
  area.querySelectorAll('[data-remover]').forEach(btn=>btn.onclick=()=>{pares.delete(btn.dataset.remover);desenhar();});
  area.querySelectorAll('[data-tempo]').forEach(input=>input.oninput=()=>tempos.set(input.dataset.tempo,input.value));
 }
 function ajustarGrade(){
  if(!m.open)return;
  const estilo=getComputedStyle(area);
  const gap=parseFloat(estilo.rowGap)||0;
  const altura=parseFloat(estilo.gridAutoRows)||116;
  const nova=Math.max(1,Math.floor((area.clientHeight+gap)/(altura+gap)));
  if(nova!==capacidade){capacidade=nova;offset=Math.floor(offset/capacidade)*capacidade;desenhar();}
 }
 function navegar(d){
  const g=grupos[grupoAtual];
  if(d>0){if(offset+capacidade<ativos(g).length)offset+=capacidade;else if(grupoAtual<grupos.length-1){grupoAtual++;offset=0;}}
  else if(offset>0)offset=Math.max(0,offset-capacidade);
  else if(grupoAtual>0){grupoAtual--;offset=Math.floor((ativos(grupos[grupoAtual]).length-1)/capacidade)*capacidade;}
  desenhar();
 }
 anterior.onclick=()=>navegar(-1);proximo.onclick=()=>navegar(1);
 desenhar();
 form.noValidate=true;
 form.onsubmit=async e=>{
  e.preventDefault();if(preparando)return;
  const erro=m.querySelector('#duplaErro');
  const falha=msg=>{erro.textContent=msg;};
  erro.textContent='';
  try{
  const nomes=[m.querySelector('#duplaNomeA').value.trim(),m.querySelector('#duplaNomeB').value.trim()];
  if(nomes.some(n=>!n))return falha('Informe os dois nomes.');
  const campo=m.querySelector('#duplaPreparo');if(!campo.checkValidity()){campo.focus();return falha('Informe um tempo de preparação válido.');}
  for(const [k,v] of tempos){if(v===''||!Number.isInteger(Number(v))||Number(v)<1||Number(v)>3600){grupoAtual=grupos.findIndex(g=>g.itens.some(([chave])=>chave===k));offset=0;desenhar();area.querySelector('[data-tempo]')?.focus();return falha('Informe um tempo válido para '+nome(unicos.get(k))+'.');}}
  const etapas=[];
  const sequencia=webDuplaItensAtivos(itens,chaves,origens,x=>webNumero(blocosDiaTreino()?.[x.circuito_bloco]?.descanso,0,0,3600));
  sequencia.forEach(({x,k})=>{
   const y=pares.get(k),total=webSerieTotal(x),tempo=x.circuito_tempo_seg||Number(tempos.get(k));
   const bloco=blocosDiaTreino()?.[x.circuito_bloco],intervalo=x.circuito_tempo_seg?webNumero(bloco?.descanso,0,0,3600):webRestante(x);
   for(let serie=1;serie<=total;serie++){
    etapas.push({a:x,b:y||x,tempo,rest:y?intervalo:webRestante(x),original:x,serie,invertido:false,inicioVolta:!!x.circuito_tempo_seg&&x.circuito_posicao===0,fimCircuito:!y&&!!x.circuito_tempo_seg&&x.circuito_descanso_tipo==='circuitos'});
    if(y)etapas.push({a:y,b:x,tempo,rest:webRestante(x),original:x,serie,invertido:true,fimCircuito:!!x.circuito_tempo_seg&&x.circuito_descanso_tipo==='circuitos'});
   }
  });
  if(etapas.length>10000)return erro.textContent='Treino em dupla excede o limite de etapas.';
  // O histórico de sessões admite 50 linhas e 30 séries por linha.
  const contagem=new Map();for(const e of etapas){const k=e.a.exercicio_id+'_'+e.tempo;contagem.set(k,(contagem.get(k)||0)+1);}
  if([...contagem.values()].reduce((a,n)=>a+Math.ceil(n/30),0)>50)return erro.textContent='Divida o treino: o histórico comporta até 50 linhas de exercícios.';
  const preparo=webGravarPreparo(m.querySelector('#duplaPreparo').value);
  if(!etapas.length)return falha('Nenhuma etapa disponível para iniciar.');
  webIniciarAudio();preparando=true;const submit=form.querySelector('button[type="submit"]');submit.disabled=true;
  await buscaInicial;await buscarMidiasAusentes([...pares.values()]);
  if(!m.open)return;
  duplaExecutar(etapas,nomes,preparo,contexto);remover();
  }catch(err){console.error('Falha ao iniciar treino em dupla',err);falha('Não foi possível iniciar: '+(err.message||String(err)));}
  finally{preparando=false;form.querySelector('button[type="submit"]').disabled=false;}
 };
 m.showModal();ajustarGrade();
 buscaInicial=buscarMidiasAusentes(itens).then(()=>{if(m.open&&!preparando)desenhar();});
 window.addEventListener('resize',ajustarGrade);
 if(typeof ResizeObserver!=='undefined'){observador=new ResizeObserver(ajustarGrade);observador.observe(area);}
}

function duplaExecutar(etapas,nomes,preparo,contexto){
 const m=document.createElement('dialog');m.className='avn-dialog-execucao avn-dupla-exec';m.setAttribute('aria-label','Executar treino em dupla');
 document.body.appendChild(m);
 let indice=0,fase=preparo?'preparo':'exercicio',ate=Date.now()+(preparo||etapas[0].tempo)*1000,pausa=null,ultimoBip=null,timer=null,salvando=false,encerrado=false,gravado=false;
 const feitos=new Set();
 const nome=x=>x.exercicio_nome||buscarNome(x.exercicio_id);
 const falar=(prefixo='',cancelar=true)=>{const e=etapas[indice];webFalar(prefixo+(String(e.a.exercicio_id)===String(e.b.exercicio_id)?'Ambos: '+nome(e.a)+'.':nomes[0]+': '+nome(e.a)+'. '+nomes[1]+': '+nome(e.b)+'.'),cancelar);};
 const volta=()=>{const e=etapas[indice];if(e.inicioVolta)webFalar('Volta '+e.original.circuito_volta+' de '+e.original.circuito_voltas+' voltas.',false);};
 const restante=()=>Math.max(0,pausa??(ate-Date.now()));
 const fechar=()=>{clearInterval(timer);webSilenciarAudio();if(m.open)m.close();m.remove();};
 const cancelar=()=>{if(salvando)return;if(confirm('Encerrar sem registrar esta sessão?'))fechar();};
 m.addEventListener('cancel',e=>{e.preventDefault();cancelar();});
 function render(){
  const e=etapas[indice],x=e.original;
  const painel=(p,i)=>'<div class="avn-dupla-painel"><strong>'+esc(nomes[i])+'</strong><div class="avn-dupla-foto">'+media({...p,nome:nome(p)},true)+'</div><b>'+esc(nome(p))+'</b></div>';
  m.innerHTML='<header class="avn-dupla-top"><strong>Treino em dupla · '+(indice+1)+'/'+etapas.length+'</strong><span>'+esc(x.circuito_nome||'Exercício avulso')+(x.circuito_tempo_seg?' · Volta '+x.circuito_volta+' de '+x.circuito_voltas:' · Série '+e.serie+' de '+webSerieTotal(x))+' · '+(e.invertido?'Inversão':'Primeira posição')+'</span></header><div class="avn-dupla-paineis">'+painel(e.a,0)+painel(e.b,1)+'</div><div class="avn-dupla-clock"><span>'+(pausa!==null?'PAUSADO':fase==='preparo'?'PREPARAÇÃO INICIAL':fase==='descanso'?'DESCANSO · próximos exercícios':'EXERCÍCIO')+'</span><strong role="timer" id="duplaRelogio">'+webFormato(Math.ceil(restante()/1000))+'</strong></div><footer class="avn-dupla-acoes"><button class="btn" type="button" data-anterior '+(indice===0||fase==='preparo'||pausa!==null?'disabled':'')+'>← Anterior</button><button class="btn" type="button" data-proximo '+(indice===etapas.length-1||fase==='preparo'||pausa!==null?'disabled':'')+'>Próximo →</button><button class="btn" type="button" data-pausa>'+(pausa!==null?'Continuar':'Pausar')+'</button><button class="btn" type="button" data-avancar '+(pausa!==null?'disabled':'')+'>'+(fase==='exercicio'?'Concluir etapa':fase==='descanso'?'Encerrar descanso':'Iniciar agora')+'</button><button class="btn" type="button" data-finalizar>Finalizar e salvar</button><button class="btn danger" type="button" data-cancelar>Cancelar</button></footer>';
  m.querySelector('[data-pausa]').onclick=()=>{if(pausa!==null){ate=Date.now()+pausa;pausa=null;webIniciarAudio();}else{pausa=restante();webSilenciarAudio();}render();};
  m.querySelector('[data-anterior]').onclick=()=>moverEtapa(-1);
  m.querySelector('[data-proximo]').onclick=()=>moverEtapa(1);
  m.querySelector('[data-avancar]').onclick=()=>avancar();
  m.querySelector('[data-finalizar]').onclick=()=>{if(confirm('Finalizar e registrar somente as etapas concluídas?'))finalizar();};
  m.querySelector('[data-cancelar]').onclick=cancelar;
 }
 function iniciarEtapa(){fase='exercicio';ate=Date.now()+etapas[indice].tempo*1000;ultimoBip=null;webSino(3);volta();render();}
 function moverEtapa(d){
  if(encerrado||pausa!==null||fase==='preparo')return;
  const destino=indice+d;if(destino<0||destino>=etapas.length)return;
  // Navegar não conclui nem duplica etapas no histórico.
  webSilenciarAudio();indice=destino;falar();iniciarEtapa();
 }
 function avancar(){
  if(encerrado||pausa!==null)return;
  if(fase!=='exercicio'){iniciarEtapa();return;}
  const e=etapas[indice];feitos.add(indice);webSino(2);
  const fim=e.fimCircuito&&etapas.every((v,i)=>v.original.circuito_bloco!==e.original.circuito_bloco||feitos.has(i));
  const aviso=fim?'Circuito concluído. ':'';
  if(indice===etapas.length-1){if(aviso)webFalar(aviso);finalizar();return;}
  indice++;ultimoBip=null;
  falar(aviso+'Próximos exercícios. ');
  if(e.rest>0){fase='descanso';ate=Date.now()+e.rest*1000;render();}else iniciarEtapa();
 }
 function tick(){
  if(encerrado||pausa!==null)return;
  const n=Math.ceil(restante()/1000),el=m.querySelector('#duplaRelogio');if(el)el.textContent=webFormato(n);
  if(n>0&&n<=3&&n!==ultimoBip){ultimoBip=n;if(fase!=='exercicio')try{window.speechSynthesis?.cancel();}catch(_){}webBip();}
  if(n===0)avancar();
 }
 async function finalizar(){
  if(salvando||gravado)return;
  encerrado=true;clearInterval(timer);
  const grupos=new Map();
  for(const i of feitos){const e=etapas[i],id=e.a.exercicio_id,k=id+'_'+e.tempo;if(!grupos.has(k))grupos.set(k,{id,tempo:e.tempo,n:0});grupos.get(k).n++;}
  const realizados=[];
  for(const g of grupos.values()){for(let n=g.n;n>0;n-=30)realizados.push({exercicio_id:g.id,series_realizadas:Math.min(n,30),repeticoes_realizadas:g.tempo+' segundos',carga_unidade:'kg',carga_kg:null,carga_placas:null,observacoes:'Treino em dupla'});}
  m.innerHTML='<div class="avn-dupla-final"><h2>Treino em dupla encerrado</h2><p>'+feitos.size+' de '+etapas.length+' etapas concluídas</p><p role="status" data-status></p><button class="btn primary" data-salvar>Salvar no histórico</button><button class="btn" data-fechar>Fechar</button></div>';
  const status=m.querySelector('[data-status]'),btn=m.querySelector('[data-salvar]'),close=m.querySelector('[data-fechar]');
  close.onclick=()=>{if(!salvando&&(gravado||!realizados.length||confirm('Fechar sem confirmar a gravação?')))fechar();};
  if(!realizados.length){status.textContent='Nenhuma etapa concluída para registrar.';btn.hidden=true;return;}
  btn.onclick=async()=>{
   if(salvando||gravado)return;salvando=true;btn.disabled=true;close.disabled=true;status.textContent='Salvando…';
   try{const r=await fetchJSON('/sessoes',{method:'POST',body:JSON.stringify({...contexto,modalidade:'circuito',observacoes:'Treino em dupla: '+nomes.join(' e ')+'. Registro do participante 1; '+feitos.size+' etapas concluídas.',realizados})});
    if(r.ok!==true||!r.id)throw Error('Gravação não confirmada.');
    gravado=true;status.textContent='Sessão salva no histórico do usuário selecionado. Participante 2 identificado na observação.';btn.hidden=true;
   }catch(e){status.textContent='Gravação não confirmada: '+e.message+'. Confira o histórico antes de tentar novamente.';btn.disabled=false;}
   finally{salvando=false;close.disabled=false;}
  };
  status.textContent='Registre a sessão no histórico do usuário selecionado.';
  btn.click();
 }
 try{render();m.showModal();falar('Prepare-se. ');if(!preparo){webSino(3);volta();}timer=setInterval(tick,150);}catch(err){fechar();throw err;}
}

function webSerieTotal(item){return item?.circuito_tempo_seg?1:webNumero(item?.series,3,1,30);}
function webRestante(item){return webNumero(item?.descanso_seg,0,0,3600);}
function webChave(id){return 'avn_execucao_web_'+state.usuarioId+(id?'_'+id:'');}
function webLerLocal(id){
 try{const atual=JSON.parse(localStorage.getItem(webChave(id))||'null');if(atual?.id===id)return atual;
  const legado=JSON.parse(localStorage.getItem(webChave())||'null');return legado?.id===id?legado:null;
 }catch(_){return null;}
}
function webSalvarPosicao(w=webExec){
 if(!w||w.salvoFinal||(webExec?.id===w.id&&webExec!==w))return;
 const dados={versao:2,id:w.id,itens:w.itens,indice:w.indice,etapa:w.etapa,concluidas:w.concluidas,pulados:[...w.pulados],
  faseAte:w.faseAte,descansoInicio:w.descansoInicio,descansoSeg:w.descansoSeg,descansoDestino:w.descansoDestino,
  pausadoRestante:w.pausadoRestante,pausaManual:w.pausaManual,ultimoBip:w.ultimoBip,temposRestantes:w.temposRestantes,comeco:w.comeco,filaEventos:w.filaEventos,
  finalizadaLocal:w.finalizadaLocal,finalizadaEm:w.finalizadaEm,ultimoEventoEm:w.ultimoEventoEm};
 try{localStorage.setItem(w.chave,JSON.stringify(dados));}catch(_){
  if(!w.avisoArmazenamento){w.avisoArmazenamento=true;toast('O navegador não conseguiu guardar a retomada local. Mantenha esta tela aberta até salvar o treino.',true);}
 }
}
function webRemoverLocal(w){
 try{localStorage.removeItem(w.chave);const antigo=JSON.parse(localStorage.getItem(webChave())||'null');if(antigo?.id===w.id)localStorage.removeItem(webChave());}catch(_){}
}
function webEvento(tipo,extra={},quando=Date.now()){
 const w=webExec;if(!w)throw Error('Nenhuma execução aberta.');
 // Ordem explícita evita empates entre fim de exercício, descanso e finalização.
 w.ultimoEventoEm=Math.max(quando,(w.ultimoEventoEm||0)+1);
 const evento={id:webUuid(),tipo,ocorrido_em:new Date(w.ultimoEventoEm).toISOString(),...extra};
 w.filaEventos.push(evento);webSalvarPosicao(w);webSincronizar(w);return evento;
}
function webMostrarSync(w=webExec){
 if(!w||webExec!==w)return;
 const status=$('webSyncStatus'),retry=$('webTentarSalvar');
 const mensagem=w.erroSync?'Há registros aguardando envio. '+w.erroSync:w.salvoFinal?'Treino finalizado e salvo no histórico Web/Android.':w.finalizadaLocal?'Salvando treino…':'';
 if(status){status.textContent=mensagem;status.hidden=!mensagem;}
 if(retry)retry.hidden=!w.erroSync;
 if(w.finalizadaLocal)webAtualizarConclusao(w);
}
function webSincronizar(w=webExec){
 if(!w)return Promise.resolve(false);
 if(w.sincronizacao)return w.sincronizacao;
 if(!w.filaEventos.length)return Promise.resolve(true);
 w.sincronizacao=(async()=>{
  try{
   while(w.filaEventos.length){
    const lote=w.filaEventos.slice(0,50);
    const resposta=await webAPI('/execucoes/'+w.id+'/eventos',{usuario_id:w.usuarioId,eventos:lote});
    if(resposta.ok!==true)throw Error('O servidor não confirmou a gravação dos eventos.');
    const enviados=new Set(lote.map(x=>x.id));w.filaEventos=w.filaEventos.filter(x=>!enviados.has(x.id));
    w.erroSync='';webSalvarPosicao(w);webMostrarSync(w);
   }
   if(w.finalizadaLocal){
    w.salvoFinal=true;webRemoverLocal(w);webMostrarSync(w);
    if(String(state.usuarioId)===String(w.usuarioId))buscarExecucaoWeb().catch(()=>{});
   }
   return true;
  }catch(e){w.erroSync=e.message||'Não foi possível enviar agora.';webSalvarPosicao(w);webMostrarSync(w);return false;}
  finally{w.sincronizacao=null;}
 })();
 webMostrarSync(w);return w.sincronizacao;
}
async function buscarExecucaoWeb(){
 const start=$('iniciarExecucaoWeb'),resume=$('retomarExecucaoWeb');
 if(!start||!resume)return;
 const consulta=++webConsultaVersao,currentPlano=String(state.treino?.id||''),currentDia=Number(state.treinoDia),currentUsuario=state.usuarioId;
 const sessoes=await fetchJSON('/mobile/execucoes?usuario_id='+encodeURIComponent(state.usuarioId));
 if(consulta!==webConsultaVersao||!start.isConnected||state.usuarioId!==currentUsuario||String(state.treino?.id||'')!==currentPlano||Number(state.treinoDia)!==currentDia||($('selectPlano')&&$('selectPlano').value!==currentPlano))return false;
 webExecPendente=sessoes.find(x=>x.status!=='finalizada'&&String(x.plano_id)===currentPlano&&Number(x.dia_semana)===currentDia)||null;
 start.hidden=!!webExecPendente;resume.hidden=!webExecPendente;
 try{start.disabled=!webItensPlano().length;}catch(e){start.disabled=false;start.title=e.message;}
 if($('iniciarDuplaWeb'))$('iniciarDuplaWeb').disabled=!!webExecPendente||$('selectDia').disabled||start.disabled;
 resume.textContent=webExecPendente?'↻ Retomar treino em andamento · '+webExecPendente.series_concluidas+' séries':'↻ Retomar treino';
 return true;
}
function webMontarExecucao(id,itens){
 webExec={id,itens,usuarioId:Number(state.usuarioId),chave:webChave(id),indice:0,etapa:'serie',concluidas:{},pulados:new Set(),
  faseAte:0,descansoInicio:0,descansoSeg:0,descansoDestino:-1,pausadoRestante:null,pausaManual:false,temposRestantes:{},
  filaEventos:[],sincronizacao:null,erroSync:'',ocupado:false,comeco:Date.now(),ultimoEventoEm:0,ultimoBip:null,finalizadaLocal:false,finalizadaEm:null,salvoFinal:false};
 return webExec;
}
async function iniciarExecucaoWeb(){
 webIniciarAudio();if(webIniciando)return;if(webExecPendente)return retomarExecucaoWeb();
 if(!window.crypto?.randomUUID)throw Error('O navegador precisa de conexão HTTPS para iniciar o treino.');
 webIniciando=true;
 try{
  const chave='avn_criacao_web_'+state.usuarioId+'_'+state.treino.id+'_'+state.treinoDia;
  let criacao=webCriacoesPendentes.get(chave);
  if(!criacao){try{criacao=JSON.parse(localStorage.getItem(chave)||'null');}catch(_){} }
  if(!criacao){
   const itens=webItensPlano();if(!itens.length)throw Error('Este dia não possui exercícios.');
   if(itens.length>5000)throw Error('Divida este plano: o limite é 5.000 exercícios contando as voltas.');
   await buscarMidiasAusentes(itens);
   if(chave!=='avn_criacao_web_'+state.usuarioId+'_'+state.treino.id+'_'+state.treinoDia)throw Error('O plano selecionado mudou. Inicie novamente.');
   criacao={execucao_id:webUuid(),plano_id:Number(state.treino.id),dia_semana:Number(state.treinoDia),snapshot_exercicios:itens.map(x=>x.exercicio_id),snapshot_itens:itens,iniciada_em:new Date().toISOString()};
  }
  // Reutilizar o UUID também quando o servidor grava e a resposta se perde.
  webCriacoesPendentes.set(chave,criacao);try{localStorage.setItem(chave,JSON.stringify(criacao));}catch(_){}
  try{await webAPI('/execucoes',criacao);}catch(e){
   if(/HTTP (400|403|404)\b/.test(e.message)){webCriacoesPendentes.delete(chave);try{localStorage.removeItem(chave);}catch(_){} }
   throw e;
  }
  webCriacoesPendentes.delete(chave);try{localStorage.removeItem(chave);}catch(_){}
  webMontarExecucao(criacao.execucao_id,criacao.snapshot_itens.map(x=>({...x})));webExec.comeco=new Date(criacao.iniciada_em).getTime();webEvento('TREINO_INICIADO');
  const preparo=30;
 if(preparo>0){webExec.etapa='preparo';webExec.faseAte=Date.now()+preparo*1000;webSalvarPosicao();webFalar('Prepare-se. Primeiro exercício: '+webExec.itens[0].exercicio_nome);}
 else webTrocarIndice(0,{render:false});webAbrirModal();await buscarExecucaoWeb();
 }finally{webIniciando=false;}
}
function webItensRetomada(d,local){
 const ids=(d.snapshot_exercicios||[]).map(Number);
 const valido=itens=>Array.isArray(itens)&&itens.length===ids.length&&itens.every((x,i)=>Number(x.exercicio_id)===ids[i]);
 if(valido(d.snapshot_itens))return d.snapshot_itens.map(x=>({...x}));
 if(valido(local?.itens))return local.itens.map(x=>({...x}));
 // Sessões antigas não têm metadados: consumir cada ocorrência, nunca Map(id -> último item).
 const filas=new Map();
 for(const item of webItensPlano()){if(!filas.has(item.exercicio_id))filas.set(item.exercicio_id,[]);filas.get(item.exercicio_id).push(item);}
 return ids.map(id=>({...filas.get(id)?.shift()||webItemSnapshot({exercicio_id:id,series:3,repeticoes:'10',descanso_seg:60})}));
}
function webReproduzirEventos(w,eventos){
 let descanso=null;
 for(const ev of eventos){
  w.ultimoEventoEm=Math.max(w.ultimoEventoEm,new Date(ev.ocorrido_em).getTime()||0);
  const p=Number(ev.posicao_exercicio)-1,item=w.itens[p];
  if(ev.tipo==='SERIE_CONCLUIDA'&&item){
   w.concluidas[p]=Math.max(w.concluidas[p]||0,Number(ev.numero_serie)||0);
   if(!item.circuito_tempo_seg){
    const unidade=ev.carga_unidade==='placas'?'placas':'kg',valor=unidade==='placas'?ev.carga_placas:ev.carga_kg;
    if(valor!==null&&valor!==undefined){item.carga_unidade=unidade;item.carga_kg=unidade==='kg'?valor:null;item.carga_placas=unidade==='placas'?valor:null;}
    if(ev.repeticoes!==null&&ev.repeticoes!==undefined)item.repeticoes=String(ev.repeticoes);
   }
  }
  if(ev.tipo==='EXERCICIO_PULADO'&&item)w.pulados.add(p);
  if(ev.tipo==='DESCANSO_INICIADO'&&item)descanso=ev;
  if(ev.tipo==='DESCANSO_FINALIZADO')descanso=null;
  if(ev.tipo==='TREINO_FINALIZADO'){w.finalizadaLocal=true;w.finalizadaEm=new Date(ev.ocorrido_em).getTime();}
 }
 return descanso;
}
async function retomarExecucaoWeb(){
 webIniciarAudio();if(webIniciando)return;
 const pend=webExecPendente;if(!pend)throw Error('Nenhum treino em andamento para este dia.');
 webIniciando=true;
 try{
  const d=await fetchJSON('/mobile/web/execucoes/'+pend.id+'?usuario_id='+encodeURIComponent(state.usuarioId));
  if(d.status==='finalizada'){await buscarExecucaoWeb();throw Error('Este treino já foi finalizado.');}
  const local=webLerLocal(d.id),itens=webItensRetomada(d,local);if(!itens.length)throw Error('Execução sem exercícios.');
  const w=webMontarExecucao(d.id,itens);w.comeco=new Date(d.iniciada_em).getTime()||Date.now();
  const remotos=new Set((d.eventos||[]).map(x=>x.id));w.filaEventos=(local?.filaEventos||[]).filter(x=>!remotos.has(x.id));
  const eventos=[...(d.eventos||[]),...w.filaEventos].sort((a,b)=>new Date(a.ocorrido_em)-new Date(b.ocorrido_em));
  const descanso=webReproduzirEventos(w,eventos);
  const indice=Number(local?.indice),localValido=local?.versao===2&&Number.isInteger(indice)&&indice>=0&&indice<itens.length;
  w.indice=localValido?indice:itens.findIndex((x,i)=>!webTerminado(i,w));if(w.indice<0)w.indice=itens.length-1;
  if(w.finalizadaLocal){w.etapa='finalizado';w.finalizadaEm=Number(local?.finalizadaEm)||w.finalizadaEm||Date.now();}
  else if(localValido){
   w.temposRestantes=local.temposRestantes||{};w.etapa=local.etapa;
   w.pausaManual=local.pausaManual===true&&['preparo','exercicio','descanso','serie'].includes(w.etapa);
   w.ultimoBip=[1,2,3].includes(local.ultimoBip)?local.ultimoBip:null;
   w.faseAte=Number(local.faseAte)||0;w.descansoInicio=Number(local.descansoInicio)||0;
   w.descansoSeg=Number(local.descansoSeg)||0;w.descansoDestino=Number(local.descansoDestino);
   if(local.pausadoRestante!==null&&local.pausadoRestante!==undefined){
    const faltam=Math.max(0,Number(local.pausadoRestante)||0);w.faseAte=Date.now()+faltam;
    if(w.pausaManual)w.pausadoRestante=faltam;
    if(w.etapa==='descanso')w.descansoInicio=w.faseAte-w.descansoSeg*1000;
   }
   if(w.etapa==='exercicio'&&webTerminado(w.indice,w))webDepoisExercicio(false);
   else if(!['preparo','exercicio','descanso','serie','proximo'].includes(w.etapa))webTrocarIndice(w.indice,{render:false,som:false});
  }else if(descanso){
   w.indice=Number(descanso.posicao_exercicio)-1;w.etapa='descanso';w.descansoSeg=Number(descanso.descanso_seg)||0;
   w.descansoInicio=new Date(descanso.ocorrido_em).getTime();w.faseAte=w.descansoInicio+w.descansoSeg*1000;
   w.descansoDestino=webTerminado(w.indice,w)?webProximoIndice(1):w.indice;
  }else webTrocarIndice(w.indice,{render:false,som:false});
  webSalvarPosicao(w);webAbrirModal();webSincronizar(w);
 }finally{webIniciando=false;}
}
function webModal(){
 let modal=$('avn-modal-execucao');
 if(!modal){modal=document.createElement('dialog');modal.id='avn-modal-execucao';modal.className='avn-dialog-execucao';document.body.appendChild(modal);
  modal.addEventListener('cancel',ev=>{ev.preventDefault();webFecharModal();});}
 return modal;
}
function webAbrirModal(){
 const modal=webModal();if(!modal.open)modal.showModal();webRender();
 if(webTimer)clearInterval(webTimer);webTimer=setInterval(webAtualizarRelogios,200);
}
function webFecharModal(){
 const w=webExec;if(w?.ocupado){toast('Aguarde a operação antes de fechar.');return;}
 if(w){if(['preparo','exercicio','descanso'].includes(w.etapa))w.pausadoRestante=webTempoRestante(w);webSalvarPosicao(w);}
 webSilenciarAudio();
 if(webTimer)clearInterval(webTimer);webTimer=null;
 const modal=$('avn-modal-execucao');if(modal?.open)modal.close();webExec=null;
 buscarExecucaoWeb().catch(()=>{});
}
function webIniciarAudio(){
 try{const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)return;
  if(!webAudio){webAudio=new Audio();webAudioOutput=webAudio.createGain();webAudioOutput.gain.value=2.8;
   const compressor=webAudio.createDynamicsCompressor();compressor.threshold.value=-6;compressor.knee.value=0;compressor.ratio.value=16;compressor.attack.value=.003;compressor.release.value=.15;
   webAudioOutput.connect(compressor);compressor.connect(webAudio.destination);}
  if(webAudio.state==='suspended')webAudio.resume().catch(()=>{});
 }catch(_){}
}
function webSino(batidas){
 if(webExec?.pausaManual)return;
 webIniciarAudio();if(!webAudio||!webAudioOutput)return;
 try{const origem=Math.max(webAudio.currentTime+.015,webSinoLivreEm);webSinoLivreEm=origem+batidas*.38+.08;
  for(let b=0;b<batidas;b++)for(const [freq,forca] of [[585,.17],[874,.12],[1172,.10],[1648,.055]]){
   const inicio=origem+b*.38,osc=webAudio.createOscillator(),gain=webAudio.createGain();osc.type='sine';
   osc.frequency.setValueAtTime(freq,inicio);osc.frequency.exponentialRampToValueAtTime(freq*.995,inicio+.72);
   gain.gain.setValueAtTime(.0001,inicio);gain.gain.exponentialRampToValueAtTime(forca,inicio+.008);gain.gain.exponentialRampToValueAtTime(.0001,inicio+.94);
   osc.connect(gain);gain.connect(webAudioOutput);webSonsAtivos.add(osc);osc.start(inicio);osc.stop(inicio+.96);osc.onended=()=>{webSonsAtivos.delete(osc);osc.disconnect();gain.disconnect();};
  }
 }catch(_){}
}
function webBip(){
 if(webExec?.pausaManual)return;
 webIniciarAudio();if(!webAudio||!webAudioOutput)return;
 try{const inicio=webAudio.currentTime+.01,osc=webAudio.createOscillator(),gain=webAudio.createGain();osc.type='sine';
  osc.frequency.setValueAtTime(990,inicio);osc.frequency.setValueAtTime(1250,inicio+.07);
  gain.gain.setValueAtTime(.0001,inicio);gain.gain.exponentialRampToValueAtTime(.19,inicio+.014);gain.gain.exponentialRampToValueAtTime(.0001,inicio+.18);
  osc.connect(gain);gain.connect(webAudioOutput);webSonsAtivos.add(osc);osc.start(inicio);osc.stop(inicio+.19);osc.onended=()=>{webSonsAtivos.delete(osc);osc.disconnect();gain.disconnect();};
 }catch(_){}
}
function webSilenciarAudio(){
 try{window.speechSynthesis?.cancel();}catch(_){}
 for(const osc of webSonsAtivos){try{osc.stop();}catch(_){} }
 webSonsAtivos.clear();webSinoLivreEm=0;
}
function webTempoRestante(w=webExec){
 if(!w)return 0;
 return Math.max(0,w.pausadoRestante===null||w.pausadoRestante===undefined?(Number(w.faseAte)||0)-Date.now():Number(w.pausadoRestante)||0);
}
function webMostrarPausa(w=webExec){
 if(!w||webExec!==w)return;
 const pausado=w.pausaManual===true,pausavel=['preparo','exercicio','descanso','serie'].includes(w.etapa),botao=$('webPausar');
 if(botao){botao.textContent=pausado?'Retomar exercício':'Pausar exercício';botao.disabled=w.ocupado||!pausavel;botao.setAttribute('aria-pressed',String(pausado));}
 const fase=$('webFaseNome');if(fase)fase.textContent=pausado?'PAUSADO':fase.dataset.fase||'';
 const relogio=$('webTempoFase');if(relogio&&['preparo','exercicio','descanso'].includes(w.etapa))relogio.textContent=webFormato(Math.ceil(webTempoRestante(w)/1000));
 const bloqueios={webAnterior:w.etapa==='preparo'||w.indice===0,webAvancar:w.etapa==='preparo'||webProximoIndice(1)<0,webProximo:w.etapa==='preparo'||webProximoIndice(1)<0,
  webPular:w.etapa==='preparo'||webTerminado(w.indice,w),webConcluirSerie:w.etapa!=='serie'||webTerminado(w.indice,w),webEncerrarDescanso:w.etapa!=='descanso'};
 for(const [id,bloqueado] of Object.entries(bloqueios)){const el=$(id);if(el)el.disabled=w.ocupado||pausado||bloqueado;}
}
function webAlternarPausa(){
 const w=webExec;if(!w||w.ocupado||!['preparo','exercicio','descanso','serie'].includes(w.etapa))return;
 const temporizado=['preparo','exercicio','descanso'].includes(w.etapa);
 if(w.pausaManual){
  if(temporizado){w.faseAte=Date.now()+webTempoRestante(w);if(w.etapa==='descanso')w.descansoInicio=w.faseAte-w.descansoSeg*1000;}
  w.pausadoRestante=null;w.pausaManual=false;webIniciarAudio();
 }else{
  if(temporizado)w.pausadoRestante=webTempoRestante(w);
  w.pausaManual=true;webSilenciarAudio();
 }
 // Atualizar apenas os controles preserva carga/repetições ainda não registradas.
 webSalvarPosicao(w);webMostrarPausa(w);webAtualizarRelogios();
}
function webTerminado(i,w=webExec){return w.pulados.has(i)||(w.concluidas[i]||0)>=webSerieTotal(w.itens[i]);}
function webProximoIndice(direcao=1){
 const w=webExec;if(!w)return -1;
 if(direcao<0)return w.indice>0?w.indice-1:-1;
 for(let i=w.indice+1;i<w.itens.length;i++)if(!webTerminado(i,w))return i;
 return -1;
}
function webTrocarIndice(indice,{render=true,som=true}={}){
 const w=webExec;if(!w||indice<0||indice>=w.itens.length)return;
 if(w.etapa==='exercicio'&&!webTerminado(w.indice,w))w.temposRestantes[w.indice]=webTempoRestante(w);
 w.indice=indice;w.faseAte=0;w.pausadoRestante=null;w.pausaManual=false;w.ultimoBip=null;
 const item=w.itens[indice];
 if(webTerminado(indice,w))w.etapa='proximo';
 else if(item.circuito_tempo_seg){
  w.etapa='exercicio';w.faseAte=Date.now()+(w.temposRestantes[indice]??item.circuito_tempo_seg*1000);
  delete w.temposRestantes[indice];if(som)webSino(3);
 }else {w.etapa='serie';if(som&&indice===0)webSino(3);}
 if(som&&item.circuito_tempo_seg&&item.circuito_posicao===0&&!webTerminado(indice,w))webFalar('Volta '+item.circuito_volta+' de '+item.circuito_voltas+' voltas.',false);
 webSalvarPosicao(w);if(render)webRender();
}
function webIniciarDescanso(segundos,destino,prefixo=''){
 const w=webExec,item=w.itens[w.indice];w.etapa='descanso';w.descansoSeg=segundos;w.descansoInicio=Date.now();
 w.pausadoRestante=null;w.pausaManual=false;
 w.faseAte=w.descansoInicio+segundos*1000;w.descansoDestino=destino;w.ultimoBip=null;
 webEvento('DESCANSO_INICIADO',{exercicio_id:item.exercicio_id,posicao_exercicio:w.indice+1,descanso_seg:segundos});
 webSalvarPosicao(w);webRender();
 webAnunciarDescanso(destino,prefixo);
}
function webFalar(texto,cancelar=true){
 try{
  const synth=window.speechSynthesis,U=window.SpeechSynthesisUtterance;
  if(!synth||!U||!texto)return;
  const fala=new U(texto);fala.lang='pt-BR';fala.volume=1;fala.rate=.9;
  const voz=synth.getVoices().find(v=>v.lang.toLowerCase()==='pt-br');if(voz)fala.voice=voz;
  if(cancelar)synth.cancel();synth.speak(fala);
 }catch(_){}
}
function webAnunciarDescanso(destino,prefixo=''){
 const item=webExec?.itens[destino];
 webFalar(prefixo+(item?'Próximo exercício: '+(item.exercicio_nome||buscarNome(item.exercicio_id)):''));
}
function webContinuar(indice){
 const w=webExec;if(indice>=0){webTrocarIndice(indice);return;}
 w.faseAte=0;
 if(w.itens.every((x,i)=>webTerminado(i,w))){webFinalizar(true);return;}
 w.etapa='proximo';webSalvarPosicao(w);webRender();
}
function webDepoisExercicio(som=true){
 const w=webExec,item=w.itens[w.indice],next=webProximoIndice(1);if(som)webSino(2);
 const descanso=webRestante(item);
 const fim=item.circuito_tempo_seg&&item.circuito_descanso_tipo==='circuitos'&&w.itens.every((x,i)=>x.circuito_bloco!==item.circuito_bloco||(w.concluidas[i]||0)>0);
 const aviso=fim?'Circuito concluído. ':'';
 if(descanso>0&&next>=0)webIniciarDescanso(descanso,next,aviso);else{if(aviso)webFalar(aviso);if(next>=0)webFalar('Próximo exercício: '+w.itens[next].exercicio_nome,false);webContinuar(next);}
}
function webConcluirTempo(){
 const w=webExec;if(!w||w.pausaManual||w.pausadoRestante!==null||w.etapa!=='exercicio'||webTerminado(w.indice,w))return;
 const item=w.itens[w.indice];w.concluidas[w.indice]=1;delete w.temposRestantes[w.indice];
 webEvento('SERIE_CONCLUIDA',{exercicio_id:item.exercicio_id,posicao_exercicio:w.indice+1,numero_serie:1,repeticoes:0,carga_unidade:item.carga_unidade||'kg',carga_kg:null,carga_placas:null,rir:null});
 webDepoisExercicio();
}
function webAtualizarRelogios(){
 const w=webExec;if(!w)return;
 const rel=$('webTempoTotal');if(rel)rel.textContent=webFormato(Math.max(0,Math.floor(((w.finalizadaEm??Date.now())-w.comeco)/1000)));
 if(!['preparo','exercicio','descanso'].includes(w.etapa))return;
 const faltam=Math.ceil(webTempoRestante(w)/1000),r=$('webTempoFase');if(r)r.textContent=webFormato(faltam);
 if(w.pausaManual||w.pausadoRestante!==null||w.ocupado)return;
 if(faltam>=1&&faltam<=3&&w.ultimoBip!==faltam){w.ultimoBip=faltam;if(w.etapa!=='exercicio')try{window.speechSynthesis?.cancel();}catch(_){}webBip();}
 if(faltam===0){if(w.etapa==='preparo')webTrocarIndice(w.indice);else if(w.etapa==='exercicio')webConcluirTempo();else webEncerrarDescanso();}
}
function webEncerrarDescanso({avancar=true}={}){
 const w=webExec;if(!w||w.etapa!=='descanso'||(w.pausaManual&&avancar))return;
 const item=w.itens[w.indice],destino=w.descansoDestino;
 const decorrido=Math.min(w.descansoSeg,Math.max(0,Math.round(w.descansoSeg-webTempoRestante(w)/1000)));
 w.etapa=webTerminado(w.indice,w)?'proximo':'serie';w.faseAte=0;w.descansoDestino=-1;w.pausadoRestante=null;w.pausaManual=false;
 webEvento('DESCANSO_FINALIZADO',{exercicio_id:item.exercicio_id,posicao_exercicio:w.indice+1,descanso_seg:decorrido});
 if(avancar)webContinuar(destino);else webSalvarPosicao(w);
}
function webPreviaProximo(){
 const w=webExec,indice=w.etapa==='descanso'?w.descansoDestino:webProximoIndice(1),item=w.itens[indice];
 if(!item)return '<div class="web-upcoming web-upcoming-end"><div class="web-upcoming-copy"><small>A seguir</small><b>Fim do treino</b></div></div>';
 const ex={...(state.exercicios.find(x=>Number(x.id)===Number(item.exercicio_id))||{}),...item,nome:item.exercicio_nome||buscarNome(item.exercicio_id)};
 const mesmaSerie=indice===w.indice&&!item.circuito_tempo_seg;
 const detalhe=item.circuito_tempo_seg?'Volta '+item.circuito_volta+' de '+item.circuito_voltas:mesmaSerie?'Série '+((w.concluidas[indice]||0)+1)+' de '+webSerieTotal(item):'';
 return '<div class="web-upcoming"><div class="web-upcoming-media">'+media(ex,true)+'</div><div class="web-upcoming-copy"><small>'+(mesmaSerie?'Próxima série':'Próximo exercício')+'</small><b>'+esc(ex.nome)+'</b>'+(detalhe?'<small>'+esc(detalhe)+'</small>':'')+'</div></div>';
}
/* Cargas do circuito: editar somente depois de confirmar a gravação da execução. */
function webNovoEditorCargas(id,usuarioId,itens,container){
 return {id,usuarioId,itens,container,cargas:null,carregando:false,salvando:false,erro:'',salvas:false};
}
function webChaveCargas(editor){return 'avn_cargas_circuito_'+editor.usuarioId+'_'+editor.id;}
function webAreaCargas(editor){const area=$(editor.container);return area?.avnEditorCargas===editor?area:null;}
function webGuardarRascunhoCargas(editor){
 try{localStorage.setItem(webChaveCargas(editor),JSON.stringify(editor.cargas.map(x=>{
  x.valores_unidades=x.valores_unidades||{};x.valores_unidades[x.carga_unidade]={valor:x.valor,invalida:x.invalida===true};
  return {posicao_exercicio:x.posicao_exercicio,numero_serie:x.numero_serie,carga_unidade:x.carga_unidade,valor:x.valor,invalida:x.invalida===true,valores_unidades:x.valores_unidades};
 })));}
 catch(_){editor.avisoLocal=true;}
}
function webUnidadeLinhaCargas(linha){
 const unidades=new Set([...linha.cargas.values()].map(c=>c.carga_unidade==='placas'?'placas':'kg'));
 return unidades.size===1?[...unidades][0]:'mista';
}
function webTrocarUnidadeCargas(editor,linha,unidade){
 if(editor.salvando||!['kg','placas'].includes(unidade))return;
 for(const c of linha.cargas.values()){
  c.valores_unidades=c.valores_unidades||{};c.valores_unidades[c.carga_unidade]={valor:c.valor,invalida:c.invalida===true};
  const anterior=c.valores_unidades[unidade];c.carga_unidade=unidade;c.valor=anterior?.valor??'';c.invalida=anterior?.invalida===true;
 }
 editor.salvas=false;editor.erro='';editor.avisoUnidade='Unidade alterada. Confira as cargas antes de salvar.';
 webGuardarRascunhoCargas(editor);webRenderCargas(editor);
}
function webGruposCargas(editor){
 const grupos=new Map();
 for(const carga of editor.cargas||[]){
  const item=editor.itens[Number(carga.posicao_exercicio)-1];if(!item?.circuito_tempo_seg)continue;
  const bloco=Number(item.circuito_bloco),volta=Number(item.circuito_volta)||1,posicao=Number(item.circuito_posicao)||0;
  if(!grupos.has(bloco))grupos.set(bloco,{nome:item.circuito_nome||'Circuito',bloco,voltas:new Set(),linhas:new Map()});
  const grupo=grupos.get(bloco);grupo.voltas.add(volta);
  if(!grupo.linhas.has(posicao))grupo.linhas.set(posicao,{nome:item.exercicio_nome||buscarNome(item.exercicio_id),posicao,cargas:new Map()});
  grupo.linhas.get(posicao).cargas.set(volta,carga);
 }
 return [...grupos.values()].sort((a,b)=>a.bloco-b.bloco);
}
function webRenderCargas(editor){
 const area=webAreaCargas(editor);if(!area)return;
 if(editor.carregando){area.innerHTML='<p class="hint" role="status">Buscando as últimas cargas…</p>';return;}
 if(!editor.cargas){
  area.innerHTML='<p class="web-load-error" role="alert">'+esc(editor.erro||'As cargas estarão disponíveis após salvar o treino.')+'</p><button class="btn" type="button" id="'+editor.container+'Tentar">Carregar cargas novamente</button>';
  area.querySelector('#'+editor.container+'Tentar').onclick=()=>webCarregarCargas(editor);return;
 }
 const grupos=webGruposCargas(editor);
 if(!grupos.length){area.innerHTML='<p class="hint">Nenhum exercício de circuito concluído para registrar cargas.</p>';return;}
 const tabelas=grupos.map((grupo,i)=>{
  const voltas=[...grupo.voltas].sort((a,b)=>a-b);
  const linhas=[...grupo.linhas.values()].sort((a,b)=>a.posicao-b.posicao).map(linha=>{
   const unidadeLinha=webUnidadeLinhaCargas(linha),idUnidade=editor.container+'Unidade'+grupo.bloco+'_'+linha.posicao;
   const seletor='<select id="'+idUnidade+'" class="web-load-unit" aria-label="'+esc('Unidade da carga de '+linha.nome+', '+grupo.nome)+'" '+(editor.salvando?'disabled':'')+'>'+
    (unidadeLinha==='mista'?'<option value="mista" selected disabled>Unidades por volta</option>':'')+
    '<option value="kg" '+(unidadeLinha==='kg'?'selected':'')+'>Quilos (kg)</option><option value="placas" '+(unidadeLinha==='placas'?'selected':'')+'>Placas</option></select>';
   return '<tr><th scope="row"><div class="web-load-exercise"><span>'+esc(linha.nome)+'</span>'+seletor+'</div></th>'+voltas.map(volta=>{
    const c=linha.cargas.get(volta);if(!c)return '<td class="web-load-empty" aria-label="Não executado">—</td>';
    const id=editor.container+'Campo'+c.posicao_exercicio+'_'+c.numero_serie,unidade=c.carga_unidade==='placas'?'placas':'kg';
    return '<td><label class="web-load-cell"><input id="'+id+'" type="number" inputmode="'+(unidade==='kg'?'decimal':'numeric')+'" min="0" max="'+(unidade==='kg'?2000:200)+'" step="'+(unidade==='kg'?'any':'1')+'" value="'+esc(c.valor)+'" placeholder="—" aria-label="'+esc(linha.nome+', '+grupo.nome+', volta '+volta+', carga em '+unidade)+'" '+(editor.salvando?'disabled':'')+'><span>'+unidade+'</span></label></td>';
   }).join('')+'</tr>';
  }).join('');
  return '<section class="web-load-group"><h4>Circuito '+(i+1)+' · '+esc(grupo.nome)+'</h4><div class="web-load-table-scroll" tabindex="0" aria-label="Cargas de '+esc(grupo.nome)+'"><table class="web-load-table"><thead><tr><th scope="col">Exercício</th>'+voltas.map(v=>'<th scope="col">Volta '+v+'</th>').join('')+'</tr></thead><tbody>'+linhas+'</tbody></table></div></section>';
 }).join('');
 area.innerHTML='<div class="web-load-intro"><h3>Cargas do treino</h3><p>Escolha kg ou placas em cada exercício e confira as cargas por volta. Ao trocar a unidade, preencha os valores nessa unidade. Campos vazios ficam sem carga registrada; use 0 para exercício sem carga adicional.</p></div>'+tabelas+
  '<div class="web-load-actions"><button class="btn primary" type="button" id="'+editor.container+'Salvar" '+(editor.salvando?'disabled':'')+'>'+(editor.salvando?'Salvando cargas…':'Salvar cargas')+'</button><p id="'+editor.container+'Status" role="status" class="'+(editor.erro?'web-load-error':'hint')+'">'+esc(editor.erro||(editor.salvas?'Cargas salvas neste treino.':editor.avisoLocal?'Mantenha esta tela aberta até salvar as cargas.':editor.avisoUnidade||'Revise os valores antes de salvar.'))+'</p></div>';
 for(const grupo of grupos)for(const linha of grupo.linhas.values()){
  const idUnidade=editor.container+'Unidade'+grupo.bloco+'_'+linha.posicao,seletor=area.querySelector('#'+idUnidade);
  if(seletor)seletor.onchange=()=>{webTrocarUnidadeCargas(editor,linha,seletor.value);webAreaCargas(editor)?.querySelector('#'+idUnidade)?.focus?.({preventScroll:true});};
 }
 for(const c of editor.cargas){
  const input=area.querySelector('#'+editor.container+'Campo'+c.posicao_exercicio+'_'+c.numero_serie);if(!input)continue;
  input.oninput=()=>{c.valor=input.value;c.invalida=input.validity?.badInput===true;editor.salvas=false;editor.erro='';editor.avisoUnidade='';webGuardarRascunhoCargas(editor);const status=area.querySelector('#'+editor.container+'Status');if(status){status.className='hint';status.textContent='Alterações aguardando Salvar cargas.';}};
 }
 area.querySelector('#'+editor.container+'Salvar').onclick=()=>webSalvarCargas(editor);
}
async function webCarregarCargas(editor){
 if(editor.carregando||editor.salvando)return;
 editor.carregando=true;editor.erro='';webRenderCargas(editor);
 try{
  const resposta=await webAPI('/execucoes/'+editor.id+'/cargas?usuario_id='+encodeURIComponent(editor.usuarioId),{},'GET');
  if(resposta.ok!==true||!Array.isArray(resposta.cargas))throw Error('O servidor não confirmou a consulta das cargas.');
  let rascunho=[];try{rascunho=JSON.parse(localStorage.getItem(webChaveCargas(editor))||'[]');}catch(_){}
  const salvos=new Map((Array.isArray(rascunho)?rascunho:[]).map(x=>[x.posicao_exercicio+'_'+x.numero_serie,x]));
  editor.cargas=resposta.cargas.filter(x=>editor.itens[Number(x.posicao_exercicio)-1]?.circuito_tempo_seg).map(x=>{
   const anterior=salvos.get(x.posicao_exercicio+'_'+x.numero_serie),unidadeRemota=x.carga_unidade==='placas'?'placas':'kg';
   const valorRemoto=unidadeRemota==='placas'?x.carga_placas:x.carga_kg;
   const valores_unidades={[unidadeRemota]:{valor:String(valorRemoto??''),invalida:false}};
   for(const u of ['kg','placas'])if(anterior?.valores_unidades?.[u])valores_unidades[u]={valor:String(anterior.valores_unidades[u].valor??''),invalida:anterior.valores_unidades[u].invalida===true};
   const unidade=['kg','placas'].includes(anterior?.carga_unidade)?anterior.carga_unidade:unidadeRemota;
   if(anterior&&['kg','placas'].includes(anterior.carga_unidade))valores_unidades[unidade]={valor:String(anterior.valor??''),invalida:anterior.invalida===true};
   return {...x,carga_unidade:unidade,valor:valores_unidades[unidade]?.valor??'',invalida:valores_unidades[unidade]?.invalida===true,valores_unidades};
  });
 }catch(e){editor.erro=e.message||'Não foi possível consultar as cargas.';}
 finally{editor.carregando=false;webRenderCargas(editor);}
}
async function webSalvarCargas(editor){
 if(editor.salvando||!editor.cargas?.length)return;
 editor.erro='';editor.salvas=false;
 try{
  const cargas=editor.cargas.map(x=>{
   const raw=String(x.valor??'').trim(),valor=raw===''?null:Number(raw),unidade=x.carga_unidade==='placas'?'placas':'kg';
   if(x.invalida||valor!==null&&(!Number.isFinite(valor)||valor<0||valor>(unidade==='kg'?2000:200)||(unidade==='placas'&&!Number.isInteger(valor))))throw Error('Informe cargas válidas: de 0 a 2.000 kg ou de 0 a 200 placas inteiras.');
   return {posicao_exercicio:Number(x.posicao_exercicio),numero_serie:Number(x.numero_serie),carga_unidade:unidade,carga_kg:unidade==='kg'?valor:null,carga_placas:unidade==='placas'?valor:null};
  });
  editor.salvando=true;webGuardarRascunhoCargas(editor);webRenderCargas(editor);
  const resposta=await webAPI('/execucoes/'+editor.id+'/cargas',{usuario_id:editor.usuarioId,cargas});
  if(resposta.ok!==true||Number(resposta.atualizados)!==cargas.length)throw Error('O servidor não confirmou todas as cargas. Tente salvar novamente.');
  editor.salvas=true;try{localStorage.removeItem(webChaveCargas(editor));}catch(_){}
 }catch(e){editor.erro=e.message||'Não foi possível salvar as cargas. Seus valores foram mantidos para tentar novamente.';}
 finally{editor.salvando=false;webRenderCargas(editor);}
}
function webAtualizarConclusao(w){
 if(webExec!==w||w.etapa!=='finalizado')return;
 const titulo=$('webConclusaoTitulo'),mensagem=$('webConclusaoStatus'),area=$('webCargas');if(!titulo||!mensagem||!area)return;
 const temCargas=w.itens.some((item,i)=>item.circuito_tempo_seg&&(w.concluidas[i]||0)>0);
 titulo.textContent=w.salvoFinal?'Treino salvo no histórico':w.erroSync?'Treino aguardando gravação':'Salvando treino…';
 mensagem.textContent=w.salvoFinal?(temCargas?'Agora registre as cargas dos exercícios concluídos.':'Você pode consultar os exercícios e as cargas no histórico.'):w.erroSync?'A gravação ainda não foi confirmada. Use Tentar salvar novamente.':'Aguarde a confirmação do servidor.';
 if(!w.salvoFinal||!temCargas){area.innerHTML='';return;}
 if(!w.editorCargas)w.editorCargas=webNovoEditorCargas(w.id,w.usuarioId,w.itens,'webCargas');
 if(area.avnEditorCargas!==w.editorCargas){area.avnEditorCargas=w.editorCargas;webRenderCargas(w.editorCargas);}
 if(!w.editorCargas.cargas&&!w.editorCargas.carregando&&!w.editorCargas.erro)webCarregarCargas(w.editorCargas);
}
async function webAbrirCargasHistorico(id,usuarioId=state.usuarioId){
 const d=await fetchJSON('/mobile/web/execucoes/'+id+'?usuario_id='+encodeURIComponent(usuarioId));
 if(d.status!=='finalizada')throw Error('Finalize o treino antes de registrar as cargas.');
 let modal=$('avn-modal-cargas');if(!modal){modal=document.createElement('dialog');modal.id='avn-modal-cargas';modal.className='avn-dialog avn-dialog-cargas';document.body.appendChild(modal);}
 modal.innerHTML='<div class="avn-dialog-header"><div><h2>Cargas do treino</h2><p>'+esc(new Date(d.iniciada_em).toLocaleString('pt-BR'))+'</p></div><button class="btn ghost" type="button" id="fecharCargasHistorico">Fechar ×</button></div><div id="historicoCargas" class="web-load-editor"></div>';
 modal.querySelector('#fecharCargasHistorico').onclick=()=>modal.close();
 const editor=webNovoEditorCargas(id,usuarioId,Array.isArray(d.snapshot_itens)?d.snapshot_itens:[],'historicoCargas');
 $('historicoCargas').avnEditorCargas=editor;if(!modal.open)modal.showModal();await webCarregarCargas(editor);
}
function webRender(){
 const w=webExec,m=webModal();if(!w)return;
 const item=w.itens[w.indice],feitas=w.concluidas[w.indice]||0,total=webSerieTotal(item),terminado=webTerminado(w.indice,w);
 const todas=w.itens.reduce((a,x,i)=>a+Math.min(webSerieTotal(x),w.concluidas[i]||0),0),alvo=w.itens.reduce((a,x)=>a+webSerieTotal(x),0);
 const visualIndice=w.etapa==='descanso'&&w.itens[w.descansoDestino]?w.descansoDestino:w.indice,visualItem=w.itens[visualIndice];
 const ex={...(state.exercicios.find(x=>Number(x.id)===Number(visualItem.exercicio_id))||{}),...visualItem,nome:visualItem.exercicio_nome};
 const nome=visualItem.exercicio_nome||buscarNome(visualItem.exercicio_id),unidade=item.carga_unidade==='placas'?'placas':'kg';
 const valor=unidade==='placas'?(item.carga_placas??''):(item.carga_kg??''),reps=/\d+/.exec(String(item.repeticoes||''))?.[0]||'10';
 const temPendentes=w.itens.some((x,i)=>!webTerminado(i,w)),finalizado=w.etapa==='finalizado';
 const descansoNome={exercicios:'Intervalo entre exercícios',voltas:'Intervalo entre voltas',circuitos:'Intervalo entre circuitos'};
 const faseNome=w.etapa==='preparo'?'PREPARAÇÃO INICIAL':w.etapa==='exercicio'?'EXERCÍCIO':item.circuito_tempo_seg?(descansoNome[item.circuito_descanso_tipo]||'DESCANSO'):'DESCANSO ENTRE SÉRIES';
 const duracao=['preparo','exercicio','descanso'].includes(w.etapa)?'<div class="web-rest '+(w.etapa==='exercicio'?'web-timed-exercise':'')+'"><div class="web-clock"><span id="webFaseNome" data-fase="'+esc(faseNome)+'">'+esc(faseNome)+'</span><strong id="webTempoFase" role="timer" aria-label="Tempo restante">'+webFormato(Math.ceil(webTempoRestante(w)/1000))+'</strong></div>'+(w.etapa==='exercicio'?webPreviaProximo():'')+(w.etapa==='descanso'?'<button type="button" class="btn primary" id="webEncerrarDescanso">Encerrar descanso</button>':'')+'</div>':'';
 const form=w.etapa==='serie'&&!terminado?'<div class="web-fields"><label>Repetições<input id="webRepeticoes" type="number" min="0" max="1000" value="'+esc(reps)+'"></label><label>Unidade<select id="webUnidade"><option value="kg" '+(unidade==='kg'?'selected':'')+'>kg</option><option value="placas" '+(unidade==='placas'?'selected':'')+'>Placas</option></select></label><label>Carga<input id="webCarga" type="number" step="'+(unidade==='kg'?'0.5':'1')+'" min="0" max="'+(unidade==='kg'?'2000':'200')+'" value="'+esc(valor)+'"></label><label>RIR<input id="webRir" type="number" min="0" max="10" placeholder="Opcional"></label></div><button type="button" class="btn primary web-main-action" id="webConcluirSerie">Concluir série '+(feitas+1)+' de '+total+'</button>':'';
 const proximo=w.etapa==='proximo'?'<div class="web-next"><strong>'+(temPendentes?'Exercício concluído ou pulado.':'Todas as etapas foram concluídas ou puladas.')+'</strong><p>'+(temPendentes?'Use Anterior ou Próximo para continuar o treino.':'Finalize o treino para salvar a sessão.')+'</p></div>':'';
 const previsto=w.etapa==='preparo'?'Prepare-se para o primeiro exercício':w.etapa==='descanso'?'Próximo: '+(visualItem.circuito_tempo_seg?esc(visualItem.circuito_nome)+' · Volta '+visualItem.circuito_volta+' de '+visualItem.circuito_voltas:esc(visualItem.repeticoes)+' repetições'):item.circuito_tempo_seg?esc(item.circuito_nome)+' · Volta '+item.circuito_volta+' de '+item.circuito_voltas+' · Exercício '+(item.circuito_posicao+1)+' de '+item.circuito_exercicios+'<br>'+item.circuito_tempo_seg+' s de exercício · '+webRestante(item)+' s de '+esc((descansoNome[item.circuito_descanso_tipo]||'intervalo').toLowerCase()):'Série '+Math.min(feitas+1,total)+' de '+total+' · Previsto: '+esc(item.repeticoes)+' repetições · '+webRestante(item)+' s de descanso';
 m.innerHTML='<div class="web-modal-header"><div><small>EXECUÇÃO DE TREINO · '+esc(NOMES[state.treinoDia])+'</small><h2>'+esc(state.treino.nome)+'</h2><span>Tempo total: <b id="webTempoTotal">00:00</b> · Etapas: '+todas+'/'+alvo+'</span></div><button class="btn web-close" type="button" id="webFechar" aria-label="Fechar e continuar depois">×</button></div><div class="web-progress"><div style="width:'+Math.min(100,Math.round(100*todas/Math.max(1,alvo)))+'%"></div></div>'+(finalizado?'<section class="web-finish-review"><div class="web-finish-status"><h3 id="webConclusaoTitulo">Salvando treino…</h3><p id="webConclusaoStatus" role="status">Aguarde a confirmação do servidor.</p></div><div id="webCargas" class="web-load-editor"></div><button class="btn" id="webVerHistorico" type="button">Ver histórico</button></section>':'<section class="web-focus"><div class="web-media">'+media(ex,true)+'</div><div class="web-details"><div class="web-instructions"><small>Exercício '+(visualIndice+1)+' de '+w.itens.length+'</small><h3>'+esc(nome)+'</h3><p>'+previsto+'</p></div>'+duracao+form+proximo+'</div></section><div class="web-footer"><button type="button" class="btn" id="webAnterior" '+(w.indice===0?'disabled':'')+'>← Anterior</button><button type="button" class="btn" id="webAvancar" '+(webProximoIndice(1)<0?'disabled':'')+'>Próximo →</button><button type="button" class="btn" id="webPausar" aria-pressed="false" '+(terminado&&w.etapa!=='descanso'?'disabled':'')+'>Pausar exercício</button><button type="button" class="btn" id="webPular" '+(terminado?'disabled':'')+'>Pular exercício</button><button type="button" class="btn" id="webFinalizar">Finalizar treino</button><button type="button" class="btn danger" id="webCancelar">Cancelar treino</button></div>')+'<div class="web-sync-row"><p class="web-sync" id="webSyncStatus" role="status" hidden></p><button type="button" class="btn" id="webTentarSalvar" hidden>Tentar salvar novamente</button></div>';
 m.querySelector('#webFechar').onclick=()=>webFecharModal();
 m.querySelector('#webTentarSalvar').onclick=()=>webSincronizar(w);
 if(finalizado){m.querySelector('#webVerHistorico').onclick=()=>{webFecharModal();abrirHistoricoTreinos();};webMostrarSync(w);webAtualizarRelogios();return;}
 m.querySelector('#webAnterior').onclick=()=>webMover(-1);
 m.querySelector('#webAvancar').onclick=()=>webMover(1);
 m.querySelector('#webPausar').onclick=()=>webAlternarPausa();
 m.querySelector('#webPular').onclick=()=>webAcao(webPular);
 m.querySelector('#webFinalizar').onclick=()=>webAcao(()=>webFinalizar(false));
 m.querySelector('#webCancelar').onclick=()=>webAcao(webCancelar);
 if(m.querySelector('#webEncerrarDescanso'))m.querySelector('#webEncerrarDescanso').onclick=()=>webAcao(()=>webEncerrarDescanso());
 if(m.querySelector('#webConcluirSerie'))m.querySelector('#webConcluirSerie').onclick=()=>webAcao(webConcluirSerie);
 const unidadeEl=m.querySelector('#webUnidade');
 if(unidadeEl)unidadeEl.onchange=()=>{const c=$('webCarga');c.value='';c.max=unidadeEl.value==='kg'?'2000':'200';c.step=unidadeEl.value==='kg'?'0.5':'1';};
 webMostrarSync(w);webMostrarPausa();webAtualizarRelogios();
}
async function webAcao(fn){
 const w=webExec;if(!w||w.ocupado)return;w.ocupado=true;
 for(const el of webModal().querySelectorAll('button,select'))el.disabled=true;
 try{await fn();}catch(e){toast(e.message,true);}
 finally{if(webExec===w){w.ocupado=false;webRender();}}
}
function webMover(direcao){if(webExec?.pausaManual||webExec?.etapa==='preparo')return;return webAcao(()=>{
 const w=webExec,indice=webProximoIndice(direcao);if(indice<0)return;
 if(w.etapa==='descanso')webEncerrarDescanso({avancar:false});webTrocarIndice(indice);
});}
function webConcluirSerie(){
 const w=webExec,i=w.indice,item=w.itens[i];if(w.pausaManual||w.etapa!=='serie'||webTerminado(i,w))return;
 const num=(w.concluidas[i]||0)+1,reps=Number($('webRepeticoes').value),u=$('webUnidade').value,cRaw=$('webCarga').value,c=cRaw===''?null:Number(cRaw),rirRaw=$('webRir').value;
 if(!Number.isInteger(reps)||reps<0||reps>1000)throw Error('Informe repetições entre 0 e 1000.');
 if(c!==null&&(!Number.isFinite(c)||c<0||c>(u==='kg'?2000:200)||(u==='placas'&&!Number.isInteger(c))))throw Error('Carga inválida.');
 const rir=rirRaw===''?null:Number(rirRaw);if(rir!==null&&(!Number.isInteger(rir)||rir<0||rir>10))throw Error('RIR deve estar entre 0 e 10.');
 w.concluidas[i]=num;item.carga_unidade=u;item.carga_kg=u==='kg'?c:null;item.carga_placas=u==='placas'?c:null;item.repeticoes=String(reps);
 webEvento('SERIE_CONCLUIDA',{exercicio_id:item.exercicio_id,posicao_exercicio:i+1,numero_serie:num,repeticoes:reps,carga_unidade:u,carga_kg:u==='kg'?c:null,carga_placas:u==='placas'?c:null,rir});
 if(num<webSerieTotal(item)&&webRestante(item)>0)webIniciarDescanso(webRestante(item),i);
 else{w.etapa=num>=webSerieTotal(item)?'proximo':'serie';webSalvarPosicao(w);webRender();}
}
function webPular(){
 const w=webExec,item=w.itens[w.indice];if(w.pausaManual||w.etapa==='preparo'||webTerminado(w.indice,w))return;
 if(!confirm('Pular este exercício? Ele será marcado como pulado nesta execução.'))return;
 if(w.etapa==='descanso')webEncerrarDescanso({avancar:false});
 w.pulados.add(w.indice);delete w.temposRestantes[w.indice];
 webEvento('EXERCICIO_PULADO',{exercicio_id:item.exercicio_id,posicao_exercicio:w.indice+1});
 const next=webProximoIndice(1);if(next>=0)webTrocarIndice(next);else{w.etapa='proximo';w.faseAte=0;webSalvarPosicao(w);webRender();}
}
function webFinalizar(automatico=false){
 const w=webExec;if(!w||w.finalizadaLocal)return;
 const faltam=w.itens.some((x,i)=>!webTerminado(i,w));
 if(!automatico&&!confirm(faltam?'Há etapas pendentes. Finalizar o treino mesmo assim?':'Finalizar e salvar este treino?'))return;
 if(w.etapa==='descanso')webEncerrarDescanso({avancar:false});
 w.finalizadaLocal=true;w.finalizadaEm=Date.now();w.etapa='finalizado';w.faseAte=0;w.pausadoRestante=null;w.pausaManual=false;
 if(!automatico)webSilenciarAudio();
 webEvento('TREINO_FINALIZADO');webSalvarPosicao(w);webRender();
}
async function webCancelar(){
 const w=webExec;if(!confirm('Cancelar e APAGAR toda a execução deste treino?'))return;
 // Esperar o envio atual evita recriar registros depois do cancelamento.
 if(w.sincronizacao)await w.sincronizacao;
 await webAPI('/execucoes/'+w.id+'/cancelar',{usuario_id:w.usuarioId});
 w.salvoFinal=true;webRemoverLocal(w);w.ocupado=false;webFecharModal();toast('Treino cancelado e descartado.');
}
window.addEventListener('online',()=>{if(webExec)webSincronizar(webExec);});
window.addEventListener('pagehide',()=>{
 if(webExec){if(['preparo','exercicio','descanso'].includes(webExec.etapa))webExec.pausadoRestante=webTempoRestante(webExec);webSalvarPosicao(webExec);}
 webSilenciarAudio();
});
window.addEventListener('pageshow',ev=>{
 const w=webExec;if(!ev.persisted||!w||w.pausaManual||w.pausadoRestante===null)return;
 w.faseAte=Date.now()+w.pausadoRestante;w.pausadoRestante=null;
 if(w.etapa==='descanso')w.descansoInicio=w.faseAte-w.descansoSeg*1000;
 webSalvarPosicao(w);webMostrarPausa(w);webAtualizarRelogios();webSincronizar(w);
});

function abrirHistoricoTreinos(){
 let modal=$('avn-modal-historico');if(!modal){modal=document.createElement('dialog');modal.id='avn-modal-historico';modal.className='avn-dialog';document.body.appendChild(modal);}
 modal.innerHTML='<div class="avn-dialog-header"><h2>Histórico recente</h2><button class="btn ghost" id="fecharHistorico">Fechar ×</button></div><p class="hint">Circuitos, musculação e registros manuais, do mais recente para o mais antigo.</p><div id="historico" class="list-rows">Carregando...</div>';
 modal.querySelector('#fecharHistorico').onclick=()=>modal.close();
 if(!modal.open)modal.showModal();
 renderHistorico();
}
async function configurarAndroidNoRegistro(){
 const card=document.querySelector('#conteudo .grid-2 > section:nth-child(2)');
 if(!card)return;
 const area=document.createElement('div');area.className='stack';
 area.innerHTML='<h3>Treinos no Android</h3><button type="button" class="btn ghost" id="vincularAvnAndroid">Vincular Android</button><p id="codigoAvnAndroid" class="hint">Gere um código de pareamento para o aplicativo Android.</p><div id="historicoAvnAndroid" class="list-rows"></div>';
 card.appendChild(area);
 $('vincularAvnAndroid').onclick=async()=>{try{
   const d=await fetchJSON('/mobile/pareamento',{method:'POST',body:JSON.stringify({usuario_id:state.usuarioId})});
   $('codigoAvnAndroid').textContent='Código válido por 10 minutos: '+d.codigo;
   prompt('Código de pareamento para o Android AVN:',d.codigo);
 }catch(e){toast(e.message,true);}};
 try{
  const sessoes=await fetchJSON('/mobile/execucoes?usuario_id='+state.usuarioId);
  $('historicoAvnAndroid').innerHTML=sessoes.length?sessoes.map(s=>'<div class="plan"><div><strong>'+esc(s.plano_nome)+'</strong><small>'+esc(NOMES[s.dia_semana])+' · '+esc(new Date(s.iniciada_em).toLocaleString('pt-BR'))+' · '+esc(s.series_concluidas)+' séries · '+esc(s.status)+'</small></div><button type="button" class="btn small" data-avn-android-exec="'+esc(s.id)+'">Detalhes</button></div>').join(''):'<div class="empty">Nenhum treino do Android registrado ainda.</div>';
  area.querySelectorAll('[data-avn-android-exec]').forEach(b=>b.onclick=async()=>{try{
    const d=await fetchJSON('/mobile/execucoes/'+b.dataset.avnAndroidExec);
    alert('Treino '+d.plano_nome+'\n'+d.eventos.map(e=>e.tipo+' · Exercício '+(e.exercicio_id||'')+' · Série '+(e.numero_serie||'')+' · '+formatCarga(e)+' · '+(e.repeticoes??'')+' rep.').join('\n'));
  }catch(e){toast(e.message,true);}});
 }catch(e){toast('Histórico Android indisponível: '+e.message,true);}
}

let carregamentoTreino=0,selecaoTreinoVersao=0;
function bloquearSelecaoTreino(){
 webConsultaVersao++;
 for(const id of ['selectDia','iniciarExecucaoWeb','iniciarDuplaWeb','retomarExecucaoWeb','iniciarCircuitoWeb'])if($(id))$(id).disabled=true;
 if($('retomarExecucaoWeb'))$('retomarExecucaoWeb').hidden=true;
}
function liberarSelecaoTreino(statusPronto){
 const itens=state.treino?.dias?.find(d=>Number(d.dia_semana)===Number(state.treinoDia))?.exercicios||[];
 let possuiExercicios=false;
 try{possuiExercicios=!!webItensPlano().length;}catch(_){}
 if($('selectDia'))$('selectDia').disabled=false;
 if($('iniciarExecucaoWeb'))$('iniciarExecucaoWeb').disabled=!statusPronto||!possuiExercicios;
 if($('iniciarCircuitoWeb'))$('iniciarCircuitoWeb').disabled=!statusPronto||!possuiExercicios;
 if($('iniciarDuplaWeb'))$('iniciarDuplaWeb').disabled=!statusPronto||!possuiExercicios||!!webExecPendente;
 if($('retomarExecucaoWeb')){
  $('retomarExecucaoWeb').disabled=!statusPronto;
  $('retomarExecucaoWeb').hidden=!statusPronto||!webExecPendente;
 }
}
async function alterarSelecaoTreino(carregarPlano){
 const seletor=$('selectPlano'),id=seletor?.value,usuarioAtual=state.usuarioId,versao=++selecaoTreinoVersao;
 const vigente=()=>versao===selecaoTreinoVersao&&usuarioAtual===state.usuarioId&&seletor?.isConnected&&seletor===$('selectPlano');
 webExecPendente=null;bloquearSelecaoTreino();
 let statusPronto=false;
 try{
  if(carregarPlano){if(await carregarTreino(id)===false||!vigente())return;}
  else state.treinoDia=Number($('selectDia').value);
  $('selectDia').value=String(state.treinoDia);renderTreinoItens();bloquearSelecaoTreino();
  statusPronto=await buscarExecucaoWeb()===true;
 }catch(e){
  if(!vigente())return;
  seletor.value=String(state.treino?.id||'');$('selectDia').value=String(state.treinoDia);
  if($('iniciarExecucaoWeb'))$('iniciarExecucaoWeb').hidden=false;
  renderTreinoItens();bloquearSelecaoTreino();toast(e.message,true);
 }finally{if(vigente())liberarSelecaoTreino(statusPronto);}
}
async function carregarTreino(id){
 const pedido=++carregamentoTreino,usuarioAtual=state.usuarioId;
 let plano;
 try{plano=await fetchJSON('/planos/'+id);}
 catch(e){if(pedido!==carregamentoTreino||usuarioAtual!==state.usuarioId)return false;throw e;}
 if(pedido!==carregamentoTreino||usuarioAtual!==state.usuarioId)return false;
 if(String(plano.usuario_id)!==usuarioAtual)throw Error('Plano não pertence ao usuário.');
 state.treino=plano;
 if(!plano.dias.some(d=>Number(d.dia_semana)===state.treinoDia&&(d.exercicios.length||plano.blocos_montador?.find(b=>Number(b.dia_semana)===Number(d.dia_semana))?.blocos?.length))){
  state.treinoDia=Number(plano.dias.find(d=>d.exercicios.length||plano.blocos_montador?.find(b=>Number(b.dia_semana)===Number(d.dia_semana))?.blocos?.length)?.dia_semana??0);
 }
 return true;
}
function webCircuitoPreview(bloco,ordem){
 const ids=webIdsCircuito(bloco),voltas=webNumero(bloco.voltas,1,1,999),tempo=webNumero(bloco.tempo,45,1,999);
 const imagens=ids.map((id,pos)=>{const ex=state.exercicios.find(x=>Number(x.id)===id)||{nome:buscarNome(id)};
  return '<figure class="web-plan-circuit-exercise" title="'+esc(ex.nome)+'"><div class="web-plan-circuit-image">'+media(ex,true)+'</div><figcaption><span>'+(pos+1)+'.</span> '+esc(nomeComCarga(ex.nome,state.treino?.dias?.find(d=>Number(d.dia_semana)===Number(state.treinoDia))?.exercicios?.find(x=>Number(x.exercicio_id)===id)))+'</figcaption></figure>';}).join('');
 return '<section class="web-plan-circuit" data-circuito-preview="'+ordem+'"><header><small>CIRCUITO · BLOCO '+(ordem+1)+'</small><h3>'+esc(bloco.nome||'Circuito')+'</h3></header><p class="web-plan-circuit-summary">'+voltas+' volta'+(voltas===1?'':'s')+' · '+ids.length+' exercício'+(ids.length===1?'':'s')+' · '+tempo+' s por exercício</p><dl class="web-plan-circuit-times"><div><dt>Entre exercícios</dt><dd>'+webNumero(bloco.descanso,0,0,3600)+' s</dd></div><div><dt>Entre voltas</dt><dd>'+webNumero(bloco.entreVoltas,0,0,3600)+' s</dd></div><div><dt>Entre circuitos</dt><dd>'+webNumero(bloco.apos,0,0,3600)+' s</dd></div></dl><div class="web-plan-circuit-exercises">'+imagens+'</div></section>';
}
function renderTreinoItens(){
 const dia=state.treino.dias.find(d=>Number(d.dia_semana)===state.treinoDia),itens=dia?.exercicios||[],root=$('treinoItens');if(!root)return;
 const tradicional=(original,n)=>{const i=cargaParaSessao(original);const ex=state.exercicios.find(e=>Number(e.id)===Number(i.exercicio_id))||i;return `<div class="item avn-workout-card avn-workout-session-card" data-realizado="${n}"><div class="avn-workout-visual">${media(ex,true)}</div><div class="avn-workout-details"><div class="avn-sessao-exercicio-head"><div class="avn-sessao-exercicio-titulo"><span class="avn-sessao-exercicio-numero">${n+1}</span><strong>${esc(i.exercicio_nome||buscarNome(i.exercicio_id))}</strong></div><div class="avn-sessao-mover"><button type="button" class="btn small ghost" data-mover-sessao="${n}" data-direcao="-1" aria-label="Mover exercício ${n+1} para cima" title="Mover para cima" ${n===0?'disabled':''}>↑</button><button type="button" class="btn small ghost" data-mover-sessao="${n}" data-direcao="1" aria-label="Mover exercício ${n+1} para baixo" title="Mover para baixo" ${n===itens.length-1?'disabled':''}>↓</button></div></div><small>Previsto: ${i.series} × ${esc(i.repeticoes)}</small><div class="fields"><label>Séries feitas<input type="number" class="ses-series" min="0" max="30" value="${i.series}"></label><label>Repetições feitas<input class="ses-reps" maxlength="30" value="${esc(i.repeticoes)}"></label><label>Unidade<select class="ses-unidade"><option value="kg" ${i.carga_unidade!=='placas'?'selected':''}>kg</option><option value="placas" ${i.carga_unidade==='placas'?'selected':''}>Placas</option></select></label><label>Carga<input type="number" class="ses-carga" min="0" max="${i.carga_unidade==='placas'?200:2000}" step="${i.carga_unidade==='placas'?1:0.5}" value="${esc(i.carga_unidade==='placas'?(i.carga_placas??''):(i.carga_kg??''))}"></label></div><label class="label">Observação<input class="ses-obs" maxlength="500"></label></div></div><button type="button" class="avn-inserir-entre" data-inserir="${n+1}">+ Adicionar exercício aqui</button>`};
 const blocos=blocosDiaTreino(),partes=[],usados=new Set();
 if(blocos?.length){
  for(const [ordem,bloco] of blocos.entries()){
   if(bloco.tipo==='circuito'){partes.push(webCircuitoPreview(bloco,ordem));continue;}
   if(bloco.tipo==='exercicio'){
    const n=itens.findIndex((x,i)=>!usados.has(i)&&Number(x.exercicio_id)===Number(bloco.exercicio_id));
    if(n>=0){usados.add(n);partes.push(tradicional({...itens[n],...bloco},n));}
    else{const ex=state.exercicios.find(x=>Number(x.id)===Number(bloco.exercicio_id))||{};
     partes.push('<div class="item avn-workout-card"><div class="avn-workout-visual">'+media(ex,true)+'</div><div class="avn-workout-details"><strong>'+esc(ex.nome||buscarNome(bloco.exercicio_id))+'</strong><p>'+esc(bloco.series)+' × '+esc(bloco.repeticoes)+' · '+webRestante(bloco)+' s de descanso</p></div></div>');}
   }
  }
 }else itens.forEach((x,n)=>partes.push(tradicional(x,n)));
 root.innerHTML=partes.length?'<div class="stack">'+partes.join('')+'</div>':'<div class="empty">Este dia não possui exercícios. <button type="button" class="avn-inserir-entre" data-inserir="0">+ Adicionar exercício aqui</button></div>';
 root.querySelectorAll('[data-inserir]').forEach(b=>b.addEventListener('click',()=>abrirAdicionarRegistro(Number(b.dataset.inserir))));
 root.querySelectorAll('[data-mover-sessao]').forEach(b=>b.addEventListener('click',()=>moverExercicioSessao(Number(b.dataset.moverSessao),Number(b.dataset.direcao))));
 root.querySelectorAll('.ses-unidade').forEach(sel=>sel.addEventListener('change',()=>{const input=sel.closest('[data-realizado]').querySelector('.ses-carga');input.value='';input.max=sel.value==='placas'?'200':'2000';input.step=sel.value==='placas'?'1':'0.5';}));
 if($('iniciarExecucaoWeb'))$('iniciarExecucaoWeb').disabled=!partes.length;
}

function obterCamposSessao(){
 return [...document.querySelectorAll('#treinoItens [data-realizado]')].map(c=>({
  series:c.querySelector('.ses-series').value,reps:c.querySelector('.ses-reps').value,
  unidade:c.querySelector('.ses-unidade').value,carga:c.querySelector('.ses-carga').value,
  obs:c.querySelector('.ses-obs').value
 }));
}
function restaurarCamposSessao(campos){
 [...document.querySelectorAll('#treinoItens [data-realizado]')].forEach((c,i)=>{
  const item=campos[i];if(!item)return;
  c.querySelector('.ses-series').value=item.series;
  c.querySelector('.ses-reps').value=item.reps;
  c.querySelector('.ses-unidade').value=item.unidade;
  const carga=c.querySelector('.ses-carga');
  carga.value=item.carga;carga.max=item.unidade==='placas'?'200':'2000';
  carga.step=item.unidade==='placas'?'1':'0.5';
  c.querySelector('.ses-obs').value=item.obs;
 });
}
let movendoExercicioSessao=false;
async function moverExercicioSessao(indice,direcao){
 if(movendoExercicioSessao||![-1,1].includes(direcao))return;
 const dia=state.treino?.dias.find(d=>Number(d.dia_semana)===state.treinoDia);
 const itens=dia?.exercicios||[],destino=indice+direcao;
 if(!itens[indice]||destino<0||destino>=itens.length)return;
 const planoId=Number(state.treino.id),diaSemana=Number(state.treinoDia);
 const campos=obterCamposSessao();
 movendoExercicioSessao=true;
 document.querySelectorAll('#treinoItens [data-mover-sessao]').forEach(b=>b.disabled=true);
 try{
  await fetchJSON('/planos/'+planoId+'/dias/'+diaSemana+'/exercicios/mover',{
   method:'POST',body:JSON.stringify({usuario_id:Number(state.usuarioId),indice,direcao,plano_item_id:itens[indice].plano_item_id,posicao_atual:Number(itens[indice].posicao)})
  });
  [campos[indice],campos[destino]]=[campos[destino],campos[indice]];
  await carregarTreino(planoId);
  renderTreinoItens();
  restaurarCamposSessao(campos);
  toast('Ordem dos exercícios atualizada e salva.');
  buscarExecucaoWeb().catch(e=>toast('A ordem foi salva, mas não foi possível atualizar o estado da execução: '+e.message,true));
 }catch(e){
  toast('Não foi possível alterar a ordem: '+e.message,true);
 }finally{
  movendoExercicioSessao=false;
  document.querySelectorAll('#treinoItens [data-mover-sessao]').forEach(b=>b.disabled=b.dataset.direcao==='-1'?Number(b.dataset.moverSessao)===0:Number(b.dataset.moverSessao)===dia?.exercicios?.length-1);
 }
}
async function abrirAdicionarRegistro(indice){
 if(!state.treino?.id)return toast('Selecione um plano salvo.',true);
 let modal=$('avn-modal-adicionar-registro');
 if(!modal){modal=document.createElement('dialog');modal.id='avn-modal-adicionar-registro';modal.className='avn-dialog avn-registro-adicionar';document.body.appendChild(modal);}
 modal.innerHTML='<div class="avn-dialog-header"><h2>Adicionar exercício nesta posição</h2><button type="button" class="btn ghost" id="fecharRegistroAdicionar">Fechar ×</button></div>'+
  '<label class="label">Buscar exercício<input id="buscarRegistroAdicionar" type="search" placeholder="Nome ou grupo muscular"></label>'+
  '<div id="listaRegistroAdicionar" class="exercise-list"></div><p class="hint">O exercício escolhido será gravado neste dia do plano, na posição selecionada.</p>';
 modal.querySelector('#fecharRegistroAdicionar').onclick=()=>modal.close();
 const area=modal.querySelector('#listaRegistroAdicionar'),input=modal.querySelector('#buscarRegistroAdicionar');
 const exibir=()=>{
  const termo=input.value.trim().toLocaleLowerCase('pt-BR');
  const list=state.exercicios.filter(x=>(x.nome+' '+(x.grupo||'')).toLocaleLowerCase('pt-BR').includes(termo));
  area.innerHTML=list.length?list.map(ex=>'<button type="button" class="avn-registro-escolha" data-ex="'+ex.id+'>'+
   media(ex,true)+'<span><strong>'+esc(ex.nome)+'</strong><small>'+esc(ex.grupo||'')+'</small></span></button>').join(''):'<p class="hint">Nenhum exercício encontrado.</p>';
  area.querySelectorAll('[data-ex]').forEach(b=>b.onclick=async()=>{
   const id=Number(b.dataset.ex);
   const planoId=Number(state.treino.id),diaSemana=Number(state.treinoDia);
   if(!Number.isSafeInteger(id)||id<1)return toast('Selecione um exercício válido.',true);
   if(!state.exercicios.some(ex=>Number(ex.id)===id))return toast('Exercício indisponível na biblioteca.',true);
   const dia=state.treino.dias.find(x=>Number(x.dia_semana)===diaSemana);
   const quantidade=dia?.exercicios?.length||0;
   if(quantidade>=50)return toast('O limite é 50 exercícios neste dia.',true);
   const posicao=Math.min(Math.max(0,indice),quantidade);
   // Preserva séries, cargas, repetições e observações que já foram digitadas na sessão.
   const campos=[...document.querySelectorAll('#treinoItens [data-realizado]')].map(c=>({
    series:c.querySelector('.ses-series').value,reps:c.querySelector('.ses-reps').value,
    unidade:c.querySelector('.ses-unidade').value,carga:c.querySelector('.ses-carga').value,
    obs:c.querySelector('.ses-obs').value
   }));
   // Evita múltiplas inserções enquanto a requisição está em andamento.
   area.querySelectorAll('[data-ex]').forEach(btn=>btn.disabled=true);
   try{
    await fetchJSON('/planos/'+planoId+'/dias/'+diaSemana+'/exercicios',{
     method:'POST',body:JSON.stringify({usuario_id:Number(state.usuarioId),exercicio_id:id,posicao})
    });
   }catch(e){
    toast('Não foi possível inserir '+(state.exercicios.find(ex=>Number(ex.id)===id)?.nome||'o exercício')+': '+e.message,true);
    area.querySelectorAll('[data-ex]').forEach(btn=>btn.disabled=false);
    return;
   }
   // Gravação confirmada: erros posteriores de atualização não devem sugerir nova inclusão.
   modal.close();
   try{
    await carregarTreino(planoId);
    renderTreinoItens();
    campos.forEach((x,i)=>{
     const pos=i>=posicao?i+1:i;
     const c=document.querySelector('#treinoItens [data-realizado="'+pos+'"]');
     if(!c)return;
     c.querySelector('.ses-series').value=x.series;
     c.querySelector('.ses-reps').value=x.reps;
     c.querySelector('.ses-unidade').value=x.unidade;
     const input=c.querySelector('.ses-carga');
     input.value=x.carga;input.max=x.unidade==='placas'?'200':'2000';
     input.step=x.unidade==='placas'?'1':'0.5';
     c.querySelector('.ses-obs').value=x.obs;
    });
    toast('Exercício inserido e salvo no plano.');
   }catch(e){
    toast('Exercício salvo no plano, mas a tela não atualizou: '+e.message+'. Atualize a página para visualizar.',true);
    return;
   }
   buscarExecucaoWeb().catch(e=>console.warn('[AVN treinos] Exercício salvo; estado da execução indisponível:',e));
  });
 };
 input.addEventListener('input',exibir);exibir();
 if(!modal.open)modal.showModal();
 input.focus();
}
async function renderHistorico(){
 const area=$('historico');if(!area)return;
 const usuarioId=state.usuarioId;
 const resultados=await Promise.allSettled([
  fetchJSON('/sessoes?usuario_id='+encodeURIComponent(usuarioId)),
  fetchJSON('/mobile/execucoes?usuario_id='+encodeURIComponent(usuarioId))
 ]);
 if(!area.isConnected||state.usuarioId!==usuarioId)return;
 const erros=resultados.flatMap((r,i)=>r.status==='rejected'?['Não foi possível consultar '+(i?'as execuções':'os registros manuais')+': '+r.reason.message]:[]);
 const registros=resultados.flatMap((r,i)=>r.status==='fulfilled'?r.value.map(x=>({...x,execucao:i===1,data_historico:i?x.iniciada_em:x.realizado_em})):[])
  .sort((a,b)=>new Date(b.data_historico)-new Date(a.data_historico));
 area.innerHTML=erros.map(e=>'<p class="web-load-error" role="alert">'+esc(e)+'</p>').join('')+(registros.length?registros.map(x=>{
  const execucao=x.execucao,finalizada=x.status==='finalizada',tipo=execucao?'Treino executado':String(x.observacoes||'').startsWith('Circuito cronometrado:')?'Circuito':String(x.observacoes||'').startsWith('Treino em dupla:')?'Treino em dupla':'Registro manual';
  const status=execucao?' · '+(finalizada?'Finalizado':'Em andamento'):'',contagem=execucao?x.series_concluidas+' etapas concluídas':x.total_exercicios+' exercícios';
  return '<div class="plan"><div><strong>'+esc(x.plano_nome)+'</strong><small>'+esc(tipo+' · '+NOMES[x.dia_semana]+' · '+new Date(x.data_historico).toLocaleString('pt-BR')+' · '+contagem+status)+'</small></div><div class="row">'+
   '<button class="btn small" type="button" data-historico-ver="'+esc(x.id)+'" data-execucao="'+execucao+'">Detalhes</button>'+
   (execucao&&finalizada?'<button class="btn small primary" type="button" data-historico-cargas="'+esc(x.id)+'">Cargas</button>':'')+
   '<button class="btn danger small" type="button" data-historico-excluir="'+esc(x.id)+'" data-execucao="'+execucao+'" '+(execucao&&!finalizada?'disabled title="Apenas treinos finalizados"':'')+'>Excluir</button></div></div>';
 }).join(''):erros.length?'':'<div class="empty">Nenhum treino registrado.</div>');
 area.querySelectorAll('[data-historico-ver]').forEach(b=>b.onclick=async()=>{try{
  const execucao=b.dataset.execucao==='true',id=b.dataset.historicoVer;
  const d=await fetchJSON(execucao?'/mobile/web/execucoes/'+id+'?usuario_id='+encodeURIComponent(usuarioId):'/sessoes/'+id);
  const linhas=execucao?d.eventos.filter(e=>e.tipo==='SERIE_CONCLUIDA').map(e=>{
   const item=d.snapshot_itens?.[Number(e.posicao_exercicio)-1],nome=item?.exercicio_nome||buscarNome(e.exercicio_id);
   return nome+(item?.circuito_volta?' · '+item.circuito_nome+' · Volta '+item.circuito_volta:' · Série '+e.numero_serie)+' · '+formatCarga(e);
  }):d.exercicios.map(x=>x.nome+': '+x.series_realizadas+' séries, '+x.repeticoes_realizadas+' reps, '+formatCarga(x));
  alert((d.plano_nome||'Treino')+' · '+NOMES[d.dia_semana]+'\n'+(!execucao&&String(d.observacoes||'').startsWith('Treino em dupla:')?d.observacoes+'\n':'')+linhas.join('\n'));
 }catch(e){toast(e.message,true);}});
 area.querySelectorAll('[data-historico-cargas]').forEach(b=>b.onclick=()=>webAbrirCargasHistorico(b.dataset.historicoCargas,usuarioId).catch(e=>toast(e.message,true)));
 area.querySelectorAll('[data-historico-excluir]').forEach(b=>b.onclick=async()=>{
  if(!confirm('Excluir permanentemente este registro de treino?'))return;
  try{const execucao=b.dataset.execucao==='true';await fetchJSON((execucao?'/mobile/execucoes/':'/sessoes/')+b.dataset.historicoExcluir,{method:'DELETE',body:JSON.stringify({usuario_id:usuarioId})});await renderHistorico();toast('Registro excluído.');}catch(e){toast(e.message,true);}
 });
}
function debounce(fn,ms){let handle;return(...args)=>{clearTimeout(handle);handle=setTimeout(()=>Promise.resolve(fn(...args)).catch(e=>toast(e.message,true)),ms);};}
async function show(){if(page==='exercicios'){htmlExercicios();return;}if(usuarioGuard())return;if(page==='montador'){
 state.plano=novoPlano();const from=new URLSearchParams(location.search).get('plano');if(isId(from))await carregarPlano(from);htmlMontador();
 }else if(page==='meus-treinos')await meusTreinos();else if(page==='treinar')await treinoPlanos();}
(async()=>{try{await users();await base();await show();}catch(e){$('conteudo').innerHTML='<div class="empty">Não foi possível carregar o AVN. '+esc(e.message)+'</div>';toast(e.message,true);}})();
})();
