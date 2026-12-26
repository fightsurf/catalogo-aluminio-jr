'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const PedidoRequisicao=require('../public/js/pedido-requisicao');
const codigo=fs.readFileSync(path.join(__dirname,'../views/legado/pedidos-insercao-mobile/pedidos-insercao-mobile.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
function storage(){const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};}
async function tela(sessionStorage){
 const els=new Map();
 const el=id=>{if(!els.has(id))els.set(id,{value:'',style:{},innerHTML:'',handlers:{},classList:{toggle(){},add(){},remove(){}},addEventListener(n,f){this.handlers[n]=f},querySelectorAll(){return []}});return els.get(id);};
 const sandbox={PedidoRequisicao,window:{location:{search:'?carrada=1717'},confirm:()=>true,crypto:require('node:crypto').webcrypto,sessionStorage},document:{getElementById:el,querySelectorAll:()=>[]},URLSearchParams,console,setTimeout,clearTimeout,fetch:async()=>({ok:true,json:async()=>({data:[]})})};
 vm.createContext(sandbox);vm.runInContext(codigo,sandbox);await new Promise(setImmediate);
 const run=texto=>vm.runInContext(texto,sandbox);
 return {el,sandbox,run,read:texto=>JSON.parse(run('JSON.stringify('+texto+')'))};
}
test('mobile conserva pedido ao recarregar a aba, reenvia payload original e não envia WhatsApp novamente',async()=>{
 const st=storage(),t=await tela(st);
 t.run("clienteSelecionado={favorecido:42,nome:'CLIENTE'}; vendedores=[{favorecido:7,nome:'VENDEDOR'}]; vendedorPedido.value='7'; itensPedido=[{produto_id:1,nome:'PRODUTO',quantidade:2,preco:35}]; obsPedido.value='original';");
 let original;
 t.sandbox.fetch=async(_url,o)=>{original=JSON.parse(o.body);throw Error('rede');};
 await t.run('salvarPedido()');
 assert.equal(t.read('salvamentoIncerto'),true);
 assert.equal(original.aviso_whatsapp_carrada,true);
 const nova=await tela(st),chamadas=[];
 assert.equal(nova.read('salvamentoIncerto'),true);
 assert.equal(nova.el('btnSalvar').disabled,true);
 nova.sandbox.fetch=async(url,o)=>{chamadas.push(url);assert.deepEqual(JSON.parse(o.body),original);return {ok:true,status:200,json:async()=>({reutilizada:true,pedido:{idMestre:123,numero:'0000123',total:70},carradaVinculada:{sucesso:true,codigo:1717},avisoWhatsappCarrada:{status:'nao_enviado'}})}};
 await nova.run('salvarPedido(true)');
 assert.deepEqual(chamadas,['/api/legado/pedidos-insercao-v2']);
 assert.equal(nova.read('ultimoPedidoSalvo.cliente.nome'),'CLIENTE');
 assert.equal(nova.read('ultimoPedidoSalvo.obs'),'original');
 assert.equal(nova.read('controleRequisicao.obter()'),null);
 assert.equal(nova.read('salvamentoIncerto'),false);
});
test('sem armazenamento ou com pendência divergente não cria outra requisição',()=>{
 let a=storage();const ambiente={sessionStorage:a,crypto:require('node:crypto').webcrypto},c=PedidoRequisicao.criar(ambiente);
 const r=c.iniciar({itens:[1]},{clienteEnviado:{nome:'teste'}});
 assert.throws(()=>c.iniciar({itens:[2]},{}),/pendente/);
 assert.throws(()=>c.concluir(require('node:crypto').randomUUID()),/divergente/);
 assert.equal(c.obter().payload.requisicaoId,r.payload.requisicaoId);
 c.concluir(r.payload.requisicaoId);assert.equal(c.obter(),null);
 ambiente.sessionStorage={getItem:()=>null,setItem:()=>{throw Error('armazenamento indisponível');}};
 assert.throws(()=>c.iniciar({itens:[1]},{}),/indisponível/);
});
