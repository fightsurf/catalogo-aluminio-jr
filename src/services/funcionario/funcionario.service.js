'use strict';
const leitura=require('../legado/postgres-leitura/funcionarios.service');
const escrita=require('./funcionario-escrita.service');
async function listar(nome,ativo){return leitura.listar({nome,ativo,incluirVersao:true});}
async function buscarPorId(id){
 const result=await leitura.buscarPorId(id,true);
 if(!result)throw Object.assign(new Error('Funcionário não encontrado.'),{status:404});
 return result;
}
module.exports={listar,buscarPorId,criar:escrita.criar,atualizar:escrita.atualizar,alterarStatus:escrita.alterarStatus,remover:escrita.remover,habilitado:escrita.habilitado};
