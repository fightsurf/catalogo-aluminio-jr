'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');

const html=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/localizar-cheques.html'),'utf8');
const control=fs.readFileSync(path.join(__dirname,'../views/legado/cheques/controle-cheques.html'),'utf8');

const cheque={numeroCheque:'001234',valor:1250,dataVencimento:'2027-01-10',cliente:'Cliente <A>',titularCheque:'Titular',pago:'C',situacao:'Encaminhado',fornecedorEncaminhamento:'Fornecedor',chequeEncaminhadoData:'2026-12-20'};
async function waitFor(fn){
  for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}
  throw Error('Estado da tela não confirmado.');
}
function makePage(){
  const calls=[];
  const dom=new JSDOM(html,{url:'https://example.org/cheques/controle/localizar',runScripts:'dangerously',beforeParse(window){
    window.fetch=async input=>{
      const url=new URL(input,window.location.href);
      calls.push(url);
      const offset=Number(url.searchParams.get('offset'));
      return {ok:true,json:async()=>({success:true,dados:[offset===0?cheque:{...cheque,numeroCheque:'001235'}],nextOffset:offset===0?50:null})};
    };
  }});
  const doc=dom.window.document;
  const $=id=>doc.getElementById(id);
  const select=kind=>{$('search-by').value=kind;$('search-by').dispatchEvent(new dom.window.Event('change'));};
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
    assert.equal($('result-body').rows[0].cells[3].textContent,'Cliente <A>');
    assert.equal($('result-body').rows[0].cells[1].classList.contains('money'),true);
    assert.equal($('result-body').rows[0].cells[7].textContent,'Fornecedor');
    assert.equal($('result-body').rows[0].cells[6].textContent,'20/12/2026');
    assert.match(html,/tbody tr:nth-child\(even\)/);
    $('more-btn').click();
    await waitFor(()=>$('result-body').rows.length===2);
    assert.equal(calls[1].searchParams.get('offset'),'50');
    assert.equal($('more').hidden,true);

    select('valor');
    $('search-value').value='1.250,00';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[2].searchParams.get('valor'),'1250.00');
    assert.equal(calls[2].searchParams.has('numeroCheque'),false);

    select('cliente');
    $('search-value').value='Jose';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[3].searchParams.get('cliente'),'Jose');
    select('titularCheque');
    $('search-value').value='Maria';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[4].searchParams.get('titularCheque'),'Maria');

    select('dataEncaminhamento');
    assert.equal($('text-field').hidden,true);
    assert.equal($('date-fields').hidden,false);
    $('date-start').value='2026-12-20';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[5].searchParams.get('encaminhamentoInicial'),'2026-12-20');
    assert.equal(calls[5].searchParams.get('encaminhamentoFinal'),'2026-12-20');
    $('date-end').value='2026-12-24';
    submit();
    await waitFor(()=>$('result-body').rows.length===1);
    assert.equal(calls[6].searchParams.get('encaminhamentoFinal'),'2026-12-24');

    $('clear-btn').click();
    assert.equal($('tablebox').hidden,true);
    assert.equal($('date-start').value,'');
    select('valor');
    $('search-value').value='abc';
    submit();
    assert.equal(calls.length,7);
    assert.match($('error').textContent,/valor válido/);
  }finally{dom.window.close();}
});
