'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {escore,ranquear}=require('../src/services/avn/avn-dieta-busca.service');
const {totais}=require('../src/services/avn/avn-dieta-porcoes.service');

const metas={kcal:170,proteinas_g:10,carboidratos_g:10,gorduras_g:10,fibras_g:2};
const micros=[{codigo:'ca',meta:100},{codigo:'mg',meta:100},{codigo:'na',meta:100,limite:true}];
function alimento(id,ca,mg,na=20){
 return {alimento_id:String(id),tipo:'alimento',nome:'Alimento '+id,composicao_100g:{...metas,micros:{ca,mg,na}}};
}
const porcao=(a,quantidade_g=100,refeicao='almoco')=>({...a,refeicao,quantidade_g});

test('escore exclui tetos e dados incompletos e limita a contribuição de cada meta',()=>{
 const a=porcao(alimento(1,200,50,1));
 assert.equal(escore([a],micros),75);
 assert.equal(escore([{...a,incompletos:['ca']}],micros),50);
 assert.equal(escore([porcao(alimento(2,null,undefined))],micros),null);
 assert.equal(escore([],micros),null);
 assert.equal(escore([a],[]),null);
 assert.deepEqual(ranquear([porcao(alimento(2,null,undefined))],[alimento(3,100,100)],metas,micros),[]);
});

test('busca além dos primeiros 240 itens, aceita receita e prioriza corrigir várias metas',()=>{
 const itens=[porcao(alimento(1,80,70))],original=structuredClone(itens);
 const catalogo=Array.from({length:500},(_,i)=>alimento(i+2,80,70));
 catalogo.push(alimento('usda:399',110,70),{...alimento('999',101,101),tipo:'receita'},alimento('taco:17',80,105));
 const propostas=ranquear(itens,catalogo,metas,micros,{limite:3});
 assert.equal(propostas.length,3);
 const melhor=propostas[0];
 assert.equal(melhor.antes,75);
 assert.equal(melhor.depois,100);
 assert.equal(melhor.entrada.alimento_id,'999');
 assert.equal(melhor.saida.alimento_id,'1');
 assert.equal(melhor.entrada.quantidade_g,100);
 assert.deepEqual(totais(melhor.itens),metas);
 assert.deepEqual(itens,original);
 assert.equal(new Set(propostas.map(p=>p.entrada.alimento_id)).size,3);
});

test('não mascara dados com lacunas, não ignora tetos nem introduz suplementos',()=>{
 const itens=[porcao(alimento(1,70,80))];
 const impossiveis=[
  alimento(1,110,110),alimento(2,100,null),alimento(3,100,100,null),
  alimento(4,100,100,10000),alimento(5,200,20),
  {...alimento(6,200,200),tipo:'receita',incompletos:['mg']},
  {...alimento(7,200,200),tipo:'suplemento'},
  {...alimento(8,200,200),tipo:'medicamento'}
 ];
 assert.deepEqual(ranquear(itens,impossiveis,metas,micros),[]);
 const tetoZero=micros.map(m=>m.limite?{...m,meta:0}:m);
 assert.deepEqual(ranquear(itens,[alimento(9,110,110,5)],metas,tetoZero),[]);
});

test('adiciona alimento reduzindo uma porção, mantendo fixos e metas',()=>{
 const base=porcao(alimento(1,50,80));
 const fixo={...porcao(alimento(2,0,0,0),2.5,'cafe'),tipo:'suplemento'};
 const itens=[base,fixo];
 const candidato={...alimento('usda:66',250,80),porcao_g:20};
 const metasComFixo=totais(itens);
 const [troca]=ranquear(itens,[candidato],metasComFixo,micros);
 assert.equal(troca.saida,null);
 assert.equal(troca.reducao.alimento_id,'1');
 assert.equal(troca.reducao.quantidade_g,25);
 assert.equal(troca.entrada.quantidade_g,25);
 assert.deepEqual(totais(troca.itens),metasComFixo);
 assert.deepEqual(troca.itens.at(-1),fixo);
 assert.equal(troca.itens[0].quantidade_g,75);
 assert.equal(troca.depois,90);
});

test('sem déficit medido não faz troca e com 30 alimentos só admite substituição',()=>{
 const cardapio=Array.from({length:30},(_,i)=>porcao(alimento(i+1,2,2,1)));
 const [proposta]=ranquear(cardapio,[alimento('taco:99',100,100,1)],totais(cardapio),micros);
 assert.equal(proposta.itens.length,30);
 assert.ok(proposta.saida);
 assert.deepEqual(ranquear(proposta.itens,[alimento(70,160,110)],totais(cardapio),micros),[]);
});

test('não oferece a mesma composição em uma porção ligeiramente maior nem sacrifica macros',()=>{
 const itens=Array.from({length:10},(_,i)=>porcao(alimento(i+1,7,7,1)));
 const candidatos=[alimento(25,7,7,1),alimento(26,90,90,1)];
 candidatos[1].composicao_100g.fibras_g=90;
 assert.deepEqual(ranquear(itens,candidatos,totais(itens),micros),[]);
});
