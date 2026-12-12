(()=>{'use strict';
const $=id=>document.getElementById(id),API='/avn/sistema/api/nutricao';let alimentos=[],nutrientes=[],receitas=[],editId=null,usuarioId='';
let mostrandoArquivadas=false,alterandoArquivo=false;
let receitaEmDetalhe=null,alimentoMicrosEmEdicao=null,codigoMicroEmEdicao='',microSalvando=false;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(url,options={}){const r=await fetch(API+url,{credentials:'same-origin',headers:{'Content-Type':'application/json'},...options});const x=await r.json().catch(()=>({}));if(!r.ok)throw Error(x.erro||'Falha no servidor.');return x;}
function alertar(t,e=false){$('alerta').hidden=false;$('alerta').textContent=t;$('alerta').className='avn-alert'+(e?' error':'');}
function opcoes(id){return '<option value="">Escolha um alimento ou receita</option>'+alimentos.filter(f=>f.fonte!=='receita'||String(f.usuario_id)===String(usuarioId)).filter(f=>!editId||!receitas.some(r=>String(r.id)===String(editId)&&String(r.alimento_id)===String(f.id))).map(f=>`<option value="${f.id}" ${String(id)===String(f.id)?'selected':''}>${f.fonte==='receita'?'📖 Receita · ':''}${esc(f.nome)}${f.preparo?' · '+esc(f.preparo):''}${String(f.marca??'').trim()?' ('+esc(String(f.marca).trim())+')':''}</option>`).join('');}
const dataHoje=()=>new Date().toLocaleDateString('pt-BR',{timeZone:'America/Fortaleza',day:'2-digit',month:'2-digit',year:'numeric'});
const dataExibida=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'')?d.split('-').reverse().join('/'):'';
function addRow(id='',g='',registro=null){const linha=document.createElement('div');linha.className='receita-linha';linha.innerHTML=`<label class="avn-field">Alimento ou receita<select class="ingrediente" required>${opcoes(id)}</select></label><label class="avn-field">Peso (g)<input class="gramas" type="number" min="0.001" max="10000" step="any" required value="${esc(g)}"></label><label class="avn-field receita-data-inclusao">Data de inclusão<input class="data-inclusao" type="text" readonly value="${esc(registro?dataExibida(registro.data_inclusao):id?dataHoje():'')}"></label><button class="secondary remover" type="button">Remover</button>`;linha.dataset.ingredienteId=registro?.ingrediente_id||'';linha.querySelector('.ingrediente').onchange=()=>{linha.dataset.ingredienteId='';linha.querySelector('.data-inclusao').value=linha.querySelector('.ingrediente').value?dataHoje():'';soma()};linha.querySelector('.remover').onclick=()=>{linha.remove();soma()};linha.querySelector('.gramas').oninput=soma;$('ingredientes').appendChild(linha);soma();}
let importacaoRevision=0,importacaoPendente=false,aplicandoImportacao=false,imagemReceita=null,imagemReceitaUrl=null;
function invalidarImportacao(){
 importacaoRevision++;
 $('revisaoImportacao').replaceChildren();
 $('revisaoImportacao').hidden=true;
 $('aplicarImportacao').hidden=true;
 $('statusImportacao').textContent='';
}
function removerImagemReceita(){
 imagemReceita=null;
 if(imagemReceitaUrl){URL.revokeObjectURL(imagemReceitaUrl);imagemReceitaUrl=null;}
 $('miniaturaImagemReceita').removeAttribute('src');
 $('previewImagemReceita').hidden=true;
 $('arquivoImagemReceita').value='';
 invalidarImportacao();
}
function receberImagemReceita(arquivo){
 if(aplicandoImportacao||!arquivo)return;
 if(!['image/png','image/jpeg','image/webp'].includes(arquivo.type)){
  $('statusImportacao').textContent='Selecione uma imagem JPG, PNG ou WebP.';return;
 }
 if(arquivo.size>8*1024*1024){
  $('statusImportacao').textContent='A imagem excede 8 MB. Escolha uma menor.';return;
 }
 imagemReceita=arquivo;
 if(imagemReceitaUrl)URL.revokeObjectURL(imagemReceitaUrl);
 imagemReceitaUrl=URL.createObjectURL(arquivo);
 $('miniaturaImagemReceita').src=imagemReceitaUrl;
 $('previewImagemReceita').hidden=false;
 invalidarImportacao();
 $('statusImportacao').textContent='Imagem anexada. Clique em Interpretar ingredientes com IA.';
}
function limparImportador(){
 removerImagemReceita();
 $('textoReceita').value='';
 $('revisaoImportacao').replaceChildren();
 $('revisaoImportacao').hidden=true;
 $('aplicarImportacao').hidden=true;
 $('statusImportacao').textContent='';
}
const normalizarBuscaReceita=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
const nomeAlimentoReceita=f=>(f.fonte==='receita'?'Receita · ':'')+f.nome+(f.preparo?' · '+f.preparo:'')+(f.marca?' · '+f.marca:'');
const nomeFormatado=v=>String(v||'').trim().split(/\s+/).map((p,i)=>{const x=p.toLocaleLowerCase('pt-BR');return i&&['a','as','o','os','de','da','das','do','dos','e','em','com','sem','para','por','no','na','nos','nas','ao','aos','à','às','ou'].includes(x)?x:x.charAt(0).toLocaleUpperCase('pt-BR')+x.slice(1);}).join(' ');
function configurarBuscaImportacao(linha){
 const campo=linha.querySelector('.busca-alim-review'),lista=linha.querySelector('.resultados-alim-review'),status=linha.querySelector('.status-alim-review'),select=linha.querySelector('.alim-review');
 let timer,rev=0;const usuario=usuarioId,revision=importacaoRevision;
 const elegivel=f=>f.tipo!=='medicamento'&&(f.fonte!=='receita'||String(f.usuario_id)===String(usuario))&&(!editId||!receitas.some(r=>String(r.id)===String(editId)&&String(r.alimento_id)===String(f.id)));
 const ativo=n=>n===rev&&usuario===usuarioId&&revision===importacaoRevision&&linha.isConnected&&!linha.querySelector('.cadastro-existente-review').hidden&&!aplicandoImportacao;
 function sincronizar(){
  clearTimeout(timer);rev++;lista.replaceChildren();status.textContent='';
  campo.value=select.value?select.selectedOptions[0]?.textContent||'':'';
 }
 function mostrar(itens,q){
  lista.replaceChildren();
  const term=normalizarBuscaReceita(q);
  const unicos=[...new Map(itens.filter(elegivel).map(f=>[String(f.id),f])).values()];
  unicos.sort((a,b)=>Number(!normalizarBuscaReceita(a.nome).startsWith(term))-Number(!normalizarBuscaReceita(b.nome).startsWith(term))||String(a.nome).localeCompare(String(b.nome),'pt-BR'));
  for(const f of unicos.slice(0,40)){
   const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent=nomeAlimentoReceita(f);
   b.onclick=()=>{if(aplicandoImportacao||usuario!==usuarioId||revision!==importacaoRevision)return;
    if(!alimentos.some(a=>String(a.id)===String(f.id)))alimentos.push(f);
    select.innerHTML=opcoes(f.id);select.value=String(f.id);select.dispatchEvent(new Event('change'));campo.focus();
   };lista.appendChild(b);
  }
  status.textContent=unicos.length?(unicos.length>40?'Mostrando 40 resultados. Refine a busca.':'Escolha um alimento nos resultados.'):'Nenhum alimento encontrado.';
 }
 campo.addEventListener('input',()=>{
  clearTimeout(timer);const n=++rev;select.value='';const q=campo.value.trim(),term=normalizarBuscaReceita(q);
  lista.replaceChildren();status.textContent='';
  if(!q)return;
  const local=alimentos.filter(f=>normalizarBuscaReceita(nomeAlimentoReceita(f)).includes(term));
  mostrar(local,q);status.textContent='Buscando no cadastro…';
  timer=setTimeout(async()=>{if(!ativo(n))return;try{
    const remoto=await api('/receitas/catalogo?usuarioId='+encodeURIComponent(usuario)+'&busca='+encodeURIComponent(q));
    if(ativo(n))mostrar([...local,...remoto],q);
   }catch(e){if(ativo(n))status.textContent='Falha na busca: '+e.message+' (resultados locais mantidos).';}},250);
 });
 select.addEventListener('change',sincronizar);sincronizar();
 return sincronizar;
}
function renderImportacao(itens){
 const area=$('revisaoImportacao');area.replaceChildren();
 for(const item of itens){
  const peso=Number(item.gramas);
  const valido=Number.isFinite(peso)&&peso>0&&peso<=10000;
  const confiavel=item.confianca==='alta'&&!!item.alimento_id&&valido;
  const linha=document.createElement('div');
  linha.className='importador-item'+(confiavel?'':' revisar');
  linha.innerHTML=`<p class="linha-original">${esc(item.linha)}</p>
    <div class="novo-alimento-review">
      <label class="avn-field">Nome do novo alimento<input class="novo-nome" maxlength="180" value="${esc(nomeFormatado(item.novo_alimento?.nome))}"></label>
      <label class="avn-field">Marca (opcional)<input class="nova-marca" maxlength="120" value="${esc(item.novo_alimento?.marca||'')}"></label>
      <label class="avn-field">Preparo (opcional)<input class="novo-preparo" maxlength="120" value="${esc(item.novo_alimento?.preparo||'')}"></label>
    </div>
    <label class="avn-field campo-peso">Peso estimado (g)<input class="peso-review" type="number" min="0.001" max="10000" step="any" value="${valido?esc(peso):''}" placeholder="${peso>10000?esc(String(peso))+' g suspeitos':''}"></label>
    <p class="obs">${esc(item.observacao||'Confira alimento e peso.')} ${!valido?'Informe peso válido até 10.000 g.':''}</p>
    <label class="incluir"><input class="incluir-review" type="checkbox" ${confiavel?'checked':''}> <span class="incluir-texto">Incluir</span></label>
    <label class="incluir"><input class="existe-review" type="checkbox"> Alimento já existe?</label>
    <div class="cadastro-existente-review" hidden>
      <label class="avn-field">Alimento do cadastro<input class="busca-alim-review" type="text" autocomplete="off" placeholder="Digite as primeiras letras…"></label>
      <select class="alim-review" hidden aria-label="Alimento selecionado">${opcoes(item.alimento_id)}</select>
      <div class="status-alim-review muted" role="status"></div><div class="resultados-alim-review" role="group" aria-label="Alimentos encontrados"></div>
    </div>`;
  const select=linha.querySelector('.alim-review'),incluir=linha.querySelector('.incluir-review'),existe=linha.querySelector('.existe-review'),nome=linha.querySelector('.novo-nome');
  const painel=linha.querySelector('.cadastro-existente-review'),novo=linha.querySelector('.novo-alimento-review');
  let modoExistente=!!select.value;
  existe.checked=modoExistente;
  const atualizar=()=>{
   painel.hidden=!modoExistente;novo.hidden=modoExistente;
   linha.querySelector('.incluir-texto').textContent=modoExistente?'Incluir':'Cadastrar alimento e incluir';
   // Ao procurar um existente ainda sem seleção, apenas o checkbox de busca permanece marcado.
   incluir.closest('label').hidden=modoExistente&&!select.value;
  };
  const sincronizar=configurarBuscaImportacao(linha);
  existe.addEventListener('change',()=>{modoExistente=existe.checked;incluir.checked=false;select.value='';sincronizar();atualizar();atualizarCorConfirmada();});
  function atualizarCorConfirmada(){
   const g=Number(linha.querySelector('.peso-review').value);
   linha.classList.toggle('revisar',!(modoExistente&&select.value&&incluir.checked&&Number.isFinite(g)&&g>0&&g<=10000));
  }
  incluir.addEventListener('change',()=>{if(!modoExistente&&incluir.checked){existe.checked=false;atualizar();}atualizarCorConfirmada();});
  linha.querySelector('.peso-review').addEventListener('input',atualizarCorConfirmada);
  select.addEventListener('change',()=>{if(select.value){modoExistente=true;existe.checked=true;incluir.checked=true;}atualizar();atualizarCorConfirmada();});
  linha.querySelector('.busca-alim-review').addEventListener('input',()=>{incluir.checked=false;atualizar();atualizarCorConfirmada();});
  nome.addEventListener('blur',()=>{nome.value=nomeFormatado(nome.value);});
  atualizar();area.appendChild(linha);
 }
 area.hidden=false;
 $('aplicarImportacao').hidden=false;
 $('statusImportacao').textContent=itens.length+' ingrediente(s) identificados. Confira os itens marcados e os pesos antes de adicionar.';
}
async function interpretarReceita(){
 if(importacaoPendente||aplicandoImportacao)return;
 const texto=$('textoReceita').value.trim();
 const imagem=imagemReceita;
 if(!texto&&!imagem){$('statusImportacao').textContent='Cole os ingredientes em texto ou anexe uma imagem.';return;}
 if(!usuarioId){$('statusImportacao').textContent='Selecione um usuário.';return;}
 const r=++importacaoRevision;const usuario=usuarioId;
 $('revisaoImportacao').hidden=true;$('aplicarImportacao').hidden=true;
 importacaoPendente=true;$('interpretarReceita').disabled=true;
 $('statusImportacao').textContent='Interpretando e comparando os alimentos do cadastro…';
 try{
  const envio=imagem?new FormData():null;
  if(envio){envio.append('usuarioId',usuario);envio.append('texto',texto);envio.append('imagem',imagem,imagem.name||'receita.png');}
  const result=await api('/receitas/interpretar',envio
   ?{method:'POST',headers:{},body:envio}
   :{method:'POST',body:JSON.stringify({usuarioId:usuario,texto})});
  if(r!==importacaoRevision||usuario!==usuarioId||texto!==$('textoReceita').value.trim()||imagem!==imagemReceita)return;
  if(!Array.isArray(result.itens))throw Error('A IA não retornou ingredientes.');
  renderImportacao(result.itens);
  // Se todos os alimentos e pesos forem confiáveis, aplicar imediatamente.
  // Itens ambíguos permanecem disponíveis para revisão manual.
  if(result.itens.length&&result.itens.every(i=>i.confianca==='alta'&&i.alimento_id&&Number(i.gramas)>0&&Number(i.gramas)<=10000))await aplicarImportacao();
 }catch(e){if(r===importacaoRevision)$('statusImportacao').textContent=e.message;}
 finally{importacaoPendente=false;$('interpretarReceita').disabled=false;}
}
// A mesma identidade usada pela importação em lote evita cadastrar duas vezes.
const chaveIngrediente=a=>{
 const norm=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
 return [norm([a.nome,a.preparo].filter(Boolean).join(' ')).split(' ').filter(Boolean).sort().join(' '),norm(a.marca)].join('|');
};
function criarProgressoIngredientes(itens){
 let modal=$('modalProgressoIngredientes');
 if(!modal){
  modal=document.createElement('dialog');modal.id='modalProgressoIngredientes';modal.className='receita-modal receita-modal-secundario';
  modal.setAttribute('aria-labelledby','tituloProgressoIngredientes');
  modal.innerHTML='<div class="receita-modal-head"><h2 id="tituloProgressoIngredientes">Cadastro dos ingredientes</h2><button type="button" class="secondary" id="fecharProgressoIngredientes">Continuar</button></div><section class="receita-modal-conteudo stack"><strong id="contagemProgressoIngredientes" role="status" aria-live="polite"></strong><progress id="barraProgressoIngredientes" style="width:100%;height:18px;accent-color:#60a5fa" aria-label="Ingredientes processados"></progress><p id="etapaProgressoIngredientes" role="status" aria-live="polite"></p><ol id="listaProgressoIngredientes" style="display:grid;gap:9px;padding-left:26px;overflow-wrap:anywhere"></ol></section>';
  document.body.appendChild(modal);
  modal.addEventListener('cancel',e=>{if(aplicandoImportacao)e.preventDefault();});
  $('fecharProgressoIngredientes').onclick=()=>{if(!aplicandoImportacao)modal.close();};
 }
 const lista=$('listaProgressoIngredientes'),barra=$('barraProgressoIngredientes'),contagem=$('contagemProgressoIngredientes'),etapa=$('etapaProgressoIngredientes'),fechar=$('fecharProgressoIngredientes');
 lista.replaceChildren();barra.max=itens.length;barra.value=0;
 let finalizados=0,sucesso=0,erros=0;
 const entradas=itens.map(item=>{
  const li=document.createElement('li');
  const nome=alimentos.find(a=>String(a.id)===String(item.alimento))?.nome||item.identidade.nome||'Ingrediente';
  li.textContent=nome+' — Aguardando';lista.appendChild(li);return {li,nome};
 });
 function resumo(){contagem.textContent=finalizados+' de '+itens.length+' processados · '+sucesso+' prontos · '+erros+' pendentes';barra.value=finalizados;}
 resumo();etapa.textContent='Iniciando…';fechar.disabled=true;modal.showModal();
 return {
  etapa(i,m){etapa.textContent=(i+1)+'/'+itens.length+' — '+entradas[i].nome+': '+m;entradas[i].li.textContent=entradas[i].nome+' — '+m;},
  fim(i,m,ok,aviso=false){const e=entradas[i];e.li.textContent=(ok?'✓ ':'⚠ ')+e.nome+' — '+m;e.li.style.color=ok&&!aviso?'#a6e6b7':'#f5d59a';finalizados++;if(ok)sucesso++;else erros++;resumo();},
  concluir(m){etapa.textContent=m;fechar.disabled=false;fechar.focus();}
 };
}
const apiIngrediente=(url,options={},timeout=30000)=>api(url,{...options,signal:AbortSignal.timeout(timeout)});
async function cadastrarIngredienteIA(identidade,usuario,ativo,etapa=()=>{}){
 etapa('Verificando cadastro existente…');
 const candidatos=await apiIngrediente('/receitas/catalogo?usuarioId='+encodeURIComponent(usuario)+'&busca='+encodeURIComponent(identidade.nome));
 if(!ativo())throw Error('Importação interrompida.');
 const local=[...alimentos,...candidatos].find(a=>a.tipo==='alimento'&&a.fonte!=='receita'&&chaveIngrediente(a)===chaveIngrediente(identidade));
 if(local)return {alimento:local,cadastrado:false};
 etapa('Pesquisando macros e micronutrientes com IA…');
 const pesquisa=await apiIngrediente('/consulta-ia/gerar-json',{method:'POST',body:JSON.stringify(identidade)},350000);
 if(!ativo())throw Error('Importação interrompida.');
 const macros=pesquisa?.macros,micros=pesquisa?.micros;
 const campos=['kcal','proteinas_g','carboidratos_g','gorduras_g','fibras_g'];
 if(!macros||typeof macros!=='object'||Array.isArray(macros)||!micros||typeof micros!=='object'||Array.isArray(micros))throw Error('Resposta nutricional inválida.');
 if(campos.some(k=>macros[k]!=null&&(typeof macros[k]!=='number'||!Number.isFinite(macros[k])||macros[k]<0||macros[k]>(k==='kcal'?1000:100))))throw Error('Valor de macronutriente inválido.');
 if(!campos.some(k=>macros[k]!=null))throw Error('Nenhum macronutriente encontrado. Revise o alimento.');
 // O servidor aceita composição parcial; campos desconhecidos permanecem nulos.
 const faltantes=campos.slice(0,4).filter(k=>macros[k]==null);
 const referencia=(pesquisa.fontes||[]).find(f=>typeof f.url==='string'&&f.url.length<=240&&/^https:\/\/[^\s]+$/.test(f.url))?.url||null;
 const item={...identidade,macros,micros,fonte:'ia_pesquisa',fonte_referencia:referencia};
 // A rota em lote revalida composição e duplicidade dentro de transação com lock.
 etapa('Gravando alimento no banco de dados…');
 const salvo=await apiIngrediente('/importacao-lote/salvar',{method:'POST',body:JSON.stringify({usuarioId:usuario,itens:[item]})});
 const id=salvo.cadastrados?.[0]?.id||salvo.ignorados?.[0]?.id;
 if(!id)throw Error('O cadastro não retornou o identificador do alimento.');
 if(!ativo())throw Error('Importação interrompida após cadastrar o alimento.');
 etapa('Conferindo cadastro gravado…');
 const alimento=await apiIngrediente('/alimentos/'+encodeURIComponent(id)+'?usuarioId='+encodeURIComponent(usuario));
 if(String(alimento?.id)!==String(id))throw Error('Não foi possível confirmar o cadastro. Tente novamente.');
 return {alimento,cadastrado:!!salvo.cadastrados?.[0]?.id,faltantes};
}
async function aplicarImportacao(){
 if(aplicandoImportacao)return;
 const rows=[...$('revisaoImportacao').querySelectorAll('.importador-item')];
 const pendente=rows.find(l=>l.querySelector('.existe-review').checked&&!l.querySelector('.alim-review').value);
 if(pendente){$('statusImportacao').textContent='Selecione o alimento existente nos resultados ou desmarque Alimento já existe?.';pendente.querySelector('.busca-alim-review').focus();return;}
 const escolhidos=rows.filter(l=>l.querySelector('.incluir-review').checked);
 if(!escolhidos.length){$('statusImportacao').textContent='Marque ao menos um ingrediente para incluir.';return;}
 if(document.querySelectorAll('.receita-linha').length+escolhidos.length>60){
  $('statusImportacao').textContent='Limite de 60 ingredientes por receita. Remova ingredientes antes de continuar.';return;
 }
 const itens=[];
 for(const linha of escolhidos){
  const alimento=linha.querySelector('.alim-review').value;
  const peso=Number(linha.querySelector('.peso-review').value);
  const identidade={nome:nomeFormatado(linha.querySelector('.novo-nome').value),marca:linha.querySelector('.nova-marca').value.trim(),preparo:linha.querySelector('.novo-preparo').value.trim()};
  if(!Number.isFinite(peso)||peso<=0||peso>10000||(!alimento&&identidade.nome.length<2)){
   $('statusImportacao').textContent='Confira o alimento (ou nome do novo cadastro) e o peso válido (até 10.000 g) dos itens marcados.';
   linha.classList.add('revisar');return;
  }
  itens.push({linha,alimento,peso,identidade});
 }
 const usuario=usuarioId,r=importacaoRevision;
 const modal=$('modalImportacaoReceita');
 const ativo=()=>r===importacaoRevision&&usuario===usuarioId&&modal.open;
 const controles=[...modal.querySelectorAll('input,select,textarea,button'),$('usuario'),$('fecharModalReceita'),$('salvarReceita')];
 const estados=controles.map(c=>[c,c.disabled]);
 aplicandoImportacao=true;
 controles.forEach(c=>{c.disabled=true;});
 let concluidos=0,pendentes=0,parciais=0,progresso;
 try{
  progresso=criarProgressoIngredientes(itens);
  for(const [indice,item] of itens.entries()){
   if(!ativo())throw Error('Importação interrompida.');
   if(item.alimento){
    const existente=alimentos.find(a=>String(a.id)===String(item.alimento));
    const incompleto=existente&&['kcal','proteinas_g','carboidratos_g','gorduras_g'].filter(k=>existente[k+'_100g']==null);
    const aviso=incompleto?.length?' — composição parcial (sem '+incompleto.map(k=>({kcal:'calorias',proteinas_g:'proteínas',carboidratos_g:'carboidratos',gorduras_g:'gorduras'}[k])).join(', ')+')':'';
    if(aviso)parciais++;
    item.linha.classList.toggle('revisar',!!aviso);
    progresso.fim(indice,'Já cadastrado — pronto para incluir'+aviso,true,!!aviso);
    continue;
   }
   try{
    const resultado=await cadastrarIngredienteIA(item.identidade,usuario,ativo,m=>progresso.etapa(indice,m));
    if(!ativo())throw Error('Importação interrompida.');
    const novo=resultado.alimento;
    if(!alimentos.some(a=>String(a.id)===String(novo.id)))alimentos.push(novo);
    item.alimento=String(novo.id);
    const select=item.linha.querySelector('.alim-review');
    select.innerHTML=opcoes(item.alimento);
    select.value=item.alimento;
    select.dispatchEvent(new Event('change'));
    const faltantes=['kcal','proteinas_g','carboidratos_g','gorduras_g'].filter(k=>novo[k+'_100g']==null);
    const aviso=faltantes.length?' — composição parcial (sem '+faltantes.map(k=>({kcal:'calorias',proteinas_g:'proteínas',carboidratos_g:'carboidratos',gorduras_g:'gorduras'}[k])).join(', ')+')':'';
    if(aviso)parciais++;
    item.linha.classList.toggle('revisar',!!aviso);
    item.linha.querySelector('.obs').textContent=(resultado.cadastrado?'Alimento cadastrado':'Alimento já cadastrado')+aviso+'.';
    progresso.fim(indice,(resultado.cadastrado?'Alimento cadastrado':'Já cadastrado')+aviso,true,!!aviso);
    concluidos++;
   }catch(e){
    if(!ativo())throw e;
    pendentes++;
    item.linha.classList.add('revisar');
    item.linha.querySelector('.obs').textContent='Cadastro pendente: '+e.message;
    progresso.fim(indice,'Pendente: '+e.message,false);
   }
  }
  if(!ativo())throw Error('Importação interrompida.');
  if(pendentes){
   const resumo=pendentes+' ingrediente(s) pendente(s). Cadastros concluídos foram preservados. Revise e tente novamente; nenhum ingrediente desta seleção foi ainda acrescentado à receita.';
   $('statusImportacao').textContent=resumo;
   progresso.concluir(resumo);
   return;
  }
  // Preserva as linhas que já estavam na receita; atualiza opções sem perder seleções.
  const anteriores=[...$('ingredientes').querySelectorAll('.receita-linha')];
  if(anteriores.length===1&&!anteriores[0].querySelector('select').value&&!anteriores[0].querySelector('.gramas').value)anteriores[0].remove();
  for(const anterior of anteriores){const select=anterior.querySelector('select');select.innerHTML=opcoes(select.value);}
  for(const item of itens)addRow(item.alimento,item.peso);
  $('revisaoImportacao').hidden=true;$('aplicarImportacao').hidden=true;
  $('textoReceita').value='';
  removerImagemReceita();
  $('statusImportacao').textContent=itens.length+' ingrediente(s) acrescentados. Confira a lista antes de salvar a receita.';
  soma();
  modal.close();
  const resumo=itens.length+' ingrediente(s) adicionados à receita.'+(concluidos?' Cadastros concluídos/recuperados: '+concluidos+'.':'')+(parciais?' '+parciais+' alimento(s) com macros parciais; revise a composição.':'')+' Confira o rendimento e salve a receita.';
  alertar(resumo);
  progresso.concluir(resumo);
 }catch(e){
  const mensagem=e.message+' Cadastros já concluídos foram preservados; revise a lista.';
  if(ativo())$('statusImportacao').textContent=mensagem;
  if(progresso)progresso.concluir(mensagem);
 }finally{
  aplicandoImportacao=false;estados.forEach(([c,d])=>{c.disabled=d;});
 }
}
function soma(){const n=[...document.querySelectorAll('.gramas')].reduce((a,e)=>a+(Number(e.value)||0),0);$('soma').textContent='Peso total dos ingredientes: '+n.toLocaleString('pt-BR',{maximumFractionDigits:3})+' g';}
function payload(){const itens=[...document.querySelectorAll('.receita-linha')].map(l=>({alimento_id:l.querySelector('select').value,quantidade_g:l.querySelector('.gramas').value,ingrediente_id:l.dataset.ingredienteId||null}));if(!itens.length)throw Error('Adicione pelo menos um ingrediente.');return {usuarioId,nome:$('nome').value,preparo:$('preparo').value,rendimento_g:$('rendimento').value,ingredientes:itens};}
function comp(f){return {kcal:f.kcal_100g,proteinas_g:f.proteinas_g_100g,carboidratos_g:f.carboidratos_g_100g,gorduras_g:f.gorduras_g_100g,fibras_g:f.fibras_g_100g,micros:f.micronutrientes_100g||{},micros_parciais:f.micronutrientes_parciais||{}};}
function calcLocal(data){const rows=data.ingredientes.map(i=>({quantidade_g:Number(i.quantidade_g),composicao_100g:comp(alimentos.find(f=>String(f.id)===String(i.alimento_id))||{})}));const renda=Number(data.rendimento_g);if(!(renda>0))throw Error('Informe o peso final pronto.');const out={};const keys=[['kcal','Energia','kcal'],['proteinas_g','Proteínas','g'],['carboidratos_g','Carboidratos','g'],['gorduras_g','Gorduras','g'],['fibras_g','Fibras','g'],...nutrientes.map(n=>[n.codigo,n.nome,n.unidade])];for(const [key,label,unit] of keys){let sum=0,ok=true,conhecidos=0;for(const r of rows){const v=key in r.composicao_100g?r.composicao_100g[key]:r.composicao_100g.micros[key];if(v===null||v===undefined||v===''){ok=false;continue;}sum+=Number(v)*r.quantidade_g/100;conhecidos++;}const micro=!['kcal','proteinas_g','carboidratos_g','gorduras_g','fibras_g'].includes(key);out[key]={label,unit,val:(ok||(micro&&conhecidos&&sum>0))?sum*100/renda:null,parcial:micro&&conhecidos>0&&(!ok||rows.some(r=>r.composicao_100g.micros_parciais?.[key]))};}return out;}
function resultado(o){
 const macros={kcal:o.kcal?.val,proteinas_g:o.proteinas_g?.val,carboidratos_g:o.carboidratos_g?.val,gorduras_g:o.gorduras_g?.val};
 const micros={},parciais={};
 for(const n of nutrientes){const x=o[n.codigo];if(x?.val!=null&&Number(x.val)>0){micros[n.codigo]=x.val;if(x.parcial)parciais[n.codigo]=true;}}
 $('resultado').innerHTML='<p class="muted">Composição estimada por 100 g da receita pronta, calculada com os ingredientes informados (ainda não salvos).</p>'+
   painelNutrientes(macros,micros,'Macronutrientes por 100 g','por 100 g','previa',parciais,payload().ingredientes.map(i=>{const f=alimentos.find(a=>String(a.id)===String(i.alimento_id));return {...i,nome_snapshot:f?.nome||'Ingrediente',composicao_100g:comp(f||{})};}));
 ativarAbasNutrientes($('resultado'));
 if(!$('modalPreviaReceita').open)$('modalPreviaReceita').showModal();
}
const fmt=(x,p=1)=>Number(x).toLocaleString('pt-BR',{maximumFractionDigits:p});
// Valores nutricionais de cada ingrediente para o peso efetivamente usado na receita.
function nutrienteDoIngrediente(i,chave,unidade){
 const valor=i.composicao_100g?.[chave],peso=Number(i.quantidade_g);
 if(valor==null||valor===''||!Number.isFinite(Number(valor))||!Number.isFinite(peso))return 'Sem dado';
 return fmt(Number(valor)*peso/100,1)+' '+unidade;
}
function formatarNutrientesExibicao(obterValor){
 const campos=[
  ['kcal','Calorias','kcal','calorias'],
  ['proteinas_g','Proteínas','g','proteinas'],
  ['carboidratos_g','Carboidratos','g','carboidratos'],
  ['gorduras_g','Gorduras','g','gorduras']
 ];
 return campos.map(([chave,rotulo,unidade,cor])=>`<span class="receita-nutriente receita-nutriente-${cor}">${rotulo}: <b>${esc(obterValor(chave,unidade))}</b></span>`).join('  ');
}
function nutrientePor100g(r,chave,unidade){
 const valor=r[chave+'_100g'];
 if(valor==null||valor===''||!Number.isFinite(Number(valor)))return 'Sem dado';
 return fmt(valor,1)+' '+unidade;
}
function renderizarIngrediente(i){
 const marca=String(i.marca??alimentos.find(a=>String(a.id)===String(i.alimento_id))?.marca??'').trim();
 const macros=formatarNutrientesExibicao((chave,unidade)=>nutrienteDoIngrediente(i,chave,unidade));
 return `<li><div class="receita-ingrediente-info"><span class="receita-ingrediente-nome">${esc(i.nome_snapshot||'Ingrediente')}${marca?' ('+esc(marca)+')':''}</span><small class="receita-data-detalhe">${i.data_inclusao?'Inclusão: '+esc(dataExibida(i.data_inclusao)):''}</small><small class="receita-valores-nutricionais receita-ingrediente-macros">${macros}</small></div><strong class="receita-ingrediente-peso">${fmt(i.quantidade_g,3)} g</strong></li>`;
}
async function listar(){
 const usuario=usuarioId, dados=await api('/receitas?usuarioId='+usuario);
 if(usuario!==usuarioId)return;
 receitas=dados;
 renderizarLista();
}

let auditoriaEmAndamento=false;
function formatarAuditoria(v){
 return v==null?'Sem dado':Number(v).toLocaleString('pt-BR',{maximumSignificantDigits:8});
}
function diferencaAuditoria(a,b){
 if(b==null||a==null||a===0&&b!==0)return null;
 return a===0?0:Math.abs(b-a)/a*100;
}
async function auditarReceita(id){
 if(auditoriaEmAndamento)return;
 const u=usuarioId,base='/receitas/'+encodeURIComponent(id)+'/auditoria';
 const modal=document.createElement('dialog');
 modal.className='receita-modal receita-modal-secundario';
 modal.setAttribute('aria-label','Auditoria nutricional');
 modal.innerHTML='<div class="receita-modal-head"><h2>Auditoria nutricional</h2><button type="button" class="secondary" data-fechar>Fechar</button></div><section class="receita-modal-conteudo stack"><p>Compara todos os macros e micros por 100 g. Tolerância: até 10% em relação ao cadastro atual. Nenhuma alteração sem aprovação.</p><strong data-status role="status" aria-live="polite">Carregando receita…</strong><progress data-barra style="width:100%" max="1" value="0"></progress><ol data-progresso></ol><div data-resumo></div><div data-relatorio></div><button type="button" data-aplicar disabled>Aplicar correções selecionadas</button></section>';
 document.body.appendChild(modal);
 const get=k=>modal.querySelector('[data-'+k+']'), status=get('status'),barra=get('barra'),progresso=get('progresso'),relatorio=get('relatorio'),resumo=get('resumo'),aplicar=get('aplicar');
 const close=get('fechar');
 close.onclick=()=>{if(!auditoriaEmAndamento)modal.close();};
 modal.addEventListener('cancel',e=>{if(auditoriaEmAndamento)e.preventDefault();});
 modal.addEventListener('close',()=>modal.remove(),{once:true});
 auditoriaEmAndamento=true;close.disabled=true;modal.showModal();
 const resultados=[],checks=[];
 let plano=null;
 function atualizarBotao(){aplicar.disabled=auditoriaEmAndamento||u!==usuarioId||!checks.some(x=>x.check.checked);}
 function linhaTabela(c){
  const tr=document.createElement('tr');
  const valores=[c.nome+' ('+c.unidade+')',formatarAuditoria(c.atual),formatarAuditoria(c.sugerido),c.diferenca_percentual==null?'—':formatarAuditoria(c.diferenca_percentual)+'%',({ok:'Dentro da tolerância',faltante:'Dado ausente no cadastro',divergente:'Divergência',sem_dado:'Não verificável'})[c.status]];
  for(const v of valores){const td=document.createElement('td');td.textContent=v;td.style.padding='6px';tr.appendChild(td);}
  const td=document.createElement('td');tr.appendChild(td);return {tr,td};
 }
 function tabela(){
  const t=document.createElement('table');t.style.cssText='width:100%;font-size:0.9rem;text-align:left;border-collapse:collapse';
  t.innerHTML='<thead><tr><th>Nutriente</th><th>Atual</th><th>Sugerido</th><th>Diferença</th><th>Resultado</th><th>Aprovar</th></tr></thead><tbody></tbody>';return t;
 }
 function adicionarResultado(r){
  const a=r.alimento,sec=document.createElement('details');sec.open=r.linhas.some(c=>c.status==='divergente'||c.status==='faltante');
  const titulo=document.createElement('summary'),n=r.linhas.filter(c=>['divergente','faltante'].includes(c.status)).length;
  titulo.textContent=a.nome+' · '+formatarAuditoria(a.gramas)+' g · '+n+' divergência(s) / dado(s) faltante(s)';sec.appendChild(titulo);
  if(!a.editavel){const p=document.createElement('p');p.textContent='Catálogo compartilhado ou inativo: somente leitura.';sec.appendChild(p);}
  const nota=document.createElement('p');nota.textContent=r.observacoes||'Estimativa nutricional; confira as referências antes de aprovar.';sec.appendChild(nota);
  for(const f of r.fontes||[]){try{const url=new URL(f.url);if(url.protocol!=='https:')continue;const link=document.createElement('a');link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';link.textContent=f.titulo||url.hostname;const p=document.createElement('p');p.appendChild(link);sec.appendChild(p);}catch(_){}}
  for(const a of r.alertas||[]){const p=document.createElement('p');p.textContent='Atenção: '+a.mensagem;sec.appendChild(p);}
  const t=tabela(),tbody=t.querySelector('tbody');
  const ordem={divergente:0,faltante:1,sem_dado:2,ok:3};
  for(const c of [...r.linhas].sort((a,b)=>ordem[a.status]-ordem[b.status])){
   const {tr,td}=linhaTabela(c);
   if(a.editavel&&['divergente','faltante'].includes(c.status)&&r.fontes?.length){
    const check=document.createElement('input');check.type='checkbox';check.setAttribute('aria-label','Aprovar '+c.nome+' de '+a.nome);check.onchange=atualizarBotao;td.appendChild(check);checks.push({a,c,check});
   }
   tbody.appendChild(tr);
  }
  const wrap=document.createElement('div');wrap.style.overflowX='auto';wrap.appendChild(t);sec.appendChild(wrap);relatorio.appendChild(sec);
 }
 function totais(){
  const t=tabela();t.querySelector('thead th:last-child').remove();const body=t.querySelector('tbody');
  for(const c of plano.campos){
   let soma=0,completos=true;
   for(const a of plano.alimentos){
    const r=resultados.find(r=>r.alimento.id===a.id),l=r?.linhas.find(x=>x.codigo===c.codigo);
    if(l?.sugerido==null){completos=false;break;}soma+=l.sugerido*a.gramas/plano.rendimento_g;
   }
   const atual=plano.valores[c.codigo],sugerido=completos?soma:null,d=diferencaAuditoria(atual,sugerido);
   const st=sugerido==null?'sem_dado':atual==null?'faltante':(atual===0?sugerido!==0:d>10+1e-9)?'divergente':'ok';
   const {tr,td}=linhaTabela({...c,atual,sugerido,diferenca_percentual:d,status:st});td.remove();body.appendChild(tr);
  }
  const detalhe=document.createElement('details');const tit=document.createElement('summary');tit.textContent='Composição total da receita por 100 g — atual × estimativa da pesquisa';detalhe.appendChild(tit);
  const nota=document.createElement('p');nota.textContent='O total sugerido considera todos os valores pesquisados e o rendimento final informado. Sem estimativa quando algum ingrediente não possui dado. A aplicação real usará somente as correções aprovadas.';detalhe.appendChild(nota);
  const wrap=document.createElement('div');wrap.style.overflowX='auto';wrap.appendChild(t);detalhe.appendChild(wrap);resumo.appendChild(detalhe);
 }
 try{
  plano=await api(base+'?usuarioId='+encodeURIComponent(u));modal.querySelector('h2').textContent='Auditoria · '+plano.nome;
  barra.max=Math.max(1,plano.alimentos.length);
  let erros=0;
  for(const [i,a] of plano.alimentos.entries()){
   if(u!==usuarioId)throw Error('Usuário alterado. Reabra a auditoria.');
   const li=document.createElement('li');li.textContent=a.nome+' — Pesquisando macros e micros…';progresso.appendChild(li);
   status.textContent=(i+1)+' de '+plano.alimentos.length+' — '+a.nome;
   try{
    const r=await apiIngrediente(base+'/pesquisar',{method:'POST',body:JSON.stringify({usuarioId:u,alimentoId:a.id})},600000);
    if(u!==usuarioId)throw Error('Usuário alterado.');
    resultados.push(r);adicionarResultado(r);
    const n=r.linhas.filter(x=>['faltante','divergente'].includes(x.status)).length;
    const faltam=r.linhas.filter(x=>x.status==='sem_dado').length;
    li.textContent=a.nome+' — '+n+' divergência(s) / dado(s) faltante(s); '+faltam+' sem dado verificável.';
   }catch(e){erros++;li.textContent=a.nome+' — Falha na pesquisa: '+e.message+'; seguindo para o próximo.';}
   barra.value=i+1;
  }
  totais();
  const div=resultados.reduce((n,r)=>n+r.linhas.filter(c=>c.status==='divergente').length,0),falt=resultados.reduce((n,r)=>n+r.linhas.filter(c=>c.status==='faltante').length,0),inc=resultados.reduce((n,r)=>n+r.linhas.filter(c=>c.status==='sem_dado').length,0);
  status.textContent='Auditoria concluída: '+div+' divergência(s) acima de 10%, '+falt+' dado(s) faltante(s) com sugestão, '+inc+' sem dado verificável, '+erros+' alimento(s) com falha.';
 }catch(e){status.textContent='Auditoria interrompida: '+e.message;}
 finally{auditoriaEmAndamento=false;close.disabled=false;atualizarBotao();}
 aplicar.onclick=async()=>{
  const aprovados=checks.filter(x=>x.check.checked);
  if(!aprovados.length||u!==usuarioId||auditoriaEmAndamento)return;
  const grupos=new Map();
  for(const {a,c} of aprovados){if(!grupos.has(a.id))grupos.set(a.id,{alimentoId:a.id,correcoes:[]});grupos.get(a.id).correcoes.push({codigo:c.codigo,atual:c.atual,sugerido:c.sugerido});}
  if(!window.confirm('Aplicar '+aprovados.length+' correção(ões) ao cadastro de '+grupos.size+' alimento(s) e recalcular todas as receitas vinculadas?'))return;
  auditoriaEmAndamento=true;close.disabled=true;aplicar.disabled=true;status.textContent='Gravando correções e recalculando receitas…';
  let salvo=false;
  try{
   const r=await apiIngrediente(base+'/aplicar',{method:'POST',body:JSON.stringify({usuarioId:u,itens:[...grupos.values()]})},120000);
   salvo=true;for(const x of checks){x.check.checked=false;x.check.disabled=true;}checks.length=0;
   status.textContent=r.correcoes+' correção(ões) aplicadas em '+r.alimentos+' alimento(s). Receitas vinculadas recalculadas. Execute nova auditoria para revisar novamente.';
   if(u===usuarioId){alimentos=await api('/receitas/catalogo?usuarioId='+encodeURIComponent(u));await listar();}
  }catch(e){status.textContent=(salvo?'Correções salvas; falha ao atualizar a lista: ':'Não foi possível aplicar: ')+e.message;}
  finally{auditoriaEmAndamento=false;close.disabled=false;atualizarBotao();}
 };
}

function renderizarLista(){
 const visiveis=receitas.filter(r=>Boolean(r.arquivada)===mostrandoArquivadas);
 $('tituloListaReceitas').textContent=mostrandoArquivadas?'Receitas arquivadas':'Minhas receitas';
 $('alternarArquivadas').textContent=mostrandoArquivadas?'Voltar às receitas':'Itens arquivados';
 $('alternarArquivadas').setAttribute('aria-pressed',String(mostrandoArquivadas));
 $('nova').hidden=mostrandoArquivadas;
 $('listaReceitas').innerHTML=visiveis.length?visiveis.map(r=>`<div class="list-row receita-lista-linha"><div class="receita-lista-info"><button type="button" class="receita-nome" data-ver-id="${r.id}">${esc(r.nome)}</button><small class="receita-lista-meta">Versão ${Number(r.versao_numero)||1} · Rendimento ${fmt(r.rendimento_g)} g · Valores por 100 g</small><small class="receita-valores-nutricionais receita-lista-macros">${formatarNutrientesExibicao((chave,unidade)=>nutrientePor100g(r,chave,unidade))}</small></div><div class="receita-lista-acoes">${mostrandoArquivadas?'':`<button type="button" class="secondary" data-id="${r.id}">Editar</button>`}<button type="button" class="secondary" data-arquivar-id="${r.id}" ${alterandoArquivo?'disabled':''}>${mostrandoArquivadas?'Desarquivar':'Arquivar'}</button>${mostrandoArquivadas?'':`<button type="button" class="secondary" data-auditar-id="${r.id}">Auditar</button>`}</div></div>`).join(''):'<p class="muted">'+(mostrandoArquivadas?'Nenhuma receita arquivada.':'Nenhuma receita ativa.')+'</p>';
 $('listaReceitas').querySelectorAll('[data-ver-id]').forEach(b=>b.onclick=()=>ver(b.dataset.verId));
 $('listaReceitas').querySelectorAll('button[data-id]').forEach(b=>b.onclick=()=>editar(b.dataset.id));
 $('listaReceitas').querySelectorAll('[data-auditar-id]').forEach(b=>b.onclick=()=>auditarReceita(b.dataset.auditarId));
 $('listaReceitas').querySelectorAll('[data-arquivar-id]').forEach(b=>b.onclick=()=>alterarArquivamento(b.dataset.arquivarId,!mostrandoArquivadas));
}
async function alterarArquivamento(id,arquivada){
 if(alterandoArquivo)return;
 const usuario=usuarioId;
 alterandoArquivo=true;renderizarLista();
 try{
  const salvo=await api('/receitas/'+encodeURIComponent(id)+'/arquivamento',{method:'PATCH',body:JSON.stringify({usuarioId:usuario,arquivada})});
  if(usuario!==usuarioId)return;
  receitas=receitas.map(r=>String(r.id)===String(salvo.id)?{...r,arquivada:salvo.arquivada}:r);
  alertar(arquivada?'Receita arquivada.':'Receita desarquivada.');
 }catch(e){if(usuario===usuarioId)alertar(e.message,true);}
 finally{alterandoArquivo=false;renderizarLista();}
}
function graficoMacros(dados,titulo,escopo){
 const campos=[
  {chave:'proteinas_g',nome:'Proteínas',cls:'proteina',fator:4},
  {chave:'carboidratos_g',nome:'Carboidratos',cls:'carboidrato',fator:4},
  {chave:'gorduras_g',nome:'Gorduras',cls:'gordura',fator:9}
 ];
 const completo=campos.every(c=>dados[c.chave]!=null&&Number.isFinite(Number(dados[c.chave]))&&Number(dados[c.chave])>=0);
 const total=completo?campos.reduce((s,c)=>s+Number(dados[c.chave])*c.fator,0):0;
 let visual='<p class="muted receita-sem-grafico">Dados insuficientes para calcular a distribuição dos macronutrientes.</p>';
 if(total>0){
  const p1=Number(dados.proteinas_g)*4/total*100,p2=Number(dados.carboidratos_g)*4/total*100;
  const limite1=p1.toFixed(4),limite2=(p1+p2).toFixed(4);
  const etiqueta=campos.map(c=>c.nome+' '+fmt(Number(dados[c.chave])*c.fator/total*100)+'%').join(', ');
  visual=`<div class="receita-grafico" role="img" title="${esc(etiqueta)}" aria-label="Distribuição energética ${esc(escopo)}: ${esc(etiqueta)}" style="background:conic-gradient(#60a5fa 0 ${limite1}%,#fbbf24 ${limite1}% ${limite2}%,#a78bfa ${limite2}% 100%)"><span>Macros</span></div>`;
 }else if(completo)visual='<p class="muted receita-sem-grafico">Sem energia proveniente de macronutrientes para representar.</p>';
 const legenda=campos.map(c=>`<div class="receita-macro-linha"><span class="receita-macro-rotulo"><i class="receita-cor ${c.cls}" aria-hidden="true"></i>${c.nome}</span><strong>${dados[c.chave]==null?'Sem dado':fmt(dados[c.chave],2)+' g'+(total>0?' · '+fmt(Number(dados[c.chave])*c.fator/total*100)+'%':'')}</strong></div>`).join('');
 return `<h3>${esc(titulo)}</h3><p class="receita-energia">${dados.kcal==null?'Energia sem dado':fmt(dados.kcal,2)+' kcal'}</p>${visual}<div class="receita-macros-legenda">${legenda}</div><p class="muted receita-grafico-nota">Distribuição energética: proteínas e carboidratos 4 kcal/g; gorduras 9 kcal/g.</p>`;
}
function formatarMicro(v){
 if(v>0&&v<0.000001)return v.toExponential(2).replace('.',',');
 return fmt(v,9);
}
// Zero é informação conhecida; ausência ou valor inválido mantém a análise parcial.
function microsDeComposicao(item){
 const c=item?.composicao_100g;
 if(!c)return {};
 let micros=c.micros||c.micronutrientes_100g||{};
 if(typeof micros==='string'){try{micros=JSON.parse(micros);}catch(_){micros={};}}
 return micros&&typeof micros==='object'?micros:{};
}
function faltantesDaReceita(codigo,ingredientes){
 const vistos=new Set();
 return (Array.isArray(ingredientes)?ingredientes:[]).filter(i=>{
  const m=microsDeComposicao(i),valor=m[codigo];
  const naoInformado=valor===undefined||valor===null||valor===''||!Number.isFinite(Number(valor))||Number(valor)<0;
  const parcial=Boolean(i.composicao_100g?.micros_parciais?.[codigo]);
  const chave=String(i.alimento_id||'')+':'+String(i.nome_snapshot||'');
  if((!naoInformado&&!parcial)||vistos.has(chave))return false;
  vistos.add(chave);return true;
 });
}
function linhaFaltantesMicro(codigo,ingredientes){
 const ausentes=faltantesDaReceita(codigo,ingredientes);
 if(!ausentes.length)return '';
 return '<div class="receita-micro-faltantes"><small>Sem informação em:</small><div class="receita-micro-alimentos">'+
  ausentes.map(i=>{
   const alimento=alimentos.find(a=>String(a.id)===String(i.alimento_id));
   const receita=receitas.find(r=>String(r.alimento_id)===String(i.alimento_id));
   const nome=esc(i.nome_snapshot||alimento?.nome||'Ingrediente');
   if(!/^\d+$/.test(String(i.alimento_id)))return '<span>'+nome+'</span>';
   const atributo=receita?'data-abrir-micro-receita="'+esc(receita.id)+'"':'data-editar-micro-alimento="'+esc(i.alimento_id)+'" data-editar-micro-codigo="'+esc(codigo)+'"';
   return '<button type="button" class="receita-micro-corrigir" '+atributo+' title="'+(receita?'Abrir receita e revisar seus ingredientes':'Editar micronutriente do alimento')+'">'+nome+(receita?' (receita)':'')+'</button>';
  }).join('')+'</div></div>';
}
function listaMicronutrientes(valores,titulo,parciais={},ingredientes=[]){
 const itens=nutrientes.map(n=>({
  codigo:n.codigo,nome:String(n.nome||n.codigo),unidade:String(n.unidade||''),
  valor:valores?.[n.codigo]==null?null:Number(valores[n.codigo]),
  parcial:Boolean(parciais[n.codigo])
 })).filter(n=>n.valor!=null&&Number.isFinite(n.valor)&&n.valor>0)
   .sort((a,b)=>b.valor-a.valor||a.nome.localeCompare(b.nome,'pt-BR'));
 if(!itens.length)return `<h3>${esc(titulo)}</h3><p class="muted receita-micros-vazio">Nenhum micronutriente positivo encontrado nos dados cadastrados dos ingredientes.</p>`;
 const temParcial=itens.some(n=>n.parcial);
 return `<h3>${esc(titulo)}</h3><ul class="receita-micros-lista">${itens.map(n=>`<li class="receita-micro-item"><div class="receita-micro-descricao"><span>${esc(n.nome)}${n.parcial?' <small class="receita-micro-parcial" title="Um ou mais ingredientes não têm este micronutriente cadastrado.">parcial</small>':''}</span>${n.parcial?linhaFaltantesMicro(n.codigo,ingredientes):''}</div><strong>${formatarMicro(n.valor)} ${esc(n.unidade)}</strong></li>`).join('')}</ul>${temParcial?'<p class="muted receita-micro-aviso">Parcial: soma dos ingredientes com dados disponíveis. O total real pode ser maior.</p>':''}`;
}
function painelNutrientes(dados,totaisMicros,titulo,escopo,prefixo,parciais={},ingredientes=[]){
 const macroid=prefixo+'-macros',microid=prefixo+'-micros';
 const macroTab=prefixo+'-aba-macros',microTab=prefixo+'-aba-micros';
 return `<div class="receita-abas" role="tablist" aria-label="Composição nutricional ${esc(escopo)}">
  <button type="button" id="${macroTab}" class="receita-aba" role="tab" aria-selected="true" aria-controls="${macroid}" tabindex="0">Macronutrientes</button>
  <button type="button" id="${microTab}" class="receita-aba" role="tab" aria-selected="false" aria-controls="${microid}" tabindex="-1">Micronutrientes</button>
 </div>
 <div id="${macroid}" class="receita-aba-painel" role="tabpanel" aria-labelledby="${macroTab}">${graficoMacros(dados,titulo,escopo)}</div>
 <div id="${microid}" class="receita-aba-painel" role="tabpanel" aria-labelledby="${microTab}" hidden>${listaMicronutrientes(totaisMicros,'Micronutrientes '+escopo,parciais,ingredientes)}</div>`;
}
function ativarAbasNutrientes(raiz=$('detalheConteudo')){
 raiz.querySelectorAll('.receita-abas').forEach(grupo=>{
  const tabs=[...grupo.querySelectorAll('[role="tab"]')];
  function selecionar(tab){
   for(const b of tabs){
    const ativa=b===tab;
    b.setAttribute('aria-selected',String(ativa));
    b.tabIndex=ativa?0:-1;
    const painel=$(b.getAttribute('aria-controls'));
    if(painel)painel.hidden=!ativa;
   }
  }
  tabs.forEach((tab,i)=>{
   tab.addEventListener('click',()=>selecionar(tab));
   tab.addEventListener('keydown',e=>{
    const direcao=e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0;
    const destino=direcao?tabs[(i+direcao+tabs.length)%tabs.length]:
      e.key==='Home'?tabs[0]:e.key==='End'?tabs[tabs.length-1]:null;
    if(destino){e.preventDefault();selecionar(destino);destino.focus();}
   });
  });
 });
}
function microsDoAlimento(food){
 let m=food?.micronutrientes_100g||{};
 if(typeof m==='string'){try{m=JSON.parse(m);}catch(_){m={};}}
 return m&&typeof m==='object'&&!Array.isArray(m)?m:{};
}
async function abrirEditorMicronutriente(alimentoId,codigo){
 if(microSalvando||!/^\d+$/.test(String(alimentoId)))return;
 const user=usuarioId;
 const n=nutrientes.find(item=>item.codigo===codigo);
 if(!n)return alertar('Micronutriente não encontrado. Atualize a página.',true);
 try{
  const food=await api('/alimentos/'+encodeURIComponent(alimentoId)+'?usuarioId='+encodeURIComponent(user));
  if(user!==usuarioId)return;
  if(food.fonte==='receita'||food.tipo==='receita'){
   const recipe=receitas.find(r=>String(r.alimento_id)===String(food.id));
   if(recipe)return ver(recipe.id);
   throw Error('Esta entrada é uma receita. Abra o cadastro da receita para revisar seus ingredientes.');
  }
  alimentoMicrosEmEdicao=food;
  codigoMicroEmEdicao=codigo;
  const micros=microsDoAlimento(food);
  const input=(nutriente,principal=false)=>{
   const valor=micros[nutriente.codigo],atual=valor===null||valor===undefined?'':String(valor);
   return '<label class="avn-field" for="microIngrediente_'+esc(nutriente.codigo)+'">'+esc(nutriente.nome)+' ('+esc(nutriente.unidade)+') por 100 g'+
    '<input type="number" class="receita-micro-input" id="microIngrediente_'+esc(nutriente.codigo)+'" data-micro="'+esc(nutriente.codigo)+'" min="0" max="1000000" step="any" inputmode="decimal" value="'+esc(atual)+'" placeholder="Sem informação"'+(principal?' required':'')+'></label>';
  };
  $('tituloEditarIngredienteMicro').textContent='Editar alimento · '+food.nome;
  $('destaqueEditorIngredienteMicro').innerHTML=input(n,true)+'<small>Corrija o valor deste micronutriente. Zero significa valor conhecido como zero; não use zero para informação desconhecida.</small>';
  $('outrosEditorIngredienteMicro').innerHTML=nutrientes.filter(x=>x.codigo!==codigo).map(x=>input(x)).join('');
  const permitido=String(food.usuario_id)===String(user);
  $('descricaoEditorIngredienteMicro').textContent=permitido?'A edição será salva no cadastro do alimento. Ao concluir, a receita será recalculada e uma nova versão será registrada somente se a composição mudar.':'Este alimento pertence ao catálogo compartilhado e não pode ser alterado diretamente neste usuário.';
  $('salvarEditorIngredienteMicro').disabled=!permitido;
  $('erroEditorIngredienteMicro').hidden=true;
  const modal=$('modalEditarIngredienteMicro');
  if(!modal.open)modal.showModal();
  const destaque=$('microIngrediente_'+codigo);
  if(destaque)destaque.focus({preventScroll:true});
 }catch(e){alertar('Não foi possível abrir o ingrediente: '+e.message,true);}
}
async function salvarEditorMicronutriente(event){
 event.preventDefault();
 if(microSalvando||!alimentoMicrosEmEdicao||!codigoMicroEmEdicao)return;
 const food=alimentoMicrosEmEdicao,user=usuarioId,erro=$('erroEditorIngredienteMicro');
 if(String(food.usuario_id)!==String(user)){
  erro.textContent='O alimento não pertence a este usuário.';erro.hidden=false;return;
 }
 const micros={...microsDoAlimento(food)};
 for(const input of $('formEditarIngredienteMicro').querySelectorAll('input[data-micro]')){
  const codigo=input.dataset.micro,raw=input.value.trim();
  if(!raw){delete micros[codigo];continue;}
  const numero=Number(raw);
  if(!input.checkValidity()||!Number.isFinite(numero)||numero<0||numero>1000000){
   erro.textContent='Informe um valor válido para '+(nutrientes.find(n=>n.codigo===codigo)?.nome||codigo)+'.';
   erro.hidden=false;input.focus();return;
  }
  micros[codigo]=numero;
 }
 const data={usuarioId:user,tipo:food.tipo||'alimento',nome:food.nome,marca:food.marca||'',
  preparo:food.preparo||'',porcao_nome:food.porcao_nome||'',porcao_gramas:food.porcao_gramas??null,
  micronutrientes_100g:micros};
 for(const key of ['kcal','proteinas_g','carboidratos_g','gorduras_g','fibras_g'])data[key+'_100g']=food[key+'_100g']??null;
 const detail=$('modalDetalheReceita').open?receitaEmDetalhe:null;
 const previaAberta=$('modalPreviaReceita').open;
 microSalvando=true;$('salvarEditorIngredienteMicro').disabled=true;erro.hidden=true;
 let salvo=false;
 try{
  await api('/alimentos/'+encodeURIComponent(food.id),{method:'PUT',body:JSON.stringify(data)});
  salvo=true;
  $('modalEditarIngredienteMicro').close();
  alimentoMicrosEmEdicao=null;codigoMicroEmEdicao='';
  if(user!==usuarioId){alertar('Alimento salvo. O usuário foi trocado; recarregue a receita.',true);return;}
  // O detalhe da receita utiliza snapshots: atualize explicitamente a versão atual
  // depois de corrigir o alimento, sem modificar o histórico de versões anteriores.
  if(detail&&String(detail.usuario_id)===String(user)&&
     detail.ingredientes?.some(i=>String(i.alimento_id)===String(food.id))){
   await api('/receitas/'+encodeURIComponent(detail.id),{method:'PUT',
    body:JSON.stringify({usuarioId:user,nome:detail.nome,preparo:detail.preparo,
     rendimento_g:detail.rendimento_g,ingredientes:detail.ingredientes.map(i=>({
      alimento_id:i.alimento_id,quantidade_g:i.quantidade_g
     }))})});
  }
  alimentos=await api('/receitas/catalogo?usuarioId='+encodeURIComponent(user));
  if(user!==usuarioId)return;
  await listar();
  if(detail&&$('modalDetalheReceita').open){
   await ver(detail.id);
   for(const prefixo of ['receita-inteira','receita-cem-gramas'])
    document.getElementById(prefixo+'-aba-micros')?.click();
  }
  if(previaAberta&&$('modalPreviaReceita').open){
   resultado(calcLocal(payload()));
   document.getElementById('previa-aba-micros')?.click();
  }
  alertar(previaAberta?'Alimento salvo e prévia atualizada. Para gravar esta composição na receita, clique em Salvar nova versão.':'Micronutriente do alimento salvo e análise da receita atualizada.');
 }catch(e){
  const mensagem=salvo?'O alimento foi salvo, mas houve erro ao recalcular ou atualizar a receita na tela: ':'Não foi possível salvar a composição: ';
  if(salvo)alertar(mensagem+e.message,true);
  else{erro.textContent=mensagem+e.message;erro.hidden=false;}
 }finally{
  microSalvando=false;
  if($('modalEditarIngredienteMicro').open)$('salvarEditorIngredienteMicro').disabled=false;
 }
}
async function ver(id){
 const usuario=usuarioId;
 try{
  const r=await api('/receitas/'+id+'?usuarioId='+usuario);
  if(usuario!==usuarioId)return;
  // O servidor soma os nutrientes dos ingredientes nas quantidades cadastradas.
  // A composição por 100 g é obtida desse total usando o rendimento final.
  const totais=r.totais_ingredientes;
  const cemGramas=r.composicao_100g;
  const parciais=r.micronutrientes_parciais||{};
  const graficoInteiro=painelNutrientes(totais,r.micronutrientes_totais||{},'Macronutrientes da receita inteira','da receita inteira','receita-inteira',parciais,r.ingredientes);
  const grafico100g=painelNutrientes(cemGramas,cemGramas.micronutrientes_100g||{},'Macronutrientes por 100 g','por 100 g','receita-cem-gramas',parciais,r.ingredientes);
  const ingredientes=Array.isArray(r.ingredientes)?r.ingredientes:[];
  const historico=(Array.isArray(r.versoes)?r.versoes:[]).map(v=>{
   const itens=Array.isArray(v.ingredientes)?v.ingredientes:[];
   const lista=itens.map(i=>'<li>'+esc(i.nome_snapshot)+': '+fmt(i.quantidade_g,3)+' g</li>').join('');
   return '<details class="receita-versao-historica"><summary>Versão '+esc(v.numero)+' · '+esc(v.nome)+' · '+fmt(v.rendimento_g,3)+' g</summary>'+
    '<p>Rendimento: '+fmt(v.rendimento_g,3)+' g · Preparo: '+esc(v.preparo||'não informado')+'</p>'+
    '<ul>'+lista+'</ul></details>';
  }).join('');
  const total=ingredientes.reduce((s,i)=>s+Number(i.quantidade_g||0),0);
  receitaEmDetalhe=r;
  $('detalheTitulo').textContent=r.nome;
  $('detalheConteudo').innerHTML=`<div class="receita-detalhe-grid">
   <section class="receita-descricao"><h3>Ingredientes</h3>
    <p class="receita-pesos"><strong>Ingredientes:</strong> ${fmt(total,3)} g<br><strong>Rendimento pronto:</strong> ${fmt(r.rendimento_g,3)} g</p>
    <ul class="receita-ingredientes-detalhe">${ingredientes.map(renderizarIngrediente).join('')}</ul>
    <p class="receita-preparo"><strong>Preparo:</strong> ${esc(r.preparo||'Não informado')}</p>
    <button type="button" class="secondary" id="editarDoDetalhe">Editar receita</button>
   </section>
   <section class="receita-macros" aria-label="Macronutrientes do bolo inteiro">${graficoInteiro}</section>
   <section class="receita-macros" aria-label="Macronutrientes por 100 gramas">${grafico100g}</section>
   </div>
   <section class="receita-historico"><h3>Histórico de versões</h3>
   <p class="muted">Cada versão conserva seus ingredientes e rendimento. Fórmulas anteriores à implantação não podem ser reconstruídas retroativamente.</p>
   ${historico||'<p class="muted">Sem versões disponíveis.</p>'}</section>`;
  $('editarDoDetalhe').onclick=()=>editar(id);
  ativarAbasNutrientes();
  if(!$('modalDetalheReceita').open)$('modalDetalheReceita').showModal();
 }catch(e){alertar(e.message,true);}
}
function nova(){limparImportador();editId=null;$('titulo').textContent='Nova receita';$('salvarReceita').textContent='Salvar receita';$('nome').value='';$('preparo').value='';$('rendimento').value='';$('ingredientes').innerHTML='';$('resultado').innerHTML='';addRow();}
async function editar(id){const usuario=usuarioId;try{const r=await api('/receitas/'+id+'?usuarioId='+usuario);if(usuario!==usuarioId)return;limparImportador();editId=id;$('titulo').textContent='Editar receita';$('salvarReceita').textContent='Salvar nova versão';$('nome').value=r.nome;$('preparo').value=r.preparo||'';$('rendimento').value=r.rendimento_g;$('ingredientes').innerHTML='';r.ingredientes.forEach(i=>addRow(i.alimento_id,i.quantidade_g,i));$('resultado').innerHTML='';if($('modalDetalheReceita').open)$('modalDetalheReceita').close();if(!$('modalReceita').open)$('modalReceita').showModal();}catch(e){alertar(e.message,true)}}
async function init(){try{
 $('alternarArquivadas').onclick=()=>{mostrandoArquivadas=!mostrandoArquivadas;renderizarLista();};
 $('fecharEditorIngredienteMicro').onclick=()=>$('modalEditarIngredienteMicro').close();
 $('cancelarEditorIngredienteMicro').onclick=()=>$('modalEditarIngredienteMicro').close();
 $('formEditarIngredienteMicro').onsubmit=salvarEditorMicronutriente;
 document.addEventListener('click',event=>{
  const food=event.target.closest('button[data-editar-micro-alimento]');
  if(food){
   event.preventDefault();
   abrirEditorMicronutriente(food.dataset.editarMicroAlimento,food.dataset.editarMicroCodigo);
   return;
  }
  const recipe=event.target.closest('button[data-abrir-micro-receita]');
  if(recipe){event.preventDefault();ver(recipe.dataset.abrirMicroReceita);}
 });
 const r=await fetch('/api/avn/usuarios',{credentials:'same-origin'});if(!r.ok)throw Error('Erro ao buscar usuários.');const users=await r.json();$('usuario').innerHTML=users.map(u=>`<option value="${u.id}">${esc(u.nome)}</option>`).join('');const params=new URLSearchParams(window.location.search);const requested=params.get('usuario_id');const stored=localStorage.getItem('avn_nutricao_usuario')||localStorage.getItem('avn_treinos_usuario');$('usuario').value=users.some(u=>String(u.id)===requested)?requested:(users.some(u=>String(u.id)===stored)?stored:users[0]?.id||'');$('usuario').onchange=()=>{if($('modalEditarIngredienteMicro').open)$('modalEditarIngredienteMicro').close();alimentoMicrosEmEdicao=null;receitaEmDetalhe=null;if($('modalImportacaoReceita').open)$('modalImportacaoReceita').close();if($('modalPreviaReceita').open)$('modalPreviaReceita').close();if($('modalReceita').open)$('modalReceita').close();if($('modalDetalheReceita').open)$('modalDetalheReceita').close();carregar()};$('nova').onclick=()=>{nova();$('modalReceita').showModal()};$('fecharModalReceita').onclick=()=>{if($('modalImportacaoReceita').open)$('modalImportacaoReceita').close();if($('modalPreviaReceita').open)$('modalPreviaReceita').close();$('modalReceita').close()};$('abrirImportacao').onclick=()=>{if(!$('modalImportacaoReceita').open)$('modalImportacaoReceita').showModal()};$('fecharImportacao').onclick=()=>{if(!aplicandoImportacao)$('modalImportacaoReceita').close()};$('modalImportacaoReceita').addEventListener('cancel',e=>{if(aplicandoImportacao)e.preventDefault();});$('fecharPrevia').onclick=()=>$('modalPreviaReceita').close();$('fecharDetalheReceita').onclick=()=>$('modalDetalheReceita').close();$('adicionar').onclick=()=>addRow();$('interpretarReceita').onclick=interpretarReceita;$('aplicarImportacao').onclick=aplicarImportacao;$('textoReceita').oninput=invalidarImportacao;
$('selecionarImagemReceita').onclick=()=>$('arquivoImagemReceita').click();
$('arquivoImagemReceita').onchange=e=>receberImagemReceita(e.target.files?.[0]);
$('removerImagemReceita').onclick=removerImagemReceita;
document.addEventListener('paste',e=>{
 if(!$('modalImportacaoReceita').open)return;
 const imagem=[...(e.clipboardData?.items||[])].find(item=>item.type.startsWith('image/'));
 if(!imagem)return;
 e.preventDefault();
 receberImagemReceita(imagem.getAsFile());
});
const areaImagem=$('areaImagemReceita');
areaImagem.addEventListener('dragover',e=>{if([...e.dataTransfer.types].includes('Files'))e.preventDefault();});
areaImagem.addEventListener('drop',e=>{e.preventDefault();receberImagemReceita([...e.dataTransfer.files].find(file=>file.type.startsWith('image/'))||e.dataTransfer.files[0]);});$('calcular').onclick=()=>{try{resultado(calcLocal(payload()))}catch(e){alertar(e.message,true)}};$('form').onsubmit=async e=>{e.preventDefault();if(aplicandoImportacao)return;try{const body=payload();const salvo=await api('/receitas'+(editId?'/'+editId:''),{method:editId?'PUT':'POST',body:JSON.stringify(body)});alertar('Receita salva na versão '+salvo.versao_numero+'. O Diário preserva a versão dos lançamentos futuros.');if($('modalPreviaReceita').open)$('modalPreviaReceita').close();if($('modalImportacaoReceita').open)$('modalImportacaoReceita').close();$('modalReceita').close();await carregar();}catch(err){alertar(err.message,true)}};await carregar();
 const alimentoId=params.get('alimento_id'),receitaId=params.get('editar');
 if((alimentoId&&/^\d+$/.test(alimentoId))||(receitaId&&/^\d+$/.test(receitaId))){
  const receita=receitas.find(r=>alimentoId?String(r.alimento_id)===alimentoId:String(r.id)===receitaId);
  if(receita)await editar(receita.id);
  else alertar('Receita não encontrada para o usuário selecionado.',true);
 }
 }catch(e){alertar(e.message,true)}}
async function carregar(){const novoUsuario=$('usuario').value;if(novoUsuario!==usuarioId){mostrandoArquivadas=false;receitas=[];renderizarLista();}usuarioId=novoUsuario;if(!usuarioId)return;nova();alimentos=await api('/receitas/catalogo?usuarioId='+usuarioId);nutrientes=(await api('/nutrientes')).micros;await listar();}
init();})();
