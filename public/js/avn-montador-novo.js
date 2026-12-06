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
 if(!url||!(/^https:\/\//i.test(url)||url.startsWith('/avn/sistema/midias/'))||ex.midia_tipo==='video')return '<span class="avn-no-photo" title="'+esc(ex?.nome||'Sem imagem')+'">Sem foto</span>';
 return '<img class="'+classe+'" src="'+esc(url)+'" alt="'+esc(ex.nome)+'" title="'+esc(ex.nome)+'" loading="lazy">';
}
function render(){
 const cards=itens.map((x,i)=>{
 const ex=exercicios.find(e=>Number(e.id)===Number(x.exercicio_id));
 return '<div class="item avn-workout-session-card"><div class="avn-workout-visual">'+foto(ex)+'</div><div class="avn-workout-details"><strong>'+esc(ex?.nome||'Exercício')+'</strong><small>'+esc(ex?.grupo||'')+'</small><div class="fields"><label>Séries<input type="text" disabled value="'+esc(x.series)+'"></label><label>Repetições<input type="text" disabled value="'+esc(x.repeticoes)+'"></label><label>Peso (kg)<input type="text" disabled value="'+(x.carga_kg===null?'—':esc(x.carga_kg))+'"></label><label>Descanso (s)<input type="text" disabled value="'+esc(x.descanso_seg)+'"></label></div><div class="avn-card-actions"><button type="button" class="btn small" data-editar="'+i+'">Editar</button><button type="button" class="btn small" data-subir="'+i+'">↑</button><button type="button" class="btn small" data-descer="'+i+'">↓</button><button type="button" class="btn small danger" data-excluir="'+i+'">Excluir</button></div></div></div>';
 });
 const blocos=circuitos.map((c,i)=>'<div class="avn-circuit-card"><strong>'+esc(c.nome)+'</strong><div class="avn-circuit-thumbs">'+c.exercicios.map(id=>foto(exercicios.find(e=>Number(e.id)===id),'avn-card-image')).join('')+'</div><div class="avn-circuit-meta">'+c.voltas+' voltas · '+c.exercicios.length+' exercícios · '+c.tempo+' s por exercício · '+c.descanso+' s entre exercícios · '+c.entreVoltas+' s entre voltas · '+c.apos+' s após circuito</div><button type="button" class="btn small" data-editar-circuito="'+i+'">Alterar circuito</button><button type="button" class="btn small" data-subir-circuito="'+i+'" aria-label="Subir circuito">↑</button><button type="button" class="btn small" data-descer-circuito="'+i+'" aria-label="Descer circuito">↓</button><button type="button" class="btn small danger" data-circuito="'+i+'">Excluir circuito</button></div>');
 const sequencia=ordem.filter(o=>o.tipo==='exercicio'?cards[o.index]!=null:blocos[o.index]!=null);
 const usados=new Set(sequencia.map(o=>o.tipo+':'+o.index));
 cards.forEach((_,i)=>{if(!usados.has('exercicio:'+i))sequencia.push({tipo:'exercicio',index:i});});
 blocos.forEach((_,i)=>{if(!usados.has('circuito:'+i))sequencia.push({tipo:'circuito',index:i});});
 ordem=sequencia;
 $('painelExercicios').innerHTML=sequencia.map(o=>o.tipo==='exercicio'?cards[o.index]:blocos[o.index]).join('')||'<p class="empty">Nenhum exercício adicionado.</p>';
 $('painelExercicios').querySelectorAll('[data-circuito]').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.circuito);circuitos.splice(i,1);ordem=ordem.filter(o=>!(o.tipo==='circuito'&&o.index===i)).map(o=>o.tipo==='circuito'&&o.index>i?{...o,index:o.index-1}:o);render();});
 $('painelExercicios').querySelectorAll('[data-editar-circuito]').forEach(b=>b.onclick=()=>abrirCircuito(Number(b.dataset.editarCircuito)));
 $('painelExercicios').querySelectorAll('[data-subir-circuito],[data-descer-circuito]').forEach(b=>b.onclick=()=>moverBloco('circuito',Number(b.dataset.subirCircuito??b.dataset.descerCircuito),b.hasAttribute('data-subir-circuito')?-1:1));
 $('painelExercicios').querySelectorAll('[data-editar],[data-subir],[data-descer],[data-excluir]').forEach(b=>b.onclick=()=>{
 const i=Number(b.dataset.editar??b.dataset.subir??b.dataset.descer??b.dataset.excluir);
 if(b.hasAttribute('data-excluir')){itens.splice(i,1);ordem=ordem.filter(o=>!(o.tipo==='exercicio'&&o.index===i)).map(o=>o.tipo==='exercicio'&&o.index>i?{...o,index:o.index-1}:o);}
 else if(b.hasAttribute('data-editar')){abrir(i);return;}
 else {moverBloco('exercicio',i,b.hasAttribute('data-subir')?-1:1);return;}
 render();
 });
}
function moverBloco(tipo,index,delta){
 const pos=ordem.findIndex(o=>o.tipo===tipo&&o.index===index),dest=pos+delta;
 if(pos<0||dest<0||dest>=ordem.length)return;
 [ordem[pos],ordem[dest]]=[ordem[dest],ordem[pos]];
 render();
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
const semana=Array.from({length:7},()=>({itens:[],circuitos:[],ordem:[]}));
let ordem=[];let planoSalvoId=null;
let diaAtivo=0;
function guardarDia(){semana[diaAtivo]={itens:itens.map(x=>({...x})),circuitos:circuitos.map(c=>({...c,exercicios:[...c.exercicios]})),ordem:ordem.map(o=>({...o}))};}
function mostrarDia(d){guardarDia();diaAtivo=d;itens.splice(0,itens.length,...semana[d].itens);circuitos.splice(0,circuitos.length,...semana[d].circuitos);ordem=semana[d].ordem.map(o=>({...o}));render();}
$('diaMontador').onchange=()=>mostrarDia(Number($('diaMontador').value));
let grupoCircuito=null, escolhidos=[],editandoCircuito=null;
const buscaCircuito=$('buscarExercicioCircuito'),resultadosCircuito=$('resultadosBuscaCircuito');
const normalizarBusca=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
let encontradosCircuito=[],resultadoCircuitoAtivo=-1;
function limparBuscaCircuito(){
 buscaCircuito.value='';encontradosCircuito=[];resultadoCircuitoAtivo=-1;
 resultadosCircuito.replaceChildren();resultadosCircuito.hidden=true;
 buscaCircuito.setAttribute('aria-expanded','false');buscaCircuito.removeAttribute('aria-activedescendant');
}
function destacarResultadoCircuito(indice){
 resultadoCircuitoAtivo=indice;
 resultadosCircuito.querySelectorAll('[role="option"]').forEach((b,i)=>b.setAttribute('aria-selected',String(i===indice)));
 const botao=resultadosCircuito.children[indice];
 if(botao){buscaCircuito.setAttribute('aria-activedescendant',botao.id);botao.scrollIntoView({block:'nearest'});}
 else buscaCircuito.removeAttribute('aria-activedescendant');
}
function selecionarBuscaCircuito(ex){
 if(!ex||!buscaCircuito.value.trim())return;
 grupoCircuito=Number(ex.grupo_id);escolhidos.push(Number(ex.id));
 limparBuscaCircuito();renderSelecaoCircuito();
 $('gruposCircuito').querySelector('[data-g="'+grupoCircuito+'"]')?.scrollIntoView({block:'nearest'});
 $('listaCircuito').querySelector('[data-e="'+Number(ex.id)+'"]')?.scrollIntoView({block:'nearest'});
 buscaCircuito.focus();
}
function pesquisarCircuito(){
 const q=normalizarBusca(buscaCircuito.value.trim());
 encontradosCircuito=q?exercicios.filter(e=>normalizarBusca(e.nome).includes(q)):[];
 resultadosCircuito.replaceChildren();resultadosCircuito.hidden=!q;
 buscaCircuito.setAttribute('aria-expanded',String(!!q));
 encontradosCircuito.forEach((ex,i)=>{
  const b=document.createElement('button');b.type='button';b.id='busca-circuito-opcao-'+i;b.tabIndex=-1;
  b.setAttribute('role','option');b.textContent=ex.nome+' — '+(ex.grupo||grupos.find(g=>Number(g.id)===Number(ex.grupo_id))?.nome||'');
  b.onclick=()=>selecionarBuscaCircuito(ex);resultadosCircuito.append(b);
 });
 if(q&&!encontradosCircuito.length){const aviso=document.createElement('p');aviso.className='hint';aviso.textContent='Nenhum exercício encontrado.';resultadosCircuito.append(aviso);}
 destacarResultadoCircuito(encontradosCircuito.length?0:-1);
}
buscaCircuito.oninput=pesquisarCircuito;
buscaCircuito.onkeydown=e=>{
 if(e.isComposing)return;
 if(e.key==='Enter'){e.preventDefault();if(!resultadosCircuito.hidden)selecionarBuscaCircuito(encontradosCircuito[resultadoCircuitoAtivo]);}
 else if((e.key==='ArrowDown'||e.key==='ArrowUp')&&encontradosCircuito.length&&!resultadosCircuito.hidden){
  e.preventDefault();destacarResultadoCircuito(Math.max(0,Math.min(encontradosCircuito.length-1,resultadoCircuitoAtivo+(e.key==='ArrowDown'?1:-1))));
 }else if(e.key==='Escape'&&!resultadosCircuito.hidden){e.preventDefault();e.stopPropagation();limparBuscaCircuito();}
};
function abrirCircuito(i){limparBuscaCircuito();editandoCircuito=i;const c=circuitos[i];escolhidos=[...c.exercicios];$('nomeCircuito').value=c.nome;$('voltasCircuito').value=c.voltas;$('tempoCircuito').value=c.tempo;$('descansoCircuito').value=c.descanso;$('descansoVoltas').value=c.entreVoltas;$('descansoApos').value=c.apos;renderSelecaoCircuito();$('modalAdicionarCircuito').showModal();}
function renderSelecaoCircuito(){
 $('tituloCircuito').textContent=editandoCircuito===null?'Criar circuito':'Alterar circuito';
 $('formCircuito').querySelector('button[type="submit"]').textContent=editandoCircuito===null?'Adicionar circuito ao plano':'Salvar circuito';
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
$('adicionarCircuito').onclick=()=>{editandoCircuito=null;$('formCircuito').reset();limparBuscaCircuito();escolhidos=[];renderSelecaoCircuito();$('modalAdicionarCircuito').showModal();};
$('cancelarCircuito').onclick=()=>$('modalAdicionarCircuito').close();
$('formCircuito').onsubmit=e=>{
 e.preventDefault();
 if(!escolhidos.length)return status('Selecione ao menos um exercício para o circuito.',true);
 const circuito={nome:$('nomeCircuito').value.trim(),voltas:Number($('voltasCircuito').value),tempo:Number($('tempoCircuito').value),descanso:Number($('descansoCircuito').value),entreVoltas:Number($('descansoVoltas').value),apos:Number($('descansoApos').value),exercicios:[...escolhidos]};
 if(editandoCircuito===null){circuitos.push(circuito);ordem.push({tipo:'circuito',index:circuitos.length-1});}else circuitos[editandoCircuito]=circuito;
 $('modalAdicionarCircuito').close();render();
 status('Circuito '+(editandoCircuito===null?'adicionado':'alterado')+'. Clique em Salvar plano para gravar as alterações.');
};
$('formAdicionarExercicio').onsubmit=e=>{
 e.preventDefault();
 const id=Number($('exercicioSelecionado').value);
 if(!exercicios.some(x=>Number(x.id)===id))return;
 const peso=$('pesoExercicio').value;
 const item={exercicio_id:id,series:Number($('seriesExercicio').value),repeticoes:String(Number($('repeticoesExercicio').value)),carga_kg:peso===''?null:Number(peso),carga_unidade:'kg',carga_placas:null,descanso_seg:Number($('descansoExercicio').value),observacoes:''};
 if(editando===null){itens.push(item);ordem.push({tipo:'exercicio',index:itens.length-1});}else itens[editando]=item;
 $('modalAdicionarExercicio').close();render();
};
$('salvarPlano').onclick=async()=>{
 guardarDia();

 const nome=$('nomePlano').value.trim();
 if(!nome)return status('Informe o nome do plano.',true);
 if(!usuarioId)return status('Usuário do AVN não identificado. Não foi possível salvar.',true);
 const btn=$('salvarPlano');btn.disabled=true;
 try{
 const dias=semana.map((d,dia_semana)=>({dia_semana,exercicios:d.itens}));
 const blocos_montador=semana.map((d,dia_semana)=>({dia_semana,blocos:d.ordem.map(o=>o.tipo==='circuito'?{tipo:'circuito',...d.circuitos[o.index]}:{tipo:'exercicio',...d.itens[o.index]}).filter(Boolean)}));
 const body={usuario_id:Number(usuarioId),nome,descricao:$('descricaoPlano').value,dias,blocos_montador};
 const result=await json(API+'/planos'+(planoSalvoId?'/'+planoSalvoId:''),{method:planoSalvoId?'PUT':'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 planoSalvoId=result.id;
 const novasMidias=new Map((result.midias||[]).map(m=>[Number(m.id),m]));
 for(const ex of exercicios){const midia=novasMidias.get(Number(ex.id));if(midia&&!String(ex.midia_url||'').trim()){ex.midia_url=midia.midia_url;ex.midia_tipo=midia.midia_tipo;}}
 estadoLimpo=snapshot();render();
 status('Plano salvo no PostgreSQL (ID '+result.id+').');atualizarPlanosSalvos().catch(()=>{});
 }catch(e){status('Não foi possível salvar: '+e.message,true);}
 finally{btn.disabled=false;}
};

const jsonOptions={headers:{'Content-Type':'application/json'}};
function nomeNormalizado(x){return String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();}
function num(v,fallback,min=0,max=999){const n=Number(v??fallback);if(!Number.isFinite(n)||n<min||n>max)throw Error('Valor numérico inválido: '+v);return n;}
$('instrucoesIA').onclick=async()=>{
 $('modalInstrucoesIA').showModal();
 $('resumoEquipamentosIA').textContent='Consultando Minha Academia...';
 try{
  const data=await json(API+'/config/equipamentos?usuario_id='+encodeURIComponent(usuarioId));
  const selecionados=new Set((data.selecionados||[]).map(x=>Number(typeof x==='object'?(x.equipamento_id??x.id):x)));
  const lista=(data.equipamentos||[]).filter(e=>selecionados.has(Number(e.id)));
  $('resumoEquipamentosIA').textContent=lista.length+' equipamentos selecionados na Minha Academia.';
  $('modalInstrucoesIA').dataset.equipamentos=JSON.stringify(lista.map(e=>({id:e.id,nome:e.nome,categoria:e.categoria,observacao:e.observacao||''})));
 }catch(err){$('resumoEquipamentosIA').textContent='Não foi possível consultar Minha Academia: '+err.message;$('modalInstrucoesIA').dataset.equipamentos='[]';}
};
$('fecharInstrucoesIA').onclick=()=>$('modalInstrucoesIA').close();
$('gerarPromptIA').onclick=()=>{
 const equipamentos=JSON.parse($('modalInstrucoesIA').dataset.equipamentos||'[]');
 if(!equipamentos.length){$('resumoEquipamentosIA').textContent='Nenhum equipamento selecionado foi carregado. Confira Minha Academia antes de gerar.';return;}
 const tipo=document.querySelector('input[name="tipoTreinoIA"]:checked').value;
 const objetivos=[...document.querySelectorAll('input[name="objetivoIA"]:checked')].map(x=>x.value).join(', ');const duracao=Number($('duracaoPromptIA').value)||60;const restricoes=$('restricoesPromptIA').value.trim();const frequencia=Number($('frequenciaPromptIA').value)||7;
 const schema={nome:'Nome do plano',descricao:'Descrição',dias:[{dia_semana:0,blocos:[{tipo:'exercicio',exercicio_id:123,series:3,repeticoes:10,carga_kg:null,descanso_seg:60},{tipo:'circuito',nome:'Circuito A',voltas:3,tempo:45,descanso:15,entreVoltas:90,apos:90,exercicios:[123,{'novo_exercicio':{nome:'Novo exercício',grupo:'Peito',equipamento:'Máquina',instrucoes:'Como executar'}}]}]}]};
 $('textoPromptIA').value=['Você é um planejador de treinos. Tipo: '+(tipo==='hibrido'?'treino híbrido de hipertrofia':'musculação tradicional')+'.','Utilize preferencialmente os IDs reais do catálogo. Não invente IDs. Só use máquinas disponíveis. Distribua exercícios e circuitos pelos sete dias, em ordem de execução. Considere recuperação muscular e segurança.','Objetivos e prioridades: '+objetivos+'. Restrições físicas: '+(restricoes||'não informadas')+'. Frequência: '+frequencia+' dias por semana. Duração-alvo por sessão: '+duracao+' minutos. Ajuste volume, intensidade e recuperação aos objetivos e à duração.','EQUIPAMENTOS DISPONÍVEIS:',JSON.stringify(equipamentos,null,2),'CATÁLOGO DE EXERCÍCIOS:',JSON.stringify(exercicios.map(e=>({id:e.id,nome:e.nome,grupo:e.grupo,equipamento:e.equipamento})),null,2),'Retorne SOMENTE JSON válido. dias usa dia_semana de 0 (segunda) a 6 (domingo). blocos preserva a ordem e aceita tipo exercicio ou circuito. Para novo exercício, use objeto novo_exercicio com nome, grupo, equipamento e instrucoes, sem inventar ID. Para exercícios existentes, use exercicio_id numérico. Circuitos usam exercicios como lista de IDs ou objetos novo_exercicio.','EXEMPLO DE ESTRUTURA (substitua IDs ilustrativos pelos IDs reais):',JSON.stringify(schema,null,2)].join('\n\n');
};
$('copiarPromptIA').onclick=async()=>{try{await navigator.clipboard.writeText($('textoPromptIA').value);$('resumoEquipamentosIA').textContent='Prompt copiado.';}catch(e){$('textoPromptIA').select();$('resumoEquipamentosIA').textContent='Selecione e copie o texto manualmente.';}};
$('importarIA').onclick=()=>$('modalImportarIA').showModal();
$('fecharImportarIA').onclick=()=>$('modalImportarIA').close();
$('validarImportacaoIA').onclick=()=>{
 const out=$('previaImportacaoIA');out.replaceChildren();
 try{
 const d=JSON.parse($('textoImportacaoIA').value);
 if(!Array.isArray(d.dias)||d.dias.length>7)throw Error('Formato de dias inválido.');
 const dias=['Segunda','Terça','Quarta','Quinta','Sexta','Sábado','Domingo'];
 const seen=new Set(),rows=[];
 for(const dia of d.dias){
 if(!Number.isInteger(dia.dia_semana)||dia.dia_semana<0||dia.dia_semana>6||seen.has(dia.dia_semana)||!Array.isArray(dia.blocos))throw Error('Dia inválido ou repetido.');
 seen.add(dia.dia_semana);
 const novos=dia.blocos.flatMap(b=>b.tipo==='circuito'?b.exercicios:[b]).filter(x=>x?.novo_exercicio).length;
 rows.push(dias[dia.dia_semana]+': '+dia.blocos.filter(b=>b.tipo==='exercicio').length+' exercícios, '+dia.blocos.filter(b=>b.tipo==='circuito').length+' circuitos, '+novos+' novos cadastros');
 }
 out.textContent='Prévia (sem alterar o banco): '+rows.join(' | ');
 }catch(e){out.textContent='JSON inválido: '+e.message;}
};
async function atualizarPlanosSalvos(){
 if(!usuarioId)return;
 const planos=await json(API+'/planos?usuario_id='+encodeURIComponent(usuarioId));
 $('planosSalvos').innerHTML='<option value="">Novo plano</option>'+planos.map(p=>'<option value="'+p.id+'">'+esc(p.nome)+'</option>').join('');
}
let estadoLimpo='';
function snapshot(){guardarDia();return JSON.stringify({nome:$('nomePlano').value,descricao:$('descricaoPlano').value,semana});}
$('planosSalvos').onchange=async()=>{
 const id=$('planosSalvos').value;
 if(estadoLimpo&&snapshot()!==estadoLimpo&&!confirm('Existem alterações não salvas. Descartar e abrir outro plano?')){$('planosSalvos').value=planoSalvoId||'';return;}
 if(!id){planoSalvoId=null;for(let d=0;d<7;d++)semana[d]={itens:[],circuitos:[],ordem:[]};diaAtivo=0;$('diaMontador').value='0';itens.length=0;circuitos.length=0;ordem=[];$('nomePlano').value='';$('descricaoPlano').value='';render();estadoLimpo=snapshot();return;}
 try{
 const plano=await json(API+'/planos/'+id);
 if(String(plano.usuario_id)!==String(usuarioId))throw Error('Plano pertence a outro usuário.');
 const dias=plano.blocos_montador;
 if(!dias)throw Error('Este plano é anterior ao novo Montador e não contém a sequência de circuitos.');
 for(let d=0;d<7;d++){
 const blocos=dias.find(x=>x.dia_semana===d)?.blocos||[];
 semana[d]={itens:[],circuitos:[],ordem:[]};
 for(const b of blocos){
 if(b.tipo==='exercicio'){semana[d].ordem.push({tipo:'exercicio',index:semana[d].itens.length});semana[d].itens.push({...b});}
 else if(b.tipo==='circuito'){semana[d].ordem.push({tipo:'circuito',index:semana[d].circuitos.length});semana[d].circuitos.push({...b});}
 }
 }
 planoSalvoId=Number(id);$('nomePlano').value=plano.nome;$('descricaoPlano').value=plano.descricao||'';
 diaAtivo=0;$('diaMontador').value='0';itens.splice(0,itens.length,...semana[0].itens);circuitos.splice(0,circuitos.length,...semana[0].circuitos);ordem=semana[0].ordem.map(o=>({...o}));render();estadoLimpo=snapshot();status('Plano carregado para edição.');
 }catch(e){$('planosSalvos').value=planoSalvoId||'';status('Falha ao abrir plano: '+e.message,true);}
};
let revisaoNovosResolve=null;
$('fecharRevisaoNovos').onclick=()=>{$('modalRevisarNovos').close();if(revisaoNovosResolve){revisaoNovosResolve(null);revisaoNovosResolve=null;}};
$('modalRevisarNovos').addEventListener('cancel',e=>{e.preventDefault();$('fecharRevisaoNovos').click();});
$('confirmarRevisaoNovos').onclick=()=>{
 const mapa=new Map();
 for(const select of $('listaRevisaoNovos').querySelectorAll('select[data-chave]')){
 const val=select.value;
 if(val!=='novo'&&!exercicios.some(e=>Number(e.id)===Number(val))){$('statusImportacaoIA').textContent='Exercício existente inválido.';return;}
 mapa.set(select.dataset.chave,val==='novo'?null:Number(val));
 }
 $('modalRevisarNovos').close();
 if(revisaoNovosResolve){revisaoNovosResolve(mapa);revisaoNovosResolve=null;}
};
function revisarNovos(novos){
 const unicos=[...new Map(novos.map(n=>[nomeNormalizado(n.nome),n])).entries()];
 const lista=$('listaRevisaoNovos');lista.replaceChildren();
 for(const [key,n] of unicos){
 const box=document.createElement('div');box.className='avn-revisao-item';
 const titulo=document.createElement('strong');titulo.textContent=n.nome+' — '+n.grupo;box.appendChild(titulo);
 const detalhe=document.createElement('small');detalhe.textContent=(n.equipamento||'Sem equipamento')+' · '+n.instrucoes;box.appendChild(detalhe);
 const label=document.createElement('label');label.textContent='Ação: ';
 const sel=document.createElement('select');sel.dataset.chave=key;
 const novo=document.createElement('option');novo.value='novo';novo.textContent='Cadastrar como novo exercício';sel.appendChild(novo);
 const similares=exercicios.map(e=>({e,score:nomeNormalizado(e.nome)===key?100:nomeNormalizado(e.nome).includes(key)||key.includes(nomeNormalizado(e.nome))?70:0})).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,8);
 for(const {e} of similares){const op=document.createElement('option');op.value=e.id;op.textContent='Usar existente: '+e.nome+' (ID '+e.id+')';sel.appendChild(op);}
 if(similares[0]?.score===100)sel.value=String(similares[0].e.id);
 const optgroup=document.createElement('optgroup');optgroup.label='Outros exercícios existentes';
 for(const e of exercicios.filter(e=>!similares.some(x=>x.e.id===e.id))){const op=document.createElement('option');op.value=e.id;op.textContent=e.nome+' (ID '+e.id+')';optgroup.appendChild(op);}
 sel.appendChild(optgroup);label.appendChild(sel);box.appendChild(label);lista.appendChild(box);
 }
 $('modalRevisarNovos').showModal();
 return new Promise(resolve=>{revisaoNovosResolve=resolve;});
}
$('executarImportacaoIA').onclick=async()=>{
 const out=$('statusImportacaoIA'),btn=$('executarImportacaoIA');out.textContent='';
 let data,novos=[];
 try{
  data=JSON.parse($('textoImportacaoIA').value);
  if(!data||!Array.isArray(data.dias)||data.dias.length>7||!data.dias.length)throw Error('Informe dias como uma lista de até sete dias.');
  const seen=new Set();
  for(const d of data.dias){
   if(!Number.isInteger(d.dia_semana)||d.dia_semana<0||d.dia_semana>6||seen.has(d.dia_semana)||!Array.isArray(d.blocos))throw Error('Dia inválido, duplicado ou sem blocos.');
   seen.add(d.dia_semana);
   for(const b of d.blocos){
    if(b.tipo!=='exercicio'&&b.tipo!=='circuito')throw Error('Tipo de bloco desconhecido.');
    const refs=b.tipo==='circuito'?b.exercicios:[b];
    if(!Array.isArray(refs)||!refs.length)throw Error('Circuito sem exercícios.');
    for(const ref of refs){
     const novo=ref?.novo_exercicio;
     if(novo){
      if(!novo.nome||!novo.grupo||!novo.instrucoes)throw Error('Novo exercício exige nome, grupo e instruções.');
      if(!grupos.some(g=>nomeNormalizado(g.nome)===nomeNormalizado(novo.grupo)))throw Error('Grupo muscular desconhecido: '+novo.grupo);
      novos.push(novo);
     }else{
      const id=typeof ref==='number'?ref:Number(ref?.exercicio_id);
      if(!exercicios.some(e=>Number(e.id)===id))throw Error('Exercício não cadastrado: '+id);
     }
    }
   }
  }
  const decisoes=novos.length?await revisarNovos(novos):new Map();
  if(decisoes===null)return;
  btn.disabled=true;
  const cache=new Map();
  async function resolve(ref){
   if(!ref?.novo_exercicio)return typeof ref==='number'?ref:Number(ref.exercicio_id);
   const novo=ref.novo_exercicio,key=nomeNormalizado(novo.nome);
   if(decisoes.has(key)&&decisoes.get(key)!==null)return decisoes.get(key);
   const existente=exercicios.find(e=>nomeNormalizado(e.nome)===key);
   if(existente)return Number(existente.id);
   if(cache.has(key))return cache.get(key);
   const grupo=grupos.find(g=>nomeNormalizado(g.nome)===nomeNormalizado(novo.grupo));
   const result=await json(API+'/exercicios',{method:'POST',...jsonOptions,body:JSON.stringify({nome:novo.nome,grupo_id:grupo.id,equipamento:novo.equipamento||'',instrucoes:novo.instrucoes,midia_url:null,midia_tipo:null})});
   exercicios.push({id:result.id,nome:novo.nome,grupo_id:grupo.id,grupo:grupo.nome,equipamento:novo.equipamento||''});
   cache.set(key,result.id);return result.id;
  }
  const semanaNova=Array.from({length:7},()=>({itens:[],circuitos:[],ordem:[]}));
  for(const d of data.dias)for(const b of d.blocos){
   if(b.tipo==='exercicio'){
    semanaNova[d.dia_semana].ordem.push({tipo:'exercicio',index:semanaNova[d.dia_semana].itens.length});
    semanaNova[d.dia_semana].itens.push({exercicio_id:await resolve(b),series:num(b.series,3,1,30),repeticoes:String(num(b.repeticoes,10,1,1000)),carga_kg:b.carga_kg==null?null:num(b.carga_kg,0,0,10000),carga_unidade:'kg',carga_placas:null,descanso_seg:num(b.descanso_seg,60,0,3600),observacoes:''});
   }else{
    const ids=[];for(const ref of b.exercicios)ids.push(await resolve(ref));
    semanaNova[d.dia_semana].ordem.push({tipo:'circuito',index:semanaNova[d.dia_semana].circuitos.length});
    semanaNova[d.dia_semana].circuitos.push({nome:String(b.nome||'Circuito').slice(0,160),voltas:num(b.voltas,3,1),tempo:num(b.tempo,45,1),descanso:num(b.descanso,15),entreVoltas:num(b.entreVoltas,90),apos:num(b.apos,90),exercicios:ids});
   }
  }
  for(let i=0;i<7;i++)semana[i]=semanaNova[i];
  diaAtivo=0;planoSalvoId=null;itens.splice(0,itens.length,...semana[0].itens);circuitos.splice(0,circuitos.length,...semana[0].circuitos);ordem=semana[0].ordem.map(o=>({...o}));
  $('diaMontador').value='0';$('nomePlano').value=String(data.nome||'Plano importado');$('descricaoPlano').value=String(data.descricao||'');
  render();$('modalImportarIA').close();
  status('JSON importado para a prévia semanal. Revise os dias e clique em Salvar plano para gravar o planejamento.');
 }catch(err){out.textContent='Importação não concluída: '+err.message;}
 finally{btn.disabled=false;}
};
(async()=>{
 try{
 const [u,g,e]=await Promise.all([json('/api/avn/usuarios'),json(API+'/grupos'),json(API+'/exercicios?busca=&grupo=')]);
 grupos=g;exercicios=e;
 const stored=localStorage.getItem('avn_treinos_usuario');
 usuarioId=String(u.find(x=>String(x.id)===stored)?.id||u[0]?.id||'');
 if(!usuarioId)status('Nenhum usuário do AVN disponível para salvar.',true);else await atualizarPlanosSalvos();estadoLimpo=snapshot();
 }catch(e){status('Erro ao carregar catálogo: '+e.message,true);}
})();
render();
})();
