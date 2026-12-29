'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const html=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/localizar-cheques.html'),'utf8');
const control=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/controle-cheques.html'),'utf8');

const cheque={numeroCheque:'001234',numeroPedido:'0020215',valor:1250,dataVencimento:'2027-01-10',cliente:'Cliente <A>',titularCheque:'Titular',pago:'C',situacao:'Encaminhado',fornecedorEncaminhamento:'Fornecedor',chequeEncaminhadoData:'2026-12-20'};
async function waitFor(fn){
  for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}
  throw Error('Estado da tela não confirmado.');
}
function makePage(){
  const calls=[];
  const dom=new JSDOM(html,{url:'https://example.org/cheques/controle/localizar',runScripts:'dangerously',beforeParse(window){
    window.URL.createObjectURL=()=> 'blob:test-download';
    window.URL.revokeObjectURL=()=>{};
    window.HTMLAnchorElement.prototype.click=function(){window.downloadedFile=this.download;};
    window.fetch=async input=>{
      const url=new URL(input,window.location.href);
      calls.push(url);
      if(url.pathname.endsWith('/clientes'))return {ok:true,json:async()=>({success:true,dados:[{favorecido:42,nome:'José Cliente',cidade:'Catolé do Rocha',uf:'PB'}]})};
      if(url.pathname.endsWith('/pdf'))return {ok:true,headers:{get:()=> 'application/pdf'},blob:async()=>new window.Blob(['%PDF-1.4'],{type:'application/pdf'})};
      const offset=Number(url.searchParams.get('offset'));
      return {ok:true,json:async()=>({success:true,dados:[offset===0?cheque:{...cheque,numeroCheque:'001235',numeroPedido:''}],total:2,valorTotal:2500,nextOffset:offset===0?50:null})};
    };
  }});
  const doc=dom.window.document;
  const $=id=>doc.getElementById(id);
  const select=kind=>{const input=$('search-by').querySelector('input[value="'+kind+'"]');input.click();};
  const submit=()=>$('search-form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
  return {dom,$,calls,select,submit};
}

test('control links to locator only in control mode',()=>{
  assert.match(control,/id="open-search"[^>]+href="\/cheques\/controle\/localizar"/);
  assert.match(control,/\$\('open-search'\)\.hidden=true/);
});

test('single criterion, exact amount, date and interval, safe zebra grid and paginated data',async()=>{
  const {dom,$,calls,select,submit}=makePage();
  try{
    assert.equal(calls.length,0);
    assert.equal($('tablebox').hidden,true);
    assert.equal($('text-field').hidden,false);
    assert.equal($('date-fields').hidden,true);
    $('search-value').value='001234';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[0].pathname,'/api/legado/cheques/localizar');
    assert.equal(calls[0].searchParams.get('numeroCheque'),'001234');
    assert.equal(calls[0].searchParams.has('cliente'),false);
    assert.equal($('totals').hidden,false);
    assert.equal($('total-count').textContent,'2');
    assert.match($('total-value').textContent,/2\.500,00/);
    assert.match($('result-count').textContent,/1 de 2/);
    assert.equal($('pdf-btn').disabled,false);
    const headers=$('tablebox').querySelectorAll('th');
    const cells=$('result-body').rows[0].cells;
    assert.equal(headers.length,cells.length);
    assert.equal(headers[1].textContent,'Nº do pedido');
    assert.equal(cells[0].textContent,'001234');
    assert.equal(cells[1].textContent,'0020215');
    assert.equal(cells[2].classList.contains('money'),true);
    assert.equal(cells[4].textContent,'Cliente <A>');
    assert.equal(cells[7].textContent,'20/12/2026');
    assert.equal(cells[8].textContent,'Fornecedor');
    assert.match(html,/tbody tr:nth-child\(even\)/);
    assert.doesNotMatch(html,/\.tablebox\{[^}]*max-height/);
    $('more-btn').click();
    await waitFor(()=>$('result-body').rows.length===2);
    assert.equal($('result-body').rows[1].cells[1].textContent,'—');
    assert.equal(calls[1].searchParams.get('offset'),'50');
    assert.equal($('more').hidden,true);
    assert.equal($('total-count').textContent,'2');
    assert.match($('total-value').textContent,/2\.500,00/);

    select('valor');
    $('search-value').value='1.250,00';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[2].searchParams.get('valor'),'1250.00');
    assert.equal(calls[2].searchParams.has('numeroCheque'),false);

    select('cliente');
    $('search-value').value='Jose';
    $('search-value').dispatchEvent(new dom.window.Event('input'));
    submit();
    assert.match($('error').textContent,/Selecione um cliente/);
    await waitFor(()=>$('client-suggestions').querySelector('button'));
    assert.equal(calls[3].searchParams.get('nome'),'Jose');
    $('client-suggestions').querySelector('button').click();
    assert.equal($('search-value').value,'José Cliente');
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[4].searchParams.get('clienteId'),'42');
    select('titularCheque');
    $('search-value').value='Maria';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[5].searchParams.get('titularCheque'),'Maria');

    select('dataEncaminhamento');
    assert.equal($('text-field').hidden,true);
    assert.equal($('date-fields').hidden,false);
    $('date-start').value='2026-12-20';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[6].searchParams.get('encaminhamentoInicial'),'2026-12-20');
    assert.equal(calls[6].searchParams.get('encaminhamentoFinal'),'2026-12-20');
    $('date-end').value='2026-12-24';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[7].searchParams.get('encaminhamentoFinal'),'2026-12-24');

    $('clear-btn').click();
    assert.equal($('tablebox').hidden,true);
    assert.equal($('date-start').value,'');
    select('valor');
    $('search-value').value='abc';
    submit();
    assert.equal(calls.length,8);
    assert.match($('error').textContent,/valor válido/);
  }finally{dom.window.close();}
});


test('value range, exact boundaries and PDF for the entire applied search',async()=>{
  const {dom,$,calls,select,submit}=makePage();
  try{
    select('valorEntre');
    assert.equal($('range-fields').hidden,false);
    assert.equal($('search-by').querySelectorAll('input:checked').length,1);
    assert.equal($('text-field').hidden,true);
    $('value-start').value='2.000,00';
    $('value-end').value='1.000,00';
    submit();
    assert.equal(calls.length,0);
    assert.match($('error').textContent,/valor final/);
    $('value-start').value='1.000,00';
    $('value-end').value='2.500,00';
    submit();
    await waitFor(()=>$('pdf-btn').disabled===false);
    assert.equal(calls[0].searchParams.get('valorInicial'),'1000.00');
    assert.equal(calls[0].searchParams.get('valorFinal'),'2500.00');
    // PDF receives the original filters, not the grid's current offset or page limit.
    $('value-start').value='5000';
    $('pdf-btn').click();
    await waitFor(()=>dom.window.downloadedFile==='cheques-localizados.pdf');
    assert.equal(calls[1].pathname,'/api/legado/cheques/localizar/pdf');
    assert.equal(calls[1].searchParams.get('valorInicial'),'1000.00');
    assert.equal(calls[1].searchParams.has('offset'),false);
    assert.equal(calls[1].searchParams.has('limite'),false);
    $('clear-btn').click();
    assert.equal($('totals').hidden,true);
    assert.equal($('pdf-btn').disabled,true);
  }finally{dom.window.close();}
});
