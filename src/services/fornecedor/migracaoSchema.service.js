const pool = require('../../../db/connection');

let preparacao;

function criarEstrutura() {
  if (!preparacao) {
    // A migração aceita somente nome e referência. Dados complementares podem
    // ser preenchidos depois, sem alterar os fornecedores já cadastrados.
    preparacao = pool.query(`
      ALTER TABLE public.fornecedores
        ADD COLUMN IF NOT EXISTS referencia_firebird INTEGER,
        ADD COLUMN IF NOT EXISTS contato_secundario TEXT,
        ADD COLUMN IF NOT EXISTS telefone_secundario TEXT,
        ALTER COLUMN cidade_id DROP NOT NULL,
        ALTER COLUMN contato_principal DROP NOT NULL,
        ALTER COLUMN telefone DROP NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS fornecedores_referencia_firebird_uidx
        ON public.fornecedores (referencia_firebird);
    `).catch(error => {
      preparacao = null;
      throw error;
    });
  }
  return preparacao;
}

module.exports = { criarEstrutura };
