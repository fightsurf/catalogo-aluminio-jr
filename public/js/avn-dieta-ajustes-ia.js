/* AVN · Ajustes com IA: prévia de dieta completa ou ajuste das porções atuais. */
(()=>{
'use strict';
if(document.body.dataset.nutricaoPagina!=='dieta')return;
const core=window.AVNNutricaoInterno;
if(!core)return;
const {state,send,loadDiet,show,esc,fmt,MEALS}=core;
const $=id=>document.getElementById(id);
const MACROS=[['kcal','Energia','kcal'],['proteinas_g','Proteínas','g'],
 ['carboidratos_g','Carboidratos','g'],['gorduras_g','Gorduras','g'],['fibras_g','Fibras','g']];
const modal=$('modalAjustesDietaIA'),campo=$('ajustesIaInstrucoes');
let usuario='',aplicadas=[],resultado=null,previa=null,revisao=0;
let original=null,opcoes=[],teste=null;
let analisando=false,gerando=false,salvando=false;
// Cada modo mantém a sua simulação. Descartar respostas de outra abertura ou usuário.
const vigente=id=>id===revisao&&modal.open&&usuario===state.usuarioId;
const enviar=(rota,dados)=>send('/dieta/'+encodeURIComponent(usuario)+'/ajustes-ia/'+rota,'POST',dados);
function status(texto,erro=false,completa=false){
 const el=$(completa?'ajustesIaGeracaoStatus':'ajustesIaStatus');
 if(erro&&!el.parentElement.hidden)modal.scrollTop=0;
 el.textContent=texto||'';el.classList.toggle('erro',erro);
}
function controles(){
 $('fecharAjustesDietaIA').disabled=salvando;
 $('ajustesIaCompleta').disabled=salvando;
 $('ajustesIaPorcoes').disabled=salvando;
 campo.disabled=gerando||salvando;
 $('ajustesIaGerar').disabled=gerando||salvando;
 $('ajustesIaGerar').textContent=gerando?'Gerando…':previa?'Gerar outra dieta':'Gerar dieta';
 $('ajustesIaSalvarGerada').disabled=gerando||salvando||!previa?.pode_salvar;
 $('ajustesIaSalvarGerada').textContent=teste?'Cadastrar e incluir':'Salvar dieta programada';
 $('ajustesIaVoltar').hidden=!teste;
 $('ajustesIaVoltar').disabled=salvando;
 $('ajustesIaOpcoes').querySelectorAll('button').forEach(b=>b.disabled=salvando);
 const ocupado=analisando||salvando;
 $('ajustesIaSalvar').disabled=ocupado||!aplicadas.length;
 $('ajustesIaReanalisar').disabled=ocupado;
 $('ajustesIaReiniciar').disabled=ocupado||!aplicadas.length;
 $('ajustesIaAnalise').querySelectorAll('[data-aplicar],[data-desfazer]').forEach(btn=>btn.disabled=ocupado);
}
function comparar(linhas){
 return '<table class="avn-ajustes-tabela" aria-label="Comparação com as metas do dia">'+
  '<thead><tr><th scope="col">Nutriente</th><th scope="col">Meta</th><th scope="col">Planejado</th><th scope="col">Diferença</th></tr></thead><tbody>'+
  linhas.map(({nome,unidade,meta,atual,casas=3})=>{
   const valor=n=>n==null?'—':fmt(n,casas);
   const delta=meta>0&&atual!=null?Number((atual-meta).toFixed(casas)):null;
   return '<tr><th scope="row">'+esc(nome)+' <small>('+esc(unidade)+')</small></th><td>'+(meta>0?valor(meta):'—')+'</td>'+
    '<td>'+valor(atual)+'</td><td>'+(delta>0?'+':'')+valor(delta)+'</td></tr>';
  }).join('')+'</tbody></table>';
}
function tabela(totais,metas){
 return comparar(MACROS.map(([chave,nome,unidade])=>({
  nome,unidade,meta:metas[chave],atual:totais[chave],casas:chave==='kcal'?0:1
 })));
}
function coberturaMicro(m){
 const base=m.referencia>0?m.referencia:m.meta;
 if(m.atual==null||!(base>0))return '';
 const pct=100*m.atual/base;
 const texto=m.atual<base&&pct>=99.95?'&lt;100':m.atual>base&&pct<100.05?'&gt;100':fmt(pct,1);
 const origem=m.referencia>0?'da análise':m.limite?'do limite pessoal':'da meta pessoal';
 return '<small>'+texto+'% '+origem+'</small>';
}
function tabelaMicros(titulo,linhas,alvo){
 if(!linhas.length)return '';
 return '<table class="avn-ajustes-tabela"><caption>'+titulo+'</caption>'+
  '<thead><tr><th scope="col">Nutriente</th>'+(alvo?'<th scope="col">'+alvo+'</th>':'')+
  '<th scope="col">Planejado</th><th scope="col">Situação</th></tr></thead><tbody>'+
  linhas.map(m=>{
   const pessoal=m.origem==='pessoal';
   const origem=!alvo?'Sem meta':pessoal?'Minhas metas':'Referência AVN';
   const referencia=pessoal&&m.referencia!=null&&m.referencia!==m.meta?'<small>AVN '+fmt(m.referencia,4)+'</small>':'';
   const corrigir=m.incompleto&&m.faltam_em?.length?'<details><summary>Onde falta</summary>'+
    esc(m.faltam_em.join(', '))+'</details>':'';
   const previsto=(m.atual==null?'—':fmt(m.atual,4)+(m.incompleto?'<small>Parcial</small>':''))+corrigir;
   const metaMaisRestrita=pessoal&&m.referencia!=null&&(m.limite?m.meta<m.referencia:m.meta>m.referencia);
   const situacao=m.excedido?(metaMaisRestrita?'Excedeu o limite pessoal':'Excedido'):
    m.atual==null?'Sem dados':m.incompleto?'Incompleto':!alvo?'Informativo':
    m.limite?'Dentro do limite':m.atingido?'Atingida':metaMaisRestrita?'Abaixo da meta pessoal':'Abaixo';
   const classe=m.excedido?'excedido':m.incompleto?'incompleto':'';
   return '<tr><th scope="row">'+esc(m.nome)+' ('+esc(m.unidade)+')<small>'+origem+'</small></th>'+
    (alvo?'<td>'+fmt(m.meta??m.referencia,4)+referencia+'</td>':'')+'<td>'+previsto+'</td>'+
    '<td class="'+classe+'">'+situacao+coberturaMicro(m)+'</td></tr>';
  }).join('')+'</tbody></table>';
}
const percentual=n=>n==null?'—':n<100&&n>=99.95?'&lt;100%':fmt(n,1)+'%';
function micronutrientes(micros,escore){
 if(!micros?.length)return '';
 const linhas=micros.map(m=>{
  const alvos=[m.meta,m.referencia].filter(v=>v!=null);
  const incompleto=m.atual==null||m.faltantes>0;
  // Exigir a referência da análise e a meta pessoal. Um subtotal já pode exceder um limite.
  return {...m,incompleto,temAlvo:alvos.length>0,
   atingido:!incompleto&&alvos.every(v=>m.atual>=v),
   excedido:m.limite&&m.atual!=null&&alvos.some(v=>m.atual>v)};
 });
 const metas=linhas.filter(m=>m.temAlvo&&!m.limite);
 const limites=linhas.filter(m=>m.temAlvo&&m.limite);
 const semMeta=linhas.filter(m=>!m.temAlvo);
 const atingidas=metas.filter(m=>m.atingido).length;
 const abaixo=metas.filter(m=>!m.incompleto&&!m.atingido).length;
 const incompletos=linhas.filter(m=>m.incompleto).length;
 const excedidos=limites.filter(m=>m.excedido).length;
 const avaliadas=atingidas+abaixo;
 const rotulo=avaliadas<metas.length?'Escore parcial':'Escore';
 return '<section class="avn-ajustes-micros" aria-label="Cobertura de micronutrientes">'+
  '<h4>Micronutrientes</h4>'+
  '<p class="avn-ajustes-escore"><strong>'+rotulo+' '+percentual(escore)+'</strong> · '+avaliadas+' de '+metas.length+' metas com dados completos</p><dl>'+
  '<div><dt>Metas atingidas</dt><dd>'+atingidas+' de '+metas.length+'</dd></div>'+
  '<div><dt>Abaixo da meta</dt><dd>'+abaixo+'</dd></div>'+
  '<div><dt>Dados incompletos</dt><dd>'+incompletos+'</dd></div>'+
  '<div><dt>Limites excedidos</dt><dd class="'+(excedidos?'excedido':'')+'">'+excedidos+'</dd></div></dl>'+
  '<details><summary>Conferir micronutrientes ('+linhas.length+')</summary>'+
  (escore!=null?'<p class="muted">O escore é a média da cobertura das metas com dados completos. Cada nutriente conta até 100%. Os limites ficam fora da média.</p>':'')+
  '<p class="muted">Uma meta conta como atingida com dados completos e 100% da referência da Análise Nutricional e da meta pessoal, quando disponíveis. Os limites indicam o máximo.</p>'+
  (incompletos?'<p class="muted">Os valores e percentuais parciais somam só os itens com dados. Eles já podem exceder um limite. O traço indica que falta o valor em todos os itens.</p>':'')+
  tabelaMicros('Limites máximos',limites,'Limite')+tabelaMicros('Metas diárias',metas,'Meta')+
  tabelaMicros('Sem meta ou referência',semMeta,'')+'</details></section>';
}
function avisos(lista){
 return (lista||[]).map(x=>'<p class="muted">'+esc(x)+'</p>').join('');
}
function troca({entrada,saida,reducao}){
 const porcao=i=>fmt(i.quantidade_g,3)+' g de '+esc(i.nome);
 const compensacao=reducao?' · Reduzir '+porcao(reducao)+(reducao.refeicao!==entrada.refeicao?' ('+esc(MEALS[reducao.refeicao])+')':''):'';
 return esc(MEALS[entrada.refeicao])+' · '+(saida?porcao(saida)+' → ':'Adicionar ')+porcao(entrada)+compensacao;
}
function ganho({antes,depois}){
 return 'Escore '+percentual(antes)+' → '+percentual(depois);
}
function ajustesBase(ajustes){
 if(!ajustes?.length)return '';
 return '<details class="avn-ajustes-busca"><summary>Melhorias com seu cadastro ('+ajustes.length+')</summary>'+
  ajustes.map(a=>'<p>'+troca(a)+'<br><small>'+ganho(a)+'</small></p>').join('')+'</details>';
}
function impacto(s){
 const r=s.previa;
 const ganhos=[];
 for(const m of r.micros||[]){
  const meta=Math.max(m.meta||0,m.referencia||0);
  if(!meta||m.limite||m.faltantes||m.atual==null)continue;
  const antigo=original.micros?.find(a=>a.codigo===m.codigo);
  if(!antigo||antigo.faltantes||antigo.atual==null||antigo.atual>=meta||antigo.atual>=m.atual)continue;
  ganhos.push(esc(m.nome)+' '+percentual(100*antigo.atual/meta)+' → '+percentual(100*m.atual/meta));
 }
 return (ganhos.length?'<p>'+ganhos.join(' · ')+'</p>':'')+
  '<details><summary>Comparar calorias e macros</summary>'+
  '<table class="avn-ajustes-tabela"><thead><tr><th>Nutriente</th><th>Antes</th><th>Depois</th><th>Meta</th></tr></thead><tbody>'+
  MACROS.map(([k,nome,u])=>'<tr><th scope="row">'+nome+' ('+u+')</th>'+
   [original.atual[k],r.atual[k],r.metas[k]].map(n=>'<td>'+(n==null?'—':fmt(n,1))+'</td>').join('')+'</tr>').join('')+
  '</tbody></table></details>';
}
function fonte(s){
 const url=s.fonte_url;
 const valido=/^https:\/\/(?:fdc\.nal\.usda\.gov\/food-details\/\d+\/nutrients|brolesi\.github\.io\/taco\/foods\/\d+\.json)$/.test(url);
 return valido?'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+esc(s.fonte)+'</a>':esc(s.fonte);
}
function exibirOpcoes(){
 $('ajustesIaOpcoes').innerHTML=opcoes.map((s,i)=>
  '<article class="avn-ajustes-sugestao'+(s===teste?' em-teste':'')+'"><div>'+
  '<h4>'+troca(s)+'</h4><p>'+fonte(s)+' · <strong>'+ganho(s)+'</strong></p>'+impacto(s)+'</div>'+
  '<div class="avn-ajustes-acoes-externas"><button type="button" class="secondary" data-testar="'+i+'">'+
  (s===teste?'Desfazer teste':'Testar na dieta')+'</button>'+
  (s.previa.pode_salvar?'<button type="button" class="primary" data-cadastrar="'+i+'">Cadastrar e incluir</button>':'')+'</div></article>').join('');
}
const porcoes=r=>r.itens.map(({refeicao,alimento_id,quantidade_g})=>({refeicao,alimento_id,quantidade_g}));
async function buscarExternos(base){
 const id=revisao;
 const atual=()=>vigente(id)&&base===original&&campo.value.trim()===base.instrucoes;
 const area=$('ajustesIaFontes');
 area.textContent='Consultando TACO e USDA. Você já pode revisar a prévia.';
 try{
  const r=await enviar('sugestoes-externas',{versao:base.versao,itens:porcoes(base),instrucoes:base.instrucoes});
  if(!atual())return;
  opcoes=(r.sugestoes||[]).filter(s=>s.previa?.externo&&s.previa.versao&&s.previa.itens?.length).slice(0,3);
  area.innerHTML=avisos(r.avisos)+(opcoes.length?
   'Cada opção parte da prévia original. Ao confirmar, você cadastra o alimento e salva a dieta completa com a mudança.':
   r.avisos?.length?'':'Nenhuma sugestão externa disponível para esta dieta.');
  exibirOpcoes();
  controles();
 }catch(e){
  if(atual())area.textContent='Não foi possível consultar as sugestões. '+e.message;
 }
}
function refeicoes(itens){
 return Object.entries(MEALS).map(([ref,nome])=>{
  const porcoes=itens.filter(i=>i.refeicao===ref);
  if(!porcoes.length)return '';
  const energia=porcoes.every(i=>i.kcal!=null)?fmt(porcoes.reduce((s,i)=>s+Number(i.kcal),0),0)+' kcal':'';
  return '<section class="avn-ajustes-refeicao"><h4>'+esc(nome)+'<span>'+energia+'</span></h4><ul>'+
   porcoes.map(i=>{
    const tipo=teste&&teste.entrada.alimento_id===i.alimento_id?'Novo alimento em teste':
     i.tipo==='receita'?'Receita pronta':i.tipo==='suplemento'?'Suplemento mantido':'';
    return '<li><span>'+esc(i.nome)+(tipo?'<small>'+tipo+'</small>':'')+'</span>'+
     '<strong>'+fmt(i.quantidade_g,3)+' g</strong></li>';
   }).join('')+'</ul></section>';
 }).join('');
}
function descartarPrevia(){
 original=previa=teste=null;opcoes=[];
 $('ajustesIaOpcoes').replaceChildren();
 $('ajustesIaExternas').hidden=true;
 $('ajustesIaPrevia').hidden=true;
 status('',false,true);
 controles();
}
function exibirPrevia(){
 const r=previa;
 $('ajustesIaTotais').innerHTML=tabela(r.atual,r.metas)+micronutrientes(r.micros,r.escore);
 const busca=r.avaliados_base?'<p class="muted">Busca no seu cadastro · '+fmt(r.avaliados_base,0)+' opções avaliadas</p>':'';
 $('ajustesIaAlertas').innerHTML=avisos(r.avisos)+(teste?'':busca+ajustesBase(r.ajustes_base));
 $('ajustesIaRefeicoes').innerHTML=refeicoes(r.itens);
 $('ajustesIaPrevia').hidden=false;
 $('ajustesIaExternas').hidden=!original.buscar_externos;
 const texto=teste?'Simulação com '+teste.entrada.nome+'. Nada foi cadastrado.':
  'Prévia do dia. Confira as metas e as porções antes de salvar.';
 status(r.pode_salvar?texto:'Esta proposta ainda não pode ser salva. Confira os avisos e gere outra dieta.',!r.pode_salvar,true);
}
function simular(opcao){
 if(!original||!modal.open||salvando||gerando||usuario!==state.usuarioId)return;
 teste=opcao===teste?null:opcao;
 previa=teste?{...teste.previa,instrucoes:original.instrucoes}:original;
 exibirPrevia();exibirOpcoes();controles();
 $('ajustesIaGeracaoStatus').scrollIntoView?.({block:'center'});
}
async function gerar(){
 if(gerando||salvando||usuario!==state.usuarioId)return;
 const id=revisao,instrucoes=campo.value.trim();
 if(instrucoes.length>2000){status('Use até 2.000 caracteres nas instruções.',true,true);return;}
 gerando=true;descartarPrevia();
 modal.scrollTop=0;
 status('Combinando alimentos e receitas para atender às metas de energia, macros e micronutrientes…',false,true);
 try{
  const r=await enviar('gerar',{instrucoes});
  if(!vigente(id)||instrucoes!==campo.value.trim())return;
  if(!r.versao||!r.itens?.length)throw Error('Não foi possível montar a dieta. Tente novamente.');
  original=previa={...r,instrucoes};
  exibirPrevia();
  if(r.buscar_externos)buscarExternos(original);
 }catch(e){
  if(vigente(id))status(e.message,true,true);
 }finally{
  if(vigente(id)){gerando=false;controles();}
 }
}
function mostrar(){
 if(!resultado)return;
 $('ajustesIaComparacao').innerHTML=tabela(resultado.atual,resultado.metas);
 $('ajustesIaAvisos').innerHTML=avisos(resultado.avisos);
 const melhorou=aplicadas.length;
 $('ajustesIaResumo').textContent=melhorou?
  aplicadas.length+' ajuste(s) aplicado(s) apenas na simulação. Compare os valores antes de salvar.':
  'A IA analisa todos os nutrientes em conjunto. Nenhum alimento foi alterado.';
 $('ajustesIaAplicadas').innerHTML=aplicadas.length?
  '<h4>Ajustes aplicados nesta simulação</h4>'+
  aplicadas.map((a,i)=>{
   const fonte=resultado?.aplicadas?.[i]||a;
   return '<div class="avn-ajustes-aplicada"><span><strong>'+(i+1)+'º ajuste</strong> · '+
    esc(resultado.aplicadas_detalhes?.[i]?.titulo||'Quantidade de alimento')+
    ' · '+fmt(fonte.quantidade_g)+' g</span>'+
    '<button type="button" class="secondary" data-desfazer="'+i+'">Desfazer</button></div>';
  }).join(''):'';
 const sugestoes=resultado.sugestoes||[];
 $('ajustesIaSugestoes').innerHTML=sugestoes.length?
  sugestoes.map((s,i)=>'<article class="avn-ajustes-sugestao">'+
   '<div><h4>'+esc(s.titulo)+'</h4><p>'+esc(s.motivo)+'</p>'+
   '<p class="avn-ajustes-gramas">'+fmt(s.antes_g)+' g <span aria-hidden="true">→</span> <strong>'+fmt(s.depois_g)+' g</strong></p>'+
   '<details><summary>Ver impacto na dieta inteira</summary>'+tabela(s.impacto,resultado.metas)+'</details></div>'+
   '<button type="button" class="primary" data-aplicar="'+i+'">Aplicar</button></article>').join(''):
  '<p class="muted">Nenhuma alteração individual adicional melhorou as metas sem prejudicar os outros nutrientes. Você pode salvar os ajustes aplicados ou revisar as metas e os alimentos cadastrados.</p>';
}

async function analisar(acoes,reiniciar=false){
 if(analisando||salvando||usuario!==state.usuarioId)return;
 const id=revisao;
 analisando=true;controles();
 status('Analisando as porções da dieta atual…');
 try{
  const r=await enviar('analisar',{versao:reiniciar?'':resultado?.versao||'',aplicadas:acoes});
  if(!vigente(id))return;
  resultado=r;aplicadas=r.aplicadas||[];
  mostrar();
  status(aplicadas.length?'Simulação recalculada. Confira as metas e aplique outros ajustes se desejar.':
   'Análise concluída. Aplique individualmente as sugestões que fizerem sentido.');
 }catch(e){
  if(vigente(id))status(e.message,true);
 }finally{
  if(vigente(id)){analisando=false;controles();}
 }
}
function modo(completa){
 if(salvando)return;
 $('ajustesIaGeracao').hidden=!completa;
 $('ajustesIaAnalise').hidden=completa;
 $('ajustesIaCompleta').setAttribute('aria-pressed',String(completa));
 $('ajustesIaPorcoes').setAttribute('aria-pressed',String(!completa));
 modal.scrollTop=0;
 if(!completa&&!resultado)analisar([],true);
}
function abrir(){
 if(modal.open)return;
 try{core.userGuard();}catch(e){show(e.message,true);return;}
 ++revisao;
 usuario=state.usuarioId;aplicadas=[];resultado=previa=null;
 gerando=analisando=salvando=false;campo.value='';
 for(const id of ['ajustesIaComparacao','ajustesIaAplicadas','ajustesIaSugestoes','ajustesIaResumo','ajustesIaAvisos']){
  $(id).replaceChildren();
 }
 descartarPrevia();
 modo(true);
 modal.showModal();
}
async function salvar(completa){
 if(salvando||!modal.open)return;
 if(completa?(gerando||!previa?.pode_salvar):(analisando||!aplicadas.length||!resultado))return;
 if(completa&&campo.value.trim()!==previa.instrucoes){descartarPrevia();return;}
 if(usuario!==state.usuarioId){modal.close();show('O usuário mudou. Reabra os ajustes.',true);return;}
 const cadastrar=completa&&teste!==null;
 const pergunta=cadastrar?'Cadastrar “'+teste.entrada.nome+'” no seu catálogo e salvar a dieta completa simulada para todos os dias?\n'+
  MEALS[teste.entrada.refeicao]+' · '+fmt(teste.entrada.quantidade_g,3)+' g de '+teste.entrada.nome+
  (teste.saida?' no lugar de '+teste.saida.nome:teste.reducao?' e reduzir '+fmt(teste.reducao.quantidade_g,3)+' g de '+teste.reducao.nome:'')+'.\nOs perfis anteriores continuarão disponíveis.':
  completa?'Salvar esta dieta para todos os dias? Os perfis anteriores continuarão disponíveis em cada refeição.':
  'Salvar os '+aplicadas.length+' ajuste(s) de porção na dieta programada?';
 if(!confirm(pergunta))return;
 const id=revisao;
 const dados=completa?{
  versao:previa.versao,
  itens:porcoes(previa),
  ...(cadastrar?{externo:previa.externo,aprovar_cadastro:true}:{})
 }:{versao:resultado.versao,aplicadas};
 salvando=true;controles();modal.scrollTop=0;
 status('Salvando a dieta programada…',false,completa);
 try{
  const r=await enviar(completa?'salvar-gerada':'salvar',dados);
  if(!vigente(id))return;
  const mensagem=completa?(cadastrar?'Alimento cadastrado. ':'')+'Dieta salva com o perfil “'+r.perfil+'”.':r.alteracoes+' ajuste(s) salvo(s) na dieta.';
  let erro=false;
  try{await Promise.all([loadDiet(),cadastrar?core.loadFoods():null]);}catch{erro=true;}
  if(!vigente(id))return;
  modal.close();
  show(erro?'Dieta salva. Recarregue a página para ver a atualização.':mensagem,erro);
 }catch(e){
  if(vigente(id)){salvando=false;controles();status(e.message,true,completa);}
 }
}
$('abrirAjustesDietaIA').addEventListener('click',abrir);
$('fecharAjustesDietaIA').addEventListener('click',()=>modal.close());
modal.addEventListener('cancel',e=>{if(salvando)e.preventDefault();});
$('usuario').addEventListener('change',()=>{
 if(modal.open)modal.close();
 campo.value='';descartarPrevia();
});
campo.addEventListener('input',descartarPrevia);
$('ajustesIaCompleta').addEventListener('click',()=>modo(true));
$('ajustesIaPorcoes').addEventListener('click',()=>modo(false));
$('ajustesIaGerar').addEventListener('click',gerar);
$('ajustesIaOpcoes').addEventListener('click',e=>{
 const b=e.target.closest('button');
 if(!b||salvando||gerando)return;
 const s=opcoes[b.dataset.testar??b.dataset.cadastrar];
 if(!s)return;
 if(b.hasAttribute('data-testar'))simular(s);
 else{
  if(s!==teste)simular(s);
  if(s===teste)salvar(true);
 }
});
$('ajustesIaVoltar').addEventListener('click',()=>simular(null));
$('ajustesIaSalvarGerada').addEventListener('click',()=>salvar(true));
$('ajustesIaReanalisar').addEventListener('click',()=>analisar(aplicadas));
$('ajustesIaReiniciar').addEventListener('click',()=>analisar([],true));
$('ajustesIaSalvar').addEventListener('click',()=>salvar(false));
$('ajustesIaSugestoes').addEventListener('click',e=>{
 const b=e.target.closest('[data-aplicar]');
 if(!b||!resultado)return;
 const s=resultado.sugestoes[Number(b.dataset.aplicar)];
 if(!s)return;
 analisar([...aplicadas,s.acao]);
});
$('ajustesIaAplicadas').addEventListener('click',e=>{
 const b=e.target.closest('[data-desfazer]');
 if(!b)return;
 const i=Number(b.dataset.desfazer);
 if(!Number.isInteger(i)||i<0||i>=aplicadas.length)return;
 // Preserva as demais modificações quando continuarem válidas; a API valida o novo conjunto.
 analisar(aplicadas.filter((_,index)=>index!==i));
});
})();
