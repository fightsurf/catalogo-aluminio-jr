-- Preserva a ordem, as voltas e os tempos do treino iniciado na Web.
ALTER TABLE public.avn_treino_execucoes ADD COLUMN IF NOT EXISTS snapshot_itens JSONB;

-- Cada exercício de cada volta ocupa uma posição; 50 não comportava os circuitos.
ALTER TABLE public.avn_treino_execucao_eventos
 DROP CONSTRAINT IF EXISTS avn_treino_execucao_eventos_posicao_exercicio_check;
DO $$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conrelid='public.avn_treino_execucao_eventos'::regclass
   AND conname='avn_treino_eventos_posicao_5000_check'
 ) THEN
  ALTER TABLE public.avn_treino_execucao_eventos
   ADD CONSTRAINT avn_treino_eventos_posicao_5000_check
   CHECK (posicao_exercicio BETWEEN 1 AND 5000);
 END IF;
END $$;
