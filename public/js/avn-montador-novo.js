(() => {
'use strict';
const $ = id => document.getElementById(id);
const API = '/avn/sistema/api/treinos';
const itens = [];
let exercicios = [], grupos = [], usuarioId = '';
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
function status(s,erro=false){$('statusPlano').textContent=s;$('statusPlano').style.color=erro?'#ff7777':'';}
async function json(url,options){
 const r=await fetch(url,{credentials:'same-origin',...options});
 const d=await r.json().catch(()=>null);
 if(!r.ok)throw Error(d?.erro||'Falha HTTP '+r.status);
 return d;
}
function foto(ex,classe='avn-card-image'){
 const url=ex?.midia_url;
 if(!url||!(/^https:\/\//i.test(url)||url.startsWith('/avn/sistema/midias/'))||ex.midia_tipo==='video')return '<span class="avn-no-photo" title="Sem imagem">Sem foto</span>';
 return '<img class="'+classe+'" src="'+esc(url)+'" alt="'+esc(ex.nome)+'" loading="lazy">';
}
function render(){
 const cards=itens.map((x,i)=>{
 const ex=exercicios.find(e=>Number(e.id)===Number(x.exercicio_id));
 return '<div class="item avn-workout-session-card"><div class="avn-workout-visual">'+foto(ex)+'</div><div class="avn-workout-details"><strong>'+esc(ex?.nome||'Exercício')+'</strong><small>'+esc(ex?.grupo||'')+'</small><div class="fields"><label>Séries<input type="text" disabled value="'+esc(x.series)+'"></label><label>Repetições<input type="text" disabled value="'+esc(x.repeticoes)+'"></label><label>Peso (kg)<input type="text" disabled value="'+(x.carga_kg===null?'—':esc(x.carga_kg))+'"></label><label>Descanso (s)<input type="text" disabled value="'+esc(x.descanso_seg)+'"></label></div><div class="avn-card-actions"><button type="button" class="btn small" data-editar="'+i+'">Editar</button><button type="button" class="btn small" data-subir="'+i+'">↑</button><button type="button" class="btn small" data-descer="'+i+'">↓</button><button type="button" class="btn small danger" data-excluir="'+i+'">Excluir</button></div></div></div>';
 });
 const blocos=circuitos.map((c,i)=>'<div class="avn-circuit-card"><strong>'+esc(c.nome)+'</strong><div class="avn-circuit-thumbs">'+c.exercicios.map(id=>foto(exercicios.find(e=>Number(e.id)===id),'avn-card-image')).join('')+'</div><div class="avn-circuit-meta">'+c.voltas+' voltas · '+c.exercicios.length+' exercícios · '+c.tempo+' s por exercício · '+c.descanso+' s entre exercícios · '+c.entreVoltas+' s entre voltas · '+c.apos+' s após circuito</div><button type="button" class="btn small danger" data-circuito="'+i+'">Excluir circuito</button></div>');
 $('painelExercicios').innerHTML=[...cards,...blocos].join('')||'<p class="empty">Nenhum exercício adicionado.</p>';
 $('painelExercicios').querySelectorAll('[data-circuito]').forEach(b=>b.onclick=()=>{circuitos.splice(Number(b.dataset.circuito),1);render();});
 $('painelExercicios').querySelectorAll('button:not([data-circuito])').forEach(b=>b.onclick=()=>{
 const i=Number(b.dataset.editar??b.dataset.subir??b.dataset.descer??b.dataset.excluir);
 if(b.hasAttribute('data-excluir'))itens.splice(i,1);
 else if(b.hasAttribute('data-editar')){abrir(i);return;}
 else {const n=b.hasAttribute('data-subir')?i-1:i+1;if(n>=0&&n<itens.length)[itens[i],itens[n]]=[itens[n],itens[i]];}
 render();
 });
}
function preencherGrupos(){
 const select=$('grupoExercicio'),before=select.value;
 select.innerHTML=grupos.map(g=>'<option value="'+g.id+'">'+esc(g.nome)+'</option>').join('');
 if(grupos.some(g=>String(g.id)===before))select.value=before;
 $('listaGrupos').innerHTML=grupos.map(g=>'<button type="button" aria-selected="'+(select.value===String(g.id))+'" data-g="'+g.id+'">'+esc(g.nome)+'</button>').join('');
 $('listaGrupos').querySelectorAll('button').forEach(b=>b.onclick=()=>{select.value=b.dataset.g;preencherGrupos();});
 preencherExercicios();
}
function preencherExercicios(){
 const id=Number($('grupoExercicio').value);
 const list=exercicios.filter(e=>Number(e.grupo_id)===id);
 $('exercicioSelecionado').innerHTML=list.map(e=>'<option value="'+e.id+'">'+esc(e.nome)+'</option>').join('');
 $('listaExercicios').innerHTML=list.map(e=>'<button type="button" data-e="'+e.id+'">'+esc(e.nome)+'</button>').join('');
 $('listaExercicios').querySelectorAll('button').forEach(b=>b.onclick=()=>{$('exercicioSelecionado').value=b.dataset.e;atualizarFoto();});
 atualizarFoto();
}
function atualizarFoto(){
 const id=Number($('exercicioSelecionado').value),e=exercicios.find(x=>Number(x.id)===id),box=$('fotoExercicio');
 box.replaceChildren();
 $('listaExercicios').querySelectorAll('button').forEach(b=>b.setAttribute('aria-selected',b.dataset.e===String(id)));
 if(e?.midia_url && (/^https:\/\//.test(e.midia_url)||e.midia_url.startsWith('/avn/sistema/midias/')) && e.midia_tipo!=='video'){
 const img=document.createElement('img');img.src=e.midia_url;img.alt=e.nome;img.onerror=()=>box.textContent='Imagem indisponível';box.appendChild(img);
 }else box.textContent='Sem foto cadastrada';
}
let editando=null;
function abrir(i=null){
 editando=i;preencherGrupos();
 const x=i===null?null:itens[i];
 if(x){const ex=exercicios.find(e=>Number(e.id)===Number(x.exercicio_id));$('grupoExercicio').value=String(ex?.grupo_id||'');preencherExercicios();$('exercicioSelecionado').value=String(x.exercicio_id);atualizarFoto();}
 $('seriesExercicio').value=x?.series??3;$('repeticoesExercicio').value=x?.repeticoes??10;
 $('pesoExercicio').value=x?.carga_kg??'';$('descansoExercicio').value=x?.descanso_seg??60;
 $('modalAdicionarExercicio').showModal();
}
$('grupoExercicio').onchange=preencherExercicios;
$('adicionarExercicio').onclick=()=>{if(!exercicios.length){status('Catálogo de exercícios indisponível.',true);return;}abrir();};
$('fecharModalExercicio').onclick=$('cancelarExercicio').onclick=()=>$('modalAdicionarExercicio').close();
const circuitos=[];
let grupoCircuito=null, escolhidos=[];
function renderSelecaoCircuito(){
 if(!grupos.some(g=>Number(g.id)===grupoCircuito))grupoCircuito=Number(grupos[0]?.id);
 $('gruposCircuito').innerHTML=grupos.map(g=>'<button type="button" aria-selected="'+(Number(g.id)===grupoCircuito)+'" data-g="'+g.id+'">'+esc(g.nome)+'</button>').join('');
 $('gruposCircuito').querySelectorAll('button').forEach(b=>b.onclick=()=>{grupoCircuito=Number(b.dataset.g);renderSelecaoCircuito();});
 $('listaCircuito').innerHTML=exercicios.filter(e=>Number(e.grupo_id)===grupoCircuito).map(e=>'<button type="button" aria-pressed="'+escolhidos.includes(Number(e.id))+'" aria-selected="'+escolhidos.includes(Number(e.id))+'" data-e="'+e.id+'">'+(escolhidos.includes(Number(e.id))?'✓ ':'+ ')+esc(e.nome)+'</button>').join('');
 $('listaCircuito').querySelectorAll('button').forEach(b=>b.onclick=()=>{escolhidos.push(Number(b.dataset.e));renderSelecaoCircuito();});
 $('selecionadosCircuito').innerHTML=escolhidos.map((id,i)=>{
 const nome=exercicios.find(e=>Number(e.id)===id)?.nome||'Exercício';
 return '<div class="avn-selected-row"><span class="avn-selected-name" title="'+esc(nome)+'">'+(i+1)+'. '+esc(nome)+'</span><span class="avn-selected-actions"><button type="button" data-up="'+i+'" aria-label="Subir '+esc(nome)+'">↑</button><button type="button" data-down="'+i+'" aria-label="Descer '+esc(nome)+'">↓</button><button type="button" data-remove="'+i+'" aria-label="Remover '+esc(nome)+'">×</button></span></div>';
 }).join('')||'<p class="hint">Clique nos exercícios da coluna central.</p>';
 $('selecionadosCircuito').querySelectorAll('button').forEach(b=>b.onclick=()=>{
 const i=Number(b.dataset.remove??b.dataset.up??b.dataset.down);
 if(b.hasAttribute('data-remove'))escolhidos.splice(i,1);
 else {const n=b.hasAttribute('data-up')?i-1:i+1;if(n>=0&&n<escolhidos.length)[escolhidos[i],escolhidos[n]]=[escolhidos[n],escolhidos[i]];}
 renderSelecaoCircuito();
 });
}
$('adicionarCircuito').onclick=()=>{escolhidos=[];renderSelecaoCircuito();$('modalAdicionarCircuito').showModal();};
$('cancelarCircuito').onclick=()=>$('modalAdicionarCircuito').close();
$('formCircuito').onsubmit=e=>{
 e.preventDefault();
 if(!escolhidos.length)return status('Selecione ao menos um exercício para o circuito.',true);
 circuitos.push({nome:$('nomeCircuito').value.trim(),voltas:Number($('voltasCircuito').value),tempo:Number($('tempoCircuito').value),descanso:Number($('descansoCircuito').value),entreVoltas:Number($('descansoVoltas').value),apos:Number($('descansoApos').value),exercicios:[...escolhidos]});
 $('modalAdicionarCircuito').close();render();
 status('Circuito adicionado à prévia. A gravação de circuitos ainda não está disponível.');
};
$('formAdicionarExercicio').onsubmit=e=>{
 e.preventDefault();
 const id=Number($('exercicioSelecionado').value);
 if(!exercicios.some(x=>Number(x.id)===id))return;
 const peso=$('pesoExercicio').value;
 const item={exercicio_id:id,series:Number($('seriesExercicio').value),repeticoes:String(Number($('repeticoesExercicio').value)),carga_kg:peso===''?null:Number(peso),carga_unidade:'kg',carga_placas:null,descanso_seg:Number($('descansoExercicio').value),observacoes:''};
 if(editando===null)itens.push(item);else itens[editando]=item;
 $('modalAdicionarExercicio').close();render();
};
$('salvarPlano').onclick=async()=>{
 if(circuitos.length)return status('Salvamento bloqueado: a persistência dos circuitos ainda não foi implementada.',true);
 const nome=$('nomePlano').value.trim();
 if(!nome)return status('Informe o nome do plano.',true);
 if(!usuarioId)return status('Usuário do AVN não identificado. Não foi possível salvar.',true);
 const btn=$('salvarPlano');btn.disabled=true;
 try{
 const dias=Array.from({length:7},(_,dia_semana)=>({dia_semana,exercicios:dia_semana===0?itens:[]}));
 const body={usuario_id:Number(usuarioId),nome,descricao:$('descricaoPlano').value,dias};
 const result=await json(API+'/planos',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 status('Plano salvo no PostgreSQL (ID '+result.id+').');
 }catch(e){status('Não foi possível salvar: '+e.message,true);}
 finally{btn.disabled=false;}
};
(async()=>{
 try{
 const [u,g,e]=await Promise.all([json('/api/avn/usuarios'),json(API+'/grupos'),json(API+'/exercicios?busca=&grupo=')]);
 grupos=g;exercicios=e;
 const stored=localStorage.getItem('avn_treinos_usuario');
 usuarioId=String(u.find(x=>String(x.id)===stored)?.id||u[0]?.id||'');
 if(!usuarioId)status('Nenhum usuário do AVN disponível para salvar.',true);
 }catch(e){status('Erro ao carregar catálogo: '+e.message,true);}
})();
render();
})();
