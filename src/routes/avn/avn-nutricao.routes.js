'use strict';
// Autenticação obrigatória no mount em avn-sistema.routes.js.
const express = require('express');
const multer = require('multer');
const pool = require('../../../db/connection');
const consultaUsda = require('../../services/avn/avn-nutricao-usda.service');
const consultaTaco = require('../../services/avn/avn-nutricao-taco.service');
const consultaJsonIA = require('../../services/avn/avn-nutricao-ia-json.service');
const router = express.Router();
const {metaPorKg,energiaMacros,razoesDaMeta}=require('../../services/avn/avn-metas-gkg');
router.use('/importacao-lote',require('./avn-alimentos-lote.routes'));
const receitasRouter=require('./avn-receitas.routes');
router.use('/receitas',receitasRouter);
router.use('/dieta/:usuarioId/ajustes-ia',require('./avn-dieta-ajustes.routes'));
router.use('/dieta/:usuarioId/fotografias',require('./avn-dieta-fotografias.routes'));
const REFEICOES = new Set(['cafe','lanche_manha','almoco','lanche_tarde','jantar','ceia','outros']);
const MACROS = ['kcal','proteinas_g','carboidratos_g','gorduras_g','fibras_g'];
// Catálogo de micronutrientes armazenado em public.avn_nutrientes (extensível).
const isId = x => /^\d+$/.test(String(x ?? '')) && Number(x)>0;
const bad=(msg, status=400)=>Object.assign(new Error(msg),{status});
const requiredId=x=>{if(!isId(x))throw bad('Identificador inválido.');return String(x);};
function num(x,max=10000) {
 if(x === null || x === undefined || x === '') return null;
 if(typeof x === 'boolean'||typeof x === 'object'||typeof x === 'string' && !x.trim())throw bad('Número inválido.');
 const n=Number(x);if(!Number.isFinite(n)||n<0||n>max)throw bad('Quantidade fora dos limites.');return n;
}
function grams(x){const n=num(x,10000);if(n===null||n<=0)throw bad('Quantidade deve ser maior que zero.');return n;}
function day(x){
 const s=String(x||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(s))throw bad('Data inválida. Use AAAA-MM-DD.');
 const d=new Date(s+'T12:00:00Z');if(Number.isNaN(+d)||d.toISOString().slice(0,10)!==s)throw bad('Data inválida.');
 return s;
}
function weekDay(s){return (new Date(s+'T12:00:00Z').getUTCDay()+6)%7;}
function meal(s){if(!REFEICOES.has(s))throw bad('Refeição inválida.');return s;}
async function micros(v,db=pool){
 if(v===undefined||v===null)return {};
 if(!v||typeof v!=='object'||Array.isArray(v))throw bad('Micronutrientes inválidos.');
 const keys=Object.keys(v);
 if(!keys.length)return {};
 const {rows}=await db.query('SELECT codigo FROM public.avn_nutrientes WHERE codigo=ANY($1::text[])',[keys]);
 const allowed=new Set(rows.map(row=>row.codigo));
 if(keys.some(k=>!allowed.has(k)))throw bad('Micronutriente não cadastrado. Atualize o catálogo antes de salvar.');
 const out={};
 for(const k of keys){const n=num(v[k],1000000);if(n!==null)out[k]=n;}
 return out;
}
function slug(s){return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
 .replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'').slice(0,80);}
function normalizarUnidade(s){return String(s||'').trim().replace(/^(ug|mcg|μg)$/i,'µg');}
function nutritionOf(food){return {
  kcal:food.kcal_100g==null?null:Number(food.kcal_100g),
  proteinas_g:food.proteinas_g_100g==null?null:Number(food.proteinas_g_100g),
  carboidratos_g:food.carboidratos_g_100g==null?null:Number(food.carboidratos_g_100g),
  gorduras_g:food.gorduras_g_100g==null?null:Number(food.gorduras_g_100g),
  fibras_g:food.fibras_g_100g==null?null:Number(food.fibras_g_100g),
  micros:food.micronutrientes_100g||{}
};}
async function user(id){requiredId(id);const r=await pool.query('SELECT 1 FROM public.avn_usuario WHERE id=$1',[id]);if(!r.rowCount)throw bad('Usuário não encontrado.',404);}
async function food(id, uid, db=pool){requiredId(id);const r=await db.query('SELECT * FROM public.avn_alimentos WHERE id=$1 AND ativo AND tipo<>$3 AND (usuario_id IS NULL OR usuario_id=$2)',[id,uid,'medicamento']);if(!r.rowCount)throw bad('Alimento não encontrado.',404);return r.rows[0];}
async function foodPayload(body){
 const nome=String(body.nome||'').trim().slice(0,180);if(!nome)throw bad('Informe o nome do alimento.');
 const marca=String(body.marca||'').trim().slice(0,120)||null;
 const preparo=String(body.preparo||'').trim().slice(0,120)||null;
 const p={nome,marca,preparo};
 p.kcal_100g=num(body.kcal_100g,1000);
 for(const k of ['proteinas_g_100g','carboidratos_g_100g','gorduras_g_100g','fibras_g_100g'])p[k]=num(body[k],100);
 p.micronutrientes_100g=await micros(body.micronutrientes_100g);
 p.porcao_nome=String(body.porcao_nome||'').trim().slice(0,100)||null;
 p.porcao_gramas=body.porcao_gramas===''||body.porcao_gramas==null?null:grams(body.porcao_gramas);
 return p;
}
const A = ['nome','marca','preparo','kcal_100g','proteinas_g_100g','carboidratos_g_100g','gorduras_g_100g','fibras_g_100g','micronutrientes_100g','porcao_nome','porcao_gramas'];
function fail(res,e){console.error('[AVN Nutrição]',e);res.status(e.status|| (e.code==='23503'||e.code==='23505'?409:500)).json({erro:e.status?e.message:e.code==='23503'?'Registro possui vínculos e não pode ser removido.':e.code==='23505'?'Registro duplicado.':'Falha no módulo de nutrição. Consulte os logs.'});}
const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){fail(res,e);}};

// Até cinco fotos do mesmo rótulo; sem persistir arquivos.
const uploadTabela=multer({
 storage:multer.memoryStorage(),
 limits:{fileSize:8*1024*1024,files:5,fields:0},
 fileFilter:(_req,file,cb)=>{
  if(!['image/jpeg','image/png','image/webp'].includes(file.mimetype))
   return cb(bad('Formato não suportado. Use JPG, PNG ou WebP.',415));
  cb(null,true);
 }
}).array('imagem',5);
router.post('/consulta-ia/tabela-nutricional',(req,res,next)=>{
 uploadTabela(req,res,erro=>{
  if(erro)return res.status(erro.code==='LIMIT_FILE_SIZE'?413:(erro.status||400))
   .set('Cache-Control','no-store').json({erro:erro.code==='LIMIT_FILE_SIZE'?'Uma foto excede o limite de 8 MB.':(['LIMIT_FILE_COUNT','LIMIT_UNEXPECTED_FILE'].includes(erro.code)?'Envie até 5 fotos.':erro.message)});
  if(!req.files?.length)return res.status(400).set('Cache-Control','no-store')
   .json({erro:'Selecione pelo menos uma foto da tabela nutricional em JPG, PNG ou WebP.'});
  if(req.files.reduce((n,f)=>n+f.size,0)>16*1024*1024)return res.status(413).set('Cache-Control','no-store')
   .json({erro:'O conjunto de fotos excede 16 MB.'});
  next();
 });
},wrap(async(req,res)=>{
 const {rows}=await pool.query('SELECT codigo,nome,unidade,categoria FROM public.avn_nutrientes ORDER BY codigo');
 const dados=await consultaJsonIA.lerTabelaNutricional(req.files.map(f=>f.buffer),rows);
 res.set('Cache-Control','no-store').json(dados);
}));

// Consulta com IA: a lista de todos os nutrientes vem exclusivamente do PostgreSQL.
// Não recebe dados clínicos/pessoais do usuário; não grava alimentos automaticamente.
router.post('/consulta-ia/gerar-json',wrap(async(req,res)=>{
 const {rows}=await pool.query('SELECT codigo,nome,unidade,categoria FROM public.avn_nutrientes ORDER BY codigo');
 const dados=await consultaJsonIA.gerar(req.body||{},rows);
 res.set('Cache-Control','no-store').json(dados);
}));
// Correção contextual: pesquisa sem gravar e confirmação em operação separada.
async function contextoMicronutriente(req){
 const uid=requiredId(req.body?.usuarioId),id=requiredId(req.params.id);
 await user(uid);
 const codigo=String(req.params.codigo||'');
 const n=await pool.query('SELECT codigo,nome,unidade,categoria FROM public.avn_nutrientes WHERE codigo=$1',[codigo]);
 if(!n.rowCount)throw bad('Nutriente não cadastrado.',404);
 const a=await pool.query("SELECT * FROM public.avn_alimentos WHERE id=$1 AND usuario_id=$2 AND ativo AND tipo IN ('alimento','suplemento') AND fonte IS DISTINCT FROM 'receita'",[id,uid]);
 if(!a.rowCount)throw bad('Cadastro não editável neste usuário.',404);
 return {uid,id,codigo,nutriente:n.rows[0],alimento:a.rows[0]};
}
router.post('/alimentos/:id/micronutrientes/:codigo/pesquisar',wrap(async(req,res)=>{
 const c=await contextoMicronutriente(req);
 const atual=c.alimento.micronutrientes_100g?.[c.codigo];
 if(atual!=null&&atual!==''&&Number.isFinite(Number(atual))&&Number(atual)>=0)
  return res.set('Cache-Control','no-store').json({valor:Number(atual),unidade:c.nutriente.unidade,ja_cadastrado:true,fontes:[]});
 const resultado=await consultaJsonIA.pesquisarMicronutriente(c.alimento,c.nutriente);
 res.set('Cache-Control','no-store').json(resultado);
}));
router.patch('/alimentos/:id/micronutrientes/:codigo',wrap(async(req,res)=>{
 const c=await contextoMicronutriente(req),valor=num(req.body?.valor,1000000);
 if(valor===null)throw bad('Informe um valor encontrado.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const r=await db.query(`UPDATE public.avn_alimentos SET micronutrientes_100g=jsonb_set(micronutrientes_100g,ARRAY[$3::text],to_jsonb($4::numeric),true),atualizado_em=NOW()
   WHERE id=$1 AND usuario_id=$2 AND ativo AND tipo IN ('alimento','suplemento') AND fonte IS DISTINCT FROM 'receita'
   AND micronutrientes_100g->>$3 IS NULL RETURNING *`,[c.id,c.uid,c.codigo,valor]);
  if(!r.rowCount)throw bad('O nutriente já possui valor ou o cadastro mudou. Reabra a análise.',409);
  const codigos=(await db.query('SELECT codigo FROM public.avn_nutrientes')).rows.map(n=>n.codigo);
  await receitasRouter.recalcularDependentes(db,0,c.id,c.uid,codigos);
  await db.query('COMMIT');res.json(r.rows[0]);
 }catch(err){await db.query('ROLLBACK').catch(()=>{});throw err;}finally{db.release();}
}));
router.get('/consulta-ia/buscar',wrap(async(req,res)=>{
 const termo=String(req.query.termo||'').trim();if(termo.length<2||termo.length>180)throw bad('Informe um alimento com 2 a 180 caracteres.');
 const fonte=String(req.query.fonte||'taco');
 if(!['taco','usda'].includes(fonte))throw bad('Fonte não disponível.');
 const out=await (fonte==='taco'?consultaTaco.search(termo):consultaUsda.search(termo));res.set('Cache-Control','no-store').json(out);
}));
router.get('/consulta-ia/detalhar/:fdcId',wrap(async(req,res)=>{
 const id=String(req.params.fdcId||'');if(!/^\d{1,12}$/.test(id))throw bad('Identificador USDA inválido.');
 const r=await pool.query('SELECT codigo,unidade FROM public.avn_nutrientes');
 const out=await consultaUsda.detail(id,r.rows);res.set('Cache-Control','no-store').json(out);
}));
router.get('/consulta-ia/taco/:id',wrap(async(req,res)=>{
 const r=await pool.query('SELECT codigo,unidade FROM public.avn_nutrientes');
 const out=await consultaTaco.detail(req.params.id,r.rows);res.set('Cache-Control','no-store').json(out);
}));
router.get('/nutrientes/fontes-exemplos/:codigo',wrap(async(req,res)=>{
 const codigo=String(req.params.codigo||'');
 if(!/^[a-z0-9_]{2,50}$/.test(codigo))throw bad('Código de nutriente inválido.');
 const q=await pool.query('SELECT codigo,unidade FROM public.avn_nutrientes WHERE codigo=$1',[codigo]);
 if(!q.rowCount)throw bad('Nutriente não cadastrado.',404);
 const out=await consultaUsda.exemplosPorNutriente(codigo,q.rows[0].unidade);
 res.set('Cache-Control','private, max-age=1800').json(out);
}));
router.get('/nutrientes',wrap(async(_req,res)=>{
 const {rows}=await pool.query("SELECT codigo,nome,unidade,categoria FROM public.avn_nutrientes ORDER BY CASE categoria WHEN 'Vitaminas' THEN 0 WHEN 'Minerais' THEN 1 ELSE 2 END,nome,codigo");
 res.set('Cache-Control','no-store').json({macros:MACROS,micros:rows});
}));
router.get('/alimentos',wrap(async(req,res)=>{
 const id=requiredId(req.query.usuarioId);await user(id);
 const tipo=String(req.query.tipo||'');
 if(tipo&&!['alimento','suplemento','medicamento','receita'].includes(tipo))throw bad('Tipo de cadastro inválido.');
 const q=String(req.query.busca||'').trim().slice(0,120);
 const r=await pool.query(`SELECT * FROM public.avn_alimentos WHERE ativo AND (usuario_id IS NULL OR usuario_id=$1)
 AND ($2='' OR tipo=$2)
 AND ($3='' OR translate(lower(nome),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') LIKE '%' || translate(lower($3),'áàâãäéèêëíìîïóòôõöúùûüç','aaaaaeeeeiiiiooooouuuuc') || '%')
 ORDER BY nome,id LIMIT 300`,[id,tipo,q]);res.set('Cache-Control','no-store');res.json(r.rows);
}));
// Consulta pontual para links profundos; independe do limite de 300 do catálogo.
router.get('/alimentos/:id',wrap(async(req,res)=>{
 const usuarioId=requiredId(req.query.usuarioId),alimentoId=requiredId(req.params.id);
 await user(usuarioId);
 const r=await pool.query('SELECT * FROM public.avn_alimentos WHERE id=$1 AND ativo AND (usuario_id IS NULL OR usuario_id=$2)',[alimentoId,usuarioId]);
 if(!r.rowCount)throw bad('Alimento não encontrado.',404);
 res.set('Cache-Control','no-store').json(r.rows[0]);
}));
router.post('/alimentos',wrap(async(req,res)=>{
 const uid=requiredId(req.body?.usuarioId);await user(uid);const f=await foodPayload(req.body||{});
 const tipo=String(req.body?.tipo||'alimento');if(!['alimento','suplemento','medicamento'].includes(tipo))throw bad('Tipo de cadastro inválido.');
 if(req.body?.fonte==='usda_fdc'&&/^https:\/\/fdc\.nal\.usda\.gov\/food-details\/\d+\/nutrients$/.test(req.body.fonte_referencia||'')){f.fonte='usda_fdc';f.fonte_referencia=req.body.fonte_referencia;}
 if(req.body?.fonte==='taco'&&/^https:\/\/brolesi\.github\.io\/taco\/foods\/[1-9]\d{0,2}\.json$/.test(req.body.fonte_referencia||'')){f.fonte='taco';f.fonte_referencia=req.body.fonte_referencia;}
 if(req.body?.fonte==='ia_pesquisa'){
  f.fonte='ia_pesquisa';
  const referencia=String(req.body.fonte_referencia||'');
  if(referencia.length<=240&&/^https:\/\/[^\s]+$/.test(referencia))f.fonte_referencia=referencia;
 }
 const vals=A.map(k=>k==='micronutrientes_100g'?JSON.stringify(f[k]):f[k]);
 const r=await pool.query(`INSERT INTO public.avn_alimentos(usuario_id,${A.join(',')},fonte,fonte_referencia,tipo) VALUES ($1,${A.map((_,i)=>'$'+(i+2)).join(',')},$13,$14,$15) RETURNING *`,[uid,...vals,f.fonte||'manual',f.fonte_referencia||null,tipo]);res.status(201).json(r.rows[0]);
}));
router.put('/alimentos/:id',wrap(async(req,res)=>{
 const e=await pool.query("SELECT 1 FROM public.avn_receitas WHERE alimento_id=$1",[req.params.id]);if(e.rowCount)throw bad('Edite receitas no aplicativo Receitas, não em Alimentos.');
 const uid=requiredId(req.body?.usuarioId),id=requiredId(req.params.id);await user(uid);const f=await foodPayload(req.body);
 const tipo=String(req.body?.tipo||'alimento');if(!['alimento','suplemento','medicamento'].includes(tipo))throw bad('Tipo de cadastro inválido.');
 const vals=A.map(k=>k==='micronutrientes_100g'?JSON.stringify(f[k]):f[k]);
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const r=await db.query(`UPDATE public.avn_alimentos SET ${A.map((k,i)=>k+'=$'+(i+1)).join(',')},atualizado_em=NOW() WHERE id=$${A.length+1} AND usuario_id=$${A.length+2} AND tipo=$${A.length+3} AND ativo RETURNING *`,[...vals,id,uid,tipo]);
  if(!r.rowCount)throw bad('Cadastro não encontrado nesta categoria.',404);
  // Corrigir o ingrediente também atualiza as receitas que o contêm, inclusive aninhadas.
  const codigos=(await db.query('SELECT codigo FROM public.avn_nutrientes')).rows.map(n=>n.codigo);
  await receitasRouter.recalcularDependentes(db,0,id,uid,codigos);
  await db.query('COMMIT');res.json(r.rows[0]);
 }catch(err){await db.query('ROLLBACK').catch(()=>{});throw err;}finally{db.release();}
}));
router.delete('/alimentos/:id',wrap(async(req,res)=>{
 const uid=requiredId(req.query.usuarioId),id=requiredId(req.params.id);await user(uid);
 const tipo=String(req.query.tipo||'alimento');if(!['alimento','suplemento','medicamento'].includes(tipo))throw bad('Tipo de cadastro inválido.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  // Bloqueia a linha para impedir inserções simultâneas com FK enquanto verificamos referências.
  const f=await db.query('SELECT id,fonte FROM public.avn_alimentos WHERE id=$1 AND usuario_id=$2 AND tipo=$3 AND ativo FOR UPDATE',[id,uid,tipo]);
  if(!f.rowCount)throw bad('Cadastro pessoal não encontrado.',404);
  if(f.rows[0].fonte==='receita')throw bad('Receitas devem ser gerenciadas pelo módulo Receitas.',409);
  const usos=await db.query(`SELECT
   EXISTS(SELECT 1 FROM public.avn_diario_alimentar WHERE alimento_id=$1) AS diario,
   EXISTS(SELECT 1 FROM public.avn_dieta_itens WHERE alimento_id=$1) AS dieta,
   EXISTS(SELECT 1 FROM public.avn_receita_ingredientes WHERE alimento_id=$1) AS ingrediente,
   EXISTS(SELECT 1 FROM public.avn_receitas WHERE alimento_id=$1) AS receita`,[id]);
  const u=usos.rows[0];
  if(u.diario||u.dieta||u.ingrediente||u.receita){
   const lugares=[u.diario&&'diário alimentar',u.dieta&&'dieta programada',u.ingrediente&&'ingredientes de receitas',u.receita&&'receitas'].filter(Boolean);
   throw bad('Este cadastro já está em uso em: '+lugares.join(', ')+'. Remova os vínculos antes de excluir.',409);
  }
  await db.query('UPDATE public.avn_alimentos SET ativo=FALSE,atualizado_em=NOW() WHERE id=$1 AND usuario_id=$2',[id,uid]);
  await db.query('COMMIT');res.json({ok:true});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
router.get('/metas/:usuarioId',wrap(async(req,res)=>{
 await user(req.params.usuarioId);const r=await pool.query('SELECT * FROM public.avn_metas_nutricionais WHERE usuario_id=$1',[req.params.usuarioId]);res.set('Cache-Control','no-store').json(r.rows[0]||{usuario_id:req.params.usuarioId,kcal:null,proteinas_g:null,carboidratos_g:null,gorduras_g:null,fibras_g:null,micros:{}});
}));
// Peso de referência: última pesagem real registrada em qualquer fonte de medições.
async function ultimoPeso(uid,db=pool){
 const r=await db.query(`SELECT d.valor AS peso_kg,d.data_medicao
 FROM public.avn_medicoes d
 JOIN public.avn_metricas m ON m.id=d.metrica_id
 WHERE d.usuario_id=$1 AND m.codigo='peso' AND d.valor BETWEEN 1 AND 500
 ORDER BY d.data_medicao DESC,d.id DESC LIMIT 1`,[uid]);
 return r.rows[0]||{peso_kg:null,data_medicao:null};
}
router.get('/metas/:usuarioId/peso',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 res.set('Cache-Control','no-store').json(await ultimoPeso(uid));
}));
router.get('/metas/:usuarioId/historico',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const limit=Number(req.query.limite??50);
 if(!Number.isInteger(limit)||limit<1||limit>100)throw bad('Limite do histórico inválido.');
 const r=await pool.query(`SELECT id,usuario_id,kcal,proteinas_g,carboidratos_g,gorduras_g,fibras_g,micros,
 peso_kg,proteinas_g_kg,carboidratos_g_kg,gorduras_g_kg,energia_macros_kcal,origem,criado_em
 FROM public.avn_metas_nutricionais_historico
 WHERE usuario_id=$1 ORDER BY criado_em DESC,id DESC LIMIT $2`,[uid,limit]);
 res.set('Cache-Control','no-store').json({registros:r.rows});
}));
router.put('/metas/:usuarioId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),b=req.body||{};
 const v=MACROS.map(k=>num(b[k],k==='kcal'?12000:1000));
 const m=await micros(b.micros);
 const origem=String(b.origem||'manual');
 if(!['manual','calculadora_gkg','ia','restauracao'].includes(origem))throw bad('Origem das metas inválida.');
 // Peso explícito pode vir do modal g/kg; nas outras situações, usar a última pesagem disponível.
 const pesoInformado=b.peso_kg===null||b.peso_kg===undefined||b.peso_kg===''?null:num(b.peso_kg,500);
 if(pesoInformado!==null&&pesoInformado<1)throw bad('Peso fora dos limites.');
 if(origem==='calculadora_gkg'&&pesoInformado===null)throw bad('A calculadora exige o peso usado.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  // Serializa atualizações de metas do mesmo usuário e mantém histórico e versão atual atômicos.
  const usuario=await db.query('SELECT id FROM public.avn_usuario WHERE id=$1 FOR UPDATE',[uid]);
  if(!usuario.rowCount)throw bad('Usuário não encontrado.',404);
  const pesoAnterior=pesoInformado===null?await ultimoPeso(uid,db):{peso_kg:pesoInformado};
  const peso=Number(pesoAnterior.peso_kg);
  const pesoValido=Number.isFinite(peso)&&peso>=1&&peso<=500?peso:null;
  const macros=Object.fromEntries(MACROS.map((k,i)=>[k,v[i]]));
  const gkg=razoesDaMeta(pesoValido,macros);
  // Preserva a taxa g/kg informada, inclusive quando o arredondamento das gramas a altera.
  if(b.taxas_gkg!=null && ['calculadora_gkg','restauracao'].includes(origem)){
   if(pesoValido===null||!b.taxas_gkg||typeof b.taxas_gkg!=='object'||Array.isArray(b.taxas_gkg))
    throw bad('Informe o peso válido para registrar g/kg.');
   const taxas={};
   for(const k of ['proteinas_g','carboidratos_g','gorduras_g']){
    if(b.taxas_gkg[k]===null||b.taxas_gkg[k]===undefined||b.taxas_gkg[k]==='')
     throw bad('Taxa g/kg não informada.');
    taxas[k]=num(b.taxas_gkg[k],10);
   }
   const calculado=metaPorKg(pesoValido,taxas);
   for(const k of ['proteinas_g','carboidratos_g','gorduras_g'])
    if(macros[k]===null||Math.abs(Number(macros[k])-calculado[k])>0.025)
     throw bad('Os valores de g/kg não correspondem ao peso e aos macros informados.');
   for(const k of ['proteinas_g','carboidratos_g','gorduras_g'])gkg[k+'_kg']=taxas[k];
  }
  if(origem==='calculadora_gkg'&&b.taxas_gkg==null)throw bad('Informe as taxas da calculadora.');
  const kcalMacros=energiaMacros(macros);
  const r=await db.query(`INSERT INTO public.avn_metas_nutricionais(usuario_id,kcal,proteinas_g,carboidratos_g,gorduras_g,fibras_g,micros)
 VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
 ON CONFLICT(usuario_id) DO UPDATE SET kcal=EXCLUDED.kcal,proteinas_g=EXCLUDED.proteinas_g,
 carboidratos_g=EXCLUDED.carboidratos_g,gorduras_g=EXCLUDED.gorduras_g,
 fibras_g=EXCLUDED.fibras_g,micros=EXCLUDED.micros,atualizado_em=NOW() RETURNING *`,
 [uid,...v,JSON.stringify(m)]);
  await db.query(`INSERT INTO public.avn_metas_nutricionais_historico
 (usuario_id,kcal,proteinas_g,carboidratos_g,gorduras_g,fibras_g,micros,peso_kg,
  proteinas_g_kg,carboidratos_g_kg,gorduras_g_kg,energia_macros_kcal,origem)
 VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13)`,
 [uid,...v,JSON.stringify(m),pesoValido,gkg.proteinas_g_kg,gkg.carboidratos_g_kg,
  gkg.gorduras_g_kg,kcalMacros,origem]);
  await db.query('COMMIT');
  res.set('Cache-Control','no-store').json(r.rows[0]);
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}
 finally{db.release();}
}));

/* Sugestão de metas: lê apenas as últimas medidas do usuário autenticado e jamais salva automaticamente. */
router.post('/metas/:usuarioId/sugerir-ia',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const objetivo=String(req.body?.objetivo||''),atividade=String(req.body?.atividade||'');
 if(!['reduzir_gordura','manter','ganhar_massa'].includes(objetivo)||
    !['sedentaria','leve','moderada','alta'].includes(atividade))throw bad('Informe objetivo e nível de atividade.');
 if(!process.env.OPENAI_API_KEY)throw bad('Configure OPENAI_API_KEY para ativar as sugestões de IA.',503);
 const ur=await pool.query(`SELECT id,altura_cm,sexo_referencia_calculo,
  EXTRACT(YEAR FROM AGE(CURRENT_DATE,data_nascimento))::int AS idade
  FROM public.avn_usuario WHERE id=$1`,[uid]);
 const u=ur.rows[0];
 const mr=await pool.query(`SELECT DISTINCT ON (m.codigo) m.codigo,d.valor,d.data_medicao
  FROM public.avn_medicoes d JOIN public.avn_metricas m ON m.id=d.metrica_id
  WHERE d.usuario_id=$1 AND m.codigo=ANY($2::text[])
  ORDER BY m.codigo,d.data_medicao DESC,d.id DESC`,[uid,['peso','gordura_corporal','massa_magra','tmb']]);
 const medidas=Object.fromEntries(mr.rows.map(x=>[x.codigo,{valor:Number(x.valor),data:x.data_medicao}]));
 const peso=medidas.peso?.valor,idade=Number(u.idade),altura=Number(u.altura_cm);
 if(!Number.isFinite(peso)||peso<25||peso>350)throw bad('Registre uma pesagem válida na bioimpedância antes de sugerir metas.');
 const bmrMedido=medidas.tmb?.valor;
 const bmrCalculado=(u.sexo_referencia_calculo==='masculino'?10*peso+6.25*altura-5*idade+5:
    u.sexo_referencia_calculo==='feminino'?10*peso+6.25*altura-5*idade-161:null);
 const basal=(bmrMedido>=600&&bmrMedido<=4000)?bmrMedido:bmrCalculado;
 if(!Number.isFinite(basal)||basal<=0)throw bad('Informe sexo de referência e dados pessoais válidos, ou uma TMB registrada.');
 const fatores={sedentaria:1.2,leve:1.375,moderada:1.55,alta:1.725};
 const multiplicadores={reduzir_gordura:.85,manter:1,ganhar_massa:1.08};
 const kcal=Math.round(basal*fatores[atividade]*multiplicadores[objetivo]);
 const prot=Math.round(peso*(objetivo==='reduzir_gordura'?1.8:objetivo==='ganhar_massa'?1.8:1.6));
 const gord=Math.round(Math.min(peso*.85,kcal*.32/9));
 const carb=Math.round(Math.max(0,(kcal-prot*4-gord*9)/4));
 const fibras=Math.round(Math.max(25,Math.min(40,kcal*.014)));
 const base={kcal,proteinas_g:prot,carboidratos_g:carb,gorduras_g:gord,fibras_g:fibras};
 if(kcal<1000||kcal>6000||carb<25)throw bad('Os dados disponíveis geraram uma estimativa fora de uma faixa segura. Revise as medições.',422);
 const prompt={objetivo,atividade,usuario:{idade,altura_cm:altura,sexo_referencia_calculo:u.sexo_referencia_calculo},
  bioimpedancia:medidas,metas_calculadas:base,tmb_usada:basal};
 const controlador=new AbortController();
 const timer=setTimeout(()=>controlador.abort(),18000);
 let descricao='';
 try{
  const resposta=await fetch('https://api.openai.com/v1/chat/completions',{
   method:'POST',signal:controlador.signal,
   headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
   body:JSON.stringify({model:process.env.AVN_NUTRICAO_AI_MODEL||'gpt-4o-mini',temperature:0.2,
    response_format:{type:'json_object'},
    messages:[
     {role:'system',content:'Você é um assistente de nutrição. Responda somente JSON com propriedade explicacao (até 450 caracteres). Interprete as últimas medidas corporais e as metas já calculadas. Explique objetivamente o motivo das metas e eventuais limitações dos dados. Não diagnostique, não prescreva tratamentos e não afirme precisão clínica. Escreva em português do Brasil.'},
     {role:'user',content:JSON.stringify(prompt)}
    ]})
  });
  if(!resposta.ok)throw bad('Serviço de IA indisponível no momento.',502);
  const json=await resposta.json();
  const texto=json.choices?.[0]?.message?.content||'';
  descricao=String(JSON.parse(texto).explicacao||'').slice(0,700);
 }catch(e){if(e.status)throw e;throw bad('Não foi possível consultar a IA agora. Tente novamente.',502);}
 finally{clearTimeout(timer);}
 res.set('Cache-Control','no-store').json({
  metas:base,explicacao:descricao||'Estimativa preliminar calculada a partir das medições.',
  origem:'bioimpedancia_e_ia',medicoes:medidas,
  aviso:'Sugestão estimada, não substitui orientação clínica. Nenhuma meta foi alterada automaticamente.'
 });
}));

async function activePlan(uid,db=pool){const r=await db.query('SELECT * FROM public.avn_dieta_planos WHERE usuario_id=$1 AND ativo ORDER BY id DESC LIMIT 1',[uid]);return r.rows[0]||null;}

// Perfil é propriedade da refeição, não da dieta inteira. Sempre travar o plano antes de criar/alternar.
async function ensureMealProfile(db,planoId,ref){
 const existe=await db.query('SELECT id FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 AND refeicao=$2 AND ativo LIMIT 1',[planoId,ref]);
 if(existe.rowCount)return existe.rows[0].id;
 await db.query(`INSERT INTO public.avn_dieta_refeicao_perfis(plano_id,refeicao,nome,ativo)
 VALUES ($1,$2,'Original',TRUE) ON CONFLICT DO NOTHING`,[planoId,ref]);
 const atual=await db.query('SELECT id FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 AND refeicao=$2 AND ativo LIMIT 1',[planoId,ref]);
 if(!atual.rowCount){
  const existente=await db.query('SELECT id FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 AND refeicao=$2 AND NOT recuperado ORDER BY id LIMIT 1',[planoId,ref]);
  if(!existente.rowCount)throw bad('Não foi possível ativar o perfil da refeição.',409);
  await db.query('UPDATE public.avn_dieta_refeicao_perfis SET ativo=TRUE WHERE id=$1',[existente.rows[0].id]);
  return existente.rows[0].id;
 }
 return atual.rows[0].id;
}
async function lockPlan(db,uid){
 let p=await activePlan(uid,db);
 if(!p){const r=await db.query("INSERT INTO public.avn_dieta_planos(usuario_id,nome,ativo) VALUES ($1,'Dieta padrão',TRUE) RETURNING *",[uid]);return r.rows[0];}
 await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[p.id]);
 return p;
}
function perfilNome(valor){
 const nome=String(valor||'').trim();
 if(!nome||nome.length>80)throw bad('Informe um nome para o perfil (até 80 caracteres).');
 return nome;
}
router.post('/dieta/:usuarioId/perfis',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const ref=meal(req.body?.refeicao),nome=perfilNome(req.body?.nome),db=await pool.connect();
 try{
  await db.query('BEGIN');
  const p=await lockPlan(db,uid);
  // Preserva ou cria o perfil Original, sem copiar os alimentos para novos perfis.
  await ensureMealProfile(db,p.id,ref);
  const criado=await db.query('INSERT INTO public.avn_dieta_refeicao_perfis(plano_id,refeicao,nome,ativo) VALUES($1,$2,$3,FALSE) RETURNING *',[p.id,ref,nome]);
  // Novos perfis começam vazios; cada alimento será registrado apenas no perfil ativo.
  await db.query('COMMIT');res.status(201).json({ok:true,perfil:criado.rows[0]});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
router.put('/dieta/:usuarioId/perfis/:perfilId/ativar',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),id=requiredId(req.params.perfilId);await user(uid);
 const db=await pool.connect();try{
  await db.query('BEGIN');const p=await activePlan(uid,db);
  if(!p)throw bad('Dieta não encontrada.',404);
  await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[p.id]);
  const encontrado=await db.query('SELECT id,refeicao FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 AND id=$2',[p.id,id]);
  if(!encontrado.rowCount)throw bad('Perfil não encontrado.',404);
  const ref=encontrado.rows[0].refeicao;
  await db.query('UPDATE public.avn_dieta_refeicao_perfis SET ativo=FALSE WHERE plano_id=$1 AND refeicao=$2 AND ativo',[p.id,ref]);
  await db.query('UPDATE public.avn_dieta_refeicao_perfis SET ativo=TRUE WHERE plano_id=$1 AND id=$2',[p.id,id]);
  await db.query('COMMIT');res.json({ok:true});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
router.put('/dieta/:usuarioId/perfis/:perfilId/nome',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),id=requiredId(req.params.perfilId);await user(uid);
 const p=await activePlan(uid);if(!p)throw bad('Dieta não encontrada.',404);
 const r=await pool.query('UPDATE public.avn_dieta_refeicao_perfis SET nome=$3 WHERE plano_id=$1 AND id=$2 RETURNING *',[p.id,id,perfilNome(req.body?.nome)]);
 if(!r.rowCount)throw bad('Perfil não encontrado.',404);res.json({ok:true,perfil:r.rows[0]});
}));
router.delete('/dieta/:usuarioId/perfis/:perfilId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),id=requiredId(req.params.perfilId);await user(uid);
 const db=await pool.connect();try{
  await db.query('BEGIN');const p=await activePlan(uid,db);
  if(!p)throw bad('Dieta não encontrada.',404);
  await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[p.id]);
  const r=await db.query('SELECT * FROM public.avn_dieta_refeicao_perfis WHERE id=$1 AND plano_id=$2',[id,p.id]);
  if(!r.rowCount)throw bad('Perfil não encontrado.',404);
  const perfil=r.rows[0];
  const outros=await db.query('SELECT id FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 AND refeicao=$2 AND id<>$3 AND NOT recuperado ORDER BY id',[p.id,perfil.refeicao,id]);
  if(!outros.rowCount)throw bad('Não é permitido excluir o último perfil da refeição.');
  if(perfil.ativo){
   await db.query('UPDATE public.avn_dieta_refeicao_perfis SET ativo=FALSE WHERE id=$1',[id]);
   await db.query('UPDATE public.avn_dieta_refeicao_perfis SET ativo=TRUE WHERE id=$1',[outros.rows[0].id]);
  }
  await db.query('DELETE FROM public.avn_dieta_refeicao_perfis WHERE id=$1',[id]);
  await db.query('COMMIT');res.json({ok:true});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));

router.get('/dieta/:usuarioId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);const plan=await activePlan(uid);
 if(!plan)return res.json({plano:null,itens:[],perfis:[],medicamentos:[]});
 const r=await pool.query(`SELECT i.*,a.nome AS alimento_nome,a.tipo AS alimento_tipo,a.fonte AS alimento_fonte,a.kcal_100g,a.proteinas_g_100g,a.carboidratos_g_100g,a.gorduras_g_100g,a.fibras_g_100g,a.micronutrientes_100g
 FROM public.avn_dieta_itens i JOIN public.avn_alimentos a ON a.id=i.alimento_id JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.ativo WHERE i.plano_id=$1 AND i.dia_semana=(SELECT MIN(dia_semana) FROM public.avn_dieta_itens WHERE plano_id=$1) ORDER BY ordem,i.id`,[plan.id]);
 const perfis=await pool.query('SELECT id,refeicao,nome,ativo,recuperado FROM public.avn_dieta_refeicao_perfis WHERE plano_id=$1 ORDER BY refeicao,id',[plan.id]);
 const medicamentos=await pool.query(`SELECT m.id,m.medicamento_id,m.refeicao,m.dose_texto,m.horario,
  a.nome AS medicamento_nome,a.marca AS laboratorio,a.preparo AS apresentacao
  FROM public.avn_dieta_medicamentos m
  JOIN public.avn_alimentos a ON a.id=m.medicamento_id
  WHERE m.plano_id=$1 ORDER BY m.refeicao,m.id`,[plan.id]);
 res.set('Cache-Control','no-store').json({plano:plan,itens:r.rows,perfis:perfis.rows,medicamentos:medicamentos.rows});
}));
// Sequência conjunta de alimentos e medicamentos, por perfil ativo da refeição.
router.put('/dieta/:usuarioId/ordem-painel',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const refeicao=meal(req.body?.refeicao),tipo=req.body?.tipo,itemId=requiredId(req.body?.item_id);
 const direcao=req.body?.direcao;
 if(!['alimento','medicamento'].includes(tipo))throw bad('Tipo de item inválido.');
 if(direcao!=='cima'&&direcao!=='baixo')throw bad('Direção inválida.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const plano=await activePlan(uid,db);
  if(!plano)throw bad('Dieta não encontrada.',404);
  await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[plano.id]);
  const perfilId=await ensureMealProfile(db,plano.id,refeicao);
  const alimentos=await db.query(`SELECT id FROM public.avn_dieta_itens
   WHERE plano_id=$1 AND perfil_id=$2 AND refeicao=$3 ORDER BY ordem,id`,[plano.id,perfilId,refeicao]);
  const medicamentos=await db.query(`SELECT id FROM public.avn_dieta_medicamentos
   WHERE plano_id=$1 AND refeicao=$2 ORDER BY id`,[plano.id,refeicao]);
  const padrao=[...alimentos.rows.map(i=>'a:'+i.id),...medicamentos.rows.map(i=>'m:'+i.id)];
  const mapa=plano.painel_ordem&&typeof plano.painel_ordem==='object'&&!Array.isArray(plano.painel_ordem)
   ?{...plano.painel_ordem}:{};
  const salva=Array.isArray(mapa[String(perfilId)])?mapa[String(perfilId)]:[];
  const valido=new Set(padrao),vistos=new Set();
  const ordem=[...salva,...padrao].filter(chave=>{
   if(typeof chave!=='string'||!valido.has(chave)||vistos.has(chave))return false;
   vistos.add(chave);return true;
  });
  const chave=(tipo==='medicamento'?'m:':'a:')+itemId;
  const pos=ordem.indexOf(chave);
  if(pos<0)throw bad('Item não encontrado nesta refeição.',404);
  const proximo=pos+(direcao==='cima'?-1:1);
  if(proximo<0||proximo>=ordem.length)throw bad('O item já está no limite da refeição.',409);
  [ordem[pos],ordem[proximo]]=[ordem[proximo],ordem[pos]];
  mapa[String(perfilId)]=ordem;
  await db.query('UPDATE public.avn_dieta_planos SET painel_ordem=$2::jsonb WHERE id=$1',[plano.id,JSON.stringify(mapa)]);
  const ordenados=ordem.filter(k=>k.startsWith('a:')).map(k=>k.slice(2));
  if(ordenados.length){
   await db.query(`UPDATE public.avn_dieta_itens i SET ordem=t.pos::integer-1
    FROM unnest($1::bigint[]) WITH ORDINALITY AS t(id,pos)
    WHERE i.id=t.id AND i.plano_id=$2 AND i.perfil_id=$3`,[ordenados,plano.id,perfilId]);
  }
  await db.query('COMMIT');
  res.json({ok:true,ordem});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
// Medicamentos planejados não são pesados em gramas nem entram nos totais nutricionais.
function campoMedicamento(valor,maximo,nome){
 if(valor!=null&&typeof valor!=='string')throw bad(nome+' inválido.');
 const texto=String(valor||'').trim();
 if(texto.length>maximo)throw bad(nome+' deve ter até '+maximo+' caracteres.');
 return texto||null;
}
async function validarMedicamento(id,uid,db=pool){
 const mid=requiredId(id);
 const r=await db.query("SELECT id FROM public.avn_alimentos WHERE id=$1 AND ativo AND tipo='medicamento' AND (usuario_id IS NULL OR usuario_id=$2)",[mid,uid]);
 if(!r.rowCount)throw bad('Medicamento não cadastrado para este usuário.',404);
 return mid;
}
router.post('/dieta/:usuarioId/medicamentos',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const refeicao=meal(req.body?.refeicao),medicamentoId=await validarMedicamento(req.body?.medicamento_id,uid);
 const dose=campoMedicamento(req.body?.dose_texto,120,'Dose/apresentação');
 const horario=campoMedicamento(req.body?.horario,60,'Horário');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const plano=await lockPlan(db,uid);
  await ensureMealProfile(db,plano.id,refeicao);
  const r=await db.query(`INSERT INTO public.avn_dieta_medicamentos(plano_id,medicamento_id,refeicao,dose_texto,horario)
   VALUES($1,$2,$3,$4,$5) RETURNING *`,[plano.id,medicamentoId,refeicao,dose,horario]);
  await db.query('COMMIT');res.status(201).json(r.rows[0]);
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
router.put('/dieta/:usuarioId/medicamentos/:itemId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),itemId=requiredId(req.params.itemId);await user(uid);
 const refeicao=meal(req.body?.refeicao),medicamentoId=await validarMedicamento(req.body?.medicamento_id,uid);
 const dose=campoMedicamento(req.body?.dose_texto,120,'Dose/apresentação');
 const horario=campoMedicamento(req.body?.horario,60,'Horário');
 const r=await pool.query(`UPDATE public.avn_dieta_medicamentos m
 SET medicamento_id=$3,refeicao=$4,dose_texto=$5,horario=$6
 FROM public.avn_dieta_planos p
 WHERE m.id=$1 AND m.plano_id=p.id AND p.usuario_id=$2 AND p.ativo
 RETURNING m.id`,[itemId,uid,medicamentoId,refeicao,dose,horario]);
 if(!r.rowCount)throw bad('Medicamento não encontrado nesta dieta.',404);
 res.json({ok:true});
}));
router.delete('/dieta/:usuarioId/medicamentos/:itemId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),itemId=requiredId(req.params.itemId);await user(uid);
 const r=await pool.query(`DELETE FROM public.avn_dieta_medicamentos m
 USING public.avn_dieta_planos p
 WHERE m.id=$1 AND m.plano_id=p.id AND p.usuario_id=$2 AND p.ativo
 RETURNING m.id`,[itemId,uid]);
 if(!r.rowCount)throw bad('Medicamento não encontrado nesta dieta.',404);
 res.json({ok:true});
}));
router.post('/dieta/:usuarioId/itens',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const {refeicao,alimento_id,quantidade_g}=req.body||{};
 meal(refeicao);const q=grams(quantidade_g);await food(alimento_id,uid);
 const client=await pool.connect();try{
  await client.query('BEGIN');let plan=await activePlan(uid,client);
  if(!plan){const p=await client.query(`INSERT INTO public.avn_dieta_planos(usuario_id,nome,ativo) VALUES ($1,'Dieta padrão',TRUE) RETURNING *`,[uid]);plan=p.rows[0];}
  await client.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[plan.id]);
  const perfil=await ensureMealProfile(client,plan.id,refeicao);
  const r=await client.query(`INSERT INTO public.avn_dieta_itens(plano_id,dia_semana,refeicao,alimento_id,quantidade_g,ordem,perfil_id)
 VALUES ($1,(SELECT COALESCE(MIN(dia_semana),0) FROM public.avn_dieta_itens WHERE plano_id=$1),$2,$3,$4,COALESCE((SELECT MAX(ordem)+1 FROM public.avn_dieta_itens WHERE perfil_id=$5),0),$5) RETURNING *`,[plan.id,refeicao,alimento_id,q,perfil]);
  await client.query('COMMIT');res.status(201).json(r.rows[0]);
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
/* Insere todos os ingredientes confirmados em uma única transação. */
async function salvarItensDietaLote(req,res){
 const uid=requiredId(req.params.usuarioId);
 await user(uid);
 const body=req.body||{};
 const refeicao=meal(body.refeicao);
 if(!Array.isArray(body.itens)||!body.itens.length||body.itens.length>60)throw bad('Envie de 1 a 60 ingredientes.');
 const ids=[],pesos=[];
 for(const item of body.itens){
  if(!item||typeof item!=='object'||Array.isArray(item))throw bad('Ingrediente inválido.');
  ids.push(requiredId(item.alimento_id));
  pesos.push(grams(item.quantidade_g));
 }
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  // Nunca aceitar IDs que pertençam exclusivamente a outro usuário.
  const validos=await client.query(`SELECT id FROM public.avn_alimentos
    WHERE ativo AND tipo<>'medicamento' AND (usuario_id IS NULL OR usuario_id=$1) AND id=ANY($2::bigint[])`,[uid,ids]);
  const disponiveis=new Set(validos.rows.map(r=>String(r.id)));
  if(ids.some(id=>!disponiveis.has(id)))throw bad('Um ou mais alimentos não estão disponíveis neste cadastro.');
  let plano=await activePlan(uid,client);
  if(!plano){
   const novo=await client.query(`INSERT INTO public.avn_dieta_planos(usuario_id,nome,ativo)
    VALUES ($1,'Dieta padrão',TRUE) RETURNING *`,[uid]);
   plano=novo.rows[0];
  }else{
   await client.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[plano.id]);
  }
  const perfil=await ensureMealProfile(client,plano.id,refeicao);
  const prox=await client.query(`SELECT COALESCE(MAX(ordem)+1,0) AS proxima FROM public.avn_dieta_itens WHERE perfil_id=$1`,[perfil]);
  const insercao=await client.query(`INSERT INTO public.avn_dieta_itens
    (plano_id,dia_semana,refeicao,alimento_id,quantidade_g,ordem,perfil_id)
    SELECT $1,(SELECT COALESCE(MIN(dia_semana),0) FROM public.avn_dieta_itens WHERE plano_id=$1),$2,i.alimento_id,i.quantidade_g,$5::integer + i.posicao::integer - 1,$6
    FROM unnest($3::bigint[],$4::numeric[]) WITH ORDINALITY AS i(alimento_id,quantidade_g,posicao)
    ORDER BY i.posicao RETURNING id`,[plano.id,refeicao,ids,pesos,Number(prox.rows[0].proxima),perfil]);
  await client.query('COMMIT');
  res.status(201).json({ok:true,inseridos:insercao.rowCount});
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
router.post('/dieta/:usuarioId/itens/lote',wrap(salvarItensDietaLote));
// Troca a posição de dois alimentos vizinhos e salva a sequência no banco.
// A alteração fica restrita ao perfil ativo da refeição do usuário.
router.put('/dieta/:usuarioId/itens/:itemId/ordem',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),iid=requiredId(req.params.itemId);await user(uid);
 const direcao=req.body?.direcao;
 if(direcao!=='cima'&&direcao!=='baixo')throw bad('Direção inválida.');
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const plano=await activePlan(uid,db);
  if(!plano)throw bad('Dieta não encontrada.',404);
  await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[plano.id]);
  const atual=await db.query(`SELECT i.perfil_id FROM public.avn_dieta_itens i
   JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.ativo=TRUE
   WHERE i.plano_id=$1 AND i.id=$2 AND pf.plano_id=$1 AND pf.refeicao=i.refeicao`,[plano.id,iid]);
  if(!atual.rowCount)throw bad('Alimento do perfil ativo não encontrado.',404);
  const perfil=atual.rows[0].perfil_id;
  const lista=await db.query(`SELECT id FROM public.avn_dieta_itens
   WHERE plano_id=$1 AND perfil_id=$2 ORDER BY ordem,id FOR UPDATE`,[plano.id,perfil]);
  const ids=lista.rows.map(row=>String(row.id));
  const posicao=ids.indexOf(String(iid));
  if(posicao<0)throw bad('Alimento não encontrado na refeição.',404);
  const destino=posicao+(direcao==='cima'?-1:1);
  if(destino<0||destino>=ids.length)throw bad('O alimento já está no limite da refeição.',409);
  [ids[posicao],ids[destino]]=[ids[destino],ids[posicao]];
  await db.query(`UPDATE public.avn_dieta_itens AS i SET ordem=o.pos::integer-1
   FROM unnest($1::bigint[]) WITH ORDINALITY AS o(id,pos)
   WHERE i.id=o.id AND i.plano_id=$2 AND i.perfil_id=$3`,[ids,plano.id,perfil]);
  await db.query('COMMIT');
  res.json({ok:true,ordem:ids});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
// Editar/mover item somente dentro do perfil ativo da refeição.
router.put('/dieta/:usuarioId/itens/:itemId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),iid=requiredId(req.params.itemId);await user(uid);
 const ref=meal(req.body?.refeicao),q=grams(req.body?.quantidade_g);
 const db=await pool.connect();try{
  await db.query('BEGIN');const p=await activePlan(uid,db);if(!p)throw bad('Dieta não encontrada.',404);
  await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[p.id]);
  const item=await db.query(`SELECT i.id FROM public.avn_dieta_itens i
   JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.ativo
   WHERE i.plano_id=$1 AND i.id=$2`,[p.id,iid]);
  if(!item.rowCount)throw bad('Item do perfil ativo não encontrado.',404);
  const f=await food(req.body?.alimento_id,uid,db);
  const novoPerfil=await ensureMealProfile(db,p.id,ref);
  const r=await db.query('UPDATE public.avn_dieta_itens SET refeicao=$2,alimento_id=$3,quantidade_g=$4,perfil_id=$5,composicao_100g=CASE WHEN alimento_id=$3 THEN composicao_100g ELSE NULL END WHERE id=$1 RETURNING *',[iid,ref,f.id,q,novoPerfil]);
  await db.query('COMMIT');res.json({ok:true,item:r.rows[0]});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));

// Transfere somente um item do perfil ativo, preservando alimento, peso e composição.
router.patch('/dieta/:usuarioId/itens/:itemId/refeicao',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),iid=requiredId(req.params.itemId);
 const destino=meal(req.body?.refeicao);await user(uid);
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const plano=await activePlan(uid,db);
  if(!plano)throw bad('Dieta não encontrada.',404);
  await db.query('SELECT id FROM public.avn_dieta_planos WHERE id=$1 FOR UPDATE',[plano.id]);
  const atual=await db.query(`SELECT i.id,i.refeicao FROM public.avn_dieta_itens i
   JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.ativo
   WHERE i.id=$1 AND i.plano_id=$2 AND pf.plano_id=$2
   FOR UPDATE OF i`,[iid,plano.id]);
  if(!atual.rowCount)throw bad('Item do perfil ativo não encontrado.',404);
  if(atual.rows[0].refeicao===destino)throw bad('Este alimento já está nessa refeição.',409);
  const perfil=await ensureMealProfile(db,plano.id,destino);
  const ordem=await db.query('SELECT COALESCE(MAX(ordem),-1)+1 AS proxima FROM public.avn_dieta_itens WHERE plano_id=$1 AND perfil_id=$2',[plano.id,perfil]);
  const salvo=await db.query(`UPDATE public.avn_dieta_itens SET refeicao=$2,perfil_id=$3,ordem=$4
   WHERE id=$1 AND plano_id=$5 RETURNING *`,[iid,destino,perfil,ordem.rows[0].proxima,plano.id]);
  await db.query('COMMIT');
  res.json({ok:true,item:salvo.rows[0]});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));

router.delete('/dieta/:usuarioId/itens/:itemId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),iid=requiredId(req.params.itemId);await user(uid);
 const r=await pool.query(`DELETE FROM public.avn_dieta_itens i USING public.avn_dieta_planos p,public.avn_dieta_refeicao_perfis pf
 WHERE i.plano_id=p.id AND p.usuario_id=$1 AND p.ativo AND i.id=$2
 AND pf.id=i.perfil_id AND pf.ativo RETURNING i.id`,[uid,iid]);
 if(!r.rowCount)throw bad('Item do perfil ativo não encontrado.',404);res.json({ok:true});
}));
router.get('/diario/:usuarioId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);const data=day(req.query.data);
 // A composição permanece a salva no diário; a origem atual é apenas informativa.
 const r=await pool.query(`SELECT d.*,a.fonte AS fonte_cadastro,a.tipo AS tipo_cadastro
 FROM public.avn_diario_alimentar d LEFT JOIN public.avn_alimentos a
 ON a.id=d.alimento_id AND (a.usuario_id IS NULL OR a.usuario_id=d.usuario_id)
 WHERE d.usuario_id=$1 AND d.data_consumo=$2 ORDER BY d.id`,[uid,data]);
 res.set('Cache-Control','no-store');res.json({data,itens:r.rows});
}));
// Prévia de vários alimentos escritos livremente: somente leitura do catálogo.
const diarioIA=require('../../services/avn/avn-diario-ia.service');
router.post('/diario/:usuarioId/interpretar-ia',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const {rows}=await pool.query(`SELECT id,nome,marca,preparo,tipo,porcao_nome,porcao_gramas
 FROM public.avn_alimentos WHERE ativo AND tipo<>'medicamento'
 AND (usuario_id IS NULL OR usuario_id=$1) ORDER BY nome,id`,[uid]);
 const resultado=await diarioIA.interpretar(req.body?.texto,rows);
 res.set('Cache-Control','no-store').json(resultado);
}));
// Confirma a revisão de uma só vez; se qualquer item for inválido, nada é gravado.
router.post('/diario/:usuarioId/registrar-lote',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const data=day(req.body?.data),ref=meal(req.body?.refeicao),recebidos=req.body?.itens;
 if(!Array.isArray(recebidos)||!recebidos.length||recebidos.length>diarioIA.maxItens)
  throw bad('Selecione de 1 a 30 alimentos.');
 const itens=recebidos.map(i=>({id:requiredId(i?.alimento_id),q:grams(i?.quantidade_g)}));
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const ids=[...new Set(itens.map(i=>i.id))];
  const {rows}=await db.query(`SELECT * FROM public.avn_alimentos WHERE id=ANY($1::bigint[])
   AND ativo AND tipo<>'medicamento' AND (usuario_id IS NULL OR usuario_id=$2) FOR SHARE`,[ids,uid]);
  const porId=new Map(rows.map(f=>[String(f.id),f]));
  if(porId.size!==ids.length)throw bad('Um alimento não está mais disponível no cadastro. Revise a seleção.');
  for(const item of itens){
   const f=porId.get(item.id);
   await db.query(`INSERT INTO public.avn_diario_alimentar(usuario_id,data_consumo,refeicao,alimento_id,alimento_nome,quantidade_g,composicao_100g)
   VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,[uid,data,ref,f.id,f.nome,item.q,JSON.stringify(nutritionOf(f))]);
  }
  await db.query('COMMIT');
  res.status(201).set('Cache-Control','no-store').json({ok:true,inseridos:itens.length});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));
router.post('/diario/:usuarioId',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);const b=req.body||{},data=day(b.data),ref=meal(b.refeicao),q=grams(b.quantidade_g);
 const f=await food(b.alimento_id,uid),comp=nutritionOf(f);
 const r=await pool.query(`INSERT INTO public.avn_diario_alimentar(usuario_id,data_consumo,refeicao,alimento_id,alimento_nome,quantidade_g,composicao_100g)
 VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *`,[uid,data,ref,f.id,f.nome,q,JSON.stringify(comp)]);res.status(201).json(r.rows[0]);
}));
// Corrige o consumo real, preservando a composição histórica e a dieta programada.
router.put('/diario/:usuarioId/:id',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),id=requiredId(req.params.id);await user(uid);
 const q=grams(req.body?.quantidade_g);
 const ref=req.body?.refeicao===undefined?null:meal(req.body.refeicao);
 const f=req.body?.alimento_id===undefined?null:await food(req.body.alimento_id,uid);
 const r=await pool.query(`UPDATE public.avn_diario_alimentar SET quantidade_g=$3,
 refeicao=COALESCE($4,refeicao),
 alimento_id=COALESCE($5,alimento_id),
 alimento_nome=COALESCE($6,alimento_nome),
 composicao_100g=COALESCE($7::jsonb,composicao_100g),
 plano_item_id=CASE WHEN $5::bigint IS NOT NULL OR ($4::text IS NOT NULL AND $4::text<>refeicao) THEN NULL ELSE plano_item_id END
 WHERE id=$1 AND usuario_id=$2 RETURNING *`,[id,uid,q,ref,f?.id||null,f?.nome||null,f?JSON.stringify(nutritionOf(f)):null]);
 if(!r.rowCount)throw bad('Registro não encontrado.',404);
 res.json(r.rows[0]);
}));

// Muda apenas a classificação da refeição; mantém peso, nutrientes históricos e plano_item_id.
router.patch('/diario/:usuarioId/:id/refeicao',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),id=requiredId(req.params.id);
 const data=day(req.body?.data),ref=meal(req.body?.refeicao);
 await user(uid);
 const r=await pool.query(`UPDATE public.avn_diario_alimentar SET refeicao=$4
  WHERE id=$1 AND usuario_id=$2 AND data_consumo=$3 AND refeicao<>$4 RETURNING *`,[id,uid,data,ref]);
 if(!r.rowCount)throw bad('Registro não encontrado ou já pertence à refeição selecionada.',404);
 res.json(r.rows[0]);
}));

router.delete('/diario/:usuarioId/:id',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId),id=requiredId(req.params.id);await user(uid);
 const r=await pool.query('DELETE FROM public.avn_diario_alimentar WHERE id=$1 AND usuario_id=$2 RETURNING id',[id,uid]);if(!r.rowCount)throw bad('Registro não encontrado.',404);res.json({ok:true});
}));

/* Registra uma refeição específica, com quantidades efetivamente consumidas.
 * A chave única (usuario_id,data_consumo,plano_item_id) impede repetições
 * mesmo com cliques simultâneos. Nenhum registro da dieta é alterado. */
router.post('/diario/:usuarioId/registrar-refeicao',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);
 await user(uid);
 const data=day(req.body?.data),ref=meal(req.body?.refeicao);
 const recebidos=req.body?.itens;
 if(!Array.isArray(recebidos)||!recebidos.length||recebidos.length>60)
  throw bad('Selecione de 1 a 60 alimentos da refeição.');
 const vistos=new Set();
 const itens=recebidos.map(i=>{
  const pid=requiredId(i?.plano_item_id),q=grams(i?.quantidade_g);
  if(vistos.has(pid))throw bad('A refeição contém um alimento planejado duplicado.');
  vistos.add(pid);
  return {pid,q};
 });
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const plano=await activePlan(uid,db);
  if(!plano)throw bad('Não existe uma dieta programada ativa.');
  const {rows}=await db.query(
   `SELECT i.id,i.alimento_id,i.composicao_100g,a.nome AS alimento_nome,
    a.kcal_100g,a.proteinas_g_100g,a.carboidratos_g_100g,
    a.gorduras_g_100g,a.fibras_g_100g,a.micronutrientes_100g
    FROM public.avn_dieta_itens i
    JOIN public.avn_alimentos a ON a.id=i.alimento_id
    JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.ativo
    WHERE i.plano_id=$1 AND i.dia_semana=(SELECT MIN(dia_semana) FROM public.avn_dieta_itens WHERE plano_id=$1) AND i.refeicao=$2
      AND a.ativo AND (a.usuario_id IS NULL OR a.usuario_id=$3)
    FOR SHARE OF i,a`,[plano.id,ref,uid]);
  const permitidos=new Map(rows.map(row=>[String(row.id),row]));
  if(itens.some(i=>!permitidos.has(i.pid)))
   throw bad('Um dos alimentos não pertence à refeição planejada para esta data. Atualize a página.');
  let inseridos=0;
  for(const item of itens){
   const f=permitidos.get(item.pid);
   const result=await db.query(
    `INSERT INTO public.avn_diario_alimentar
      (usuario_id,data_consumo,refeicao,alimento_id,alimento_nome,quantidade_g,composicao_100g,plano_item_id)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
      ON CONFLICT DO NOTHING RETURNING id`,
    [uid,data,ref,f.alimento_id,f.alimento_nome,item.q,JSON.stringify(f.composicao_100g||nutritionOf(f)),item.pid]);
   inseridos+=result.rowCount;
  }
  await db.query('COMMIT');
  res.set('Cache-Control','no-store').json({
   ok:true,data,refeicao:ref,solicitados:itens.length,
   inseridos,ja_registrados:itens.length-inseridos
  });
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}
 finally{db.release();}
}));


/* Copia a refeição real para qualquer dia/refeição de destino, preservando os nutrientes. */
router.post('/diario/:usuarioId/repetir-refeicao',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);
 const origem=day(req.body?.data_origem),destino=day(req.body?.data_destino);
 const refeicao=meal(req.body?.refeicao),refeicaoDestino=meal(req.body?.refeicao_destino||req.body?.refeicao),modo=req.body?.modo;
 if(origem===destino&&refeicao===refeicaoDestino)throw bad('Escolha outra data ou outra refeição de destino.');
 if(!['acrescentar','substituir'].includes(modo))throw bad('Escolha acrescentar ou substituir.');
 const db=await pool.connect();try{
  await db.query('BEGIN');
  // Bloqueio por usuário e data impede concorrência entre duas operações de cópia.
  await db.query('SELECT pg_advisory_xact_lock($1::int,$2::int)',[Number(uid)%2147483647,Number(destino.replace(/-/g,''))]);
  const origemItens=await db.query('SELECT * FROM public.avn_diario_alimentar WHERE usuario_id=$1 AND data_consumo=$2 AND refeicao=$3 ORDER BY id',[uid,origem,refeicao]);
  if(!origemItens.rowCount)throw bad('Nenhum alimento encontrado nessa refeição na data de origem.');
  if(modo==='substituir')await db.query('DELETE FROM public.avn_diario_alimentar WHERE usuario_id=$1 AND data_consumo=$2 AND refeicao=$3',[uid,destino,refeicaoDestino]);
  let inseridos=0;
  for(const item of origemItens.rows){
   await db.query(`INSERT INTO public.avn_diario_alimentar(usuario_id,data_consumo,refeicao,alimento_id,alimento_nome,quantidade_g,composicao_100g,plano_item_id,receita_versao_id)
   VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,NULL,$8)`,[uid,destino,refeicaoDestino,item.alimento_id,item.alimento_nome,item.quantidade_g,JSON.stringify(item.composicao_100g),item.receita_versao_id]);
   inseridos++;
  }
  await db.query('COMMIT');res.json({ok:true,inseridos});
 }catch(e){await db.query('ROLLBACK').catch(()=>{});throw e;}finally{db.release();}
}));

router.post('/diario/:usuarioId/copiar-dieta',wrap(async(req,res)=>{
 const uid=requiredId(req.params.usuarioId);await user(uid);const data=day(req.body?.data);const p=await activePlan(uid);
 if(!p)return res.json({ok:true,inseridos:0,mensagem:'Nenhuma dieta programada.'});
 // INSERT atômico, snapshot da composição; conflito por item/data impede cópia duplicada.
 const r=await pool.query(`INSERT INTO public.avn_diario_alimentar(usuario_id,data_consumo,refeicao,alimento_id,alimento_nome,quantidade_g,composicao_100g,plano_item_id)
 SELECT $1,$2,i.refeicao,a.id,a.nome,i.quantidade_g,
 COALESCE(i.composicao_100g,jsonb_build_object('kcal',a.kcal_100g,'proteinas_g',a.proteinas_g_100g,'carboidratos_g',a.carboidratos_g_100g,'gorduras_g',a.gorduras_g_100g,'fibras_g',a.fibras_g_100g,'micros',a.micronutrientes_100g)),i.id
 FROM public.avn_dieta_itens i JOIN public.avn_alimentos a ON a.id=i.alimento_id JOIN public.avn_dieta_refeicao_perfis pf ON pf.id=i.perfil_id AND pf.ativo
 WHERE i.plano_id=$3 AND i.dia_semana=(SELECT MIN(dia_semana) FROM public.avn_dieta_itens WHERE plano_id=$3) AND a.ativo AND (a.usuario_id=$1 OR a.usuario_id IS NULL)
 ON CONFLICT DO NOTHING RETURNING id`,[uid,data,p.id]);res.json({ok:true,inseridos:r.rowCount});
}));
module.exports=router;
