'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM}=require('jsdom'),crypto=require('node:crypto');
const html=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/controle-cheques.html'),'utf8');
const script=fs.readFileSync(path.join(__dirname,'../public/js/pedido-requisicao.js'),'utf8');
async function waitFor(fn){
 for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}
 throw Error('Estado da tela não confirmado.');
}
test('estorno e liquidação: tela usa versão/recibo, retoma a mesma requisição e preserva histórico',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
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
  if(url.endsWith('/cheques/disponiveis'))return reply({success:true,dados:[available],total:1,valorTotal:10});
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
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
 const writes=[],available={codigo:27002,numeroCheque:'123',titularCheque:'Titular',valor:10,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()};
 const reply=data=>({ok:true,json:async()=>data});
 w.fetch=async(url,init={})=>{
  if(init.method==='POST'){const p=JSON.parse(init.body);writes.push(p);return reply({success:true,dados:{codigo:2433,requisicaoId:p.requisicaoId,quantidade:1,valorTotal:10,fornecedorPostgres:{id:Number(p.fornecedorPostgresId)},prestacaoVinculada:{id:p.prestacaoId,valorTotal:10}}});}
  if(url.endsWith('/fornecedores-postgres/1/prestacoes'))return reply({success:true,mapeado:true,dados:[{id:182,titulo:'Pequena',saldo:'5.00'},{id:183,titulo:'Aberta',saldo:'50.00'}]});
  if(url.endsWith('/encaminhamentos/fornecedores-postgres'))return reply({success:true,escritaHabilitada:true,dados:[{id:1,nome:'Fornecedor A'}]});
  if(url.includes('/encaminhamentos'))return reply({success:true,escritaHabilitada:true,dados:[],nextCursor:null});
  if(url.endsWith('/cheques/disponiveis'))return reply({success:true,dados:[available],total:1,valorTotal:10});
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


test('controle lista apenas os 30 últimos encaminhamentos, sem código e sem paginação principal',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const chamadas=[],grupos=Array.from({length:35},(_,i)=>({id:String(1000-i),date:'2026-12-25',supplier:'Fornecedor '+i,count:1,total:10,nativo:true}));
 w.fetch=async(url,init={})=>{
  chamadas.push({url,method:init.method||'GET'});
  assert.equal(init.method||'GET','GET');
  if(url.includes('/encaminhamentos/1000'))return {ok:true,json:async()=>({success:true,dados:[{codigo:42,numeroCheque:'123',titularCheque:'Titular',valor:10,pago:'C'}],nextOffset:null,escritaHabilitada:false})};
  const requisicao=new URL(url,'https://teste.local');
  assert.equal(requisicao.pathname,'/api/legado/cheques/encaminhamentos');
  assert.equal(requisicao.searchParams.get('limite'),'30');
  return {ok:true,json:async()=>({success:true,dados:grupos.slice(0,30),nextCursor:'971',escritaHabilitada:false})};
 };
 w.eval(script);w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>d.querySelectorAll('#forward-body [data-forward]').length===30);
 const tbody=d.querySelector('#forward-body'),table=tbody.closest('table');
 const colunas=[...table.querySelectorAll('thead th')].map(x=>x.textContent.trim());
 assert.ok(!colunas.some(x=>/^código$/i.test(x)),'Código não é coluna da tela principal');
 assert.equal(tbody.rows.length,30);
 assert.equal(tbody.querySelector('[data-forward]').dataset.forward,'1000');
 assert.equal(tbody.querySelectorAll('[data-forward]')[29].dataset.forward,'971');
 assert.ok([...tbody.rows].every(row=>row.cells.length===colunas.length));
 assert.equal(d.querySelector('[data-more-forward]'),null);
 assert.equal(d.querySelector('#refresh'),null);
 assert.ok(d.querySelector('.header-actions #open-draft'),'Preparar encaminhamento ocupa o cabeçalho');
 assert.ok(d.querySelector('#open-available'),'Botão Cheques disponíveis está presente');
 assert.equal(chamadas.length,1);
 tbody.querySelector('[data-forward]').click();
 await waitFor(()=>d.querySelector('#forward-detail tbody')?.textContent.includes('123'));
 assert.equal(d.querySelector('#forward-dialog').open,true);
 assert.equal(chamadas.length,2);
});

test('Cheques disponíveis lista todos, com quantidade e saldo, sem gravar; preparação usa a mesma consulta',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const atuais=[
  {codigo:27002,numeroCheque:'1001',titularCheque:'Titular disponível',cliente:'Cliente A',valor:10.01,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()},
  {codigo:27003,numeroCheque:'1002',titularCheque:'Titular histórico',cliente:'Cliente B',valor:20.02,pago:'N',disponivelEncaminhamento:false,versaoOperacao:null},
 ];
 const chamadas=[];
 w.fetch=async(url,init={})=>{
  chamadas.push({url,method:init.method||'GET'});
  assert.equal(init.method||'GET','GET','consulta ou abertura de modal não pode gravar');
  const reply=data=>({ok:true,json:async()=>({success:true,...data})});
  if(url.endsWith('/cheques/disponiveis'))return reply({dados:atuais,total:2,valorTotal:30.03});
  if(url.endsWith('/encaminhamentos/fornecedores-postgres'))return reply({dados:[{id:1,nome:'Fornecedor A'}],escritaHabilitada:true});
  if(url.includes('/encaminhamentos?'))return reply({dados:[],nextCursor:null,escritaHabilitada:true});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>d.querySelector('#forward-body').textContent.includes('Nenhum encaminhamento'));
 assert.equal(chamadas.filter(x=>x.url.endsWith('/cheques/disponiveis')).length,0);
 d.querySelector('#open-available').click();
 await waitFor(()=>d.querySelector('#available-body').textContent.includes('Titular histórico'));
 const dialog=d.querySelector('#available-dialog'),tbody=d.querySelector('#available-body');
 assert.equal(dialog.open,true);
 assert.equal(tbody.rows.length,2);
 assert.match(tbody.textContent,/Titular disponível/);
 assert.match(d.querySelector('#available-count').textContent,/\b2\b/);
 assert.match(d.querySelector('#available-total').textContent,/R\$\s*30,03/);
 assert.equal(dialog.querySelector('[data-choose], [data-liquidar-disponivel], [data-estornar], [data-unselect], [type=checkbox]'),null);
 assert.equal(chamadas.filter(x=>x.url.endsWith('/cheques/disponiveis')).length,1);
 d.querySelector('[data-close="available-dialog"]').click();
 assert.equal(dialog.open,false);
 d.querySelector('#open-draft').click();
 await waitFor(()=>d.querySelector('[data-choose="27002"]')&&!d.querySelector('#draft-supplier').disabled);
 assert.equal(d.querySelector('#draft-dialog').open,true);
 assert.equal(d.querySelector('[data-choose="27002"]').disabled,false);
 const historico=d.querySelector('[data-choose="27003"]');
 if(historico)assert.equal(historico.disabled,true,'cheque histórico sem versão não pode ser encaminhado');
 assert.equal(d.querySelector('[data-liquidar-disponivel="27003"]'),null);
 assert.ok(chamadas.filter(x=>x.url.endsWith('/cheques/disponiveis')).length>=1);
 assert.equal(chamadas.filter(x=>x.method!=='GET').length,0);
});


test('consulta de cheques rejeita totais divergentes e não mostra saldo parcial',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 let consultas=0;
 w.fetch=async(url,init={})=>{
  assert.equal(init.method||'GET','GET');
  const reply=data=>({ok:true,json:async()=>({success:true,...data})});
  if(url.endsWith('/cheques/disponiveis')){
   consultas++;
   const dados=[{codigo:27002,numeroCheque:'1001',titularCheque:'Titular disponível',valor:10,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()}];
   if(consultas===1)return reply({dados,total:2,valorTotal:10});
   if(consultas===2)return reply({dados,total:1,valorTotal:20});
   return reply({dados,total:1,valorTotal:10});
  }
  if(url.includes('/encaminhamentos?'))return reply({dados:[],nextCursor:null,escritaHabilitada:true});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>d.querySelector('#forward-body').textContent.includes('Nenhum encaminhamento'));
 for(let i=0;i<2;i++){
  d.querySelector('#open-available').click();
  await waitFor(()=>d.querySelector('#available-status').classList.contains('error'));
  assert.equal(d.querySelector('#available-body').rows.length,0);
  assert.equal(d.querySelector('#available-count').textContent,'');
  assert.equal(d.querySelector('#available-total').textContent,'—');
  d.querySelector('[data-close="available-dialog"]').click();
 }
 d.querySelector('#open-available').click();
 await waitFor(()=>d.querySelector('#available-body').textContent.includes('Titular disponível'));
 assert.equal(consultas,3);
 assert.match(d.querySelector('#available-total').textContent,/R\$\s*10,00/);
 assert.equal(d.querySelector('#available-status').classList.contains('error'),false);
});
