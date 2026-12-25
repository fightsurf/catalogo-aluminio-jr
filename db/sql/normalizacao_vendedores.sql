BEGIN;
CREATE TABLE public.vendedores (
  id integer PRIMARY KEY,
  nome text NOT NULL,
  codigo text,
  comissao numeric NOT NULL DEFAULT 0,
  ativo boolean NOT NULL DEFAULT true
);
INSERT INTO public.vendedores (id,nome,codigo,comissao,ativo)
SELECT favorecido,
 COALESCE(convert_from(decode(dados->'NOME'->>'base64','base64'),'LATIN1'),''),
 convert_from(decode(dados->'CODIGO'->>'base64','base64'),'LATIN1'),
 COALESCE((dados->>'COMISSAO')::numeric,0),
 COALESCE(convert_from(decode(dados->'DESATIVADO'->>'base64','base64'),'LATIN1'),'N') <> 'S'
FROM erp_legado.favorecidos_origem
WHERE convert_from(decode(dados->'ISVENDEDOR'->>'base64','base64'),'LATIN1')='S';
DO $$ BEGIN
 IF (SELECT count(*) FROM public.vendedores) <> (SELECT count(*) FROM erp_legado.favorecidos_origem WHERE convert_from(decode(dados->'ISVENDEDOR'->>'base64','base64'),'LATIN1')='S') THEN
 RAISE EXCEPTION 'Contagem de vendedores divergente';
 END IF;
END $$;
COMMIT;
