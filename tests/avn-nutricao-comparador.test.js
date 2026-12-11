'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const mod=require('../public/js/avn-nutricao-comparador.js');
const root=path.resolve(__dirname,'..');

test('planilha alinha 5 macros e todos os micronutrientes do catálogo na mesma ordem',()=>{
 const macros=[['kcal','Energia','kcal'],['proteinas_g','Proteínas','g'],['carboidratos_g','Carboidratos','g'],['gorduras_g','Gorduras','g'],['fibras_g','Fibras','g']];
 const micros=[['vitamina_c_mg','Vitamina C','mg','Vitaminas'],['ferro_mg','Ferro','mg','Minerais'],['colesterol_mg','Colesterol','mg','Outros']];
 const rows=mod.linhas(macros,micros);
 assert.deepEqual(rows.map(x=>x.grupo||x.codigo),['Macronutrientes','kcal','proteinas_g','carboidratos_g','gorduras_g','fibras_g','Vitaminas','vitamina_c_mg','Minerais','ferro_mg','Outros componentes','colesterol_mg']);
 assert.equal(rows.filter(x=>x.codigo).length,macros.length+micros.length);
});
test('desconhecido não vira zero e zero verdadeiro permanece zero',()=>{
 assert.deepEqual(mod.celula(null,'mg'),{texto:'—',desconhecido:true});
 assert.deepEqual(mod.celula(undefined,'g'),{texto:'—',desconhecido:true});
 assert.deepEqual(mod.celula('', 'µg'),{texto:'—',desconhecido:true});
 assert.deepEqual(mod.celula(0,'mg'),{texto:'0 mg',desconhecido:false});
 assert.deepEqual(mod.celula(0.75,'g'),{texto:'0,75 g',desconhecido:false});
});
test('HTML de suplementos preserva três pesquisas e tabela comparativa',()=>{
 const html=fs.readFileSync(path.join(root,'views/avn/nutricao-suplementos.html'),'utf8');
 for(const source of ['TACO','USDA','IA'])for(const prefix of ['usar','selecao'])assert.ok(html.includes('id="'+prefix+source+'"'));
 for(const id of ['resultadosTACO','resultadosUSDA','carregarIA','nutrientesComparacao'])assert.ok(html.includes('id="'+id+'"'));
 assert.equal((html.match(/id="nutrientesComparacao"/g)||[]).length,1);
 assert.ok(!html.includes('id="fonteIA"'), 'não há mais seletor de fonte única');
});
test('JS faz TACO e USDA em paralelo e a IA somente sob demanda',()=>{
 const js=fs.readFileSync(path.join(root,'public/js/avn-nutricao-comparador.js'),'utf8');
 assert.ok(js.includes("Promise.all([pesquisarFonte('taco',termo,r),pesquisarFonte('usda',termo,r)])"));
 assert.ok(js.includes("addEventListener('click',carregarIA)"));
 assert.ok(js.includes("source==='taco'?'/consulta-ia/taco/'"));
 assert.ok(js.includes('aplicar(d,{taco:'));
});

function formularioDeImportacaoParaTeste(){
 const vm=require('node:vm');
 const source=fs.readFileSync(path.join(root,'public/js/avn-nutricao.js'),'utf8');
 // Evita rede e DOM completo: executa as funcoes reais, sem iniciar a pagina.
 const modified=source.replace(/\ninit\(\);\s*\}\)\(\);\s*$/, '\nwindow.__testeImportacao={configurarIA,fillFood,state};\n})();\n');
 assert.notEqual(modified,source,'nao foi possivel isolar as funcoes de teste');
 const nodes=new Map();
 const field=id=>{
  if(!nodes.has(id))nodes.set(id,{value:'',textContent:'',hidden:false,reset(){},scrollIntoView(){},addEventListener(type,fn){this['on'+type]=fn;}});
  return nodes.get(id);
 };
 let aplicar;
 const context={
  document:{body:{dataset:{nutricaoPagina:'alimentos'}},getElementById:field},
  window:{AVNComparadorAlimentos:{iniciar(options){aplicar=options.aplicar;}}},
  setTimeout(){return 1;},clearTimeout(){}
 };
 vm.runInNewContext(modified,context,{filename:'avn-nutricao.js'});
 const {configurarIA,fillFood}=context.window.__testeImportacao;
 configurarIA();
 assert.equal(typeof aplicar,'function');
 return {field,fillFood,aplicar,source};
}

test('importacao da IA preserva ID de alimento em edicao, evitando POST duplicado',()=>{
 const {field,fillFood,aplicar,source}=formularioDeImportacaoParaTeste();
 fillFood({id:42,nome:'Aveia em flocos',marca:'Marca atual',preparo:'cru',
  porcao_nome:'2 colheres',porcao_gramas:30,kcal_100g:390,
  proteinas_g_100g:15,carboidratos_g_100g:65,gorduras_g_100g:7,fibras_g_100g:9});
 aplicar({nome:'Aveia (fonte IA)',marca:'Marca IA',preparo:'outro',
  macros:{kcal:385,proteinas_g:14,carboidratos_g:61,gorduras_g:8,fibras_g:9},
  micros:{},fontes:[{url:'https://example.org/aveia'}]},'ia_pesquisa');
 assert.equal(field('alimentoId').value,42,'a importacao nao pode apagar o ID original');
 assert.equal(field('tituloAlimento').textContent,'Editar alimento');
 assert.equal(field('alimentoNome').value,'Aveia em flocos');
 assert.equal(field('alimentoMarca').value,'Marca atual');
 assert.equal(field('alimentoPreparo').value,'cru');
 assert.equal(field('porcaoNome').value,'2 colheres');
 assert.equal(field('porcaoGramas').value,30);
 assert.equal(field('alim_kcal').value,390);
 assert.equal(field('alim_proteinas_g').value,15);
 assert.equal(field('alim_carboidratos_g').value,65);
 assert.equal(field('alim_gorduras_g').value,7);
 assert.match(field('divergenciasIALista').innerHTML,/Gorduras/);
 field('divergenciasIALista').onclick({target:{closest:()=>({dataset:{iaUsar:'alim_gorduras_g'}})}});
 assert.equal(field('alim_gorduras_g').value,8);
 // O envio do formulario deve atualizar /alimentos/42 via PUT.
 assert.ok(source.includes("id?'PUT':'POST'"));
});

test('importacao da IA em novo alimento continua sem ID e preenche o nome',()=>{
 const {field,fillFood,aplicar}=formularioDeImportacaoParaTeste();
 fillFood(null);
 field('alimentoNome').value='Alimento novo';field('alimentoMarca').value='Exemplo';field('alimentoPreparo').value='cozido';
 aplicar({nome:'Alimento novo',marca:'Exemplo',preparo:'cozido',
  macros:{kcal:120,proteinas_g:5,carboidratos_g:20,gorduras_g:1,fibras_g:2},
  micros:{}},'ia_pesquisa');
 assert.equal(field('alimentoId').value,'');
 assert.equal(field('tituloAlimento').textContent,'Novo alimento');
 assert.equal(field('alimentoNome').value,'Alimento novo');
 assert.equal(field('alimentoMarca').value,'Exemplo');
 assert.equal(field('alim_kcal').value,120);
});

test('alimentos usam consulta direta sem os três painéis',()=>{
 const html=fs.readFileSync(path.join(root,'views/avn/nutricao-alimentos.html'),'utf8');
 assert.ok(html.includes('data-consulta-direta="true"'));
 for(const id of ['resultadosTACO','resultadosUSDA','carregarIA','usarIA','nutrientesComparacao'])assert.ok(!html.includes('id="'+id+'"'));
});
function consultaDiretaMock(send){
 const nodes=new Map(),calls=[];
 const field=id=>{
  if(!nodes.has(id))nodes.set(id,{value:'',hidden:false,disabled:false,open:false,handlers:{},dataset:{},addEventListener(k,fn){this.handlers[k]=fn;},showModal(){this.open=true;},close(){this.open=false;},focus(){}});
  return nodes.get(id);
 };
 field('modalConsultaIA').dataset.consultaDireta='true';
 field('alimentoNome').value='Uva-passa';
 const old=global.document;global.document={getElementById:field};
 try{mod.iniciar({send,aplicar:(...args)=>calls.push(args)});}finally{global.document=old;}
 return {field,calls};
}
test('IA inicia automaticamente, aplica zero e fecha sem selecionar fonte',async()=>{
 const requests=[];
 const data={macros:{kcal:299},micros:{retinol_ug:0}};
 const {field,calls}=consultaDiretaMock(async(...args)=>{requests.push(args);return data;});
 await field('consultarIA').handlers.click();
 assert.deepEqual(requests,[['/consulta-ia/gerar-json','POST',{nome:'Uva-passa',marca:'',preparo:''}]]);
 assert.deepEqual(calls,[[data,'ia_pesquisa']]);
 assert.equal(field('modalConsultaIA').open,false);
});
test('consulta cancelada ignora resposta tardia',async()=>{
 let resolve;const {field,calls}=consultaDiretaMock(()=>new Promise(r=>{resolve=r;}));
 const request=field('consultarIA').handlers.click();
 field('cancelarIA').handlers.click();
 resolve({macros:{},micros:{}});await request;
 assert.equal(calls.length,0);
});
test('erro de IA fica no modal e oferece nova tentativa',async()=>{
 const {field,calls}=consultaDiretaMock(async()=>{throw Error('falhou');});
 await field('consultarIA').handlers.click();
 assert.equal(field('modalConsultaIA').open,true);
 assert.match(field('statusIA').textContent,/falhou/);
 assert.equal(field('pesquisarIA').hidden,false);
 assert.equal(calls.length,0);
});

test('tolerância configurável preserva valores manuais, inclusive zero, e não converte nulo em zero',()=>{
 const {field,fillFood,aplicar}=formularioDeImportacaoParaTeste();
 fillFood(null);field('alimentoNome').value='Farinha de aveia';field('alim_kcal').value=100;field('alim_proteinas_g').value=0;field('alim_fibras_g').value=20;
 aplicar({macros:{kcal:110,proteinas_g:2,carboidratos_g:null,gorduras_g:0,fibras_g:25},micros:{}},'ia_pesquisa');
 assert.equal(field('alim_kcal').value,100);assert.equal(field('alim_proteinas_g').value,0);assert.equal(field('alim_carboidratos_g').value,'');assert.equal(field('alim_gorduras_g').value,0);
 assert.doesNotMatch(field('divergenciasIALista').innerHTML,/data-ia-usar="alim_kcal"/);
 assert.match(field('divergenciasIALista').innerHTML,/data-ia-usar="alim_proteinas_g"/);assert.match(field('divergenciasIALista').innerHTML,/data-ia-usar="alim_fibras_g"/);
 field('toleranciaIA').value='30';field('formAlimento').oninput({target:{id:'toleranciaIA'}});
 assert.doesNotMatch(field('divergenciasIALista').innerHTML,/data-ia-usar="alim_fibras_g"/);
 field('divergenciasIALista').onclick({target:{closest:()=>({dataset:{iaManter:'alim_proteinas_g'}})}});assert.equal(field('alim_proteinas_g').value,0);
});
