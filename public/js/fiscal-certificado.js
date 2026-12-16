'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const atualizar = $('certificadoAtualizar');
  if (!atualizar) return;
  const validar = $('certificadoValidar'), sefaz = $('certificadoSefaz');
  const mensagem = $('certificadoMensagem'), dados = $('certificadoDados');
  let config = false, validado = false, busy = false;
  const base = '/api/fiscal/nfe/certificado';
  function bloquear() {
    atualizar.disabled = busy; validar.disabled = busy || !config;
    sefaz.disabled = busy || !validado;
  }
  function mostrar(texto, erro = false) {
    mensagem.textContent = texto;
    mensagem.className = 'message' + (erro ? ' error' : '');
  }
  function campos(pares) {
    dados.replaceChildren(); dados.hidden = !pares.length;
    for (const [rotulo, valor] of pares) {
      const div = document.createElement('div');
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = rotulo; dd.textContent = String(valor);
      div.append(dt, dd); dados.append(div);
    }
  }
  function data(val) {
    const d = new Date(val);
    return Number.isFinite(+d) ? d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'Não informado';
  }
  async function requisitar(sufixo = '') {
    const opts = { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
    if (sufixo) {
      opts.method = 'POST'; opts.body = '{}';
      Object.assign(opts.headers, { 'Content-Type': 'application/json', 'X-Fiscal-Request': '1' });
    }
    const res = await fetch(base + sufixo, opts);
    const resp = await res.json();
    if (!res.ok || !resp.ok) {
      const codigo = typeof resp.codigo === 'string' && /^[A-Z_]{3,64}$/.test(resp.codigo) ? ' [' + resp.codigo + ']' : '';
      throw new Error((resp.erro || 'Não foi possível concluir o diagnóstico.') + codigo);
    }
    return resp;
  }
  async function executar(acao = '') {
    if (busy) return;
    busy = true; bloquear(); campos([]);
    mostrar(acao === '/status-sefaz' ? 'Consultando status em homologação…' : 'Consultando certificado…');
    try {
      const resp = await requisitar(acao);
      if (!acao) {
        config = resp.configurado === true; validado = false;
        campos([['Arquivo A1', resp.arquivoPresente ? 'Presente' : 'Ausente ou inválido'], ['Senha', resp.senhaPresente ? 'Configurada' : 'Ausente ou inválida']]);
        mostrar(config ? 'Configuração encontrada. Clique em Validar certificado.' : 'Configure o arquivo secreto e a senha no Render.');
      } else {
        const r = resp.resultado;
        validado = r.cnpjConfere === true && r.senhaValida === true && r.assinaturaLocal === true;
        campos([['CNPJ do titular', r.cnpjConfere ? 'Confere com o emitente' : 'Não confirmado'],
          ['Senha', r.senhaValida ? 'Válida' : 'Não confirmada'],
          ['Validade inicial', data(r.validoDe)], ['Vencimento', data(r.validoAte)],
          ['Dias completos restantes', r.diasParaVencer], ['Assinatura local', r.assinaturaLocal ? 'Verificada' : 'Não confirmada'],
          ...(r.sefaz ? [['Status SEFAZ (homologação)', r.sefaz.cStat + (r.sefaz.emOperacao ? ' — Em operação' : ' — Serviço não confirmado em operação')], ['Consulta', data(r.sefaz.consultadoEm)]] : [])
        ]);
        mostrar(r.sefaz ? (r.sefaz.emOperacao ? 'SEFAZ de homologação respondeu em operação. Nenhuma NF-e emitida.' : 'SEFAZ respondeu, mas não confirmou operação.') : 'Senha, CNPJ, validade e assinatura local conferem. Nenhuma NF-e emitida.', Boolean(r.sefaz && !r.sefaz.emOperacao));
      }
    } catch (err) {
      if (!acao) config = false;
      validado = false; mostrar(err.message || 'Diagnóstico indisponível.', true);
    } finally { busy = false; bloquear(); }
  }
  atualizar.addEventListener('click', () => executar());
  validar.addEventListener('click', () => executar('/validar'));
  sefaz.addEventListener('click', () => executar('/status-sefaz'));
  executar();
})();
