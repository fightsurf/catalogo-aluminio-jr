-- Arquivamento reversível, sem alterar o alimento associado ou as versões.
ALTER TABLE public.avn_receitas ADD COLUMN IF NOT EXISTS arquivada BOOLEAN NOT NULL DEFAULT FALSE;
