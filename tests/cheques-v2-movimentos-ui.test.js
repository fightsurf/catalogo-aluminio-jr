'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom'),crypto=require('node:crypto');
const html=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/controle-cheques.html'),'utf8');
const script=fs.readFileSync(path.join(__dirname,'../public/js/pedido-requisicao.js'),'utf8');
async function waitFor(fn){
 for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}
 throw Error('Estado da tela não confirmado.');
}
test('estorno e liquidação: tela usa versão/recibo, retoma a mesma requisição e preserva histórico',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/legado/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
 const id=crypto.randomUUID(),version=crypto.randomUUID(),groups=[{id:'2431',date:'2026-12-25',supplier:'Fornecedor A',count:1,total:10,nativo:true,encaminhamentoId:id,estornadoEm:null}];
 const cheque={codigo:27001,numeroCheque:'123',titularCheque:'Titular',cliente:'Cliente',valor:10,pago:'C',versaoOperacao:version};
 const available={...cheque,codigo:27002,pago:'N',disponivelEncaminhamento:true};
 const writes=[];
 let falharEstorno=true;
 const reply=(data,ok=true)=>({ok,json:async()=>data});
 w.fetch=async(url,init={})=>{
  if(init.method==='POST'){
   const p=JSON.parse(init.body);writes.push({url,p});
   if(url.endsWith('/estornar')){
    if(falharEstorno){falharEstorno=false;throw Error('timeout simulado');}
    groups[0].estornadoEm='2026-12-25T14:00:00Z';groups[0].motivoEstorno=p.motivo;
    return reply({success:true,dados:{acao:'estornar_encaminhamento',codigo:2431,requisicaoId:p.requisicaoId,encaminhamentoId:id,quantidade:1,valorTotal:10}});
   }
   return reply({success:true,dados:{acao:'liquidar_cheque',codigo:Number(url.split('/').at(-2)),requisicaoId:p.requisicaoId,valorTotal:10,pago:'S',dataPgto:p.dataPgto}});
  }
  if(url.includes('/encaminhamentos/fornecedores'))return reply({success:true,escritaHabilitada:true,dados:[{id:1,nome:'Fornecedor A'}]});
  if(url.includes('/encaminhamentos/2431'))return reply({success:true,dados:[cheque],nextOffset:null,estornado:Boolean(groups[0].estornadoEm),escritaHabilitada:!groups[0].estornadoEm});
  if(url.includes('/encaminhamentos'))return reply({success:true,escritaHabilitada:true,dados:groups,nextCursor:null});
  if(url.includes('/cheques?pago=N'))return reply({success:true,dados:[available],total:1});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);
 w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>d.querySelector('[data-forward]'));
 d.querySelector('[data-forward]').click();await waitFor(()=>d.querySelector('[data-estornar]'));
 assert.equal(d.querySelector('[data-liquidar-grupo]').dataset.liquidarGrupo,'27001');
 d.querySelector('[data-estornar]').click();assert.equal(d.querySelector('#movimento-dialog').open,true);
 d.querySelector('#movimento-motivo').value='Devolução do grupo ao caixa';
 d.querySelector('#movimento-confirmar').click();await waitFor(()=>d.querySelector('#movimento-confirmar').textContent==='Reenviar mesma requisição');
 assert.equal(writes.length,1);assert.equal(writes[0].p.encaminhamentoId,id);assert.equal(writes[0].p.quantidadeEsperada,1);
 assert.equal(d.querySelector('#movimento-motivo').disabled,true);
 d.querySelector('#movimento-confirmar').click();await waitFor(()=>!d.querySelector('#movimento-dialog').open&&d.querySelector('#forward-body').textContent.includes('Estornado'));
 assert.deepEqual(writes[0],writes[1]);assert.equal(w.sessionStorage.getItem('ajr.cheques.movimento.pendente'),null);
 d.querySelector('[data-forward]').click();await waitFor(()=>d.querySelector('#forward-detail').textContent.includes('comprovante e os itens originais'));
 assert.equal(d.querySelector('[data-estornar]'),null);assert.equal(d.querySelector('[data-liquidar-grupo]'),null);d.querySelector('[data-close="forward-dialog"]').click();
 d.querySelector('#open-draft').click();await waitFor(()=>d.querySelector('[data-liquidar-disponivel]'));
 d.querySelector('[data-liquidar-disponivel]').click();assert.equal(d.querySelector('#movimento-title').textContent,'Liquidar cheque');
 d.querySelector('#movimento-data').value='2026-12-25';d.querySelector('#movimento-confirmar').click();await waitFor(()=>writes.length===3&&!d.querySelector('#movimento-dialog').open);
 assert.equal(writes[2].url,'/api/legado/cheques/27002/liquidar');assert.equal(writes[2].p.versaoOperacao,version);assert.equal(writes[2].p.situacaoEsperada,'N');assert.equal(writes[2].p.valorEsperado,'10.00');assert.equal(writes[2].p.confirmarLiquidacao,true);
});


test('encaminhamento exige escolha explícita, bloqueia excedente e confirma prestação',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/legado/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
 const writes=[],available={codigo:27002,numeroCheque:'123',titularCheque:'Titular',valor:10,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()};
 const reply=data=>({ok:true,json:async()=>data});
 w.fetch=async(url,init={})=>{
  if(init.method==='POST'){const p=JSON.parse(init.body);writes.push(p);return reply({success:true,dados:{codigo:2433,requisicaoId:p.requisicaoId,quantidade:1,valorTotal:10,fornecedorPostgres:{id:Number(p.fornecedorPostgresId)},prestacaoVinculada:{id:p.prestacaoId,valorTotal:10}}});}
  if(url.endsWith('/fornecedores-postgres/1/prestacoes'))return reply({success:true,mapeado:true,dados:[{id:182,titulo:'Pequena',saldo:'5.00'},{id:183,titulo:'Aberta',saldo:'50.00'}]});
  if(url.endsWith('/encaminhamentos/fornecedores-postgres'))return reply({success:true,escritaHabilitada:true,dados:[{id:1,nome:'Fornecedor A'}]});
  if(url.includes('/encaminhamentos'))return reply({success:true,escritaHabilitada:true,dados:[],nextCursor:null});
  if(url.includes('/cheques?pago=N'))return reply({success:true,dados:[available],total:1});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 d.querySelector('#open-draft').click();await waitFor(()=>!d.querySelector('#draft-supplier').disabled&&d.querySelector('[data-choose]'));
 const choose=(id,v)=>{const x=d.querySelector(id);x.value=v;x.dispatchEvent(new w.Event('change',{bubbles:true}));};
 choose('#draft-supplier','1');await waitFor(()=>!d.querySelector('#draft-prestacao').disabled);
 d.querySelector('[data-choose]').click();assert.equal(d.querySelector('#draft-save').disabled,true);
 choose('#draft-prestacao','182');assert.equal(d.querySelector('#draft-save').disabled,true);
 choose('#draft-prestacao','183');assert.equal(d.querySelector('#draft-save').disabled,false);
 d.querySelector('#draft-save').click();await waitFor(()=>writes.length===1&&!d.querySelector('#draft-dialog').open);
 assert.equal(writes[0].fornecedorPostgresId,'1');assert.equal(writes[0].prestacaoId,183);assert.equal(writes[0].saldoEsperado,'50.00');assert.equal(writes[0].confirmarSemPrestacao,undefined);
});
