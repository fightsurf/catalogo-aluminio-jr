'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { JSDOM } = require('jsdom');
const raiz = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(raiz, 'views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
const script = fs.readFileSync(path.join(raiz, 'public/js/pedido-requisicao.js'), 'utf8');
const base = '/api/legado/clientes-creditos/123';
const chavePendente = 'ajr.credito.cliente.pendente';
const resposta = data => ({ ok:true,status:200,json:async()=>({success:true,data}) });
const cheque = (numeroCheque,valor,titularCheque='Titular Teste',dataVencimento='2027-01-15') => ({numeroCheque,valor,titularCheque,dataVencimento});

async function ambiente(t, opcoes={}){
  const dom = new JSDOM(html,{url:'https://teste.local/clientes-creditos/extrato?favorecido=123',runScripts:'outside-only'});
  const w = dom.window,d=w.document;
  t.after(()=>w.close());
  Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
  let saldo=opcoes.saldo??100,confirmacoes=[],chamadas=[],urlsCriadas=[],urlsRemovidas=[];
  w.confirm=m=>{confirmacoes.push(m);return true;};
  w.URL.createObjectURL=()=>{const url='blob:teste/'+urlsCriadas.length;urlsCriadas.push(url);return url;};
  w.URL.revokeObjectURL=url=>urlsRemovidas.push(url);
  w.fetch=async (url,opts={})=>{
    chamadas.push({url,opts});
    if(url===base+'/extrato')return resposta({clienteNome:'Cliente Teste',escritaHabilitada:true,resumo:{saldo,totalDebito:100,totalCredito:100-saldo},lancamentos:[]});
    if(url===base+'/cheques/ia')return resposta({cheques:opcoes.cheques||[cheque('001','20.00'),cheque('002','30.00')],avisos:['Confira o vencimento.']});
    if(url===base+'/cheques/lote'){
      const p=JSON.parse(opts.body),total=p.cheques.reduce((s,c)=>s+Number(c.valor),0);
      const recibo={requisicaoId:p.requisicaoId,favorecido:123,valorTotal:total,saldoAntes:saldo,saldoApos:saldo-total,cheques:p.cheques.map((c,i)=>({codigo:90+i,lancamento:{id:100+i,favorecido:123,valor_credito:Number(c.valor),valor_debito:0,origem_id:String(90+i)},pagamento:{codigo:90+i,cliente_id:123,condicao:'C',valor:c.valor,numero_cheque:c.numeroCheque,titular_cheque:c.titularCheque,data_vencimento:c.dataVencimento}}))};
      const n=chamadas.filter(c=>c.url===base+'/cheques/lote').length;
      if(opcoes.falhaNaPrimeira&&n===1)throw Error('Timeout simulado');
      if(opcoes.reciboDivergente&&n===1){recibo.cheques[0].pagamento.numero_cheque='999';return resposta(recibo);}
      saldo-=total;return resposta(recibo);
    }
    throw Error('Rota inesperada: '+url);
  };
  w.eval(script);w.eval([...d.querySelectorAll('script')].find(s=>!s.src).textContent);
  const get=id=>d.getElementById(id);
  const esperar=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('Estado não confirmado');};
  const colar=arquivos=>{const evento=new w.Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(evento,'clipboardData',{value:{items:arquivos.map(f=>({kind:'file',type:f.type,getAsFile:()=>f})),files:arquivos}});d.dispatchEvent(evento);return evento;};
  const foto=(nome='foto.png')=>new w.File(['foto'],nome,{type:'image/png'});
  await esperar(()=>get('titulo').textContent.includes('Cliente Teste'));
  return {w,d,get,esperar,colar,foto,chamadas,confirmacoes,urlsCriadas,urlsRemovidas};
}

test('IA importa várias fotos, revisa todos os cheques e salva o lote único no cliente selecionado', async t=>{
  const tela=await ambiente(t,{cheques:[cheque('001','20.00'),cheque('002','30.00',null),cheque('1','20.00','Titúlar Teste'),cheque('003','60.00')],falhaNaPrimeira:true});
  const {w,d,get,esperar,colar,foto,chamadas,confirmacoes,urlsCriadas,urlsRemovidas}=tela;
  assert.equal(get('btnChequesIa').hidden,true);
  get('btnCheque').click();assert.equal(get('btnChequesIa').hidden,false);
  get('btnChequesIa').click();assert.match(get('clienteChequesIa').textContent,/Cliente Teste/);
  assert.ok(get('btnSalvarChequesIa').disabled);
  const img1=foto('duas-folhas.png'),img2=foto('outras-folhas.png');
  assert.ok(colar([img1,img2]).defaultPrevented);
  const img3=foto('outra.png');
  Object.defineProperty(get('arquivosChequesIa'),'files',{value:[img3],configurable:true});
  get('arquivosChequesIa').dispatchEvent(new w.Event('change'));
  assert.equal(get('fotosChequesIa').children.length,3);
  assert.equal(urlsCriadas.length,3);
  get('fotosChequesIa').children[2].querySelector('button').click();
  assert.equal(get('fotosChequesIa').children.length,2);
  assert.equal(urlsRemovidas.length,1);
  get('btnLerChequesIa').click();
  await esperar(()=>get('linhasChequesIa').children.length===4);
  const ler=chamadas.find(c=>c.url===base+'/cheques/ia');
  assert.equal(ler.opts.headers['X-Cheques-IA'],'1');
  assert.equal(ler.opts.headers['Content-Type'],undefined);
  assert.deepEqual(ler.opts.body.getAll('images').map(f=>f.name),[img1.name,img2.name]);
  assert.match(get('avisosChequesIa').textContent,/Confira o vencimento/);
  assert.ok(get('btnSalvarChequesIa').disabled);
  assert.match(get('duplicidadesChequesIa').textContent,/repetidos/);
  const linha2=get('linhasChequesIa').children[1];
  const titular=linha2.querySelector('[data-campo=titularCheque]');titular.value='Novo Titular';titular.dispatchEvent(new w.Event('input'));
  get('linhasChequesIa').children[2].querySelector('button').click();
  assert.ok(!get('btnSalvarChequesIa').disabled);
  assert.match(get('totalChequesIa').textContent,/110,00/);
  assert.equal(chamadas.filter(c=>c.opts.method==='POST').length,1,'a leitura não grava pagamentos');
  get('formChequesIa').dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  await esperar(()=>!get('btnConferirCredito').hidden&&!get('btnConferirCredito').disabled);
  assert.equal(get('modalChequesIa').classList.contains('show'),false);
  assert.ok(get('btnChequesIa').disabled);
  assert.match(get('status').textContent,/pendente/);
  const gravacoes=()=>chamadas.filter(c=>c.url===base+'/cheques/lote').map(c=>JSON.parse(c.opts.body));
  assert.equal(gravacoes().length,1);
  assert.match(confirmacoes[0],/superior à dívida/);
  assert.equal(gravacoes()[0].saldoEsperado,'100.00');
  assert.equal(gravacoes()[0].autorizarExcedente,true);
  assert.deepEqual(gravacoes()[0].cheques,[cheque('001','20.00'),cheque('002','30.00','Novo Titular'),cheque('003','60.00')]);
  assert.ok(w.sessionStorage.getItem(chavePendente));
  get('btnConferirCredito').click();
  await esperar(()=>get('btnConferirCredito').hidden&&get('saldo').textContent.includes('10,00'));
  assert.equal(gravacoes().length,2);assert.deepEqual(gravacoes()[0],gravacoes()[1]);
  assert.equal(w.sessionStorage.getItem(chavePendente),null);
  assert.match(get('status').textContent,/3 cheque/);
  assert.equal(urlsRemovidas.length,3);
});

test('após editar, adicionar mais fotos exige confirmação e impede salvar até nova leitura', async t=>{
  const {w,get,esperar,colar,foto,confirmacoes}=await ambiente(t);
  get('btnCheque').click();get('btnChequesIa').click();
  colar([foto()]);get('btnLerChequesIa').click();await esperar(()=>!get('btnSalvarChequesIa').disabled);
  const campo=get('linhasChequesIa').querySelector('[data-campo=valor]');
  campo.value='21.00';campo.dispatchEvent(new w.Event('input'));
  w.confirm=()=>false;colar([foto('nova.png')]);
  assert.equal(campo.value,'21.00');assert.ok(!get('btnSalvarChequesIa').disabled);
  w.confirm=m=>{confirmacoes.push(m);return true;};
  colar([foto('nova.png')]);
  assert.equal(get('linhasChequesIa').children.length,0);
  assert.ok(get('btnSalvarChequesIa').disabled);
  assert.match(confirmacoes[0],/nova leitura/);
  get('btnLerChequesIa').click();await esperar(()=>!get('btnSalvarChequesIa').disabled);
});

test('recibo de lote com cheque divergente permanece pendente até conferir',async t=>{
  const {w,get,esperar,colar,foto,chamadas}=await ambiente(t,{reciboDivergente:true});
  get('btnCheque').click();get('btnChequesIa').click();colar([foto()]);
  get('btnLerChequesIa').click();await esperar(()=>!get('btnSalvarChequesIa').disabled);
  get('formChequesIa').dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  await esperar(()=>!get('btnConferirCredito').hidden&&!get('btnConferirCredito').disabled);
  assert.match(get('status').textContent,/Recibo do lote não conferiu/);
  assert.ok(w.sessionStorage.getItem(chavePendente));
  get('btnConferirCredito').click();await esperar(()=>get('btnConferirCredito').hidden);
  assert.equal(chamadas.filter(c=>c.url===base+'/cheques/lote').length,2);
  assert.equal(w.sessionStorage.getItem(chavePendente),null);
});
