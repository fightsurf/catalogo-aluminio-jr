'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const modal = $('modalPedidoNfe');
  if (!modal) return;
  const form = $('pedidoNfeForm'), tbody = $('pedidoNfeItens'), status = $('pedidoNfeStatus');
  const continuar = $('pedidoNfeContinuar');
  const api = '/api/fiscal/nfe/rascunho/pedidos';
  const chave = 'aluminio-jr:nfe-pedido-v1';
  let controller, sequencia = 0, rascunho, linhas = [];
  const moeda = v => /^\d+\.\d{2}$/.test(v || '') ? 'R$ ' + v.replace(/\.(\d{2})$/, ',$1').replace(/\B(?=(\d{3})+(?!\d))/g,'.') : '—';
  function decimal(v, escala) {
    const m = /^(\d{1,15})(?:[.,](\d{1,18}))?$/.exec(String(v).trim());
    if (!m || (m[2] || '').slice(escala).replace(/0/g,'')) return null;
    const n = BigInt(m[1]) * 10n ** BigInt(escala) + BigInt((m[2] || '').slice(0,escala).padEnd(escala,'0') || '0');
    if (n <= 0n || n > (escala === 4 ? 99999999999999n : 9007199254740991n)) return null;
    return n;
  }
  function fix(n, escala) {
    const s = String(n).padStart(escala+1,'0');
    return s.slice(0,-escala)+'.'+s.slice(-escala);
  }
  function avisar(texto, erro = false) {
    status.textContent = texto;
    status.classList.toggle('nfe-erro', erro);
  }
  function input(label, valor) {
    const i = document.createElement('input');
    i.type = 'text'; i.inputMode = 'decimal'; i.maxLength = 32; i.required = true;
    i.setAttribute('aria-label', label);
    i.value = typeof valor === 'string' ? valor.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/,'').replace('.',',') : '';
    i.addEventListener('input', calcular);
    return i;
  }
  function adicionarTexto(tr,texto) {
    const td = document.createElement('td'); td.textContent = texto; tr.append(td); return td;
  }
  function ajustar() {
    let total = 0n, valido = true;
    const itens = linhas.map(l => {
      const q = decimal(l.q.value,4), p = decimal(l.p.value,10);
      const subtotal = q !== null && p !== null ? (q*p+500000000000n)/1000000000000n : null;
      const ok = subtotal !== null && subtotal > 0n && subtotal <= 999999999999999n &&
        Number(fix(q,4)).toFixed(4) === fix(q,4) && Number(fix(p,10)).toFixed(10) === fix(p,10);
      l.q.setAttribute('aria-invalid',String(!ok)); l.p.setAttribute('aria-invalid',String(!ok));
      l.subtotal.textContent = ok ? moeda(fix(subtotal,2)) : '—';
      if (!ok) { valido = false; return null; }
      total += subtotal;
      return {linha:l.linha,quantidade:fix(q,4),preco:fix(p,10)};
    });
    valido = valido && Boolean(itens.length) && total <= 999999999999999n;
    $('pedidoNfeTotal').textContent = valido ? moeda(fix(total,2)) : '—';
    return valido ? {revisaoOriginal:rascunho.revisaoXml,itens} : null;
  }
  function calcular() {
    const ajustes = ajustar();
    continuar.disabled = !ajustes || rascunho?.destinatarioFiscal?.status !== 'disponivel';
    return ajustes;
  }
  function limpar() {
    modal.dispatchEvent(new CustomEvent('pedido-nfe-reset'));
    rascunho = null; linhas = []; tbody.replaceChildren(); form.hidden = true; continuar.disabled = true;
    $('pedidoNfeCliente').textContent = '—'; $('pedidoNfeDocumento').textContent = '—';
    $('pedidoNfeOriginal').textContent = '—'; $('pedidoNfeTotal').textContent = '—';
    $('pedidoNfeCadastro').hidden = true;
  }
  function fechar() { sequencia++; controller?.abort(); controller = null; modal.close(); limpar(); }
  async function abrir(pedido) {
    if (!pedido || !/^\d{1,15}$/.test(String(pedido.idMestre)) || !/^\d{1,15}$/.test(String(pedido.numero))) return;
    controller?.abort(); const ctrl = new AbortController(); controller = ctrl; const atual = ++sequencia;
    limpar(); $('pedidoNfeNumero').textContent = String(pedido.numero); avisar('Carregando pedido e cadastro fiscal…');
    if (!modal.open) modal.showModal();
    modal.dispatchEvent(new CustomEvent('pedido-nfe-carregado',{detail:{id:String(pedido.idMestre),numero:String(pedido.numero)}}));
    try {
      const resp = await fetch(api+'/'+encodeURIComponent(pedido.idMestre)+'?numero='+encodeURIComponent(pedido.numero), {
        credentials:'same-origin',cache:'no-store',headers:{Accept:'application/json'},signal:ctrl.signal
      });
      const json = await resp.json();
      if (atual !== sequencia) return;
      if (!resp.ok || json.ok !== true) throw new Error(json.erro || 'Não foi possível carregar a prévia fiscal.');
      const r = json.rascunho;
      if (!r || r.ambiente !== '2' || r.emissaoHabilitada !== false || r.pedido.cancelado ||
          String(r.pedido.id) !== String(pedido.idMestre).replace(/^0+/,'') || !r.revisaoXml) throw new Error('Prévia fiscal inválida.');
      rascunho = r;
      const fiscal = r.destinatarioFiscal?.dados || {};
      $('pedidoNfeCliente').textContent = fiscal.razaoSocial || r.pedido.cliente.nome || 'Não informado';
      $('pedidoNfeDocumento').textContent = fiscal.documento || 'Não cadastrado';
      $('pedidoNfeOriginal').textContent = moeda(r.totais.totalPedido);
      if (!r.totais.conciliado || !r.itens.length || r.itens.length > 100 || r.itens.some(i => i.subtotal == null || i.subtotal !== i.subtotalCalculado)) {
        throw new Error('Confira os itens e o total do pedido comercial antes de preparar a NF-e.');
      }
      for (const i of r.itens) {
        const tr = document.createElement('tr');
        adicionarTexto(tr,i.descricao || i.itemLegado || 'Item ' + i.linha);
        const q = input('Quantidade do item ' + i.linha,i.quantidade);
        const p = input('Preço unitário do item ' + i.linha,i.preco);
        adicionarTexto(tr,'').append(q); adicionarTexto(tr,'').append(p);
        const subtotal = adicionarTexto(tr,'—');
        linhas.push({linha:i.linha,q,p,subtotal}); tbody.append(tr);
      }
      form.hidden = false;
      const apto = r.destinatarioFiscal?.status === 'disponivel';
      $('pedidoNfeCadastro').hidden = apto;
      avisar(apto ? 'Edite os valores somente se corresponderem à operação fiscal. O pedido comercial será preservado.'
        : 'Complete o cadastro fiscal do cliente antes de continuar. '+(r.destinatarioFiscal?.pendencias || []).join(' '),!apto);
      calcular();
    } catch (e) { if (atual === sequencia && e.name !== 'AbortError') avisar(e.message,true); }
  }
  form.addEventListener('submit',e=>{
    e.preventDefault();
    if (!rascunho || rascunho.destinatarioFiscal?.status !== 'disponivel') return;
    const ajustes = calcular(); if (!ajustes) { avisar('Confira as quantidades e os preços.',true); return; }
    try {
      sessionStorage.setItem(chave,JSON.stringify({id:rascunho.pedido.id,numero:rascunho.pedido.numero,ajustes}));
      window.location.assign('/fiscal/nfe?pedidoFiscal=1#rascunhoTitulo');
    } catch { avisar('Não foi possível transferir a prévia. Tente novamente.',true); }
  });
  $('pedidoNfeFechar').addEventListener('click',fechar);
  $('pedidoNfeCancelar').addEventListener('click',fechar);
  modal.addEventListener('cancel',e=>{e.preventDefault();fechar();});
  window.PedidoNfe = {abrir};
})();
