'use strict';
const service=require('../../services/funcionario/funcionario.service');
function erro(res,error){
 const status=error.status || (/obrigat|inválid|invalido|máximo|maximo/i.test(String(error?.message||''))?400:500);
 return res.status(status).json({error:status>=500?'Não foi possível concluir a operação no PostgreSQL.':error.message,code:error.code||null});
}
async function listar(req,res){
 try{res.set('X-Funcionarios-Escrita',service.habilitado()?'1':'0');return res.json(await service.listar(req.query.nome,req.query.ativo));}
 catch(e){return erro(res,e);}
}
async function buscarPorId(req,res){
 try{return res.json(await service.buscarPorId(req.params.id));}catch(e){return erro(res,e);}
}
async function criar(req,res){
 try{const value=await service.criar(req.body||{});return res.status(value.reutilizada?200:201).json(value);}
 catch(e){return erro(res,e);}
}
async function atualizar(req,res){
 try{return res.json(await service.atualizar(req.params.id,req.body||{}));}catch(e){return erro(res,e);}
}
async function alterarStatus(req,res){
 try{return res.json(await service.alterarStatus(req.params.id,req.body||{}));}catch(e){return erro(res,e);}
}
async function remover(req,res){
 try{return res.json(await service.remover(req.params.id));}catch(e){return erro(res,e);}
}
module.exports={listar,buscarPorId,criar,atualizar,alterarStatus,remover};
