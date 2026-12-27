'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const ler=arquivo=>fs.readFileSync(path.join(__dirname,'..',arquivo),'utf8');
const html=ler('views/avn/nutricao-dieta.html');
const script=ler('public/js/avn-dieta-ajustes-ia.js');
const metas={kcal:2000,proteinas_g:150,carboidratos_g:200,gorduras_g:66,fibras_g:25};
const itens=[
 {alimento_id:'12',nome:'Feijão & arroz',tipo:'receita',refeicao:'almoco',quantidade_g:220,kcal:300},
 {alimento_id:'13',nome:'Suplemento',tipo:'suplemento',refeicao:'almoco',quantidade_g:2.5,kcal:0}
];
const previa={versao:'v1',itens,metas,atual:metas,pode_salvar:true,micros:[
 {nome:'Ferro',unidade:'mg',meta:10,referencia:8,atual:10},
 {nome:'Cálcio',unidade:'mg',meta:800,referencia:1000,atual:900},
 {nome:'Zinco',unidade:'mg',meta:10,atual:12,faltantes:1},
 {nome:'Sódio',unidade:'mg',meta:2300,atual:2400,faltantes:1,limite:true}
]};

function abrir(t){
 const {window}=new JSDOM(html,{runScripts:'outside-only'});
 t.after(()=>window.close());
 const $=id=>window.document.getElementById(id);
 const modal=$('modalAjustesDietaIA'),chamadas=[],state={usuarioId:'7'};
 modal.showModal=()=>{modal.open=true;};
 modal.close=()=>{modal.open=false;modal.dispatchEvent(new window.Event('close'));};
 window.confirm=()=>false;
 window.AVNNutricaoInterno={
  state,MEALS:{almoco:'Almoço'},userGuard(){},show(){},loadDiet:t.mock.fn(),
  fmt:(valor,casas)=>valor.toLocaleString('pt-BR',{maximumFractionDigits:casas}),
  esc:valor=>String(valor).replaceAll('&','&amp;').replaceAll('<','&lt;'),
  send:(url,metodo,dados)=>new Promise(resolve=>{
   chamadas.push({url,metodo,dados:structuredClone(dados),responder:async resposta=>{
    resolve(resposta);await new Promise(setImmediate);
   }});
  })
 };
 window.eval(script);
 $('abrirAjustesDietaIA').click();
 assert.ok(modal.open);
 assert.equal(chamadas.length,0);
 return {window,$,modal,chamadas,state};
}

test('gerar outra dieta mantém instruções, distingue subtotais de metas e só salva a última prévia confirmada',async t=>{
 const {window,$,modal,chamadas}=abrir(t);
 const campo=$('ajustesIaInstrucoes'),instrucoes='Usar minha receita de feijão no almoço.';
 assert.equal(campo.maxLength,2000);
 campo.value='  '+instrucoes+'  ';
 campo.dispatchEvent(new window.Event('input'));
 $('ajustesIaGerar').click();
 assert.equal(chamadas[0].url,'/dieta/7/ajustes-ia/gerar');
 assert.equal(chamadas[0].metodo,'POST');
 assert.deepEqual(chamadas[0].dados,{instrucoes});
 await chamadas[0].responder(previa);
 assert.equal($('ajustesIaPrevia').hidden,false);
 assert.match($('ajustesIaRefeicoes').textContent,/Feijão & arroz/);
 assert.deepEqual([...modal.querySelectorAll('.avn-ajustes-micros dd')].map(el=>el.textContent),['1 de 3','1','2','1']);
 assert.equal(campo.value.trim(),instrucoes);
 $('ajustesIaGerar').click();
 assert.deepEqual(chamadas[1].dados,{instrucoes});
 assert.ok($('ajustesIaSalvarGerada').disabled);
 await chamadas[1].responder({...previa,versao:'v2',micros:[]});
 $('ajustesIaSalvarGerada').click();
 assert.equal(chamadas.length,2);
 window.confirm=()=>true;
 $('ajustesIaSalvarGerada').click();
 $('ajustesIaSalvarGerada').click();
 assert.equal(chamadas.length,3);
 assert.equal(chamadas[2].url,'/dieta/7/ajustes-ia/salvar-gerada');
 assert.deepEqual(chamadas[2].dados,{versao:'v2',itens:[
  {refeicao:'almoco',alimento_id:'12',quantidade_g:220},
  {refeicao:'almoco',alimento_id:'13',quantidade_g:2.5}
 ]});
 await chamadas[2].responder({ok:true,perfil:'Dieta IA'});
 assert.equal(modal.open,false);
 assert.equal(window.AVNNutricaoInterno.loadDiet.mock.callCount(),1);
});

test('editar as instruções invalida a prévia gerada sem preferências',async t=>{
 const {window,$,chamadas}=abrir(t);
 $('ajustesIaGerar').click();
 assert.deepEqual(chamadas[0].dados,{instrucoes:''});
 await chamadas[0].responder(previa);
 assert.equal($('ajustesIaSalvarGerada').disabled,false);
 $('ajustesIaInstrucoes').value='Sem arroz';
 $('ajustesIaInstrucoes').dispatchEvent(new window.Event('input'));
 assert.ok($('ajustesIaPrevia').hidden);
 assert.ok($('ajustesIaSalvarGerada').disabled);
 assert.equal(chamadas.length,1);
});

test('fechar ou trocar de usuário descarta a geração pendente e não grava a dieta',async t=>{
 const {window,$,modal,chamadas,state}=abrir(t);
 $('ajustesIaGerar').click();
 $('fecharAjustesDietaIA').click();
 $('abrirAjustesDietaIA').click();
 await chamadas[0].responder(previa);
 assert.ok($('ajustesIaPrevia').hidden);
 $('ajustesIaInstrucoes').value='Preferência pessoal';
 $('ajustesIaGerar').click();
 state.usuarioId='8';
 $('usuario').dispatchEvent(new window.Event('change'));
 await chamadas[1].responder(previa);
 assert.equal(modal.open,false);
 $('abrirAjustesDietaIA').click();
 assert.equal($('ajustesIaInstrucoes').value,'');
 assert.ok($('ajustesIaPrevia').hidden);
 assert.equal(chamadas.length,2);
});

test('ajustar as porções atuais continua disponível sem gerar uma nova dieta',async t=>{
 const {window,$,modal,chamadas}=abrir(t);
 $('ajustesIaPorcoes').click();
 assert.equal(chamadas[0].url,'/dieta/7/ajustes-ia/analisar');
 const acao={tipo:'item',item_id:'1',quantidade_g:120};
 const sugestao={acao,titulo:'Arroz',antes_g:100,depois_g:120,impacto:metas};
 await chamadas[0].responder({versao:'atual',metas,atual:metas,sugestoes:[sugestao]});
 modal.querySelector('[data-aplicar]').click();
 assert.equal(chamadas[1].url,chamadas[0].url);
 assert.deepEqual(chamadas[1].dados,{versao:'atual',aplicadas:[acao]});
 await chamadas[1].responder({versao:'atual',metas,atual:metas,aplicadas:[acao],sugestoes:[]});
 window.confirm=()=>true;
 $('ajustesIaSalvar').click();
 assert.equal(chamadas[2].url,'/dieta/7/ajustes-ia/salvar');
 assert.deepEqual(chamadas[2].dados,chamadas[1].dados);
 await chamadas[2].responder({alteracoes:1});
 assert.equal(modal.open,false);
});
