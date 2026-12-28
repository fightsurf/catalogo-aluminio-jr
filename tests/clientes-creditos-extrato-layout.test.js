'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const raiz = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(raiz, 'views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
const server = fs.readFileSync(path.join(raiz, 'server.js'), 'utf8');

test('cabeçalho do pagamento e atalhos de observação são compactos e preservam IDs', () => {
  assert.match(html, /<h2>Registrar pagamento<\/h2>\s*<div class="tabs">\s*<button id="btnVista"[^>]*>À vista<\/button>\s*<button id="btnCheque"[^>]*>Cheque<\/button>/);
  assert.doesNotMatch(html, /PIX\/à vista ou cheque\. O pagamento entra/);
  assert.doesNotMatch(html, /id="btnAjuste(Debito|Credito)"|>Voltar<\/a>/);
  assert.equal((html.match(/data-atalho-observacao="/g) || []).length, 3);
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  for (const s of script) assert.doesNotThrow(() => new vm.Script(s));
});

test('atalhos preenchem somente a observação, sem executar pagamentos', () => {
  const snippet = html.match(/    const textosAtalhoObservacao = \{[\s\S]*?(?=    el\.btnVista\.addEventListener)/)[0];
  const botoes = ['santander','bb','dinheiro'].map(atalhoObservacao => ({
    dataset: { atalhoObservacao }, addEventListener(event, handler) { assert.equal(event,'click'); this.click = handler; }
  }));
  const observacao = { value: '', focos: 0, focus() { this.focos++; }, dispatchEvent(event) { assert.equal(event.type,'input'); } };
  vm.runInNewContext(snippet, {
    document: { querySelectorAll: selector => { assert.equal(selector,'[data-atalho-observacao]'); return botoes; } },
    el: { observacao }, Event: class { constructor(type) { this.type = type; } }
  });
  const textos = ['Pix realizado na conta PJ Santander Alumínio JR.', 'Pix realizado na conta pessoa física George Fernandes Maia.', 'Pagamento realizado em dinheiro em espécie.'];
  for (let i=0;i<botoes.length;i++) { botoes[i].click(); assert.equal(observacao.value,textos[i]); }
  assert.equal(observacao.focos,3);
});

test('WhatsApp fica no cabeçalho Movimentações e recuperação financeira não aparece no formulário normal', () => {
  assert.match(html, /<div class="movimentacoes-cabecalho">\s*<h2>Movimentações<\/h2>\s*<button id="btnWhatsappExtrato"[^>]*>\s*<svg[\s\S]*?<\/svg>\s*<\/button>/);
  const form = html.match(/<form id="formPagamento">[\s\S]*?<\/form>/)[0];
  assert.doesNotMatch(form, /id="btnConferirCredito"|id="btnWhatsappExtrato"/);
  assert.match(html, /id="creditoPendente" class="credito-pendente" hidden/);
  assert.match(html, /getElementById\('creditoPendente'\)\.hidden=!pendente/);
  assert.match(html, /\.credito-pendente\[hidden\][^{]*\{display:none!important\}/);
});

test('rota canônica e redirecionamento preservam parâmetros e listagem anterior', () => {
  assert.match(server, /app\.get\('\/clientes-creditos\/extrato'.*abrirExtrato\);/);
  assert.match(server, /app\.use\('\/legado\/clientes-creditos', clientesCreditosLegadoViewRoutes\)/);
  const trecho=server.match(/app\.get\('\/legado\/clientes-creditos\/extrato', \(req, res\) => \{[\s\S]*?\n\}\);/)[0];
  let handler;
  vm.runInNewContext(trecho,{app:{get(p,fn){assert.equal(p,'/legado/clientes-creditos/extrato');handler=fn;}}});
  for (const query of ['', '?favorecido=123', '?favorecido=123&busca=a%2Fb']) {
    handler({originalUrl:'/legado/clientes-creditos/extrato'+query},{redirect(status,url){assert.equal(status,308);assert.equal(url,'/clientes-creditos/extrato'+query);}});
  }
});
