'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../public/js/avn-nutricao.js'),'utf8');
function harness(value='1'){
 const requests=[];
 const ctx={document:{body:{dataset:{nutricaoPagina:'dieta'}}},window:{},console,
  fetch:(url,options)=>new Promise(resolve=>requests.push({url,options,respond:(data,ok=true)=>resolve({ok,redirected:false,json:async()=>data})}))};
 vm.createContext(ctx);
 assert.match(source,/\ninit\(\);\s*\}\)\(\);\s*$/);
 vm.runInContext(source.replace(/\ninit\(\);(?=\s*\}\)\(\);\s*$)/,'\nwindow.testPeso=configurarPesoReceitaDieta;'),ctx);
 const state=ctx.window.AVNNutricaoInterno.state;
 Object.assign(state,{usuarioId:'7',alimentos:[{id:1,tipo:'receita'},{id:2,tipo:'alimento'},{id:3,tipo:'receita'}]});
 const node=(props={})=>{const listeners={};return {...props,addEventListener:(event,fn)=>listeners[event]=fn,emit:event=>listeners[event]?.()};};
 const form={isConnected:true},seletor=node({value}),campo=node({value:'100',min:'0.1',max:'10000'}),botao=node(),status=node();
 let ativo=true;
 ctx.window.testPeso(form,seletor,campo,botao,status,()=>ativo);
 return {requests,state,form,seletor,campo,botao,status,fechar:()=>{ativo=false;}};
}
test('inclusão e edição da dieta apresentam o atalho apenas para receitas',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../views/avn/nutricao-dieta.html'),'utf8');
 assert.match(html,/id="dietaGramas"[^>]*step="any"/);
 assert.match(html,/<button type="button"[^>]*id="dietaPesoReceita"[^>]*>Peso cadastrado<\/button>/);
 assert.match(source,/function abrirEdicaoDieta[\s\S]*?data-peso-receita-dieta[\s\S]*?configurarPesoReceitaDieta\(form,form.elements.alimento_id,form.elements.quantidade_g/);
 assert.match(source,/configurarPesoReceitaInclusaoDieta\(\);/);
 const h=harness('2');assert.equal(h.botao.hidden,true);
 h.seletor.value='1';h.seletor.emit('change');assert.equal(h.botao.hidden,false);
 h.seletor.value='';h.seletor.emit('change');assert.equal(h.botao.hidden,true);
});
test('usa rendimento final da receita e preserva precisão, sem gravar consumo',async()=>{
 const h=harness();const p=h.botao.emit('click');
 assert.equal(h.botao.disabled,true);
 assert.equal(h.requests[0].url,'/avn/sistema/api/nutricao/receitas?usuarioId=7');
 assert.equal(h.requests[0].options.method,undefined);
 h.requests[0].respond([{alimento_id:3,rendimento_g:200},{alimento_id:1,rendimento_g:'612.345'}]);
 await p;assert.equal(h.campo.value,'612.345');assert.equal(h.botao.disabled,false);assert.equal(h.status.hidden,true);assert.equal(h.requests.length,1);
});
test('peso ausente ou inválido mantém a quantidade e exibe erro',async()=>{
 for(const rendimento_g of [null,0,10001,'inválido']){
  const h=harness();const p=h.botao.emit('click');h.requests[0].respond([{alimento_id:1,rendimento_g}]);await p;
  assert.equal(h.campo.value,'100');assert.match(h.status.textContent,/indisponível/);assert.equal(h.botao.disabled,false);
 }
});
test('edição manual, troca de alimento, saída e troca de usuário invalidam consulta pendente',async()=>{
 for(const alterar of [
  h=>{h.campo.value='87';h.campo.emit('input');},
  h=>{h.seletor.value='3';h.seletor.emit('change');},
  h=>{h.form.isConnected=false;},
  h=>h.fechar(),
  h=>{h.state.usuarioId='8';}
 ]){
  const h=harness();const p=h.botao.emit('click');alterar(h);
  h.requests[0].respond([{alimento_id:1,rendimento_g:500}]);await p;assert.notEqual(h.campo.value,'500');
 }
});
