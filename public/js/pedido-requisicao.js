'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PedidoRequisicao = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const CHAVE = 'ajr.pedido.v2.pendente';
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  return {
    criar(ambiente, chave=CHAVE) {
      function obter() {
        const bruto = ambiente.sessionStorage.getItem(chave);
        if (bruto === null) return null;
        const registro = JSON.parse(bruto);
        if (!uuid.test(registro?.payload?.requisicaoId || '') || !registro?.contexto) {
          throw new Error('Pedido pendente inválido. Não reenvie; consulte o administrador.');
        }
        return registro;
      }
      function iniciar(payload, contexto) {
        if (obter()) throw new Error('Há um pedido pendente nesta aba. Confira antes de salvar outro.');
        const registro = { payload: { ...payload, requisicaoId: ambiente.crypto.randomUUID() }, contexto };
        ambiente.sessionStorage.setItem(chave, JSON.stringify(registro));
        return obter();
      }
      function concluir(id) {
        const registro = obter();
        if (!registro || registro.payload.requisicaoId !== id) throw new Error('Pedido pendente divergente. Confira antes de prosseguir.');
        ambiente.sessionStorage.removeItem(chave);
      }
      return { obter, iniciar, concluir };
    }
  };
});
