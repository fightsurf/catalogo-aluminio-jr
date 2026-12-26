/* AVN Nutrição v1 — diário distinto da dieta planejada; dados por 100g. */
(()=>{'use strict';
const $=id=>document.getElementById(id);
const API='/avn/sistema/api/nutricao';
const PAGE=document.body.dataset.nutricaoPagina||'diario';
const CATALOG_TYPE=PAGE==='suplementos'?'suplemento':PAGE==='medicamentos'?'medicamento':'alimento';
const CATALOG_LABEL={alimento:'alimento',suplemento:'suplemento',medicamento:'medicamento'}[CATALOG_TYPE];
const IS_CATALOG_PAGE=['alimentos','suplementos','medicamentos'].includes(PAGE);
const has=id=>!!document.getElementById(id);
const MEALS={cafe:'Café da manhã',lanche_manha:'Lanche da manhã',almoco:'Almoço',lanche_tarde:'Lanche da tarde',jantar:'Jantar',ceia:'Ceia',outros:'Outros'};
const DAYS=['Segunda','Terça','Quarta','Quinta','Sexta','Sábado','Domingo'];
const MACROS=[['kcal','Energia','kcal'],['proteinas_g','Proteínas','g'],['carboidratos_g','Carboidratos','g'],['gorduras_g','Gorduras','g'],['fibras_g','Fibras','g']];
let MICRO=[]; // definição dinâmica via tabela avn_nutrientes
let iaSelecionado=null;
const state={usuarioId:'',alimentos:[],diario:[],dieta:[],medicamentosDieta:[],ordemPainel:{},perfis:[],metas:{},metasStatus:'carregando',data:'',tab:'diario',dias:0,loading:false,origemImportacao:null};
let diarioConsultaRevision=0,diarioGravacoes=0,diarioCarregadoPara='',diarioConsultaPendente=0;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(n,d=1)=>Number(n).toLocaleString('pt-BR',{maximumFractionDigits:d});
const localDate=()=>{const d=new Date(),a=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${a(d.getMonth()+1)}-${a(d.getDate())}`;};
const diaSemana=data=>(new Date(data+'T12:00:00').getDay()+6)%7;
const v=id=>$(id).value;
function show(msg,error=false){const el=$('alerta');el.hidden=false;el.textContent=msg;el.className='avn-alert'+(error?' error':'');clearTimeout(show.timer);show.timer=setTimeout(()=>el.hidden=true,6500);}
async function api(url,options={}){
 const r=await fetch(API+url,{credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},...options});
 if(r.redirected&&r.url.includes('/login'))throw Error('Sessão expirada. Entre novamente no sistema.');
 const json=await r.json().catch(()=>{throw Error('Resposta inválida do servidor. Confira sua sessão.');});
 if(!r.ok)throw Error(json.erro||'Não foi possível concluir.');return json;
}
const send=async(url,method,body)=>{
 const diario=url.startsWith('/diario/'),usuario=state.usuarioId,data=state.data;
 if(diario){diarioGravacoes++;++diarioConsultaRevision;}
 try{return await api(url,{method,body:body===undefined?undefined:JSON.stringify(body)});}
 finally{if(diario){diarioGravacoes--;if(usuario===state.usuarioId&&data===state.data)++diarioConsultaRevision;}}
};
function userGuard(){if(!state.usuarioId)throw Error('Cadastre e selecione um usuário no AVN.');}
function nInput(key,label,unit,value='',prefix='micro') {return `<label class="avn-field">${esc(label)} (${esc(unit)})<input type="number" min="0" max="1000000" step="any" id="${prefix}_${key}" value="${value==null?'':esc(value)}" placeholder="Sem dado"></label>`;}
function inputNutrientes(prefix,container,preserve=false){
 const previous={};
 if(!has(container))return;
 if(preserve)for(const input of $(container).querySelectorAll('input[data-nutriente]'))previous[input.dataset.nutriente]=input.value;
 const categories=['Vitaminas','Minerais','Outros'];
 $(container).innerHTML=categories.map(category=>{
  const fields=MICRO.filter(n=>n[3]===category);
  if(!fields.length)return '';
  const title={Vitaminas:'Vitaminas',Minerais:'Minerais',Outros:'Outros componentes'}[category];
  return `<h4 class="micro-category" data-categoria="${category}">${title}</h4>`+
    fields.map(([key,label,unit])=>`<label class="avn-field" data-categoria="${category}" data-search="${esc((label+' '+unit).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase())}">
    ${esc(label)} (${esc(unit)})<input data-nutriente="${esc(key)}" type="number" min="0" max="1000000" step="any" id="${prefix}_${esc(key)}" value="${esc(previous[key]??'')}" placeholder="Sem dado"></label>`).join('');
 }).join('');
}
function filtrarNutrientes(container,searchId){
 if(!has(container)||!has(searchId))return;
 const q=$(searchId).value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
 const fields=[...$(container).querySelectorAll('label[data-search]')];
 fields.forEach(el=>el.hidden=!!q&&!el.dataset.search.includes(q));
 for(const group of $(container).querySelectorAll('h4[data-categoria]')){
  group.hidden=!fields.some(f=>f.dataset.categoria===group.dataset.categoria&&!f.hidden);
 }
}
function inputs(){
 if(has('camposMacros'))$('camposMacros').innerHTML=MACROS.map(([k,l,u])=>nInput(k,l,u,'','alim')).join('');
 if(has('camposMetas'))$('camposMetas').innerHTML=MACROS.map(([k,l,u])=>nInput(k,l,u,'','meta')).join('');
 inputNutrientes('micro','camposMicros');inputNutrientes('metamicro','camposMicroMetas');
 for(const id of ['diarioRefeicao','dietaRefeicao','dietaMedicamentoRefeicao'])if(has(id)){
  $(id).innerHTML=Object.entries(MEALS).map(([k,l])=>`<option value="${k}">${l}</option>`).join('');$(id).value='almoco';
 }
}
async function loadNutrients(preserve=false){
 const r=await api('/nutrientes');
 MICRO=r.micros.map(x=>[x.codigo,x.nome,x.unidade,x.categoria]);
 if(preserve){inputNutrientes('micro','camposMicros',true);inputNutrientes('metamicro','camposMicroMetas',true);
  filtrarNutrientes('camposMicros','buscaMicroAlimento');filtrarNutrientes('camposMicroMetas','buscaMicroMetas');}
}
 /* Busca incremental de alimentos, mantendo o ID e o evento change do seletor original. */
 const buscasAlimento=new Map();
 const normalizarBuscaAlimento=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
 const nomeBuscaAlimento=f=>(f.tipo==='suplemento'?'Suplemento · ':f.tipo==='receita'?'Receita · ':'')+f.nome+(f.preparo?' · '+f.preparo:'')+(f.marca?' · '+f.marca:'');
 function configurarBuscaAlimento(id){
  const select=$(id);
  if(!select||select.tagName!=='SELECT')return;
  if(buscasAlimento.has(id)){buscasAlimento.get(id).sincronizar();return;}
  const label=select.closest('label');
  if(!label)return;
  const campo=document.createElement('input'),lista=document.createElement('div'),status=document.createElement('div');
  campo.type='text';campo.id=id+'Busca';campo.placeholder='Digite o nome do alimento…';campo.autocomplete='off';campo.required=true;
  campo.setAttribute('aria-describedby',id+'BuscaStatus');
  campo.style.fontSize='16px';
  lista.id=id+'Resultados';lista.setAttribute('role','group');lista.setAttribute('aria-label','Alimentos encontrados');
  Object.assign(lista.style,{maxHeight:'220px',overflowY:'auto',display:'grid',gap:'4px'});
  status.id=id+'BuscaStatus';status.setAttribute('role','status');status.className='muted';
  const painel=document.createElement('div');painel.hidden=true;painel.append(status,lista);
  label.append(campo);label.after(painel);
  select.hidden=true;select.style.display='none';select.required=false;label.htmlFor=campo.id;
  let revisao=0,timer,opcoes=[],usuario=state.usuarioId;
  const invalidar=()=>{clearTimeout(timer);++revisao;};
  const validar=()=>campo.setCustomValidity(select.value?'':'Escolha um alimento nos resultados.');
  const esconder=()=>{painel.hidden=true;lista.replaceChildren();opcoes=[];};
  const notificar=()=>select.dispatchEvent(new Event('change',{bubbles:true}));
  function sincronizar(){
   invalidar();usuario=state.usuarioId;
   campo.value=select.value?select.selectedOptions[0]?.textContent||'':'';
   validar();esconder();
  }
  function escolher(f){
   if(usuario!==state.usuarioId)return;
   invalidar();
   const chave=String(f.id);
   if(!state.alimentos.some(a=>String(a.id)===chave))state.alimentos.push(f);
   if(!Array.from(select.options).some(o=>o.value===chave))select.add(new Option(nomeBuscaAlimento(f),chave));
   select.value=chave;campo.value=nomeBuscaAlimento(f);
   validar();esconder();notificar();campo.focus();
  }
  function renderizar(itens,q,pendente=false,erro=false){
   const filtro=normalizarBuscaAlimento(q);
   const unicos=Array.from(new Map(itens.filter(f=>f.tipo!=='medicamento').map(f=>[String(f.id),f])).values());
   unicos.sort((a,b)=>Number(!normalizarBuscaAlimento(a.nome).startsWith(filtro))-Number(!normalizarBuscaAlimento(b.nome).startsWith(filtro))||String(a.nome).localeCompare(String(b.nome),'pt-BR'));
   opcoes=unicos.slice(0,40);lista.replaceChildren();
   for(const f of opcoes){
    const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=nomeBuscaAlimento(f);
    Object.assign(b.style,{textAlign:'left',whiteSpace:'normal',width:'100%'});
    b.addEventListener('click',()=>escolher(f));lista.append(b);
   }
   status.textContent=pendente?'Buscando alimentos…':erro?'Não foi possível consultar todo o cadastro. Digite novamente para tentar.':unicos.length>40?'Mostrando 40 resultados. Digite mais letras para refinar.':unicos.length?unicos.length+' alimento(s) encontrado(s).':'Nenhum alimento encontrado.';
   painel.hidden=false;
  }
  function pesquisar(){
   invalidar();const atual=revisao,uid=usuario,q=campo.value.trim(),chave=normalizarBuscaAlimento(q);
   select.value='';validar();notificar();
   if(!chave||!uid||uid!==state.usuarioId){esconder();return;}
   const local=state.alimentos.filter(f=>f.tipo!=='medicamento'&&normalizarBuscaAlimento(nomeBuscaAlimento(f)).includes(chave));
   renderizar(local,q,true);
   timer=setTimeout(async()=>{
    try{
     const remotos=await api('/alimentos?usuarioId='+encodeURIComponent(uid)+'&busca='+encodeURIComponent(q));
     if(atual!==revisao||uid!==state.usuarioId)return;
     renderizar(local.concat(remotos),q);
    }catch(e){if(atual===revisao&&uid===state.usuarioId)renderizar(local,q,false,true);}
   },180);
  }
  campo.addEventListener('input',pesquisar);
  campo.addEventListener('keydown',e=>{
   if(e.key==='ArrowDown'&&opcoes.length){e.preventDefault();lista.firstElementChild?.focus();}
   if(e.key==='Enter'&&!select.value){e.preventDefault();if(opcoes.length===1)escolher(opcoes[0]);else if(opcoes.length)lista.firstElementChild?.focus();else campo.reportValidity();}
  });
  lista.addEventListener('keydown',e=>{
   if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault();const proximo=e.key==='ArrowDown'?e.target.nextElementSibling:e.target.previousElementSibling;
    if(proximo)proximo.focus();else campo.focus();
   }
  });
  function limpar(focar=false){select.value='';sincronizar();notificar();if(focar)campo.focus();}
  buscasAlimento.set(id,{sincronizar,limpar});
  sincronizar();
 }
 function limparBuscaAlimento(id,focar=false){buscasAlimento.get(id)?.limpar(focar);}
 // A cada inclusão, invalida a busca anterior e limpa a porção sem alterar a refeição.
 function limparCamposInclusaoAlimento(id,gramasId){
  $(gramasId).value='';
  if(buscasAlimento.has(id)){limparBuscaAlimento(id,true);return;}
  const seletor=$(id);seletor.value='';
  seletor.dispatchEvent(new Event('change',{bubbles:true}));seletor.focus();
 }
function selectFoods(){const opt=state.alimentos.filter(f=>f.tipo!=='medicamento').map(f=>`<option value="${f.id}">${f.tipo==='suplemento'?'Suplemento · ':f.tipo==='receita'?'Receita · ':''}${esc(f.nome)}${f.preparo?' · '+esc(f.preparo):''}${f.marca?' · '+esc(f.marca):''}</option>`).join('');
 for(const id of ['diarioAlimento','dietaAlimento']){if(!has(id))continue;const e=$(id),prev=e.value;e.innerHTML='<option value="">Selecione um alimento</option>'+opt;if(state.alimentos.some(f=>f.tipo!=='medicamento'&&String(f.id)===prev))e.value=prev;if(PAGE==='diario'||PAGE==='dieta')configurarBuscaAlimento(id);}
 if(has('dietaMedicamento')){
  const e=$('dietaMedicamento'),prev=e.value,options=state.alimentos.filter(f=>f.tipo==='medicamento');
  e.innerHTML='<option value="">Selecione um medicamento cadastrado</option>'+
   options.map(f=>'<option value="'+esc(f.id)+'">'+esc(f.nome)+(f.preparo?' · '+esc(f.preparo):'')+(f.marca?' · '+esc(f.marca):'')+'</option>').join('');
  if(options.some(f=>String(f.id)===prev))e.value=prev;
 }
 atualizarBotaoPesoReceitaDiario();
 atualizarPesoReceitaInclusao();
}

/* Diário: usar o rendimento final da receita selecionada, sem registrar consumo. */
let pesoReceitaDiarioRevision=0;
function receitaSelecionadaDiario(){
 const id=$('diarioAlimento')?.value;
 return id?state.alimentos.find(f=>f.tipo==='receita'&&String(f.id)===id):null;
}
function atualizarBotaoPesoReceitaDiario(){
 const botao=$('diarioPesoReceita');
 if(!botao)return;
 ++pesoReceitaDiarioRevision;
 const receita=receitaSelecionadaDiario();
 botao.hidden=!receita;
 botao.disabled=!receita;
 const status=$('statusPesoReceitaDiario');
 status.hidden=true;status.textContent='';
}
async function preencherPesoReceitaDiario(){
 const botao=$('diarioPesoReceita'),campo=$('diarioGramas'),status=$('statusPesoReceitaDiario');
 const receita=receitaSelecionadaDiario();
 if(!receita||!state.usuarioId||botao.disabled)return;
 const usuario=state.usuarioId,alimentoId=String(receita.id),revision=++pesoReceitaDiarioRevision;
 const atual=()=>revision===pesoReceitaDiarioRevision&&usuario===state.usuarioId&&
  $('modalAdicionarDiario').open&&String(receitaSelecionadaDiario()?.id)===alimentoId;
 botao.disabled=true;
 status.hidden=false;status.textContent='Consultando peso final da receita…';
 try{
  const receitas=await api('/receitas?usuarioId='+encodeURIComponent(usuario));
  if(!atual())return;
  const registro=Array.isArray(receitas)?receitas.find(r=>String(r.alimento_id)===alimentoId):null;
  const peso=Number(registro?.rendimento_g);
  if(!Number.isFinite(peso)||peso<Number(campo.min)||peso>Number(campo.max))
   throw Error('Peso final da receita indisponível ou fora dos limites do diário (0,1 a 10.000 g).');
  campo.value=String(peso);
  status.hidden=true;status.textContent='';
 }catch(e){
  if(atual()){status.hidden=false;status.textContent=e.message||'Não foi possível consultar o peso da receita.';}
 }finally{if(atual())botao.disabled=false;}
}
function configurarPesoReceitaDiario(){
 const botao=$('diarioPesoReceita');
 if(!botao)return;
 $('diarioAlimento').addEventListener('change',atualizarBotaoPesoReceitaDiario);
 $('modalAdicionarDiario').addEventListener('close',atualizarBotaoPesoReceitaDiario);
 $('diarioGramas').addEventListener('input',()=>{
  // Uma pesagem digitada durante a consulta tem prioridade.
  if(botao.disabled&&!botao.hidden)atualizarBotaoPesoReceitaDiario();
 });
 botao.addEventListener('click',preencherPesoReceitaDiario);
 atualizarBotaoPesoReceitaDiario();
}
/* Dieta programada: o mesmo atalho do diário, sem salvar nem registrar consumo. */
let atualizarPesoReceitaInclusao=()=>{};
function configurarPesoReceitaDieta(form,seletor,campo,botao,status,ativo){
 let revisao=0;
 const receitaSelecionada=()=>state.alimentos.find(f=>f.tipo==='receita'&&String(f.id)===seletor.value);
 function atualizar(){
  ++revisao;
  const receita=receitaSelecionada();
  botao.hidden=!receita;botao.disabled=!receita;
  status.hidden=true;status.textContent='';
 }
 seletor.addEventListener('change',atualizar);
 campo.addEventListener('input',()=>{
  // Uma quantidade digitada durante a consulta tem prioridade.
  if(botao.disabled&&!botao.hidden)atualizar();
 });
 botao.addEventListener('click',async()=>{
  const receita=receitaSelecionada();
  if(!receita||!state.usuarioId||botao.disabled||!ativo())return;
  const usuario=state.usuarioId,alimentoId=String(receita.id),revision=++revisao;
  const atual=()=>revision===revisao&&usuario===state.usuarioId&&form.isConnected&&ativo()&&
   String(receitaSelecionada()?.id)===alimentoId;
  botao.disabled=true;
  status.hidden=false;status.textContent='Consultando peso final da receita…';
  try{
   const receitas=await api('/receitas?usuarioId='+encodeURIComponent(usuario));
   if(!atual())return;
   const registro=Array.isArray(receitas)?receitas.find(r=>String(r.alimento_id)===alimentoId):null;
   const peso=Number(registro?.rendimento_g);
   if(!Number.isFinite(peso)||peso<Number(campo.min)||peso>Number(campo.max))
    throw Error('Peso final da receita indisponível ou fora dos limites da dieta (0,1 a 10.000 g).');
   campo.value=String(peso);
   status.hidden=true;status.textContent='';
  }catch(e){if(atual()){status.hidden=false;status.textContent=e.message||'Não foi possível consultar o peso da receita.';}}
  finally{if(atual())botao.disabled=false;}
 });
 atualizar();
 return atualizar;
}
function configurarPesoReceitaInclusaoDieta(){
 atualizarPesoReceitaInclusao=configurarPesoReceitaDieta($('formDieta'),$('dietaAlimento'),$('dietaGramas'),
  $('dietaPesoReceita'),$('statusPesoReceitaDieta'),()=>$('modalAdicionarDieta').open||$('modalAdicionarRefeicaoDieta').open);
 for(const id of ['modalAdicionarDieta','modalAdicionarRefeicaoDieta'])
  $(id).addEventListener('close',atualizarPesoReceitaInclusao);
}
function composition(a){return {kcal:a.kcal_100g,proteinas_g:a.proteinas_g_100g,carboidratos_g:a.carboidratos_g_100g,gorduras_g:a.gorduras_g_100g,fibras_g:a.fibras_g_100g,micros:a.micronutrientes_100g||{}};}
function numeroNutricional(valor){
 if(valor==null||!['number','string'].includes(typeof valor)||typeof valor==='string'&&!valor.trim())return null;
 const n=Number(valor);return Number.isFinite(n)&&n>=0?n:null;
}
function aggregateFonte(items){
 const total={},miss={};for(const [key] of [...MACROS,...MICRO]){total[key]=0;miss[key]=0;}
 for(const item of items){const data=item.composicao_100g||composition(item),grams=numeroNutricional(item.quantidade_g);
  for(const [key] of [...MACROS,...MICRO]){
   const macro=MACROS.some(([codigo])=>codigo===key),val=numeroNutricional(macro?data[key]:data.micros?.[key]);
   if(grams===null||grams<=0||val===null){miss[key]++;continue;}
   const parcela=val*grams/100;
   if(!Number.isFinite(parcela)){miss[key]++;continue;}
   total[key]+=parcela;
  }
 }
 return {total,miss,count:items.length};
}
// Energia padronizada para controle de metas; a energia da fonte permanece intacta.
function aggregate(items){
 const a=aggregateFonte(items), keys=['proteinas_g','carboidratos_g','gorduras_g'];
 a.total.kcal=0;a.miss.kcal=0;
 for(const item of items){const x=aggregateFonte([item]);if(keys.some(k=>x.miss[k])){a.miss.kcal++;continue;}a.total.kcal+=4*x.total.proteinas_g+4*x.total.carboidratos_g+9*x.total.gorduras_g;}
 return a;
}
function conferirEnergia(itens){
 const calcular=items=>{
  const a=aggregateFonte(items),completos=['proteinas_g','carboidratos_g','gorduras_g'].every(k=>a.miss[k]===0);
  const energia=a.miss.kcal?null:a.total.kcal;
  const estimativa=completos?4*a.total.proteinas_g+4*a.total.carboidratos_g+9*a.total.gorduras_g:null;
  return {energia,estimativa,diferenca:energia===null||estimativa===null?null:estimativa-energia,parcial:a.miss.kcal>0,conhecido:a.total.kcal};
 };
 return {...calcular(itens),itens:itens.map(item=>({item,...calcular([item])}))};
}
function renderConferenciaEnergia(){
 if(!has('conferenciaEnergiaConteudo'))return;
 const resultado=conferirEnergia(state.diario),ausentes=state.diario.filter(i=>aggregateFonte([i]).miss.kcal>0).length;
 const sinal=n=>(n>0?'+':'')+fmt(n,2)+' kcal';
 $('conferenciaEnergiaResumo').textContent='Conferência das calorias'+(!state.diario.length?'':resultado.diferenca===null?' · dados incompletos':' · diferença '+sinal(resultado.diferenca));
 if(!state.diario.length){$('conferenciaEnergiaConteudo').innerHTML='<p>Nenhum alimento registrado nesta data.</p>';return;}
 const valor=n=>n===null?'Sem dados completos':fmt(n,2)+' kcal';
 const origens={ia_pesquisa:'Estimativa por IA · revisar',receita:'Receita · conferir ingredientes e rendimento',usda_fdc:'USDA informada no cadastro',taco:'TACO informada no cadastro',manual:'Cadastro manual · conferir rótulo'};
 const estimados=state.diario.filter(i=>i.fonte_cadastro==='ia_pesquisa').length;
 const linhas=resultado.itens.slice().sort((a,b)=>Math.abs(b.diferenca??0)-Math.abs(a.diferenca??0)).map(r=>{
  const i=r.item,tipo=i.tipo_cadastro||'alimento';
  const pagina=tipo==='receita'?'receitas':tipo==='suplemento'?'suplementos':'alimentos';
  const link='/avn/sistema/nutricao/'+pagina+'?usuario_id='+encodeURIComponent(state.usuarioId)+(tipo==='receita'?'':'&editar='+encodeURIComponent(i.alimento_id));
  return '<tr><th scope="row">'+esc(i.alimento_nome)+'<small>'+fmt(i.quantidade_g,3)+' g</small></th><td>'+valor(r.energia)+'</td><td>'+valor(r.estimativa)+'</td><td>'+(r.diferenca===null?'—':sinal(r.diferenca))+'</td><td>'+esc(origens[i.fonte_cadastro]||'Origem não informada')+'<small><a href="'+esc(link)+'">Revisar cadastro</a></small></td></tr>';
 }).join('');
 $('conferenciaEnergiaConteudo').innerHTML=
  '<p><strong>Energia cadastrada nos alimentos: '+(resultado.parcial?fmt(resultado.conhecido,2)+' kcal conhecidas (parcial)':valor(resultado.energia))+'</strong><br>Energia usada no controle de metas (4/4/9): '+valor(resultado.estimativa)+'.</p>'+
  '<p>O controle de metas usa 4 × proteínas + 4 × carboidratos + 9 × gorduras. A energia cadastrada é preservada para conferência; fibras e fatores específicos podem explicar diferenças.</p>'+
  (ausentes?'<p class="avn-energia-atencao">Faltam calorias em '+ausentes+' registro(s). A conferência da energia cadastrada fica incompleta.</p>':'')+
  (estimados?'<p class="avn-energia-atencao">'+estimados+' registro(s) usam alimentos cadastrados por IA. Confira os valores com o rótulo ou uma tabela identificada; a soma correta não confirma a qualidade do cadastro.</p>':'')+
  '<div class="avn-energia-tabela" role="region" aria-label="Conferência por alimento" tabindex="0"><table><thead><tr><th>Alimento consumido</th><th>Energia cadastrada</th><th>Estimativa 4/4/9</th><th>Estimativa − cadastrada</th><th>Origem no cadastro atual</th></tr></thead><tbody>'+linhas+'</tbody></table></div>'+
  '<p class="muted">As contas usam a composição salva no consumo e são arredondadas apenas para exibição. A origem acima é a informada no cadastro atual, não uma verificação da fonte nem uma atualização do histórico.</p>';
}
function stat(total,missing,key,label,unit,goal){
 const unknown=missing[key]>0;const present=total.count>0&&missing[key]===total.count;
 const amount=present?'Sem dado':fmt(total[key],key==='kcal'?0:1)+' '+unit;
 const value=goal==null?null:Number(goal);const ratio=!unknown&&value&&value>0?total[key]/value:null;
 return `<div class="stat"><small>${label}</small><strong>${amount}${unknown&&!present?'*':''}</strong><small>${value==null?'Meta não definida':`Meta: ${fmt(value)} ${unit}`}${unknown?' · dados incompletos':''}</small>${ratio!==null?`<div class="progress"><span style="width:${Math.min(100,ratio*100).toFixed(1)}%"></span></div>`:''}</div>`;
}

function statusDasMetas(){return state.metasStatus==='carregando'?'Carregando metas…':state.metasStatus==='erro'?'Falha ao carregar':'Não definida';}
function resumoMetaDupla(itens,descricao){
 const a=aggregate(itens);
 return MACROS.slice(0,4).map(([key,label,unit])=>{
  const goal=state.metas[key],valid=state.metasStatus==='pronto'&&goal!==null&&goal!==undefined&&goal!==''&&Number.isFinite(Number(goal));
  const sem=a.count>0&&a.miss[key]===a.count;
  const excedeu=valid&&!sem&&a.total[key]>Number(goal);
  const alerta=excedeu?'<span class="avn-meta-aviso" role="img" aria-label="Meta ultrapassada" title="Meta ultrapassada"> ⚠️</span>':'';
  // Um subtotal incompleto não permite dizer quanto ainda pode ser consumido.
  const precisao=key==='kcal'?0:1;
  const diferenca=valid&&a.miss[key]===0?Math.round((Number(goal)-a.total[key])*Math.pow(10,precisao))/Math.pow(10,precisao):null;
  const mensagemSaldo=diferenca===null?'':diferenca>0?'faltam '+fmt(diferenca,precisao)+' '+unit:
    diferenca<0?'excedeu '+fmt(-diferenca,precisao)+' '+unit:'meta atingida';
  const saldo=mensagemSaldo?'<small class="avn-dieta-saldo"> ('+mensagemSaldo+(a.miss[key]?' · parcial':'')+')</small>':'';
  return '<div class="avn-dieta-macro-coluna"><div class="stat avn-dieta-meta'+(excedeu?' avn-meta-excedida':'')+'">'+
   '<small class="avn-dieta-card-titulo">Minha meta · '+esc(label)+'</small><strong>'+
   (valid?fmt(Number(goal),key==='kcal'?0:1)+' '+unit:statusDasMetas())+alerta+'</strong></div>'+
   '<div class="stat avn-dieta-planejado'+(excedeu?' avn-meta-excedida':'')+'"><small class="avn-dieta-card-titulo">'+esc(descricao)+' · '+esc(label)+'</small><strong>'+
   '<a href="#" class="avn-dieta-ranking-link" data-ranking-diario="'+esc(key)+'" aria-label="Classificar alimentos consumidos por '+esc(label.toLowerCase())+'">'+
    (sem?'Sem dado':fmt(a.total[key],key==='kcal'?0:1)+' '+unit+(a.miss[key]?' · parcial':''))+'</a>'+saldo+alerta+'</strong>'+
   (key==='kcal'?'<small class="avn-dieta-card-nota">Energia estimada pelos macros (4/4/9).</small>':'')+
   (a.miss[key]?'<small class="avn-dieta-card-nota">Dados incompletos. Saldo indisponível.</small>':'')+'</div></div>';
 }).join('');
}
function atualizarResumoDiario(){
 if(has('resumoDiario'))$('resumoDiario').innerHTML=state.diarioStatus==='carregando'
  ?'<p class="muted">Conferindo consumo salvo…</p>':state.diarioStatus==='erro'
  ?'<p class="avn-energia-atencao">Não foi possível confirmar o consumo. Use Atualizar totais antes de ajustar a alimentação.</p>'
  :resumoMetaDupla(state.diario,'Total consumido');
 if(has('conferenciaEnergia'))$('conferenciaEnergia').hidden=['carregando','erro'].includes(state.diarioStatus);
 renderConferenciaEnergia();
}
function renderDaily(){
 if(!has('resumoDiario'))return;
 atualizarResumoDiario();
 const groups=Object.keys(MEALS).map(key=>[key,state.diario.filter(i=>i.refeicao===key)]);
 $('listaDiario').innerHTML=groups.length?groups.map(([key,items])=>{
  const sub=aggregate(items);
  return '<section class="avn-dieta-refeicao'+(!items.length?' avn-diario-refeicao-vazia':'')+'"><div class="avn-dieta-refeicao-cabecalho">'+
   '<h4><a href="#" data-macro-meal="'+esc(key)+'" data-macro-source="diario">'+esc(MEALS[key])+' <span class="avn-dieta-emoji">'+emojiRefeicao(key)+'</span></a></h4><span>'+
   items.length+' alimento(s)</span></div><div class="avn-perfil-acoes">'+
   '<button type="button" data-diario-adicionar="'+esc(key)+'">+ Adicionar alimento</button>'+
   '<button type="button" data-diario-adicionar-ia="'+esc(key)+'">Adicionar alimentos com IA</button>'+
   '<button type="button" data-diario-repetir="'+esc(key)+'"'+(!items.length?' disabled':'')+'>Copiar para</button>'+ 
   '<button type="button" data-diario-copiar-de="'+esc(key)+'">Copiar de</button></div>'+
   '<div class="avn-dieta-refeicao-itens">'+items.map(i=>
    '<div class="list-row avn-dieta-linha" data-diario-item="'+esc(i.id)+'"><div><span class="name">'+esc(i.alimento_nome)+' <span class="avn-dieta-emoji">'+emojiAlimento(i.alimento_nome)+'</span></span><button type="button" class="avn-mudar-refeicao-link" data-mudar-refeicao="'+esc(i.id)+'" aria-label="Mudar refeição de '+esc(i.alimento_nome)+'">Mudar refeição</button>'+
    '<div class="avn-dieta-pesagem"><small data-peso-diario>'+fmt(i.quantidade_g)+' g consumidos'+(i.plano_item_id?' · da dieta':'')+'</small>'+
     '<button type="button" data-ajustar-peso-diario="'+esc(i.id)+'" data-variacao-peso="-5" aria-label="Diminuir 5 gramas de '+esc(i.alimento_nome)+'" title="Diminuir 5 g"'+(ajustandoPesoDiario.has(String(i.id))||Number(i.quantidade_g)<=5?' disabled':'')+'>−</button>'+
     '<button type="button" data-ajustar-peso-diario="'+esc(i.id)+'" data-variacao-peso="5" aria-label="Aumentar 5 gramas de '+esc(i.alimento_nome)+'" title="Aumentar 5 g"'+(ajustandoPesoDiario.has(String(i.id))||Number(i.quantidade_g)+5>10000?' disabled':'')+'>+</button></div>'+
    resumoMacrosProgramados(aggregate([i]),'Macronutrientes de '+i.alimento_nome)+'</div>'+
    '<div class="avn-dieta-acoes"><button type="button" class="secondary" data-edit-consumo="'+esc(i.id)+'">Editar</button>'+
    '<button type="button" class="delete" data-consumo="'+esc(i.id)+'">Excluir</button></div></div>').join('')+
   '</div>'+(items.length?'<div class="avn-dieta-totais-refeicao">'+resumoMacrosProgramados(sub,'Total de '+MEALS[key])+'</div>':'')+'</section>';
 }).join(''):'<p class="muted">Nenhum alimento registrado nesta data.</p>';
 $('listaDiario').querySelectorAll('[data-consumo]').forEach(btn=>btn.onclick=async()=>{
  if(!confirm('Excluir este alimento do diário?'))return;
  try{await send('/diario/'+state.usuarioId+'/'+btn.dataset.consumo,'DELETE');await loadDaily();show('Registro excluído.');}
  catch(e){show(e.message,true);}
 });
}


const ajustandoPesoDiario=new Set();
async function ajustarPesoDiario(botao){
 const id=botao.dataset.ajustarPesoDiario;
 if(ajustandoPesoDiario.has(id))return;
 const item=state.diario.find(i=>String(i.id)===id);
 if(!item)return;
 const passo=Number(botao.dataset.variacaoPeso);
 if(passo!==5&&passo!==-5)return;
 const novoPeso=Math.round((Number(item.quantidade_g)+passo)*1000)/1000;
 if(!Number.isFinite(novoPeso)||novoPeso<=0||novoPeso>10000)return;
 const usuario=state.usuarioId,data=state.data;
 if(!usuario||!data)return;
 const controles=()=>[...document.querySelectorAll('[data-ajustar-peso-diario]')].filter(b=>b.dataset.ajustarPesoDiario===id);
 ajustandoPesoDiario.add(id);
 controles().forEach(b=>b.disabled=true);
 try{
  // Modifica o consumo real sem alterar a composição histórica nem o plano.
  const salvo=await send('/diario/'+encodeURIComponent(usuario)+'/'+encodeURIComponent(id),'PUT',{quantidade_g:novoPeso});
  if(usuario!==state.usuarioId||data!==state.data)return;
  const atual=state.diario.find(i=>String(i.id)===id);
  if(!atual)return;
  atual.quantidade_g=Number(salvo.quantidade_g);
  registrarAtualizacaoDiario();
  const linha=[...$('listaDiario').querySelectorAll('[data-diario-item]')].find(el=>el.dataset.diarioItem===id);
  const pesoAtual=linha?.querySelector('[data-peso-diario]');
  if(pesoAtual)pesoAtual.textContent=fmt(atual.quantidade_g)+' g consumidos'+(atual.plano_item_id?' · da dieta':'');
  const macrosAlimento=linha?.querySelector('.avn-dieta-macros-inline');
  if(macrosAlimento)macrosAlimento.outerHTML=resumoMacrosProgramados(aggregate([atual]),'Macronutrientes de '+atual.alimento_nome);
  const macrosRefeicao=linha?.closest('.avn-dieta-refeicao')?.querySelector('.avn-dieta-totais-refeicao .avn-dieta-macros-inline');
  if(macrosRefeicao){
   const itens=state.diario.filter(i=>i.refeicao===atual.refeicao);
   macrosRefeicao.outerHTML=resumoMacrosProgramados(aggregate(itens),'Total de '+MEALS[atual.refeicao]);
  }
  atualizarResumoDiario();
  if($('modalRankingDiario')?.open){
   const area=$('conteudoRankingDiario'),scroll=area.scrollTop;
   const foco=!!botao.closest('#modalRankingDiario'),variacao=botao.dataset.variacaoPeso;
   renderRankingDiario();
   area.scrollTop=scroll;
   if(foco)[...area.querySelectorAll('[data-ajustar-peso-diario]')].find(b=>b.dataset.ajustarPesoDiario===id&&b.dataset.variacaoPeso===variacao)?.focus({preventScroll:true});
  }
 }catch(error){show(error.message,true);}
 finally{
  ajustandoPesoDiario.delete(id);
  const atual=state.diario.find(i=>String(i.id)===id),peso=Number(atual?.quantidade_g||0);
  controles().forEach(b=>b.disabled=!atual||(b.dataset.variacaoPeso==='-5'?peso<=5:peso+5>10000));
 }
}

// Emojis calculados no navegador, em tempo de execução, sem IA ou cadastro manual.
// A normalização ignora acentos, maiúsculas, sinais e variações de escrita.
function emojiAlimento(nome){
 const texto=String(nome||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
 const regras=[
  [/\b(tangerina|mexerica|bergamota|laranja)\b/,'🍊'],
  [/\b(maca)\b/,'🍎'],[/\b(banana)\b/,'🍌'],[/\b(morango)\b/,'🍓'],
  [/\b(uva|passas)\b/,'🍇'],[/\b(melancia)\b/,'🍉'],[/\b(abacaxi)\b/,'🍍'],
  [/\b(manga)\b/,'🥭'],[/\b(pera)\b/,'🍐'],[/\b(pessego)\b/,'🍑'],
  [/\b(limao)\b/,'🍋'],[/\b(coco)\b/,'🥥'],[/\b(abacate)\b/,'🥑'],
  [/\b(castanha|noz|nozes|amendoim|amendoas|pistache)\b/,'🌰'],
  [/\b(arroz|risoto)\b/,'🍚'],[/\b(feijao|lentilha|grao de bico|ervilha)\b/,'🫘'],
  [/\b(ovo|ovos|omelete)\b/,'🥚'],[/\b(frango|galinha|peru)\b/,'🍗'],
  [/\b(salmao|atum|sardinha|tilapia|peixe)\b/,'🐟'],[/\b(cam[ar]ao|camar[aã]o)\b/,'🦐'],
  [/\b(carne|bife|patinho|acem|alcatra|picanha)\b/,'🥩'],
  [/\b(tapioca|pao|torrada|cuscuz)\b/,'🍞'],[/\b(aveia|granola|cereal)\b/,'🥣'],
  [/\b(macaxeira|mandioca|aipim|batata|inhame)\b/,'🥔'],[/\b(cenoura)\b/,'🥕'],
  [/\b(brocolis|couve flor|repolho)\b/,'🥦'],[/\b(tomate)\b/,'🍅'],
  [/\b(milho|pipoca)\b/,'🌽'],[/\b(alface|couve|espinafre|rucula|salada)\b/,'🥬'],
  [/\b(abobrinha|pepino)\b/,'🥒'],[/\b(queijo|requeijao|ricota)\b/,'🧀'],
  [/\b(leite|iogurte|whey)\b/,'🥛'],[/\b(cafe|cappuccino)\b/,'☕'],
  [/\b(chocolate|cacau|brigadeiro)\b/,'🍫'],[/\b(bolo|torta)\b/,'🍰'],
  [/\b(agua)\b/,'💧'],[/\b(suco|vitamina)\b/,'🧃'],[/\b(azeite|oleo|manteiga)\b/,'🧈']
 ];
 return (regras.find(([exp])=>exp.test(texto))||[null,'🍽️'])[1];
}
function emojiRefeicao(chave){
 return {cafe:'☀️',lanche_manha:'🍏',almoco:'🍽️',lanche_tarde:'🥪',jantar:'🌙',ceia:'🌜',outros:'🍴'}[chave]||'🍽️';
}
function resumoMacrosProgramados(dados,descricao){
  const macros=[
   ['kcal','Calorias','kcal',0,'calorias'],
   ['proteinas_g','Proteínas','g',1,'proteinas'],
   ['carboidratos_g','Carboidratos','g',1,'carboidratos'],
   ['gorduras_g','Gorduras','g',1,'gorduras'],
   ['fibras_g','Fibras','g',1,'fibras']
  ];
  return '<div class="avn-dieta-macros-inline" aria-label="'+esc(descricao)+'">'+macros.map(([key,nome,unidade,casas,cor])=>{
   const semDado=dados.count>0&&dados.miss[key]===dados.count;
   const parcial=dados.miss[key]>0&&!semDado;
   const valor=semDado?'Sem dado':fmt(dados.total[key],casas)+' '+unidade+(parcial?'*':'');
   return '<span class="avn-nutriente avn-nutriente-'+cor+'"><b>'+nome+':</b> '+valor+'</span>';
  }).join('')+'</div>';
 }
 function resumoMacrosDoAlimento(item,peso){
  const quantidade=Number(peso);
  if(peso===''||!Number.isFinite(quantidade)||quantidade<0.1||quantidade>10000)return '<small class="avn-refeicao-peso-invalido">Informe uma quantidade válida para calcular os nutrientes.</small>';
  return resumoMacrosProgramados(aggregate([{...item,quantidade_g:quantidade}]),'Macronutrientes de '+item.alimento_nome);
 }
 let ajustandoPesoDieta=new Set();
async function ajustarPesoDieta(botao){
 const id=botao.dataset.ajustarPesoDieta;
 if(ajustandoPesoDieta.has(id))return;
 const item=state.dieta.find(i=>String(i.id)===id);
 if(!item)return;
 const passo=Number(botao.dataset.variacaoPeso);
 if(passo!==5&&passo!==-5)return;
 const peso=Math.round((Number(item.quantidade_g)+passo)*100)/100;
 if(!Number.isFinite(peso)||peso<=0||peso>10000)return;
 const usuario=state.usuarioId;
 if(!usuario)return;
 const linha=[...$('listaDieta').querySelectorAll('[data-dieta-item]')].find(el=>el.dataset.dietaItem===id);
 const controles=()=>[...document.querySelectorAll('[data-ajustar-peso-dieta]')].filter(b=>b.dataset.ajustarPesoDieta===id);
 ajustandoPesoDieta.add(id);
 controles().forEach(b=>b.disabled=true);
 try{
  await send('/dieta/'+encodeURIComponent(usuario)+'/itens/'+encodeURIComponent(id),'PUT',{
   alimento_id:item.alimento_id,refeicao:item.refeicao,quantidade_g:peso
  });
  if(usuario!==state.usuarioId)return;
  item.quantidade_g=peso;
  const pesoAtual=linha?.querySelector('[data-peso-dieta]');
  if(pesoAtual)pesoAtual.textContent=fmt(peso)+' g programados';
  const macrosAlimento=linha?.querySelector('.avn-dieta-macros-inline');
  if(macrosAlimento)macrosAlimento.outerHTML=resumoMacrosProgramados(aggregate([item]),'Macronutrientes de '+item.alimento_nome);
  const painel=linha?.closest('.avn-dieta-refeicao');
  const macrosRefeicao=painel?.querySelector('.avn-dieta-totais-refeicao .avn-dieta-macros-inline');
  if(macrosRefeicao){
   const itens=state.dieta.filter(i=>i.refeicao===item.refeicao);
   macrosRefeicao.outerHTML=resumoMacrosProgramados(aggregate(itens),'Total de macronutrientes de '+MEALS[item.refeicao]);
  }
  atualizarResumoDieta();
  if($('modalRankingDieta')?.open){
   const area=$('conteudoRankingDieta'), scroll=area.scrollTop;
   const foco=!!botao.closest('#modalRankingDieta'), variacao=botao.dataset.variacaoPeso;
   renderRankingDieta();
   area.scrollTop=scroll;
   if(foco)[...area.querySelectorAll('[data-ajustar-peso-dieta]')].find(b=>b.dataset.ajustarPesoDieta===id&&b.dataset.variacaoPeso===variacao)?.focus({preventScroll:true});
  }
 }catch(error){show(error.message,true);}
 finally{
  ajustandoPesoDieta.delete(id);
  const atual=state.dieta.find(i=>String(i.id)===id);
  const gramas=Number(atual?.quantidade_g||0);
  controles().forEach(b=>b.disabled=b.dataset.variacaoPeso==='-5'?gramas<=5:gramas+5>10000);
 }
}

let ordenandoPainelDieta=false;
async function moverItemPainelDieta(botao){
 if(ordenandoPainelDieta)return;
 try{userGuard();}catch(e){show(e.message,true);return;}
 const tipo=botao.hasAttribute('data-mover-medicamento')?'medicamento':'alimento';
 const itemId=tipo==='medicamento'?botao.dataset.moverMedicamento:botao.dataset.moverDieta;
 const refeicao=botao.closest('[data-refeicao-painel]')?.dataset.refeicaoPainel;
 if(!MEALS[refeicao]||!itemId)return;
 ordenandoPainelDieta=true;
 const seletor='[data-mover-dieta],[data-mover-medicamento]';
 const botoes=[...$('listaDieta').querySelectorAll(seletor)];
 botoes.forEach(b=>b.disabled=true);
 try{
  await send('/dieta/'+encodeURIComponent(state.usuarioId)+'/ordem-painel','PUT',{
   refeicao,tipo,item_id:itemId,direcao:botao.dataset.direcao
  });
  await loadDiet();
  const destino=[...$('listaDieta').querySelectorAll(seletor)].find(b=>
   b.dataset.direcao===botao.dataset.direcao &&
   (tipo==='medicamento'?b.dataset.moverMedicamento:b.dataset.moverDieta)===itemId);
  if(destino&&!destino.disabled)destino.focus();
  show('Posição salva na dieta programada.');
 }catch(e){
  show(e.message,true);
  try{await loadDiet();}catch(_){botoes.forEach(b=>b.disabled=b.dataset.extremo==='true');}
 }finally{ordenandoPainelDieta=false;}
}
function itensOrdenadosPainel(refeicao,itens,meds){
 const todos=[...itens.map(item=>({tipo:'alimento',item,chave:'a:'+item.id})),
   ...meds.map(item=>({tipo:'medicamento',item,chave:'m:'+item.id}))];
 const perfil=state.perfis.find(p=>p.refeicao===refeicao&&p.ativo);
 const sequencia=perfil?state.ordemPainel[String(perfil.id)]:null;
 if(!Array.isArray(sequencia))return todos;
 const porChave=new Map(todos.map(v=>[v.chave,v]));
 const emOrdem=[];
 for(const chave of sequencia){
  if(porChave.has(chave)){emOrdem.push(porChave.get(chave));porChave.delete(chave);}
 }
 return emOrdem.concat([...porChave.values()]);
}
function atualizarResumoDieta(){
 const rows=state.dieta,a=aggregate(rows);
 $('resumoDieta').innerHTML=MACROS.slice(0,4).map(([key,label,unit])=>{
  const unknown=rows.length>0&&a.miss[key]===rows.length;
  const partial=rows.length>0&&a.miss[key]>0&&!unknown;
  const goal=state.metas[key];
  const goalDefined=state.metasStatus==='pronto'&&goal!==null&&goal!==undefined&&goal!==''&&Number.isFinite(Number(goal));
  const goalText=goalDefined?fmt(Number(goal),key==='kcal'?0:1)+' '+esc(unit):statusDasMetas();
  const plannedText=unknown?'Sem dado':fmt(a.total[key],key==='kcal'?0:1)+' '+esc(unit);
  const excedeu=goalDefined&&!unknown&&a.total[key]>Number(goal);
  const aviso=excedeu?'<span class="avn-meta-aviso" role="img" aria-label="Meta ultrapassada" title="Meta ultrapassada"> ⚠️</span>':'';
  const precisao=key==='kcal'?0:1;
  // Variacao = total planejado - meta. Valor negativo significa quantidade faltante.
  const variacao=goalDefined&&a.miss[key]===0?Math.round((a.total[key]-Number(goal))*Math.pow(10,precisao))/Math.pow(10,precisao):null;
  const mensagemSaldo=variacao===null?'':variacao<0?'faltam '+fmt(-variacao,precisao)+' '+unit:
    variacao>0?'excedeu '+fmt(variacao,precisao)+' '+unit:'meta atingida';
  const saldo=mensagemSaldo?'<small class="avn-dieta-saldo"> ('+mensagemSaldo+(partial?' · parcial':'')+')</small>':'';
  return '<div class="avn-dieta-macro-coluna">'+
   '<div class="stat avn-dieta-meta'+(excedeu?' avn-meta-excedida':'')+'"><small class="avn-dieta-card-titulo">Minha meta · '+esc(label)+'</small><strong>'+goalText+aviso+'</strong></div>'+
   '<div class="stat avn-dieta-planejado'+(excedeu?' avn-meta-excedida':'')+'"><small class="avn-dieta-card-titulo">Total planejado · '+esc(label)+'</small><strong><a href="#" class="avn-dieta-ranking-link" data-ranking-dieta="'+esc(key)+'" aria-label="Classificar alimentos por '+esc(label.toLowerCase())+'">'+plannedText+'</a>'+saldo+aviso+'</strong>'+
   (partial?'<small class="avn-dieta-card-nota">Parcial: faltam dados em alguns alimentos.</small>':'')+'</div></div>';
 }).join('');
}
function renderDiet(){
 if(!has('listaDieta'))return;
 const rows=state.dieta;
 const a=aggregate(rows);
 const grouped=Object.keys(MEALS).map(key=>[key,rows.filter(item=>item.refeicao===key)]).filter(([key,items])=>items.length||state.perfis.some(p=>p.refeicao===key)||state.medicamentosDieta.some(m=>m.refeicao===key));
 $('listaDieta').innerHTML=grouped.length?grouped.map(([key,items])=>{
  const subtotal=aggregate(items);
  const ativo=state.perfis.find(p=>p.refeicao===key&&p.ativo);
  const meds=state.medicamentosDieta.filter(m=>m.refeicao===key);
  const itensPainel=itensOrdenadosPainel(key,items,meds);
  const lancados=items.filter(i=>state.diario.some(d=>d.plano_item_id!=null&&String(d.plano_item_id)===String(i.id))).length;
  return '<section class="avn-dieta-refeicao" data-refeicao-painel="'+esc(key)+'" aria-label="'+esc(MEALS[key])+'">'+
   '<div class="avn-dieta-refeicao-cabecalho avn-dieta-cabecalho-com-perfis">'+
   '<div class="avn-dieta-cabecalho-linha"><h4><a href="#" data-macro-meal="'+esc(key)+'" data-macro-source="dieta">'+esc(MEALS[key])+' <span class="avn-dieta-emoji" aria-hidden="true">'+emojiRefeicao(key)+'</span></a></h4>'+
   '<div class="avn-perfil-acoes"><small>Perfil atual: <b>'+esc(ativo?.recuperado?'Sem perfil cadastrado':ativo?.nome||'Nenhum perfil selecionado')+'</b></small>'+ 
   (ativo?.recuperado?'<button type="button" class="avn-perfil-botao" data-salvar-perfil-recuperado="'+esc(ativo.id)+'">💾 Salvar como novo perfil</button>':'')+
   '<button type="button" class="avn-perfil-botao" data-perfis-refeicao="'+esc(key)+'"><span aria-hidden="true">🔄</span> Selecionar perfil: '+esc(MEALS[key])+' <span aria-hidden="true">'+emojiRefeicao(key)+'</span></button>'+
   '<button type="button" class="avn-perfil-botao" data-enviar-refeicao="'+esc(key)+'"'+(items.length?'':' disabled title="Adicione alimentos antes de registrar o consumo"')+'><span aria-hidden="true">📒</span> Adicionar ao diário alimentar</button>'+
   '<button type="button" class="avn-perfil-botao" data-adicionar-refeicao="'+esc(key)+'"><span aria-hidden="true">➕</span> Adicionar alimento à refeição</button>'+
   '<button type="button" class="avn-perfil-botao" data-adicionar-medicamento-refeicao="'+esc(key)+'"><span aria-hidden="true">💊</span> Adicionar medicamento</button>'+
   '</div></div>'+
   '<div class="avn-dieta-cabecalho-meta"><span class="avn-dieta-contagem">'+items.length+' alimento(s) · '+meds.length+' medicamento(s)</span>'+
   (lancados?'<small class="avn-dia-registrado">'+lancados+'/'+items.length+' lançado(s) hoje</small>':'')+'</div></div>'+
   '<div class="avn-dieta-refeicao-itens">'+itensPainel.map(({tipo,item},indice)=>{
    if(tipo==='medicamento'){
     const m=item;
     return '<div class="list-row avn-dieta-linha avn-dieta-medicamento" data-medicamento-dieta="'+esc(m.id)+'">'+
      '<div><strong class="name">💊 '+esc(m.medicamento_nome)+'</strong>'+
      (m.apresentacao||m.laboratorio?'<small>'+esc([m.apresentacao,m.laboratorio].filter(Boolean).join(' · '))+'</small>':'')+
      '<small>Programado'+(m.dose_texto?' · '+esc(m.dose_texto):'')+(m.horario?' · '+esc(m.horario):'')+'</small></div>'+
      '<div class="avn-dieta-acoes"><div class="avn-dieta-ordenacao" role="group" aria-label="Ordenar '+esc(m.medicamento_nome)+'">'+
      '<button type="button" data-mover-medicamento="'+esc(m.id)+'" data-direcao="cima" data-extremo="'+(indice===0)+'" aria-label="Subir '+esc(m.medicamento_nome)+'" title="Subir"'+(indice===0?' disabled':'')+'>↑</button>'+
      '<button type="button" data-mover-medicamento="'+esc(m.id)+'" data-direcao="baixo" data-extremo="'+(indice===itensPainel.length-1)+'" aria-label="Descer '+esc(m.medicamento_nome)+'" title="Descer"'+(indice===itensPainel.length-1?' disabled':'')+'>↓</button></div>'+
      '<button type="button" class="secondary" data-editar-medicamento="'+esc(m.id)+'">Editar</button>'+
      '<button type="button" class="delete" data-excluir-medicamento="'+esc(m.id)+'">Excluir</button></div></div>';
    }
    const i=item;
    const nutrientes=aggregate([i]);
    return '<div class="list-row avn-dieta-linha" data-dieta-item="'+esc(i.id)+'"><div><a href="#" class="name avn-dieta-alimento-link" data-macro-food="'+esc(i.id)+'" aria-label="Ver macronutrientes de '+esc(i.alimento_nome)+'">'+esc(i.alimento_nome)+' <span class="avn-dieta-emoji" aria-hidden="true">'+emojiAlimento(i.alimento_nome)+'</span></a><button type="button" class="avn-mudar-refeicao-link" data-mudar-refeicao="'+esc(i.id)+'" aria-label="Mudar refeição de '+esc(i.alimento_nome)+'">Mudar refeição</button>'+
      '<div class="avn-dieta-pesagem"><small data-peso-dieta>'+fmt(i.quantidade_g)+' g programados</small>'+
      '<button type="button" data-ajustar-peso-dieta="'+esc(i.id)+'" data-variacao-peso="-5" aria-label="Diminuir 5 gramas de '+esc(i.alimento_nome)+'" title="Diminuir 5 g"'+(Number(i.quantidade_g)<=5?' disabled':'')+'>−</button>'+
      '<button type="button" data-ajustar-peso-dieta="'+esc(i.id)+'" data-variacao-peso="5" aria-label="Aumentar 5 gramas de '+esc(i.alimento_nome)+'" title="Aumentar 5 g"'+(Number(i.quantidade_g)+5>10000?' disabled':'')+'>+</button></div>'+
      resumoMacrosProgramados(nutrientes,'Macronutrientes de '+i.alimento_nome)+'</div>'+
      '<div class="avn-dieta-acoes"><div class="avn-dieta-ordenacao" role="group" aria-label="Ordenar '+esc(i.alimento_nome)+'">'+
       '<button type="button" data-mover-dieta="'+esc(i.id)+'" data-direcao="cima" data-extremo="'+(indice===0)+'" aria-label="Subir '+esc(i.alimento_nome)+'" title="Subir"'+(indice===0?' disabled':'')+'>↑</button>'+
       '<button type="button" data-mover-dieta="'+esc(i.id)+'" data-direcao="baixo" data-extremo="'+(indice===itensPainel.length-1)+'" aria-label="Descer '+esc(i.alimento_nome)+'" title="Descer"'+(indice===itensPainel.length-1?' disabled':'')+'>↓</button></div>'+
       '<a href="#" data-editar-plano="'+esc(i.id)+'" aria-label="Editar '+esc(i.alimento_nome)+'">Editar</a>'+
      '<button type="button" class="delete" data-plano="'+esc(i.id)+'">Excluir</button></div></div>';
   }).join('')+
    (items.length||meds.length?'':'<p class="avn-refeicao-vazia">Nenhum alimento neste perfil. Use “➕ Adicionar alimento à refeição” ao lado da refeição.</p>')+'</div>'+
   '<div class="avn-dieta-totais-refeicao">'+resumoMacrosProgramados(subtotal,'Total de macronutrientes de '+MEALS[key])+
   (Object.values(subtotal.miss).some(n=>n>0)?'<small class="muted">* Alguns valores nutricionais estão incompletos.</small>':'')+
   '</div></section>';
 }).join(''):'<p class="muted">Nenhuma refeição programada.</p>';
 atualizarResumoDieta();
 $('listaDieta').querySelectorAll('[data-plano]').forEach(btn=>btn.onclick=async()=>{if(!confirm('Excluir item da dieta programada?'))return;try{await send('/dieta/'+state.usuarioId+'/itens/'+btn.dataset.plano,'DELETE');await loadDiet();show('Item removido da programação.');}catch(e){show(e.message,true);}});
 $('listaDieta').querySelectorAll('[data-editar-plano]').forEach(link=>link.onclick=e=>{
  e.preventDefault();const item=rows.find(i=>String(i.id)===link.dataset.editarPlano);if(!item)return;
  abrirEdicaoDieta(item);
 });
}
function abrirEdicaoDieta(item){
 const row=[...$('listaDieta').querySelectorAll('[data-dieta-item]')].find(el=>el.dataset.dietaItem===String(item.id));
 if(!row)return;
 const original=row.innerHTML;
 const foods=state.alimentos.filter(f=>f.tipo!=='medicamento').map(f=>'<option value="'+esc(f.id)+'"'+(String(f.id)===String(item.alimento_id)?' selected':'')+'>'+esc(f.nome)+(f.preparo?' · '+esc(f.preparo):'')+'</option>').join('');
 // Alimento previamente cadastrado pode ter sido desativado após a programação.
 const missing=!state.alimentos.some(f=>String(f.id)===String(item.alimento_id));
 const current=missing?'<option value="'+esc(item.alimento_id)+'" selected>'+esc(item.alimento_nome)+' (atual)</option>':'';
 row.innerHTML='<form class="avn-dieta-edicao">'+
  '<label class="avn-field">Alimento<select name="alimento_id" required>'+current+foods+'</select></label>'+
  '<label class="avn-field">Refeição<select name="refeicao">'+Object.entries(MEALS).map(([id,label])=>'<option value="'+esc(id)+'"'+(id===item.refeicao?' selected':'')+'>'+esc(label)+'</option>').join('')+'</select></label>'+
  '<div class="avn-dieta-quantidade"><label class="avn-field">Quantidade (g)<input name="quantidade_g" type="number" min="0.1" max="10000" step="any" required value="'+esc(item.quantidade_g)+'"></label>'+
  '<button type="button" class="secondary" data-peso-receita-dieta title="Usar o peso final cadastrado da receita" hidden disabled>Peso cadastrado</button>'+
  '<p class="muted" data-status-peso-receita-dieta role="status" aria-live="polite" hidden></p></div>'+
  '<div class="avn-dieta-edicao-acoes"><button type="submit" class="primary">Salvar</button><button type="button" class="secondary" data-cancelar-edicao>Cancelar</button></div></form>';
 const form=row.querySelector('form'),usuario=state.usuarioId;
 configurarPesoReceitaDieta(form,form.elements.alimento_id,form.elements.quantidade_g,
  form.querySelector('[data-peso-receita-dieta]'),form.querySelector('[data-status-peso-receita-dieta]'),
  ()=>form.isConnected&&usuario===state.usuarioId);
 form.querySelector('[data-cancelar-edicao]').onclick=()=>renderDiet();
 form.onsubmit=async e=>{
  e.preventDefault();const btn=form.querySelector('button[type=submit]');btn.disabled=true;
  try{
   await send('/dieta/'+state.usuarioId+'/itens/'+item.id,'PUT',{
    alimento_id:form.elements.alimento_id.value,
    refeicao:form.elements.refeicao.value,
    quantidade_g:Number(form.elements.quantidade_g.value)
   });
   await loadDiet();show('Alimento planejado atualizado.');
  }catch(error){show(error.message,true);btn.disabled=false;}
 };
}

function abrirModalMedicamentoDieta(refeicao='almoco',item=null){
 try{userGuard();}catch(e){show(e.message,true);return;}
 const disponiveis=state.alimentos.filter(f=>f.tipo==='medicamento');
 if(!disponiveis.length){show('Cadastre primeiro o medicamento em Nutrição → Medicamentos.',true);return;}
 const modal=$('modalMedicamentoDieta');
 $('dietaMedicamentoItemId').value=item?.id||'';
 $('dietaMedicamento').value=item?.medicamento_id||'';
 $('dietaMedicamentoRefeicao').value=item?.refeicao||refeicao;
 $('dietaMedicamentoDose').value=item?.dose_texto||'';
 $('dietaMedicamentoHorario').value=item?.horario||'';
 $('tituloMedicamentoDieta').textContent=item?'Editar medicamento programado':'Adicionar medicamento à dieta';
 modal.showModal();
}

/* Importação assistida de alimentos da refeição programada, sem registrar consumo. */
let dietaImportacaoRevision=0,dietaImportacaoPendente=false,dietaSalvandoImportacao=false,dietaCatalogoImportacao=[];
function invalidarImportacaoDieta(limparTexto=false){
 dietaImportacaoRevision++;
 $('dietaRevisaoImportacao').replaceChildren();
 $('dietaRevisaoImportacao').hidden=true;
 $('dietaAplicarImportacao').hidden=true;
 $('dietaStatusImportacao').textContent='';
 if(limparTexto)$('dietaTextoIngredientes').value='';
}
function destinoImportacaoDieta(){
 $('dietaDestinoImportacao').textContent='Dieta padrão · '+(MEALS[v('dietaRefeicao')]||'Escolha uma refeição');
}
function abrirModalAdicionarNaRefeicao(refeicao){
 if(!MEALS[refeicao])return;
 userGuard();
 const modal=$('modalAdicionarRefeicaoDieta'), seletor=$('dietaRefeicao');
 modal.dataset.valorAnterior=seletor.value;
 $('anexoFormularioRefeicaoDieta').appendChild($('conteudoFormularioDieta'));
 seletor.value=refeicao;
 const campo=seletor.closest('label');
 campo.hidden=true;
 campo.parentElement.style.gridTemplateColumns='1fr';
 invalidarImportacaoDieta(true);
 destinoImportacaoDieta();
 $('tituloAdicionarRefeicaoDieta').textContent='➕ Adicionar alimento · '+MEALS[refeicao];
 modal.showModal();
 limparCamposInclusaoAlimento('dietaAlimento','dietaGramas');
}
function devolverFormularioDieta(){
 const modal=$('modalAdicionarRefeicaoDieta'), seletor=$('dietaRefeicao');
 $('modalAdicionarDieta').appendChild($('conteudoFormularioDieta'));
 const campo=seletor.closest('label');
 campo.hidden=false;
 campo.parentElement.style.gridTemplateColumns='';
 seletor.value=modal.dataset.valorAnterior||'almoco';
 delete modal.dataset.valorAnterior;
 invalidarImportacaoDieta(true);
 destinoImportacaoDieta();
}
function opcoesAlimentosDieta(alimentoId){
 return '<option value="">Selecione o alimento</option>'+dietaCatalogoImportacao.map(f=>'<option value="'+esc(f.id)+'"'+(String(f.id)===String(alimentoId)?' selected':'')+'>'+esc(f.nome)+(f.preparo?' · '+esc(f.preparo):'')+(f.marca?' · '+esc(f.marca):'')+'</option>').join('');
}
function renderImportacaoDieta(itens){
 const area=$('dietaRevisaoImportacao');
 area.replaceChildren();
 for(const item of itens){
  const gramas=Number(item.gramas);
  const pesoValido=item.gramas!==null&&item.gramas!==undefined&&Number.isFinite(gramas)&&gramas>0&&gramas<=10000;
  const confiavel=item.confianca==='alta'&&!!item.alimento_id&&pesoValido;
  const linha=document.createElement('div');
  linha.className='importador-item'+(confiavel?'':' revisar');
  linha.innerHTML='<p class="linha-original">'+esc(item.linha)+'</p>'+
   '<label class="incluir"><input class="dieta-incluir-revisao" type="checkbox"'+(confiavel?' checked':'')+'> Incluir</label>'+
   '<label class="avn-field">Alimento do cadastro<select class="dieta-alimento-revisao">'+opcoesAlimentosDieta(item.alimento_id)+'</select></label>'+
   '<label class="avn-field campo-peso">Peso estimado (g)<input class="dieta-peso-revisao" type="number" min="0.001" max="10000" step="any" value="'+(pesoValido?esc(gramas):'')+'" placeholder="'+(gramas>10000?'Verifique a unidade':'Informe o peso')+'"></label>'+
   '<p class="obs">'+esc(item.observacao||'Confira alimento e peso.')+(pesoValido?'':' Peso não confirmado: informe entre 0 e 10.000 g.')+'</p>';
  area.appendChild(linha);
 }
 area.hidden=false;
 $('dietaAplicarImportacao').hidden=false;
 $('dietaStatusImportacao').textContent=itens.length+' ingrediente(s) identificados. Confira alimento e peso; somente os marcados serão adicionados.';
}
async function interpretarIngredientesDieta(){
 if(dietaImportacaoPendente||dietaSalvandoImportacao)return;
 const texto=v('dietaTextoIngredientes').trim();
 if(!texto){$('dietaStatusImportacao').textContent='Cole os ingredientes, um por linha.';return;}
 try{userGuard();}catch(e){$('dietaStatusImportacao').textContent=e.message;return;}
 const revision=++dietaImportacaoRevision;
 const usuario=state.usuarioId;
 const dia=state.dias;
 const refeicao=v('dietaRefeicao');
 $('dietaRevisaoImportacao').hidden=true;
 $('dietaAplicarImportacao').hidden=true;
 dietaImportacaoPendente=true;
 $('dietaInterpretarIngredientes').disabled=true;
 $('dietaStatusImportacao').textContent='Identificando ingredientes e estimando quantidades…';
 try{
  const [catalogo,resposta]=await Promise.all([
   api('/receitas/catalogo?usuarioId='+encodeURIComponent(usuario)),
   send('/receitas/interpretar','POST',{usuarioId:usuario,texto})
  ]);
  if(revision!==dietaImportacaoRevision||usuario!==state.usuarioId||dia!==state.dias||refeicao!==v('dietaRefeicao')||texto!==v('dietaTextoIngredientes').trim())return;
  if(!Array.isArray(catalogo)||!Array.isArray(resposta.itens)||!resposta.itens.length)throw Error('A IA não retornou ingredientes válidos.');
  dietaCatalogoImportacao=catalogo;
  renderImportacaoDieta(resposta.itens);
 }catch(e){if(revision===dietaImportacaoRevision)$('dietaStatusImportacao').textContent=e.message;}
 finally{dietaImportacaoPendente=false;$('dietaInterpretarIngredientes').disabled=false;}
}
async function aplicarIngredientesDieta(){
 if(dietaImportacaoPendente||dietaSalvandoImportacao)return;
 const rows=[...$('dietaRevisaoImportacao').querySelectorAll('.importador-item')];
 const escolhidos=rows.filter(row=>row.querySelector('.dieta-incluir-revisao').checked);
 if(!escolhidos.length){$('dietaStatusImportacao').textContent='Marque ao menos um ingrediente.';return;}
 const itens=[];
 for(const row of escolhidos){
  const alimentoId=row.querySelector('.dieta-alimento-revisao').value;
  const input=row.querySelector('.dieta-peso-revisao');
  const quantidade=Number(input.value);
  if(!alimentoId||!input.value||!input.checkValidity()||!Number.isFinite(quantidade)||quantidade<=0||quantidade>10000){
   row.classList.add('revisar');
   $('dietaStatusImportacao').textContent='Corrija alimento e gramagem de todos os ingredientes marcados.';
   input.focus();return;
  }
  itens.push({alimento_id:alimentoId,quantidade_g:quantidade});
 }
 const usuario=state.usuarioId;
 const dia=state.dias;
 const refeicao=v('dietaRefeicao');
 const botao=$('dietaAplicarImportacao');
 const locks=['usuario','dietaRefeicao','dietaTextoIngredientes','dietaInterpretarIngredientes'];
 dietaSalvandoImportacao=true;
 botao.disabled=true;
 locks.forEach(id=>$(id).disabled=true);
 $('dietaStatusImportacao').textContent='Salvando '+itens.length+' alimento(s) na refeição…';
 try{
  userGuard();
  const resposta=await send('/dieta/'+encodeURIComponent(usuario)+'/itens/lote','POST',{refeicao,itens});
  invalidarImportacaoDieta(true);
  await loadDiet();
  const mensagem=(resposta.inseridos||itens.length)+' alimento(s) adicionados a '+(MEALS[refeicao]||refeicao)+' de '+DAYS[dia]+'.';
  $('dietaStatusImportacao').textContent=mensagem;
  show(mensagem);
 }catch(e){$('dietaStatusImportacao').textContent=e.message;show(e.message,true);}
 finally{dietaSalvandoImportacao=false;botao.disabled=false;locks.forEach(id=>$(id).disabled=false);}
}
 
/* Registro assistido de UMA refeição planejada; não modifica a programação. */
let registrandoRefeicao=false;
function renderPlannedMeal(){
  if(!has('refeicaoPlanejada'))return;
  const seletor=$('refeicaoPlanejada'),items=state.dieta;
  const keys=Object.keys(MEALS).filter(k=>items.some(i=>i.refeicao===k));
  const previous=seletor.value;
  seletor.innerHTML='<option value="">Escolha uma refeição</option>'+
   keys.map(k=>'<option value="'+esc(k)+'">'+esc(MEALS[k])+'</option>').join('');
  seletor.value=keys.includes(previous)?previous:'';
  const area=$('itensRefeicaoPlanejada'),button=$('registrarRefeicao');
  button.disabled=true;
  if(!keys.length){area.innerHTML='<p class="muted">Não há refeições na dieta programada.</p>';return;}
  if(!seletor.value){area.innerHTML='<p class="muted">Escolha uma refeição para conferir os alimentos antes do registro.</p>';return;}
  const mealItems=items.filter(i=>i.refeicao===seletor.value);
  const registrados=new Set(state.diario.filter(i=>i.plano_item_id!=null).map(i=>String(i.plano_item_id)));
  const newItems=mealItems.filter(i=>!registrados.has(String(i.id)));
  area.innerHTML='<p class="avn-refeicao-resumo">'+esc(MEALS[seletor.value])+' · '+mealItems.length+' alimento(s) · '+(mealItems.length-newItems.length)+' já registrado(s)</p>'+
   mealItems.map(i=>{
    const ja=registrados.has(String(i.id));
    return '<div class="avn-refeicao-item'+(ja?' ja-registrado':'')+'" data-plano-item="'+esc(i.id)+'">'+
     '<div class="avn-refeicao-principal"><label class="avn-refeicao-nome"><input type="checkbox" class="avn-refeicao-marcar" '+(ja?'disabled':'checked')+'><span><strong>'+esc(i.alimento_nome)+'</strong><small>'+esc(ja?'Já registrado neste dia':fmt(i.quantidade_g)+' g programados')+'</small></span></label>'+
     '<div data-previa-macros>'+resumoMacrosDoAlimento(i,i.quantidade_g)+'</div></div>'+
     '<label class="avn-field">Quantidade consumida (g)<input class="avn-refeicao-gramas" type="number" min="0.1" max="10000" step="any" value="'+esc(i.quantidade_g)+'" '+(ja?'disabled':'')+'></label></div>';
   }).join('');
  if(newItems.length===0)area.insertAdjacentHTML('beforeend','<p class="muted">Todos os itens dessa refeição já foram registrados neste dia.</p>');
  const change=()=>{
   const checked=[...area.querySelectorAll('.avn-refeicao-marcar:checked')];
   button.disabled=registrandoRefeicao||!checked.length||checked.some(box=>{
    const input=box.closest('.avn-refeicao-item').querySelector('.avn-refeicao-gramas');
    const peso=Number(input.value);
    return !input.value||!input.checkValidity()||!Number.isFinite(peso)||peso<0.1||peso>10000;
   });
  };
  area.querySelectorAll('.avn-refeicao-marcar').forEach(box=>box.addEventListener('change',change));
  area.querySelectorAll('.avn-refeicao-gramas').forEach(input=>input.addEventListener('input',()=>{
   const linha=input.closest('[data-plano-item]');
   const item=mealItems.find(i=>String(i.id)===linha.dataset.planoItem);
   if(item)linha.querySelector('[data-previa-macros]').innerHTML=resumoMacrosDoAlimento(item,input.value);
   change();
  }));
  change();
}
async function registrarRefeicaoPlanejada(){
 if(registrandoRefeicao)return;
 try{
  userGuard();
  const userId=state.usuarioId,data=state.data,refeicao=v('refeicaoPlanejada');
  if(!refeicao)throw Error('Escolha a refeição programada.');
  const lista=[...$('itensRefeicaoPlanejada').querySelectorAll('.avn-refeicao-item')];
  const selecionados=lista.filter(row=>row.querySelector('.avn-refeicao-marcar').checked);
  if(!selecionados.length)throw Error('Marque os alimentos realmente consumidos.');
  const itens=selecionados.map(row=>{
   const input=row.querySelector('.avn-refeicao-gramas');
   const peso=Number(input.value);
   if(!input.value||!input.checkValidity()||!Number.isFinite(peso)||peso<=0||peso>10000){
    input.focus();
    throw Error('Corrija o peso consumido de '+row.querySelector('strong').textContent+'.');
   }
   return {plano_item_id:row.dataset.planoItem,quantidade_g:peso};
  });
  registrandoRefeicao=true;
  $('registrarRefeicao').disabled=true;
  const resposta=await send('/diario/'+userId+'/registrar-refeicao','POST',{data,refeicao,itens});
  if(userId===state.usuarioId&&data===state.data){
   await loadDaily();
    $('modalAdicionarDiario').close();
    show(resposta.inseridos+' alimento(s) registrado(s) em '+MEALS[refeicao]+'.'+
    (resposta.ja_registrados?' '+resposta.ja_registrados+' já estavam registrados; nenhum duplicado.':''));
  }else show('Registro salvo. Volte à data e ao usuário anteriores para visualizá-lo.');
 }catch(e){show(e.message,true);}
 finally{registrandoRefeicao=false;renderPlannedMeal();}
}

// Zero é valor informado. Ausente, não numérico ou negativo exige revisão do cadastro.
function nutrienteAusenteAlimento(valor){
 return valor==null||String(valor).trim()===''||!Number.isFinite(Number(valor))||Number(valor)<0;
}
function renderFoodList(){
 if(!has('listaAlimentos'))return;
 const q=($('buscaAlimento').value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const list=state.alimentos.filter(f=>(f.nome+' '+(f.preparo||'')+' '+(f.marca||'')).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().includes(q));
 const campos=[['Energia','kcal_100g','kcal','calorias'],['Proteínas','proteinas_g_100g','g','proteinas'],['Carboidratos','carboidratos_g_100g','g','carboidratos'],['Gorduras','gorduras_g_100g','g','gorduras']];
 $('listaAlimentos').innerHTML=list.length?list.map(f=>{
  const faltantes=campos.filter(([,chave])=>nutrienteAusenteAlimento(f[chave])).map(([nome])=>nome);
  const incompleto=CATALOG_TYPE!=='medicamento'&&faltantes.length>0;
  const resumo=campos.map(([nome,chave,unidade,cor])=>'<span class="avn-nutriente avn-nutriente-'+cor+'"><b>'+nome+':</b> '+(nutrienteAusenteAlimento(f[chave])?'Sem dado':fmt(f[chave],1)+' '+unidade)+'</span>').join('');
  const detalhes=[f.preparo,f.marca].filter(Boolean).join(' · ');
  return '<div class="list-row avn-food-row'+(incompleto?' avn-food-incompleto':'')+'" data-food-id="'+esc(f.id)+'" tabindex="0" role="button" aria-label="'+(CATALOG_TYPE==='medicamento'?'Editar medicamento ':'Ver composição de ')+esc(f.nome)+'">'+
   '<div class="avn-food-info"><span class="name">'+esc(f.nome)+'</span>'+
   (detalhes?'<small class="avn-food-meta">'+esc(detalhes)+'</small>':'')+
   (CATALOG_TYPE==='medicamento'?'':'<small class="avn-food-summary"><span>Por 100 g:</span>'+resumo+'</small>')+
   (incompleto?'<small class="avn-food-aviso">⚠ Atenção: sem dados de '+esc(faltantes.join(', '))+'</small>':'')+
   '</div><div class="avn-food-actions"><button type="button" class="secondary" data-edit="'+esc(f.id)+'">Editar</button>'+
   (String(f.usuario_id)===String(state.usuarioId)&&f.fonte!=='receita'? '<button type="button" class="delete" data-delete-food="'+esc(f.id)+'" aria-label="Excluir '+esc(f.nome)+'">Excluir</button>':'')+
   '</div></div>';
 }).join(''):'<p class="muted">Nenhum '+CATALOG_LABEL+' encontrado. Cadastre o primeiro '+CATALOG_LABEL+' no formulário.</p>';
 $('listaAlimentos').querySelectorAll('[data-edit]').forEach(btn=>btn.onclick=e=>{e.stopPropagation();fillFood(state.alimentos.find(a=>String(a.id)===btn.dataset.edit));$('modalAlimento').showModal();});
 $('listaAlimentos').querySelectorAll('[data-delete-food]').forEach(btn=>btn.onclick=async e=>{e.stopPropagation();await excluirAlimento(btn.dataset.deleteFood,btn);});
 $('listaAlimentos').querySelectorAll('[data-food-id]').forEach(row=>{const abrir=()=>{const f=state.alimentos.find(a=>String(a.id)===row.dataset.foodId);if(CATALOG_TYPE==='medicamento'){fillFood(f);$('modalAlimento').showModal();}else window.AVNFoodCharts?.open(f,MICRO);};row.addEventListener('click',e=>{if(e.target.closest('button'))return;abrir();});row.addEventListener('keydown',e=>{if(e.target===row&&(e.key==='Enter'||e.key===' ')){e.preventDefault();abrir();}});});
}
async function excluirAlimento(id,button){
 const alimento=state.alimentos.find(f=>String(f.id)===String(id));
 if(!alimento||String(alimento.usuario_id)!==String(state.usuarioId))return;
 if(!confirm('Excluir o '+CATALOG_LABEL+' "'+alimento.nome+'" do catálogo? Se já estiver em uso, a exclusão será bloqueada.'))return;
 button.disabled=true;
 try{
  userGuard();
  await send('/alimentos/'+encodeURIComponent(id)+'?usuarioId='+encodeURIComponent(state.usuarioId)+'&tipo='+encodeURIComponent(CATALOG_TYPE),'DELETE');
  if(has('alimentoId')&&String(v('alimentoId'))===String(id)){fillFood(null);$('modalAlimento').close();}
  await loadFoods();
  show(CATALOG_LABEL.charAt(0).toUpperCase()+CATALOG_LABEL.slice(1)+' excluído do catálogo.');
 }catch(e){show(e.message,true);button.disabled=false;}
}
function fillFood(f){
 limparDivergenciasIA();
 if(has('avisoConsultaIA')){$('avisoConsultaIA').hidden=true;$('avisoConsultaIA').textContent='';}
 state.origemImportacao=null;
 $('formAlimento').reset();if(PAGE==='alimentos'&&has('toleranciaIA'))$('toleranciaIA').value=iaTolerancia;$('tituloAlimento').textContent=f?'Editar '+CATALOG_LABEL:'Novo '+CATALOG_LABEL;$('alimentoId').value=f?.id||'';
 $('alimentoNome').value=f?.nome||'';$('alimentoMarca').value=f?.marca||'';$('alimentoPreparo').value=f?.preparo||'';
 $('porcaoNome').value=f?.porcao_nome||'';$('porcaoGramas').value=f?.porcao_gramas||'';
 for(const [key] of MACROS)$('alim_'+key).value=f?.[key+'_100g']??'';
 for(const [key] of MICRO)$('micro_'+key).value=f?.micronutrientes_100g?.[key]??'';
 if(f)$('formAlimento').scrollIntoView({behavior:'smooth',block:'start'});
}
function numberOrNull(id){const x=v(id);if(x==='')return null;const n=Number(x);if(!Number.isFinite(n)||n<0)throw Error('Valor inválido: '+id);return n;}
function getMicros(prefix){const data={};for(const [key] of MICRO){const value=numberOrNull(prefix+'_'+key);if(value!==null)data[key]=value;}return data;}
function fillGoals(){if(!has('camposMetas'))return;for(const [key] of MACROS)$('meta_'+key).value=state.metas[key]??'';for(const [key] of MICRO)$('metamicro_'+key).value=state.metas.micros?.[key]??'';atualizarResumoEnergiaMetas();}

let metaPendente=null;
let historicoMetas=[];
function selecionarAbaMetas(aba,focus=false){
 if(PAGE!=='metas')return;
 const micros=aba==='micros';
 const ativo=micros?'abaMicrosMetas':'abaCaloriasMetas',inativo=micros?'abaCaloriasMetas':'abaMicrosMetas';
 $(ativo).classList.add('active');$(ativo).setAttribute('aria-selected','true');$(ativo).tabIndex=0;
 $(inativo).classList.remove('active');$(inativo).setAttribute('aria-selected','false');$(inativo).tabIndex=-1;
 $('painelMetasMicros').hidden=!micros;$('painelMetasCalorias').hidden=micros;
 if(focus)$(ativo).focus();
}
function atualizarResumoEnergiaMetas(){
 if(PAGE!=='metas'||!has('resumoEnergiaMetas'))return;
 const chave=['proteinas_g','carboidratos_g','gorduras_g'];
 if(chave.some(k=>$('meta_'+k).value==='')){$('resumoEnergiaMetas').textContent='Preencha proteínas, carboidratos e gorduras para calcular as calorias correspondentes.';return;}
 const p=Number(v('meta_proteinas_g')),c=Number(v('meta_carboidratos_g')),g=Number(v('meta_gorduras_g'));
 if([p,c,g].some(x=>!Number.isFinite(x)||x<0)){$('resumoEnergiaMetas').textContent='Confira os valores de macronutrientes.';return;}
 const kcal=p*4+c*4+g*9;
 const alvo=v('meta_kcal')===''?null:Number(v('meta_kcal'));
 $('resumoEnergiaMetas').textContent='Energia calculada pelos macros: '+fmt(kcal,1)+' kcal'+
  (alvo===null?' · Informe uma meta energética.':' · Diferença para a meta: '+fmt(kcal-alvo,1)+' kcal (calculada − definida).');
}
function calcularPreviaGkg(){
 const pesoTexto=v('pesoCalculadoraGkg');
 const peso=pesoTexto===''?NaN:Number(pesoTexto);
 const taxas=[v('gkgProteinas'),v('gkgCarboidratos'),v('gkgGorduras')];
 const nums=taxas.map(x=>x===''?NaN:Number(x));
 const ok=Number.isFinite(peso)&&peso>=1&&peso<=500&&nums.every(n=>Number.isFinite(n)&&n>=0&&n<=10);
 $('aplicarCalculadoraGkg').disabled=!ok;
 if(!ok){$('previaCalculadoraGkg').textContent='Informe um peso válido e taxas entre 0 e 10 g/kg.';return null;}
 const macros=Object.fromEntries(['proteinas_g','carboidratos_g','gorduras_g'].map((k,i)=>[k,Math.round((peso*nums[i]+Number.EPSILON)*100)/100]));
 const kcal=macros.proteinas_g*4+macros.carboidratos_g*4+macros.gorduras_g*9;
 if(Object.values(macros).some(n=>n>1000)||kcal>12000){
  $('aplicarCalculadoraGkg').disabled=true;
  $('previaCalculadoraGkg').textContent='O cálculo ultrapassa os limites de metas do AVN. Reduza o peso ou as taxas.';
  return null;
 }
 const alvo=v('meta_kcal')===''?null:Number(v('meta_kcal'));
 const rows=[['Proteínas',macros.proteinas_g],['Carboidratos',macros.carboidratos_g],['Gorduras',macros.gorduras_g]];
 $('previaCalculadoraGkg').innerHTML=rows.map(([nome,valor])=>
  '<div class="list-row"><span>'+nome+'</span><strong>'+fmt(valor,2)+' g/dia</strong></div>').join('')+
  '<p><strong>'+fmt(kcal,1)+' kcal/dia</strong> calculadas pelos macros'+
  (alvo===null?'':'; diferença para a meta atual: '+fmt(kcal-alvo,1)+' kcal')+'.</p>';
 return {peso_kg:peso,macros,energia:kcal,taxas_gkg:{proteinas_g:nums[0],carboidratos_g:nums[1],gorduras_g:nums[2]}};
}
async function abrirCalculadoraGkg(){
 userGuard();
 $('modalCalculadoraGkg').showModal();
 $('origemPesoCalculadora').textContent='Consultando última pesagem…';
 $('pesoCalculadoraGkg').value='';
 calcularPreviaGkg();
 const uid=state.usuarioId;
 try{
  const [peso,historico]=await Promise.all([
   api('/metas/'+uid+'/peso'),
   api('/metas/'+uid+'/historico?limite=50')
  ]);
  if(uid!==state.usuarioId||!$('modalCalculadoraGkg').open)return;
  const w=peso.peso_kg==null?null:Number(peso.peso_kg);
  $('origemPesoCalculadora').textContent=w==null?'Nenhuma pesagem encontrada. Informe seu peso manualmente.':
   'Última pesagem registrada: '+fmt(w,2)+' kg'+(peso.data_medicao?' · '+new Date(peso.data_medicao).toLocaleDateString('pt-BR'):'')+'. Pode alterar o valor.';
  // A meta em gramas pode ter sido arredondada ou o peso pode ter mudado.
  // Não reconstruir uma taxa digitada (ex.: 2 g/kg) dividindo gramas pelo peso atual.
  const chaves=['proteinas_g','carboidratos_g','gorduras_g'];
  const registro=(historico.registros||[]).find(h=>
   ['calculadora_gkg','restauracao'].includes(h.origem)&&chaves.every(k=>
    state.metas[k]!=null&&h[k]!=null&&h[k+'_kg']!=null&&
    Number.isFinite(Number(h[k+'_kg']))&&Math.abs(Number(state.metas[k])-Number(h[k]))<0.005
   )
  );
  const taxas=metaPendente?.taxas_gkg||
   (registro?Object.fromEntries(chaves.map(k=>[k,Number(registro[k+'_kg'])])):null);
  if(w!==null&&w>=1&&w<=500){
   $('pesoCalculadoraGkg').value=w;
   for(const [key,id] of [['proteinas_g','gkgProteinas'],['carboidratos_g','gkgCarboidratos'],['gorduras_g','gkgGorduras']]){
    const m=state.metas[key];
    if(taxas?.[key]!=null&&Number.isFinite(Number(taxas[key])))$(id).value=String(Number(taxas[key]));
    else if(m!=null)$(id).value=(Number(m)/w).toFixed(2);
   }
  }
  calcularPreviaGkg();
 }catch(err){$('origemPesoCalculadora').textContent=err.message+' Informe o peso manualmente.';}
}
function aplicarCalculadoraGkg(){
 const calculo=calcularPreviaGkg();
 if(!calculo)return;
 for(const [key,n] of Object.entries(calculo.macros))$('meta_'+key).value=n;
 $('meta_kcal').value=Math.round(calculo.energia*100)/100;
 metaPendente={origem:'calculadora_gkg',peso_kg:calculo.peso_kg,taxas_gkg:calculo.taxas_gkg};
 $('modalCalculadoraGkg').close();
 selecionarAbaMetas('calorias');
 atualizarResumoEnergiaMetas();
 show('Macros preenchidos. Confira as calorias e clique em Salvar metas para registrar no histórico.');
}
function renderHistoricoMetas(){
 if(!historicoMetas.length){$('listaHistoricoMetas').innerHTML='<p class="muted">Nenhuma meta salva ainda.</p>';return;}
 $('listaHistoricoMetas').innerHTML=historicoMetas.map(h=>{
  const data=new Date(h.criado_em).toLocaleString('pt-BR');
  const gkg=(nome,gramas,razao)=>gramas==null?'—':fmt(gramas,2)+' g'+(razao==null?'':' · '+fmt(razao,3)+' g/kg');
  const origem={manual:'Manual',calculadora_gkg:'Calculadora g/kg',ia:'Sugestão de IA',restauracao:'Restauração',legado:'Meta anterior'}[h.origem]||h.origem;
  return '<article><h4>'+esc(data)+' · '+esc(origem)+'</h4>'+
   '<p class="muted">Peso: '+(h.peso_kg==null?'Não registrado':fmt(h.peso_kg,2)+' kg')+
   ' · Energia definida: '+(h.kcal==null?'—':fmt(h.kcal,1)+' kcal')+
   ' · Energia dos macros: '+(h.energia_macros_kcal==null?'—':fmt(h.energia_macros_kcal,1)+' kcal')+'</p>'+
   '<div class="avn-two"><div><strong>Proteínas:</strong> '+gkg('Proteínas',h.proteinas_g,h.proteinas_g_kg)+'</div>'+
   '<div><strong>Carboidratos:</strong> '+gkg('Carboidratos',h.carboidratos_g,h.carboidratos_g_kg)+'</div>'+
   '<div><strong>Gorduras:</strong> '+gkg('Gorduras',h.gorduras_g,h.gorduras_g_kg)+'</div>'+
   '<div><strong>Fibras:</strong> '+(h.fibras_g==null?'—':fmt(h.fibras_g,2)+' g')+'</div></div>'+
   '<p class="muted">Micronutrientes com meta: '+Object.keys(h.micros||{}).length+'</p>'+
   '<button class="secondary" type="button" data-restaurar-meta="'+esc(h.id)+'">Restaurar esta meta</button></article>';
 }).join('');
}
async function abrirHistoricoMetas(){
 userGuard();
 $('modalHistoricoMetas').showModal();
 $('listaHistoricoMetas').textContent='Carregando histórico…';
 const uid=state.usuarioId;
 try{
  const h=await api('/metas/'+uid+'/historico?limite=50');
  if(uid!==state.usuarioId||!$('modalHistoricoMetas').open)return;
  historicoMetas=h.registros||[];
  renderHistoricoMetas();
 }catch(e){$('listaHistoricoMetas').textContent=e.message;}
}
function restaurarMeta(id){
 const h=historicoMetas.find(item=>String(item.id)===String(id));
 if(!h)return;
 for(const [key] of MACROS)$('meta_'+key).value=h[key]??'';
 for(const [key] of MICRO)$('metamicro_'+key).value=h.micros?.[key]??'';
 metaPendente={origem:'restauracao',peso_kg:h.peso_kg??null,taxas_gkg:h.proteinas_g_kg==null||h.carboidratos_g_kg==null||h.gorduras_g_kg==null?null:{proteinas_g:Number(h.proteinas_g_kg),carboidratos_g:Number(h.carboidratos_g_kg),gorduras_g:Number(h.gorduras_g_kg)}};
 $('modalHistoricoMetas').close();
 selecionarAbaMetas('calorias');
 atualizarResumoEnergiaMetas();
 show('Meta histórica preenchida. Clique em Salvar metas para ativá-la e registrar uma nova versão.');
}

async function loadFoods(){
 const usuario=state.usuarioId;
 const filtro=IS_CATALOG_PAGE?'&tipo='+encodeURIComponent(CATALOG_TYPE):'';
 const r=await api('/alimentos?usuarioId='+encodeURIComponent(usuario)+filtro);
 // O endpoint limita a listagem geral a 300 itens. Consulte os medicamentos
 // separadamente para que continuem disponíveis mesmo em catálogos extensos.
 const medicamentos=PAGE==='dieta'?await api('/alimentos?usuarioId='+encodeURIComponent(usuario)+'&tipo=medicamento'):[];
 if(usuario!==state.usuarioId)return;
 const ids=new Set(r.map(f=>String(f.id)));
 state.alimentos=PAGE==='dieta'?r.concat(medicamentos.filter(f=>!ids.has(String(f.id)))):r;
 selectFoods();renderFoodList();
}
async function loadGoals(){
 const usuario=state.usuarioId;
 try{
  const metas=await api('/metas/'+encodeURIComponent(usuario));
  if(usuario!==state.usuarioId)return;
  state.metas=metas;state.metasStatus='pronto';metaPendente=null;fillGoals();
  if(PAGE==='diario')renderDaily();
  if(PAGE==='dieta'&&has('resumoDieta'))atualizarResumoDieta();
 }catch(error){
  if(usuario===state.usuarioId){
   state.metasStatus='erro';
   if(PAGE==='diario')renderDaily();
   if(PAGE==='dieta'&&has('resumoDieta'))atualizarResumoDieta();
  }
  throw error;
 }
}
async function loadDiet(){
 const usuario=state.usuarioId,r=await api('/dieta/'+encodeURIComponent(usuario));
 if(usuario!==state.usuarioId)return;
 state.dieta=r.itens||[];state.medicamentosDieta=r.medicamentos||[];state.perfis=r.perfis||[];state.ordemPainel=r.plano?.painel_ordem||{};renderDiet();renderPlannedMeal();
}
function registrarAtualizacaoDiario(){
 state.diarioStatus='pronto';state.diarioAtualizadoEm=Date.now();
 if(has('atualizacaoDiario'))$('atualizacaoDiario').textContent='Atualizado às '+new Date(state.diarioAtualizadoEm).toLocaleTimeString('pt-BR');
}
async function loadDaily(){
 const usuario=state.usuarioId,data=state.data,chave=usuario+'/'+data,revision=++diarioConsultaRevision;
 const atual=()=>revision===diarioConsultaRevision&&usuario===state.usuarioId&&data===state.data;
 diarioConsultaPendente=revision;
 if(chave!==diarioCarregadoPara){state.diario=[];state.diarioStatus='carregando';renderDaily();}
 if(has('atualizacaoDiario'))$('atualizacaoDiario').textContent='Conferindo registros salvos…';
 try{
  const r=await api('/diario/'+encodeURIComponent(usuario)+'?data='+encodeURIComponent(data));
  if(!atual())return;
  diarioCarregadoPara=chave;state.diario=r.itens||[];registrarAtualizacaoDiario();renderDaily();renderPlannedMeal();
 }catch(error){
  if(atual()){
   state.diarioStatus='erro';atualizarResumoDiario();
   if(has('atualizacaoDiario'))$('atualizacaoDiario').textContent='Falha na atualização. Tente novamente.';
   throw error;
  }
 }finally{if(diarioConsultaPendente===revision)diarioConsultaPendente=0;}
}
async function atualizarDiarioSalvo(manual=false){
 if(PAGE!=='diario'||!state.usuarioId||!state.data||diarioGravacoes||diarioConsultaPendente)return;
 if(!manual&&(document.hidden||document.querySelector('dialog[open]')||Date.now()-(state.diarioAtualizadoEm||0)<15000))return;
 const botao=$('atualizarDiario');if(botao)botao.disabled=true;
 try{await loadDaily();}catch(error){show(error.message,true);}
 finally{if(botao)botao.disabled=false;}
}
async function reload(){
 const usuario=state.usuarioId;
 if(!usuario){
  state.alimentos=[];state.diario=[];state.dieta=[];state.medicamentosDieta=[];state.ordemPainel={};state.perfis=[];state.metas={};state.metasStatus='pronto';
  state.diarioStatus='pronto';state.diarioAtualizadoEm=0;diarioCarregadoPara='';++diarioConsultaRevision;
  selectFoods();renderFoodList();renderDiet();renderDaily();fillGoals();return;
 }
 state.metasStatus='carregando';
 if(PAGE==='diario'||PAGE==='dieta'){
  await Promise.all([loadFoods(),loadGoals(),loadDiet(),loadDaily()]);
  if(usuario!==state.usuarioId)return;
  // A última renderização ocorre somente depois de receber as metas e os registros.
  if(PAGE==='diario')renderDaily();
  if(PAGE==='dieta')renderDiet();
 }
 if(IS_CATALOG_PAGE)await loadFoods();
 if(PAGE==='metas')await loadGoals();
}
async function startUsers(){
 const r=await fetch('/api/avn/usuarios',{credentials:'same-origin'});if(!r.ok)throw Error('Não foi possível consultar usuários cadastrados.');const users=await r.json();
 const params=new URLSearchParams(window.location.search);
 const requested=params.get('usuario_id');
 const remembered=localStorage.getItem('avn_nutricao_usuario')||localStorage.getItem('avn_treinos_usuario')||'';
 state.usuarioId=users.some(u=>String(u.id)===requested)?requested:(users.some(u=>String(u.id)===remembered)?remembered:String(users[0]?.id||''));
 $('usuario').innerHTML='<option value="">Selecione usuário</option>'+users.map(u=>`<option value="${u.id}">${esc(u.nome)}</option>`).join('');$('usuario').value=state.usuarioId;
 if(!state.usuarioId){show('Cadastre um usuário na Central AVN antes de registrar alimentos.',true);return;}
 localStorage.setItem('avn_nutricao_usuario',state.usuarioId);await reload();
 if(IS_CATALOG_PAGE){
  const id=params.get('editar');
  if(id&&/^\d+$/.test(id)){
   try{
    const food=state.alimentos.find(f=>String(f.id)===id)||
     await api('/alimentos/'+encodeURIComponent(id)+'?usuarioId='+encodeURIComponent(state.usuarioId));
    if(food?.tipo!==CATALOG_TYPE)throw Error('Este cadastro pertence a outra categoria.');
    fillFood(food);$('modalAlimento').showModal();
   }catch(e){show('Não foi possível abrir o cadastro: '+e.message,true);}
  }
 }
}
let iaTolerancia=10,iaDivergencias=[];
function limparDivergenciasIA(){
 iaDivergencias=[];
 if(PAGE==='alimentos'&&has('divergenciasIA')){
  $('divergenciasIA').hidden=true;
  $('divergenciasIALista').innerHTML='';
 }
}
function diferencaIA(atual,novo){
 if(atual===novo)return 0;
 if(atual===0)return Infinity;
 return Math.abs(novo-atual)/Math.abs(atual)*100;
}
function toleranciaIA(){
 const campo=$('toleranciaIA');
 const raw=String(campo.value??'').trim(),n=Number(raw);
 if(raw!==''&&Number.isFinite(n)&&n>=0&&n<=100)iaTolerancia=n;
 return iaTolerancia;
}
function divergenciasVisiveisIA(){
 const limite=toleranciaIA();
 return iaDivergencias.flatMap(item=>{
  const raw=String($(item.id).value??'').trim(),atual=Number(raw);
  if(raw===''||!Number.isFinite(atual)||atual<0)return [];
  const pct=diferencaIA(atual,item.novo);
  return (pct>limite+1e-9)?[{...item,atual,pct}]:[];
 });
}
function renderDivergenciasIA(){
 const itens=divergenciasVisiveisIA();
 $('divergenciasIA').hidden=!itens.length;
 $('divergenciasIALista').innerHTML=itens.map(({id,label,unit,atual,novo,pct})=>
  '<div class="card stack"><strong>'+esc(label)+'</strong><span>Atual: '+esc(fmt(atual,8))+' '+esc(unit)+' · IA: '+esc(fmt(novo,8))+' '+esc(unit)+'</span><span class="muted">'+(Number.isFinite(pct)?'Diferença: '+esc(fmt(pct,2))+'%':'Valor atual zero; diferença percentual não calculável.')+'</span><div class="avn-row"><button type="button" class="secondary" data-ia-manter="'+esc(id)+'">Manter atual</button><button type="button" class="secondary" data-ia-usar="'+esc(id)+'">Usar valor da IA</button></div></div>'
 ).join('');
}
function compararNutrientesIA(d){
 limparDivergenciasIA();
 for(const [prefix,campos,valores] of [['alim',MACROS,d.macros],['micro',MICRO,d.micros]]){
  for(const [key,label,unit] of campos){
   const id=prefix+'_'+key,campo=$(id),novo=valores?.[key];
   if(typeof novo!=='number'||!Number.isFinite(novo)||novo<0)continue;
   if(String(campo.value??'').trim()===''){campo.value=novo;continue;}
   iaDivergencias.push({id,label,unit,novo});
  }
 }
 renderDivergenciasIA();
}
function configurarIA(){
 if(PAGE==='alimentos'){
  $('toleranciaIA').value=iaTolerancia;
  $('formAlimento').addEventListener('input',e=>{
   const id=e.target?.id||'';
   if(['alimentoNome','alimentoMarca','alimentoPreparo'].includes(id)){limparDivergenciasIA();return;}
   if(id==='toleranciaIA'||iaDivergencias.some(item=>item.id===id))renderDivergenciasIA();
  });
  $('divergenciasIALista').onclick=e=>{
   const botao=e.target.closest('button[data-ia-usar],button[data-ia-manter]');
   if(!botao)return;
   const id=botao.dataset.iaUsar||botao.dataset.iaManter;
   const item=divergenciasVisiveisIA().find(x=>x.id===id);
   if(!item){renderDivergenciasIA();return;}
   if(botao.dataset.iaUsar)$(id).value=item.novo;
   iaDivergencias=iaDivergencias.filter(x=>x.id!==id);
   renderDivergenciasIA();
  };
 }
 if(!window.AVNComparadorAlimentos)throw Error('Comparador nutricional não foi carregado. Atualize a página.');
 window.AVNComparadorAlimentos.iniciar({
  api,send,esc,fmt,MACROS,getMicros:()=>MICRO,
  aplicar(d,fonte){
   // A consulta preenche os nutrientes, mas jamais transforma uma edicao em novo cadastro.
   // Preservar o ID garante que "Salvar alimento" use PUT no registro existente.
   const editando=Boolean(v('alimentoId'));
   const comparar=PAGE==='alimentos'&&fonte==='ia_pesquisa';
   if(!editando&&!comparar){
    fillFood(null);
    $('alimentoNome').value=String(d.nome||d.descricao||'').trim();
    $('alimentoMarca').value=String(d.marca||'');
    $('alimentoPreparo').value=String(d.preparo||'');
   }
   if(comparar&&!editando&&!String(v('alimentoNome')).trim())$('alimentoNome').value=String(d.nome||d.descricao||'').trim();
   state.origemImportacao={fonte,fonte_referencia:fonte==='ia_pesquisa'
    ?(Array.isArray(d.fontes)?d.fontes.find(x=>x.url&&x.url.length<=240)?.url:'')||''
    :String(d.fonteUrl||d.fonte_referencia||'')};
   // Uma nova consulta não apaga dados já informados quando a IA não encontra um valor.
   if(comparar)compararNutrientesIA(d);
   else{
    const preservar=editando&&fonte==='ia_pesquisa';
    for(const [key] of MACROS){const n=d.macros?.[key];if(!preservar||n!=null)$('alim_'+key).value=n??'';}
    for(const [key] of MICRO){const n=d.micros?.[key];if(!preservar||n!=null)$('micro_'+key).value=n??'';}
   }
   if(has('avisoConsultaIA')){
    const aviso=$('avisoConsultaIA'),complemento=d.pesquisa_complementar;
    const incompleta=complemento?.status==='falhou'||complemento?.status==='sem_fontes';
    const semVinculo=d.vinculo_fontes==='nao_vinculado';
    const referencias=(d.referencias_micronutrientes||[]).map(r=>r.descricao).filter(Boolean);
    aviso.hidden=!incompleta&&!semVinculo&&!referencias.length;
    aviso.textContent=[semVinculo?'A composição inicial não está vinculada a uma fonte específica. Confira os valores estimados antes de salvar.':'',incompleta?'Pesquisa complementar não concluída ou sem fontes. Os dados já cadastrados sem novos valores foram preservados.':'',...referencias].filter(Boolean).join(' ');
   }
   if(comparar)show('Consulta concluída. Campos vazios foram preenchidos quando havia dados. Revise as divergências e salve o alimento.');
   else show('Dados de '+({taco:'TACO',usda_fdc:'USDA',ia_pesquisa:'IA'}[fonte]||fonte)+' preenchidos. '+(editando?'O alimento original continuará em edição. Confira os nutrientes e salve para atualizá-lo.':'Confira nome, preparo e nutrientes, depois clique em Salvar alimento.'));
   $('formAlimento').scrollIntoView({behavior:'smooth',block:'start'});
  }
 });
}



function configurarTabelaNutricional(){
 const botao=$('consultarTabelaNutricional'),arquivo=$('arquivoTabelaNutricional');
 const camera=$('arquivoCameraTabelaNutricional'),tirarFoto=$('tirarFotoTabelaNutricional');
 const modal=$('modalTabelaNutricional'),preview=$('imagemTabelaPreview');
 const status=$('statusTabelaNutricional'),resumo=$('resultadoTabelaNutricional');
 const aplicar=$('aplicarTabelaNutricional');
 const analisar=$('analisarTabelaNutricional'),multi=!!analisar;
 const MAX_FOTOS=5,MAX_FOTO=8*1024*1024,MAX_TOTAL=16*1024*1024;
 let resultado=null,controle=null,fotos=[];
 function invalidar(){
  if(controle){controle.abort();controle=null;}
  resultado=null;aplicar.disabled=true;resumo.hidden=true;
 }
 function renderFotos(){
  if(multi){
   preview.replaceChildren();
   for(const [i,item] of fotos.entries()){
    const card=document.createElement('div');
    card.style.cssText='display:flex;flex-direction:column;gap:4px;min-width:0';
    const img=document.createElement('img');
    img.src=item.url;img.alt='Foto '+(i+1);img.style.cssText='width:100%;height:116px;object-fit:contain;border:1px solid #435775;border-radius:8px';
    const remover=document.createElement('button');
    remover.type='button';remover.className='secondary';remover.textContent='Excluir '+(i+1);
    remover.setAttribute('aria-label','Excluir foto '+(i+1));
    remover.onclick=()=>{
     invalidar();URL.revokeObjectURL(item.url);fotos=fotos.filter(f=>f!==item);
     renderFotos();status.textContent=fotos.length?fotos.length+' foto(s) selecionada(s).':'Aguardando imagens.';
    };
    card.append(img,remover);preview.append(card);
   }
   preview.style.display=fotos.length?'grid':'none';
   analisar.disabled=!fotos.length||!!controle;
   analisar.textContent=controle?'Analisando fotos…':'Analisar fotos ('+fotos.length+')';
  }else{
   if(fotos.length)preview.src=fotos[0].url;else preview.removeAttribute('src');
  }
  preview.hidden=!fotos.length;
 }
 function limparFotos(){
  fotos.forEach(f=>URL.revokeObjectURL(f.url));fotos=[];renderFotos();
 }
 function fechar(){invalidar();modal.close();}
 modal.addEventListener('close',()=>{if(modal.open)return;invalidar();limparFotos();});
 $('fecharTabelaNutricional').onclick=fechar;
 $('cancelarTabelaNutricional').onclick=fechar;
 const areaColar=$('areaColarTabelaNutricional');
 botao.onclick=()=>{
  invalidar();limparFotos();arquivo.value='';
  if(camera)camera.value='';
  status.textContent=multi?'Adicione fotos do mesmo rótulo e clique em Analisar fotos.':(camera?'Cole uma imagem, selecione um arquivo ou tire uma foto.':'Cole uma imagem com Ctrl+V ou selecione um arquivo.');
  if(!modal.open)modal.showModal();
  areaColar.focus({preventScroll:true});
 };
 $('selecionarArquivoTabelaNutricional').onclick=()=>{arquivo.value='';arquivo.click();};
 if(camera&&tirarFoto){
  tirarFoto.onclick=()=>{camera.value='';camera.click();};
  camera.onchange=()=>{if(modal.open)adicionarFotos(Array.from(camera.files||[]));};
 }
 areaColar.addEventListener('beforeinput',event=>{
  if(event.inputType!=='insertFromPaste')event.preventDefault();
 });
 modal.addEventListener('paste',event=>{
  if(!modal.open)return;
  event.preventDefault();
  const itens=Array.from(event.clipboardData?.items||[]).filter(i=>i.kind==='file'&&i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);
  const imagens=itens.length?itens:Array.from(event.clipboardData?.files||[]).filter(f=>f.type.startsWith('image/'));
  if(!imagens.length){status.textContent='Não encontrei uma imagem copiada. Copie uma captura de tela ou selecione um arquivo.';return;}
  adicionarFotos(imagens);
 });
 arquivo.onchange=()=>{if(modal.open)adicionarFotos(Array.from(arquivo.files||[]));};
 if(analisar)analisar.onclick=()=>processarFotos();
 function adicionarFotos(imagens){
  if(!imagens.length)return;
  const novas=multi?imagens:imagens.slice(0,1);
  const erros=[];let adicionadas=0;
  for(const foto of novas){
   if(!['image/jpeg','image/png','image/webp'].includes(foto.type)){erros.push('Use imagens JPG, PNG ou WebP.');continue;}
   if(!foto.size||foto.size>MAX_FOTO){erros.push('Cada foto deve ter até 8 MB.');continue;}
   if(multi&&(fotos.length>=MAX_FOTOS||fotos.reduce((n,f)=>n+f.file.size,0)+foto.size>MAX_TOTAL)){erros.push('Limite de 5 fotos e 16 MB no total.');continue;}
   invalidar();if(!multi)limparFotos();
   fotos.push({file:foto,url:URL.createObjectURL(foto)});adicionadas++;
  }
  renderFotos();
  status.textContent=(fotos.length?fotos.length+' foto(s) selecionada(s).':'Aguardando imagens.')+(erros.length?' '+[...new Set(erros)].join(' '):'');
  if(!multi&&adicionadas)processarFotos();
 }
 async function processarFotos(){
  if(!fotos.length||controle||!modal.open)return;
  invalidar();
  status.textContent='Interpretando '+fotos.length+' foto(s) da tabela nutricional…';
  const form=new FormData();for(const {file} of fotos)form.append('imagem',file,file.name||'tabela-nutricional.png');
  const pedido=new AbortController();controle=pedido;renderFotos();
  try{
   const resposta=await fetch(API+'/consulta-ia/tabela-nutricional',{
    method:'POST',credentials:'same-origin',cache:'no-store',body:form,signal:pedido.signal
   });
   if(resposta.redirected&&resposta.url.includes('/login'))
    throw Error('Sessão expirada. Entre novamente no sistema.');
   const dados=await resposta.json().catch(()=>{throw Error('Resposta inválida do servidor.');});
   if(!resposta.ok)throw Error(dados.erro||'Não foi possível ler a tabela nutricional.');
   if(controle!==pedido||!modal.open)return;
   const nutrientes=[
    ...MACROS.map(([codigo,nome,unidade])=>({nome,unidade,valor:dados.macros?.[codigo]})),
    ...MICRO.map(([codigo,nome,unidade])=>({nome,unidade,valor:dados.micros?.[codigo]}))
   ].filter(n=>typeof n.valor==='number'&&Number.isFinite(n.valor)&&n.valor>=0);
   if(!nutrientes.length)throw Error('As imagens não apresentaram valores nutricionais aproveitáveis.');
   resultado=dados;
   $('detalhesTabelaNutricional').textContent=
    (dados.nome?'Alimento identificado: '+dados.nome+' · ':'')+
    (dados.base_original==='porcao'
     ?'Valores convertidos de uma porção de '+fmt(dados.peso_porcao_original_g,2)+' g para 100 g.'
     :'Valores transcritos da coluna por 100 g.');
   $('valoresTabelaNutricional').innerHTML='<table><thead><tr><th>Nutriente</th><th>Por 100 g</th></tr></thead><tbody>'+
    nutrientes.map(n=>'<tr><td>'+esc(n.nome)+'</td><td>'+esc(fmt(n.valor,5))+' '+esc(n.unidade)+'</td></tr>').join('')+'</tbody></table>';
   const alertas=Array.isArray(dados.alertas_validacao)?dados.alertas_validacao.filter(a=>a.nivel!=='informativo'):[];
   $('observacoesTabelaNutricional').textContent=
    (dados.observacoes||'')+
    (alertas.length?' Atenção: '+alertas.map(a=>a.mensagem).join(' '):'');
   resumo.hidden=false;aplicar.disabled=false;
   status.textContent=nutrientes.length+' nutriente(s) identificado(s). Confira e clique em Aplicar para preencher o formulário.';
  }catch(e){
   if(e.name==='AbortError')return;
   if(controle!==pedido)return;
   status.textContent=e.message||'Não foi possível interpretar a tabela.';
   aplicar.disabled=true;resumo.hidden=true;
  }finally{if(controle===pedido){controle=null;renderFotos();}}
 }
 aplicar.onclick=()=>{
  if(!resultado)return;
  const dados=resultado;
  // Não apagar os campos já informados quando um nutriente não foi lido.
  // Preservar também o ID de um alimento que estiver sendo editado.
  for(const [codigo] of MACROS){
   const val=dados.macros?.[codigo];
   if(typeof val==='number'&&Number.isFinite(val)&&val>=0)$('alim_'+codigo).value=val;
  }
  for(const [codigo] of MICRO){
   const val=dados.micros?.[codigo];
   if(typeof val==='number'&&Number.isFinite(val)&&val>=0)$('micro_'+codigo).value=val;
  }
  if(!v('alimentoNome').trim()&&dados.nome)$('alimentoNome').value=dados.nome;
  if(!v('alimentoMarca').trim()&&dados.marca)$('alimentoMarca').value=dados.marca;
  if(!v('alimentoPreparo').trim()&&dados.preparo)$('alimentoPreparo').value=dados.preparo;
  // A foto não é uma pesquisa TACO/USDA/IA com URL de fonte externa.
  state.origemImportacao=null;
  fechar();
  show('Valores da tabela nutricional preenchidos por 100 g. Confira e clique em Salvar alimento.');
  $('formAlimento').scrollIntoView({behavior:'smooth',block:'start'});
 };
}

function microDieta(dados){
 return MICRO.map(([key,nome,unidade])=>({key,nome,unidade,valor:Number(dados.total[key]),parcial:dados.miss[key]>0})).filter(m=>Number.isFinite(m.valor)&&m.valor>0).sort((a,b)=>b.valor-a.valor||a.nome.localeCompare(b.nome,'pt-BR'));
}
function fmtMicroDieta(n){return n>0&&n<0.000001?n.toExponential(2).replace('.',','):fmt(n,9);}
function tabAnaliseDieta(tab){
 for(const t of ['Macros','Micros']){
  const ativo=t.toLowerCase()===tab;
  $('aba'+t+'Dieta').setAttribute('aria-selected',String(ativo));
  $('aba'+t+'Dieta').tabIndex=ativo?0:-1;
  $('painel'+t+'Dieta').hidden=!ativo;
 }
}
function abrirAnaliseNutricionalDieta(){
 const a=aggregate(state.dieta), macros=[
  {nome:'Proteínas',key:'proteinas_g',fator:4,cor:'#60a5fa'},
  {nome:'Carboidratos',key:'carboidratos_g',fator:4,cor:'#fbbf24'},
  {nome:'Gorduras',key:'gorduras_g',fator:9,cor:'#a78bfa'}
 ];
 const energia=macros.reduce((sum,m)=>sum+a.total[m.key]*m.fator,0);
 let anterior=0;
 const gradiente=macros.map(m=>{const p0=energia?anterior/energia*100:0;anterior+=a.total[m.key]*m.fator;return m.cor+' '+p0+'% '+(energia?anterior/energia*100:0)+'%';}).join(',');
 const anel=energia>0?'<div class="avn-meal-ring" role="img" aria-label="Distribuição energética de proteínas, carboidratos e gorduras" style="background:conic-gradient('+gradiente+')"></div>':'<p class="muted">Sem energia conhecida de macronutrientes para o gráfico.</p>';
 $('conteudoMacrosDieta').innerHTML='<p>Energia: <strong>'+(state.dieta.length&&a.miss.kcal===state.dieta.length?'Sem dado':fmt(a.total.kcal,0)+' kcal')+'</strong> · Fibras: '+(state.dieta.length&&a.miss.fibras_g===state.dieta.length?'Sem dado':fmt(a.total.fibras_g,2)+' g')+'</p>'+anel+
  '<div class="avn-meal-legend">'+macros.map(m=>'<div><i style="background:'+m.cor+'"></i>'+esc(m.nome)+': <strong>'+(state.dieta.length&&a.miss[m.key]===state.dieta.length?'Sem dado':fmt(a.total[m.key],2)+' g')+'</strong> · '+(energia?fmt(a.total[m.key]*m.fator*100/energia,1):'0')+'%'+(a.miss[m.key]?' (parcial)':'')+'</div>').join('')+'</div>'+
  (MACROS.some(([key])=>a.miss[key])?'<p class="muted">Os totais podem ser parciais quando faltam dados de alimentos.</p>':'')+
  '<p class="muted">Percentuais por energia: proteínas e carboidratos 4 kcal/g; gorduras 9 kcal/g.</p>';
 const micros=microDieta(a);
 $('conteudoMicrosDieta').innerHTML=micros.length?'<ul class="avn-dieta-micros-lista">'+micros.map(m=>'<li><span>'+esc(m.nome)+(m.parcial?' <small class="avn-dieta-parcial" title="Um ou mais alimentos sem informação deste nutriente">parcial</small>':'')+'</span><strong>'+fmtMicroDieta(m.valor)+' '+esc(m.unidade)+'</strong></li>').join('')+'</ul>'+(micros.some(m=>m.parcial)?'<p class="muted">Parcial: soma dos alimentos com informação conhecida; o valor real pode ser maior.</p>':''):'<p class="muted">Nenhum micronutriente com valor positivo cadastrado.</p>';
 tabAnaliseDieta('macros');$('modalAnaliseDieta').showModal();
}
async function imprimirRelatorioDieta(){
 if(!state.dieta.length&&!state.medicamentosDieta.length){show('Adicione alimentos ou medicamentos à dieta antes de gerar o relatório.',true);return;}
 // Abra a janela durante o clique: aguardar a API antes de abrir seria bloqueado como pop-up.
 const janela=window.open('','_blank');
 if(!janela){show('Permita pop-ups para abrir a impressão do relatório.',true);return;}
 janela.opener=null;
 janela.document.open();
 janela.document.write('<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Preparando dieta · AVN</title></head><body><p>Preparando o relatório da dieta e suas receitas…</p></body></html>');
 janela.document.close();
 try{
  const usuarioId=state.usuarioId;
  const dieta=state.dieta.slice();
  const medicamentos=state.medicamentosDieta.slice();
  const metas={...state.metas};
  const a=aggregate(dieta);
  // Os alimentos do tipo receita são identificados pelo alimento_id registrado no plano.
  // Uma mesma receita (inclusive quando é ingrediente de outra) aparece uma única vez.
  const catalogo=await api('/receitas?usuarioId='+encodeURIComponent(usuarioId));
  if(!Array.isArray(catalogo))throw Error('Não foi possível consultar as receitas cadastradas.');
  if(usuarioId!==state.usuarioId)throw Error('O usuário foi alterado. Gere o relatório novamente.');
  const porAlimento=new Map(catalogo.map(r=>[String(r.alimento_id),r]));
  const identificadas=new Set(),fila=[],detalhes=[];
  const incluirReceita=alimentoId=>{
   const r=porAlimento.get(String(alimentoId));
   if(r&&!identificadas.has(String(r.id))){identificadas.add(String(r.id));fila.push(r);}
  };
  dieta.forEach(i=>incluirReceita(i.alimento_id));
  while(fila.length){
   const lote=fila.splice(0);
   const resultados=await Promise.all(lote.map(r=>api('/receitas/'+encodeURIComponent(r.id)+'?usuarioId='+encodeURIComponent(usuarioId))));
   if(usuarioId!==state.usuarioId)throw Error('O usuário foi alterado. Gere o relatório novamente.');
   for(const receita of resultados){
    if(!Array.isArray(receita.ingredientes))throw Error('Ingredientes incompletos na receita '+(receita.nome||'selecionada')+'.');
    detalhes.push(receita);
    receita.ingredientes.forEach(i=>incluirReceita(i.alimento_id));
   }
  }
  const cores={kcal:'energia',proteinas_g:'proteinas',carboidratos_g:'carboidratos',gorduras_g:'gorduras'};
  const card=(key,label,unit,tipo)=>{
   const goal=metas[key],valida=goal!==null&&goal!==undefined&&goal!==''&&Number.isFinite(Number(goal));
   const semDado=dieta.length>0&&a.miss[key]===dieta.length;
   const parcial=a.miss[key]>0&&!semDado;
   const casas=key==='kcal'?0:1;
   const valor=tipo==='meta'?(valida?fmt(Number(goal),casas)+' '+unit:statusDasMetas()):
    (semDado?'Sem dado':fmt(a.total[key],casas)+' '+unit);
   const excedeu=tipo==='planejado'&&valida&&!semDado&&a.total[key]>Number(goal);
   const saldo=tipo==='planejado'&&valida&&!semDado?Number(goal)-a.total[key]:null;
   const diferenca=saldo===null?'':Math.abs(saldo)<Math.pow(10,-casas)/2?'Meta atingida':
    saldo>0?'Faltam '+fmt(saldo,casas)+' '+unit:'Excedeu '+fmt(-saldo,casas)+' '+unit;
   return '<div class="macro-card macro-'+cores[key]+(excedeu?' excedeu':'')+'"><small>'+
    esc((tipo==='meta'?'Minha meta':'Total planejado')+' · '+label)+'</small><strong>'+esc(valor)+'</strong>'+
    (tipo==='planejado'?(diferenca?'<span class="detalhe">'+esc(diferenca)+(parcial?' · parcial':'')+'</span>':'')+
      (parcial&&!diferenca?'<span class="detalhe">Dados parciais</span>':''):'')+'</div>';
  };
  const grupo=(tipo,titulo)=>'<div class="bloco-resumo"><h2>'+esc(titulo)+'</h2><div class="macro-grid">'+
   MACROS.slice(0,4).map(([key,label,unit])=>card(key,label,unit,tipo)).join('')+'</div></div>';
  const resumo='<section class="resumo-paineis">'+grupo('meta','Minha Meta')+grupo('planejado','Total Planejado')+'</section>';
  const tabela=(coluna,itens)=>'<table><thead><tr><th>'+coluna+'</th><th>Quantidade</th></tr></thead><tbody>'+
   (itens.length?itens.map(i=>'<tr><td>'+esc(i.nome)+'</td><td>'+fmt(i.quantidade_g,2)+' g</td></tr>').join(''):
    '<tr><td colspan="2" class="sem-itens">Nenhum alimento programado</td></tr>')+'</tbody></table>';
  const painel=(nome,coluna,itens,classe)=>'<section class="painel '+classe+'"><h3>'+esc(nome)+'</h3>'+
   tabela(coluna,itens)+'</section>';
  const refeicoes=Object.entries(MEALS).map(([key,nome])=>{
   const itens=dieta.filter(i=>i.refeicao===key);
   const meds=medicamentos.filter(m=>m.refeicao===key);
   if(!itens.length&&!meds.length&&!state.perfis.some(p=>p.refeicao===key))return '';
   const sequencia=itensOrdenadosPainel(key,itens,meds);
   const tabelaMista='<table><thead><tr><th>Item planejado</th><th>Quantidade / Programação</th></tr></thead><tbody>'+
    (sequencia.length?sequencia.map(({tipo,item})=>tipo==='medicamento'
     ?'<tr><td>💊 '+esc(item.medicamento_nome)+(item.apresentacao?' · '+esc(item.apresentacao):'')+'</td><td>'+esc([item.dose_texto,item.horario].filter(Boolean).join(' · ')||'Sem dose/horário informado')+'</td></tr>'
     :'<tr><td>'+esc(item.alimento_nome||'Alimento')+'</td><td>'+fmt(item.quantidade_g,2)+' g</td></tr>'
    ).join(''):'<tr><td colspan="2" class="sem-itens">Nenhum item programado</td></tr>')+'</tbody></table>';
   return '<section class="painel painel-refeicao"><h3>'+esc(nome)+'</h3>'+tabelaMista+'</section>';
  }).join('');
  const receitas=detalhes.length?'<div class="secao-receitas"><h2>Receitas</h2>'+
   detalhes.map(r=>painel(r.nome||'Receita','Ingrediente',
    r.ingredientes.map(i=>({nome:i.nome_snapshot||'Ingrediente',quantidade_g:i.quantidade_g})),'painel-receita')).join('')+'</div>':'';
  const usuario=$('usuario').selectedOptions[0]?.textContent?.trim()||'Usuário AVN';
  const pagina='<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Dieta programada · AVN</title><style>'+
   '@page{size:A4;margin:12mm 13mm}*{box-sizing:border-box}body{font:11px/1.4 Arial,sans-serif;color:#19314b;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}'+
   '.cabecalho{border-bottom:2px solid #145e85;padding-bottom:8px;margin-bottom:10px}.cabecalho h1{font-size:21px;margin:0 0 3px}.cabecalho p{margin:2px 0;font-size:10px;color:#596775}'+
   '.resumo-paineis,.bloco-resumo,.macro-card{break-inside:avoid;page-break-inside:avoid}.bloco-resumo{margin:0 0 10px}.bloco-resumo h2{font-size:13px;margin:0 0 6px}'+
   '.macro-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}.macro-card{min-width:0;min-height:67px;border:1px solid #cedce6;border-top:3px solid #64748b;border-radius:7px;padding:7px 8px;background:#f7fafc}'+
   '.macro-card small{display:block;font-size:9px;color:#455a70;line-height:1.25}.macro-card strong{display:block;font-size:15px;line-height:1.25;margin-top:5px;overflow-wrap:anywhere}.macro-card .detalhe{display:block;font-size:9px;color:#596775;margin-top:4px}'+
   '.macro-energia{border-top-color:#64748b}.macro-proteinas{border-top-color:#60a5fa}.macro-carboidratos{border-top-color:#fbbf24}.macro-gorduras{border-top-color:#a78bfa}.macro-card.excedeu{border-color:#c85353;border-top-color:#c85353}'+
   '.refeicoes{margin-top:5em}.painel{border:1px solid #9fb3c4;border-radius:7px;overflow:hidden;break-inside:avoid;page-break-inside:avoid}'+
   '.painel-refeicao+.painel-refeicao{margin-top:3em}.painel h3{font-size:13px;margin:0;padding:7px 10px;background:#e7f2f7;border-bottom:1px solid #9fb3c4}'+
   '.painel table{width:100%;border-collapse:collapse;table-layout:fixed}.painel th,.painel td{padding:5px 10px;text-align:left;border-bottom:1px solid #e0e8ef;vertical-align:top;overflow-wrap:anywhere}'+
   '.painel tr:last-child td{border-bottom:0}.painel th{font-size:10px;background:#f5f8fb}.painel th:last-child,.painel td:last-child{width:24%;text-align:right;white-space:nowrap}.sem-itens{color:#596775;font-style:italic}'+
   '.secao-receitas{margin-top:3em}.secao-receitas>h2{font-size:17px;margin:0 0 10px;break-after:avoid;page-break-after:avoid}.painel-receita+.painel-receita{margin-top:16px}'+
   '.aviso{font-size:9px;color:#596775;border-top:1px solid #ccd5df;margin-top:20px;padding-top:8px}.no-print{background:#eef4f8;padding:12px;margin-bottom:12px}'+
   '@media print{.no-print{display:none!important}}'+
   '</style></head><body><div class="no-print">Para baixar o relatório em PDF, selecione <strong>Salvar como PDF</strong> na janela de impressão.</div>'+
   '<header class="cabecalho"><h1>Dieta programada · AVN</h1><p>Dieta padrão válida para todos os dias · '+esc(usuario)+'</p><p>Gerado em '+esc(new Date().toLocaleString('pt-BR'))+'</p></header>'+
   resumo+'<div class="refeicoes">'+refeicoes+'</div>'+receitas+
   '<p class="aviso">Quantidades e medicamentos programados, não consumo ou administração confirmados. Os valores nutricionais são estimados somente pelos alimentos cadastrados.</p></body></html>';
  janela.document.open();janela.document.write(pagina);janela.document.close();janela.focus();
  janela.setTimeout(()=>{if(!janela.closed)janela.print();},350);
 }catch(error){
  if(!janela.closed){janela.document.body.textContent='Falha ao preparar o PDF: '+error.message;}
  show('Não foi possível gerar o PDF: '+error.message,true);
 }
}
let editandoConsumoId=null;
// Ordena a contribuição da porção cadastrada na dieta, nunca valores por 100g.
function montarRankingDieta(chave){
 const macro=MACROS.slice(0,4).find(([key])=>key===chave);
 if(!macro)return null;
 const [key,label,unit]=macro;
 const itens=state.dieta.map(item=>{
  const dados=aggregate([item]);
  return {item,valor:dados.miss[key]?null:dados.total[key]};
 }).sort((a,b)=>{
  if(a.valor===null)return b.valor===null?a.item.alimento_nome.localeCompare(b.item.alimento_nome,'pt-BR'):1;
  if(b.valor===null)return -1;
  return b.valor-a.valor||a.item.alimento_nome.localeCompare(b.item.alimento_nome,'pt-BR');
 });
 return {key,label,unit,itens};
}
let rankingDietaAtivo=null;
function posicionarRankingDieta(){
 const resumo=$('resumoDieta');
 if(!resumo)return;
 $('modalRankingDieta').style.setProperty('--avn-ranking-top',Math.max(8,Math.round(resumo.getBoundingClientRect().bottom+10))+'px');
}
function renderRankingDieta(){
 const ranking=montarRankingDieta(rankingDietaAtivo);
 if(!ranking)return;
 $('tituloRankingDieta').textContent='Alimentos com mais '+ranking.label.toLowerCase();
 const total=ranking.itens.reduce((s,x)=>s+(x.valor===null?0:x.valor),0);
 $('conteudoRankingDieta').innerHTML=ranking.itens.length?
  '<p class="muted avn-dieta-ranking-intro">Ajuste as porções em 5 g para acompanhar os totais planejados acima.</p>'+
  '<ol class="avn-dieta-ranking-lista">'+ranking.itens.map(({item,valor},i)=>{
   const percentual=valor===null||total<=0?'':fmt(valor/total*100,1)+'% do total conhecido';
   const bloqueado=ajustandoPesoDieta.has(String(item.id));
   return '<li><div class="avn-dieta-ranking-item" data-dieta-item="'+esc(item.id)+'">'+
    '<span class="avn-dieta-ranking-pos">'+(i+1)+'º</span>'+
    '<div class="avn-dieta-ranking-food"><strong>'+esc(item.alimento_nome)+' <span aria-hidden="true">'+emojiAlimento(item.alimento_nome)+'</span></strong>'+
    '<div class="avn-dieta-pesagem"><small data-peso-dieta>'+fmt(item.quantidade_g,1)+' g</small>'+
    '<button type="button" data-ajustar-peso-dieta="'+esc(item.id)+'" data-variacao-peso="-5" aria-label="Diminuir 5 gramas de '+esc(item.alimento_nome)+'" title="Diminuir 5 g"'+(bloqueado||Number(item.quantidade_g)<=5?' disabled':'')+'>−</button>'+
    '<button type="button" data-ajustar-peso-dieta="'+esc(item.id)+'" data-variacao-peso="5" aria-label="Aumentar 5 gramas de '+esc(item.alimento_nome)+'" title="Aumentar 5 g"'+(bloqueado||Number(item.quantidade_g)+5>10000?' disabled':'')+'>+</button></div>'+
    '<small class="avn-dieta-ranking-refeicao">'+esc(MEALS[item.refeicao]||item.refeicao)+'</small></div>'+
    '<span class="avn-dieta-ranking-valor"><strong>'+(valor===null?'Sem dado':fmt(valor,ranking.key==='kcal'?0:1)+' '+esc(ranking.unit))+'</strong>'+
    (percentual?'<small>'+percentual+'</small>':'')+'</span></div></li>';
  }).join('')+'</ol>':'<p class="muted">Nenhum alimento programado nesta dieta.</p>';
}
function abrirRankingDieta(chave){
 if(!montarRankingDieta(chave)||!has('modalRankingDieta'))return;
 rankingDietaAtivo=chave;
 const topo=$('resumoDieta').getBoundingClientRect().top;
 if(topo>8)window.scrollBy(0,topo-8);
 renderRankingDieta();
 posicionarRankingDieta();
 $('modalRankingDieta').showModal();
}
let rankingDiarioAtivo=null;
function montarRankingDiario(chave){
 const macro=MACROS.slice(0,4).find(([key])=>key===chave);
 if(!macro)return null;
 const [key,label,unit]=macro;
 const itens=state.diario.map(item=>{
  const dados=aggregate([item]);
  return {item,valor:dados.miss[key]?null:dados.total[key]};
 }).sort((a,b)=>{
  if(a.valor===null)return b.valor===null?a.item.alimento_nome.localeCompare(b.item.alimento_nome,'pt-BR'):1;
  if(b.valor===null)return -1;
  return b.valor-a.valor||a.item.alimento_nome.localeCompare(b.item.alimento_nome,'pt-BR');
 });
 return {key,label,unit,itens};
}
function posicionarRankingDiario(){
 const resumo=$('resumoDiario');
 if(!resumo)return;
 $('modalRankingDiario').style.setProperty('--avn-ranking-top',Math.max(8,Math.round(resumo.getBoundingClientRect().bottom+10))+'px');
}
function renderRankingDiario(){
 const ranking=montarRankingDiario(rankingDiarioAtivo);
 if(!ranking)return;
 $('tituloRankingDiario').textContent='Alimentos consumidos com mais '+ranking.label.toLowerCase();
 const total=ranking.itens.reduce((s,x)=>s+(x.valor===null?0:x.valor),0);
 $('conteudoRankingDiario').innerHTML=ranking.itens.length?
  '<p class="muted avn-dieta-ranking-intro">Ajuste as porções consumidas em 5 g e acompanhe os totais acima. Os valores são da data selecionada.</p>'+
  '<ol class="avn-dieta-ranking-lista">'+ranking.itens.map(({item,valor},i)=>{
   const percentual=valor===null||total<=0?'':fmt(valor/total*100,1)+'% do total conhecido';
   const bloqueado=ajustandoPesoDiario.has(String(item.id));
   return '<li><div class="avn-dieta-ranking-item" data-diario-item="'+esc(item.id)+'">'+
    '<span class="avn-dieta-ranking-pos">'+(i+1)+'º</span>'+
    '<div class="avn-dieta-ranking-food"><strong>'+esc(item.alimento_nome)+' <span aria-hidden="true">'+emojiAlimento(item.alimento_nome)+'</span></strong>'+
    '<div class="avn-dieta-pesagem"><small data-peso-diario>'+fmt(item.quantidade_g,1)+' g consumidos</small>'+
    '<button type="button" data-ajustar-peso-diario="'+esc(item.id)+'" data-variacao-peso="-5" aria-label="Diminuir 5 gramas de '+esc(item.alimento_nome)+'" title="Diminuir 5 g"'+(bloqueado||Number(item.quantidade_g)<=5?' disabled':'')+'>−</button>'+
    '<button type="button" data-ajustar-peso-diario="'+esc(item.id)+'" data-variacao-peso="5" aria-label="Aumentar 5 gramas de '+esc(item.alimento_nome)+'" title="Aumentar 5 g"'+(bloqueado||Number(item.quantidade_g)+5>10000?' disabled':'')+'>+</button></div>'+
    '<small class="avn-dieta-ranking-refeicao">'+esc(MEALS[item.refeicao]||item.refeicao)+'</small></div>'+
    '<span class="avn-dieta-ranking-valor"><strong>'+(valor===null?'Sem dado':fmt(valor,ranking.key==='kcal'?0:1)+' '+esc(ranking.unit))+'</strong>'+
    (percentual?'<small>'+percentual+'</small>':'')+'</span></div></li>';
  }).join('')+'</ol>':'<p class="muted">Nenhum alimento consumido nesta data.</p>';
}
function abrirRankingDiario(chave){
 if(!montarRankingDiario(chave)||!has('modalRankingDiario'))return;
 rankingDiarioAtivo=chave;
 const topo=$('resumoDiario').getBoundingClientRect().top;
 if(topo>8)window.scrollBy(0,topo-8);
 renderRankingDiario();
 posicionarRankingDiario();
 $('modalRankingDiario').showModal();
}
function abrirMacroRefeicao(refeicao,tipo){
 const itens=(tipo==='dieta'?state.dieta:state.diario).filter(i=>i.refeicao===refeicao);
 if(!itens.length)return;
 exibirModalMacros(itens,(MEALS[refeicao]||refeicao)+' · '+(tipo==='dieta'?'Dieta programada':'Consumo real'));
}
function abrirMacroAlimento(id){
 const item=state.dieta.find(i=>String(i.id)===String(id));
 if(!item)return;
 exibirModalMacros([item],item.alimento_nome+' · '+fmt(item.quantidade_g,1)+' g · Dieta programada');
}
function exibirModalMacros(itens,titulo){
 const a=aggregate(itens),p=a.total.proteinas_g*4,c=a.total.carboidratos_g*4,g=a.total.gorduras_g*9;
 const partes=[['Proteínas',p,a.total.proteinas_g,'#2782ac'],['Carboidratos',c,a.total.carboidratos_g,'#efaa4b'],['Gorduras',g,a.total.gorduras_g,'#65ad88']];
 const total=p+c+g;let pos=0;
 const cor=partes.map(x=>{const inicio=total?pos/total*100:0;pos+=x[1];return x[3]+' '+inicio+'% '+(total?pos/total*100:0)+'%';}).join(',');
 $('tituloMacros').textContent=titulo;
 const valor=(chave,unidade,casas=1)=>a.miss[chave]===itens.length?'Sem dado':fmt(a.total[chave],casas)+' '+unidade+(a.miss[chave]?'*':'');
 $('conteudoMacros').innerHTML='<p>Energia: '+valor('kcal','kcal',0)+' · Fibras: '+valor('fibras_g','g')+'</p>'+
 (total>0?'<div class="avn-meal-ring" role="img" aria-label="Distribuição energética dos macros" style="background:conic-gradient('+cor+')"></div>':'<p class="muted">Sem dados suficientes para gerar o gráfico.</p>')+
 '<div class="avn-meal-legend">'+partes.map(x=>'<div><i style="background:'+x[3]+'"></i>'+x[0]+': '+(a.miss[{Proteínas:'proteinas_g',Carboidratos:'carboidratos_g',Gorduras:'gorduras_g'}[x[0]]]===itens.length?'Sem dado':fmt(x[2])+' g')+' ('+(total?fmt(x[1]*100/total,1):0)+'%)</div>').join('')+'</div>'+
 (['kcal','proteinas_g','carboidratos_g','gorduras_g','fibras_g'].some(k=>a.miss[k])?'<p class="muted">Alguns alimentos não têm todos os valores nutricionais informados.</p>':'');
 $('modalMacros').showModal();
}

// Mover o registro entre refeições sem recriá-lo ou recalcular seus dados nutricionais.
function configurarMudancaRefeicao(){
 if(PAGE!=='diario'&&PAGE!=='dieta')return;
 const modal=document.createElement('dialog');
 modal.id='modalMudarRefeicao';
 modal.className='avn-dialog avn-mudar-refeicao-modal';
 modal.setAttribute('aria-labelledby','tituloMudarRefeicao');
 modal.innerHTML='<div class="modal-head"><h3 id="tituloMudarRefeicao">Mudar refeição</h3></div>'+
  '<form id="formMudarRefeicao" class="stack">'+
   '<p class="avn-mudar-alimento"><strong id="nomeMudarRefeicao"></strong></p>'+
   '<p class="avn-mudar-peso"><b>Quantidade / peso:</b> <span id="pesoMudarRefeicao"></span> g</p>'+
   '<div id="macrosMudarRefeicao"></div>'+
   '<p class="muted">Refeição atual: <strong id="origemMudarRefeicao"></strong></p>'+
   '<label class="avn-field">Nova refeição<select id="destinoMudarRefeicao" required></select></label>'+
   '<div class="modal-actions"><button type="button" class="secondary" id="cancelarMudarRefeicao">Cancelar</button>'+
   '<button type="submit" class="primary" id="salvarMudarRefeicao" disabled>Salvar</button></div>'+
  '</form>';
 document.querySelector('main')?.append(modal);
 let selecionado=null;
 const destino=$('destinoMudarRefeicao'),salvar=$('salvarMudarRefeicao');
 $('cancelarMudarRefeicao').onclick=()=>modal.close();
 modal.addEventListener('close',()=>{selecionado=null;salvar.disabled=true;});
 destino.addEventListener('change',()=>{salvar.disabled=!destino.value;});
 document.addEventListener('click',e=>{
  const botao=e.target.closest('[data-mudar-refeicao]');
  if(!botao)return;
  e.preventDefault();
  const item=(PAGE==='diario'?state.diario:state.dieta).find(i=>String(i.id)===botao.dataset.mudarRefeicao);
  if(!item||!state.usuarioId)return;
  selecionado={id:String(item.id),usuarioId:state.usuarioId,data:state.data};
  $('nomeMudarRefeicao').textContent=item.alimento_nome;
  $('pesoMudarRefeicao').textContent=fmt(item.quantidade_g);
  $('macrosMudarRefeicao').innerHTML=resumoMacrosDoAlimento(item,item.quantidade_g);
  $('origemMudarRefeicao').textContent=MEALS[item.refeicao]||item.refeicao;
  destino.innerHTML='<option value="">Selecione a refeição de destino</option>'+
   Object.entries(MEALS).filter(([id])=>id!==item.refeicao)
    .map(([id,nome])=>'<option value="'+esc(id)+'">'+esc(nome)+'</option>').join('');
  destino.value='';
  salvar.disabled=true;
  modal.showModal();
  destino.focus();
 });
 $('formMudarRefeicao').onsubmit=async e=>{
  e.preventDefault();
  if(!selecionado||!destino.value||!MEALS[destino.value])return;
  const atual=selecionado;
  if(atual.usuarioId!==state.usuarioId||(PAGE==='diario'&&atual.data!==state.data)){
   show('Os dados mudaram. Abra novamente o alimento para transferi-lo.',true);modal.close();return;
  }
  salvar.disabled=true;$('cancelarMudarRefeicao').disabled=true;
  try{
   userGuard();
   if(PAGE==='diario'){
    await send('/diario/'+encodeURIComponent(atual.usuarioId)+'/'+encodeURIComponent(atual.id)+'/refeicao','PATCH',
      {refeicao:destino.value,data:atual.data});
    modal.close();
    if($('modalRankingDiario')?.open)$('modalRankingDiario').close();
    await loadDaily();
   }else{
    await send('/dieta/'+encodeURIComponent(atual.usuarioId)+'/itens/'+encodeURIComponent(atual.id)+'/refeicao','PATCH',
      {refeicao:destino.value});
    modal.close();
    if($('modalRankingDieta')?.open)$('modalRankingDieta').close();
    await loadDiet();
   }
   show('Alimento transferido para '+MEALS[destino.value]+'.');
  }catch(err){show(err.message,true);}
  finally{$('cancelarMudarRefeicao').disabled=false;salvar.disabled=!destino.value||!modal.open;}
 };
}

function ativarAbaDiario(aba,focar=false){
 const tabs=[...document.querySelectorAll('#modalAdicionarDiario [role="tab"]')];
 for(const tab of tabs){
  const ativa=tab.dataset.abaDiario===aba;
  tab.setAttribute('aria-selected',String(ativa));
  tab.tabIndex=ativa?0:-1;
  $(tab.getAttribute('aria-controls')).hidden=!ativa;
  if(ativa&&focar)tab.focus();
 }
}
function events(){
 configurarMudancaRefeicao();
 if(has('fecharMacros')){
  $('fecharMacros').onclick=()=>$('modalMacros').close();
  document.addEventListener('click',e=>{
   const ranking=e.target.closest('[data-ranking-dieta]');
   if(PAGE==='dieta'&&ranking){e.preventDefault();abrirRankingDieta(ranking.dataset.rankingDieta);return;}
   const rankingDiario=e.target.closest('[data-ranking-diario]');
   if(PAGE==='diario'&&rankingDiario){e.preventDefault();abrirRankingDiario(rankingDiario.dataset.rankingDiario);return;}
   const alimento=e.target.closest('[data-macro-food]');
   if(PAGE==='dieta'&&alimento){e.preventDefault();abrirMacroAlimento(alimento.dataset.macroFood);return;}
   const refeicao=e.target.closest('[data-macro-meal]');
   if(refeicao){e.preventDefault();abrirMacroRefeicao(refeicao.dataset.macroMeal,refeicao.dataset.macroSource);}
  });
}

 $('usuario').onchange=async()=>{if($('modalMudarRefeicao')?.open)$('modalMudarRefeicao').close();if(PAGE==='diario'&&$('modalRankingDiario').open)$('modalRankingDiario').close();if(PAGE==='dieta'){invalidarImportacaoDieta(true);dietaCatalogoImportacao=[];}limparBuscaAlimento('diarioAlimento');limparBuscaAlimento('dietaAlimento');state.usuarioId=v('usuario');metaPendente=null;historicoMetas=[];if(has('modalCalculadoraGkg')&&$('modalCalculadoraGkg').open)$('modalCalculadoraGkg').close();if(has('modalHistoricoMetas')&&$('modalHistoricoMetas').open)$('modalHistoricoMetas').close();localStorage.setItem('avn_nutricao_usuario',state.usuarioId);try{await reload();}catch(e){show(e.message,true);}};
 if(PAGE==='diario'){
 if(has('atualizarDiario'))$('atualizarDiario').onclick=()=>atualizarDiarioSalvo(true);
 window.addEventListener('focus',()=>atualizarDiarioSalvo());
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)atualizarDiarioSalvo();});
 $('fecharRankingDiario').onclick=()=>$('modalRankingDiario').close();
 $('modalRankingDiario').addEventListener('close',()=>{rankingDiarioAtivo=null;});
 $('conteudoRankingDiario').addEventListener('click',e=>{
  const botao=e.target.closest('[data-ajustar-peso-diario]');
  if(botao){e.preventDefault();ajustarPesoDiario(botao);}
 });
 window.addEventListener('resize',()=>{if($('modalRankingDiario').open)posicionarRankingDiario();});
 configurarPesoReceitaDiario();
 $('abrirModalDiario').onclick=()=>{$('modalAdicionarDiario').showModal();limparCamposInclusaoAlimento('diarioAlimento','diarioGramas');};
 $('fecharModalDiario').onclick=()=>$('modalAdicionarDiario').close();
 $('modalAdicionarDiario').addEventListener('close',()=>ativarAbaDiario('avulso'));
 const abasDiario=[...document.querySelectorAll('#modalAdicionarDiario [role="tab"]')];
 abasDiario.forEach((tab,indice)=>{
  tab.addEventListener('click',()=>ativarAbaDiario(tab.dataset.abaDiario));
  tab.addEventListener('keydown',e=>{
   let proxima=null;
   if(e.key==='ArrowRight')proxima=(indice+1)%abasDiario.length;
   if(e.key==='ArrowLeft')proxima=(indice-1+abasDiario.length)%abasDiario.length;
   if(e.key==='Home')proxima=0;
   if(e.key==='End')proxima=abasDiario.length-1;
   if(proxima===null)return;
   e.preventDefault();
   ativarAbaDiario(abasDiario[proxima].dataset.abaDiario,true);
  });
 });
 $('fecharEdicaoConsumo').onclick=()=>$('modalEditarConsumo').close();
 $('listaDiario').addEventListener('click',e=>{
  const ajuste=e.target.closest('[data-ajustar-peso-diario]');
   if(ajuste){e.preventDefault();ajustarPesoDiario(ajuste);return;}
   const botao=e.target.closest('[data-edit-consumo]');if(!botao)return;
  const item=state.diario.find(i=>String(i.id)===botao.dataset.editConsumo);
  if(!item)return;editandoConsumoId=item.id;
  $('nomeEdicaoConsumo').textContent=item.alimento_nome;
  $('gramasEdicaoConsumo').value=item.quantidade_g;
  const foods=state.alimentos.map(f=>'<option value="'+esc(f.id)+'">'+esc(f.nome)+'</option>').join('');
  $('alimentoEdicaoConsumo').innerHTML=(!state.alimentos.some(f=>String(f.id)===String(item.alimento_id))?
   '<option value="'+esc(item.alimento_id)+'">'+esc(item.alimento_nome)+' (atual)</option>':'')+foods;
  $('alimentoEdicaoConsumo').value=item.alimento_id;
  $('refeicaoEdicaoConsumo').innerHTML=Object.entries(MEALS).map(([id,nome])=>'<option value="'+esc(id)+'">'+esc(nome)+'</option>').join('');
  $('refeicaoEdicaoConsumo').value=item.refeicao;
  $('modalEditarConsumo').showModal();
 });
 $('formEditarConsumo').onsubmit=async e=>{e.preventDefault();try{
  userGuard();const peso=Number(v('gramasEdicaoConsumo'));
  if(!editandoConsumoId||!Number.isFinite(peso)||peso<=0||peso>10000)throw Error('Peso inválido.');
  const anterior=state.diario.find(i=>String(i.id)===String(editandoConsumoId));
  const alimento_id=v('alimentoEdicaoConsumo'),refeicao=v('refeicaoEdicaoConsumo');
  const dados={quantidade_g:peso,refeicao};
  if(String(anterior?.alimento_id)!==String(alimento_id))dados.alimento_id=alimento_id;
  await send('/diario/'+state.usuarioId+'/'+editandoConsumoId,'PUT',dados);
  $('modalEditarConsumo').close();await loadDaily();show('Pesagem do consumo atualizada.');
 }catch(err){show(err.message,true);}};

 $('dataDiario').onchange=async()=>{if($('modalMudarRefeicao')?.open)$('modalMudarRefeicao').close();if($('modalRankingDiario').open)$('modalRankingDiario').close();state.data=v('dataDiario');$('refeicaoPlanejada').value='';try{await Promise.all([loadDaily(),loadDiet()]);}catch(e){show(e.message,true);}};
 // Reaproveita a mesma atualização da seleção manual, inclusive na troca de meses e anos.
 const navegarDiaDiario=passo=>{
  const campo=$('dataDiario'),valor=campo.value||state.data;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(valor))return;
  const data=new Date(valor+'T12:00:00Z');
  if(Number.isNaN(data.getTime()))return;
  data.setUTCDate(data.getUTCDate()+passo);
  campo.value=data.toISOString().slice(0,10);
  campo.dispatchEvent(new Event('change',{bubbles:true}));
 };
 $('diaAnterior').onclick=()=>navegarDiaDiario(-1);
 $('diaSeguinte').onclick=()=>navegarDiaDiario(1);
 $('formDiario').onsubmit=async e=>{e.preventDefault();try{userGuard();if(!v('diarioAlimento'))throw Error('Escolha um alimento.');await send('/diario/'+state.usuarioId,'POST',{data:state.data,alimento_id:v('diarioAlimento'),refeicao:v('diarioRefeicao'),quantidade_g:Number(v('diarioGramas'))});await loadDaily();$('modalAdicionarDiario').close();show('Alimento registrado no diário.');}catch(err){show(err.message,true);}};
 $('refeicaoPlanejada').onchange=renderPlannedMeal;
 $('registrarRefeicao').onclick=registrarRefeicaoPlanejada;
 }
 if(PAGE==='dieta'){
 $('fecharRankingDieta').onclick=()=>$('modalRankingDieta').close();
 $('modalRankingDieta').addEventListener('close',()=>{rankingDietaAtivo=null;});
 $('conteudoRankingDieta').addEventListener('click',e=>{
  const botao=e.target.closest('[data-ajustar-peso-dieta]');
  if(botao){e.preventDefault();ajustarPesoDieta(botao);}
 });
 window.addEventListener('resize',()=>{if($('modalRankingDieta').open)posicionarRankingDieta();});
 configurarPesoReceitaInclusaoDieta();
 $('abrirModalDieta').onclick=()=>{$('modalAdicionarDieta').showModal();limparCamposInclusaoAlimento('dietaAlimento','dietaGramas');};
 $('abrirModalMedicamentoDieta').onclick=()=>abrirModalMedicamentoDieta();
 $('fecharModalMedicamentoDieta').onclick=()=>$('modalMedicamentoDieta').close();
 $('formMedicamentoDieta').onsubmit=async e=>{
  e.preventDefault();
  try{
   userGuard();
   const id=v('dietaMedicamentoItemId');
   const dados={medicamento_id:v('dietaMedicamento'),refeicao:v('dietaMedicamentoRefeicao'),
    dose_texto:v('dietaMedicamentoDose'),horario:v('dietaMedicamentoHorario')};
   const botao=$('salvarMedicamentoDieta');botao.disabled=true;
   try{
    await send('/dieta/'+state.usuarioId+'/medicamentos'+(id?'/'+encodeURIComponent(id):''),id?'PUT':'POST',dados);
    $('modalMedicamentoDieta').close();
    await loadDiet();show('Medicamento salvo na dieta programada.');
   }finally{botao.disabled=false;}
  }catch(err){show(err.message,true);}
 };
  $('listaDieta').addEventListener('click',async e=>{
   const peso=e.target.closest('[data-ajustar-peso-dieta]');
   if(peso){e.preventDefault();ajustarPesoDieta(peso);return;}
   const mover=e.target.closest('[data-mover-dieta]');
   if(mover){e.preventDefault();moverItemPainelDieta(mover);return;}
   const moverMedicamento=e.target.closest('[data-mover-medicamento]');
   if(moverMedicamento){e.preventDefault();moverItemPainelDieta(moverMedicamento);return;}
   const botao=e.target.closest('[data-adicionar-refeicao]');
   if(botao){e.preventDefault();abrirModalAdicionarNaRefeicao(botao.dataset.adicionarRefeicao);return;}
   const novoMedicamento=e.target.closest('[data-adicionar-medicamento-refeicao]');
   if(novoMedicamento){e.preventDefault();abrirModalMedicamentoDieta(novoMedicamento.dataset.adicionarMedicamentoRefeicao);return;}
   const editarMedicamento=e.target.closest('[data-editar-medicamento]');
   if(editarMedicamento){e.preventDefault();const item=state.medicamentosDieta.find(m=>String(m.id)===editarMedicamento.dataset.editarMedicamento);if(item)abrirModalMedicamentoDieta(item.refeicao,item);return;}
   const excluirMedicamento=e.target.closest('[data-excluir-medicamento]');
   if(excluirMedicamento){
    e.preventDefault();if(!confirm('Excluir este medicamento da dieta programada? O cadastro do medicamento será preservado.'))return;
    try{
     await send('/dieta/'+state.usuarioId+'/medicamentos/'+encodeURIComponent(excluirMedicamento.dataset.excluirMedicamento),'DELETE');
     await loadDiet();show('Medicamento removido da dieta programada.');
    }catch(err){show(err.message,true);}
   }
  });
  $('fecharModalAdicionarRefeicaoDieta').onclick=()=>$('modalAdicionarRefeicaoDieta').close();
  $('modalAdicionarRefeicaoDieta').addEventListener('close',devolverFormularioDieta);
  $('abrirAnaliseDieta').onclick=abrirAnaliseNutricionalDieta;
  $('imprimirDieta').onclick=imprimirRelatorioDieta;
  $('fecharAnaliseDieta').onclick=()=>$('modalAnaliseDieta').close();
  $('abaMacrosDieta').onclick=()=>tabAnaliseDieta('macros');
  $('abaMicrosDieta').onclick=()=>tabAnaliseDieta('micros');
  ['abaMacrosDieta','abaMicrosDieta'].forEach(id=>$(id).addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const tab=e.key==='ArrowLeft'||e.key==='Home'?'macros':'micros';tabAnaliseDieta(tab);$(tab==='macros'?'abaMacrosDieta':'abaMicrosDieta').focus();}));
 $('fecharModalDieta').onclick=()=>$('modalAdicionarDieta').close();
 $('dietaRefeicao').onchange=()=>{invalidarImportacaoDieta();destinoImportacaoDieta();};
 $('dietaTextoIngredientes').oninput=()=>invalidarImportacaoDieta();
 $('dietaInterpretarIngredientes').onclick=interpretarIngredientesDieta;
 $('dietaAplicarImportacao').onclick=aplicarIngredientesDieta;
 destinoImportacaoDieta();
 $('formDieta').onsubmit=async e=>{e.preventDefault();try{userGuard();if(!v('dietaAlimento'))throw Error('Escolha um alimento.');await send('/dieta/'+state.usuarioId+'/itens','POST',{alimento_id:v('dietaAlimento'),refeicao:v('dietaRefeicao'),quantidade_g:Number(v('dietaGramas'))});await loadDiet();const dialogo=$('modalAdicionarRefeicaoDieta').open?$('modalAdicionarRefeicaoDieta'):$('modalAdicionarDieta');dialogo.close();show('Item adicionado à programação.');}catch(err){show(err.message,true);}};
 }
 if(IS_CATALOG_PAGE){
 $('abrirModalAlimento').onclick=()=>{fillFood(null);$('modalAlimento').showModal();};
 $('fecharModalAlimento').onclick=()=>$('modalAlimento').close();
 $('buscaAlimento').oninput=renderFoodList;
 $('limparAlimento').onclick=()=>fillFood(null);
 if(PAGE!=='medicamentos'){
  configurarIA();
  configurarTabelaNutricional();
 }
 $('buscaMicroAlimento').oninput=()=>filtrarNutrientes('camposMicros','buscaMicroAlimento');

 $('formAlimento').onsubmit=async e=>{e.preventDefault();try{
 userGuard();const id=v('alimentoId');const b={usuarioId:state.usuarioId,tipo:CATALOG_TYPE,nome:v('alimentoNome'),marca:v('alimentoMarca'),preparo:v('alimentoPreparo'),porcao_nome:v('porcaoNome'),porcao_gramas:numberOrNull('porcaoGramas'),micronutrientes_100g:getMicros('micro')};
 for(const [key] of MACROS)b[key+'_100g']=numberOrNull('alim_'+key);
 if(!id&&state.origemImportacao)Object.assign(b,state.origemImportacao);
 await send('/alimentos'+(id?'/'+id:''),id?'PUT':'POST',b);fillFood(null);$('modalAlimento').close();await loadFoods();show(CATALOG_LABEL.charAt(0).toUpperCase()+CATALOG_LABEL.slice(1)+' salvo.');
 }catch(err){show(err.message,true);}};
 }
 if(PAGE==='metas'){
 $('abaCaloriasMetas').onclick=()=>selecionarAbaMetas('calorias');
 $('abaMicrosMetas').onclick=()=>selecionarAbaMetas('micros');
 for(const tab of [$('abaCaloriasMetas'),$('abaMicrosMetas')])tab.addEventListener('keydown',e=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
  e.preventDefault();selecionarAbaMetas(e.key==='ArrowRight'||e.key==='End'?'micros':'calorias',true);
 });
 $('abrirCalculadoraGkg').onclick=()=>abrirCalculadoraGkg().catch(e=>show(e.message,true));
 $('fecharCalculadoraGkg').onclick=()=>$('modalCalculadoraGkg').close();
 for(const id of ['pesoCalculadoraGkg','gkgProteinas','gkgCarboidratos','gkgGorduras'])
  $(id).addEventListener('input',calcularPreviaGkg);
 $('aplicarCalculadoraGkg').onclick=aplicarCalculadoraGkg;
 $('abrirHistoricoMetas').onclick=()=>abrirHistoricoMetas().catch(e=>show(e.message,true));
 $('fecharHistoricoMetas').onclick=()=>$('modalHistoricoMetas').close();
 $('listaHistoricoMetas').addEventListener('click',e=>{
  const botao=e.target.closest('[data-restaurar-meta]');if(botao)restaurarMeta(botao.dataset.restaurarMeta);
 });
 $('camposMetas').addEventListener('input',()=>{metaPendente=null;atualizarResumoEnergiaMetas();});
 $('abrirSugestaoMetas').onclick=()=>{try{userGuard();$('resultadoSugestaoMetas').textContent='';$('aplicarSugestaoMetas').hidden=true;$('modalSugestaoMetas').showModal();}catch(e){show(e.message,true);}};
 $('fecharSugestaoMetas').onclick=()=>$('modalSugestaoMetas').close();
 $('gerarSugestaoMetas').onclick=async()=>{
  const botao=$('gerarSugestaoMetas');botao.disabled=true;$('resultadoSugestaoMetas').textContent='Consultando suas medições e o assistente de IA…';
  $('aplicarSugestaoMetas').hidden=true;state.sugestaoMetas=null;
  try{
   userGuard();const resultado=await send('/metas/'+state.usuarioId+'/sugerir-ia','POST',{objetivo:v('objetivoMetasIA'),atividade:v('atividadeMetasIA')});
   state.sugestaoMetas=resultado.metas;const m=resultado.metas;
   $('resultadoSugestaoMetas').innerHTML='<div class="avn-meal-legend">'+MACROS.map(([key,nome,unidade])=>'<div><strong>'+esc(nome)+'</strong>: '+fmt(m[key],1)+' '+esc(unidade)+'</div>').join('')+'</div>'+
    '<p>'+esc(resultado.explicacao)+'</p><p class="muted">'+esc(resultado.aviso)+'</p>';
   $('aplicarSugestaoMetas').hidden=false;
  }catch(error){$('resultadoSugestaoMetas').textContent=error.message;}
  finally{botao.disabled=false;}
 };
 $('aplicarSugestaoMetas').onclick=()=>{
  if(!state.sugestaoMetas)return;for(const [key] of MACROS)$('meta_'+key).value=state.sugestaoMetas[key];
  metaPendente={origem:'ia'};atualizarResumoEnergiaMetas();
  $('modalSugestaoMetas').close();show('Sugestão preenchida. Confira e clique em Salvar metas para confirmar.');
 };
 $('buscaMicroMetas').oninput=()=>filtrarNutrientes('camposMicroMetas','buscaMicroMetas');
 $('formMetas').onsubmit=async e=>{e.preventDefault();try{userGuard();const b={micros:getMicros('metamicro'),...(metaPendente||{origem:'manual'})};for(const [key] of MACROS)b[key]=numberOrNull('meta_'+key);await send('/metas/'+state.usuarioId,'PUT',b);metaPendente=null;await loadGoals();renderDaily();show('Metas salvas e registradas no histórico.');}catch(err){show(err.message,true);}}; }
}
window.AVNNutricaoInterno={state,MEALS,esc,fmt,localDate,show,api,send,loadFoods,loadDiet,loadDaily,renderDiet,renderDaily,userGuard,resumoMacrosDoAlimento,aggregate,conferirEnergia,resumoMetaDupla,atualizarDiarioSalvo};
async function init(){try{await loadNutrients();inputs();const dataUrl=new URLSearchParams(window.location.search).get('data');state.data=PAGE==='diario'&&/^\d{4}-\d{2}-\d{2}$/.test(dataUrl||'')?dataUrl:localDate();if(has('dataDiario'))$('dataDiario').value=state.data;state.dias=diaSemana(state.data);events();await startUsers();}catch(e){show(e.message,true);}}
init();
})();
