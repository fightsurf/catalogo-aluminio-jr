-- Não atribuir datas fictícias aos ingredientes anteriores.
ALTER TABLE public.avn_receita_ingredientes ADD COLUMN IF NOT EXISTS data_inclusao DATE;
