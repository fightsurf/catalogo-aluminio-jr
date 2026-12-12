'use strict';
const express=require('express');
const multer=require('multer');
const pool=require('../../../db/connection');
const {calcular,composicao,micronutrientesDisponiveis}=require('../../services/avn/avn-receitas-calculo.service');
const {interpretar} = require('../../services/avn/avn-receitas-importacao.service');
const router=express.Router();
const uploadImagemReceita=multer({
 storage:multer.memoryStorage(),
 limits:{fileSize:8*1024*1024,files:1,fields:3,parts:6},
 fileFilter:(req,file,cb)=>cb(null,['image/jpeg','image/png','image/webp'].includes(file.mimetype))
});
function receberImagemReceita(req,res,next){
 if(!req.is('multipart/form-data'))return next();
 uploadImagemReceita.single('imagem')(req,res,erro=>{
  if(!erro)return next();
  res.status(erro.code==='LIMIT_FILE_SIZE'?413:400).json({erro:erro.code==='LIMIT_FILE_SIZE'?'A imagem excede o limite de 8 MB.':'Não foi possível receber a imagem: '+erro.message});
 });
}
const id=v=>/^\d+$/.test(String(v||''))&&Number(v)>0;
const bad=(m,s=400)=>Object.assign(new Error(m),{status:s});
const route=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){console.error('[AVN receitas]',e);res.status(e.status||500).json({erro:e.status?e.message:'Falha ao processar receita. Consulte os logs.'});}};
const uid=v=>{if(!id(v))throw bad('Selecione um usuário válido.');return String(v);};
async function usuarioExiste(db,u){if(!(await db.query('SELECT 1 FROM public.avn_usuario WHERE id=$1',[u])).rowCount)throw bad('Usuário não encontrado.',404);}



function canonico(value){
 if(Array.isArray(value))return value.map(canonico);
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonico(value[k])]));
 return value;
}
function snapshotVersao(receita,itens,calc,micros){
 return {nome:receita.nome,preparo:receita.preparo||null,rendimento_g:Number(receita.rendimento_g),
  composicao_100g:{kcal:calc.kcal_100g,proteinas_g:calc.proteinas_g_100g,carboidratos_g:calc.carboidratos_g_100g,
   gorduras_g:calc.gorduras_g_100g,fibras_g:calc.fibras_g_100g,micros:micros.por100g},
  ingredientes:itens.map(i=>({alimento_id:i.alimento_id,nome_snapshot:i.nome_snapshot,
   quantidade_g:Number(i.quantidade_g),ordem:Number(i.ordem),composicao_100g:i.composicao_100g,...(i.data_inclusao?{data_inclusao:i.data_inclusao}:{})}))};
}
async function registrarVersao(db,receita,itens,calc,micros){
 // O banco arredonda macros para NUMERIC(12,4). Usar a composição
 // efetivamente persistida evita divergências com o snapshot do Diário.
 const a=await db.query('SELECT kcal_100g,proteinas_g_100g,carboidratos_g_100g,gorduras_g_100g,fibras_g_100g,micronutrientes_100g FROM public.avn_alimentos WHERE id=$1',[receita.alimento_id]);
 if(!a.rowCount)throw bad('Alimento associado à receita não encontrado.');
 const salvo=a.rows[0];
 const d=snapshotVersao(receita,itens,{
  kcal_100g:salvo.kcal_100g==null?null:Number(salvo.kcal_100g),
  proteinas_g_100g:salvo.proteinas_g_100g==null?null:Number(salvo.proteinas_g_100g),
  carboidratos_g_100g:salvo.carboidratos_g_100g==null?null:Number(salvo.carboidratos_g_100g),
  gorduras_g_100g:salvo.gorduras_g_100g==null?null:Number(salvo.gorduras_g_100g),
  fibras_g_100g:salvo.fibras_g_100g==null?null:Number(salvo.fibras_g_100g)
 },{por100g:salvo.micronutrientes_100g||{}});
 const q=await db.query('SELECT * FROM public.avn_receita_versoes WHERE receita_id=$1 ORDER BY numero DESC LIMIT 1 FOR UPDATE',[receita.id]);
 const anterior=q.rows[0];
 if(anterior){
  const a={nome:anterior.nome,preparo:anterior.preparo||null,rendimento_g:Number(anterior.rendimento_g),
   composicao_100g:anterior.composicao_100g,ingredientes:anterior.ingredientes};
  if(JSON.stringify(canonico(a))===JSON.stringify(canonico(d)))return anterior;
 }
 const n=anterior?Number(anterior.numero)+1:1;
 const r=await db.query(`INSERT INTO public.avn_receita_versoes
 (receita_id,numero,nome,preparo,rendimento_g,composicao_100g,ingredientes)
 VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb) RETURNING *`,
 [receita.id,n,d.nome,d.preparo,d.rendimento_g,JSON.stringify(d.composicao_100g),JSON.stringify(d.ingredientes)]);
 return r.rows[0];
}

async function composicaoDeIngrediente(db,alimento,usuario,codigos){
 const comp=composicao(alimento);
 if(alimento.fonte!=='receita')return comp;
 const r=await db.query('SELECT id,rendimento_g FROM public.avn_receitas WHERE alimento_id=$1 AND usuario_id=$2',[alimento.id,usuario]);
 if(!r.rowCount)throw bad('Receita utilizada como ingrediente não encontrada.');
 const itens=await db.query('SELECT quantidade_g,composicao_100g FROM public.avn_receita_ingredientes WHERE receita_id=$1',[r.rows[0].id]);
 const micros=micronutrientesDisponiveis(itens.rows,Number(r.rows[0].rendimento_g),codigos);
 comp.micros=micros.por100g;
 comp.micros_parciais=micros.parciais;
 return comp;
}
async function impedirCiclo(db,usuario,receitaId,alimentoId){
 if(!receitaId)return;
 const r=await db.query(`WITH RECURSIVE descendentes(id,caminho) AS (
  SELECT id,ARRAY[id] FROM public.avn_receitas WHERE alimento_id=$1 AND usuario_id=$2
  UNION ALL
  SELECT filha.id,d.caminho||filha.id FROM descendentes d
  JOIN public.avn_receita_ingredientes ri ON ri.receita_id=d.id
  JOIN public.avn_receitas filha ON filha.alimento_id=ri.alimento_id
  WHERE NOT filha.id=ANY(d.caminho)
 ) SELECT 1 FROM descendentes WHERE id=$3 LIMIT 1`,[alimentoId,usuario,receitaId]);
 if(r.rowCount)throw bad('Dependência circular: uma receita não pode conter a si mesma, direta ou indiretamente.');
}
async function recalcularDependentes(db,origemId,origemAlimentoId,usuario,codigos){
 const dependentes=await db.query(`WITH RECURSIVE pais(id,profundidade,caminho) AS (
  SELECT ri.receita_id,1,ARRAY[$1::bigint,ri.receita_id]
  FROM public.avn_receita_ingredientes ri JOIN public.avn_receitas r ON r.id=ri.receita_id
  WHERE ri.alimento_id=$2 AND r.usuario_id=$3 AND ri.receita_id<>$1
  UNION ALL
  SELECT ri.receita_id,p.profundidade+1,p.caminho||ri.receita_id
  FROM pais p JOIN public.avn_receitas filha ON filha.id=p.id
  JOIN public.avn_receita_ingredientes ri ON ri.alimento_id=filha.alimento_id
  JOIN public.avn_receitas r ON r.id=ri.receita_id
  WHERE r.usuario_id=$3 AND NOT ri.receita_id=ANY(p.caminho)
 ) SELECT id FROM pais GROUP BY id ORDER BY MAX(profundidade),id`,[origemId,origemAlimentoId,usuario]);
 for(const dep of dependentes.rows){
  const rr=await db.query('SELECT * FROM public.avn_receitas WHERE id=$1 AND usuario_id=$2',[dep.id,usuario]);
  if(!rr.rowCount)continue;
  const ing=await db.query(`SELECT ri.id AS item_id,ri.quantidade_g,to_char(ri.data_inclusao,'YYYY-MM-DD') AS data_inclusao,a.* FROM public.avn_receita_ingredientes ri
    JOIN public.avn_alimentos a ON a.id=ri.alimento_id WHERE ri.receita_id=$1 ORDER BY ri.ordem,ri.id`,[dep.id]);
  const itens=[];
  for(const a of ing.rows)itens.push({quantidade_g:Number(a.quantidade_g),composicao_100g:await composicaoDeIngrediente(db,a,usuario,codigos)});
  const rendimento=Number(rr.rows[0].rendimento_g);
  const calc=calcular(itens,rendimento,codigos);
  const micros=micronutrientesDisponiveis(itens,rendimento,codigos);
  for(let i=0;i<ing.rows.length;i++){
   const row=ing.rows[i];
   await db.query(`UPDATE public.avn_receita_ingredientes SET composicao_100g=$1::jsonb,nome_snapshot=$2 WHERE id=$3`,
     [JSON.stringify(itens[i].composicao_100g),row.nome,row.item_id]);
  }
  await db.query(`UPDATE public.avn_alimentos SET nome=$1,preparo=$2,kcal_100g=$3,
   proteinas_g_100g=$4,carboidratos_g_100g=$5,gorduras_g_100g=$6,fibras_g_100g=$7,
   micronutrientes_100g=$8::jsonb,atualizado_em=NOW() WHERE id=$9 AND usuario_id=$10`,
   [rr.rows[0].nome,rr.rows[0].preparo,calc.kcal_100g,calc.proteinas_g_100g,calc.carboidratos_g_100g,
    calc.gorduras_g_100g,calc.fibras_g_100g,JSON.stringify(micros.por100g),rr.rows[0].alimento_id,usuario]);
  await registrarVersao(db,rr.rows[0],ing.rows.map((row,j)=>({
   alimento_id:row.id,nome_snapshot:row.nome,quantidade_g:row.quantidade_g,
   ordem:j,composicao_100g:itens[j].composicao_100g,data_inclusao:row.data_inclusao
  })),calc,micros);
 }
}

async function montagem(db,u,b,receitaId){
 const nome=String(b.nome||'').trim();if(!nome||nome.length>180)throw bad('Informe o nome da receita (até 180 caracteres).');
 const preparo=String(b.preparo||'').trim().slice(0,120)||null;
 const rendimento=Number(b.rendimento_g);
 if(!Number.isFinite(rendimento)||rendimento<=0||rendimento>100000)throw bad('Peso final da receita inválido.');
 if(!Array.isArray(b.ingredientes)||!b.ingredientes.length||b.ingredientes.length>60)throw bad('Informe de 1 a 60 ingredientes.');
 const {rows:nutrientes}=await db.query('SELECT codigo FROM public.avn_nutrientes');
 const codigos=nutrientes.map(n=>n.codigo);
 const itens=[];let somaPesos=0;
 for(const [ordem,i] of b.ingredientes.entries()){
  if(!id(i.alimento_id))throw bad('Selecione um alimento ou receita válido.');
  const g=Number(i.quantidade_g);if(!Number.isFinite(g)||g<=0||g>10000)throw bad('Peso de ingrediente inválido.');
  const r=await db.query(`SELECT * FROM public.avn_alimentos WHERE id=$1 AND ativo AND (usuario_id=$2 OR usuario_id IS NULL) AND tipo<>'medicamento' AND (fonte<>'receita' OR usuario_id=$2)`,[i.alimento_id,u]);
  await impedirCiclo(db,u,receitaId,i.alimento_id);
  if(!r.rowCount)throw bad('Ingrediente ou receita não encontrado.',400);
  const f=r.rows[0];itens.push({alimento_id:f.id,nome_snapshot:f.nome,quantidade_g:g,ordem,composicao_100g:await composicaoDeIngrediente(db,f,u,codigos)});somaPesos+=g;
 }
 const calc=calcular(itens,rendimento,codigos);
 const micros=micronutrientesDisponiveis(itens,rendimento,codigos);
 return {nome,preparo,rendimento,itens,somaPesos,calc,micros};
}
// A data é definida exclusivamente no servidor. IDs identificam linhas mantidas,
 // inclusive quando o mesmo alimento aparece mais de uma vez na receita.
 async function atribuirDatasInclusao(db,recId,entrada,itens){
  const anteriores=recId?(await db.query("SELECT id,alimento_id,to_char(data_inclusao,'YYYY-MM-DD') AS data_inclusao FROM public.avn_receita_ingredientes WHERE receita_id=$1 ORDER BY ordem,id",[recId])).rows:[];
  const hoje=(await db.query("SELECT to_char(NOW() AT TIME ZONE 'America/Fortaleza','YYYY-MM-DD') AS hoje")).rows[0].hoje;
  const porId=new Map(anteriores.map(i=>[String(i.id),i]));
  const usados=new Set();
  // Reserve as linhas explicitamente identificadas antes de atender clientes antigos.
  for(let n=0;n<itens.length;n++){
   const chave=entrada[n].ingrediente_id;
   if(chave==null||chave==='')continue;
   const a=porId.get(String(chave));
   if(!a||usados.has(String(chave))||String(a.alimento_id)!==String(itens[n].alimento_id))
    throw bad('A lista de ingredientes mudou. Reabra a receita antes de salvar.',409);
   usados.add(String(chave));itens[n].data_inclusao=a.data_inclusao;
  }
  for(let n=0;n<itens.length;n++){
   const i=itens[n];
   if(Object.prototype.hasOwnProperty.call(i,'data_inclusao'))continue;
   // Compatibilidade com formulários antigos, que não enviavam identificador.
   const a=!Object.prototype.hasOwnProperty.call(entrada[n],'ingrediente_id')
    ?anteriores.find(a=>!usados.has(String(a.id))&&String(a.alimento_id)===String(i.alimento_id)):null;
   if(a)usados.add(String(a.id));
   i.data_inclusao=a?a.data_inclusao:hoje;
  }
 }
 async function salvar(req,res,editar){
 const u=uid(req.body?.usuarioId),recId=req.params.id;const db=await pool.connect();
 try{await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[u]);await usuarioExiste(db,u);
  let antiga=null;if(editar){if(!id(recId))throw bad('Receita inválida.');const r=await db.query('SELECT * FROM public.avn_receitas WHERE id=$1 AND usuario_id=$2 FOR UPDATE',[recId,u]);if(!r.rowCount)throw bad('Receita não encontrada.',404);antiga=r.rows[0];}
  const data=await montagem(db,u,req.body||{},editar?recId:null);const c=data.calc;
   await atribuirDatasInclusao(db,editar?recId:null,req.body.ingredientes,data.itens);
  const v=[data.nome,data.preparo,c.kcal_100g,c.proteinas_g_100g,c.carboidratos_g_100g,c.gorduras_g_100g,c.fibras_g_100g,JSON.stringify(data.micros.por100g)];
  let alimento;
  if(editar){const r=await db.query(`UPDATE public.avn_alimentos SET nome=$1,preparo=$2,kcal_100g=$3,proteinas_g_100g=$4,carboidratos_g_100g=$5,gorduras_g_100g=$6,fibras_g_100g=$7,micronutrientes_100g=$8::jsonb,atualizado_em=NOW() WHERE id=$9 AND usuario_id=$10 RETURNING id`,[...v,antiga.alimento_id,u]);alimento=r.rows[0];}
  else{const r=await db.query(`INSERT INTO public.avn_alimentos(usuario_id,nome,preparo,kcal_100g,proteinas_g_100g,carboidratos_g_100g,gorduras_g_100g,fibras_g_100g,micronutrientes_100g,fonte,fonte_referencia,tipo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'receita','Composição estimada pelos ingredientes','receita') RETURNING id`,[u,...v]);alimento=r.rows[0];}
  let receita;
  if(editar){const r=await db.query('UPDATE public.avn_receitas SET nome=$1,preparo=$2,rendimento_g=$3,atualizado_em=NOW() WHERE id=$4 RETURNING *',[data.nome,data.preparo,data.rendimento,recId]);receita=r.rows[0];await db.query('DELETE FROM public.avn_receita_ingredientes WHERE receita_id=$1',[recId]);}
  else{const r=await db.query('INSERT INTO public.avn_receitas(usuario_id,alimento_id,nome,preparo,rendimento_g) VALUES($1,$2,$3,$4,$5) RETURNING *',[u,alimento.id,data.nome,data.preparo,data.rendimento]);receita=r.rows[0];}
  for(const i of data.itens)await db.query('INSERT INTO public.avn_receita_ingredientes(receita_id,alimento_id,quantidade_g,ordem,composicao_100g,nome_snapshot,data_inclusao) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7::date)',[receita.id,i.alimento_id,i.quantidade_g,i.ordem,JSON.stringify(i.composicao_100g),i.nome_snapshot,i.data_inclusao]);
  const versao=await registrarVersao(db,receita,data.itens,c,data.micros);
  const codigos=(await db.query('SELECT codigo FROM public.avn_nutrientes')).rows.map(n=>n.codigo);
  await recalcularDependentes(db,receita.id,alimento.id,u,codigos);
  await db.query('COMMIT');res.status(editar?200:201).json({receita,alimento_id:alimento.id,receita_versao_id:versao.id,versao_numero:versao.numero,composicao_100g:c,soma_ingredientes_g:data.somaPesos});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}
router.get('/',route(async(req,res)=>{const u=uid(req.query.usuarioId);await usuarioExiste(pool,u);const r=await pool.query(`SELECT r.*,a.kcal_100g,a.proteinas_g_100g,a.carboidratos_g_100g,a.gorduras_g_100g,a.fibras_g_100g,a.micronutrientes_100g,v.numero AS versao_numero FROM public.avn_receitas r JOIN public.avn_alimentos a ON a.id=r.alimento_id LEFT JOIN LATERAL (SELECT numero FROM public.avn_receita_versoes WHERE receita_id=r.id ORDER BY numero DESC LIMIT 1) v ON TRUE WHERE r.usuario_id=$1 ORDER BY r.nome,r.id`,[u]);res.json(r.rows);}));
// O catálogo usado pela IA é o mesmo exibido para revisão no formulário.
async function catalogoUsuario(u,busca=''){
 const r=await pool.query(`SELECT * FROM public.avn_alimentos WHERE ativo
   AND (usuario_id=$1 OR usuario_id IS NULL) AND tipo<>'medicamento' AND (fonte<>'receita' OR usuario_id=$1)
   AND ($2='' OR translate(lower(concat_ws(' ',nome,marca,preparo)),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%' || translate(lower($2),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') || '%')
   ORDER BY nome,id LIMIT 1200`,[u,String(busca||'').trim().slice(0,120)]);
 const receitas=r.rows.filter(a=>a.fonte==='receita'&&String(a.usuario_id)===String(u));
 if(receitas.length){
  const registros=await pool.query(`SELECT r.alimento_id,r.rendimento_g,ri.quantidade_g,ri.composicao_100g
    FROM public.avn_receitas r JOIN public.avn_receita_ingredientes ri ON ri.receita_id=r.id
    WHERE r.usuario_id=$1 ORDER BY ri.ordem,ri.id`,[u]);
  const codigos=(await pool.query('SELECT codigo FROM public.avn_nutrientes')).rows.map(a=>a.codigo);
  const grupos=new Map();
  for(const item of registros.rows){
   const chave=String(item.alimento_id);
   if(!grupos.has(chave))grupos.set(chave,{rendimento:Number(item.rendimento_g),itens:[]});
   grupos.get(chave).itens.push(item);
  }
  for(const alimento of receitas){
   const grupo=grupos.get(String(alimento.id));
   if(grupo)alimento.micronutrientes_parciais=micronutrientesDisponiveis(grupo.itens,grupo.rendimento,codigos).parciais;
  }
 }
 return r.rows;
}
router.get('/catalogo',route(async(req,res)=>{
 const u=uid(req.query.usuarioId);await usuarioExiste(pool,u);
 res.set('Cache-Control','no-store').json(await catalogoUsuario(u,req.query.busca));
}));
router.post('/interpretar',receberImagemReceita,route(async(req,res)=>{
 const u=uid(req.body?.usuarioId);await usuarioExiste(pool,u);
 const catalogo=(await catalogoUsuario(u)).filter(a=>a.fonte!=='receita');
 const dados=await interpretar(req.body?.texto,catalogo,req.file);
 res.set('Cache-Control','no-store').json(dados);
}));

const consultaAuditoriaIA=require('../../services/avn/avn-nutricao-ia-json.service');
const auditoriaMacros=[['kcal','Energia','kcal'],['proteinas_g','Proteínas','g'],['carboidratos_g','Carboidratos','g'],['gorduras_g','Gorduras','g'],['fibras_g','Fibras','g']];
function valorAuditoria(v){return v==null||v===''||!Number.isFinite(Number(v))||Number(v)<0?null:Number(v);}
function compararAuditoria(atual,sugerido){
 if(sugerido===null)return {status:'sem_dado',diferenca_percentual:null};
 if(atual===null)return {status:'faltante',diferenca_percentual:null};
 if(atual===0)return {status:sugerido===0?'ok':'divergente',diferenca_percentual:sugerido===0?0:null};
 const delta=Math.abs(sugerido-atual)/atual*100;
 return {status:delta>10+1e-9?'divergente':'ok',diferenca_percentual:delta};
}
async function planoAuditoria(db,u,recId){
 if(!id(recId))throw bad('Receita inválida.');
 const r=(await db.query('SELECT * FROM public.avn_receitas WHERE id=$1 AND usuario_id=$2',[recId,u])).rows[0];
 if(!r)throw bad('Receita não encontrada.',404);
 const ns=(await db.query('SELECT codigo,nome,unidade,categoria FROM public.avn_nutrientes ORDER BY codigo')).rows;
 const campos=[...auditoriaMacros.map(([codigo,nome,unidade])=>({codigo,nome,unidade,macro:true})),...ns.map(n=>({...n,macro:false}))];
 const alimentos=new Map();let passos=0;
 async function percorrer(receita,fator,caminho){
  if(caminho.includes(String(receita.id))||caminho.length>15)throw bad('Dependência de receita inválida.');
  const linhas=(await db.query(`SELECT ri.quantidade_g,a.* FROM public.avn_receita_ingredientes ri JOIN public.avn_alimentos a ON a.id=ri.alimento_id WHERE ri.receita_id=$1 ORDER BY ri.ordem,ri.id`,[receita.id])).rows;
  for(const a of linhas){
   if(++passos>240)throw bad('Receita muito extensa para auditoria.');
   const g=Number(a.quantidade_g)*fator;
   if(!Number.isFinite(g)||g<=0)throw bad('Peso de ingrediente inválido.');
   if(a.fonte==='receita'){
    const sub=(await db.query('SELECT * FROM public.avn_receitas WHERE alimento_id=$1 AND usuario_id=$2',[a.id,u])).rows[0];
    if(!sub||!(Number(sub.rendimento_g)>0))throw bad('Sub-receita sem rendimento válido.');
    await percorrer(sub,g/Number(sub.rendimento_g),[...caminho,String(receita.id)]);
   }else{
    const chave=String(a.id);
    if(alimentos.has(chave)){alimentos.get(chave).gramas+=g;continue;}
    const valores=Object.fromEntries(campos.map(c=>[c.codigo,valorAuditoria(c.macro?a[c.codigo+'_100g']:a.micronutrientes_100g?.[c.codigo])]));
    alimentos.set(chave,{id:chave,nome:a.nome,marca:a.marca,preparo:a.preparo,gramas:g,editavel:a.ativo&&String(a.usuario_id)===String(u),valores});
   }
  }
 }
 await percorrer(r,1,[]);
 const assoc=(await db.query('SELECT * FROM public.avn_alimentos WHERE id=$1 AND usuario_id=$2',[r.alimento_id,u])).rows[0];
 if(!assoc)throw bad('Composição atual da receita não encontrada.');
 const valores=Object.fromEntries(campos.map(c=>[c.codigo,valorAuditoria(c.macro?assoc[c.codigo+'_100g']:assoc.micronutrientes_100g?.[c.codigo])]));
 return {nome:r.nome,rendimento_g:Number(r.rendimento_g),campos,ns,alimentos:[...alimentos.values()],valores};
}
router.get('/:id/auditoria',route(async(req,res)=>{
 const u=uid(req.query.usuarioId);
 const {ns,...plano}=await planoAuditoria(pool,u,req.params.id);
 res.set('Cache-Control','no-store').json(plano);
}));
router.post('/:id/auditoria/pesquisar',route(async(req,res)=>{
 const u=uid(req.body?.usuarioId),p=await planoAuditoria(pool,u,req.params.id);
 const a=p.alimentos.find(x=>x.id===String(req.body?.alimentoId));
 if(!a)throw bad('Alimento não pertence à receita.');
 const contexto={nome:p.nome,rendimento_g:p.rendimento_g,composicao_atual_100g:p.valores,ingredientes:p.alimentos.map(({editavel,...i})=>i)};
 const pesquisa=await consultaAuditoriaIA.gerar(a,p.ns,contexto);
 const linhas=p.campos.map(c=>{
  const atual=a.valores[c.codigo],sugerido=valorAuditoria(c.macro?pesquisa.macros?.[c.codigo]:pesquisa.micros?.[c.codigo]);
  return {...c,atual,sugerido,...compararAuditoria(atual,sugerido)};
 });
 res.set('Cache-Control','no-store').json({alimento:a,linhas,fontes:pesquisa.fontes||[],observacoes:pesquisa.observacoes||'',alertas:pesquisa.alertas_validacao||[]});
}));
router.post('/:id/auditoria/aplicar',route(async(req,res)=>{
 const u=uid(req.body?.usuarioId),itens=req.body?.itens;
 if(!Array.isArray(itens)||!itens.length||itens.length>240)throw bad('Selecione as correções.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');await db.query('SELECT pg_advisory_xact_lock($1::bigint)',[u]);
  const p=await planoAuditoria(db,u,req.params.id),alterados=[],vistos=new Set();
  for(const i of itens){
   const a=p.alimentos.find(x=>x.id===String(i.alimentoId));
   if(!a?.editavel||vistos.has(a.id))throw bad('Alimento compartilhado, indisponível ou duplicado.',409);
   vistos.add(a.id);
   if(!Array.isArray(i.correcoes)||!i.correcoes.length||i.correcoes.length>p.campos.length)throw bad('Correções inválidas.');
   const f=(await db.query('SELECT * FROM public.avn_alimentos WHERE id=$1 AND usuario_id=$2 AND ativo FOR UPDATE',[a.id,u])).rows[0];
   if(!f||f.fonte==='receita')throw bad('Alimento não editável.',409);
   const m={...f.micronutrientes_100g},mac=Object.fromEntries(auditoriaMacros.map(([k])=>[k,f[k+'_100g']]));
   const chaves=new Set();
   for(const c of i.correcoes){
    const campo=p.campos.find(n=>n.codigo===c.codigo);
    if(!campo||chaves.has(c.codigo))throw bad('Nutriente inválido ou duplicado.');
    chaves.add(c.codigo);
    const atual=valorAuditoria(campo.macro?mac[c.codigo]:m[c.codigo]),v=c.sugerido;
    if(atual!==c.atual)throw bad('O cadastro mudou após a auditoria. Execute novamente.',409);
    if(typeof v!=='number'||!Number.isFinite(v)||v<0||v>(campo.macro?(c.codigo==='kcal'?1000:100):1000000)||!['faltante','divergente'].includes(compararAuditoria(atual,v).status))throw bad('Valor inválido ou dentro da tolerância de 10%.');
    if(campo.macro)mac[c.codigo]=v;else m[c.codigo]=v;
   }
   await db.query(`UPDATE public.avn_alimentos SET kcal_100g=$1,proteinas_g_100g=$2,carboidratos_g_100g=$3,gorduras_g_100g=$4,fibras_g_100g=$5,micronutrientes_100g=$6::jsonb,atualizado_em=NOW() WHERE id=$7 AND usuario_id=$8`,[...auditoriaMacros.map(([k])=>mac[k]),JSON.stringify(m),a.id,u]);
   alterados.push(a.id);
  }
  for(const a of alterados)await recalcularDependentes(db,0,a,u,p.ns.map(n=>n.codigo));
  await db.query('COMMIT');res.json({alimentos:alterados.length,correcoes:itens.reduce((n,i)=>n+i.correcoes.length,0)});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));

router.get('/:id',route(async(req,res)=>{const u=uid(req.query.usuarioId);if(!id(req.params.id))throw bad('Receita inválida.');const r=await pool.query('SELECT * FROM public.avn_receitas WHERE id=$1 AND usuario_id=$2',[req.params.id,u]);if(!r.rowCount)throw bad('Receita não encontrada.',404);const q=await pool.query("SELECT ri.id AS ingrediente_id,ri.alimento_id,ri.quantidade_g,ri.nome_snapshot,ri.ordem,ri.composicao_100g,to_char(ri.data_inclusao,'YYYY-MM-DD') AS data_inclusao,a.marca FROM public.avn_receita_ingredientes ri LEFT JOIN public.avn_alimentos a ON a.id=ri.alimento_id WHERE ri.receita_id=$1 ORDER BY ri.ordem,ri.id",[r.rows[0].id]);
 const historico=await pool.query('SELECT id,numero,nome,preparo,rendimento_g,composicao_100g,ingredientes,criado_em FROM public.avn_receita_versoes WHERE receita_id=$1 ORDER BY numero DESC',[r.rows[0].id]);
 // Fonte única: calcular soma nutricional dos ingredientes salvos; depois normalizar por rendimento.
 const codigos=(await pool.query('SELECT codigo FROM public.avn_nutrientes')).rows.map(n=>n.codigo);
 const c=calcular(q.rows,Number(r.rows[0].rendimento_g),codigos);
 // Disponibilizar os micros positivos observados sem ocultá-los quando
 // um ingrediente não possui informação. O total parcial é identificado.
 const micros=micronutrientesDisponiveis(q.rows,Number(r.rows[0].rendimento_g),codigos);
 res.set('Cache-Control','no-store').json({...r.rows[0],ingredientes:q.rows,versoes:historico.rows,totais_ingredientes:c.totais_ingredientes,
  micronutrientes_totais:micros.totais,micronutrientes_parciais:micros.parciais,
  composicao_100g:{
   kcal:c.kcal_100g,proteinas_g:c.proteinas_g_100g,carboidratos_g:c.carboidratos_g_100g,gorduras_g:c.gorduras_g_100g,
   micronutrientes_100g:micros.por100g
  }
 });}));
router.post('/',route((req,res)=>salvar(req,res,false)));
router.put('/:id',route((req,res)=>salvar(req,res,true)));
router.patch('/:id/arquivamento',route(async(req,res)=>{
 const u=uid(req.body?.usuarioId),recId=req.params.id,arquivada=req.body?.arquivada;
 if(!id(recId)||typeof arquivada!=='boolean')throw bad('Receita ou status inválido.');
 await usuarioExiste(pool,u);
 const r=await pool.query('UPDATE public.avn_receitas SET arquivada=$1 WHERE id=$2 AND usuario_id=$3 RETURNING id,arquivada',[arquivada,recId,u]);
 if(!r.rowCount)throw bad('Receita não encontrada.',404);
 res.json(r.rows[0]);
}));
// Recalcula as receitas afetadas quando um alimento-ingrediente é corrigido.
router.recalcularDependentes=recalcularDependentes;
module.exports=router;
