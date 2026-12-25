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

function fakeClock(window) {
  let now = 0;
  let sequence = 0;
  const pending = new Map();
  const add = (fn, delay, interval, args) => {
    const id = ++sequence;
    pending.set(id, { fn, due: now + Math.max(0, Number(delay) || 0), interval, args });
    return id;
  };
  window.Date.now = () => now;
  window.setTimeout = (fn, delay, ...args) => add(fn, delay, null, args);
  window.clearTimeout = (id) => pending.delete(id);
  window.setInterval = (fn, delay, ...args) => add(fn, delay, Math.max(1, Number(delay) || 0), args);
  window.clearInterval = window.clearTimeout;
  return {
    get now() { return now; },
    async advance(ms) {
      const end = now + ms;
      let steps = 0;
      while (true) {
        const next = [...pending].filter(([, task]) => task.due <= end).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
        if (!next) break;
        if (++steps > 2000) throw new Error('Timer loop');
        const [id, task] = next;
        now = task.due;
        if (task.interval === null) pending.delete(id);
        else task.due += task.interval;
        task.fn(...task.args);
        await settle();
      }
      now = end;
      await settle();
    }
  };
}

async function page(t, handler, { clock: useClock = false } = {}) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url: 'https://catalogo-aluminio-jr.onrender.com/admin/migracao-firebird', pretendToBeVisual: true });
  const calls = [];
  const clock = useClock ? fakeClock(dom.window) : null;
  dom.window.fetch = async (url, options) => { calls.push({ url, options }); return handler(url, options, calls); };
  dom.window.eval(script);
  await settle();
  t.after(() => dom.window.close());
  return { window: dom.window, document: dom.window.document, calls, clock, get: (id) => dom.window.document.getElementById(id) };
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

function waiverProgress({ pending = false, complete = false } = {}) {
  const data = progress(pending ? 'erro' : complete ? 'concluido' : 'executando');
  data.escopo.tabelas = [
    { nome: 'GEORGE_PROD_GRUPO', sistemas: ['Java'] },
    { nome: 'GEORGE_PROD_SERIE', sistemas: ['Java'] }
  ];
  Object.assign(data.job, {
    id: '9d6c6c74-0c58-4d28-a478-fb6bbea35575', versao: 17950,
    etapa: complete ? 'concluido' : 'copia',
    tabela_atual: pending ? 'GEORGE_PROD_GRUPO' : complete ? null : 'GEORGE_PROD_SERIE',
    linhas_totais: '301337', linhas_copiadas: complete ? '300167' : '293330',
    linhas_a_copiar: pending ? '301337' : '300167', linhas_dispensadas: pending ? '0' : '1170',
    concluido_com_dispensa: complete, tabelas_concluidas: complete ? 44 : 0,
    retomada_automatica: false,
    erro: pending ? { codigo: 'SOURCE_FLOAT_NONFINITE_UNSUPPORTED', mensagem: 'A execução parou para revisão.' } : null,
    dispensa_autorizada_pendente: pending ? {
      tabela: 'GEORGE_PROD_GRUPO', linhas_preservadas: '2100', linhas_dispensadas: '1170', proxima_tabela: 'GEORGE_PROD_SERIE'
    } : null,
    tabelas: [
      { nome: 'GEORGE_PROD_GRUPO', status: pending ? 'copiando' : complete ? 'concluido' : 'copiado',
        linhas_total: '3270', linhas_a_copiar: pending ? '3270' : '2100', linhas_dispensadas: pending ? '0' : '1170',
        linhas_copiadas: '2100', linhas_verificadas: complete ? '2100' : '0' },
      { nome: 'GEORGE_PROD_SERIE', status: complete ? 'concluido' : 'pendente',
        linhas_total: '50', linhas_a_copiar: '50', linhas_dispensadas: '0',
        linhas_copiadas: complete ? '50' : '0', linhas_verificadas: complete ? '50' : '0' }
    ]
  });
  return data;
}

test('dispensa autorizada aguarda Retomar manual e segue para a próxima tabela sem repetir POST', async (t) => {
  let data = waiverProgress({ pending: true });
  // A mensagem de erro numérico nunca pode entrar no retry, mesmo com sinalização incorreta.
  data.job.retomada_automatica = true;
  const p = await page(t, (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/retomar');
      assert.equal(options.body, '{}');
      assert.equal(options.headers['X-CSRF-Token'], 'token-de-teste');
      data = waiverProgress();
    }
    return response(data);
  }, { clock: true });
  assert.equal(p.get('waiver-pending').hidden, false);
  assert.match(p.get('waiver-pending').textContent, /2\.100.*preservados.*1\.170.*dispensados.*GEORGE_PROD_SERIE/);
  assert.equal(p.get('job-status').textContent, 'Aguardando Retomar');
  assert.equal(p.get('job-error').hidden, true);
  assert.equal(p.get('resume-button').disabled, false);
  assert.equal(p.get('waived-rows-stat').hidden, true);
  await p.clock.advance(90000);
  assert.equal(p.calls.filter(call => call.options.method === 'POST').length, 0);
  p.get('resume-button').click();
  p.get('resume-button').click();
  await settle();
  assert.equal(p.calls.filter(call => call.options.method === 'POST').length, 1);
  assert.equal(p.get('waiver-pending').hidden, true);
  assert.equal(p.get('current-table').textContent, 'Tabela atual: GEORGE_PROD_SERIE');
  assert.equal(p.get('copied-rows').textContent, '293.330');
  assert.equal(p.get('waived-rows').textContent, '1.170');
});

test('progresso com dispensa usa meta de cópia e mantém o total original separado', async (t) => {
  const p = await page(t, () => response(waiverProgress()));
  assert.equal(p.get('total-progress').value, 97.72);
  assert.equal(p.get('progress-label').textContent, 'Cópia de 300.167 registros');
  assert.equal(p.get('copied-rows').textContent, '293.330');
  assert.equal(p.get('waived-rows-stat').hidden, false);
  assert.equal(p.get('waived-rows').textContent, '1.170');
  assert.match(p.get('waiver-summary').textContent, /301\.337.*300\.167.*1\.170/);
  const group = p.document.querySelector('.table-item');
  assert.equal(group.querySelector('.table-status').textContent, 'Cópia recebida com dispensa');
  assert.match(group.textContent, /2\.100 \/ 2\.100 copiadas/);
  assert.match(group.textContent, /1\.170 dispensadas por autorização/);
  assert.match(group.textContent, /3\.270 na origem/);
  assert.equal(p.get('complete-message').hidden, true);
});

test('conclusão com dispensa não apresenta linhas dispensadas como copiadas ou conferidas', async (t) => {
  const p = await page(t, () => response(waiverProgress({ complete: true })));
  assert.equal(p.get('complete-message').hidden, false);
  assert.equal(p.get('complete-title').textContent, 'Cópia conferida com dispensa autorizada.');
  assert.match(p.get('complete-description').textContent, /300\.167 registros copiados e conferidos; 1\.170 dispensados/);
  assert.equal(p.get('current-step').textContent, 'Migração conferida com dispensa autorizada');
  assert.equal(p.get('job-status').textContent, 'Conferida com dispensa');
  assert.equal(p.get('copied-rows').textContent, '300.167');
  assert.equal(p.get('total-progress').value, 100);
  assert.equal(p.get('verify-button').disabled, false);
  const group = p.document.querySelector('.table-item');
  assert.equal(group.querySelector('.table-status').textContent, 'Conferida com dispensa');
  assert.match(group.textContent, /2\.100 conferidas/);
  assert.doesNotMatch(group.textContent, /3\.270 (copiadas|conferidas)/);
});

test('status antigo sem campos de dispensa conserva progresso e apresentação originais', async (t) => {
  const p = await page(t, () => response(progress()));
  assert.equal(p.get('waiver-pending').hidden, true);
  assert.equal(p.get('waived-rows-stat').hidden, true);
  assert.equal(p.get('waiver-summary').hidden, true);
  assert.equal(p.get('total-progress').value, 20);
  assert.equal(p.get('progress-label').textContent, 'Cópia de 1.000 registros');
  assert.doesNotMatch(p.get('table-list').textContent, /dispensa/);
});

const transient = () => {
  const data = progress('erro');
  data.job.id = '9d6c6c74-0c58-4d28-a478-fb6bbea35575';
  data.job.versao = 3099;
  data.job.retomada_automatica = true;
  data.job.erro = { codigo: 'PONTE_INDISPONIVEL', mensagem: 'A fábrica não respondeu.' };
  return data;
};
const mutations = (p) => p.calls.filter((call) => call.options.method === 'POST');

test('falha temporária aguarda 30 segundos, confere o estado e retoma a mesma versão', async (t) => {
  let data = transient();
  const p = await page(t, (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/retomar-automaticamente');
      assert.deepEqual(JSON.parse(options.body), { jobId: data.job.id, version: 3099 });
      assert.equal(options.headers['X-CSRF-Token'], 'token-de-teste');
      assert.equal(options.headers['Content-Type'], 'application/json');
      data = progress();
    }
    return response(data);
  }, { clock: true });
  assert.match(p.get('action-description').textContent, /30 segundos/);
  assert.equal(p.get('pause-button').disabled, false);
  assert.match(p.get('job-error').textContent, /automaticamente/);
  await p.clock.advance(29999);
  assert.equal(mutations(p).length, 0);
  await p.clock.advance(1);
  assert.equal(mutations(p).length, 1);
  const index = p.calls.findIndex((call) => call.options.method === 'POST');
  assert.equal(p.calls[index - 1].url, '/api/admin/migracao-firebird/status');
  assert.equal(p.calls[index + 1].url, '/api/admin/migracao-firebird/status');
  assert.equal(p.get('job-status').textContent, 'Em andamento');
  assert.equal(p.get('copied-rows').textContent, '200');
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 1);
});

test('nova falha sem avanço espera 60 segundos em vez de repetir rapidamente', async (t) => {
  let data = transient();
  const attemptedAt = [];
  const p = await page(t, (_url, options) => {
    if (options.method === 'POST') {
      attemptedAt.push(p.clock.now);
      data.job.versao += 1;
    }
    return response(data);
  }, { clock: true });
  await p.clock.advance(30000);
  assert.deepEqual(attemptedAt, [30000]);
  assert.match(p.get('action-description').textContent, /60 segundos/);
  await p.clock.advance(59999);
  assert.equal(attemptedAt.length, 1);
  await p.clock.advance(1);
  assert.deepEqual(attemptedAt, [30000, 90000]);
});

test('Pausar durante a espera cancela a retomada automática e preserva os números', async (t) => {
  let data = transient();
  const p = await page(t, (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/pausar');
      data.job.status = 'pausado';
      data.job.retomada_automatica = false;
      data.job.erro = null;
    }
    return response(data);
  }, { clock: true });
  await p.clock.advance(12000);
  p.get('pause-button').click();
  await settle();
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 1);
  assert.equal(p.get('job-status').textContent, 'Pausada');
  assert.equal(p.get('copied-rows').textContent, '200');
  assert.equal(p.get('resume-button').disabled, false);
});

test('pausa durante a reconsulta impede que uma resposta antiga envie retomada', async (t) => {
  let data = transient();
  let releaseRead;
  let holdRead = false;
  const p = await page(t, async (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/pausar');
      data.job.status = 'pausado';
      data.job.retomada_automatica = false;
      data.job.erro = null;
    } else if (holdRead) {
      holdRead = false;
      const previous = structuredClone(data);
      await new Promise((resolve) => { releaseRead = resolve; });
      return response(previous);
    }
    return response(data);
  }, { clock: true });
  await p.clock.advance(29999);
  holdRead = true;
  await p.clock.advance(1);
  assert.equal(typeof releaseRead, 'function');
  assert.equal(p.get('pause-button').disabled, false);
  p.get('pause-button').click();
  releaseRead();
  await settle();
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 1);
  assert.equal(p.get('job-status').textContent, 'Pausada');
});

test('Pausar continua disponível durante o POST automático em voo', async (t) => {
  let data = transient();
  let releaseResume;
  const p = await page(t, async (url, options) => {
    if (options.method === 'POST' && url.endsWith('/retomar-automaticamente')) {
      await new Promise((resolve) => { releaseResume = resolve; });
    } else if (options.method === 'POST') {
      assert.equal(url, '/api/admin/migracao-firebird/pausar');
      data.job.status = 'pausado';
      data.job.retomada_automatica = false;
      data.job.erro = null;
    }
    return response(data);
  }, { clock: true });
  await p.clock.advance(30000);
  assert.equal(typeof releaseResume, 'function');
  assert.equal(p.get('pause-button').disabled, false);
  p.get('pause-button').click();
  await settle();
  assert.equal(mutations(p).length, 2);
  releaseResume();
  await settle();
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 2);
  assert.equal(p.get('job-status').textContent, 'Pausada');
});

test('queda da consulta cancela a tentativa, mantém progresso e reconecta pelo polling', async (t) => {
  let fail = false;
  let data = transient();
  const p = await page(t, (_url, options) => {
    if (fail) throw new Error('Rede indisponível');
    if (options.method === 'POST') data = progress();
    return response(data);
  }, { clock: true });
  fail = true;
  await p.clock.advance(60000);
  assert.equal(mutations(p).length, 0);
  assert.equal(p.get('copied-rows').textContent, '200');
  assert.equal(p.get('network-message').hidden, false);
  fail = false;
  await p.clock.advance(3000);
  assert.equal(p.get('network-message').hidden, true);
  await p.clock.advance(29999);
  assert.equal(mutations(p).length, 0);
  await p.clock.advance(1);
  assert.equal(mutations(p).length, 1);
});

test('resposta perdida da retomada é reconciliada por GET sem repetir uma execução ativa', async (t) => {
  let data = transient();
  const p = await page(t, (_url, options) => {
    if (options.method === 'POST') {
      data.job.status = 'executando';
      data.job.retomada_automatica = false;
      data.job.versao += 1;
      data.job.erro = null;
      throw new Error('Resposta perdida depois de aceitar');
    }
    return response(data);
  }, { clock: true });
  await p.clock.advance(150000);
  assert.equal(mutations(p).length, 1);
  assert.equal(p.get('job-status').textContent, 'Em andamento');
  assert.equal(p.get('copied-rows').textContent, '200');
});

test('pausa, conclusão, integridade e identificadores inválidos nunca retomam sozinhos', async (t) => {
  const cases = [
    { status: 'pausado' }, { status: 'pausando' }, { status: 'concluido' },
    { retomada_automatica: false }, { versao: -1 }, { versao: '3099' }, { versao: 1.5 }, { id: 'outro' },
    { erro: { codigo: 'CHECKPOINT_DIVERGENTE', mensagem: 'Conferir lotes.' } },
    { erro: { codigo: 'PAUSA_SOLICITADA', mensagem: 'Pausa solicitada.' } }
  ];
  for (const patch of cases) {
    const data = transient();
    Object.assign(data.job, patch);
    const p = await page(t, () => response(data), { clock: true });
    await p.clock.advance(120000);
    assert.equal(mutations(p).length, 0, JSON.stringify(patch));
  }
});

test('401 cancela tentativa pendente e 403 impede novas retomadas automáticas', async (t) => {
  let authenticated = true;
  const p = await page(t, () => authenticated ? response(transient()) : response({ erro: 'Sessão expirada' }, 401), { clock: true });
  authenticated = false;
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 0);
  assert.equal(p.get('auth-message').hidden, false);
  authenticated = true;
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 0);

  const forbidden = await page(t, (_url, options) => options.method === 'POST' ? response({ ok: false, erro: 'Não autorizado' }, 403) : response(transient()), { clock: true });
  await forbidden.clock.advance(150000);
  assert.equal(mutations(forbidden).length, 1);
  assert.match(forbidden.get('action-description').textContent, /falha de autorização/);
});

test('pagehide cancela a tentativa e pageshow retoma polling com um único timer', async (t) => {
  let data = transient();
  const p = await page(t, (_url, options) => {
    if (options.method === 'POST') data = progress();
    return response(data);
  }, { clock: true });
  await p.clock.advance(12000);
  p.window.dispatchEvent(new p.window.Event('pagehide'));
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 0);
  const event = new p.window.Event('pageshow');
  Object.defineProperty(event, 'persisted', { value: true });
  p.window.dispatchEvent(event);
  await settle();
  await p.clock.advance(30000);
  assert.equal(mutations(p).length, 1);
  await p.clock.advance(120000);
  assert.equal(mutations(p).length, 1);
});


test('401 interrompe polling e somente revalidação manual recupera sessão e consultas', async (t) => {
  let authenticated = true;
  const p = await page(t, () => authenticated ? response(progress()) : response({ erro: 'Sessão expirada' }, 401), { clock: true });
  authenticated = false;
  await p.clock.advance(3000);
  assert.equal(p.get('auth-message').hidden, false);
  assert.equal(p.get('connection-status').textContent, 'Sessão expirada');
  assert.equal(p.get('copied-rows').textContent, '200');
  const calls = p.calls.length;
  await p.clock.advance(120000);
  p.window.dispatchEvent(new p.window.Event('online'));
  p.document.dispatchEvent(new p.window.Event('visibilitychange'));
  await settle();
  assert.equal(p.calls.length, calls);
  assert.equal(mutations(p).length, 0);
  authenticated = true;
  p.get('refresh-button').click();
  await settle();
  assert.equal(p.calls.length, calls + 1);
  assert.equal(p.get('auth-message').hidden, true);
  assert.equal(p.get('connection-status').textContent, 'Conectado');
  await p.clock.advance(3000);
  assert.equal(p.calls.length, calls + 2);
  assert.equal(mutations(p).length, 0);
});
