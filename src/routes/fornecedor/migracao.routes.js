const express = require('express');
const pool = require('../../../db/connection');
const terminal = require('../../services/admin/sql-terminal.service');
const router = express.Router();
const valid = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const filtro = "f.tipofavorecido = 2 AND (f.desativado = 'N' OR EXISTS (SELECT 1 FROM george_cheques_encaminha gce WHERE gce.favorecido = f.favorecido))";
async function schema() {
  await pool.query('ALTER TABLE public.fornecedores ADD COLUMN IF NOT EXISTS referencia_firebird INTEGER; ALTER TABLE public.fornecedores ALTER COLUMN cidade_id DROP NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS fornecedores_referencia_firebird_uidx ON public.fornecedores(referencia_firebird)');
}
async function legacy(sql) {
  const r = await terminal.executarConsulta(sql);
  if (!Array.isArray(r?.linhas) || r.truncado || Number(r.quantidade_linhas || 0) > r.linhas.length) throw Error('Consulta legada incompleta');
  return r.linhas.map(row => { const x = Object.fromEntries(Object.entries(row).map(([k,v])=>[k.toLowerCase(),v])); return {codigo:Number(x.codigo),nome:String(x.nome ?? '').trim(), ativo:String(x.desativado ?? '').trim() === 'N'}; });
}
router.get('/', async (req,res)=>{
  try {
    const cursor=Number(req.query.apos ?? 0);
    if (cursor!==0 && !valid(cursor)) return res.status(400).json({erro:'Cursor inválido'});
    await schema();
    const dados=await legacy('SELECT FIRST 101 f.favorecido AS codigo, f.nome, f.desativado FROM favorecidos f WHERE '+filtro+' AND f.favorecido > '+cursor+' ORDER BY f.favorecido');
    if(dados.some((x,i)=>!valid(x.codigo)||x.codigo<=cursor||(i&&x.codigo<=dados[i-1].codigo))) throw Error('Códigos inválidos');
    const {rows}=await pool.query('SELECT id,nome,referencia_firebird FROM public.fornecedores ORDER BY nome,id');
    res.json({legado:dados.slice(0,100),fornecedores:rows,proximo:dados.length>100?dados[99].codigo:null});
  } catch(e){console.error(e);res.status(502).json({erro:'Não foi possível consultar os bancos.'});}
});
router.post('/',async(req,res)=>{
  const codigo=Number(req.body?.codigo), id=req.body?.id==null?null:Number(req.body.id);
  if(!valid(codigo)||(id!==null&&!valid(id))) return res.status(400).json({erro:'Código inválido'});
  try {
    await schema();
    const dados=await legacy('SELECT f.favorecido AS codigo,f.nome,f.desativado FROM favorecidos f WHERE '+filtro+' AND f.favorecido = '+codigo);
    if(dados.length!==1||dados[0].codigo!==codigo||!dados[0].nome) return res.status(409).json({erro:'Fornecedor legado inválido'});
    const nome=dados[0].nome;
    const r=id===null?await pool.query('INSERT INTO public.fornecedores(nome,referencia_firebird) VALUES ($1,$2) ON CONFLICT (referencia_firebird) DO NOTHING RETURNING id',[nome,codigo]):await pool.query('UPDATE public.fornecedores SET referencia_firebird=$1 WHERE id=$2 AND (referencia_firebird IS NULL OR referencia_firebird=$1) RETURNING id',[codigo,id]);
    if(!r.rowCount) return res.status(409).json({erro:'Já importado ou vínculo indisponível'});
    res.json({id:r.rows[0].id});
  } catch(e){console.error(e);res.status(e.code==='23505'?409:502).json({erro:'Não foi possível gravar. Confira vínculos e restrições.'});}
});
module.exports=router;
