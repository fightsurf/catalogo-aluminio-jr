'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {buscarExternos}=require('../src/services/avn/avn-dieta-fontes.service');
const tacoReal=require('../src/services/avn/avn-nutricao-taco.service');

const calcio={codigo:'calcio_mg',unidade:'mg',nome:'Nome privado',meta:1000,atual:800};
const catalogo=[calcio,{codigo:'sodio_mg',unidade:'mg'},{codigo:'vitamina_d_ug',unidade:'µg'}];
const alimentoTaco={id:22,description:'Queijo, parmesão',protein_g:20,carbohydrate_g:4,lipids_g:12,energy_kcal:211,
 dietary_fiber_g:0,calcium_mg:550,sodium_mg:333,iron_mg:5};
const generico=(fdcId=101,description='Cheese, parmesan, hard')=>({
 fdcId,description,dataType:'SR Legacy',foodNutrients:[
  {id:456,nutrientId:1003,value:20,unitName:'G'},
  {nutrientId:1005,value:5,unitName:'g'},
  {nutrientId:1004,value:10,unitName:'G'},
  {nutrientId:1079,value:0,unitName:'G'},
  {nutrientId:1087,value:400,unitName:'MG'},
  {nutrientId:1093,value:100,unitName:'MG'},
  {nutrientId:1114,value:2,unitName:'UG'},
  {nutrientId:1008,value:760,unitName:'kJ'}
 ]});
const taco={search:async()=>({opcoes:[{fdcId:'taco-22',descricao:'Queijo, parmesão'}]}),
 detail:async(id,cat)=>tacoReal.composition(alimentoTaco,cat)};
const usda={genericos:async()=>[generico()]};

test('consulta alimentos de fontes reais por termos fixos, sem dados do usuário, com unidades e energia da dieta',async()=>{
 const termos=[];
 const r=await buscarExternos([calcio],catalogo,{taco,usda:{genericos:async q=>{termos.push(q);return [generico()];}}});
 assert.ok(termos.length<=4);
 assert.ok(termos.includes('cheese parmesan'));
 assert.doesNotMatch(termos.join(' '),/privado|1000|800/);
 assert.deepEqual(r.avisos,[]);
 assert.deepEqual(r.alimentos.map(x=>x.alimento_id),['taco:22','usda:101']);
 const [a,b]=r.alimentos;
 assert.equal(a.kcal_fonte,211);
 assert.equal(a.composicao_100g.kcal,204);
 assert.equal(a.fonte_referencia,'https://brolesi.github.io/taco/foods/22.json');
 assert.deepEqual(a.composicao_100g.micros,{calcio_mg:550,sodio_mg:333});
 assert.equal(b.fonte,'usda_fdc');
 assert.equal(b.fonte_referencia,'https://fdc.nal.usda.gov/food-details/101/nutrients');
 assert.equal(b.kcal_fonte,null);
 assert.equal(b.composicao_100g.kcal,190);
 assert.deepEqual(b.composicao_100g.micros,{calcio_mg:400,sodio_mg:100,vitamina_d_ug:2});
});

test('não chama fornecedores por dado parcial, desconhecido, meta cumprida ou teto',async()=>{
 let n=0;
 const buscar=async()=>{n++;return [];};
 const r=await buscarExternos([{...calcio,atual:null},{...calcio,atual:1001},{...calcio,faltantes:1},{...calcio,limite:true}],catalogo,
  {taco:{search:buscar},usda:{genericos:buscar}});
 assert.equal(n,0);
 assert.deepEqual(r,{alimentos:[],avisos:[]});
});

test('não presume dados nutricionais ou equivalência entre unidades diferentes',async()=>{
 const r=await buscarExternos([calcio],[{...calcio,unidade:'µg'}],{taco,usda});
 assert.deepEqual(r.alimentos,[]);
 const invalido=generico();invalido.foodNutrients.shift();
 const vazio=await buscarExternos([calcio],catalogo,{usda:{genericos:async()=>[
  invalido,{...generico(9),dataType:'Branded'},generico(8,'Other food'),generico(10,'Cheese, parmesan, infant formula')]},
  taco:{...taco,detail:async(id,c)=>tacoReal.composition({...alimentoTaco,lipids_g:null},c)}});
 assert.deepEqual(vazio.alimentos,[]);
});

test('exclui carnes cruas e produtos impróprios, e mantém a fonte que respondeu',async()=>{
 const vitD={codigo:'vitamina_d_ug',unidade:'µg',atual:1,meta:15};
 const r=await buscarExternos([vitD],catalogo,{taco,usda:{genericos:async()=>[
  generico(200,'Fish, salmon, raw'),generico(201,'Fish, salmon, cooked'),generico(202,'Salmon supplement')
 ]}});
 assert.deepEqual(r.alimentos.map(x=>x.alimento_id),['usda:201']);
 const falha=await buscarExternos([calcio],catalogo,{taco:{search:async()=>{throw Error('falha privada');}},usda});
 assert.deepEqual(falha.alimentos.map(x=>x.alimento_id),['usda:101']);
 assert.match(falha.avisos.join(' '),/TACO/);
 assert.doesNotMatch(falha.avisos.join(' '),/privada/);
 const lento=await buscarExternos([calcio],catalogo,{taco,usda:{genericos:()=>new Promise(()=>{})},tempoMs:15});
 assert.deepEqual(lento.alimentos.map(x=>x.alimento_id),['taco:22']);
 assert.match(lento.avisos.join(' '),/Tempo/);
});

test('reutiliza buscas simultâneas da USDA sem enviar preferências para tradução',async t=>{
 const chamadas=[];
 t.mock.method(global,'fetch',async url=>{
  const u=new URL(url);
  chamadas.push([u.hostname,u.pathname,u.searchParams.get('query')]);
  return {ok:true,json:async()=>({foods:[generico()]})};
 });
 const semTaco={search:async()=>({opcoes:[]})};
 await Promise.all([buscarExternos([calcio],catalogo,{taco:semTaco}),buscarExternos([calcio],catalogo,{taco:semTaco})]);
 await buscarExternos([calcio],catalogo,{taco:semTaco});
 assert.equal(chamadas.length,4);
 assert.ok(chamadas.every(([host,path])=>host==='api.nal.usda.gov'&&path==='/fdc/v1/foods/search'));
});
