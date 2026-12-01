'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

function harness(){
 const nodes=new Map();
 for(const id of ['resumoDiario','listaDiario','conferenciaEnergia','conferenciaEnergiaResumo',
  'conferenciaEnergiaConteudo','atualizacaoDiario','atualizarDiario','alerta'])
  nodes.set(id,{innerHTML:'',textContent:'',hidden:false,disabled:false,querySelectorAll:()=>[]});
 const requests=[];
 const ctx={
  console,URLSearchParams,setTimeout:()=>0,clearTimeout:()=>{},
  window:{location:{search:''},addEventListener:()=>{}},
  document:{body:{dataset:{nutricaoPagina:'diario'}},hidden:false,
   getElementById:id=>nodes.get(id)||null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener:()=>{}},
  fetch:(url,options={})=>new Promise((resolve,reject)=>requests.push({url,options,
   respond:(data,status=200)=>resolve({ok:status>=200&&status<300,redirected:false,json:async()=>data}),reject}))
 };
 vm.createContext(ctx);
 const source=fs.readFileSync(path.join(__dirname,'../public/js/avn-nutricao.js'),'utf8');
 assert.match(source,/\ninit\(\);\s*\}\)\(\);\s*$/);
 vm.runInContext(source.replace(/\ninit\(\);(?=\s*\}\)\(\);\s*$)/,''),ctx);
 const app=ctx.window.AVNNutricaoInterno;
 Object.assign(app.state,{usuarioId:'1',data:'2026-12-01',metasStatus:'pronto',
  metas:{kcal:1900,proteinas_g:150,carboidratos_g:200,gorduras_g:60}});
 return {app,requests,node:id=>nodes.get(id)};
}
const registro=(id,quantidade=100,macros={})=>({id,alimento_id:id,alimento_nome:'Alimento '+id,
 refeicao:'almoco',quantidade_g:quantidade,
 composicao_100g:{kcal:60,proteinas_g:.8,carboidratos_g:15,gorduras_g:.38,fibras_g:1.6,...macros}});
const proximo=(h,index=0)=>h.requests[index];
async function carregar(h,itens){const p=h.app.loadDaily();h.requests.at(-1).respond({itens});await p;}

test('soma usa a composição histórica e a precisão completa de cada quantidade',()=>{
 const {app}=harness();
 const dados=[registro(1,162),registro(2,350)];
 dados[0].kcal_100g=999;dados[0].proteinas_g_100g=99;
 app.state.alimentos=[{id:1,kcal_100g:999,proteinas_g_100g:99}];
 const a=app.aggregate(dados);
 assert.ok(Math.abs(a.total.kcal-307.2)<1e-9);
 assert.ok(Math.abs(a.total.proteinas_g-4.096)<1e-9);
 assert.ok(Math.abs(a.total.gorduras_g-1.9456)<1e-9);
 assert.equal(a.miss.kcal,0);
 const fracionados=app.aggregate([registro(3,1,{kcal:12.34}),registro(4,1,{kcal:12.34})]);
 assert.equal(fracionados.total.kcal,.2468);
});

test('4/4/9 é conferência e nunca substitui energia cadastrada no saldo',()=>{
 const h=harness(),itens=[registro(1,100,{kcal:235,proteinas_g:20,carboidratos_g:25,gorduras_g:7})];
 const r=h.app.conferirEnergia(itens);
 assert.equal(r.energia,235);
 assert.equal(r.estimativa,243);
 assert.equal(r.diferenca,8);
 h.app.state.metas={kcal:300};
 const html=h.app.resumoMetaDupla(itens,'Total consumido');
 assert.match(html,/235 kcal/);
 assert.match(html,/faltam 65 kcal/);
 assert.doesNotMatch(html,/243 kcal/);
 assert.equal(itens[0].composicao_100g.kcal,235);
});

test('zero legítimo é conhecido, valores ausentes ou inválidos não são zero',()=>{
 const {app}=harness();
 const zero=registro(1,5,{kcal:0,proteinas_g:0,carboidratos_g:0,gorduras_g:0});
 assert.equal(app.aggregate([zero]).miss.kcal,0);
 assert.equal(app.conferirEnergia([zero]).energia,0);
 for(const kcal of [null,undefined,'',' ',false,true,{},NaN,Infinity,-1]){
  const a=app.aggregate([zero,registro(2,100,{kcal})]);
  assert.equal(a.total.kcal,0);assert.equal(a.miss.kcal,1);
  assert.equal(app.conferirEnergia([zero,registro(2,100,{kcal})]).energia,null);
 }
 for(const peso of [null,'',0,-1,Infinity])assert.equal(app.aggregate([registro(1,peso)]).miss.kcal,1);
 assert.equal(app.aggregate([registro(1,'100',{kcal:'60'})]).total.kcal,60);
});

test('subtotal incompleto nunca informa faltam ou meta atingida',()=>{
 const {app}=harness();app.state.metas={kcal:100};
 for(const conhecida of [60,100]){
  const html=app.resumoMetaDupla([registro(1,100,{kcal:conhecida}),registro(2,100,{kcal:null})],'Total consumido');
  assert.match(html,/parcial/);assert.match(html,/Saldo indisponível/);
  assert.doesNotMatch(html,/faltam |meta atingida/);
 }
 const tudoAusente=app.resumoMetaDupla([registro(2,100,{kcal:null})],'Total consumido');
 assert.match(tudoAusente,/Sem dado/);assert.doesNotMatch(tudoAusente,/faltam |meta atingida/);
 const incompletos=app.conferirEnergia([registro(1,100,{proteinas_g:null})]);
 assert.equal(incompletos.energia,60);assert.equal(incompletos.estimativa,null);
 assert.equal(incompletos.diferenca,null);
});

test('meta ainda carregando ou com falha não autoriza saldo usando valores antigos',()=>{
 const {app}=harness();
 app.state.metas={kcal:1900};
 for(const status of ['carregando','erro']){
  app.state.metasStatus=status;
  const html=app.resumoMetaDupla([registro(1)],'Total consumido');
  assert.doesNotMatch(html,/faltam |meta atingida|1\.900 kcal/);
  assert.match(html,status==='carregando'?/Carregando metas/:/Falha ao carregar/);
  assert.match(html,/60 kcal/);
 }
});

test('GETs fora de ordem mantêm somente a consulta mais recente',async()=>{
 const h=harness(),antigo=h.app.loadDaily(),novo=h.app.loadDaily();
 proximo(h,1).respond({itens:[registro(2,200)]});await novo;
 proximo(h,0).respond({itens:[registro(1,100)]});await antigo;
 assert.equal(h.app.state.diario.length,1);assert.equal(h.app.state.diario[0].id,2);
 assert.equal(h.app.aggregate(h.app.state.diario).total.kcal,120);
 assert.match(h.node('resumoDiario').innerHTML,/120 kcal/);
});

test('GET iniciado antes da gravação não sobrescreve o consumo salvo pelo PUT',async()=>{
 const h=harness();await carregar(h,[registro(1,100)]);
 const consulta=h.app.loadDaily();
 const gravacao=h.app.send('/diario/1/1','PUT',{quantidade_g:105});
 proximo(h,2).respond(registro(1,105));
 const salvo=await gravacao;
 // A ação de edição aplica o registro confirmado antes de atualizar o resumo.
 h.app.state.diario[0].quantidade_g=salvo.quantidade_g;h.app.renderDaily();
 proximo(h,1).respond({itens:[registro(1,100)]});await consulta;
 assert.equal(h.app.state.diario[0].quantidade_g,105);
 assert.equal(h.app.aggregate(h.app.state.diario).total.kcal,63);
 assert.match(h.node('resumoDiario').innerHTML,/63 kcal/);
});

test('falha de atualização oculta saldo antigo até nova consulta bem-sucedida',async()=>{
 const h=harness();await carregar(h,[registro(1)]);
 assert.match(h.node('resumoDiario').innerHTML,/faltam /);
 const consulta=h.app.loadDaily();proximo(h,1).reject(Error('Falha de rede'));
 await assert.rejects(consulta,/Falha de rede/);
 assert.equal(h.app.state.diarioStatus,'erro');
 assert.doesNotMatch(h.node('resumoDiario').innerHTML,/faltam |meta atingida/);
 assert.match(h.node('resumoDiario').innerHTML,/Não foi possível confirmar/);
 assert.equal(h.node('conferenciaEnergia').hidden,true);
 await carregar(h,[registro(1,200)]);
 assert.equal(h.app.state.diarioStatus,'pronto');
 assert.match(h.node('resumoDiario').innerHTML,/120 kcal/);
 assert.equal(h.node('conferenciaEnergia').hidden,false);
});

test('troca de usuário ou data limpa os valores anteriores e ignora resposta do contexto antigo',async()=>{
 for(const alteracao of [{usuarioId:'2'},{data:'2026-12-02'}]){
  const h=harness();await carregar(h,[registro(1)]);
  const antigo=h.app.loadDaily();
  Object.assign(h.app.state,alteracao);const novo=h.app.loadDaily();
  assert.equal(h.app.state.diario.length,0);
  assert.match(h.node('resumoDiario').innerHTML,/Conferindo consumo salvo/);
  assert.doesNotMatch(h.node('resumoDiario').innerHTML,/faltam /);
  proximo(h,2).respond({itens:[registro(3,300)]});await novo;
  proximo(h,1).respond({itens:[registro(1)]});await antigo;
  assert.equal(h.app.state.diario[0].id,3);
  assert.equal(h.app.aggregate(h.app.state.diario).total.kcal,180);
 }
});

test('conclusão de PUT do contexto anterior não cancela GET do novo usuário ou dia',async()=>{
 for(const alteracao of [{usuarioId:'2'},{data:'2026-12-02'}]){
  const h=harness();await carregar(h,[registro(1)]);
  const salvarAnterior=h.app.send('/diario/1/1','PUT',{quantidade_g:105});
  Object.assign(h.app.state,alteracao);
  const carregarNovo=h.app.loadDaily();
  proximo(h,1).respond(registro(1,105));await salvarAnterior;
  proximo(h,2).respond({itens:[registro(2,200)]});await carregarNovo;
  assert.equal(h.app.state.diarioStatus,'pronto');
  assert.equal(h.app.state.diario.length,1);
  assert.equal(h.app.state.diario[0].id,2);
  assert.match(h.node('resumoDiario').innerHTML,/120 kcal/);
 }
});

test('painel de conferência identifica origem atual sem alterar composição histórica',()=>{
 const h=harness();h.app.state.diario=[{...registro(1),fonte_cadastro:'ia_pesquisa',tipo_cadastro:'alimento'}];
 h.app.renderDaily();
 const html=h.node('conferenciaEnergiaConteudo').innerHTML;
 assert.match(html,/60 kcal/);assert.match(html,/66,62 kcal/);
 assert.match(html,/Estimativa por IA/);assert.match(html,/cadastro atual/);
 assert.match(html,/composição salva no consumo/);
 assert.equal(h.app.state.diario[0].composicao_100g.kcal,60);
});
