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
function render(){
 $('painelExercicios').innerHTML=itens.length?itens.map((x,i)=>{
 const ex=exercicios.find(e=>Number(e.id)===Number(x.exercicio_id));
 return '<div class="item"><div class="grow"><strong>'+esc(ex?.nome||'Exercício')+'</strong><small>'+esc(ex?.grupo||'')+' · '+x.series+' séries · '+x.repeticoes+' repetições · '+(x.carga_kg??'sem carga definida')+' kg · '+x.descanso_seg+' s descanso</small></div><div class="row"><button type="button" class="btn small" data-editar="'+i+'">Editar</button><button type="button" class="btn small" data-subir="'+i+'">↑</button><button type="button" class="btn small" data-descer="'+i+'">↓</button><button type="button" class="btn small danger" data-excluir="'+i+'">Excluir</button></div></div>';
 }).join(''):'<p class="empty">Nenhum exercício adicionado.</p>';
 $('painelExercicios').insertAdjacentHTML('beforeend',circuitos.map((c,i)=>'<div class="item"><div class="grow"><strong>'+esc(c.nome)+'</strong><small>'+c.voltas+' voltas · '+c.exercicios.length+' exercícios · '+c.tempo+' s por exercício</small></div><button type="button" data-circuito="'+i+'" class="btn danger small">Excluir</button></div>').join(''));
 $('painelExercicios').querySelectorAll('[data-circuito]').forEach(b=>b.onclick=()=>{circuitos.splice(Number(b.dataset.circuito),1);render();});
 $('painelExercicios').querySelectorAll('button:not([data-circuito])').forEach(b=>b.onclick=()=>{
 const i=Number(b.dataset.editar??b.dataset.subir??b.dataset.descer??b.dataset.excluir);
 if(b.hasAttribute('data-excluir'))itens.splice(i,1);
 else if(b.hasAttribute('data-editar')){abrir(i);return;}
 else {const j=b.hasAttribute('data-subir')?i-1:i+1;if(j>=0&&j<itens.length)[itens[i],itens[j]]=[itens[j],itens[i]];}
 render();
 });
}
function preencherGrupos(){
 $('grupoExercicio').innerHTML=grupos.map(g=>'<option value="'+esc(g.id)+'">'+esc(g.nome)+'</option>').join('');
 $('listaGrupos').innerHTML=grupos.map(g=>'<button type="button" aria-selected="'+($('grupoExercicio').value===String(g.id))+'" data-g="'+g.id+'">'+esc(g.nome)+'</button>').join('');
 $('listaGrupos').querySelectorAll('button').forEach(b=>b.onclick=()=>{$('grupoExercicio').value=b.dataset.g;preencherGrupos();});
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
$('adicionarCircuito').onclick=()=>{
 $('exerciciosCircuito').innerHTML=exercicios.map(e=>'<option value="'+e.id+'">'+esc(e.grupo)+' — '+esc(e.nome)+'</option>').join('');
 $('modalAdicionarCircuito').showModal();
};
$('cancelarCircuito').onclick=()=>$('modalAdicionarCircuito').close();
$('formCircuito').onsubmit=e=>{
 e.preventDefault();
 const ids=Array.from($('exerciciosCircuito').selectedOptions,o=>Number(o.value));
 if(!ids.length)return status('Selecione exercícios para o circuito.',true);
 circuitos.push({nome:$('nomeCircuito').value,voltas:Number($('voltasCircuito').value),tempo:Number($('tempoCircuito').value),descanso:Number($('descansoCircuito').value),entreVoltas:Number($('descansoVoltas').value),apos:Number($('descansoApos').value),exercicios:ids});
 $('modalAdicionarCircuito').close();render();
 status('Circuito adicionado à prévia. Ainda não está conectado ao banco ou à execução.');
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
