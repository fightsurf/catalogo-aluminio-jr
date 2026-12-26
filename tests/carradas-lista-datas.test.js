'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, '../views/legado/carradas/carradas.html'), 'utf8');
const agora = Date.parse('2026-12-27T01:00:00Z'); // 22h do dia 26 em Fortaleza
const data = [
  { codigo: 10, data: '2026-12-26T12:00:00Z' },
  { codigo: 50, data: '2026-09-26T00:00:00Z' },
  { codigo: 30, data: '2026-12-26T00:00:00Z' },
  { codigo: 40, data: '2026-09-27T00:00:00Z' },
  { codigo: 20, data: '2027-01-03T00:00:00Z' }
];

for (const fuso of ['America/Fortaleza', 'UTC']) {
  test(`lista no fuso ${fuso} preserva dia, ordem e limite de 90 dias de Fortaleza`, async t => {
    const anterior = process.env.TZ;
    process.env.TZ = fuso;
    t.after(() => {
      if (anterior === undefined) delete process.env.TZ;
      else process.env.TZ = anterior;
    });
    const dom = new JSDOM(html, {
      runScripts: 'dangerously',
      beforeParse(window) {
        window.Date = class extends window.Date {
          constructor(...args) { super(...(args.length ? args : [agora])); }
          static now() { return agora; }
        };
        window.fetch = async () => ({ ok: true, json: async () => ({ success: true, data }) });
      }
    });
    t.after(() => dom.window.close());
    await new Promise(resolve => setImmediate(resolve));
    const linhas = dom.window.document.querySelectorAll('#tabelaCarradas tr[data-codigo-row]');
    assert.deepEqual(Array.from(linhas, tr => [
      tr.dataset.codigoRow, tr.cells[2].textContent.trim(), tr.classList.contains('carrada-hoje')
    ]), [
      ['20', '03/01/2027', false],
      ['30', '26/12/2026', true],
      ['10', '26/12/2026', true],
      ['40', '27/09/2026', false]
    ]);
  });
}
