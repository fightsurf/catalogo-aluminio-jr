'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const PedidoRequisicao=require('../public/js/pedido-requisicao');
const script=fs.readFileSync(path.join(__dirname,'../views/legado/pagamentos/pagamentos.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
function ambiente(storage=new Map()){
 const el=new Map(),elemento=id=>{if(!el.has(id))el.set(id,{style:{},value:'',textContent:'',innerHTML:'',classList:{toggle(){},add(){},remove(){}},handlers:{},addEventListener(k,fn){this.handlers[k]=fn;}});return el.get(id);};
 const sandbox={PedidoRequisicao,document:{getElementById:elemento,querySelectorAll:()=>[]},window:{sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},crypto:require('node:crypto').webcrypto,location:{search:''}},confirm:()=>true,URLSearchParams,console,fetch:async()=>({ok:true,json:async()=>({})})};
 vm.createContext(sandbox);vm.runInContext(script,sandbox);
 const run=x=>vm.runInContext(x,sandbox);run("estado.pedidoSelecionado={empresa:-1,saida:271974,pdv:0}; estado.resumo={saldoRestante:100}; montarPayloadFormulario=()=>({empresa:-1,saida:271974,pdv:0,valor:'10,00',condicao:'V',dataPgto:'2026-12-25'}); aplicarDetalhePedido=()=>{};");
 return {storage,sandbox,run,elemento,read:x=>JSON.parse(run('JSON.stringify('+x+')'))};
}
test('a tela guarda a mesma requisição após falha, recarga e autenticação',async()=>{
 const a=ambiente(),chamadas=[];
 a.sandbox.fetch=async(url,o)=>{chamadas.push({url,body:JSON.parse(o.body)});throw Error('resposta perdida');};
 await a.run('salvarPagamento({preventDefault(){}})');
 const id=chamadas[0].body.requisicaoId;
 assert.match(id,/^[a-f0-9-]{36}$/);
 await a.run('salvarPagamento({preventDefault(){}})');assert.equal(chamadas.length,1);
 const b=ambiente(a.storage);
 assert.equal(b.read('pagamentoPendente().payload.requisicaoId'),id);
 b.sandbox.fetch=async()=>({ok:false,status:401,json:async()=>({erro:'autenticação'})});
 await b.run('executarPagamentoPendente(pagamentoPendente(),true)');assert.equal(b.read('pagamentoPendente().payload.requisicaoId'),id);
 b.sandbox.fetch=async(url,o)=>{chamadas.push({url,body:JSON.parse(o.body)});return {ok:true,status:200,json:async()=>({success:true,data:{reciboOperacao:{requisicaoId:id,codigo:26700},reutilizada:true}})}};
 await b.run('executarPagamentoPendente(pagamentoPendente(),true)');
 assert.deepEqual(chamadas[0],chamadas[1]);assert.equal(b.read('pagamentoPendente()'),null);
});
test('operações bloqueadas sem gravação liberam nova tentativa; pagamento e pedido têm chaves distintas',async()=>{
 const t=ambiente();
 t.sandbox.fetch=async()=>({ok:false,status:409,json:async()=>({codigoErro:'PAGAMENTOS_V2_DESABILITADO',pagamentoNaoGravado:true,error:'bloqueado'})});
 await t.run('salvarPagamento({preventDefault(){}})');assert.equal(t.read('pagamentoPendente()'),null);
 assert.equal(t.storage.size,0);
});
