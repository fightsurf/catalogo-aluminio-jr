'use strict';

const photoGallery = (() => {
  const viewer = $('photoViewer'), image = $('photoImage'), status = $('photoStatus');
  const stage = $('photoStage'), count = $('photoCount');
  let ids = [], index = 0, touch, current = null;

  function display(position) {
    index = (position + ids.length) % ids.length;
    count.textContent = (index + 1) + ' de ' + ids.length;
    image.alt = 'Foto ' + (ids.length > 1 ? count.textContent + ' · ' : 'de ') + $('photoCaption').textContent;
    image.hidden = true;
    status.hidden = false;
    status.textContent = 'Carregando foto…';
    image.src = window.urlFotoComponente(ids[index]);
  }

  image.onload = () => {
    if (!viewer.open) return;
    image.hidden = false;
    status.hidden = true;
  };
  image.onerror = () => {
    if (!viewer.open) return;
    image.hidden = true;
    status.hidden = false;
    status.textContent = 'Não foi possível carregar a foto. Confira a conexão e tente novamente.';
  };

  function move(step) {
    if (viewer.open && ids.length > 1) display(index + step);
  }
  $('photoPrev').onclick = () => move(-1);
  $('photoNext').onclick = () => move(1);
  $('photoClose').onclick = () => viewer.close();
  viewer.addEventListener('close', () => {
    if (viewer.open) return;
    ids = [];
    current = null;
    touch = null;
    image.removeAttribute('src');
    image.hidden = true;
  });
  document.addEventListener('keydown', event => {
    if (!viewer.open || ids.length < 2 || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    move(event.key === 'ArrowLeft' ? -1 : 1);
  });

  // Reconhece apenas o gesto horizontal de um dedo, sem bloquear o zoom nativo.
  stage.addEventListener('touchstart', event => {
    touch = event.touches.length === 1 ? event.touches[0] : null;
  }, { passive: true });
  stage.addEventListener('touchcancel', () => { touch = null; });
  stage.addEventListener('touchend', event => {
    if (!touch) return;
    const end = event.changedTouches[0];
    const dx = end.clientX - touch.clientX, dy = end.clientY - touch.clientY;
    touch = null;
    if (Math.abs(dx) >= 45 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
  }, { passive: true });

  function button(node) {
    const photos = window.validateWiringMap.photoIds(node);
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'viewPhoto';
    open.title = photos.length > 1 ? 'Ver ' + photos.length + ' fotos de ' + node.name : 'Ver foto de ' + node.name;
    open.setAttribute('aria-label', open.title);
    open.setAttribute('aria-haspopup', 'dialog');
    open.innerHTML = icon('camera', 18);
    if (photos.length > 1) open.dataset.count = photos.length > 99 ? '99+' : photos.length;
    open.onclick = () => {
      current = node;
      ids = photos;
      $('photoCaption').textContent = [node.name, node.desc].filter(Boolean).join(' · ');
      $('photoNav').hidden = photos.length < 2;
      viewer.showModal();
      display(0);
    };
    return open;
  }

  return { button, currentNode: () => viewer.open ? current : null };
})();
