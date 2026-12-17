'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const load = (file, dependencies) => {
  const module = { exports: {} };
  vm.runInNewContext(read(file), { module, require: () => dependencies, console });
  return module.exports;
};
const dados = { nome: 'Fornecedor', contato_principal: 'Principal', telefone: '123', cidade_id: 1 };
const response = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(data) { this.data = data; return this; } });

test('API aceita contato secundário opcional, limpa explicitamente e rejeita tipos inválidos', async () => {
  let recebido;
  const service = { criar: async d => (recebido = d), atualizar: async (id,d) => (recebido = d) };
  const ctrl = load('src/controllers/fornecedor/fornecedor.controller.js', service);
  let res = response();
  await ctrl.criar({body:dados},res);
  assert.equal(res.statusCode,201);
  assert.equal(recebido.contato_secundario,undefined);
  res = response();
  await ctrl.criar({body:{...dados,contato_secundario:'  Comercial ',telefone_secundario:'  456 '}},res);
  assert.equal(recebido.contato_secundario,'Comercial');
  assert.equal(recebido.telefone_secundario,'456');
  await ctrl.atualizar({params:{id:1},body:{...dados,contato_secundario:'  ',telefone_secundario:null}},response());
  assert.equal(recebido.contato_secundario,null);
  assert.equal(recebido.telefone_secundario,null);
  res = response();
  await ctrl.criar({body:{...dados,telefone_secundario:123}},res);
  assert.equal(res.statusCode,400);
});
test('persistência inclui os dois campos e preserva informações omitidas por clientes antigos', async () => {
  const queries=[];
  const pool={query:async(sql,params)=>{queries.push([sql,Array.from(params||[])]);return {rows:[{id:1}]};}};
  const service=load('src/services/fornecedor/fornecedor.service.js',pool);
  await service.criar(dados);
  assert.deepEqual(queries.at(-1)[1],['Fornecedor','Principal','123',1,null,null]);
  await service.atualizar(1,dados);
  assert.deepEqual(queries.at(-1)[1],['Fornecedor','Principal','123',1,false,null,false,null,1]);
  assert.match(queries.at(-1)[0],/ELSE contato_secundario END/);
  await service.atualizar(1,{...dados,contato_secundario:'Secundário',telefone_secundario:null});
  assert.deepEqual(queries.at(-1)[1],['Fornecedor','Principal','123',1,true,'Secundário',true,null,1]);
  await service.buscarPorId(1);
  assert.match(queries.at(-1)[0],/f\.contato_secundario,\s+f\.telefone_secundario/);
  await service.listar('');
  assert.match(queries.at(-1)[0],/f\.contato_secundario,\s+f\.telefone_secundario/);
});
test('migração automática, SQL manual e formulário mantêm os campos opcionais',()=>{
 const html=read('views/fornecedor/admin-fornecedor.html');
 assert.match(html,/id="nome"[^>]*>\s*<div class="cidade-wrapper">\s*<input[^>]*id="cidadeBusca"/);
 for(const id of ['contatoSecundario','telefoneSecundario']){
  const input=html.match(new RegExp('<input[^>]*id="'+id+'"[^>]*>'))[0];
  assert.doesNotMatch(input,/required/);
  assert.ok(html.includes("getElementById('"+id+"').value = ''"));
 }
 for(const file of ['src/services/fornecedor/migracaoSchema.service.js','db/sql/20261217_fornecedores_contato_secundario.sql']){
  assert.match(read(file),/ADD COLUMN IF NOT EXISTS contato_secundario TEXT/);
  assert.match(read(file),/ADD COLUMN IF NOT EXISTS telefone_secundario TEXT/);
 }
});
