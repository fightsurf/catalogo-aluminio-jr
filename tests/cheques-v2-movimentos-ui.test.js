'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{JSDOM,VirtualConsole}=require('jsdom'),crypto=require('node:crypto');
const html=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/controle-cheques.html'),'utf8');
const script=fs.readFileSync(path.join(__dirname,'../public/js/pedido-requisicao.js'),'utf8');
function assertZebra(w,rows){
 assert.ok(rows.length>=2);
 assert.notEqual(w.getComputedStyle(rows[0]).backgroundColor,w.getComputedStyle(rows[1]).backgroundColor);
 assert.equal(w.getComputedStyle(rows[1]).backgroundColor,'rgb(241, 245, 249)');
}
async function waitFor(fn){
 for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}
 throw Error('Estado da tela não confirmado.');
}
test('Excluir na grade confere os cheques, usa estorno idempotente e preserva histórico, sem Liquidar no modal',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle',runScripts:'outside-only'}),w=dom.window,d=w.document;
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
 const id=crypto.randomUUID(),tokenLegacy=crypto.randomUUID(),version=crypto.randomUUID();
 const groups=[
  {id:'2431',date:'2026-12-25',supplier:'Fornecedor A',count:1,total:10,nativo:true,encaminhamentoId:id,estornadoEm:null,podeEstornar:true,prestacaoVinculada:{id:1,titulo:'Prestação teste',valorTotal:10}},
  {id:'2430',date:'2026-12-24',supplier:'Fornecedor B',count:2,total:20,nativo:false,encaminhamentoId:null,estornadoEm:null,podeEstornar:true},
  {id:'2429',date:'2026-12-23',supplier:'Fornecedor C',count:1,total:10,nativo:false,encaminhamentoId:null,estornadoEm:null,podeEstornar:true},
  {id:'2428',date:'2026-12-22',supplier:'Fornecedor D',count:1,total:10,nativo:true,encaminhamentoId:crypto.randomUUID(),estornadoEm:null,podeEstornar:false,motivoBloqueio:'Há cheque liquidado.'}
 ];
 const cheque={codigo:27001,numeroCheque:'123',titularCheque:'Titular',cliente:'Cliente',valor:10,pago:'C',versaoOperacao:version};
 const writes=[],reads=[];
 let falharEstorno=true;
 const reply=(data,ok=true)=>({ok,json:async()=>data});
 w.fetch=async(url,init={})=>{
  if(init.method==='POST'){
   const p=JSON.parse(init.body);writes.push({url,p});
   assert.match(url,/\/estornar$/);
   const group=groups.find(g=>url.endsWith('/'+g.id+'/estornar'));
   assert.ok(group);
   if(falharEstorno){falharEstorno=false;throw Error('timeout simulado');}
   group.estornadoEm='2026-12-25T14:00:00Z';group.motivoEstorno=p.motivo;
   return reply({success:true,dados:{acao:'estornar_encaminhamento',codigo:Number(group.id),requisicaoId:p.requisicaoId,encaminhamentoId:p.encaminhamentoId,quantidade:group.count,valorTotal:group.total}});
  }
  reads.push(url);
  if(url.includes('/encaminhamentos/2431'))return reply({success:true,dados:[cheque],nextOffset:null,estornado:Boolean(groups[0].estornadoEm),escritaHabilitada:!groups[0].estornadoEm,validacaoEstorno:{podeEstornar:true,encaminhamentoId:id,quantidade:1,valorTotal:10}});
  if(url.includes('/encaminhamentos/2430')){
   const offset=new URL(url,'https://teste.local').searchParams.get('offset');
   return reply({success:true,dados:[{...cheque,codigo:offset==='0'?27003:27004,versaoOperacao:null}],nextOffset:offset==='0'?1:null,estornado:false,escritaHabilitada:false,validacaoEstorno:offset==='0'?{podeEstornar:true,encaminhamentoId:tokenLegacy,quantidade:2,valorTotal:20}:undefined});
  }
  if(url.includes('/encaminhamentos/2429'))return reply({success:true,dados:[{...cheque,codigo:27005,versaoOperacao:null}],nextOffset:null,estornado:false,validacaoEstorno:{podeEstornar:false,motivoBloqueio:'Há vínculo financeiro incompatível.'}});
  if(url.includes('/encaminhamentos'))return reply({success:true,escritaHabilitada:true,dados:groups,nextCursor:null});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);
 w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>d.querySelector('[data-forward]'));
 assertZebra(w,d.querySelectorAll('#forward-body>tr'));
 assert.equal(d.querySelector('[data-excluir="2431"]').textContent,'Excluir');
 assert.equal(d.querySelector('[data-excluir="2428"]').disabled,true);
 assert.match(d.querySelector('[data-excluir="2428"]').title,/liquidado/);

 d.querySelector('[data-forward="2431"]').click();
 await waitFor(()=>d.querySelector('#forward-detail tbody')?.textContent.includes('123'));
 assert.equal(d.querySelector('[data-liquidar-grupo]'),null);
 assert.equal(d.querySelector('[data-estornar]'),null);
 assert.doesNotMatch(d.querySelector('#forward-detail').textContent,/O estorno devolve|Estornar encaminhamento|Liquidar/);
 assert.equal(d.querySelector('#forward-detail table thead tr').cells.length,6);
 d.querySelector('[data-close="forward-dialog"]').click();

 d.querySelector('[data-excluir="2431"]').click();
 await waitFor(()=>d.querySelector('#movimento-dialog').open);
 assert.equal(d.querySelector('#movimento-title').textContent,'Excluir encaminhamento');
 assert.match(d.querySelector('#movimento-resumo').textContent,/prestação vinculada/);
 assert.ok(reads.some(url=>url.includes('/encaminhamentos/2431?offset=0&validarEstorno=1')));
 assert.equal(writes.length,0,'conferência não pode gravar');
 d.querySelector('#movimento-confirmar').click();
 assert.equal(writes.length,0,'motivo obrigatório antes da exclusão');
 d.querySelector('#movimento-motivo').value='Devolução do grupo ao caixa';
 d.querySelector('#movimento-confirmar').click();await waitFor(()=>d.querySelector('#movimento-confirmar').textContent==='Reenviar mesma requisição');
 assert.equal(writes.length,1);assert.equal(writes[0].p.encaminhamentoId,id);assert.equal(writes[0].p.quantidadeEsperada,1);
 assert.equal(d.querySelector('#movimento-motivo').disabled,true);
 d.querySelector('#movimento-confirmar').click();await waitFor(()=>!d.querySelector('#movimento-dialog').open&&d.querySelector('#forward-body').textContent.includes('Estornado'));
 assert.deepEqual(writes[0],writes[1]);assert.equal(w.sessionStorage.getItem('ajr.cheques.movimento.pendente'),null);
 assert.equal(d.querySelector('[data-excluir="2431"]'),null);
 d.querySelector('[data-forward="2431"]').click();await waitFor(()=>d.querySelector('#forward-detail').textContent.includes('comprovante e os itens originais'));
 assert.equal(d.querySelector('[data-estornar]'),null);assert.equal(d.querySelector('[data-liquidar-grupo]'),null);d.querySelector('[data-close="forward-dialog"]').click();

 d.querySelector('[data-excluir="2430"]').click();await waitFor(()=>d.querySelector('#movimento-dialog').open);
 assert.ok(reads.some(url=>url.includes('/encaminhamentos/2430?offset=1')));
 assert.equal(writes.length,2);
 d.querySelector('#movimento-motivo').value='Devolução histórica ao caixa';
 d.querySelector('#movimento-confirmar').click();await waitFor(()=>writes.length===3&&!d.querySelector('#movimento-dialog').open);
 assert.equal(writes[2].url,'/api/legado/cheques/encaminhamentos/2430/estornar');
 assert.equal(writes[2].p.encaminhamentoId,tokenLegacy);assert.equal(writes[2].p.quantidadeEsperada,2);assert.equal(writes[2].p.valorEsperado,'20.00');
 await waitFor(()=>d.querySelector('[data-excluir="2430"]')===null);
 d.querySelector('[data-excluir="2429"]').click();
 await waitFor(()=>d.querySelector('[data-excluir="2429"]').disabled&&d.querySelector('[data-excluir="2429"]').title.includes('incompatível'));
 assert.equal(d.querySelector('#movimento-dialog').open,false);
 assert.equal(writes.length,3,'grupo histórico incompatível não pode gravar');
});


test('encaminhamento em página própria: desconto opcional, escolha explícita da prestação e bloqueio de excedente',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle/preparar',runScripts:'outside-only',virtualConsole:new VirtualConsole()}),w=dom.window,d=w.document;
 t.after(()=>w.close());w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
 const writes=[],consultas=[],available={codigo:27002,numeroCheque:'123',titularCheque:'Titular',valor:10,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()};
 const reply=data=>({ok:true,json:async()=>data});
 w.fetch=async(url,init={})=>{
  consultas.push(url);
  if(init.method==='POST'){const p=JSON.parse(init.body);writes.push(p);return reply({success:true,dados:{codigo:2433,requisicaoId:p.requisicaoId,quantidade:1,valorTotal:10,fornecedorPostgres:{id:Number(p.fornecedorPostgresId)},prestacaoVinculada:{id:p.prestacaoId,valorTotal:10}}});}
  if(url.endsWith('/fornecedores-postgres/1/prestacoes'))return reply({success:true,mapeado:true,dados:[{id:182,titulo:'Pequena',saldo:'5.00'},{id:183,titulo:'Aberta',saldo:'50.00'}]});
  if(url.endsWith('/encaminhamentos/fornecedores-postgres'))return reply({success:true,escritaHabilitada:true,dados:[{id:1,nome:'Fornecedor A'}]});
  if(url.includes('/encaminhamentos'))return reply({success:true,escritaHabilitada:true,dados:[],nextCursor:null});
  if(url.endsWith('/cheques/disponiveis'))return reply({success:true,dados:[available],total:1,valorTotal:10});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>!d.querySelector('#draft-supplier').disabled&&d.querySelector('[data-choose]'));
 const choose=(id,v)=>{const x=d.querySelector(id);x.value=v;x.dispatchEvent(new w.Event('change',{bubbles:true}));};
 assert.equal(d.querySelector('#draft-page').hidden,false);assert.equal(d.querySelector('#forward-main').hidden,true);assert.equal(d.querySelector('dialog#draft-dialog'),null);
 assert.equal(d.querySelector('#draft-prestacao-field').hidden,true);assert.equal(d.querySelector('#draft-description').closest('.field').hidden,false);
 assert.equal(d.querySelector('#back-to-control').getAttribute('href'),'/cheques/controle');
 choose('#draft-supplier','1');
 assert.equal(consultas.filter(x=>x.endsWith('/prestacoes')).length,0);
 d.querySelector('[data-choose]').click();assert.equal(d.querySelector('#draft-save').disabled,false,'encaminhamento sem prestação é modo padrão');
 d.querySelector('#draft-prestacao-toggle').click();assert.equal(d.querySelector('#draft-prestacao-field').hidden,false);
 await waitFor(()=>!d.querySelector('#draft-prestacao').disabled);
 assert.equal(d.querySelector('#draft-save').disabled,true);
 d.querySelector('#draft-prestacao-toggle').click();assert.equal(d.querySelector('#draft-prestacao-field').hidden,true);assert.equal(d.querySelector('#draft-save').disabled,false);
 d.querySelector('#draft-prestacao-toggle').click();await waitFor(()=>!d.querySelector('#draft-prestacao').disabled);
 choose('#draft-prestacao','182');assert.equal(d.querySelector('#draft-save').disabled,true);
 choose('#draft-prestacao','183');assert.equal(d.querySelector('#draft-save').disabled,false);
 d.querySelector('#draft-save').click();await waitFor(()=>writes.length===1&&!!w.sessionStorage.getItem('ajr.cheques.encaminhamento.confirmado'));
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
 assert.equal(d.querySelector('.header-actions #open-draft').getAttribute('href'),'/cheques/controle/preparar');
 assert.equal(d.querySelector('#draft-page').hidden,true);
 assert.equal(table.closest('.tablebox'),null,'Últimos encaminhamentos sem scroll próprio');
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
  {codigo:27002,numeroCheque:'1001',numeroPedido:'0020100',titularCheque:'Titular disponível',cliente:'Cliente A',dataVencimento:'2026-12-31',valor:10.01,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()},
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
 assertZebra(w,tbody.rows);
 assert.equal(tbody.closest('table').querySelector('th').textContent,'Número do pedido');
 assert.equal(tbody.rows[0].cells[0].textContent,'0020100');
 assert.equal(tbody.rows[0].cells.length,6);
 assert.match(tbody.textContent,/Titular disponível/);
 assert.match(d.querySelector('#available-count').textContent,/\b2\b/);
 assert.match(d.querySelector('#available-total').textContent,/R\$\s*30,03/);
 assert.equal(dialog.querySelector('[data-choose], [data-liquidar-disponivel], [data-estornar], [data-unselect], [type=checkbox]'),null);
 assert.equal(chamadas.filter(x=>x.url.endsWith('/cheques/disponiveis')).length,1);
 d.querySelector('[data-close="available-dialog"]').click();
 assert.equal(dialog.open,false);
 const preparo=new JSDOM(html,{url:'https://teste.local/cheques/controle/preparar',runScripts:'outside-only'}),pw=preparo.window,pd=pw.document;
 t.after(()=>pw.close());pw.fetch=w.fetch;
 pw.eval(script);pw.eval([...pd.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>pd.querySelector('[data-choose="27002"]')&&!pd.querySelector('#draft-supplier').disabled);
 assert.equal(pd.querySelector('#draft-page').hidden,false);
 assertZebra(pw,pd.querySelectorAll('#draft-choices>label.choice'));
 assert.deepEqual([...pd.querySelector('.choice-head').children].map(x=>x.textContent),['','Titular / cheque','Cliente','Data de vencimento','Valor']);
 const first=pd.querySelector('[data-choose="27002"]').closest('label.choice'),due=first.querySelector('.due-date');
 assert.match(due.textContent,/31\/12\/2026$/);
 assert.equal(due.previousElementSibling.classList.contains('owner'),true);
 assert.equal(due.nextElementSibling.classList.contains('num'),true);
 assert.match(pd.querySelector('[data-choose="27003"]').closest('label.choice').querySelector('.due-date').textContent,/-$/);
 assert.equal(pd.querySelector('[data-choose="27002"]').disabled,false);
 const historico=pd.querySelector('[data-choose="27003"]');
 assert.equal(historico.disabled,true,'histórico sem token de encaminhamento não pode ser selecionado');
 assert.equal(pd.querySelector('[data-liquidar-disponivel]'),null);
 assert.equal(pd.querySelector('#draft-search'),null);
 assert.match(pd.querySelector('#draft-total').textContent,/R\$\s*30,03/);
 assert.equal(pd.querySelector('#draft-choices').nextElementSibling.contains(pd.querySelector('#draft-total')),true);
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

test('preparação sem prestação: todos os cheques, nomes ordenados e token histórico preservado',async t=>{
 const dom=new JSDOM(html,{url:'https://teste.local/cheques/controle/preparar',runScripts:'outside-only',virtualConsole:new VirtualConsole()}),w=dom.window,d=w.document;
 t.after(()=>w.close());Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
 const token=crypto.randomUUID(),rows=Array.from({length:105},(_,i)=>({codigo:27000+i,numeroCheque:String(i),valor:10,pago:'N',disponivelEncaminhamento:true,versaoOperacao:crypto.randomUUID()}));
 rows[104].versaoOperacao=null;rows[104].versaoEncaminhamento=token;rows[104].dataVencimento='2027-01-02';
 const writes=[],consultas=[];const reply=data=>({ok:true,json:async()=>({success:true,...data})});
 w.fetch=async(url,init={})=>{
  consultas.push(url);
  if(init.method==='POST'){
   const p=JSON.parse(init.body);writes.push(p);return reply({dados:{codigo:2433,requisicaoId:p.requisicaoId,quantidade:1,valorTotal:10,fornecedorPostgres:{id:Number(p.fornecedorPostgresId)}}});
  }
  if(url.endsWith('/cheques/disponiveis'))return reply({dados:rows,total:105,valorTotal:1050});
  if(url.endsWith('/encaminhamentos/fornecedores-postgres'))return reply({dados:[{id:2,nome:'Zélia',abertas:5},{id:1,nome:'Álvaro',abertas:0},{id:2,nome:'Zélia',abertas:2},{id:3,nome:'Bruno',abertas:3}],escritaHabilitada:true});
  throw Error('URL inesperada '+url);
 };
 w.eval(script);w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
 await waitFor(()=>d.querySelectorAll('[data-choose]').length===105&&!d.querySelector('#draft-supplier').disabled);
 assert.deepEqual([...d.querySelectorAll('#draft-supplier option')].slice(1).map(x=>x.textContent),['Álvaro','Bruno','Zélia']);
 assert.equal(d.querySelector('#draft-search'),null);assert.equal(d.querySelector('[data-liquidar-disponivel]'),null);
 assert.match(d.querySelector('#draft-total').textContent,/R\$\s*1\.050,00/);
 assert.equal(d.querySelector('#draft-prestacao-field').hidden,true);
 const supplier=d.querySelector('#draft-supplier');supplier.value='2';supplier.dispatchEvent(new w.Event('change',{bubbles:true}));
 const historical=d.querySelector('[data-choose="27104"]');assert.equal(historical.disabled,false);historical.click();
 const chip=d.querySelector('#draft-selected .chip');
 assert.equal(w.getComputedStyle(chip.querySelector('.chip-number')).fontWeight,'400');
 assert.equal(w.getComputedStyle(chip.querySelector('strong')).fontWeight,'700');
 assert.equal(chip.querySelector('strong').nextElementSibling.classList.contains('chip-due'),true);
 assert.match(chip.querySelector('.chip-due').textContent,/02\/01\/2027$/);
 assert.equal(w.getComputedStyle(chip.querySelector('.chip-due')).fontWeight,'400');
 assert.equal(chip.dataset.unselect,'27104');
 assert.equal(w.getComputedStyle(chip).whiteSpace,'nowrap');
 assert.match(d.querySelector('#draft-sum').textContent,/R\$\s*10,00/);assert.match(d.querySelector('#draft-total').textContent,/R\$\s*1\.050,00/);
 assert.equal(d.querySelector('#draft-save').disabled,false);d.querySelector('#draft-save').click();
 await waitFor(()=>writes.length===1&&!!w.sessionStorage.getItem('ajr.cheques.encaminhamento.confirmado'));
 assert.equal(writes[0].fornecedorPostgresId,'2');assert.equal(writes[0].confirmarSemPrestacao,true);assert.equal(writes[0].prestacaoId,undefined);
 assert.deepEqual(writes[0].cheques,[{codigo:27104,versaoOperacao:token,valorEsperado:'10.00'}]);
 assert.equal(consultas.filter(x=>x.endsWith('/prestacoes')).length,0);
});
