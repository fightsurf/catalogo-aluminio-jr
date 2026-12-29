'use strict';

const componentPhotos = (() => {
  const formats = ['image/jpeg', 'image/png', 'image/webp'];
  const fields = `<div class="photoField">
    <input id="photoFile" type="file" accept="${formats.join(',')}" multiple hidden>
    <input id="photoReplaceFile" type="file" accept="${formats.join(',')}" hidden>
    <div class="photoActions">
      <button id="photoPick" type="button" class="outline" aria-describedby="photoInfo">${icon('camera')}Anexar fotos</button>
      <span class="small">ou cole com <kbd>Ctrl</kbd> + <kbd>V</kbd></span>
    </div>
    <p id="photoInfo" class="small">JPG, PNG ou WebP de até 10 MB por foto.</p>
    <div id="photoList" aria-label="Fotos do componente" role="list" hidden></div>
    <span id="photoSummary" class="small" role="status" hidden></span>
  </div>`;

  // A colagem de texto nos campos continua a cargo do navegador.
  document.addEventListener('paste', event => {
    const clipboard = event.clipboardData, node = photoGallery.currentNode();
    if (!clipboard || (!node && !(dlg.open && $('photoFile')))) return;
    let files = Array.from(clipboard.files || []).filter(f => f.type.startsWith('image/'));
    if (!files.length) {
      files = Array.from(clipboard.items || [])
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile()).filter(Boolean);
    }
    if (!files.length) return;
    event.preventDefault();
    if (node) {
      $('photoViewer').close();
      editNode(node, files);
    } else {
      $('photoFile').dispatchEvent(new CustomEvent('photos', { detail: files }));
    }
  });

  function attach(node, pasted = []) {
    const input = $('photoFile'), replace = $('photoReplaceFile');
    const list = $('photoList'), summary = $('photoSummary');
    const current = () => dlg.open && form.contains(input);
    const entries = [];
    let replacing, busy = false;

    function release(entry) {
      if (entry.url) URL.revokeObjectURL(entry.url);
    }

    function refresh() {
      list.hidden = summary.hidden = !entries.length;
      summary.textContent = entries.length === 1 ? '1 foto' : entries.length + ' fotos';
      entries.forEach(({ item }, i) => {
        const num = i + 1;
        item.querySelector('img').alt = 'Foto ' + num;
        item.querySelector('span').textContent = num;
        const remove = item.querySelector('.photoRemove');
        remove.id = i === 0 ? 'photoRemove' : '';
        remove.title = 'Remover foto ' + num;
        item.querySelector('.photoReplace').title = 'Trocar foto ' + num;
      });
    }

    function createEntry({ id, file }) {
      const item = document.createElement('div');
      item.className = 'photoItem';
      item.setAttribute('role', 'listitem');
      item.innerHTML = `<img loading="lazy"><span aria-hidden="true"></span>
        <button type="button" class="photoReplace">${icon('edit', 16)}</button>
        <button type="button" class="photoRemove">${icon('close', 17)}</button>`;
      const entry = { id, file, item };
      const image = item.querySelector('img');
      image.onerror = () => { image.title = 'Prévia indisponível'; };
      if (id) image.src = window.urlFotoComponente(id);
      else if (URL.createObjectURL) image.src = entry.url = URL.createObjectURL(file);
      else {
        const reader = new FileReader();
        reader.onload = () => { if (current() && item.isConnected) image.src = reader.result; };
        reader.readAsDataURL(file);
      }
      item.querySelector('.photoReplace').onclick = () => {
        replacing = entry;
        replace.click();
      };
      item.querySelector('.photoRemove').onclick = () => {
        entries.splice(entries.indexOf(entry), 1);
        item.remove();
        release(entry);
        $('error').hidden = true;
        refresh();
      };
      return entry;
    }

    function append(entry) {
      entries.push(entry);
      list.append(entry.item);
    }

    function addFiles(files, target) {
      if (!current() || busy || !files.length) return;
      if (files.some(file => !formats.includes(file.type) || !file.size))
        return fail('Selecione fotos em JPG, PNG ou WebP.');
      if (files.some(file => file.size > 10 * 1024 * 1024))
        return fail('Cada foto deve ter até 10 MB.');
      $('error').hidden = true;
      if (target) {
        const entry = createEntry({ file: files[0] });
        entries[entries.indexOf(target)] = entry;
        target.item.replaceWith(entry.item);
        release(target);
      } else {
        files.forEach(file => append(createEntry({ file })));
      }
      refresh();
      if (!target) list.scrollLeft = list.scrollWidth;
      form.querySelector('.actions').scrollIntoView?.({ block: 'nearest' });
    }

    $('photoPick').onclick = () => input.click();
    input.onchange = () => { addFiles(Array.from(input.files)); input.value = ''; };
    replace.onchange = () => { addFiles(Array.from(replace.files), replacing); replace.value = ''; };
    input.addEventListener('photos', event => addFiles(event.detail));
    dlg.addEventListener('close', function cleanup() {
      if (current()) return;
      dlg.removeEventListener('close', cleanup);
      entries.forEach(release);
      entries.length = 0;
      list.replaceChildren();
    });
    window.validateWiringMap.photoIds(node).forEach(id => append(createEntry({ id })));
    refresh();
    addFiles(pasted);

    async function commit(component, apply) {
      if (busy || !current()) return;
      const pending = entries.filter(entry => !entry.id);
      if (pending.length) {
        const submit = form.querySelector('[type="submit"]'), caption = submit.textContent;
        const controls = form.querySelectorAll('input, button:not(#cancel)');
        busy = true;
        controls.forEach(el => { el.disabled = true; });
        $('error').hidden = true;
        let index = 0;
        try {
          // Os envios já concluídos são reaproveitados em caso de nova tentativa.
          for (const entry of pending) {
            submit.textContent = 'Enviando ' + (++index) + ' de ' + pending.length + '…';
            entry.id = await window.enviarFotoComponente(component.id, entry.file);
            if (!current()) return;
            delete entry.file;
          }
        } catch (error) {
          if (current()) {
            const number = entries.indexOf(pending[index - 1]) + 1;
            fail((entries.length > 1 ? 'Foto ' + number + '. ' : '') + (error.message || 'Falha no envio.'));
          }
          return;
        } finally {
          busy = false;
          controls.forEach(el => { el.disabled = false; });
          submit.textContent = caption;
        }
      }
      window.validateWiringMap.setPhotoIds(component, entries.map(entry => entry.id));
      apply();
    }
    return { commit };
  }
  return { fields, attach };
})();
