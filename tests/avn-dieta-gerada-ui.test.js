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
  state,MEALS:{almoco:'Almoço'},userGuard(){},show(){},loadDiet:t.mock.fn(),loadFoods:t.mock.fn(),
  fmt:(valor,casas)=>valor.toLocaleString('pt-BR',{maximumFractionDigits:casas}),
  esc:valor=>String(valor).replaceAll('&','&amp;').replaceAll('<','&lt;'),
  send:(url,metodo,dados)=>new Promise((resolve,reject)=>{
   chamadas.push({url,metodo,dados:structuredClone(dados),falhar:async msg=>{
    reject(new Error(msg));await new Promise(setImmediate);
   },responder:async resposta=>{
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

const base={...previa,buscar_externos:true,escore:90,
 ajustes_base:[{entrada:itens[0],saida:null,reducao:{...itens[0],quantidade_g:15},antes:85,depois:90}],
 micros:[
  {codigo:'calcio_mg',nome:'Cálcio',unidade:'mg',meta:1000,atual:900},
  {codigo:'zinco_mg',nome:'Zinco',unidade:'mg',meta:10,atual:null,faltantes:1,faltam_em:['<img src=x> Feijão']}
 ]};
const entrada={alimento_id:'taco:42',refeicao:'almoco',nome:'Novo <i>alimento</i>',tipo:'alimento',quantidade_g:190,kcal:260};
const simulada={...previa,itens:[entrada,itens[1]],versao:'v2',externo:{assinatura:'simulada'},escore:100,
 atual:{...metas,kcal:1960},micros:[{...base.micros[0],atual:1000},base.micros[1]]};
const opcao={entrada,saida:itens[0],antes:90,depois:100,fonte:'TACO',fonte_url:'https://brolesi.github.io/taco/foods/42.json',previa:simulada};
function porcoes(dieta){
 return dieta.itens.map(({refeicao,alimento_id,quantidade_g})=>({refeicao,alimento_id,quantidade_g}));
}
test('mostra ajustes locais, escore parcial e cadastro incompleto antes de consultar outras fontes',async t=>{
 const {$,chamadas,window}=abrir(t);
 $('ajustesIaInstrucoes').value='Sem leite';
 $('ajustesIaGerar').click();
 await chamadas[0].responder(base);
 assert.match($('ajustesIaTotais').textContent,/Escore parcial 90% · 1 de 2 metas/);
 assert.match($('ajustesIaTotais').textContent,/<img src=x> Feijão/);
 assert.equal($('ajustesIaTotais').querySelector('img'),null);
 assert.match($('ajustesIaAlertas').textContent,/Reduzir 15 g/);
 assert.equal(chamadas[1].url,'/dieta/7/ajustes-ia/sugestoes-externas');
 assert.deepEqual(chamadas[1].dados,{versao:'v1',itens:porcoes(base),instrucoes:'Sem leite'});
 assert.equal($('ajustesIaSalvarGerada').disabled,false);
 await chamadas[1].falhar('Fontes indisponíveis');
 assert.match($('ajustesIaFontes').textContent,/Fontes indisponíveis/);
 window.confirm=()=>true;
 $('ajustesIaSalvarGerada').click();
 assert.deepEqual(chamadas[2].dados,{versao:'v1',itens:porcoes(base)});
});
test('testar e voltar são locais, evitam HTML externo e não aprovam cadastro',async t=>{
 const {$,chamadas,window}=abrir(t);
 $('ajustesIaGerar').click();
 await chamadas[0].responder(base);
 await chamadas[1].responder({sugestoes:[opcao,{...opcao,fonte_url:'javascript:alert(1)'}]});
 const area=$('ajustesIaOpcoes');
 assert.equal(area.querySelectorAll('a').length,1);
 assert.equal(area.querySelector('a').href,opcao.fonte_url);
 assert.equal(area.querySelector('i'),null);
 assert.match(area.textContent,/Cálcio 90% → 100%/);
 assert.match(area.textContent,/Comparar calorias e macros/);
 area.querySelector('[data-testar]').click();
 assert.equal($('ajustesIaVoltar').hidden,false);
 assert.match($('ajustesIaRefeicoes').textContent,/Novo alimento em teste/);
 assert.equal($('ajustesIaSalvarGerada').textContent,'Cadastrar e incluir');
 $('ajustesIaVoltar').click();
 assert.equal($('ajustesIaVoltar').hidden,true);
 assert.match($('ajustesIaRefeicoes').textContent,/Feijão & arroz/);
 assert.equal(chamadas.length,2);
 window.confirm=()=>true;
 $('ajustesIaSalvarGerada').click();
 assert.deepEqual(chamadas[2].dados,{versao:'v1',itens:porcoes(base)});
});
test('a confirmação do cadastro envia apenas a simulação escolhida e recarrega o catálogo',async t=>{
 const {$,chamadas,window,modal}=abrir(t);
 $('ajustesIaGerar').click();
 await chamadas[0].responder(base);
 await chamadas[1].responder({sugestoes:[opcao]});
 let texto='';
 window.confirm=msg=>{texto=msg;return false;};
 modal.querySelector('[data-cadastrar]').click();
 assert.match(texto,/Cadastrar .*Novo .* e salvar a dieta completa/);
 assert.equal(chamadas.length,2);
 window.confirm=()=>true;
 $('ajustesIaSalvarGerada').click();
 modal.querySelector('[data-cadastrar]').click();
 assert.equal(chamadas.length,3);
 assert.equal(chamadas[2].url,'/dieta/7/ajustes-ia/salvar-gerada');
 assert.deepEqual(chamadas[2].dados,{versao:'v2',itens:porcoes(simulada),externo:simulada.externo,aprovar_cadastro:true});
 await chamadas[2].responder({ok:true,perfil:'Dieta IA'});
 assert.equal(window.AVNNutricaoInterno.loadFoods.mock.callCount(),1);
 assert.equal(window.AVNNutricaoInterno.loadDiet.mock.callCount(),1);
 assert.equal(modal.open,false);
});
test('sugestões atrasadas não contaminam outra prévia nem sobrevivem à edição',async t=>{
 const {$,chamadas,window,modal}=abrir(t);
 $('ajustesIaGerar').click();
 await chamadas[0].responder(base);
 $('ajustesIaGerar').click();
 await chamadas[2].responder(base);
 await chamadas[1].responder({sugestoes:[opcao]});
 assert.equal(modal.querySelector('[data-testar]'),null);
 $('ajustesIaInstrucoes').value='Somente da minha base';
 $('ajustesIaInstrucoes').dispatchEvent(new window.Event('input'));
 await chamadas[3].responder({sugestoes:[opcao]});
 assert.equal(modal.querySelector('[data-testar]'),null);
 assert.ok($('ajustesIaPrevia').hidden);
});
