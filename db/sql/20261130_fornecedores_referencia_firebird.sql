BEGIN;
ALTER TABLE public.fornecedores ADD COLUMN IF NOT EXISTS referencia_firebird INTEGER;
ALTER TABLE public.fornecedores ALTER COLUMN cidade_id DROP NOT NULL;
ALTER TABLE public.fornecedores ALTER COLUMN contato_principal DROP NOT NULL;
ALTER TABLE public.fornecedores ALTER COLUMN telefone DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fornecedores_referencia_firebird_uidx ON public.fornecedores (referencia_firebird);
COMMIT;
