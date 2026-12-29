'use strict';

// Um editor só escreve no par máquina/diagrama da URL com a versão que leu.
(() => {
  const parts = location.pathname.match(/^\/maquinas\/([1-9]\d*)\/diagramas\/([1-9]\d*)\/?$/);
  const url = parts && '/api/maquinas/' + parts[1] + '/diagramas/' + parts[2];
  const status = $('save');
  let version, pending, inFlight, retry, conflict = false;
  let loading = false;

  function show(message, state, click = null) {
    status.textContent = message;
    status.dataset.state = state;
    status.onclick = click;
    status.disabled = !click;
  }

  async function request(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, {
        method: body ? 'PUT' : 'GET', cache: 'no-store', credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
        signal: controller.signal, body
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result || !Number.isSafeInteger(result.versao) ||
          result.id !== Number(parts[2]) || result.maquina_id !== Number(parts[1])) {
        const error = new Error(result?.erro || 'Não foi possível acessar o diagrama.');
        error.status = response.status;
        error.code = result?.codigo;
        throw error;
      }
      return result;
    } finally { clearTimeout(timer); }
  }

  window.urlFotoComponente = fotoId => url + '/fotos/' + encodeURIComponent(fotoId);
  window.enviarFotoComponente = async (componentId, file) => {
    if (conflict) throw new Error('Resolva o conflito de edição antes de anexar a foto.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await fetch(url + '/fotos?componente=' + encodeURIComponent(componentId), {
        method: 'POST', credentials: 'same-origin', body: file,
        headers: { Accept: 'application/json', 'Content-Type': file.type },
        signal: controller.signal
      });
      const result = await response.json().catch(() => null);
      if (response.status === 401) throw new Error('Sessão expirada. Entre no sistema em outra aba e tente novamente.');
      if (!response.ok || !result?.fotoId) throw new Error(result?.erro || 'Não foi possível anexar a foto. Tente novamente.');
      return result.fotoId;
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TypeError')
        throw new Error('Falha no envio da foto. Verifique a conexão e tente novamente.');
      throw error;
    } finally { clearTimeout(timer); }
  };

  function showConflict() {
    modal('Há uma versão mais recente',
      '<p class="small">Outra janela alterou este diagrama. Suas mudanças ainda estão aqui. Salve uma cópia antes de recarregar para não perdê-las.</p>' +
      '<button type="button" class="outline" id="copyDraft">Salvar cópia do meu desenho</button>',
      () => {
        if (!window.confirm('Descartar as alterações desta janela e carregar a versão do servidor?')) return;
        conflict = false;
        pending = retry = null;
        location.reload();
      }, null, 'Recarregar');
    $('copyDraft').onclick = () => $('export').click();
  }

  function showLogin() {
    modal('Sessão expirada',
      '<p class="small">Entre no sistema em outra aba e volte aqui para salvar as alterações.</p>' +
      '<a href="/login?next=/maquinas" rel="noopener" target="_blank">Entrar no sistema</a>',
      () => { dlg.close(); flush(); }, null, 'Tentar novamente');
  }

  // Só há um PUT em voo. Alterações feitas durante o envio acumulam-se
  // no último retrato pendente. Uma resposta perdida repete o mesmo PUT.
  async function flush() {
    if (inFlight || conflict || (!pending && !retry)) return;
    inFlight = retry || pending;
    if (!retry) pending = null;
    retry = null;
    show('Salvando…', 'saving');
    try {
      const saved = await request(JSON.stringify({ versao: version, documento: JSON.parse(inFlight) }));
      version = saved.versao;
      inFlight = null;
      if (pending) return flush();
      show('Salvo', 'saved');
    } catch (error) {
      const failed = inFlight;
      inFlight = null;
      if (error.code === 'VERSAO_DIVERGENTE') {
        conflict = true;
        pending ||= failed;
        show('Conflito de edição · Resolver', 'conflict', showConflict);
        if (!dlg.open) showConflict();
      } else if (error.status >= 400 && error.status < 500) {
        if (pending) return flush();
        pending = failed;
        if (error.status === 401) show('Sessão expirada · Entrar', 'error', showLogin);
        else if (error.code === 'TITULO_DUPLICADO') {
          show('Título repetido · Renomear', 'error', () => $('name').click());
        } else show('Não salvo · Tentar novamente', 'error', flush);
        notice(error.message);
      } else {
        retry = failed;
        show('Não salvo · Tentar novamente', 'error', flush);
      }
    }
  }

  window.persistMap = raw => {
    document.title = data.title + ' · ' + $('machine').textContent + ' | Alumínio JR';
    pending = raw;
    flush();
  };
  window.addEventListener('online', () => { if (retry) flush(); });
  const dirty = () => !!(inFlight || pending || retry || conflict);
  window.addEventListener('beforeunload', e => {
    if (dirty()) { e.preventDefault(); e.returnValue = ''; }
  });
  $('back').addEventListener('click', e => {
    if (dirty() && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (conflict) return showConflict();
      notice(inFlight ? 'Aguarde o salvamento antes de sair.' : 'Há alterações não salvas. Verifique o aviso no rodapé.');
    }
  });

  async function load() {
    if (loading) return;
    loading = true;
    try {
      if (!url) throw new Error('Endereço de diagrama inválido.');
      const result = await request();
      data = window.validateWiringMap(result.documento);
      version = result.versao;
      $('machine').textContent = result.maquina_nome;
      $('machine').title = result.maquina_nome;
      document.title = data.title + ' · ' + result.maquina_nome + ' | Alumínio JR';
      draw();
      fit();
      show('Salvo', 'saved');
      document.querySelector('header').removeAttribute('inert');
      desk.removeAttribute('inert');
    } catch (error) {
      if (error.status === 401) {
        location.replace('/login?next=' + encodeURIComponent(location.pathname));
        return;
      }
      const message = document.createElement('p');
      message.textContent = error.status === 404 ? error.message : 'Não foi possível abrir o diagrama.';
      const back = document.createElement('a');
      back.href = '/maquinas';
      back.textContent = 'Voltar às máquinas';
      const again = document.createElement('button');
      again.className = 'primary';
      again.type = 'button';
      again.textContent = 'Tentar novamente';
      again.onclick = () => location.reload();
      form.replaceChildren(message, back, again);
      dlg.oncancel = event => event.preventDefault();
      dlg.showModal();
    } finally { loading = false; }
  }
  load();
})();
