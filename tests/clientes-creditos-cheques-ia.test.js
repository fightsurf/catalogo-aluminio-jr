'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sharp = require('sharp');
const { authRoutes } = require('../src/middlewares/adminAuth.middleware');
const { criarRouter } = require('../src/routes/legado/clientes-creditos/cheques-ia.routes');
const { MAX_IMAGES, MAX_BYTES, MAX_CHEQUES, extrairCheques } = require('../src/services/legado/clientes-creditos/cheques-ia.service');

const exemplo = {
  valor: '250.10',
  numeroCheque: '000012',
  titularCheque: 'NOME FICTÍCIO',
  dataVencimento: '2027-01-31'
};
const png = () => sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).png().toBuffer();

function mockIA(resposta, quantidade = 1) {
  return async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const b = JSON.parse(options.body);
    assert.equal(b.store, false);
    assert.equal(b.text.format.strict, true);
    assert.deepEqual(b.text.format.schema.properties.cheques.items.required, Object.keys(exemplo));
    const imagens = b.input[1].content.filter(c => c.type === 'input_image');
    assert.equal(imagens.length, quantidade);
    for (const img of imagens) {
      assert.match(img.image_url, /^data:image\/jpeg;base64,/);
      assert.equal(img.detail, 'high');
    }
    assert.match(b.input[0].content[0].text, /Não confunda data de emissão com vencimento/);
    return { ok: true, json: async () => ({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(resposta) }] }] }) };
  };
}

test('IA recebe lote de fotos em uma leitura e devolve cada folha, conservando número e valor', async () => {
  const foto = await png();
  const resposta = { cheques: [
    exemplo,
    { ...exemplo, numeroCheque: '000013', valor: '1200,00' },
    { ...exemplo, numeroCheque: '000014', valor: '100.50' },
    { ...exemplo, numeroCheque: '000015', valor: '200.75' }
  ] };
  const resultado = await extrairCheques([foto, foto, foto], { apiKey: 'ficticio', fetchFn: mockIA(resposta, 3) });
  assert.deepEqual(resultado.cheques, [
    exemplo,
    { ...exemplo, numeroCheque: '000013', valor: '1200.00' },
    { ...exemplo, numeroCheque: '000014', valor: '100.50' },
    { ...exemplo, numeroCheque: '000015', valor: '200.75' }
  ]);
  assert.deepEqual(resultado.avisos, []);
});

test('campos ilegíveis ou inválidos ficam nulos, cheque incompleto não é descartado', async () => {
  const foto = await png();
  const r = await extrairCheques([foto], { apiKey: 'ficticio', fetchFn: mockIA({ cheques: [
    { ...exemplo, valor: '1.234', numeroCheque: null, titularCheque: ' ', dataVencimento: '2027-02-30' },
    { ...exemplo, valor: '0.00', numeroCheque: '01234567890', titularCheque: '<script>', dataVencimento: '2027-03-02' },
    { ...exemplo, dataVencimento: null },
    exemplo,
    exemplo
  ] }) });
  assert.deepEqual(r.cheques[0], { valor: null, numeroCheque: null, titularCheque: null, dataVencimento: null });
  assert.deepEqual(r.cheques[1], { valor: null, numeroCheque: null, titularCheque: null, dataVencimento: '2027-03-02' });
  assert.equal(r.cheques[2].dataVencimento, null);
  assert.deepEqual(r.cheques[3], exemplo);
  assert.deepEqual(r.cheques[4], exemplo);
  assert.match(r.avisos.join(' '), /Cheque 1:.*vencimento/);
  assert.match(r.avisos.join(' '), /Cheques 4 e 5: dados iguais/);
  const vazio = await extrairCheques([foto], { apiKey: 'ficticio', fetchFn: mockIA({ cheques: [] }) });
  assert.match(vazio.avisos[0], /Nenhum cheque/);
});

test('rejeita imagem inválida, excesso, retorno incompleto/injetado, ausência de chave e recusa da IA', async () => {
  const foto = await png();
  const naoChamar = () => { throw new Error('Não deve consultar o provedor'); };
  const opcoes = { apiKey: 'ficticio', fetchFn: naoChamar };
  for (const buffers of [[], [Buffer.alloc(0)], [Buffer.from('arquivo inválido')], Array(MAX_IMAGES + 1).fill(foto), [Buffer.alloc(MAX_BYTES + 1)]]) {
    await assert.rejects(extrairCheques(buffers, opcoes), e => e.statusCode === 400);
  }
  await assert.rejects(extrairCheques([foto], { ...opcoes, apiKey: '' }), e => e.statusCode === 503);
  for (const cheques of [[{ ...exemplo, valor: 500 }], [{ ...exemplo, cpf: '000' }], [{ valor: '5.10' }]]) {
    await assert.rejects(extrairCheques([foto], { apiKey: 'ficticio', fetchFn: mockIA({ cheques }) }), e => e.statusCode === 502);
  }
  await assert.rejects(extrairCheques([foto], { apiKey: 'ficticio', fetchFn: mockIA({ cheques: Array(MAX_CHEQUES + 1).fill(exemplo) }) }), e => e.statusCode === 422);
  await assert.rejects(extrairCheques([foto], { apiKey: 'ficticio', fetchFn: async () => ({
    ok: true, json: async () => ({ status: 'completed', output: [{ content: [{ type: 'refusal', refusal: 'informação sensível' }] }] })
  }) }), e => e.statusCode === 502 && !e.message.includes('informação sensível'));
});

test('API multipart exige sessão, cabeçalho e mesma origem; permite seis fotos, bloqueia excessos; não chama serviço de gravação', async () => {
  const ambiente = ['ADMIN_USER', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'];
  const anterior = Object.fromEntries(ambiente.map(k => [k, process.env[k]]));
  process.env.ADMIN_USER = 'teste';
  process.env.ADMIN_PASSWORD = 'senha-ficticia';
  process.env.ADMIN_SESSION_SECRET = 'segredo-ficticio-apenas-para-teste';
  let chamadas = 0;
  const app = express();
  app.use(express.json());
  app.use(authRoutes);
  app.use('/api/legado/clientes-creditos', criarRouter({
    extrair: async buffers => {
      chamadas++;
      assert.ok(buffers.every(Buffer.isBuffer));
      return { cheques: buffers.map((_, i) => ({ ...exemplo, numeroCheque: String(i + 1) })), avisos: [] };
    }
  }));
  const servidor = app.listen(0, '127.0.0.1');
  await new Promise(r => servidor.once('listening', r));
  try {
    const origem = 'http://127.0.0.1:' + servidor.address().port;
    const base = origem + '/api/legado/clientes-creditos/40/cheques/ia';
    const login = await fetch(origem + '/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario: 'teste', senha: 'senha-ficticia' })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const autorizados = { Cookie: cookie, Origin: origem, 'X-Cheques-IA': '1' };
    const foto = await png();
    const form = (quantidade, conteudo = foto, campo = 'images') => {
      const dados = new FormData();
      for (let i = 0; i < quantidade; i++) dados.append(campo, new Blob([conteudo], { type: 'image/png' }), 'ficticio.png');
      return dados;
    };
    const enviar = (headers, body, url = base) => fetch(url, { method: 'POST', headers, body });
    assert.equal((await enviar({}, form(1))).status, 401);
    assert.equal((await enviar({ Cookie: cookie }, form(1))).status, 403);
    assert.equal((await enviar({ ...autorizados, Origin: 'https://evil.invalid' }, form(1))).status, 403);
    assert.equal((await enviar({ ...autorizados, 'Sec-Fetch-Site': 'cross-site' }, form(1))).status, 403);
    assert.equal((await enviar(autorizados, form(1), base.replace('/40/', '/abc/'))).status, 400);
    assert.equal((await enviar({ ...autorizados, 'Content-Type': 'application/json' }, '{}')).status, 415);
    assert.equal((await enviar(autorizados, form(MAX_IMAGES + 1))).status, 400);
    assert.equal((await enviar(autorizados, form(1, Buffer.alloc(MAX_BYTES + 1)))).status, 400);
    assert.equal((await enviar(autorizados, form(1, foto, 'outro'))).status, 400);
    assert.equal(chamadas, 0);
    const r = await enviar(autorizados, form(MAX_IMAGES));
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
    const resultado = await r.json();
    assert.equal(resultado.success, true);
    assert.equal(resultado.data.cheques.length, MAX_IMAGES);
    assert.equal(chamadas, 1);
  } finally {
    servidor.closeAllConnections();
    await new Promise(r => servidor.close(r));
    for (const k of ambiente) {
      if (anterior[k] === undefined) delete process.env[k]; else process.env[k] = anterior[k];
    }
  }
});
