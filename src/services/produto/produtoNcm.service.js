'use strict';

// Coluna independente e opcional: cadastros existentes não são classificados
// por inferência nem por uma NF-e antiga sem revisão.
const migracoes = new WeakMap();
function criarEstrutura(pool) {
  if (!migracoes.has(pool)) {
    const ready = pool.query(`ALTER TABLE public.produtos ADD COLUMN IF NOT EXISTS ncm VARCHAR(8)
      CHECK (ncm IS NULL OR (ncm ~ '^[0-9]{8}$' AND ncm <> '00000000'))`)
      .catch(error => { migracoes.delete(pool); throw error; });
    migracoes.set(pool, ready);
  }
  return migracoes.get(pool);
}
function normalizarNcm(valor) {
  if (valor === undefined || valor === null || (typeof valor === 'string' && !valor.trim())) return null;
  if (typeof valor !== 'string' || !/^\d{8}$/.test(valor.trim()) || valor.trim() === '00000000') {
    throw new Error('NCM inválido. Informe o código de 8 dígitos, somente números.');
  }
  return valor.trim();
}
const ncmValido = v => typeof v === 'string' && /^\d{8}$/.test(v) && v !== '00000000';
module.exports = {criarEstrutura, normalizarNcm, ncmValido};
