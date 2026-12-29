'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const dialog = $('dialog');
  const input = $('name');
  const entryDate = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
  });
  const amount = (value, name) => Number(value) + ' ' + name + (Number(value) === 1 ? '' : 's');
  const diagramPath = (machine, diagram) =>
    '/maquinas/' + encodeURIComponent(machine.id) + '/diagramas/' + encodeURIComponent(diagram.id);

  let machines = [];
  let action;
  let selected;
  let busy = false;
  let loadId = 0;

  async function api(path, method = 'GET', data) {
    const headers = { Accept: 'application/json' };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch('/api/maquinas' + path, {
      method, headers, body: JSON.stringify(data), credentials: 'same-origin', cache: 'no-store'
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) {
      const error = new Error(body?.erro || 'Não foi possível concluir a operação. Tente novamente.');
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function showError(target, error) {
    target.hidden = false;
    if (error.status === 401) {
      const login = document.createElement('a');
      login.href = '/login?next=/maquinas';
      login.textContent = 'Entrar novamente';
      target.replaceChildren('Sua sessão expirou. ', login);
      return;
    }
    target.textContent = error.status ? error.message : 'Falha de conexão. Tente novamente.';
    if (target === $('problem')) {
      const retry = document.createElement('button');
      retry.textContent = 'Tentar novamente';
      retry.onclick = load;
      target.append(retry);
    }
  }

  function render(focusId) {
    $('empty').hidden = machines.length > 0;
    $('newMachine').hidden = !machines.length;
    const groups = document.createDocumentFragment();
    let focusTarget;
    for (const machine of machines) {
      const group = $('machineTemplate').content.firstElementChild.cloneNode(true);
      const heading = group.querySelector('h2');
      heading.textContent = machine.nome;
      heading.id = 'machine-' + machine.id;
      group.setAttribute('aria-labelledby', heading.id);
      group.querySelector('.count').textContent = amount(machine.diagramas.length, 'diagrama');
      const rename = group.querySelector('.rename');
      rename.setAttribute('aria-label', 'Renomear ' + machine.nome);
      rename.onclick = () => openForm('rename', machine);
      const create = group.querySelector('.diagram');
      create.setAttribute('aria-label', 'Novo diagrama para ' + machine.nome);
      create.onclick = () => openForm('diagram', machine);
      if (focusId === machine.id) focusTarget = create;
      const list = group.querySelector('ul');
      for (const diagram of machine.diagramas) {
        const row = $('rowTemplate').content.firstElementChild.cloneNode(true);
        row.querySelector('a').href = diagramPath(machine, diagram);
        row.querySelector('strong').textContent = diagram.titulo;
        row.querySelector('.details').textContent =
          amount(diagram.componentes, 'componente') + ' · ' + amount(diagram.fios, 'fio');
        const date = new Date(diagram.atualizado_em);
        if (Number.isFinite(date.getTime())) {
          const time = row.querySelector('time');
          time.dateTime = date.toISOString();
          time.title = 'Última alteração (horário de Brasília)';
          time.textContent = entryDate.format(date);
        }
        list.append(row);
      }
      groups.append(group);
    }
    $('machines').replaceChildren(groups);
    focusTarget?.focus();
  }

  async function load() {
    const requestId = ++loadId;
    $('machines').replaceChildren();
    $('problem').hidden = $('empty').hidden = $('newMachine').hidden = true;
    $('status').hidden = false;
    try {
      const result = await api('');
      if (requestId !== loadId) return;
      machines = result.maquinas;
      render();
    } catch (error) {
      if (requestId === loadId) showError($('problem'), error);
    } finally {
      if (requestId === loadId) $('status').hidden = true;
    }
  }

  function openForm(mode, machine) {
    selected = machine;
    action = mode;
    const diagram = mode === 'diagram';
    $('formTitle').textContent = diagram ? 'Novo diagrama' : mode === 'rename' ? 'Renomear máquina' : 'Nova máquina';
    $('machineName').textContent = diagram ? machine.nome : '';
    $('machineName').hidden = !diagram;
    $('nameLabel').textContent = diagram ? 'Nome do diagrama' : 'Nome da máquina';
    input.maxLength = diagram ? 70 : 120;
    input.placeholder = diagram ? 'Ex. Painel principal' : 'Ex. Laminador quente';
    input.value = mode === 'rename' ? machine.nome : '';
    $('formError').hidden = true;
    $('submit').textContent = diagram ? 'Criar diagrama' : 'Salvar';
    dialog.showModal();
    input.select();
  }

  $('newMachine').onclick = $('firstMachine').onclick = () => openForm('create');
  $('cancel').onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy) event.preventDefault(); };

  $('form').onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const value = input.value.trim();
    if (!value) {
      $('formError').textContent = 'Informe um nome.';
      $('formError').hidden = false;
      input.focus();
      return;
    }
    $('formError').hidden = true;
    busy = input.disabled = $('submit').disabled = $('cancel').disabled = true;
    const caption = $('submit').textContent;
    $('submit').textContent = 'Salvando…';
    try {
      if (action === 'diagram') {
        const path = '/' + encodeURIComponent(selected.id) + '/diagramas';
        const diagram = await api(path, 'POST', { titulo: value });
        dialog.close();
        window.location.assign(diagramPath(selected, diagram));
        return;
      }
      const rename = action === 'rename';
      const result = await api(rename ? '/' + encodeURIComponent(selected.id) : '',
        rename ? 'PATCH' : 'POST', { nome: value });
      if (rename) selected.nome = result.nome;
      else machines.push({ ...result, diagramas: [] });
      machines.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));
      dialog.close();
      render(result.id);
    } catch (error) {
      showError($('formError'), error);
    } finally {
      busy = input.disabled = $('submit').disabled = $('cancel').disabled = false;
      $('submit').textContent = caption;
      if (dialog.open) input.focus();
    }
  };

  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      if (dialog.open) dialog.close();
      load();
    }
  });
  load();
})();
