'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'views/fiscal/nfe.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'public/js/fiscal-certificado.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 10));
test('interface só permite consultar status após validação e não envia senhas ou arquivos', async () => {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://ficticio.invalid/fiscal/nfe' });
  const { window } = dom;
  const $ = id => window.document.getElementById(id);
  const calls = [];
  let cfg = false;
  const result = { cnpjConfere: true, senhaValida: true, assinaturaLocal: true, validoDe: '2026-12-01T00:00:00Z', validoAte: '2027-12-01T00:00:00Z', diasParaVencer: 350, sefaz: null };
  window.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return { ok: true, json: async () => url.endsWith('/validar') ? { ok: true, resultado: result } :
      url.endsWith('/status-sefaz') ? { ok: true, resultado: { ...result, sefaz: { cStat: '107', emOperacao: true, consultadoEm: '2026-12-15T20:00:00Z' } } } :
      { ok: true, configurado: cfg, arquivoPresente: cfg, senhaPresente: cfg } };
  };
  try {
    window.eval(script); await tick();
    assert.equal($('certificadoValidar').disabled, true);
    assert.equal($('certificadoSefaz').disabled, true);
    assert.match($('certificadoMensagem').textContent, /Configure/);
    cfg = true; $('certificadoAtualizar').click(); await tick();
    assert.equal($('certificadoValidar').disabled, false);
    assert.equal($('certificadoSefaz').disabled, true);
    $('certificadoValidar').click(); await tick();
    assert.equal($('certificadoSefaz').disabled, false);
    assert.match($('certificadoDados').textContent, /Vencimento/);
    $('certificadoSefaz').click(); await tick();
    assert.match($('certificadoMensagem').textContent, /Nenhuma NF-e emitida/);
    assert.match($('certificadoDados').textContent, /107 — Em operação/);
    for (const { opts } of calls.filter(c => c.opts.method === 'POST')) {
      assert.equal(opts.body, '{}'); assert.equal(opts.headers['X-Fiscal-Request'], '1');
    }
    assert.equal($('certificadoTitulo').closest('section').querySelectorAll('input').length, 0);
  } finally { dom.window.close(); }
});
