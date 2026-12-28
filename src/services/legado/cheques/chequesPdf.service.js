'use strict';

// Relatório A4 paisagem. Usa fontes padrão do PDF (sem dependências externas).
const W = 841.89, H = 595.28, LEFT = 30, RIGHT = W - 30, TOP = 566, BOTTOM = 46;
const SIZE = 9, LEADING = 12;
const WIDTHS = [72, 82, 72, 129, 129, 78, 95, 124];
const HEADERS = ['Nº do cheque', 'Valor (R$)', 'Vencimento', 'Cliente', 'Titular', 'Situação', 'Encaminhamento', 'Fornecedor'];
const statusNames = {N:'Disponível', C:'Encaminhado', D:'Devolvido', S:'Pago'};
const moeda = value => Number(value).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});

function texto(value) {
  return String(value ?? '').normalize('NFC')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .trim();
}
function escaped(value) {
  return texto(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function dateBR(value) {
  if (value == null || value === '') return '-';
  const s = value instanceof Date && Number.isFinite(+value) ? value.toISOString() : String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? m[3] + '/' + m[2] + '/' + m[1] : texto(s);
}
function width(value, fontSize = SIZE) {
  // Limite conservador para as larguras dos glifos das fontes Helvetica.
  return [...texto(value)].reduce((sum, c) => sum +
    (/[MW@%Æ]/.test(c)?1:/[mw]/.test(c)?.85:/[ilI.,:;!'| ]/.test(c)?.32:/[0-9]/.test(c)?.62:/[\/]/.test(c)?.42:/[A-ZÀ-Þ]/.test(c)?.75:.65), 0)*fontSize;
}
function wrap(value, maxWidth, fontSize=SIZE) {
  const result=[];
  let curr='';
  for (const word of (texto(value)||'-').split(' ')) {
    const next = curr ? curr+' '+word : word;
    if (width(next,fontSize)<=maxWidth) { curr=next; continue; }
    if (curr) { result.push(curr); curr=''; }
    for(const char of word) {
      if(curr && width(curr+char,fontSize)>maxWidth) { result.push(curr); curr=''; }
      curr+=char;
    }
  }
  if(curr)result.push(curr);
  return result.length ? result : ['-'];
}
function filterLabel(f, dados) {
  if (f.numeroCheque != null && f.numeroCheque !== '') return 'Número do cheque: '+f.numeroCheque;
  if (f.valorInicial != null || f.valorFinal != null) {
    const ini=Number(f.valorInicial), fim=Number(f.valorFinal);
    // A rota valida e normaliza o intervalo; preserva o texto original caso contenha vírgula.
    return 'Valor entre: '+(Number.isFinite(ini)?moeda(ini):f.valorInicial)+' a '+(Number.isFinite(fim)?moeda(fim):f.valorFinal);
  }
  if (f.valor != null && f.valor !== '') return 'Valor: '+(Number.isFinite(Number(f.valor))?moeda(f.valor):f.valor);
  if (f.clienteId != null && f.clienteId !== '') {
    const nome=dados.find(r=>String(r.clienteId)===String(f.clienteId))?.cliente || dados[0]?.cliente;
    return 'Cliente: '+(nome ? nome+' (código '+f.clienteId+')' : (texto(f.clienteNome).slice(0,160) || 'Código '+f.clienteId));
  }
  if (f.cliente) return 'Cliente: '+f.cliente;
  if (f.titularCheque) return 'Titular: '+f.titularCheque;
  if (f.encaminhamentoInicial) {
    const inicio=dateBR(f.encaminhamentoInicial), fim=dateBR(f.encaminhamentoFinal||f.encaminhamentoInicial);
    return 'Data de encaminhamento: '+inicio+(inicio===fim?'':' a '+fim);
  }
  return 'Todos os cheques';
}
class Pdf {
  constructor() { this.pages=[]; this.commands=null; }
  addPage() { this.commands=[]; this.pages.push(this.commands); }
  cmd(v) { this.commands.push(v); }
  text(value,x,y,opts={}) {
    const size=opts.size||SIZE, font=opts.bold?'F2':'F1';
    this.cmd('0 g BT /'+font+' '+size+' Tf '+x.toFixed(2)+' '+y.toFixed(2)+' Td ('+escaped(value)+') Tj ET');
  }
  textRight(value,x,y,opts={}) { this.text(value,x-width(value,opts.size||SIZE),y,opts); }
  rect(x,y,w,h,gray) { this.cmd(gray+' g '+[x,y,w,h].map(n=>n.toFixed(2)).join(' ')+' re f'); }
  line(x1,y1,x2,y2) { this.cmd('0.85 G 0.4 w '+[x1,y1].map(n=>n.toFixed(2)).join(' ')+' m '+[x2,y2].map(n=>n.toFixed(2)).join(' ')+' l S'); }
  buffer() {
    const objects=[];
    const add=v=>(objects.push(v),objects.length);
    const catalog=add(''), pages=add('');
    const regular=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const bold=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const ids=this.pages.map(commands=>{
      const bytes=Buffer.from(commands.join('\n'),'latin1');
      const stream=add(Buffer.concat([Buffer.from('<< /Length '+bytes.length+' >>\nstream\n'),bytes,Buffer.from('\nendstream')]));
      return add('<< /Type /Page /Parent '+pages+' 0 R /MediaBox [0 0 '+W+' '+H+'] /Resources << /Font << /F1 '+regular+' 0 R /F2 '+bold+' 0 R >> >> /Contents '+stream+' 0 R >>');
    });
    objects[catalog-1]='<< /Type /Catalog /Pages '+pages+' 0 R >>';
    objects[pages-1]='<< /Type /Pages /Kids ['+ids.map(id=>id+' 0 R').join(' ')+'] /Count '+ids.length+' >>';
    const chunks=[Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n','latin1')], offsets=[];
    let offset=chunks[0].length;
    for(let i=0;i<objects.length;i++){
      offsets.push(offset);
      const b=Buffer.concat([Buffer.from((i+1)+' 0 obj\n'),Buffer.isBuffer(objects[i])?objects[i]:Buffer.from(objects[i],'latin1'),Buffer.from('\nendobj\n')]);
      chunks.push(b); offset+=b.length;
    }
    chunks.push(Buffer.from('xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
      'trailer\n<< /Size '+(objects.length+1)+' /Root '+catalog+' 0 R >>\nstartxref\n'+offset+'\n%%EOF\n'));
    return Buffer.concat(chunks);
  }
}

function gerarPdfCheques({dados=[], filtros={}, quantidade, valorTotal}={}) {
  const pdf=new Pdf();
  const filtro=texto(filterLabel(filtros,dados)).slice(0,400);
  const totalQuantidade=quantidade??dados.length;
  // Cada valor é expresso em centavos no relatório; alinha o total exibido às linhas.
  const totalValor=valorTotal??dados.reduce((sum,r)=>sum+Math.round(Number(r.valor||0)*100),0)/100;
  let y, pageCapacity;
  function page() {
    pdf.addPage();
    pdf.text('ALUMÍNIO JR',LEFT,TOP,{size:11,bold:true});
    pdf.text('Localizar cheques',LEFT,TOP-20,{size:17,bold:true});
    y=TOP-38;
    const filterLines=wrap('Filtro: '+filtro,RIGHT-LEFT,10);
    for(const line of filterLines) { pdf.text(line,LEFT,y,{size:10}); y-=13; }
    y-=5;
    pdf.rect(LEFT,y-22,WIDTHS.reduce((a,b)=>a+b,0),22,.91);
    let x=LEFT;
    for(let i=0;i<HEADERS.length;i++) {
      const lines=wrap(HEADERS[i],WIDTHS[i]-8,8);
      for(let j=0;j<lines.length;j++) pdf.text(lines[j],x+4,y-9-j*9,{size:8,bold:true});
      x+=WIDTHS[i];
    }
    y-=22;
    pageCapacity=Math.floor((y-BOTTOM-6)/LEADING);
  }
  page();
  if(!dados.length) {
    pdf.text('Nenhum cheque encontrado.',LEFT+4,y-15,{size:10});
    y-=24;
  }
  dados.forEach((r,index)=>{
    const status=texto(r.pago).toUpperCase();
    const cols=[r.numeroCheque, r.valor==null||!Number.isFinite(Number(r.valor))?'-':moeda(r.valor),dateBR(r.dataVencimento),
      r.cliente,r.titularCheque,r.situacao||statusNames[status]||status||'Não informado',
      dateBR(r.chequeEncaminhadoData),r.fornecedorEncaminhamento];
    const columns=cols.map((v,i)=>wrap(v,WIDTHS[i]-8));
    const lines=Math.max(...columns.map(c=>c.length));
    // Divide somente uma linha excepcionalmente alta, sem cortar dados.
    let cursor=0;
    if(lines<=pageCapacity && Math.floor((y-BOTTOM-6)/LEADING)<lines)page();
    while(cursor<lines) {
      const avail=Math.floor((y-BOTTOM-6)/LEADING);
      if(avail<1) {page();continue;}
      const take=Math.min(avail,lines-cursor);
      const height=take*LEADING+6;
      if(index%2===1)pdf.rect(LEFT,y-height,WIDTHS.reduce((a,b)=>a+b,0),height,.96);
      let x=LEFT;
      for(let i=0;i<columns.length;i++){
        for(let j=0;j<take;j++) {
          const line=columns[i][cursor+j];
          if(line===undefined)continue;
          if(i===1)pdf.textRight(line,x+WIDTHS[i]-4,y-LEADING-j*LEADING);
          else pdf.text(line,x+4,y-LEADING-j*LEADING);
        }
        x+=WIDTHS[i];
      }
      pdf.line(LEFT,y-height,LEFT+WIDTHS.reduce((a,b)=>a+b,0),y-height);
      y-=height;cursor+=take;
      if(cursor<lines)page();
    }
  });
  if(y-BOTTOM<30)page();
  pdf.text('Quantidade de cheques: '+Number(totalQuantidade).toLocaleString('pt-BR'),LEFT,y-19,{size:11,bold:true});
  pdf.textRight('Valor total: '+moeda(totalValor),RIGHT,y-19,{size:11,bold:true});
  pdf.pages.forEach((p,i)=>{
    pdf.commands=p;
    pdf.line(LEFT,33,RIGHT,33);
    pdf.text('Alumínio JR | Localizar cheques',LEFT,20,{size:8});
    pdf.textRight('Página '+(i+1)+' de '+pdf.pages.length,RIGHT,20,{size:8});
  });
  return pdf.buffer();
}
module.exports={gerarPdfCheques};
