/* AVN — Perfil de treinamento e Minha Academia. Apenas Render. */
(()=>{'use strict';
const $=id=>document.getElementById(id),A='/avn/sistema/api/treinos/config',isProfile=document.body.dataset.config==='perfil';
let usuario='',equipamentos=[],selecionados=new Set(),exercicios=[],requisitosId=null,formDirty=false;
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function api(path,options={}){const res=await fetch(A+path,{credentials:'same-origin',headers:{'Content-Type':'application/json'},...options});if(res.redirected&&res.url.includes('/login'))throw Error('Sessão expirada.');const j=await res.json();if(!res.ok)throw Error(j.erro||'Erro ao acessar API.');return j;}
function msg(text,error=false){const e=$('config-msg');e.hidden=false;e.className='config-msg'+(error?' error':'');e.textContent=text;}
async function users(){const res=await fetch('/api/avn/usuarios',{credentials:'same-origin'});if(!res.ok)throw Error('Não foi possível carregar usuários.');const data=await res.json();const last=localStorage.getItem('avn_treinos_usuario');usuario=data.some(x=>String(x.id)===last)?last:String(data[0]?.id||'');$('usuario').innerHTML='<option value="">Selecione usuário</option>'+data.map(x=>`<option value="${x.id}">${esc(x.nome)}</option>`).join('');$('usuario').value=usuario;
 $('usuario').onchange=()=>{usuario=$('usuario').value;localStorage.setItem('avn_treinos_usuario',usuario);formDirty=false;load().catch(e=>msg(e.message,true));};}
const field=(name,value,opts=[])=>`<label>${name}<select id="${name}">${opts.map(o=>`<option value="${o[0]}" ${o[0]===value?'selected':''}>${o[1]}</option>`).join('')}</select></label>`;
async function profile(){const p=await api('/perfil?usuario_id='+usuario);$('config-content').innerHTML=`<section class="card stack"><h2>Seu Perfil de Treinamento</h2><p class="hint">Experiência técnica e composição corporal são avaliadas separadamente. Uma avaliação física desfavorável não determina seu nível de musculação.</p>
<div class="config-grid">
${field('nivel',p.nivel,[['nao_informado','Não informado'],['iniciante','Iniciante'],['intermediario','Intermediário'],['avancado','Avançado']])}
<label>Anos de experiência<input type="number" id="anos_experiencia" min="0" max="80" step="0.5" value="${esc(p.anos_experiencia??'')}"></label>
${field('regularidade',p.regularidade,[['nao_informada','Não informada'],['regular','Treinando regularmente'],['retornando','Retomando após pausa'],['irregular','Treinando irregularmente']])}
<label>Dias disponíveis por semana<input type="number" id="dias_semana" min="1" max="7" step="1" value="${esc(p.dias_semana??'')}"></label>
<label>Minutos disponíveis por sessão<input type="number" id="duracao_min" min="15" max="240" step="5" value="${esc(p.duracao_min??'')}"></label>
${field('objetivo',p.objetivo,[['nao_informado','Não informado'],['recomposicao','Reduzir gordura e preservar massa magra'],['hipertrofia','Hipertrofia'],['forca','Aumentar força'],['condicionamento','Condicionamento']])}
</div><label>Limitações, dores, lesões ou restrições atuais<textarea id="limitacoes" maxlength="1200" rows="3" placeholder="Informe o que sabe; vazio significa não informado, NÃO ausência comprovada de limitações.">${esc(p.limitacoes)}</textarea></label>
<label>Preferências, modalidades e observações sobre seu treinamento<textarea id="preferencias" maxlength="1200" rows="3" placeholder="Ex.: musculação avançada, jiu-jítsu, exercícios preferidos, histórico recente.">${esc(p.preferencias)}</textarea></label>
<div class="config-actions"><button class="btn primary" id="salvarPerfil">Salvar perfil</button><a class="btn" href="/avn/sistema/minha-academia">Minha Academia</a><a class="btn" href="/avn/sistema/montador">Abrir Montador</a></div></section>`;
 $('salvarPerfil').onclick=async()=>{try{const data={usuario_id:usuario};['nivel','anos_experiencia','regularidade','dias_semana','duracao_min','objetivo','limitacoes','preferencias'].forEach(k=>data[k]=$(k).value);await api('/perfil',{method:'PUT',body:JSON.stringify(data)});msg('Perfil salvo. A IA o usará na próxima sugestão semanal.');}catch(e){msg(e.message,true);}};
}

/* Classificação visual do inventário: não altera os requisitos de compatibilidade.
 * Fotos de referência de exercícios: Free Exercise DB (Unlicense), revisão fixada.
 * Não mostramos fotos de modelos diferentes para os aparelhos sem referência. */
const EQUIP_INFO={
 "maquina-supino": [
  "Peito",
  "Machine_Bench_Press/0.jpg"
 ],
 "supino-inclinado-maquina": [
  "Peito",
  "Leverage_Incline_Chest_Press/0.jpg"
 ],
 "peck-deck": [
  "Peito",
  "Butterfly/0.jpg"
 ],
 "puxada-alta": [
  "Costas",
  "Wide-Grip_Lat_Pulldown/0.jpg"
 ],
 "remada-baixa": [
  "Costas",
  "Seated_Cable_Rows/0.jpg"
 ],
 "remada-articulada": [
  "Costas",
  null
 ],
 "remada-cavalinho": [
  "Costas",
  "Lying_T-Bar_Row/0.jpg"
 ],
 "barra-assistida": [
  "Costas",
  null
 ],
 "barra-fixa": [
  "Costas",
  "Pullups/0.jpg"
 ],
 "crucifixo-inverso": [
  "Ombros",
  "Reverse_Machine_Flyes/0.jpg"
 ],
 "desenvolvimento-maquina": [
  "Ombros",
  "Machine_Shoulder_Military_Press/0.jpg"
 ],
 "elevacao-lateral-maquina": [
  "Ombros",
  null
 ],
 "banco-scott": [
  "Bíceps",
  "Preacher_Curl/0.jpg"
 ],
 "rosca-scott-maquina": [
  "Bíceps",
  "Machine_Preacher_Curls/0.jpg"
 ],
 "estacao-paralelas": [
  "Tríceps",
  "Parallel_Bar_Dip/0.jpg"
 ],
 "triceps-maquina": [
  "Tríceps",
  "Machine_Triceps_Extension/0.jpg"
 ],
 "paralela-assistida": [
  "Tríceps",
  null
 ],
 "leg-press-45": [
  "Quadríceps",
  "Leg_Press/0.jpg"
 ],
 "leg-press-horizontal": [
  "Quadríceps",
  null
 ],
 "hack-squat": [
  "Quadríceps",
  "Hack_Squat/0.jpg"
 ],
 "cadeira-extensora": [
  "Quadríceps",
  "Leg_Extensions/0.jpg"
 ],
 "cinto-agachamento": [
  "Quadríceps",
  null
 ],
 "mesa-flexora": [
  "Posteriores de coxa",
  "Lying_Leg_Curls/0.jpg"
 ],
 "cadeira-flexora": [
  "Posteriores de coxa",
  "Seated_Leg_Curl/0.jpg"
 ],
 "maquina-gluteos": [
  "Glúteos",
  null
 ],
 "maquina-elevacao-pelvica": [
  "Glúteos",
  null
 ],
 "cadeira-adutora": [
  "Adutores",
  "Thigh_Adductor/0.jpg"
 ],
 "cadeira-abdutora": [
  "Abdutores",
  "Thigh_Abductor/0.jpg"
 ],
 "panturrilha-em-pe": [
  "Panturrilhas",
  "Standing_Calf_Raises/0.jpg"
 ],
 "panturrilha-sentado": [
  "Panturrilhas",
  "Seated_Calf_Raise/0.jpg"
 ],
 "abdominal-maquina": [
  "Abdômen",
  "Ab_Crunch_Machine/0.jpg"
 ],
 "ab-wheel": [
  "Abdômen",
  "Ab_Roller/0.jpg"
 ],
 "banco-abdominal": [
  "Abdômen",
  "Decline_Crunch/0.jpg"
 ],
 "banco-lombar": [
  "Lombar",
  "Hyperextensions_Back_Extensions/0.jpg"
 ],
 "esteira": [
  "Cardio",
  "Running_Treadmill/0.jpg"
 ],
 "bicicleta-ergometrica": [
  "Cardio",
  "Bicycling_Stationary/0.jpg"
 ],
 "eliptico": [
  "Cardio",
  "Elliptical_Trainer/0.jpg"
 ],
 "remo-ergometro": [
  "Cardio",
  "Rowing_Stationary/0.jpg"
 ],
 "escada-ergometrica": [
  "Cardio",
  "Stairmaster/0.jpg"
 ],
 "corda-pular": [
  "Cardio",
  "Rope_Jumping/0.jpg"
 ],
 "halteres": [
  "Multiuso",
  "Dumbbell_Bench_Press/0.jpg"
 ],
 "barra-olimpica": [
  "Multiuso",
  "Barbell_Squat/0.jpg"
 ],
 "anilhas": [
  "Multiuso",
  "Plate_Pinch/0.jpg"
 ],
 "kettlebell": [
  "Multiuso",
  "Two-Arm_Kettlebell_Row/0.jpg"
 ],
 "barra-w": [
  "Multiuso",
  "EZ-Bar_Curl/0.jpg"
 ],
 "barra-h": [
  "Multiuso",
  null
 ],
 "banco-reto": [
  "Multiuso",
  "Bench_Dips/0.jpg"
 ],
 "banco-regulavel": [
  "Multiuso",
  "Incline_Dumbbell_Press/0.jpg"
 ],
 "rack-agachamento": [
  "Multiuso",
  "Barbell_Squat/0.jpg"
 ],
 "suporte-agachamento": [
  "Multiuso",
  null
 ],
 "smith": [
  "Multiuso",
  "Smith_Machine_Squat/0.jpg"
 ],
 "polia-ajustavel": [
  "Multiuso",
  "Cable_Chest_Press/0.jpg"
 ],
 "crossover": [
  "Multiuso",
  "Cable_Crossover/0.jpg"
 ],
 "faixa-elastica": [
  "Multiuso",
  "Band_Pull_Apart/0.jpg"
 ],
 "faixa-suspensao": [
  "Multiuso",
  "Suspended_Split_Squat/0.jpg"
 ],
 "bola-suica": [
  "Multiuso",
  "Exercise_Ball_Crunch/0.jpg"
 ],
 "mini-band": [
  "Multiuso",
  null
 ],
 "caneleira": [
  "Multiuso",
  null
 ],
 "tornozeleira": [
  "Multiuso",
  null
 ],
 "step": [
  "Acessórios e mobilidade",
  "Front_Box_Jump/0.jpg"
 ],
 "parede": [
  "Acessórios e mobilidade",
  "Calf_Stretch_Hands_Against_Wall/0.jpg"
 ],
 "cadeira": [
  "Acessórios e mobilidade",
  "Chair_Leg_Extended_Stretch/0.jpg"
 ],
 "colchonete": [
  "Acessórios e mobilidade",
  null
 ],
 "toalha": [
  "Acessórios e mobilidade",
  "Standing_Towel_Triceps_Extension/0.jpg"
 ],
 "porta": [
  "Acessórios e mobilidade",
  null
 ]
};
const EQUIP_GROUPS=["Peito","Costas","Ombros","Bíceps","Tríceps","Quadríceps","Posteriores de coxa","Glúteos","Adutores","Abdutores","Panturrilhas","Abdômen","Lombar","Cardio","Multiuso","Acessórios e mobilidade","Pernas (geral)","Peito e ombros (geral)","Braços (geral)","Outros / a classificar"];
const EQUIP_PHOTO_BASE='https://raw.githubusercontent.com/yuhonas/free-exercise-db/f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5/exercises/';
function equipGroup(e){
 const info=Object.prototype.hasOwnProperty.call(EQUIP_INFO,e.slug)?EQUIP_INFO[e.slug]:null;
 if(info&&!EQUIP_GROUPS.includes(e.categoria))return info[0];
 const cat=norm(e.categoria);
 const exact=EQUIP_GROUPS.find(g=>norm(g)===cat);
 if(exact)return exact;
 return ({'pernas':'Pernas (geral)','peito e ombros':'Peito e ombros (geral)','bracos':'Braços (geral)','pesos livres':'Multiuso','cabos e polias':'Multiuso','bancos e suportes':'Multiuso','acessorios':'Acessórios e mobilidade','posteriores':'Posteriores de coxa'})[cat]||'Outros / a classificar';
}
function equipGroupsHTML(){
 const available=new Set(equipamentos.map(equipGroup));
 return '<option value="">Selecione o grupo muscular</option>'+EQUIP_GROUPS.filter(g=>available.has(g)).map(g=>'<option value="'+esc(g)+'">'+esc(g)+'</option>').join('');
}
function equipPhoto(e){
 const info=Object.prototype.hasOwnProperty.call(EQUIP_INFO,e.slug)?EQUIP_INFO[e.slug]:null;
 const path=e.foto_url|| (info?.[1]?EQUIP_PHOTO_BASE+info[1]:null);
 const image=path?'<img class="equip-photo" src="'+esc(path)+'" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">':'';
 return '<span class="equip-thumb">'+image+'<span class="equip-photo-fallback" '+(path?'hidden':'')+'>Sem foto</span></span>';
}
function equipHTML(group='',query=''){
 if(!group)return '<p class="equip-empty">Escolha o grupo muscular para ver os equipamentos.</p>';
 const q=norm(query);
 const items=equipamentos.filter(e=>selecionados.has(Number(e.id))&&equipGroup(e)===group&&norm(e.nome).includes(q));
 if(!items.length)return '<p class="equip-empty">Nenhum equipamento encontrado neste grupo.</p>';
 return '<div class="equip-grid equip-photo-grid">'+items.map(x=>'<div class="equip-option equip-photo-option">'+equipPhoto(x)+'<span class="equip-name">'+esc(x.nome)+'</span></div>').join('')+'</div>';
}
function bindEquipPhotos(root){
 root.querySelectorAll('img.equip-photo').forEach(img=>{
  const fallback=()=>{img.hidden=true;const el=img.parentElement.querySelector('.equip-photo-fallback');if(el)el.hidden=false;};
  img.addEventListener('error',fallback,{once:true});
  if(img.complete&&!img.naturalWidth)fallback();
 });
}
// Exportação local: seleção atual, inclusive os grupos ocultos pelo filtro.
const EQUIP_EXPORT_FORMATS={
 txt:{ext:'txt',mime:'text/plain;charset=utf-8'},
 json:{ext:'json',mime:'application/json;charset=utf-8'},
 csv:{ext:'csv',mime:'text/csv;charset=utf-8'},
 css:{ext:'css',mime:'text/css;charset=utf-8'},
 md:{ext:'md',mime:'text/markdown;charset=utf-8'}
};
function selectedEquipExport(){
 return equipamentos.filter(e=>selecionados.has(Number(e.id)))
  .map(e=>({id:Number(e.id),slug:String(e.slug||''),nome:String(e.nome||''),grupo_muscular:equipGroup(e)}))
  .sort((a,b)=>a.grupo_muscular.localeCompare(b.grupo_muscular,'pt-BR')||a.nome.localeCompare(b.nome,'pt-BR')||a.id-b.id);
}
function csvEquipCell(value){
 let s=String(value??'');
 // Não permitir fórmulas em campos cadastrados pelo usuário.
 if(/^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(s))s="'"+s;
 return '"'+s.replace(/"/g,'""')+'"';
}
function cssEquipString(value){
 return '"'+String(value??'').replace(/[\x00-\x1f\x7f"\\]/g,c=>'\\'+(c.codePointAt(0)||0xfffd).toString(16)+' ')+'"';
}
function plainEquipLine(value){return String(value??'').replace(/[\r\n\t]+/g,' ');}
function mdEquipLine(value){return plainEquipLine(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/[\\\x60*_{}\[\]()#+.!|~-]/g,'\\$&');}
function formatEquipExport(rows,format){
 if(format==='json')return JSON.stringify({total:rows.length,equipamentos:rows},null,2)+'\n';
 if(format==='csv')return ['id;slug;nome;grupo_muscular',...rows.map(e=>[e.id,e.slug,e.nome,e.grupo_muscular].map(csvEquipCell).join(';'))].join('\r\n')+'\r\n';
 if(format==='css')return [':root {','  --avn-equipamentos-total: '+rows.length+';',...rows.flatMap((e,i)=>[
  '  --avn-equipamento-'+(i+1)+'-id: '+e.id+';',
  '  --avn-equipamento-'+(i+1)+'-slug: '+cssEquipString(e.slug)+';',
  '  --avn-equipamento-'+(i+1)+'-nome: '+cssEquipString(e.nome)+';',
  '  --avn-equipamento-'+(i+1)+'-grupo: '+cssEquipString(e.grupo_muscular)+';'
 ]),'}'].join('\n')+'\n';
 const md=format==='md',line=md?mdEquipLine:plainEquipLine;
 const lines=[(md?'# ':'')+'Minha Academia — Equipamentos selecionados','Total: '+rows.length];
 let last=null;
 for(const e of rows){
  if(e.grupo_muscular!==last){last=e.grupo_muscular;lines.push('',(md?'## ':'')+line(last));}
  lines.push('- '+line(e.nome));
 }
 return lines.join('\n')+'\n';
}
function bindEquipExport(owner){
 const toggle=$('abrirExportEquip'),panel=$('exportEquipPanel'),format=$('exportEquipFormato'),preview=$('exportEquipPreview'),copy=$('copiarExportEquip'),download=$('baixarExportEquip'),status=$('exportEquipStatus'),summary=$('exportEquipResumo');
 function render(){
  const rows=owner===usuario?selectedEquipExport():[];
  preview.value=rows.length?formatEquipExport(rows,format.value):'';
  copy.disabled=download.disabled=!rows.length;
  summary.textContent=rows.length?rows.length+' equipamento(s) selecionado(s) em todos os grupos.'+(formDirty?' Inclui alterações ainda não salvas.':''):'Nenhum equipamento selecionado.';
  status.textContent='';
 }
 function valid(){if(owner!==usuario||!preview.value){render();return false;}return true;}
 function close(){panel.hidden=true;toggle.setAttribute('aria-expanded','false');}
 toggle.onclick=()=>{if(owner!==usuario)return;if(!panel.hidden){close();return;}panel.hidden=false;toggle.setAttribute('aria-expanded','true');render();format.focus();};
 $('fecharExportEquip').onclick=()=>{close();toggle.focus();};
 format.onchange=render;
 copy.onclick=async()=>{
  render();if(!valid())return;
  const value=preview.value;
  try{
   if(!navigator.clipboard?.writeText)throw Error('Clipboard indisponível');
   await navigator.clipboard.writeText(value);
   status.textContent='Copiado.';
  }catch(_){
   preview.focus();preview.select();
   let ok=false;try{ok=document.execCommand('copy');}catch(_){}
   status.textContent=ok?'Copiado.':'Texto selecionado. Use a opção Copiar do dispositivo.';
  }
 };
 download.onclick=()=>{
  render();if(!valid())return;
  const f=EQUIP_EXPORT_FORMATS[format.value];if(!f)return;
  try{
   const blob=new Blob([format.value==='csv'?'\uFEFF':'',preview.value],{type:f.mime});
   const url=URL.createObjectURL(blob),a=document.createElement('a');
   a.href=url;a.download='minha-academia-equipamentos.'+f.ext;
   document.body.appendChild(a);a.click();a.remove();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
   status.textContent='Arquivo preparado para download.';
  }catch(_){status.textContent='Não foi possível iniciar o download. Use Copiar.';}
 };
 return ()=>{if(!panel.hidden)render();};
}

async function academy(){const owner=usuario;const res=await api('/equipamentos?usuario_id='+owner);if(owner!==usuario)return;equipamentos=res.equipamentos;selecionados=new Set(res.selecionados.map(Number));
 $('config-content').innerHTML=`<section class="card stack"><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;overflow-x:auto;white-space:nowrap"><h2 style="margin:0;flex-shrink:0" id="tituloListaCompleta">Lista completa de equipamentos</h2><div style="display:flex;align-items:center;gap:8px;flex-shrink:0"><select style="width:auto;margin:0" id="categoriaLista" aria-label="Categoria"><option value="">Listar Todos</option>${[...EQUIP_GROUPS].sort((a,b)=>a.localeCompare(b,"pt-BR")).map(g=>`<option value="${esc(g)}">${esc(g)}</option>`).join("")}</select><button type="button" id="incluirMaquinaLista" class="btn">Incluir Máquina</button><button type="button" id="abrirExportEquip" class="btn" aria-expanded="false" aria-controls="exportEquipPanel">Exportar equipamentos</button><button type="button" class="btn" id="revisarEquip">Iniciar revisão</button></div></div><div class="config-actions" style="flex-wrap:wrap"><span id="revisaoContador" role="status"></span></div><div id="listaCompletaItens" style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:12px 0"></div><div id="exportEquipPanel" class="config-editor" hidden>
<h3>Exportar minha lista</h3><p id="exportEquipResumo" class="hint"></p>
<label>Formato<select id="exportEquipFormato"><option value="txt">Texto (.txt)</option><option value="json">JSON (.json)</option><option value="csv">CSV / Excel (.csv)</option><option value="css">CSS (.css)</option><option value="md">Markdown (.md)</option></select></label>
<label>Prévia<textarea id="exportEquipPreview" rows="9" readonly spellcheck="false"></textarea></label>
<div class="config-actions"><button type="button" id="copiarExportEquip" class="btn primary">Copiar</button><button type="button" id="baixarExportEquip" class="btn">Baixar arquivo</button><button type="button" id="fecharExportEquip" class="btn">Fechar</button></div><p id="exportEquipStatus" class="hint" role="status"></p></div>
<dialog id="detalheEquip" style="width:min(460px,94vw);max-height:85dvh;overflow:auto;background:#171b22;color:#fff"><div id="detalheConteudo"></div></dialog><dialog id="catalogoEquip" style="box-sizing:border-box;width:min(1260px,96vw);max-width:96vw;max-height:85dvh;overflow:auto;background:#171b22;color:#fff"><div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px"><h2 style="margin:0">Incluir Máquina</h2><div style="position:relative;flex:1;min-width:120px"><input id="localizarMaquina" placeholder="Localizar máquina" aria-label="Localizar máquina" autocomplete="off"><div id="resultadosMaquina" hidden style="position:absolute;top:100%;left:0;right:0;z-index:10;background:#171b22;border:1px solid #666;max-height:240px;overflow:auto"></div></div><div style="display:flex;align-items:center;gap:8px"><button class="btn" id="cadastrarCatalogo">Cadastrar Máquina</button><button class="btn" id="fecharCatalogo">Fechar</button></div></div><div style="overflow-x:auto"><div id="catalogoItens" style="display:grid;grid-template-columns:minmax(170px,1fr) minmax(220px,1.2fr) minmax(360px,1.8fr);gap:12px;height:460px;min-width:780px;align-items:stretch"><label style="display:flex;flex-direction:column;min-height:0;margin:0">Categorias<select id="catCol" size="12" style="width:100%;flex:1;min-height:0;overflow:auto"></select></label><label style="display:flex;flex-direction:column;min-height:0;margin:0">Máquinas<select id="maqCol" size="12" style="width:100%;flex:1;min-height:0;overflow:auto"></select></label><div id="editCol" style="height:100%;box-sizing:border-box;overflow:auto;min-width:0"></div></div></div><p id="catalogoStatus" role="status"></p></dialog></section>`;
 const updateExport=bindEquipExport(owner);
 const sorted=()=>[...equipamentos].sort((a,b)=>String(a.nome).localeCompare(String(b.nome),'pt-BR'));
 const card=e=>`<button type="button" class="equip-option" data-id="${esc(e.id)}" style="display:flex;flex-direction:column;align-items:center;gap:5px;padding:6px;min-width:0;overflow-wrap:anywhere">${equipPhoto(e)}<strong>${esc(e.nome)}</strong></button>`;
 function renderCards(root,items,click){root.innerHTML=items.map(card).join('')||'<p>Nenhum equipamento.</p>';root.querySelectorAll('.equip-thumb').forEach(el=>{el.style.width='100%';el.style.height='90px';});root.querySelectorAll('img').forEach(el=>{el.style.width='100%';el.style.height='100%';el.style.objectFit='contain';});bindEquipPhotos(root);root.querySelectorAll('[data-id]').forEach(btn=>btn.onclick=()=>click(Number(btn.dataset.id),btn));}
 let revisando=false;const conferidos=new Set();
 function renderFull(){
 const items=sorted().filter(e=>selecionados.has(Number(e.id)));
 const total=items.filter(e=>conferidos.has(Number(e.id))).length;
 $('revisaoContador').textContent=revisando?total+' conferidas · '+(items.length-total)+' pendentes':'';
 const root=$('listaCompletaItens');
 renderCards(root,items.filter(e=>!$('categoriaLista').value||equipGroup(e)===$('categoriaLista').value),openDetail);
 if(revisando)root.querySelectorAll('button[data-id]').forEach(btn=>{
 const id=Number(btn.dataset.id),wrap=document.createElement('div'),label=document.createElement('label'),check=document.createElement('input');
 wrap.style.minWidth='0';btn.style.width='100%';btn.before(wrap);wrap.append(btn);
 check.type='checkbox';check.checked=conferidos.has(id);label.append(check,document.createTextNode(' Conferida'));wrap.append(label);
 check.onchange=()=>{if(check.checked)conferidos.add(id);else conferidos.delete(id);renderFull();};
 });
 }
 $('revisarEquip').onclick=()=>{revisando=!revisando;conferidos.clear();$('revisarEquip').textContent=revisando?'Encerrar revisão':'Iniciar revisão';renderFull();};
 $('categoriaLista').onchange=renderFull;
 function openDetail(id){
 const e=equipamentos.find(x=>Number(x.id)===id),d=$('detalheEquip'),root=$('detalheConteudo');if(!e)return;
 root.innerHTML='<div style="display:flex;align-items:center;justify-content:space-between;gap:8px"><h2 style="margin:0">'+esc(e.nome)+'</h2><div style="display:flex;gap:8px"><button class="btn" id="editarNome">Editar</button><button class="btn" id="fecharDetalhe">Fechar</button></div></div>'+equipPhoto(e)+'<p><strong>Categoria:</strong> '+esc(equipGroup(e))+'</p><p style="white-space:pre-wrap;overflow-wrap:anywhere"><strong>Observação:</strong> '+esc(e.observacao||'Sem observação')+'</p>';
 const thumb=root.querySelector('.equip-thumb');thumb.style.width='100%';thumb.style.height='240px';const img=thumb.querySelector('img');if(img){img.style.width='100%';img.style.height='100%';img.style.objectFit='contain';}bindEquipPhotos(root);
 $('fecharDetalhe').onclick=()=>d.close();$('editarNome').onclick=()=>{d.close();openCatalog(e);};d.showModal();
 }
 let saving=false;
 let catalogGroup='',catalogId=null;
 const groups=()=>[...EQUIP_GROUPS].sort((a,b)=>a.localeCompare(b,'pt-BR'));
 function renderCatalog(){
 const cats=$('catCol'),machines=$('maqCol');cats.innerHTML=groups().map(g=>'<option>'+esc(g)+'</option>').join('');if(!catalogGroup)catalogGroup=groups()[0];cats.value=catalogGroup;
 const rows=sorted().filter(e=>equipGroup(e)===catalogGroup);machines.innerHTML=rows.map(e=>'<option value="'+Number(e.id)+'">'+esc(e.nome)+'</option>').join('');
 if(!rows.some(e=>Number(e.id)===catalogId))catalogId=rows.length?Number(rows[0].id):null;machines.value=catalogId??'';editCatalog(equipamentos.find(e=>Number(e.id)===catalogId));
 cats.onchange=()=>{catalogGroup=cats.value;catalogId=null;renderCatalog();};machines.onchange=()=>{catalogId=Number(machines.value);editCatalog(equipamentos.find(e=>Number(e.id)===catalogId));};
 }
 function editCatalog(e,creating=false){
 const root=$('editCol');if(!e&&!creating){root.textContent='Selecione uma máquina.';return;}
 root.innerHTML='<form id="catForm" style="display:flex;flex-direction:column;gap:10px;min-height:100%;box-sizing:border-box"><label style="display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:8px;margin:0">Nome<input id="catNome" required minlength="3" maxlength="150" value="'+esc(e?.nome||'')+'"></label><label style="display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:8px;margin:0">Categoria<select id="catEditGroup">'+groups().map(g=>'<option>'+esc(g)+'</option>').join('')+'</select></label><label style="display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:8px;margin:0">Observação<textarea id="catObs" rows="2" maxlength="4000">'+esc(e?.observacao||'')+'</textarea></label><label style="display:grid;grid-template-columns:80px minmax(0,1fr);align-items:center;gap:8px;margin:0">Foto<input aria-label="Foto (URL HTTPS)" id="catFoto" type="url" value="'+esc(e?.foto_url?.startsWith('https://')?e.foto_url:'')+'"></label><div style="flex:1;display:flex;align-items:center;justify-content:center;min-height:140px">'+(e?equipPhoto(e):'')+'</div>'+(e?'<label style="display:flex;flex-direction:row;align-items:center;gap:8px;white-space:nowrap;margin:0"><input style="width:auto;flex:none;margin:0" type="checkbox" id="catOwned"> Incluída em sua academia</label>':'')+'<div style="display:flex;align-items:center;gap:8px;white-space:nowrap"><button class="btn" type="submit">Salvar</button>'+(e?'<button type="button" class="btn" id="catDelete">Excluir do cadastro geral</button>':'')+'</div></form>';
 $('catEditGroup').value=e?equipGroup(e):catalogGroup;bindEquipPhotos(root);
 const thumb=root.querySelector('.equip-thumb');if(thumb){thumb.style.width='140px';thumb.style.height='140px';const img=thumb.querySelector('img');if(img){img.style.width='100%';img.style.height='100%';img.style.objectFit='contain';}}
 async function act(fn){if(saving)return;saving=true;try{await fn();$('catalogoStatus').textContent='Alteração salva.';}catch(err){$('catalogoStatus').textContent=err.message;renderCatalog();}finally{saving=false;}}
 $('catForm').onsubmit=ev=>{ev.preventDefault();act(async()=>{const data={usuario_id:owner,nome:$('catNome').value,categoria:$('catEditGroup').value,foto_url:$('catFoto').value||null,observacao:$('catObs').value};const r=await api(e?'/equipamentos/'+e.id+'/catalogo':'/equipamentos',{method:e?'PUT':'POST',body:JSON.stringify(data)});if(e)Object.assign(e,r);else equipamentos.push(r);catalogGroup=equipGroup(r);catalogId=Number(r.id);renderFull();updateExport();renderCatalog();});};
 if(e){const id=Number(e.id);$('catOwned').checked=selecionados.has(id);$('catOwned').onchange=()=>{const checked=$('catOwned').checked;act(async()=>{const fresh=await api('/equipamentos?usuario_id='+owner);const ids=new Set(fresh.selecionados.map(Number));if(checked)ids.add(id);else ids.delete(id);await api('/equipamentos/selecionados',{method:'PUT',body:JSON.stringify({usuario_id:owner,ids:[...ids]})});selecionados=ids;if(!checked)conferidos.delete(id);renderFull();updateExport();renderCatalog();});};$('catDelete').onclick=()=>{if(!confirm('Excluir '+e.nome+' do catálogo geral e de todas as academias?'))return;act(async()=>{await api('/equipamentos/'+id+'/catalogo',{method:'DELETE',body:JSON.stringify({usuario_id:owner})});equipamentos=equipamentos.filter(x=>Number(x.id)!==id);selecionados.delete(id);conferidos.delete(id);catalogId=null;renderFull();updateExport();renderCatalog();});};}
 }
 $('cadastrarCatalogo').onclick=()=>{if(!saving)editCatalog(null,true);};
 function selectCatalog(e){if(saving||!e)return;catalogGroup=equipGroup(e);catalogId=Number(e.id);renderCatalog();$('maqCol').selectedOptions[0]?.scrollIntoView({block:'nearest'});$('catCol').selectedOptions[0]?.scrollIntoView({block:'nearest'});$('resultadosMaquina').hidden=true;$('localizarMaquina').value='';}
 function openCatalog(e){$('localizarMaquina').value='';$('resultadosMaquina').hidden=true;$('catalogoEquip').showModal();if(e)selectCatalog(e);else renderCatalog();}
 $('localizarMaquina').oninput=()=>{const q=norm($('localizarMaquina').value.trim()),r=$('resultadosMaquina');r.replaceChildren();r.hidden=!q;if(!q)return;const matches=sorted().filter(e=>norm(e.nome).includes(q));for(const e of matches){const b=document.createElement('button');b.type='button';b.className='btn';b.style.cssText='display:block;width:100%;text-align:left';b.textContent=e.nome+' — '+equipGroup(e);b.onclick=()=>selectCatalog(e);r.append(b);}if(!matches.length)r.textContent='Nenhuma máquina encontrada.';};
 $('incluirMaquinaLista').onclick=()=>openCatalog();
 $('fecharCatalogo').onclick=()=>{if(!saving)$('catalogoEquip').close();};
 renderFull();
}
const norm=v=>String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
async function refreshReq(){const x=await api('/requisitos?usuario_id='+usuario);exercicios=x.exercicios;equipamentos=x.equipamentos;renderEx();}
function renderEx(){const q=norm($('filtroEx').value),t=$('tipoEx').value;const pool=exercicios.filter(x=>norm(x.nome+' '+x.grupo).includes(q)&& (t==='todos'||t==='pendente'&&x.modo==='pendente'||t==='incompativel'&&!x.compativel||t==='compativel'&&x.compativel));
 $('listaEx').innerHTML=`<p class="hint">${pool.length} exercício(s) encontrados. Mostrando até 60; refine a pesquisa para mais resultados.</p>`+pool.slice(0,60).map(x=>`<div class="config-ex-row"><div><strong>${esc(x.nome)}</strong><small>${esc(x.grupo)} · ${x.origem==='manual'?'Configuração manual':'Sugestão automática'} · ${x.modo==='pendente'?'Revisar equipamento':x.modo==='livre'?'Sem equipamento':esc(x.equipamento)}</small></div><span class="${x.compativel?'status-ok':'status-warn'}">${x.compativel?'Compatível':x.modo==='pendente'?'Pendente':'Indisponível'}</span><button class="btn small" data-edit="${x.id}">Configurar</button></div>`).join('');
 $('listaEx').querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>editReq(Number(b.dataset.edit)));
}
function editReq(id){const x=exercicios.find(e=>Number(e.id)===id);if(!x)return;requisitosId=id;const el=$('editorReq');el.hidden=false;el.innerHTML=`<h3>Equipamentos necessários: ${esc(x.nome)}</h3><label>Tipo de requisito<select id="reqModo"><option value="pendente" ${x.modo==='pendente'?'selected':''}>Ainda não classificado (IA não usa)</option><option value="livre" ${x.modo==='livre'?'selected':''}>Sem equipamento (peso corporal)</option><option value="equipamentos" ${x.modo==='equipamentos'?'selected':''}>Requer equipamento(s)</option></select></label><div class="hint">Se marcar múltiplos equipamentos, todos serão exigidos. Use exercícios diferentes para alternativas distintas.</div><div class="equip-grid req-grid">${equipamentos.map(e=>`<label class="equip-option"><input type="checkbox" data-req="${e.id}" ${x.requisitos.includes(Number(e.id))?'checked':''}><span>${esc(e.nome)}</span></label>`).join('')}</div><div class="config-actions"><button class="btn primary" id="saveReq">Salvar requisitos</button><button class="btn" id="cancelReq">Fechar</button></div>`;
 $('reqModo').onchange=()=>el.querySelector('.req-grid').hidden=$('reqModo').value!=='equipamentos';$('reqModo').onchange();$('cancelReq').onclick=()=>el.hidden=true;
 $('saveReq').onclick=async()=>{const modo=$('reqModo').value,ids=modo==='equipamentos'?[...el.querySelectorAll('[data-req]:checked')].map(y=>Number(y.dataset.req)):[];try{await api('/requisitos/'+id,{method:'PUT',body:JSON.stringify({modo,ids})});el.hidden=true;msg('Classificação do exercício salva.');await refreshReq();}catch(err){msg(err.message,true);}};el.scrollIntoView({behavior:'smooth',block:'start'});
}
async function load(){if(!usuario){$('config-content').textContent='Cadastre um usuário para começar.';return;}if(isProfile)await profile();else await academy();}
(async()=>{try{await users();await load();}catch(e){msg(e.message,true);$('config-content').textContent='Não foi possível abrir a configuração.';}})();
})();
