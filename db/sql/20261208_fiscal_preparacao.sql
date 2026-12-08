CREATE TABLE IF NOT EXISTS public.fiscal_preparacao_emitente (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  dados JSONB NOT NULL CHECK (jsonb_typeof(dados) = 'object'),
  ambiente TEXT NOT NULL DEFAULT '2' CHECK (ambiente = '2'),
  status TEXT NOT NULL DEFAULT 'rascunho' CHECK (status = 'rascunho'),
  versao INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
  criado_por TEXT NOT NULL,
  atualizado_por TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.fiscal_preparacao_vinculos (
  id SERIAL PRIMARY KEY,
  emitente_id SMALLINT NOT NULL CHECK (emitente_id = 1)
    REFERENCES public.fiscal_preparacao_emitente(id),
  emitente_cnpj TEXT NOT NULL,
  codigo_externo TEXT NOT NULL CHECK (length(codigo_externo) BETWEEN 1 AND 60),
  produto_id INTEGER REFERENCES public.produtos(id) ON DELETE SET NULL,
  perfil JSONB NOT NULL CHECK (jsonb_typeof(perfil) = 'object'),
  status TEXT NOT NULL DEFAULT 'pendente_revisao' CHECK (status = 'pendente_revisao'),
  versao INTEGER NOT NULL DEFAULT 1 CHECK (versao >= 1),
  criado_por TEXT NOT NULL,
  atualizado_por TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (emitente_id, codigo_externo)
);

CREATE INDEX IF NOT EXISTS fiscal_preparacao_vinculos_produto_idx
  ON public.fiscal_preparacao_vinculos(produto_id);

CREATE TABLE IF NOT EXISTS public.fiscal_preparacao_historico (
  id BIGSERIAL PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('emitente', 'vinculo')),
  entidade_id INTEGER NOT NULL,
  versao INTEGER NOT NULL CHECK (versao >= 1),
  dados JSONB NOT NULL CHECK (jsonb_typeof(dados) = 'object'),
  autor TEXT NOT NULL,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tipo, entidade_id, versao)
);
