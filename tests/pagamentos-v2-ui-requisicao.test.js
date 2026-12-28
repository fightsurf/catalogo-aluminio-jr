'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const PedidoRequisicao=require('../public/js/pedido-requisicao');
const script=fs.readFileSync(path.join(__dirname,'../views/legado/pagamentos/pagamentos.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const scriptMobile=fs.readFileSync(path.join(__dirname,'../views/legado/pagamentos/pagamentos-mobile.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const scriptDistribuir=fs.readFileSync(path.join(__dirname,'../views/legado/pagamentos/pagamentos-distribuir.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
function ambiente(storage=new Map(),mobile=false){
 const el=new Map(),elemento=id=>{if(!el.has(id))el.set(id,{style:{},value:'',textContent:'',innerHTML:'',classList:{toggle(){},add(){},remove(){}},handlers:{},addEventListener(k,fn){this.handlers[k]=fn;}});return el.get(id);};
 const sandbox={PedidoRequisicao,document:{getElementById:elemento,querySelectorAll:()=>[]},window:{confirm:()=>true,scrollTo(){},sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},crypto:require('node:crypto').webcrypto,location:{search:''}},confirm:()=>true,URLSearchParams,console,fetch:async()=>({ok:true,json:async()=>({})})};
 vm.createContext(sandbox);vm.runInContext(mobile==='distribuir'?scriptDistribuir:mobile?scriptMobile:script,sandbox);
 const run=x=>vm.runInContext(x,sandbox);run(mobile==='distribuir'?"estado.cliente={favorecido:42,nome:'TESTE'};estado.pedidos=[{empresa:-1,saida:300002,pdv:0,numero:'20217',saldoRestante:50},{empresa:-1,saida:300003,pdv:0,numero:'20218',saldoRestante:75}];estado.ordem=estado.pedidos.map(chavePedido);estado.selecionados=new Set(estado.ordem);el('valorPagamento').value='60,00';el('dataPagamento').value='2026-12-25';selecionarCliente=async()=>{};":mobile?"estado.pedido={empresa:-1,saida:271974,pdv:0}; estado.resumo={saldoRestante:100}; montarPayload=()=>({empresa:-1,saida:271974,pdv:0,valor:'10,00',condicao:'V',dataPgto:'2026-12-25'}); aplicarDetalhe=()=>{};":"estado.pedidoSelecionado={empresa:-1,saida:271974,pdv:0}; estado.resumo={saldoRestante:100}; montarPayloadFormulario=()=>({empresa:-1,saida:271974,pdv:0,valor:'10,00',condicao:'V',dataPgto:'2026-12-25'}); aplicarDetalhePedido=()=>{};");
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

test('a mesma operação pendente pode ser recuperada na tela mobile sem duplicação',async()=>{
 const a=ambiente(),chamadas=[];
 a.sandbox.fetch=async(url,o)=>{chamadas.push({url,body:JSON.parse(o.body)});throw Error('resposta perdida');};
 await a.run('salvarPagamento({preventDefault(){}})');
 const mobile=ambiente(a.storage,true),id=chamadas[0].body.requisicaoId;
 assert.equal(mobile.read('pagamentoPendente().payload.requisicaoId'),id);
 await mobile.run('salvarPagamento({preventDefault(){}})');
 await mobile.run('baixarPedidoParaCredito()');assert.equal(chamadas.length,1);
 mobile.sandbox.fetch=async(url,o)=>{chamadas.push({url,body:JSON.parse(o.body)});return {ok:true,json:async()=>({success:true,data:{reciboOperacao:{requisicaoId:id,codigo:26700},reutilizada:true}})}};
 await mobile.run('executarPagamentoPendente(pagamentoPendente(),true)');
 assert.deepEqual(chamadas[0],chamadas[1]);assert.equal(mobile.read('pagamentoPendente()'),null);
});
test('mobile preserva versão e reenvia exclusão com a mesma chave',async()=>{
 const a=ambiente(new Map(),true),calls=[];
 a.run("estado.pagamentos=[{codigo:123,versaoOperacao:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'}]");
 a.sandbox.fetch=async(url,o)=>{calls.push({url,method:o.method});throw Error('resposta perdida');};
 await a.run('excluirPagamento(123)');const pendente=a.read('pagamentoPendente()');
 assert.equal(pendente.payload.versaoOperacao,'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
 const b=ambiente(a.storage);
 b.sandbox.fetch=async(url,o)=>{calls.push({url,method:o.method});return {ok:true,json:async()=>({success:true,data:{reciboOperacao:{requisicaoId:pendente.payload.requisicaoId,codigo:123},reutilizada:true}})}};
 await b.run('executarPagamentoPendente(pagamentoPendente(),true)');assert.deepEqual(calls[0],calls[1]);assert.equal(b.read('pagamentoPendente()'),null);
});

test('baixa nativa confirma saldo e guarda a mesma requisição para recuperação móvel',async()=>{
 const a=ambiente(new Map(),true),calls=[];
 a.run("estado.financeiroV2=true; estado.resumo.saldoRestante=80;");
 a.sandbox.fetch=async(url,o)=>{calls.push({url,body:JSON.parse(o.body)});throw Error('resposta perdida');};
 await a.run('baixarPedidoParaCredito()');const p=a.read('pagamentoPendente()');assert.equal(p.payload.saldoEsperado,'80.00');assert.equal(p.contexto.url,'/api/legado/pagamentos/baixa-credito');
 const b=ambiente(a.storage);b.sandbox.fetch=async(url,o)=>{calls.push({url,body:JSON.parse(o.body)});return {ok:true,json:async()=>({success:true,data:{reciboOperacao:{requisicaoId:p.payload.requisicaoId,codigo:123},reutilizada:true}})}};
 await b.run('executarPagamentoPendente(pagamentoPendente(),true)');assert.deepEqual(calls[0],calls[1]);assert.equal(b.read('pagamentoPendente()'),null);
});

test('distribuição guarda saldo, ordenação e chave após resposta perdida',async()=>{
 const a=ambiente(new Map(),'distribuir'),calls=[];
 a.sandbox.fetch=async(url,o)=>{calls.push({url,body:JSON.parse(o.body)});throw Error('resposta perdida');};
 await a.run('confirmar()');const p=a.read('pagamentoPendente()');assert.deepEqual(p.payload.pedidos.map(x=>x.saldoEsperado),['50.00','75.00']);assert.equal(p.payload.valor,60);
 await a.run('confirmar()');assert.equal(calls.length,1);
 const b=ambiente(a.storage,'distribuir');b.sandbox.fetch=async(url,o)=>{calls.push({url,body:JSON.parse(o.body)});return {ok:true,json:async()=>({success:true,data:{reciboOperacao:{requisicaoId:p.payload.requisicaoId,codigo:123,acao:'distribuir',cliente:{favorecido:42,nome:'TESTE'},aplicacoes:[{empresa:-1,saida:300002,pdv:0,numero:'20217',valorAplicado:50},{empresa:-1,saida:300003,pdv:0,numero:'20218',valorAplicado:10}]},reutilizada:true}})}};
 await b.run('executarPagamentoPendente(pagamentoPendente(),true)');assert.deepEqual(calls[0],calls[1]);assert.equal(b.read('pagamentoPendente()'),null);
});

test('distribuição vinculada mantém prestação escolhida ao reenviar',async()=>{
 const a=ambiente(new Map(),'distribuir'),calls=[];a.run("estado.adicionarPrestacao=true;estado.prestacaoSelecionadaId='182';estado.prestacoesAbertas=[{id:182,titulo:'Teste'}]");
 a.sandbox.fetch=async(url,o)=>{calls.push({url,body:JSON.parse(o.body)});throw Error('resposta perdida');};await a.run('confirmar()');const p=a.read('pagamentoPendente()');assert.equal(p.payload.prestacaoId,182);assert.equal(p.payload.adicionarPrestacao,true);assert.equal(calls.length,1);
});

test('estorno de grupo conserva recibo original e confirmação entre desktop e mobile',async()=>{
 const a=ambiente(),chamadas=[];a.run("estado.pagamentos=[{codigo:123,distribuicaoNativa:{id:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',valor:60,quantidade:2,prestacaoId:182}}]");
 a.sandbox.fetch=async(url,o)=>{chamadas.push({url,body:JSON.parse(o.body)});throw Error('resposta perdida');};await a.run('estornarDistribuicao(123)');const p=a.read('pagamentoPendente()');assert.equal(p.payload.distribuicaoId,'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');assert.equal(p.payload.confirmarEstorno,true);
 const b=ambiente(a.storage,true);b.sandbox.fetch=async(url,o)=>{chamadas.push({url,body:JSON.parse(o.body)});return {ok:true,json:async()=>({success:true,data:{reciboOperacao:{requisicaoId:p.payload.requisicaoId,codigo:123},reutilizada:true}})}};
 await b.run('executarPagamentoPendente(pagamentoPendente(),true)');assert.deepEqual(chamadas[0],chamadas[1]);assert.equal(b.read('pagamentoPendente()'),null);
});

test('datas dos pagamentos preservam o dia de calendário no desktop e mobile', () => {
 const tzAnterior=process.env.TZ;
 process.env.TZ='America/Sao_Paulo';
 try {
   const desktop=ambiente(),mobile=ambiente(new Map(),true);
   for(const valor of ['2026-12-28','2026-12-28T00:00:00.000Z','2026-12-28 00:00:00']){
     const v=JSON.stringify(valor);
     assert.equal(desktop.run('formatarData('+v+')'),'28/12/2026');
     assert.equal(desktop.run('formatarDataInput('+v+')'),'2026-12-28');
     assert.equal(mobile.run('formatarData('+v+')'),'28/12/2026');
     assert.equal(mobile.run('dataInput('+v+')'),'2026-12-28');
   }
   assert.equal(desktop.run("formatarDataInput(new Date(2026,11,28,23,45))"),'2026-12-28');
 } finally {
   if(tzAnterior===undefined)delete process.env.TZ;
   else process.env.TZ=tzAnterior;
 }
});
