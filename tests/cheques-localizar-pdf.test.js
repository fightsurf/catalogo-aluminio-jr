'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {gerarPdfCheques}=require('../src/services/legado/cheques/chequesPdf.service');

const row={numeroCheque:'001234',valor:10.25,dataVencimento:'2027-01-10',cliente:"José D'Ávila",clienteId:5,
  titularCheque:'João (A) \\ Silva',pago:'C',situacao:'Encaminhado',chequeEncaminhadoData:'2026-12-20',fornecedorEncaminhamento:'Óleo Nordeste'};

test('PDF válido, multipágina, com todos os cheques, filtro, acentos, datas e total',()=>{
  const dados=Array.from({length:75},(_,i)=>({...row,numeroCheque:'CH'+String(i).padStart(3,'0')}));
  const pdf=gerarPdfCheques({dados,filtros:{valorInicial:'10.00',valorFinal:'11.00'},quantidade:75,valorTotal:768.75});
  assert.ok(Buffer.isBuffer(pdf));
  const txt=pdf.toString('latin1');
  assert.ok(txt.startsWith('%PDF-1.4'));
  assert.match(txt,/\/MediaBox \[0 0 841.89 595.28\]/);
  const pages=Number(txt.match(/\/Type \/Pages [^\n]+\/Count (\d+)/)[1]);
  assert.ok(pages>1);
  assert.equal((txt.match(/\(Nº do cheque\)/g)||[]).length,pages);
  assert.match(txt,/Valor entre: R\$ 10,00 a R\$ 11,00/);
  assert.match(txt,/José D'Ávila/);
  assert.ok(txt.includes('João \\(A\\) \\\\ Silva'), 'parênteses e barras precisam ser escapados');
  assert.match(txt,/10\/01\/2027/);
  assert.match(txt,/20\/12\/2026/);
  assert.match(txt,/Óleo Nordeste/);
  for(const r of dados)assert.ok(txt.includes('('+r.numeroCheque+')'));
  assert.match(txt,/Quantidade de cheques: 75/);
  assert.match(txt,/Valor total: R\$ 768,75/);
  assert.match(txt,new RegExp('Página '+pages+' de '+pages));
  const xref=Number(txt.match(/startxref\n(\d+)/)[1]);
  assert.equal(txt.slice(xref,xref+4),'xref');
  const entries=txt.slice(xref).split('\n').slice(3);
  for(const [i,line] of entries.entries()){
    if(!/^\d{10} 00000 n /.test(line)) break;
    assert.ok(txt.slice(Number(line.slice(0,10))).startsWith((i+1)+' 0 obj\n'));
  }
});

test('relatório vazio continua válido e apresenta filtro e total zero',()=>{
  const txt=gerarPdfCheques({filtros:{clienteId:5,clienteNome:'José'}}).toString('latin1');
  assert.match(txt,/Filtro: Cliente: José/);
  assert.match(txt,/Nenhum cheque encontrado/);
  assert.match(txt,/Quantidade de cheques: 0/);
  assert.match(txt,/Valor total: R\$ 0,00/);
});
