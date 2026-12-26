'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {interpretar,revisarResposta,pesoExplicito}=require('../src/services/avn/avn-diario-ia.service');
const catalogo=[{id:'1',nome:'Arroz',preparo:'cozido',tipo:'alimento'},{id:'2',nome:'Ovo',tipo:'alimento',porcao_gramas:50}];
test('preserva gramas explícitas e converte kg',()=>{
 assert.equal(pesoExplicito('arroz 100,5 g'),100.5);assert.equal(pesoExplicito('0,2 kg de arroz'),200);
 assert.equal(pesoExplicito('dois ovos'),null);assert.equal(pesoExplicito('1.000,5 g de arroz'),1000.5);
});
test('reconcilia IDs no catálogo e nunca aceita ID inventado',()=>{
 const result=revisarResposta({itens:[
  {trecho:'100 g de arroz',nome_busca:'arroz',alimento_id:'1',gramas:90,observacao:''},
  {trecho:'dois ovos',nome_busca:'ovos',alimento_id:'999',gramas:100,observacao:''},
  {trecho:'frango',nome_busca:'frango',alimento_id:null,gramas:null,observacao:''}
 ]},'100 g de arroz, dois ovos e frango',catalogo);
 assert.equal(result.itens[0].gramas,100);assert.equal(result.itens[0].alimento.id,'1');
 assert.equal(result.itens[1].alimento,null);assert.match(result.itens[1].observacao,/estimado/);
 assert.equal(result.itens[2].gramas,null);
});
test('não aceita trechos inventados ou peso acima do limite',()=>{
 assert.throws(()=>revisarResposta({itens:[{trecho:'salada'}]},'arroz',catalogo),/texto original/);
 assert.equal(revisarResposta({itens:[{trecho:'20 kg de arroz',alimento_id:'1',gramas:20}]},'20 kg de arroz',catalogo).itens[0].gramas,null);
});
test('texto natural é interpretado em vários itens sem gerar nutrientes',async()=>{
 const data={itens:[{trecho:'100 g de arroz',nome_busca:'arroz',alimento_id:'1',gramas:100,observacao:''},{trecho:'dois ovos',nome_busca:'ovo',alimento_id:'2',gramas:100,observacao:'2 × 50 g'}]};
 const res=await interpretar('100 g de arroz e dois ovos',catalogo,{apiKey:'test-key',fetchImpl:async(_url,request)=>{
  const body=JSON.parse(request.body);assert.equal(body.store,false);assert.equal(body.text.format.strict,true);assert.equal(JSON.parse(body.input).catalogo.length,2);
  return {ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(data)}]}]})};
 }});
 assert.deepEqual(res.itens.map(i=>[i.alimento.id,i.gramas]),[['1',100],['2',100]]);
});
test('a interface inclui botão por refeição e revisão explícita',()=>{
 const fs=require('node:fs');
 assert.match(fs.readFileSync('public/js/avn-nutricao.js','utf8'),/data-diario-adicionar-ia/);
 assert.match(fs.readFileSync('views/avn/nutricao-diario.html','utf8'),/Confirmar e adicionar à refeição/);
 assert.match(fs.readFileSync('public/js/avn-diario-ia.js','utf8'),/registrar-lote/);
});
