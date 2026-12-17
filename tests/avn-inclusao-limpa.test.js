'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const source=read('public/js/avn-nutricao.js');
function ambiente(){
 const nodes=new Map(),ev=[];
 const node=id=>{
  if(!nodes.has(id))nodes.set(id,{value:'',dataset:{},style:{},parentElement:{style:{}},closest:()=>node('campo-refeicao'),
   appendChild:()=>{},replaceChildren:()=>{},showModal(){this.open=true;},dispatchEvent(e){ev.push([id,e.type]);},focus(){this.focou=true;}});
  return nodes.get(id);
 };
 const ctx={document:{body:{dataset:{nutricaoPagina:'dieta'}},getElementById:node},window:{},console,Event:class{constructor(type){this.type=type;}}};
 vm.createContext(ctx);
 vm.runInContext(source.replace(/\ninit\(\);(?=\s*\}\)\(\);\s*$)/,'\nwindow.teste={limparCamposInclusaoAlimento,abrirModalAdicionarNaRefeicao,buscasAlimento,state};'),ctx);
 const t=ctx.window.teste;t.state.usuarioId='1';
 return {node,t,ev};
}
test('dieta: cada abertura limpa seleção e quantidade e conserva a refeição clicada',()=>{
 const {node,t}=ambiente();
 for(const refeicao of ['cafe','almoco','jantar']){
  node('dietaAlimento').value='99';node('dietaGramas').value='250';
  t.abrirModalAdicionarNaRefeicao(refeicao);
  assert.equal(node('dietaAlimento').value,'');
  assert.equal(node('dietaGramas').value,'');
  assert.equal(node('dietaRefeicao').value,refeicao);
 }
});
test('busca incremental é limpa com foco; consulta antiga e quantidade não são reaproveitadas',()=>{
 const {node,t}=ambiente();
 for(const [id,gramas,refeicao] of [['diarioAlimento','diarioGramas','diarioRefeicao'],['dietaAlimento','dietaGramas','dietaRefeicao']]){
  node(id).value='55';node(gramas).value='100';node(refeicao).value='cafe';
  let chamadas=0;
  t.buscasAlimento.set(id,{limpar:focar=>{assert.equal(focar,true);chamadas++;node(id).value='';}});
  t.limparCamposInclusaoAlimento(id,gramas);
  assert.equal(chamadas,1);assert.equal(node(id).value,'');assert.equal(node(gramas).value,'');assert.equal(node(refeicao).value,'cafe');
 }
});
test('atalhos de abertura geral e por refeição reaproveitam a limpeza sem tocar no modal de edição',()=>{
 assert.match(source,/abrirModalDiario'\)\.onclick=\(\)=>\{[^}]*limparCamposInclusaoAlimento\('diarioAlimento','diarioGramas'\)/);
 assert.match(source,/abrirModalDieta'\)\.onclick=\(\)=>\{[^}]*limparCamposInclusaoAlimento\('dietaAlimento','dietaGramas'\)/);
 const perfis=read('public/js/avn-nutricao-perfis-diario.js');
 assert.match(perfis,/diarioRefeicao'\)\.value=add\.dataset\.diarioAdicionar;\$\('abrirModalDiario'\)\.click\(\)/);
 for(const [pagina,id] of [['diario','diarioGramas'],['dieta','dietaGramas']]){
  const input=read('views/avn/nutricao-'+pagina+'.html').match(new RegExp('<input[^>]*id="'+id+'"[^>]*>'))[0];
  assert.doesNotMatch(input,/value="100"/);
 }
});
