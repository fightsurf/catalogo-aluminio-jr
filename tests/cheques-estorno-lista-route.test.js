'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

test('lista de encaminhamentos expõe candidatos para exclusão e só valida históricos quando solicitado',async()=>{
 const handlers=new Map(),router=Object.fromEntries(['get','post'].map(method=>[method,(url,...callbacks)=>handlers.set(method+' '+url,callbacks.at(-1))]));
 const nativeToken='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',historicalToken='11111111-2222-4333-8444-555555555555';
 const base={quantidade:2,quantidade_ativa:2,quantidade_versionada:0,valor_total:20,estornado_em:null};
 let consultations=0,queryText='';
 const groups=[
  {...base,codigo:310,requisicao_encaminhamento:nativeToken,quantidade_versionada:2},
  {...base,codigo:309,requisicao_encaminhamento:nativeToken,quantidade_versionada:1},
  {...base,codigo:308,requisicao_encaminhamento:null},
  {...base,codigo:307,requisicao_encaminhamento:null,quantidade_ativa:1},
  {...base,codigo:306,requisicao_encaminhamento:nativeToken,quantidade_versionada:2,estornado_em:'2026-12-25'}
 ];
 const query={query:async(sql)=>{
  if(sql.includes('COUNT(')){queryText=sql;return groups;}
  if(sql.includes('SELECT codigo,requisicao_encaminhamento'))return sql.endsWith('310')?[{codigo:310,requisicao_encaminhamento:nativeToken,quantidade_original:2,valor_original:20}]:[{codigo:308,requisicao_encaminhamento:null}];
  if(sql.includes('numero_cheque'))return [{codigo:27001,valor:10,pago:'C',data_pgto:null,versao_operacao:null},{codigo:27002,valor:10,pago:'C',data_pgto:null,versao_operacao:null}];
  assert.fail('Consulta inesperada: '+sql);
 }};
 const deps={
  express:{Router:()=>router},
  '../../../controllers/legado/cheques/cheques.controller':{listarCheques(){}},
  '../../../services/legado/postgres-leitura/query':query,
  '../../../services/legado/postgres-leitura/cadastros.service':{},
  '../../../services/pedidos/pagamentos-v2-escrita.service':{
   consultarEncaminhamentoHistoricoEstornavel:async(codigo)=>{assert.equal(codigo,308);consultations++;return {podeEstornar:true,encaminhamentoId:historicalToken,quantidade:2,valorTotal:20};},
   estornarEncaminhamento:()=>assert.fail('Nenhuma consulta GET deve gravar.')
  },
  '../../../middlewares/adminAuth.middleware':{requireAuth(){}}
 };
 const mod={exports:{}},env={PEDIDOS_V2_PROJECAO:'1',PAGAMENTOS_V2_ESCRITA:'1'};
 new Function('require','module','exports','console','process',fs.readFileSync(path.join(__dirname,'../src/routes/legado/cheques/cheques.routes.js'),'utf8'))(
  name=>{assert.ok(deps[name]);return deps[name];},mod,mod.exports,{info(){},error(){}},{env});
 async function request(url,params={},query={}){
  const result={code:200,json:null};
  await handlers.get('get '+url)({params,query},{status(code){result.code=code;return this;},json(data){result.json=data;return this;}});
  assert.equal(result.code,200,JSON.stringify(result.json));return result.json;
 }
 const list=await request('/encaminhamentos');
 assert.deepEqual(list.dados.map(g=>g.podeEstornar),[true,false,true,false,false]);
 assert.equal(consultations,0,'lista usa contagens, sem consulta histórica por linha');
 assert.match(queryText,/gvp\.pago='C' AND gvp\.data_pgto IS NULL/);
 assert.match(queryText,/gvp\.versao_operacao IS NOT NULL/);
 let detail=await request('/encaminhamentos/:codigo',{codigo:'308'},{offset:'0'});
 assert.equal(detail.validacaoEstorno,undefined);
 assert.equal(consultations,0);
 detail=await request('/encaminhamentos/:codigo',{codigo:'308'},{offset:'0',validarEstorno:'1'});
 assert.equal(consultations,1);
 assert.equal(detail.validacaoEstorno.encaminhamentoId,historicalToken);
 assert.equal(detail.validacaoEstorno.valorTotal,20);
 detail=await request('/encaminhamentos/:codigo',{codigo:'310'},{offset:'0',validarEstorno:'1'});
 assert.equal(detail.validacaoEstorno.encaminhamentoId,nativeToken);
 assert.equal(consultations,1,'grupo nativo não consulta histórico');
 env.PAGAMENTOS_V2_ESCRITA='0';
 const disabled=await request('/encaminhamentos');
 assert.ok(disabled.dados.every(g=>g.podeEstornar===false));
 detail=await request('/encaminhamentos/:codigo',{codigo:'308'},{offset:'0',validarEstorno:'1'});
 assert.equal(detail.validacaoEstorno.podeEstornar,false);
 assert.equal(consultations,1,'escrita suspensa impede validação de exclusão');
});
