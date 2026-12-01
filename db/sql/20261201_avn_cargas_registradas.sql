-- Distingue carga/unidade confirmada, inclusive em branco, do padrão do cronômetro.
ALTER TABLE public.avn_treino_execucao_eventos
 ADD COLUMN IF NOT EXISTS carga_registrada_em TIMESTAMPTZ;
