'use strict';

const crypto = require('node:crypto');
const { AUTHORISED_WAIVER, copyTarget, waiverFor, pendingWaiver } = require('./waiver');
const FIRST_LOT = 'firebird-lote1-60f75b9b8b929254fe3901eb6ab20533bcd49608fb0068928fedf825a862e7ee';
const FIRST_HASH = FIRST_LOT.slice('firebird-lote1-'.length);
const PAGE_SIZE = 50;
const MAX_COUNT = 2147483647;

const MESSAGES = {
  PONTE_NAO_CONFIGURADA: 'A conexão com a fábrica precisa ser configurada no servidor.',
  PONTE_ACESSO_RECUSADO: 'A conexão da fábrica recusou o acesso. A chave de acesso precisa ser conferida no servidor.',
  PONTE_INDISPONIVEL: 'A fábrica não respondeu pelo Cloudflare. Confira se o computador, a API e o túnel estão ligados. O progresso salvo foi mantido.',
  PONTE_TEMPO_ESGOTADO: 'A consulta à fábrica excedeu o tempo permitido. O progresso salvo foi mantido.',
  PONTE_RESPOSTA_INVALIDA: 'A conexão da fábrica não devolveu uma resposta válida. O progresso foi salvo para revisão e retomada.',
  PONTE_RESPOSTA_GRANDE: 'Uma resposta ultrapassou o limite de transferência. A execução parou sem descartar campos.',
  PONTE_CONTRATO_INVALIDO: 'A API da fábrica não confirmou uma leitura completa e somente leitura. A execução foi interrompida.',
  SOURCE_DATABASE_NOT_READ_ONLY: 'O Firebird está permitindo gravações. Reative o bloqueio de gravação antes de retomar.',
  SOURCE_SCHEMA_CHANGED: 'A estrutura do Firebird mudou em relação à lista aprovada. É necessário conferir a mudança antes de continuar.',
  SOURCE_IDENTITY_CHANGED: 'A origem mudou durante a migração. A cópia foi interrompida para evitar misturar bancos diferentes.',
  SOURCE_FLOAT_NONFINITE_UNSUPPORTED: 'Foi encontrado um valor numérico que a conexão atual não consegue transportar com fidelidade. A execução parou para revisão.',
  DISPENSA_INVALIDA: 'O registro da dispensa autorizada não confere. A execução parou e os dados salvos foram mantidos.',
  DISPENSA_CHECKPOINT_DIVERGENTE: 'O progresso salvo não corresponde à dispensa autorizada. A execução parou e os dados salvos foram mantidos.',
  PRIMEIRO_LOTE_DIVERGENTE: 'O arquivo do primeiro lote já importado não confere com o lote aprovado. A execução parou para revisão.',
  CONTAGEM_DIVERGENTE: 'A quantidade de registros mudou ou a resposta veio incompleta. A execução parou para preservar a conferência.',
  CHECKPOINT_DIVERGENTE: 'A sequência dos lotes salvos não conferiu. A execução parou para revisão; o progresso foi mantido.',
  CONTEUDO_DIVERGENTE: 'A conferência encontrou diferença entre a origem e a cópia. Nenhum dado existente será sobrescrito automaticamente.',
  RECONEXAO: 'A conexão com a fábrica foi interrompida. O sistema está tentando novamente; o progresso salvo foi mantido.',
  PAUSA_SOLICITADA: 'A pausa solicitada foi respeitada. O progresso salvo foi mantido.',
  FALHA_MIGRACAO: 'A execução parou para revisão. O progresso salvo foi mantido. Informe o código exibido abaixo.',
};
function fail(code) { const err = new Error(code); err.code = code; throw err; }
function safeError(err) {
  const candidate = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]{2,70}$/.test(err.code) ? err.code : 'FALHA_MIGRACAO';
  let message = MESSAGES[candidate];
  if (!message && /SPACE|BUDGET|CAPACITY|DISCO|LIMITE/.test(candidate)) message = 'O espaço reservado para a migração foi atingido. A execução parou; será necessário revisar a capacidade do PostgreSQL antes de retomar.';
  if (!message && /COMMIT.*(UNKNOWN|UNCERTAIN|INDETERMINADO)/.test(candidate)) message = 'A conexão caiu na confirmação de um lote. Retomar conferirá o que já foi salvo antes de continuar.';
  if (!message && /DIVERG|CHECKSUM|INTEGRITY|TAMPER|STRUCTURE|SCHEMA/.test(candidate)) message = MESSAGES.CONTEUDO_DIVERGENTE;
  return { codigo: candidate, mensagem: `${message || MESSAGES.FALHA_MIGRACAO} (${candidate})` };
}
function count(value) {
  if (!/^(0|[1-9][0-9]*)$/.test(String(value)) || BigInt(value) > BigInt(MAX_COUNT)) fail('CONTAGEM_DIVERGENTE');
  return Number(value);
}
function sameSnapshot(a, b) {
  return a?.readOnly === true && b?.readOnly === true && a.identity === b.identity &&
    a.catalogFingerprint === b.catalogFingerprint && a.tables === b.tables && a.columns === b.columns;
}

function createService({ store, source, contract, pool, verifyFirstBatch,
  now = () => Date.now(), log = code => console.error('[migracao-firebird]', code) }) {
  const tables = [...contract.tabelas].sort((a, b) => a.prioridade - b.prioridade || a.nome.localeCompare(b.nome));
  const owner = crypto.randomUUID();
  let timer = null;
  let running = false;
  let enabled = false;
  let validatedSource = null;

  async function checkFirstBatch() {
    if (verifyFirstBatch) {
      if (await verifyFirstBatch() !== true) fail('PRIMEIRO_LOTE_DIVERGENTE');
      return;
    }
    const result = await pool.query('SELECT bytes_gzip FROM erp_legado.lotes WHERE lote_id=$1', [FIRST_LOT]);
    const data = result.rows[0]?.bytes_gzip;
    if (result.rows.length !== 1 || !Buffer.isBuffer(data) || data.length !== 889175 ||
        crypto.createHash('sha256').update(data).digest('hex') !== FIRST_HASH) fail('PRIMEIRO_LOTE_DIVERGENTE');
  }
  function scope() {
    return { total: contract.aprovadas_total, pendentes: tables.length,
      preservadas: contract.ja_preservadas, excluidas: contract.excluidas,
      tabelas: tables.map(t => ({ nome: t.nome,
        sistemas: [t.uso_render ? 'Render' : null, t.uso_java ? 'Java' : null].filter(Boolean) })),
      avisos: [
        'O computador da fábrica, a API e o túnel do Cloudflare precisam continuar ligados.',
        'Os clientes já importados serão preservados.',
        'Esta etapa copia e confere os dados. A troca das telas para o PostgreSQL será feita depois da conferência.'
      ] };
  }
  function publicJob(job) {
    if (!job) return null;
    const state = job.state || {};
    const all = job.tables || [];
    const phases = { preflight: 'preflight', preflight_snapshot: 'preflight', preflight_counts: 'preflight',
      prepare: 'estrutura', copy: 'copia', verify: 'verificacao', final: 'finalizacao', complete: 'concluido' };
    let current;
    if (state.phase === 'copy') current = tables[state.tableIndex || 0];
    if (state.phase === 'verify') current = tables[state.verifyTableIndex || 0];
    if (state.phase === 'preflight_counts') current = tables[state.preflightIndex || 0];
    const status = job.pauseRequested && !['pausado', 'concluido', 'erro'].includes(job.status) ? 'pausando' : job.status;
    const error = job.error ? safeError(job.error) : null;
    const waived = all.reduce((sum, row) => sum + BigInt(waiverFor(job, row)?.skippedRows || 0), 0n);
    const totalsKnown = all.length === tables.length && all.every(t => t.total != null);
    return { id: job.id, versao: job.version, status,
      retomada_automatica: status === 'erro' && job.pauseRequested === false &&
        ['PONTE_INDISPONIVEL', 'PONTE_TEMPO_ESGOTADO'].includes(error?.codigo),
      etapa: phases[state.phase] || 'preflight', tabela_atual: current?.nome || null,
      total_tabelas: tables.length, tabelas_concluidas: all.filter(t => t.status === 'concluido').length,
      linhas_copiadas: all.reduce((sum, t) => sum + BigInt(t.copied || 0), 0n).toString(),
      linhas_totais: totalsKnown ? all.reduce((sum, t) => sum + BigInt(t.total), 0n).toString() : null,
      linhas_a_copiar: totalsKnown ? all.reduce((sum, t) => sum + BigInt(copyTarget(job, t)), 0n).toString() : null,
      linhas_dispensadas: waived.toString(),
      concluido_com_dispensa: status === 'concluido' && waived > 0n,
      dispensa_autorizada_pendente: pendingWaiver(job) ? {
        tabela: AUTHORISED_WAIVER.tableName,
        linhas_preservadas: String(AUTHORISED_WAIVER.retainedRows),
        linhas_dispensadas: String(AUTHORISED_WAIVER.skippedRows),
        proxima_tabela: AUTHORISED_WAIVER.nextTableName,
      } : null,
      erro: status === 'pausado' && error?.codigo === 'PAUSA_SOLICITADA' ? null : error,
      iniciado_em: job.createdAt || job.iniciado_em, atualizado_em: job.updatedAt || job.atualizado_em,
      tabelas: tables.map(t => {
        const row = all.find(s => s.nome === t.nome) || {};
        return { nome: t.nome, status: row.status || 'pendente', linhas_total: row.total ?? null,
          linhas_copiadas: String(row.copied || 0), linhas_verificadas: String(row.verified || 0),
          linhas_a_copiar: row.total == null ? null : String(copyTarget(job, row)),
          linhas_dispensadas: String(waiverFor(job, row)?.skippedRows || 0) };
      }) };
  }
  async function status() { return { ok: true, escopo: scope(), job: publicJob(await store.status()) }; }
  function schedule(ms = 200) {
    if (!enabled) return;
    clearTimeout(timer);
    timer = setTimeout(() => tick().catch(() => log('WORKER_TICK_FAILED')), ms);
    timer.unref?.();
  }
  async function ensureSource(job) {
    const key = `${job.id}:${job.state.sourceSnapshot?.identity || ''}`;
    if (validatedSource === key) return;
    const snapshot = await source.snapshot();
    if (!sameSnapshot(snapshot, job.state.sourceSnapshot)) fail('SOURCE_IDENTITY_CHANGED');
    validatedSource = key;
  }
  function withTable(job, name, patch) {
    return job.tables.map(t => t.nome === name ? { ...t, ...patch } : t);
  }
  async function step(job) {
    let state = { ...job.state };
    if (!state.phase || state.phase === 'preflight' || state.phase === 'preflight_snapshot') {
      await checkFirstBatch();
      const snapshot = await source.snapshot();
      if (snapshot.readOnly !== true || snapshot.tables !== tables.length || snapshot.columns !== contract.resumo.colunas) fail('SOURCE_SCHEMA_CHANGED');
      if (state.sourceSnapshot && !sameSnapshot(snapshot, state.sourceSnapshot)) fail('SOURCE_IDENTITY_CHANGED');
      state = { ...state, phase: 'preflight_counts', sourceSnapshot: snapshot, preflightIndex: 0 };
      validatedSource = `${job.id}:${snapshot.identity}`;
      return store.save(job, { state, status: 'verificando', error: null });
    }
    await ensureSource(job);
    if (state.phase === 'preflight_counts') {
      const table = tables[state.preflightIndex || 0];
      if (!table) return store.save(job, { state: { ...state, phase: 'prepare' } });
      await source.guard();
      const total = count(await source.count(table));
      await source.guard();
      return store.save(job, { state: { ...state, preflightIndex: (state.preflightIndex || 0) + 1 },
        tables: withTable(job, table.nome, { total, status: 'pendente' }) });
    }
    if (state.phase === 'prepare') {
      job = await store.ensureTarget(job);
      return store.save(job, { state: { ...job.state, phase: 'copy', tableIndex: 0, offset: 0 }, status: 'executando' });
    }
    if (state.phase === 'copy') {
      const table = tables[state.tableIndex || 0];
      if (!table) return store.save(job, { state: { ...state, phase: 'verify', verifyTableIndex: 0, verifyOffset: 0 }, status: 'verificando' });
      const progress = job.tables.find(t => t.nome === table.nome);
      const total = count(progress.total);
      const target = count(copyTarget(job, progress));
      const offset = count(state.offset || 0);
      if (offset > target || offset !== count(progress.copied)) fail('CONTAGEM_DIVERGENTE');
      if (offset === target) {
        if (count(await source.count(table)) !== total) fail('CONTAGEM_DIVERGENTE');
        await store.verifyTable(job, table);
        return store.save(job, { tables: withTable(job, table.nome, { status: 'copiado' }),
          state: { ...state, tableIndex: (state.tableIndex || 0) + 1, offset: 0 } });
      }
      const expected = Math.min(PAGE_SIZE, target - offset);
      const page = await source.readPage(table, { offset, limit: expected });
      if (page.offset !== offset || page.rows.length !== expected || page.nextOffset !== offset + expected) fail('CONTAGEM_DIVERGENTE');
      return store.writePage(job, table, offset, page.rows);
    }
    if (state.phase === 'verify') {
      const table = tables[state.verifyTableIndex || 0];
      if (!table) return store.save(job, { state: { ...state, phase: 'final' } });
      const progress = job.tables.find(t => t.nome === table.nome);
      const total = count(progress.total);
      const target = count(copyTarget(job, progress));
      const offset = count(state.verifyOffset || 0);
      if (offset > target || count(progress.copied) !== target) fail('CONTAGEM_DIVERGENTE');
      if (offset === target) {
        await source.guard();
        if (count(await source.count(table)) !== total) fail('CONTAGEM_DIVERGENTE');
        await store.verifyTable(job, table);
        return store.save(job, { tables: withTable(job, table.nome, { status: 'concluido', verified: target }),
          state: { ...state, verifyTableIndex: (state.verifyTableIndex || 0) + 1, verifyOffset: 0 } });
      }
      const expected = Math.min(PAGE_SIZE, target - offset);
      const page = await source.readPage(table, { offset, limit: expected });
      const actual = await store.readPage(job, table, offset, expected);
      if (page.offset !== offset || page.rows.length !== expected || page.nextOffset !== offset + expected) fail('CONTAGEM_DIVERGENTE');
      if (JSON.stringify(page.rows) !== JSON.stringify(actual)) fail('CONTEUDO_DIVERGENTE');
      return store.save(job, { tables: withTable(job, table.nome, { status: 'verificando', verified: page.nextOffset }),
        state: { ...state, verifyOffset: page.nextOffset } });
    }
    if (state.phase === 'final' || state.phase === 'complete') {
      const final = await source.snapshot();
      if (!sameSnapshot(final, state.sourceSnapshot)) fail('SOURCE_IDENTITY_CHANGED');
      await checkFirstBatch();
      if (job.tables.length !== tables.length || job.tables.some(t => t.status !== 'concluido' ||
          count(t.copied) !== count(copyTarget(job, t)) || count(t.verified) !== count(copyTarget(job, t)))) fail('CONTAGEM_DIVERGENTE');
      return store.save(job, { status: 'concluido', error: null,
        state: { ...state, phase: 'complete', finishedAt: new Date(now()).toISOString(), applicationAdapted: false } });
    }
    fail('ESTADO_MIGRACAO_INVALIDO');
  }

  async function tick() {
    if (running) return;
    running = true;
    let job;
    let heartbeat;
    let delay = 200;
    try {
      job = await store.claim(owner);
      if (!job) { delay = 10000; return; }
      if (job.pauseRequested) { await store.release(job, { status: 'pausado', error: null }); return; }
      if (Number(job.state.retryAfter || 0) > now()) { await store.release(job, {}); delay = 5000; return; }
      let leaseLost = false;
      heartbeat = setInterval(() => store.renew(job).catch(() => { leaseLost = true; }), 10000);
      heartbeat.unref?.();
      job = await step(job);
      if (leaseLost) fail('LEASE_LOST');
      clearInterval(heartbeat); heartbeat = null;
      await store.release(job, { state: { ...job.state, retryCount: 0, retryAfter: 0 }, error: null });
    } catch (err) {
      clearInterval(heartbeat); heartbeat = null;
      const safe = safeError(err);
      if (job) {
        const attempts = Number(job.state?.retryCount || 0);
        const transient = ['PONTE_INDISPONIVEL', 'PONTE_TEMPO_ESGOTADO'].includes(safe.codigo);
        try {
          if (safe.codigo === 'PAUSA_SOLICITADA') {
            await store.release(job, { status: 'pausado', error: null });
          } else if (transient && attempts < 3) {
            await store.release(job, { state: { ...job.state, retryCount: attempts + 1, retryAfter: now() + 5000 * 2 ** attempts },
              error: { code: 'RECONEXAO' } });
          } else await store.release(job, { status: 'erro', error: { code: safe.codigo } });
        } catch (_) { log('CHECKPOINT_RECHECK_REQUIRED'); }
      } else log(safe.codigo);
      delay = 5000;
    } finally { clearInterval(heartbeat); running = false; schedule(delay); }
  }
  async function start(user) { await store.start(user); validatedSource = null; schedule(); return status(); }
  async function pause() { await store.pause(); return status(); }
  async function resume(user) { await store.resume(user); validatedSource = null; schedule(); return status(); }
  async function resumeAutomatic(request) {
    if (await store.resumeAutomatic(request)) { validatedSource = null; schedule(); }
    return status();
  }
  async function verify() { await store.requestVerify(); validatedSource = null; schedule(); return status(); }
  function startWorker() { if (enabled) return; enabled = true; schedule(1000); }
  function stopWorker() { enabled = false; clearTimeout(timer); }
  return { status, start, pause, resume, resumeAutomatic, verify, startWorker, stopWorker, tick, _step: step };
}

module.exports = { createService, safeError, _test: { sameSnapshot, count, FIRST_LOT, FIRST_HASH } };
