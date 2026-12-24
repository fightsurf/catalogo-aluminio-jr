'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { criarConsulta } = require('../src/services/admin/migracao-firebird/http');
const { safeError } = require('../src/services/admin/migracao-firebird/service');

function queryWithStatus(status) {
  return criarConsulta({
    baseUrl: 'https://factory.example', apiKey: 'fixture-gateway-key',
    fetchImpl: async () => new Response('<html>PRIVATE_GATEWAY_DETAIL fixture-gateway-key</html>', {
      status, headers: { 'Content-Type': 'text/html' }
    })
  });
}

test('gateway outages and Cloudflare connection timeouts enter the bounded connection retry', async () => {
  for (const [statuses, code] of [
    [[408, 504, 522, 524], 'PONTE_TEMPO_ESGOTADO'],
    [[502, 503, 520, 521, 523], 'PONTE_INDISPONIVEL']
  ]) {
    for (const status of statuses) {
      await assert.rejects(queryWithStatus(status)('SELECT 1 FROM RDB$DATABASE'), error => {
        assert.equal(error.code, code, `HTTP ${status}`);
        assert.doesNotMatch(JSON.stringify(safeError(error)), /PRIVATE_GATEWAY_DETAIL|fixture-gateway-key|<html>/);
        return true;
      });
    }
  }
});

test('authentication, HTTP 525/526 and invalid application responses require review', async () => {
  for (const status of [400, 404, 409, 422, 429, 500, 501, 525, 526, 530]) {
    await assert.rejects(queryWithStatus(status)('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_RESPOSTA_INVALIDA' });
  }
  for (const status of [401, 403]) {
    await assert.rejects(queryWithStatus(status)('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_ACESSO_RECUSADO' });
  }
  await assert.rejects(queryWithStatus(200)('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_RESPOSTA_INVALIDA' });
});

test('a gateway failure can recover on the next read without weakening the read-only response contract', async () => {
  let calls = 0;
  const query = criarConsulta({
    baseUrl: 'https://factory.example', apiKey: 'fixture-gateway-key',
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return new Response('unavailable', { status: 503 });
      return Response.json({ success: true, dados: {
        somente_leitura: calls === 2, truncado: false, quantidade_linhas: 1,
        linhas: [{ n: '1' }], colunas: ['n']
      } });
    }
  });
  await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_INDISPONIVEL' });
  assert.deepEqual((await query('SELECT 1 FROM RDB$DATABASE')).linhas, [{ n: '1' }]);
  await assert.rejects(query('SELECT 1 FROM RDB$DATABASE'), { code: 'PONTE_CONTRATO_INVALIDO' });
  assert.equal(calls, 3);
});
