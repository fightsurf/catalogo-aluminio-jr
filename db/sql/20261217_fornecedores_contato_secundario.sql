-- Campos opcionais; seguro para reexecução, sem alterar dados existentes.
BEGIN;
ALTER TABLE public.fornecedores
  ADD COLUMN IF NOT EXISTS contato_secundario TEXT,
  ADD COLUMN IF NOT EXISTS telefone_secundario TEXT;
COMMIT;
