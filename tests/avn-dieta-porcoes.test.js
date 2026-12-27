'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {otimizarPorcoes,totais}=require('../src/services/avn/avn-dieta-porcoes.service');

function item(id,quantidade_g,[kcal,proteinas_g,carboidratos_g,gorduras_g,fibras_g],tipo='alimento'){
 return {refeicao:'almoco',alimento_id:String(id),nome:'Item '+id,tipo,quantidade_g,
  composicao_100g:{kcal,proteinas_g,carboidratos_g,gorduras_g,fibras_g}};
}

test('soma por peso sem arredondar e identifica dados ausentes por nutriente',()=>{
 const itens=[item(1,25.5,[150,12,0,2,null]),item(2,50,[100,8,16,0,5],'receita')];
 const {proteinas_g,...resto}=totais(itens);
 assert.ok(Math.abs(proteinas_g-7.06)<1e-10);
 assert.deepEqual(resto,{kcal:88.25,carboidratos_g:8,gorduras_g:0.51,fibras_g:null});
});

test('aproxima as cinco metas sem trocar alimentos, decompor receitas ou ajustar suplementos',()=>{
 const itens=[
  item(1,220,[125,2,28,0.2,0.5]),item(2,120,[155,31,0,3.5,0]),
  item(3,125,[85,5,14,1,8],'receita'),item(4,15,[899,0,0,100,0]),
  item(5,26.5,[386,78,6,6,0],'suplemento')
 ];
 const original=structuredClone(itens);
 const metas={kcal:796.19,proteinas_g:85.37,carboidratos_g:68.79,gorduras_g:19.64,fibras_g:15.15};
 const resultado=otimizarPorcoes(itens,metas);
 const total=totais(resultado);
 for(const [chave,meta] of Object.entries(metas))assert.ok(Math.abs(total[chave]/meta-1)<0.01,chave);
 assert.deepEqual(itens,original);
 assert.deepEqual(resultado.map((r,i)=>({...r,quantidade_g:itens[i].quantidade_g})),itens);
 assert.deepEqual(resultado[4],itens[4]);
 assert.deepEqual(otimizarPorcoes(itens,totais(itens)),itens);
});

test('metas parciais só ajustam nutrientes definidos e distribuem mudanças proporcionais',()=>{
 const itens=[item(1,100,[120,10,10,2,null]),item(2,200,[120,10,10,2,3])];
 const ajustados=otimizarPorcoes(itens,{kcal:450,proteinas_g:0,fibras_g:null});
 assert.deepEqual(ajustados.map(i=>i.quantidade_g),[125,250]);
 assert.equal(totais(ajustados).fibras_g,null);
 assert.deepEqual(otimizarPorcoes(itens,{}),itens);
});

test('limita porções inteiras mesmo com metas inviáveis e itens sem contribuição',()=>{
 const itens=[item(1,1,[10]),item(2,100,[50]),item(3,750,[200]),item(4,34,[0])];
 const altos=otimizarPorcoes(itens,{kcal:10000});
 const baixos=otimizarPorcoes(itens,{kcal:1});
 assert.equal(altos[3].quantidade_g,34);
 assert.equal(baixos[3].quantidade_g,34);
 for(const [i,{quantidade_g:q}] of itens.entries()){
  for(const g of [altos[i].quantidade_g,baixos[i].quantidade_g]){
   assert.ok(Number.isInteger(g)&&g>=1&&g<=800&&g>=0.5*q&&g<=1.6*q);
  }
 }
});

test('prioriza energia em conflito com uma meta de macro',()=>{
 const itens=[item(1,100,[100,25,0,0,0])];
 const [ajustado]=otimizarPorcoes(itens,{kcal:100,proteinas_g:35});
 assert.ok(ajustado.quantidade_g>=100&&ajustado.quantidade_g<120);
});

test('compensa calorias entre duas porções para aproximar a proteína',()=>{
 const itens=[item(1,100,[100,10]),item(2,100,[100,14])];
 const ajustados=otimizarPorcoes(itens,{kcal:200,proteinas_g:26});
 assert.equal(totais(ajustados).kcal,200);
 assert.equal(totais(ajustados).proteinas_g,26);
});

test('combina alternativas em posições diferentes e mantém proposta que já atende à faixa de 3%',()=>{
 const itens=[item(1,100,[100,0,0,0,0]),item(2,100,[100,0,0,0,0])];
 const alternativas=[[item(3,100,[100,20,0,0,0])],[item(4,100,[100,0,0,0,10],'receita')]];
 const metas={kcal:200,proteinas_g:20,fibras_g:10};
 const resultado=otimizarPorcoes(itens,metas,alternativas);
 assert.deepEqual(resultado.map(i=>i.alimento_id),['3','4']);
 assert.equal(totais(resultado).kcal,200);
 const proximo=item(5,100,[100,19.8]);
 const [mantido]=otimizarPorcoes([proximo],{kcal:100,proteinas_g:20},alternativas);
 assert.equal(mantido.alimento_id,'5');
});

test('não duplica alimento na refeição, não muda a refeição nem introduz ou substitui suplemento',()=>{
 const itens=[item(1,100,[100,0]),item(2,100,[100,0]),item(3,12.5,[100,0],'suplemento')];
 const opcao=item(4,100,[100,20]);
 const alternativas=[
  [{...opcao,alimento_id:'2'},{...opcao,refeicao:'jantar'}],
  [{...opcao,tipo:'suplemento'}],[opcao]
 ];
 const metas={kcal:212.5,proteinas_g:20};
 assert.deepEqual(otimizarPorcoes(itens,metas,alternativas),itens);
});

function micro(id,dados){
 const i=item(id,100,[100,10,0,0,0]);
 i.composicao_100g.micros=dados;
 return i;
}

test('prioriza cobrir vitaminas mesmo com macros exatos, sem pontuar excedentes ou receitas parciais',()=>{
 const objetivos=[{codigo:'vitamina_c',meta:100,limite:false}];
 const metas={kcal:100,proteinas_g:10};
 const baixo=micro(1,{vitamina_c:20});
 const bom=micro(2,{vitamina_c:100});
 const parcial={...micro(3,{vitamina_c:400}),tipo:'receita',incompletos:['vitamina_c']};
 const [resultado]=otimizarPorcoes([baixo],metas,[[parcial,bom]],objetivos);
 assert.deepEqual(resultado,bom);
 assert.deepEqual(otimizarPorcoes([baixo],metas,[[parcial]],objetivos),otimizarPorcoes([baixo],metas,[],objetivos));
 assert.deepEqual(otimizarPorcoes([bom],metas,[[micro(4,{vitamina_c:900})]],objetivos),[bom]);
});

test('reparte gramas para melhorar cobertura e manter energia sem exigir substituições',()=>{
 const itens=[micro(1,{ferro:5}),micro(2,{ferro:0})];
 const resultado=otimizarPorcoes(itens,{kcal:200},[],[{codigo:'ferro',meta:7,limite:false}]);
 assert.ok(resultado[0].quantidade_g>=140);
 assert.equal(totais(resultado).kcal,200);
});

test('sódio é teto, inclusive zero, e um teto desconhecido nunca mascara excesso',()=>{
 const limite=[{codigo:'sodio',meta:100,limite:true}];
 const baixo=micro(1,{sodio:25}),alto=micro(2,{sodio:140}),semDado=micro(3,{});
 const parcial={...micro(4,{sodio:10}),incompletos:['sodio']};
 const metas={kcal:100};
 assert.deepEqual(otimizarPorcoes([baixo],metas,[[micro(5,{sodio:100})]],limite),[baixo]);
 assert.deepEqual(otimizarPorcoes([alto],metas,[[semDado,baixo]],limite),[baixo]);
 assert.deepEqual(otimizarPorcoes([alto],metas,[[semDado,parcial]],limite),otimizarPorcoes([alto],metas,[],limite));
 const zero=micro(6,{sodio:0});
 assert.deepEqual(otimizarPorcoes([baixo],metas,[[zero]],[{...limite[0],meta:0}]),[zero]);
 const ajustados=otimizarPorcoes([alto,semDado],{kcal:200},[],limite);
 assert.ok(ajustados[1].quantidade_g<=100);
 const [leve]=otimizarPorcoes([micro(7,{sodio:102})],metas,[],limite);
 assert.ok(leve.quantidade_g*1.02<=100&&leve.quantidade_g>=97);
});
