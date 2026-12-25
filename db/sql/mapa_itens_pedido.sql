BEGIN;
SELECT pg_advisory_xact_lock(78219404);
CREATE TABLE IF NOT EXISTS erp_operacional.mapa_itens_pedido (
 linha_origem bigint PRIMARY KEY, empresa_origem integer NOT NULL, saida_origem integer NOT NULL, pdv_origem integer NOT NULL,
 saidaitem_origem integer NOT NULL, sequencia_original integer,
 numero_pedido integer REFERENCES erp_operacional.mapa_numero_pedido(numero_pedido),
 sequencia_nova integer, status text NOT NULL CHECK(status IN ('mapeado','sem_correspondencia')),
 UNIQUE(numero_pedido,sequencia_nova)
);
WITH itens AS (
 SELECT t."__fb_linha" AS linha,t."EMPRESA" AS empresa,t."SAIDA" AS saida,t."PDV" AS pdv,t."SAIDAITEM" AS saidaitem,t."SEQUENCIA" AS sequencia,m.numero_pedido,
 row_number() OVER(PARTITION BY t."EMPRESA",t."SAIDA",t."PDV" ORDER BY t."SEQUENCIA" NULLS LAST,t."SAIDAITEM",t."__fb_linha")::integer AS nova
 FROM fbw_9d6c6c740c584d28."SAIDASITENS" t LEFT JOIN erp_operacional.mapa_numero_pedido m
 ON (m.empresa_origem,m.saida_origem,m.pdv_origem)=(t."EMPRESA",t."SAIDA",t."PDV")
)
INSERT INTO erp_operacional.mapa_itens_pedido
SELECT linha,empresa,saida,pdv,saidaitem,sequencia,numero_pedido,CASE WHEN numero_pedido IS NOT NULL THEN nova END,
 CASE WHEN numero_pedido IS NULL THEN 'sem_correspondencia' ELSE 'mapeado' END FROM itens
ON CONFLICT(linha_origem) DO NOTHING;
DO $migration$
BEGIN
 IF (SELECT count(*) FROM erp_operacional.mapa_itens_pedido) <> (SELECT count(*) FROM fbw_9d6c6c740c584d28."SAIDASITENS") THEN RAISE EXCEPTION 'Mapa de itens incompleto'; END IF;
END $migration$;
COMMIT;
