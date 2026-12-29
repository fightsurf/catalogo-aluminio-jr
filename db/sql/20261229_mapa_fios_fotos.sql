-- Cada foto é imutável. O histórico de desfazer do editor guarda somente o UUID.
CREATE TABLE IF NOT EXISTS public.maquinas_diagramas_fotos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  diagrama_id INTEGER NOT NULL REFERENCES public.maquinas_diagramas(id) ON DELETE CASCADE,
  componente_id VARCHAR(80) NOT NULL CHECK (btrim(componente_id) <> ''),
  imagem BYTEA NOT NULL CHECK (octet_length(imagem) BETWEEN 1 AND 10485760),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  desvinculada_em TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS maquinas_diagramas_fotos_diagrama
  ON public.maquinas_diagramas_fotos (diagrama_id, desvinculada_em);
