const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'views/admin/migracao-firebird.html'), 'utf8');
const script = fs.readFileSync(path.join(root, 'public/js/admin/migracao-firebird.js'), 'utf8');
const scope = {
  total: 47, pendentes: 44, preservadas: ['UFS', 'MUNICIPIOS', 'FAVORECIDOS'],
  excluidas: ['COMISSOES', 'TITULOSARECEBER', 'PLANOSPAGAMENTO', 'TIPOSMOVIMENTO', 'MATERIASPRIMAS', 'CARGOS'],
  tabelas: [{ nome: 'GRUPOS', sistemas: ['Java'] }, { nome: 'SAIDAS', sistemas: ['Render', 'Java'] }],
  avisos: ['A troca das telas depende de adaptação.']
};
const ready = () => ({ ok: true, csrfToken: 'token-de-teste', escopo: structuredClone(scope), job: null });
const progress = (status = 'executando') => ({
  ...ready(),
  job: {
    id: 'job-teste', status, etapa: 'copia', tabela_atual: 'SAIDAS', total_tabelas: 44,
    tabelas_concluidas: 1, linhas_copiadas: '200', linhas_totais: '1000', erro: null,
    tabelas: [
      { nome: 'GRUPOS', status: 'concluido', linhas_total: '10', linhas_copiadas: '10', linhas_verificadas: '10' },
      { nome: 'SAIDAS', status: 'copiando', linhas_total: '990', linhas_copiadas: '190', linhas_verificadas: '0' }
    ]
  }
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
async function settle() { for (let index = 0; index < 5; index += 1) await tick(); }
function response(data, status = 200) {
  return { status, ok: status >= 200 && status < 300, headers: { get: () => 'application/json' }, json: async () => structuredClone(data) };
}

async function page(t, handler) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://catalogo-aluminio-jr.onrender.com/admin/migracao-firebird', pretendToBeVisual: true });
  const calls = [];
  dom.window.fetch = async (url, options) => { calls.push({ url, options }); return handler(url, options, calls); };
  dom.window.eval(script);
  await settle();
  t.after(() => dom.window.close());
  return { window: dom.window, document: dom.window.document, calls, get: (id) => dom.window.document.getElementById(id) };
}

test('abrir a página consulta o progresso e não inicia a migração', async (t) => {
  const p = await page(t, () => response(ready()));
  assert.equal(p.calls.length, 1);
  assert.equal(p.calls[0].url, '/api/admin/migracao-firebird/status');
  assert.equal(p.calls[0].options.method, undefined);
  assert.equal(p.get('start-button').disabled, false);
  assert.equal(p.get('pause-button').disabled, true);
  assert.equal(p.get('resume-button').disabled, true);
  assert.equal(p.get('remaining-count').textContent, '44');
  assert.equal(p.document.querySelectorAll('.table-item').length, 2);
  assert.match(p.get('table-list').textContent, /Render · Java/);
  assert.equal(p.get('complete-message').hidden, true);
});

test('iniciar exige clique, envia o token CSRF e impede duplo envio', async (t) => {
  let started = false;
  let release;
  const p = await page(t, async (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/iniciar');
      assert.equal(options.headers['X-CSRF-Token'], 'token-de-teste');
      assert.equal(options.headers['Content-Type'], 'application/json');
      assert.equal(options.body, '{}');
      assert.equal(options.credentials, 'same-origin');
      await new Promise((resolve) => { release = resolve; });
      started = true;
      return response({ ok: true });
    }
    return response(started ? progress() : ready());
  });
  p.get('start-button').click();
  p.get('start-button').click();
  await settle();
  assert.equal(p.get('start-button').disabled, true);
  assert.equal(p.calls.filter((call) => call.options.method === 'POST').length, 1);
  release();
  await settle();
  assert.equal(p.get('pause-button').disabled, false);
  assert.equal(p.get('start-button').disabled, true);
  assert.equal(p.get('copied-rows').textContent, '200');
  assert.equal(p.get('total-progress').value, 20);
});

test('pausa é solicitada uma vez e Retomar só aparece disponível após a pausa', async (t) => {
  let state = 'executando';
  const p = await page(t, (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/pausar');
      state = 'pausando';
      return response({ ok: true });
    }
    return response(progress(state));
  });
  p.get('pause-button').click();
  await settle();
  assert.equal(p.get('pause-button').disabled, true);
  assert.equal(p.get('resume-button').disabled, true);
  assert.match(p.get('current-step').textContent, /antes de pausar/);
  state = 'pausado';
  p.get('refresh-button').click();
  await settle();
  assert.equal(p.get('resume-button').disabled, false);
  assert.equal(p.get('verify-button').disabled, true);
  assert.equal(p.calls.filter((call) => call.options.method === 'POST').length, 1);
});

test('queda de rede preserva o último progresso e não repete ações', async (t) => {
  let fail = false;
  const p = await page(t, () => {
    if (fail) throw new Error('erro de rede');
    return response(progress());
  });
  fail = true;
  p.get('refresh-button').click();
  await settle();
  assert.equal(p.get('network-message').hidden, false);
  assert.equal(p.get('copied-rows').textContent, '200');
  assert.equal(p.get('pause-button').disabled, true);
  assert.equal(p.document.querySelectorAll('.table-item').length, 2);
  fail = false;
  p.get('refresh-button').click();
  await settle();
  assert.equal(p.get('network-message').hidden, true);
  assert.equal(p.get('pause-button').disabled, false);
  assert.equal(p.calls.some((call) => call.options.method === 'POST'), false);
});

test('sessão expirada mostra login e bloqueia todas as alterações', async (t) => {
  const p = await page(t, () => response({ erro: 'Sessão expirada' }, 401));
  assert.equal(p.get('auth-message').hidden, false);
  assert.match(p.get('login-link').href, /\/login\?next=%2Fadmin%2Fmigracao-firebird$/);
  for (const id of ['start-button', 'pause-button', 'resume-button', 'verify-button']) assert.equal(p.get(id).disabled, true);
  assert.equal(p.calls.some((call) => call.options.method === 'POST'), false);
});

test('conclusão habilita apenas nova verificação e distingue a adaptação das telas', async (t) => {
  const final = progress('concluido');
  final.job.linhas_copiadas = '1000';
  final.job.tabelas_concluidas = 44;
  const p = await page(t, () => response(final));
  assert.equal(p.get('complete-message').hidden, false);
  assert.match(p.get('complete-message').textContent, /troca das telas.*próxima etapa/);
  assert.equal(p.get('total-progress').value, 100);
  assert.equal(p.get('verify-button').disabled, false);
  assert.equal(p.get('start-button').disabled, true);
  assert.equal(p.get('resume-button').disabled, true);
});

test('dados exibidos são tratados como texto, inclusive nomes e erros', async (t) => {
  const data = progress('erro');
  data.escopo.tabelas[0].nome = '<img src=x onerror=window.pwned=true>';
  data.escopo.avisos = ['<script>window.pwned=true</script>'];
  data.job.erro = { codigo: 'teste', mensagem: '<img src=x onerror=window.pwned=true>' };
  const p = await page(t, () => response(data));
  assert.equal(p.document.querySelectorAll('#table-list img, #job-error img, #scope-warnings script').length, 0);
  assert.equal(p.window.pwned, undefined);
  assert.match(p.get('job-error').textContent, /<img/);
  assert.match(p.get('table-list').textContent, /<img/);
});

test('contagens grandes permanecem exatas e a busca não altera a execução', async (t) => {
  const data = progress();
  data.job.linhas_copiadas = '9007199254740993';
  data.job.linhas_totais = '18014398509481986';
  const p = await page(t, () => response(data));
  assert.equal(p.get('copied-rows').textContent, '9.007.199.254.740.993');
  assert.equal(p.get('total-progress').value, 50);
  p.get('table-filter').value = 'said';
  p.get('table-filter').dispatchEvent(new p.window.Event('input'));
  assert.equal(p.document.querySelectorAll('.table-item').length, 1);
  assert.match(p.get('table-list-count').textContent, /1 de 2/);
  assert.equal(p.calls.length, 1);
});

test('resultado incerto de POST não dispara nova tentativa automática', async (t) => {
  const p = await page(t, (url, options) => {
    if (options.method === 'POST') throw new Error('conexão caiu após envio');
    return response(ready());
  });
  p.get('start-button').click();
  await settle();
  assert.equal(p.get('start-button').disabled, true);
  assert.equal(p.get('job-error').hidden, false);
  assert.match(p.get('job-error').textContent, /confirmar a solicitação/);
  assert.equal(p.calls.filter((call) => call.options.method === 'POST').length, 1);
});

test('status copiada persistido pelo backend é mostrado como cópia recebida', async (t) => {
  const data = progress('verificando');
  data.job.tabelas[0].status = 'copiada';
  const p = await page(t, () => response(data));
  assert.equal(p.document.querySelector('.table-status').textContent, 'Cópia recebida');
  assert.equal(p.get('complete-message').hidden, true);
});
