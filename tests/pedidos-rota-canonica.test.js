'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
test('páginas de pedidos usam rota canônica e preservam parâmetros de links antigos', async t => {
  const app = express();
  app.use('/', require('../src/routes/legado/pedido/pedidosLegadoPage.routes'));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const suffix of ['', '/mobile']) {
    const query = '?numero=0020215&carrada=1719&busca=A%2BB';
    const old = await fetch(base + '/legado/pedidos' + suffix + query, { redirect: 'manual' });
    assert.equal(old.status, 302);
    assert.equal(old.headers.get('location'), '/pedidos' + suffix + query);
    const canonical = await fetch(base + '/pedidos' + suffix + query);
    assert.equal(canonical.status, 200);
    assert.match(canonical.headers.get('content-type'), /text\/html/);
    assert.match(await canonical.text(), /Pedido/i);
  }
});
