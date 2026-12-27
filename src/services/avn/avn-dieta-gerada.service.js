'use strict';

const crypto=require('node:crypto');
const {composicao,MACROS}=require('./avn-receitas-calculo.service');
const {DRI,referenceProfile,compute}=require('../../../public/js/avn-dieta-micros-referencias');
const {otimizarPorcoes,totais}=require('./avn-dieta-porcoes.service');
const {propor,conferirTrocas}=require('./avn-dieta-gerada-ia.service');
const {ranquear,escore}=require('./avn-dieta-busca.service');
const {buscarExternos}=require('./avn-dieta-fontes.service');

const erro=(msg,status=422)=>Object.assign(new Error(msg),{status});
const conflito=()=>erro('A dieta, as metas ou o cadastro mudaram. Gere uma nova prévia antes de salvar.',409);
const refeicoes=['cafe','lanche_manha','almoco','lanche_tarde','jantar','ceia','outros'];
const tetos=new Set(['sodio_mg','colesterol_mg','acucar_adicionado_g','acucares_g','gordura_saturada_g','gordura_trans_g','cafeina_mg','teobromina_mg']);
const segredo=process.env.ADMIN_SESSION_SECRET||crypto.randomBytes(32);
const valido=x=>x!=null&&x!==''&&Number.isFinite(+x)&&+x>=0;
const id=x=>typeof x==='string'&&/^[1-9]\d{0,18}$/.test(x)&&BigInt(x)<=9223372036854775807n;
function energia(c){
 // Mesma conta de aggregate() em avn-nutricao.js, inclusive para receitas.
 if(![c.proteinas_g,c.carboidratos_g,c.gorduras_g].every(valido))return null;
 return c.proteinas_g*4+c.carboidratos_g*4+c.gorduras_g*9;
}
function metasMicros(usuario,lista){
 const perfil=referenceProfile(usuario);
 return lista.map(({codigo,nome,unidade})=>{
  const ref=perfil&&Object.hasOwn(DRI,codigo)?DRI[codigo](perfil):null;
  const limite=tetos.has(codigo)||ref?.tipo==='limite';
  const pessoal=usuario.micros?.[codigo];
  const definida=valido(pessoal)&&(pessoal>0||limite);
  const referencia=ref?.valor??null;
  return {codigo,nome,unidade,limite,referencia,meta:definida?Number(pessoal):referencia,
   origem:definida?'pessoal':ref?'referencia':'sem_meta'};
 });
}
function alvosMicros(micros){
 return micros.filter(m=>m.meta!=null).map(m=>{
  if(m.referencia==null)return m;
  // Compatibiliza as metas pessoais com a cobertura e os tetos da análise.
  return {...m,meta:m.limite?Math.min(m.meta,m.referencia):Math.max(m.meta,m.referencia)};
 });
}
function analisarMicros(itens,micros){
 const incompletos=new Map(itens.map(i=>[i.alimento_id,new Set(i.incompletos)]));
 const diagnostico={missingFor:(aid,k)=>incompletos.get(aid)?.has(k)?[k]:[]};
 return micros.map(m=>{
  const {amount,found,miss}=compute(itens,m.codigo,diagnostico);
  const faltam_em=miss?[...new Set(itens.filter(i=>!valido(i.composicao_100g.micros?.[m.codigo])||
   incompletos.get(i.alimento_id)?.has(m.codigo)).map(i=>i.nome))]:[];
  return {...m,atual:found?amount:null,faltantes:miss,faltam_em};
 });
}

function itemBase(a){
 const c=a.composicao_100g||composicao(a);
 const item={alimento_id:String(a.alimento_id),nome:a.nome,tipo:a.tipo,composicao_100g:{...c,kcal:energia(c)}};
 return item;
}
// Detecta totais parciais inclusive em receitas aninhadas, como o diagnóstico do modal.
async function marcarParciais(db,uid,catalogo,micros){
 const receitas=catalogo.filter(a=>a.tipo==='receita');
 if(!receitas.length)return;
 const {rows}=await db.query(`SELECT r.alimento_id AS receita,ri.alimento_id AS ingrediente,ri.composicao_100g
  FROM public.avn_receitas r LEFT JOIN public.avn_receita_ingredientes ri ON ri.receita_id=r.id
  WHERE r.usuario_id=$1 ORDER BY r.id,ri.id`,[uid]);
 const ingredientes=new Map();
 for(const row of rows){
  const chave=String(row.receita);
  if(!ingredientes.has(chave))ingredientes.set(chave,[]);
  ingredientes.get(chave).push(row);
 }
 const cache=new Map();
 function ausentes(chave){
  if(cache.has(chave))return cache.get(chave);
  const falta=new Set();
  cache.set(chave,falta);
  for(const i of ingredientes.get(chave)||[]){
   const filho=String(i.ingrediente);
   if(ingredientes.has(filho)){
    for(const k of ausentes(filho))falta.add(k);
   }else{
    const c=i.composicao_100g;
    for(const {codigo} of micros)if(!valido((c?.micros||c?.micronutrientes_100g)?.[codigo])||c?.micros_parciais?.[codigo])falta.add(codigo);
   }
  }
  return falta;
 }
 for(const a of receitas)a.incompletos=[...ausentes(a.alimento_id)];
}

async function contexto(db,uid,ids=null){
 if(!id(uid))throw erro('Usuário inválido.',400);
 const salvar=ids!==null;
 const user=(await db.query(`SELECT to_char(u.data_nascimento,'YYYY-MM-DD') AS data_nascimento,u.sexo_referencia_calculo,
  m.kcal,m.proteinas_g,m.carboidratos_g,m.gorduras_g,m.fibras_g,m.micros
  FROM public.avn_usuario u LEFT JOIN public.avn_metas_nutricionais m ON m.usuario_id=u.id
  WHERE u.id=$1`+(salvar?' FOR UPDATE OF u':''),[uid])).rows[0];
 if(!user)throw erro('Usuário não encontrado.',404);
 const metas=Object.fromEntries(MACROS.map(k=>[k,user[k]==null?null:Number(user[k])]));
 const avisos=[];
 if(!(metas.kcal>0)){
  metas.kcal=energia(metas);
  if(!(metas.kcal>0))throw erro('Defina a meta de calorias ou os três macronutrientes em Minhas metas antes de gerar a dieta.');
  avisos.push('A meta de energia foi calculada pelas suas metas de proteínas, carboidratos e gorduras.');
 }
 const micros=metasMicros(user,(await db.query('SELECT codigo,nome,unidade FROM public.avn_nutrientes ORDER BY categoria,nome,codigo')).rows);
 const plano=(await db.query('SELECT id FROM public.avn_dieta_planos WHERE usuario_id=$1 AND ativo ORDER BY id DESC LIMIT 1'+(salvar?' FOR UPDATE':''),[uid])).rows[0];
 const pid=plano?.id??null;
 let perfis=[],atuais=[],dia=0;
 if(pid!=null){
  perfis=(await db.query('SELECT id,refeicao,recuperado FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 AND ativo ORDER BY id'+(salvar?' FOR UPDATE':''),[pid])).rows;
  dia=Number((await db.query('SELECT COALESCE(MIN(dia_semana),0) AS dia FROM public.avn_dieta_itens WHERE plano_id=$1',[pid])).rows[0].dia);
  atuais=(await db.query(`SELECT i.id,i.refeicao,i.alimento_id,i.quantidade_g,i.perfil_id,i.ordem,i.composicao_100g,
   a.tipo,a.nome,a.ativo,a.usuario_id,a.proteinas_g_100g,a.carboidratos_g_100g,a.gorduras_g_100g,a.fibras_g_100g,a.micronutrientes_100g
   FROM public.avn_dieta_itens i JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.plano_id=i.plano_id AND pf.ativo
   JOIN public.avn_alimentos a ON a.id=i.alimento_id WHERE i.plano_id=$1 AND i.dia_semana=$2 ORDER BY i.ordem,i.id`+
   (salvar?' FOR SHARE OF i,a':''),[pid,dia])).rows;
 }
 const horarios=new Set(atuais.filter(a=>a.tipo!=='suplemento').map(a=>a.refeicao));
 if(!horarios.size)horarios.add('lanche_tarde');
 if(horarios.size<3)for(const r of ['cafe','almoco','jantar'])horarios.add(r);
 const fixos=atuais.filter(a=>a.tipo==='suplemento').map(a=>{
  if(!a.ativo||(a.usuario_id!=null&&String(a.usuario_id)!==uid))throw erro('Confira os suplementos indisponíveis da dieta atual.');
  const item=itemBase(a);
  if(item.composicao_100g.kcal==null||metas.fibras_g>0&&item.composicao_100g.fibras_g==null)
   throw erro('Complete os dados de macronutrientes e fibras de “'+a.nome+'” para calcular a dieta sem alterar seu suplemento.');
  return {...item,quantidade_g:Number(a.quantidade_g),refeicao:a.refeicao,snapshot:a.composicao_100g};
 });
 const reservado=totais(fixos);
 if(reservado.kcal>=metas.kcal)throw erro('As porções fixas já atingem a meta de energia. Revise a programação.');
 reservado.micros=analisarMicros(fixos,micros).filter(m=>m.meta!=null&&m.atual!=null).map(m=>[m.codigo,m.atual]);
 // Alimentos visíveis no AVN e receitas não arquivadas do próprio usuário.
 // Suplementos não são candidatos. Nenhum medicamento participa do cálculo.
 const {rows}=await db.query(`SELECT a.id AS alimento_id,a.usuario_id,a.tipo,a.nome,a.preparo,a.porcao_gramas,
   a.proteinas_g_100g,a.carboidratos_g_100g,a.gorduras_g_100g,a.fibras_g_100g,a.micronutrientes_100g
   FROM public.avn_alimentos a WHERE a.ativo AND (a.usuario_id=$1 OR a.usuario_id IS NULL)
   AND ((a.tipo='alimento' AND a.fonte<>'receita') OR (a.tipo='receita' AND a.usuario_id=$1
     AND EXISTS(SELECT 1 FROM public.avn_receitas r WHERE r.alimento_id=a.id AND r.usuario_id=$1 AND NOT r.arquivada${salvar?' FOR SHARE':''})))
   ${salvar?'AND a.id=ANY($2::bigint[])':''} ORDER BY a.id${salvar?' FOR SHARE OF a':''}`,salvar?[uid,ids]:[uid]);
 const catalogo=rows.map(a=>({...itemBase(a),pessoal:a.usuario_id!=null,preparo:a.preparo,porcao_g:Number(a.porcao_gramas)||null}))
  .filter(a=>a.composicao_100g.kcal>0&&(!(metas.fibras_g>0)||a.composicao_100g.fibras_g!=null));
 if(!catalogo.length)throw salvar?conflito():erro('Não há alimentos ou receitas ativos com os dados necessários de macros e fibras. Confira seu cadastro.');
 await marcarParciais(db,uid,catalogo,micros);
 if(!salvar&&catalogo.length<rows.length)avisos.push('Itens sem energia calculável ou sem dados para as metas de macros e fibras foram excluídos da seleção.');
 return {uid,pid,dia,perfis,atuais,metas,micros,catalogo,fixos,reservado,avisos,refeicoes:refeicoes.filter(r=>horarios.has(r))};
}

// O servidor só aceita de volta as porções exatas da prévia, para o mesmo
// usuário, plano, perfis, alimentos e metas. Não depende de cache de sessão.
function versao(ctx,itens){
 const {uid,pid,dia,perfis,atuais,metas,micros}=ctx;
 const dados=JSON.stringify({uid,pid,dia,perfis,atuais,metas,micros,itens});
 return crypto.createHmac('sha256',segredo).update('avn/dieta-gerada/v1\n').update(dados).digest('hex');
}
function montar(ctx,lista,otimizar,externo=null){
 const invalida=()=>otimizar?erro('A proposta não contém refeições e porções válidas. Gere outra dieta.'):conflito();
 if(!Array.isArray(lista)||!lista.length||lista.length>30)throw invalida();
 const porId=new Map(ctx.catalogo.map(a=>[a.alimento_id,a]));
 if(externo)porId.set(externo.alimento_id,externo);
 const usados=new Set(),horarios=new Set(),alternativas=[];
 function porcao(i,refeicao){
  const alimento=porId.get(i?.alimento_id);
  if(!alimento||!ctx.refeicoes.includes(refeicao)||!Number.isInteger(i.quantidade_g)||i.quantidade_g<1||i.quantidade_g>800)throw invalida();
  return {...alimento,refeicao,quantidade_g:i.quantidade_g};
 }
 const alimentos=lista.map(i=>{
  const item=porcao(i,i?.refeicao);
  const chave=item.refeicao+'-'+item.alimento_id;
  if(usados.has(chave))throw invalida();
  usados.add(chave);horarios.add(item.refeicao);
  if(otimizar)alternativas.push(i.alternativas.slice(0,2).map(a=>porcao(a,item.refeicao)));
  return item;
 });
 if(horarios.size!==ctx.refeicoes.length)throw invalida();
 const itens=[...alimentos,...ctx.fixos];
 return otimizar?otimizarPorcoes(itens,ctx.metas,alternativas,alvosMicros(ctx.micros)):itens;
}
function avaliar(ctx,itens){
 const atual=totais(itens),metas=ctx.metas,avisos=[...ctx.avisos];
 const micros=analisarMicros(itens,ctx.micros);
 const alvos=alvosMicros(micros);
 const excedidos=alvos.filter(m=>m.limite&&m.atual!=null&&m.atual>m.meta);
 const pendentes=alvos.filter(m=>!m.limite&&(m.faltantes||m.atual==null||m.atual<m.meta));
 if(excedidos.length)avisos.push('Acima do limite: '+excedidos.map(m=>m.nome).join(', ')+'.');
 if(pendentes.length)avisos.push('Ainda há metas de micronutrientes abaixo de 100% ou com dados incompletos. Confira os detalhes antes de aplicar.');
 if(energia(metas)!=null&&Math.abs(energia(metas)-metas.kcal)>0.03*metas.kcal)
  avisos.push('As calorias das metas de proteínas, carboidratos e gorduras diferem da meta de energia.');
 const fora=MACROS.filter(k=>metas[k]>0&&Math.abs(atual[k]-metas[k])>metas[k]*0.03);
 if(fora.length)avisos.push('A diferença supera 3% em pelo menos uma meta de energia, macros ou fibras. Confira a comparação.');
 const distante=Math.abs(atual.kcal-metas.kcal)>metas.kcal*0.1;
 if(distante)avisos.push('A energia ficou a mais de 10% da meta. Gere outra combinação ou confira o cadastro.');
 return {atual,metas,micros,avisos,escore:escore(itens,alvos),pode_salvar:!distante&&!excedidos.length};
}


// Dados parciais são pendências de cadastro. Só os déficits comprovados dão
// origem a novas trocas. Tetos também ficam fora do denominador do escore.
function deficits(micros){
 return alvosMicros(micros).filter(m=>!m.limite&&m.meta>0&&m.atual!=null&&!m.faltantes&&m.atual<m.meta)
  .sort((a,b)=>a.atual/a.meta-b.atual/b.meta);
}
function resumirItem(i){
 if(!i)return null;
 const {refeicao,alimento_id,nome,tipo,quantidade_g,composicao_100g:c}=i;
 return {refeicao,alimento_id,nome,tipo,quantidade_g,kcal:c.kcal*quantidade_g/100};
}
function resumoTroca(c){
 return {antes:c.antes,depois:c.depois,entrada:resumirItem(c.entrada),
  saida:resumirItem(c.saida),reducao:resumirItem(c.reducao)};
}
function previa(ctx,itens,externo=null){
 const avaliacao=avaliar(ctx,itens);
 return {...avaliacao,versao:versao(ctx,itens),itens:itens.map(resumirItem),
  buscar_externos:!externo&&deficits(avaliacao.micros).length>0,...(externo?{externo}:{})};
}
function preferencias(texto=''){
 if(typeof texto!=='string'||texto.length>2000)throw erro('Use até 2.000 caracteres nas instruções.',400);
 return texto.trim();
}
async function gerar(db,uid,instrucoes='',opcoes={}){
 const texto=preferencias(instrucoes);
 const ctx=await contexto(db,uid);
 const proposta=await propor({...ctx,instrucoes:texto},opcoes);
 let itens=montar(ctx,proposta,true);
 const ajustes_base=[];
 let avaliados_base=0;
 // Diferentemente da seleção inicial do modelo, cada rodada percorre todos
 // os alimentos e receitas elegíveis. Não manter uma conexão presa durante IA.
 const prazo=Date.now()+16000;
 for(let rodada=0;rodada<3&&deficits(analisarMicros(itens,ctx.micros)).length;rodada++){
  avaliados_base=ctx.catalogo.length;
  const candidatos=ranquear(itens,ctx.catalogo,ctx.metas,alvosMicros(ctx.micros));
  if(!candidatos.length)break;
  const tempo=Math.min(9500,prazo-Date.now());
  if(tempo<500)break;
  let avaliados;
  try{
   avaliados=await conferirTrocas(itens,candidatos,texto,{...opcoes,tempo});
  }catch{
   ctx.avisos.push('A revisão das trocas adicionais não respondeu. Mantivemos as porções já calculadas.');
   break;
  }
  const melhor=avaliados[0];
  if(!melhor)break;
  itens=montar(ctx,melhor.itens.filter(i=>i.tipo!=='suplemento'),false);
  ajustes_base.push(resumoTroca(melhor));
 }
 return {...previa(ctx,itens),ajustes_base,avaliados_base};
}

const chaveNome=nome=>String(nome).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
async function filtroNovos(db,uid){
 const {rows}=await db.query(`SELECT nome,fonte_referencia FROM public.avn_alimentos
  WHERE usuario_id=$1 OR (usuario_id IS NULL AND ativo)`,[uid]);
 const nomes=new Set(rows.map(a=>chaveNome(a.nome)));
 const refs=new Set(rows.map(a=>a.fonte_referencia).filter(Boolean));
 return a=>!nomes.has(chaveNome(a.nome))&&!refs.has(a.fonte_referencia);
}
function externoValido(a){
 if(!a||a.tipo!=='alimento'||typeof a.alimento_id!=='string'||typeof a.nome!=='string'||!a.nome.trim()||a.nome.length>180)return false;
 const [fonte,n]=a.alimento_id.split(':');
 if(!id(n)||a.alimento_id!==fonte+':'+n)return false;
 if(fonte==='usda')return a.fonte==='usda_fdc'&&a.fonte_referencia==='https://fdc.nal.usda.gov/food-details/'+n+'/nutrients';
 return fonte==='taco'&&Number(n)<=597&&a.fonte==='taco'&&a.fonte_referencia==='https://brolesi.github.io/taco/foods/'+n+'.json';
}
function verificarPrevia(ctx,body,externo=null){
 const lista=body?.itens;
 if(typeof body?.versao!=='string'||!Array.isArray(lista)||!lista.length||lista.length>500||
  lista.some(i=>!i||(!id(i.alimento_id)&&(!externo||i.alimento_id!==externo.alimento_id))||!refeicoes.includes(i.refeicao)||!Number.isFinite(i.quantidade_g)))throw conflito();
 const n=lista.length-ctx.fixos.length;
 if(n<1||ctx.fixos.some((f,index)=>{
  const i=lista[n+index];
  return f.refeicao!==i.refeicao||f.alimento_id!==i.alimento_id||f.quantidade_g!==i.quantidade_g;
 }))throw conflito();
 if(externo&&lista.filter(i=>i.alimento_id===externo.alimento_id).length!==1)throw conflito();
 const itens=montar(ctx,lista.slice(0,n),false,externo);
 // A assinatura inclui os nutrientes e a procedência do alimento sugerido,
 // além das porções, metas e perfis. Nada vindo da tela é gravado sem conferência.
 if(versao(ctx,itens)!==body.versao)throw conflito();
 return itens;
}

async function sugerirExternas(db,uid,body,opcoes={}){
 const texto=preferencias(body?.instrucoes);
 const ctx=await contexto(db,uid);
 const itens=verificarPrevia(ctx,body);
 const faltas=deficits(analisarMicros(itens,ctx.micros));
 if(!faltas.length)return {sugestoes:[],avisos:[]};
 const novo=await filtroNovos(db,uid);
 const buscar=opcoes.buscarExternos||buscarExternos;
 const {alimentos,avisos}=await buscar(faltas.map(({codigo,nome,unidade,meta,atual})=>({codigo,nome,unidade,meta,atual})),ctx.micros);
 const opcoesNovas=alimentos.filter(a=>externoValido(a)&&novo(a)&&(!(ctx.metas.fibras_g>0)||a.composicao_100g.fibras_g!=null));
 const porId=new Map(opcoesNovas.map(a=>[a.alimento_id,a]));
 const candidatos=ranquear(itens,opcoesNovas,ctx.metas,alvosMicros(ctx.micros));
 let aceitos=[];
 try{
  aceitos=await conferirTrocas(itens,candidatos,texto,opcoes);
 }catch{
  return {sugestoes:[],avisos:[...avisos,'Não foi possível conferir as novas opções com suas instruções. A prévia original está preservada.']};
 }
 const sugestoes=[],vistos=new Set();
 for(const c of aceitos){
  const externo=porId.get(c.entrada.alimento_id);
  if(!externo||vistos.has(chaveNome(externo.nome)))continue;
  const novos=montar(ctx,c.itens.filter(i=>i.tipo!=='suplemento'),false,externo);
  const simulacao=previa(ctx,novos,externo);
  if(!simulacao.pode_salvar||!(simulacao.escore>c.antes))continue;
  vistos.add(chaveNome(externo.nome));
  sugestoes.push({...resumoTroca(c),fonte:externo.fonte==='taco'?'TACO':'USDA',
   fonte_url:externo.fonte_referencia,previa:simulacao});
  if(sugestoes.length===3)break;
 }
 return {sugestoes,avisos:sugestoes.length||avisos.length?avisos:
  ['Nenhuma opção nova melhorou o escore dentro das suas metas e preferências.']};
}
async function ativar(db,ctx,itens){
 const pid=ctx.pid??(await db.query("INSERT INTO public.avn_dieta_planos(usuario_id,nome,ativo) VALUES($1,'Dieta padrão',TRUE) RETURNING id",[ctx.uid])).rows[0].id;
 const agora=new Date().toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'});
 const nome='IA · '+agora+' · '+crypto.randomBytes(3).toString('hex');
 const refs=[...new Set(itens.map(i=>i.refeicao))];
 // Não substituir ou excluir itens existentes. Cada perfil é independente.
 await db.query(`UPDATE public.avn_dieta_refeicao_perfis SET ativo=FALSE,
  nome=CASE WHEN recuperado THEN 'Recuperado antes de '||$3 ELSE nome END,recuperado=FALSE
  WHERE plano_id=$1 AND ativo AND refeicao=ANY($2::text[])`,[pid,refs,nome]);
 const perfis=await db.query(`INSERT INTO public.avn_dieta_refeicao_perfis(plano_id,refeicao,nome,ativo)
  SELECT $1,ref,$3,TRUE FROM unnest($2::text[]) AS refs(ref) RETURNING id,refeicao`,[pid,refs,nome]);
 const porRef=new Map(perfis.rows.map(p=>[p.refeicao,p.id]));
 const linhas=itens.map((i,ordem)=>({perfil_id:String(porRef.get(i.refeicao)),refeicao:i.refeicao,
  alimento_id:i.alimento_id,quantidade_g:i.quantidade_g,ordem,composicao_100g:i.snapshot??null}));
 await db.query(`INSERT INTO public.avn_dieta_itens(plano_id,dia_semana,refeicao,alimento_id,quantidade_g,ordem,perfil_id,composicao_100g)
  SELECT $1,$2,x.refeicao,x.alimento_id,x.quantidade_g,x.ordem,x.perfil_id,x.composicao_100g
  FROM jsonb_to_recordset($3::jsonb) AS x(refeicao text,alimento_id bigint,quantidade_g numeric,ordem integer,perfil_id bigint,composicao_100g jsonb)`,
 [pid,ctx.dia,JSON.stringify(linhas)]);
 return {ok:true,perfil:nome};
}

async function cadastrar(db,uid,a){
 const novo=await filtroNovos(db,uid);
 if(!novo(a))throw erro('Este alimento já está no cadastro. Gere outra prévia para usá-lo.',409);
 const c=a.composicao_100g;
 const r=await db.query(`INSERT INTO public.avn_alimentos
  (usuario_id,nome,preparo,tipo,fonte,fonte_referencia,kcal_100g,proteinas_g_100g,carboidratos_g_100g,gorduras_g_100g,fibras_g_100g,micronutrientes_100g)
  VALUES($1,$2,$3,'alimento',$4,$5,$6,$7,$8,$9,$10,$11::jsonb) RETURNING id`,
  [uid,a.nome,a.preparo||null,a.fonte,a.fonte_referencia,a.kcal_fonte??null,c.proteinas_g,c.carboidratos_g,c.gorduras_g,c.fibras_g,JSON.stringify(c.micros)]);
 return String(r.rows[0].id);
}
async function salvar(pool,uid,body){
 const lista=body?.itens,externo=body?.externo??null;
 if(!Array.isArray(lista)||!lista.length||lista.length>500||typeof body?.versao!=='string')throw conflito();
 if(externo!=null){
  if(body.aprovar_cadastro!==true)throw erro('Confirme o cadastro do novo alimento e a inclusão na dieta.',400);
  if(!externoValido(externo))throw conflito();
 }
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const ctx=await contexto(db,uid,lista.map(i=>i?.alimento_id).filter(id));
  const itens=verificarPrevia(ctx,body,externo);
  if(!avaliar(ctx,itens).pode_salvar)throw erro('A proposta está fora dos limites. Gere outra dieta.');
  if(externo){
   const novoId=await cadastrar(db,uid,externo);
   itens.find(i=>i.alimento_id===externo.alimento_id).alimento_id=novoId;
  }
  const resposta=await ativar(db,ctx,itens);
  await db.query('COMMIT');
  return resposta;
 }catch(e){
  await db.query('ROLLBACK').catch(()=>{});
  if(e.code==='23505')throw conflito();
  throw e;
 }finally{db.release();}
}
module.exports={gerar,sugerirExternas,salvar};
