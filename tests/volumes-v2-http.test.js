'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const express=require('express');
const base=path.join(__dirname,'..');
function carregar(rel,deps){
  const mod={exports:{}};
  new Function('require','module','exports','console',fs.readFileSync(path.join(base,rel),'utf8'))(
    nome=>{assert.ok(nome in deps,'Dependência inesperada: '+nome);return deps[nome];},
    mod,mod.exports,{error(){},warn(){},log(){},info(){}}
  );
  return mod.exports;
}
test('HTTP volumes: sessão, origem, flags, identidade, versão e aviso pós-commit',async t=>{
  const anteriores={};
  for(const [k,v] of Object.entries({ADMIN_USER:'volume-test',ADMIN_PASSWORD:'isolated-pass',ADMIN_SESSION_SECRET:'isolated-secret'})){
    anteriores[k]=process.env[k];process.env[k]=v;
  }
  t.after(()=>{for(const [k,v] of Object.entries(anteriores)){if(v===undefined)delete process.env[k];else process.env[k]=v;}});
  let ativa=false, chamadas=[], avisos=0, falharAviso=false, falharResumo=false, duplicado=false, versao='v1', confirmado=false, expedicoes=[];
  const pedido={codigo:10,numero:'0001',saida:500,empresa:5,pdv:3,qtdeVolume:2,dataExpedicao:'',cliente:{nome:'Cliente isolado',favorecido:1,telefonePrincipal:'83999999999'}};
  const pool={query:async sql=>{
    if(sql.includes('to_regclass'))return {rows:[{fases:true,etiquetas_clientes:true,etiquetas_pedidos:true,local_entrega:true,notificacoes:true}]};
    if(/ALTER TABLE|CREATE INDEX/.test(sql))return {rows:[]};
    throw Error('SQL inesperado: '+sql);
  }};
  const deps={
    '../../../../db/connection':pool,crypto:require('crypto'),sharp:()=>{throw Error('Sem imagem');},
    '../carradas/carradas.service':{buscarResumoCarrada:async()=>({codigo:20,pedidos:duplicado?[pedido,pedido]:[pedido]})},
    '../pagamentos/pagamentos.service':{buscarPedidoComPagamentos:async()=>null},
    '../../whatsapp/envio-whatsapp.service':{},
    './progresso-notificacoes-config.service':{enviar:async()=>{avisos++;if(falharAviso)throw Error('falha simulada');return {texto:{success:true}};}},
    './carradas-status-resumo.service':{recalcularStatusCarrada:async()=>{if(falharResumo)throw Error('resumo indisponível');}},
    '../legadoBridge.service':new Proxy({},{get(){throw Error('Ponte antiga proibida');}}),
    '../pedidos-cliente/pedidos-cliente.service':{},
    '../../logistica/agenciaRecebimentoService':{garantirEstruturaAgencias:async()=>{}},
    '../carradas/carradas-escrita.service':{habilitada:()=>ativa,salvarVolumes:async p=>{
      chamadas.push(p);
      if(p.versao!==versao)throw Object.assign(Error('Versao desatualizada. Atualize a tela.'),{statusCode:409});
      const confirmacaoNova=p.concluido&&!confirmado;
      confirmado=p.concluido;
      versao+='x';
      return {versao,quantidade:p.automatico?7:p.quantidade,concluido:p.concluido,confirmacaoNova,itens:[]};
    },salvarExpedicao:async p=>{
      expedicoes.push(p);
      if(p.versao!==versao)throw Object.assign(Error('Versao desatualizada.'),{statusCode:409});
      const alterado=pedido.dataExpedicao!==p.dataExpedicao;
      if(alterado){pedido.dataExpedicao=p.dataExpedicao;versao+='x';}
      return {versao,alterado,dataExpedicao:pedido.dataExpedicao};
    }}
  };
  const service=carregar('src/services/legado/carradas-progresso/carradas-progresso.service.js',deps);
  const controller=carregar('src/controllers/legado/carradas-progresso/carradas-progresso.controller.js',{'../../../services/legado/carradas-progresso/carradas-progresso.service':service});
  const auth=require('../src/middlewares/adminAuth.middleware');
  const route=carregar('src/routes/legado/carradas-progresso/carradas-progresso.routes.js',{express,'../../../controllers/legado/carradas-progresso/carradas-progresso.controller':controller,'../../../middlewares/adminAuth.middleware':auth});
  const app=express();app.use(express.json(),auth.authRoutes);app.use('/api/legado/carradas-progresso',route);
  const server=app.listen(0,'127.0.0.1');await new Promise((ok,err)=>{server.once('listening',ok);server.once('error',err);});t.after(()=>new Promise(ok=>server.close(ok)));
  const url='http://127.0.0.1:'+server.address().port;
  const endpoint=url+'/api/legado/carradas-progresso/20/pedidos/0001/quantidade-volumes';
  const login=await fetch(url+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({usuario:'volume-test',senha:'isolated-pass'})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const identidade={saida:500,empresa:5,pdv:3,versao:'v1'};
  const req=async ({body={quantidade:5,identidade},method='PUT',suffix='',headers={cookie,origin:url}}={})=>{
    const r=await fetch(endpoint+suffix,{method,headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    return {status:r.status,json:await r.json()};
  };
  assert.equal((await req({headers:{}})).status,401);
  assert.equal((await req({headers:{cookie,origin:'https://outro.example'}})).status,403);
  assert.equal((await req()).status,409);
  ativa=true;
  assert.equal((await req({body:{quantidade:5}})).status,409);
  assert.equal((await req({body:{quantidade:5,identidade:{...identidade,empresa:99}}})).status,409);
  duplicado=true;assert.equal((await req()).status,409);duplicado=false;
  assert.equal(chamadas.length,0);
  const sucesso=await req();
  assert.equal(sucesso.status,200);assert.equal(sucesso.json.data.quantidade,5);
  assert.equal(sucesso.json.data.versao,'v1x');assert.equal(avisos,1);
  assert.equal((await req()).status,409);assert.equal(avisos,1);
  const calc=await req({method:'POST',suffix:'/calcular',body:{identidade:{...identidade,versao:'v1x'}}});
  assert.equal(calc.status,200);assert.equal(calc.json.data.quantidade,7);assert.equal(calc.json.data.concluido,false);assert.equal(avisos,1);
  falharAviso=true;falharResumo=true;
  const aposCommit=await req({body:{quantidade:7,identidade:{...identidade,versao:'v1xx'}}});
  assert.equal(aposCommit.status,200);assert.equal(aposCommit.json.data.notificacao.success,false);assert.equal(avisos,2);
  falharAviso=false;
  const exp=async(body,headers={cookie,origin:url})=>{
    const r=await fetch(endpoint.replace('quantidade-volumes','data-expedicao'),{method:'PATCH',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    return {status:r.status,json:await r.json()};
  };
  const identExp={...identidade,versao:'v1xxx',dataAnterior:''};
  const dados={dataExpedicao:'26/12/2026',silencioso:true,identidade:identExp};
  assert.equal((await exp(dados,{})).status,401);
  assert.equal((await exp(dados,{cookie,origin:'https://outro.example'})).status,403);
  ativa=false; assert.equal((await exp(dados)).status,409); ativa=true;
  assert.equal((await exp({dataExpedicao:'26/12/2026'})).status,409);
  assert.equal((await exp({...dados,dataExpedicao:'31/02/2026'})).status,400);
  assert.equal(expedicoes.length,0);
  const primeira=await exp(dados);
  assert.equal(primeira.status,200);assert.equal(avisos,2);
  assert.equal((await exp(dados)).status,409);
  const mesma=await exp({...dados,silencioso:false,identidade:{...identExp,versao:primeira.json.data.versao,dataAnterior:'26/12/2026'}});
  assert.equal(mesma.status,200);assert.equal(avisos,2);
  const corrigir=await exp({dataExpedicao:'25/12/2026',silencioso:false,identidade:{...identExp,versao:mesma.json.data.versao,dataAnterior:'26/12/2026'}});
  assert.equal(corrigir.status,200);assert.equal(avisos,3);
  const limpar=await exp({dataExpedicao:'',silencioso:false,identidade:{...identExp,versao:corrigir.json.data.versao,dataAnterior:'25/12/2026'}});
  assert.equal(limpar.status,200);assert.equal(limpar.json.data.concluido,false);assert.equal(avisos,3);

});
