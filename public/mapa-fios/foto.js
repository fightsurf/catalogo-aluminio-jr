'use strict';

// O desenho guarda só o identificador. As imagens são buscadas sob demanda.
const componentPhotos = (() => {
  const viewer = $('photoViewer'), image = $('photoImage'), status = $('photoStatus');
  $('photoClose').onclick = () => viewer.close();
  viewer.addEventListener('close', () => {
    if (viewer.open) return;
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    image.hidden = true;
  });

  function show(node) {
    const caption = [node.name, node.desc].filter(Boolean).join(' · ');
    $('photoCaption').textContent = caption;
    image.alt = 'Foto de ' + caption;
    image.hidden = true;
    status.hidden = false;
    status.textContent = 'Carregando foto…';
    image.onload = () => {
      image.hidden = false;
      status.hidden = true;
    };
    image.onerror = () => {
      image.hidden = true;
      status.hidden = false;
      status.textContent = 'Não foi possível carregar a foto. Confira a conexão e tente novamente.';
    };
    viewer.showModal();
    image.src = window.urlFotoComponente(node.fotoId);
  }

  function button(node) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'viewPhoto';
    open.title = 'Ver foto de ' + node.name;
    open.setAttribute('aria-label', open.title);
    open.setAttribute('aria-haspopup', 'dialog');
    open.innerHTML = icon('camera',18);
    open.onclick = () => show(node);
    return open;
  }

  const fields = `<div class="photoField">
    <input id="photoFile" type="file" accept="image/jpeg,image/png,image/webp" hidden>
    <img id="photoPreview" alt="Prévia da foto do componente" hidden>
    <div>
      <div class="photoActions">
        <button id="photoPick" type="button" class="outline" aria-describedby="photoInfo">${icon('camera')}<span></span></button>
        <button id="photoRemove" type="button" class="danger" hidden>Remover</button>
      </div>
      <p id="photoInfo" class="small" role="status"></p>
    </div>
  </div>`;

  function attach(node) {
    const input = $('photoFile'), preview = $('photoPreview'), pick = $('photoPick');
    const remove = $('photoRemove'), info = $('photoInfo');
    const current = () => dlg.open && form.contains(input);
    let savedId = node?.fotoId, file, previewUrl, busy = false;

    function release() {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      previewUrl = null;
    }

    function refresh() {
      release();
      const exists = !!(file || savedId);
      pick.querySelector('span').textContent = exists ? 'Trocar foto' : 'Anexar foto';
      remove.hidden = preview.hidden = !exists;
      info.textContent = 'JPG, PNG ou WebP até 10 MB';
      preview.removeAttribute('src');
      if (file) {
        if (URL.createObjectURL) {
          previewUrl = URL.createObjectURL(file);
          preview.src = previewUrl;
        } else {
          const reader = new FileReader(), selected = file;
          reader.onload = () => { if (current() && selected === file) preview.src = reader.result; };
          reader.readAsDataURL(file);
        }
      } else if (savedId) preview.src = window.urlFotoComponente(savedId);
    }

    preview.onerror = () => {
      preview.hidden = true;
      info.textContent = 'Prévia indisponível.';
    };
    pick.onclick = () => input.click();
    input.onchange = () => {
      const selected = input.files[0];
      input.value = '';
      if (!selected) return;
      if (!['image/jpeg','image/png','image/webp'].includes(selected.type) || !selected.size)
        return fail('Selecione uma foto em JPG, PNG ou WebP.');
      if (selected.size > 10 * 1024 * 1024) return fail('A foto deve ter até 10 MB.');
      $('error').hidden = true;
      file = selected;
      refresh();
    };
    remove.onclick = () => {
      savedId = file = null;
      $('error').hidden = true;
      refresh();
    };
    dlg.addEventListener('close', function cleanup() {
      if (current()) return;
      dlg.removeEventListener('close', cleanup);
      release();
    });
    refresh();

    async function commit(component, apply) {
      if (busy || !current()) return;
      if (!file) {
        if (savedId) component.fotoId = savedId;
        apply();
        return;
      }

      // Mantém o modal aberto para corrigir ou repetir um envio que falhou.
      const submit = form.querySelector('[type="submit"]'), caption = submit.textContent;
      const controls = form.querySelectorAll('input, button:not(#cancel)');
      busy = true;
      controls.forEach(el => { el.disabled = true; });
      $('error').hidden = true;
      submit.textContent = 'Enviando…';
      try {
        component.fotoId = await window.enviarFotoComponente(component.id, file);
      } catch (error) {
        if (current()) fail(error.message || 'Não foi possível enviar a foto.');
        return;
      } finally {
        busy = false;
        controls.forEach(el => { el.disabled = false; });
        submit.textContent = caption;
      }
      // O usuário pode ter cancelado e aberto outro componente durante o envio.
      if (current()) apply();
    }
    return { commit };
  }

  return { fields, attach, button };
})();
