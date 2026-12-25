(function () {
  'use strict';

  const API = '/api/admin/migracao-firebird';
  const POLL_MS = 3000;
  const AUTO_RESUME_MS = 30000;
  const AUTO_RESUME_MAX_MS = 60000;
  const temporaryErrors = new Set(['PONTE_INDISPONIVEL', 'PONTE_TEMPO_ESGOTADO']);
  const labels = {
    pendente: 'Aguardando', verificando: 'Conferindo', pronto: 'Pronta para iniciar',
    executando: 'Em andamento', copiando: 'Copiando', copiado: 'Cópia recebida', copiada: 'Cópia recebida',
    pausando: 'Pausando', pausado: 'Pausada', erro: 'Requer atenção',
    concluido: 'Conferida', verificado: 'Conferida', verificada: 'Conferida'
  };
  const steps = {
    diagnostico: 'Conferindo a origem e o destino', preflight: 'Conferindo a origem e o destino',
    estrutura: 'Preparando as tabelas no Render', copia: 'Copiando os dados',
    copiando: 'Copiando os dados', carga: 'Copiando os dados',
    verificacao: 'Conferindo os dados copiados', verificando: 'Conferindo os dados copiados',
    finalizacao: 'Finalizando a conferência', concluido: 'Todas as tabelas foram conferidas'
  };
  const activeStatuses = new Set(['executando', 'verificando']);
  const numberFormatter = new Intl.NumberFormat('pt-BR');
  let csrfToken = '';
  let snapshot = null;
  let online = false;
  let unauthorized = false;
  let actionBusy = false;
  let refreshPromise = null;
  let pollTimer = null;
  let autoTimer = null;
  let autoCandidate = null;
  let autoDueAt = 0;
  let autoDelay = AUTO_RESUME_MS;
  let autoNotBefore = 0;
  let autoProgress = null;
  let autoBusy = false;
  let autoBlocked = false;
  let manualPause = false;
  let pageActive = true;
  let ui;

  function integer(value) {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 0)) return null;
    if (!/^(0|[1-9]\d*)$/.test(String(value))) return null;
    try { return BigInt(value); } catch (_) { return null; }
  }

  function formatCount(value, missing = '—') {
    const parsed = integer(value);
    return parsed === null ? missing : numberFormatter.format(parsed);
  }

  function countPercent(value, total) {
    const done = integer(value);
    const maximum = integer(total);
    if (done === null || maximum === null || maximum === 0n) return null;
    return Math.min(100, Number(done * 10000n / maximum) / 100);
  }

  function setText(element, value) { element.textContent = String(value == null ? '' : value); }

  function fillNames(element, names) {
    element.replaceChildren();
    for (const value of names) {
      const item = document.createElement('li');
      setText(item, value);
      element.appendChild(item);
    }
  }

  function statusLabel(status) { return labels[status] || 'Aguardando'; }

  function consumersLabel(systems) {
    if (!Array.isArray(systems)) return '';
    return [...new Set(systems.map((system) => {
      const name = String(system);
      if (/java|war/i.test(name)) return 'Java';
      if (/node|render|cloudflare|bridge/i.test(name)) return 'Render';
      return name;
    }))].join(' · ');
  }

  function renderTables() {
    const scope = snapshot && snapshot.escopo;
    const listed = scope && Array.isArray(scope.tabelas) ? scope.tabelas : [];
    const jobs = snapshot && snapshot.job && Array.isArray(snapshot.job.tabelas) ? snapshot.job.tabelas : [];
    const current = new Map(jobs.map((table) => [table.nome, table]));
    const needle = ui.filter.value.trim().toLocaleUpperCase('pt-BR');
    const visible = listed.filter((table) => String(table.nome).toLocaleUpperCase('pt-BR').includes(needle));
    ui.tables.replaceChildren();
    for (const table of visible) {
      const state = current.get(table.nome) || {};
      const item = document.createElement('li');
      item.className = 'table-item';
      const info = document.createElement('div');
      const name = document.createElement('h3');
      name.className = 'table-name';
      setText(name, table.nome);
      const consumers = document.createElement('p');
      consumers.className = 'table-consumers';
      setText(consumers, consumersLabel(table.sistemas));
      info.append(name, consumers);
      const status = document.createElement('span');
      status.className = 'table-status';
      status.dataset.state = Object.prototype.hasOwnProperty.call(labels, state.status) ? state.status : 'pendente';
      const waived = integer(state.linhas_dispensadas);
      const hasWaiver = waived !== null && waived > 0n;
      setText(status, statusLabel(state.status) + (hasWaiver ? ' com dispensa' : ''));
      const counts = document.createElement('div');
      counts.className = 'table-counts';
      const copied = document.createElement('p');
      const copiedValue = document.createElement('strong');
      setText(copiedValue, formatCount(state.linhas_copiadas, '0'));
      copied.append(copiedValue, document.createTextNode(' / ' + formatCount(state.linhas_a_copiar ?? state.linhas_total) + ' copiadas'));
      const verified = document.createElement('p');
      setText(verified, formatCount(state.linhas_verificadas, '0') + ' conferidas');
      counts.append(copied, verified);
      if (hasWaiver) {
        const waivedCount = document.createElement('p');
        setText(waivedCount, formatCount(state.linhas_dispensadas) + ' dispensadas por autorização');
        const originalCount = document.createElement('p');
        setText(originalCount, formatCount(state.linhas_total) + ' na origem');
        counts.append(waivedCount, originalCount);
      }
      item.append(info, status, counts);
      ui.tables.appendChild(item);
    }
    ui.empty.hidden = visible.length > 0;
    if (!visible.length) setText(ui.empty, listed.length ? 'Nenhuma tabela corresponde à busca.' : 'A lista será exibida quando a conexão for confirmada.');
    setText(ui.tableCount, needle ? visible.length + ' de ' + listed.length + ' tabelas' : listed.length + ' tabelas');
  }

  function updateButtons() {
    const status = snapshot && snapshot.job && snapshot.job.status;
    const connected = online && !unauthorized && Boolean(csrfToken) && Boolean(snapshot);
    const enabled = connected && !actionBusy && !autoBusy;
    ui.start.disabled = !enabled || Boolean(status && status !== 'pronto');
    // Pausing remains available while an automatic resume request is in flight.
    ui.pause.disabled = !connected || actionBusy || !(activeStatuses.has(status) || eligibleForAutomaticResume(snapshot && snapshot.job));
    ui.resume.disabled = !enabled || !['pausado', 'erro'].includes(status);
    ui.verify.disabled = !enabled || !['concluido'].includes(status);
    ui.refresh.disabled = actionBusy || Boolean(refreshPromise);
  }

  function renderSnapshot(data) {
    snapshot = data;
    if (typeof data.csrfToken === 'string' && data.csrfToken) csrfToken = data.csrfToken;
    rememberProgress(data.job);
    scheduleAutomaticResume();
    const scope = data.escopo || {};
    if (integer(scope.pendentes) !== null) setText(ui.remaining, formatCount(scope.pendentes));
    if (Array.isArray(scope.preservadas)) {
      setText(ui.preservedCount, formatCount(scope.preservadas.length));
      fillNames(ui.preserved, scope.preservadas);
    }
    if (Array.isArray(scope.excluidas)) fillNames(ui.excluded, scope.excluidas);
    fillNames(ui.warnings, Array.isArray(scope.avisos) ? scope.avisos.map((warning) => typeof warning === 'string' ? warning : warning.mensagem || '') : []);
    const job = data.job;
    const status = job && job.status;
    const automatic = canAutomaticallyResume(job);
    const pendingWaiver = job && job.dispensa_autorizada_pendente;
    const waived = job && integer(job.linhas_dispensadas);
    const hasWaiver = waived !== null && waived !== undefined && waived > 0n;
    const completedWithWaiver = status === 'concluido' && (hasWaiver || job.concluido_com_dispensa === true);
    ui.complete.hidden = status !== 'concluido';
    setText(ui.completeTitle, completedWithWaiver ? 'Cópia conferida com dispensa autorizada.' : 'Cópia conferida.');
    setText(ui.completeDescription, completedWithWaiver ?
      formatCount(job.linhas_copiadas) + ' registros copiados e conferidos; ' + formatCount(job.linhas_dispensadas) + ' dispensados por autorização. A troca das telas para o PostgreSQL é a próxima etapa.' :
      'A troca das telas para o PostgreSQL é a próxima etapa.');
    ui.waiverPending.hidden = !pendingWaiver;
    if (pendingWaiver) setText(ui.waiverPending,
      'Dispensa autorizada para ' + pendingWaiver.tabela + '. Ao clicar em Retomar, os ' +
      formatCount(pendingWaiver.linhas_preservadas) + ' registros já copiados serão preservados, os ' +
      formatCount(pendingWaiver.linhas_dispensadas) + ' restantes serão dispensados e a cópia seguirá para ' +
      pendingWaiver.proxima_tabela + '.');
    ui.error.hidden = !job || !job.erro || Boolean(pendingWaiver);
    ui.error.className = 'notice ' + (automatic ? 'notice-warning' : 'notice-error');
    if (job && job.erro) setText(ui.error, job.erro.mensagem || 'A execução parou. Confira a conexão e tente retomar.');
    if (automatic) setText(ui.error, 'Falha temporária de conexão. O progresso foi salvo; o sistema tentará retomar automaticamente.');
    ui.progressSection.hidden = !job;
    setText(ui.currentTable, job && job.tabela_atual ? 'Tabela atual: ' + job.tabela_atual : '');
    if (!job) {
      setText(ui.status, 'Pronta para iniciar');
      setText(ui.step, 'Aguardando o início da migração');
      setText(ui.description, 'Ao iniciar, o sistema confere a conexão, copia as ' + formatCount(scope.pendentes, '44') + ' tabelas restantes e verifica o resultado.');
    } else {
      setText(ui.status, pendingWaiver ? 'Aguardando Retomar' : completedWithWaiver ? 'Conferida com dispensa' : automatic ? 'Aguardando reconexão' : statusLabel(status));
      const heading = pendingWaiver ? 'Pronta para seguir para a próxima tabela' : completedWithWaiver ? 'Migração conferida com dispensa autorizada' : automatic ? (autoBusy ? 'Consultando a conexão para retomar' : 'Aguardando a conexão com a fábrica') : status === 'concluido' ? 'Todas as tabelas foram conferidas' : status === 'pausado' ? 'A cópia está pausada' : status === 'pausando' ? 'Salvando o progresso antes de pausar' : status === 'erro' ? 'A execução precisa de atenção' : steps[job.etapa] || (status === 'verificando' ? 'Conferindo os dados' : 'Processando a migração');
      setText(ui.step, heading);
      const descriptions = {
        concluido: 'A cópia das tabelas aprovadas está no Render. Verificar novamente confere os dados sem repetir a importação.',
        pausado: 'O progresso foi salvo. Clique em Retomar para continuar.',
        pausando: 'A pausa será concluída depois que o lote em andamento terminar.',
        erro: 'O progresso já salvo foi mantido. Veja a mensagem acima antes de retomar.',
        verificando: 'A conferência compara os dados da origem com os registros salvos no Render.'
      };
      setText(ui.description, descriptions[status] || 'O progresso é salvo por lote. A conferência final começa após a cópia.');
      if (pendingWaiver) {
        setText(ui.description, 'Clique em Retomar para registrar a dispensa já autorizada e continuar. O restante dispensado não ficará pendente para revisão.');
      } else if (completedWithWaiver) {
        setText(ui.description, 'Todos os registros previstos para cópia foram conferidos. Os registros dispensados permanecem identificados separadamente. Verificar novamente confere a mesma cópia sem importar os registros dispensados.');
      } else if (automatic) {
        const seconds = Math.max(1, Math.ceil((autoDueAt - Date.now()) / 1000));
        setText(ui.description, autoBusy ? 'Conferindo o estado salvo antes de continuar. Pausar interrompe as tentativas.' : 'Nova tentativa automática em até ' + (autoDueAt ? seconds : autoDelay / 1000) + ' segundos. Mantenha esta página aberta; Pausar interrompe as tentativas.');
      } else if (eligibleForAutomaticResume(job) && manualPause) {
        setText(ui.description, 'A retomada automática foi interrompida pelo pedido de pausa. Consulte o estado salvo antes de continuar.');
      } else if (eligibleForAutomaticResume(job) && autoBlocked && !unauthorized) {
        setText(ui.description, 'A retomada automática foi interrompida por uma falha de autorização. Atualize a página antes de continuar.');
      }
      const copyTarget = job.linhas_a_copiar ?? job.linhas_totais;
      let percent = countPercent(job.linhas_copiadas, copyTarget);
      if (status === 'concluido') percent = 100;
      if (percent === null) ui.progress.removeAttribute('value');
      else ui.progress.value = percent;
      setText(ui.percent, percent === null ? '—' : numberFormatter.format(percent) + '%');
      setText(ui.progressLabel, integer(copyTarget) === null ? 'Conferindo o tamanho da migração' : 'Cópia de ' + formatCount(copyTarget) + ' registros');
      setText(ui.copied, formatCount(job.linhas_copiadas, '0'));
      ui.waivedStat.hidden = !hasWaiver;
      setText(ui.waived, formatCount(job.linhas_dispensadas, '0'));
      ui.waiverSummary.hidden = !hasWaiver;
      if (hasWaiver) setText(ui.waiverSummary, 'Total original: ' + formatCount(job.linhas_totais) + ' registros. Meta de cópia: ' + formatCount(copyTarget) + '; dispensa autorizada: ' + formatCount(job.linhas_dispensadas) + '.');
      setText(ui.verified, formatCount(job.tabelas_concluidas, '0') + ' / ' + formatCount(job.total_tabelas, formatCount(scope.pendentes, '44')));
    }
    setText(ui.updated, 'Consulta atualizada às ' + new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date()) + '.');
    renderTables();
    updateButtons();
  }

  function setConnection(state, message) {
    online = state === 'online';
    if (!online) cancelAutomaticResume();
    ui.connection.className = 'connection connection-' + (online ? 'online' : state === 'checking' ? 'checking' : 'offline');
    setText(ui.connection, online ? 'Conectado' : unauthorized ? 'Sessão expirada' : state === 'checking' ? 'Consultando…' : 'Sem atualização');
    ui.network.hidden = online || unauthorized || state === 'checking';
    if (!ui.network.hidden) setText(ui.network, message || 'Não foi possível atualizar a tela. O último progresso foi mantido; tentaremos consultar novamente.');
    updateButtons();
  }

  function stopPolling() {
    if (pollTimer !== null) clearInterval(pollTimer);
    pollTimer = null;
  }

  function startPolling() {
    if (!pageActive || unauthorized || pollTimer !== null) return;
    pollTimer = setInterval(() => { if (!document.hidden) refreshStatus(); }, POLL_MS);
  }

  async function request(path, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(API + path, {
        ...options,
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', ...(options.headers || {}) }
      });
      if (response.status === 401) {
        unauthorized = true;
        csrfToken = '';
        autoBlocked = true;
        stopPolling();
        cancelAutomaticResume();
        ui.auth.hidden = false;
        ui.network.hidden = true;
        const error = new Error('Sessão administrativa obrigatória.');
        error.auth = true;
        throw error;
      }
      if (response.status === 403) {
        autoBlocked = true;
        cancelAutomaticResume();
      }
      const contentType = response.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) throw new Error('Resposta inválida do servidor.');
      const data = await response.json();
      if (!response.ok || !data || data.ok === false) {
        const error = new Error(typeof data.erro === 'string' ? data.erro : data.erro && data.erro.mensagem || data.mensagem || 'Não foi possível concluir a solicitação.');
        error.server = true;
        error.status = response.status;
        throw error;
      }
      return data;
    } finally { clearTimeout(timer); }
  }

  function eligibleForAutomaticResume(job) {
    return Boolean(job && job.status === 'erro' && job.retomada_automatica === true &&
      temporaryErrors.has(job.erro && job.erro.codigo) &&
      typeof job.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(job.id) &&
      Number.isSafeInteger(job.versao) && job.versao >= 0);
  }

  function canAutomaticallyResume(job) {
    return pageActive && online && !unauthorized && !autoBlocked && !manualPause &&
      Boolean(csrfToken) && eligibleForAutomaticResume(job);
  }

  function rememberProgress(job) {
    if (!job) return;
    const progress = JSON.stringify([job.id, job.etapa, job.tabela_atual, job.linhas_copiadas,
      (Array.isArray(job.tabelas) ? job.tabelas : []).map((table) => table.linhas_verificadas)]);
    if (progress !== autoProgress) {
      autoProgress = progress;
      autoDelay = AUTO_RESUME_MS;
      autoNotBefore = 0;
    }
  }

  function cancelAutomaticResume() {
    clearTimeout(autoTimer);
    autoTimer = null;
    autoCandidate = null;
    autoDueAt = 0;
  }

  function sameCandidate(job, candidate) {
    return Boolean(job && candidate && job.id === candidate.jobId && job.versao === candidate.version);
  }

  function scheduleAutomaticResume() {
    const job = snapshot && snapshot.job;
    if (!canAutomaticallyResume(job)) { cancelAutomaticResume(); return; }
    if (actionBusy || autoBusy) return;
    if (autoTimer !== null && sameCandidate(job, autoCandidate)) return;
    cancelAutomaticResume();
    autoCandidate = { jobId: job.id, version: job.versao };
    const candidate = autoCandidate;
    autoDueAt = Math.max(Date.now() + autoDelay, autoNotBefore);
    autoTimer = setTimeout(() => {
      autoTimer = null;
      runAutomaticResume(candidate);
    }, Math.max(0, autoDueAt - Date.now()));
  }

  async function refreshAfterMutation() {
    // A status request started before the mutation cannot confirm its outcome.
    if (refreshPromise) await refreshPromise;
    return refreshStatus(true);
  }

  async function runAutomaticResume(candidate) {
    if (autoBusy || actionBusy || !canAutomaticallyResume(snapshot && snapshot.job) || !sameCandidate(snapshot.job, candidate)) return;
    autoBusy = true;
    cancelAutomaticResume();
    updateButtons();
    try {
      const current = await refreshStatus(true);
      if (actionBusy || !canAutomaticallyResume(current && current.job) || !sameCandidate(current.job, candidate)) return;
      // Only the guarded endpoint may be repeated, after a fresh status read.
      // Its job/version check makes an uncertain response safe to reconcile.
      autoDelay = Math.min(autoDelay * 2, AUTO_RESUME_MAX_MS);
      autoNotBefore = Date.now() + autoDelay;
      await request('/retomar-automaticamente', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(candidate)
      });
      await refreshAfterMutation();
    } catch (error) {
      if (error.auth || error.status === 403) autoBlocked = true;
      setConnection('offline', 'Não foi possível confirmar a reconexão. O progresso salvo será consultado antes de outra tentativa.');
    } finally {
      autoBusy = false;
      if (snapshot) renderSnapshot(snapshot);
      else updateButtons();
    }
  }

  async function refreshStatus(force = false, manualAuthCheck = false) {
    if (refreshPromise) return refreshPromise;
    if (unauthorized && !manualAuthCheck) return null;
    if (actionBusy && !force) return null;
    refreshPromise = (async () => {
      try {
        const data = await request('/status');
        if (data.ok !== true || !data.escopo || !Object.prototype.hasOwnProperty.call(data, 'job')) throw new Error('Situação não reconhecida.');
        unauthorized = false;
        ui.auth.hidden = true;
        setConnection('online');
        renderSnapshot(data);
        startPolling();
        return data;
      } catch (error) {
        setConnection('offline', error.auth ? '' : 'Não foi possível atualizar a tela. O último progresso foi mantido; a consulta será refeita automaticamente.');
        return null;
      } finally {
        refreshPromise = null;
        updateButtons();
      }
    })();
    updateButtons();
    return refreshPromise;
  }

  async function runAction(action, button) {
    if (button.disabled || actionBusy || !csrfToken) return;
    if (action === 'pausar') manualPause = true;
    if (action === 'iniciar' || action === 'retomar') { manualPause = false; autoBlocked = false; }
    cancelAutomaticResume();
    actionBusy = true;
    updateButtons();
    try {
      if (refreshPromise) await refreshPromise;
      if (!online || unauthorized) return;
      ui.error.hidden = true;
      await request('/' + action, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: '{}'
      });
      await refreshAfterMutation();
    } catch (error) {
      if (!error.auth) {
        setText(ui.error, error.server ? error.message : 'Não foi possível confirmar a solicitação. Consulte o progresso antes de tentar novamente.');
        ui.error.hidden = false;
      }
      setConnection('offline');
      // Manual actions are never repeated automatically: they may already be accepted.
    } finally {
      actionBusy = false;
      scheduleAutomaticResume();
      updateButtons();
    }
  }

  function init() {
    const byId = (id) => document.getElementById(id);
    ui = {
      remaining: byId('remaining-count'), preservedCount: byId('preserved-count'),
      connection: byId('connection-status'), auth: byId('auth-message'), network: byId('network-message'),
      error: byId('job-error'), complete: byId('complete-message'), status: byId('job-status'), step: byId('current-step'),
      completeTitle: byId('complete-title'), completeDescription: byId('complete-description'), waiverPending: byId('waiver-pending'),
      currentTable: byId('current-table'), progressSection: byId('progress-section'), progress: byId('total-progress'),
      progressLabel: byId('progress-label'), percent: byId('progress-percent'), copied: byId('copied-rows'), verified: byId('verified-tables'),
      waived: byId('waived-rows'), waivedStat: byId('waived-rows-stat'), waiverSummary: byId('waiver-summary'),
      description: byId('action-description'), start: byId('start-button'), pause: byId('pause-button'), resume: byId('resume-button'), verify: byId('verify-button'),
      updated: byId('last-update'), refresh: byId('refresh-button'), tables: byId('table-list'), tableCount: byId('table-list-count'), filter: byId('table-filter'), empty: byId('tables-empty'),
      preserved: byId('preserved-list'), excluded: byId('excluded-list'), warnings: byId('scope-warnings')
    };
    ui.start.addEventListener('click', () => runAction('iniciar', ui.start));
    ui.pause.addEventListener('click', () => runAction('pausar', ui.pause));
    ui.resume.addEventListener('click', () => runAction('retomar', ui.resume));
    ui.verify.addEventListener('click', () => runAction('verificar', ui.verify));
    ui.refresh.addEventListener('click', () => refreshStatus(false, true));
    ui.filter.addEventListener('input', renderTables);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStatus(); });
    window.addEventListener('online', () => refreshStatus());
    window.addEventListener('offline', () => setConnection('offline'));
    window.addEventListener('pagehide', () => { pageActive = false; stopPolling(); cancelAutomaticResume(); });
    window.addEventListener('pageshow', (event) => {
      pageActive = true;
      if (event.persisted) {
        stopPolling();
        startPolling();
        refreshStatus(false, true);
      }
    });
    startPolling();
    refreshStatus();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
