CREATE TABLE IF NOT EXISTS public.fiscal_clientes (
  favorecido TEXT PRIMARY KEY CHECK (favorecido ~ '^[1-9][0-9]{0,29}$'),
  dados JSONB NOT NULL CHECK (jsonb_typeof(dados) = 'object'),
  versao INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
  atualizado_por TEXT NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
