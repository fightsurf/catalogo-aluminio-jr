BEGIN;
SELECT pg_advisory_xact_lock(78219404);
-- Camada de auditoria paralela: não altera nenhuma tabela operacional ou histórica.
CREATE SCHEMA IF NOT EXISTS erp_operacional;
CREATE TABLE IF NOT EXISTS erp_operacional.mapa_vinculos_pedido (
 tabela text NOT NULL, linha_origem bigint NOT NULL, codigo_origem integer,
 numero_pedido integer REFERENCES erp_operacional.mapa_numero_pedido(numero_pedido),
 status text NOT NULL CHECK(status IN ('mapeado','sem_saida','sem_correspondencia','ambiguo')),
 PRIMARY KEY(tabela,linha_origem)
);
DELETE FROM erp_operacional.mapa_vinculos_pedido WHERE tabela IN ('GEORGE_CARRADA_PEDIDOS','GEORGE_VENDAS_PGTO','GEORGE_SAIDA_OBS','GEORGE_VENDEDOR_EXTRATO');
INSERT INTO erp_operacional.mapa_vinculos_pedido
SELECT 'GEORGE_CARRADA_PEDIDOS',t."__fb_linha",t."CODIGO",m.numero_pedido,
 CASE WHEN t."SAIDA" IS NULL THEN 'sem_saida' WHEN m.numero_pedido IS NULL THEN 'sem_correspondencia' ELSE 'mapeado' END
FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" t
LEFT JOIN erp_operacional.mapa_numero_pedido m ON (m.empresa_origem,m.saida_origem,m.pdv_origem)=(t."EMPRESA",t."SAIDA",t."PDV");
INSERT INTO erp_operacional.mapa_vinculos_pedido
SELECT 'GEORGE_VENDAS_PGTO',t."__fb_linha",t."CODIGO",m.numero_pedido,
 CASE WHEN t."SAIDA" IS NULL THEN 'sem_saida' WHEN m.numero_pedido IS NULL THEN 'sem_correspondencia' ELSE 'mapeado' END
FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" t
LEFT JOIN erp_operacional.mapa_numero_pedido m ON (m.empresa_origem,m.saida_origem,m.pdv_origem)=(t."EMPRESA",t."SAIDA",t."PDV");
WITH m AS (SELECT saida_origem,count(*) AS n,min(numero_pedido) AS numero FROM erp_operacional.mapa_numero_pedido GROUP BY saida_origem)
INSERT INTO erp_operacional.mapa_vinculos_pedido
SELECT 'GEORGE_SAIDA_OBS',t."__fb_linha",t."CODIGO",CASE WHEN m.n=1 THEN m.numero END,
 CASE WHEN t."SAIDA_CODIGO" IS NULL THEN 'sem_saida' WHEN m.n IS NULL THEN 'sem_correspondencia' WHEN m.n>1 THEN 'ambiguo' ELSE 'mapeado' END
FROM fbw_9d6c6c740c584d28."GEORGE_SAIDA_OBS" t LEFT JOIN m ON m.saida_origem=t."SAIDA_CODIGO";
WITH m AS (SELECT saida_origem,count(*) AS n,min(numero_pedido) AS numero FROM erp_operacional.mapa_numero_pedido GROUP BY saida_origem)
INSERT INTO erp_operacional.mapa_vinculos_pedido
SELECT 'GEORGE_VENDEDOR_EXTRATO',t."__fb_linha",t."CODIGO",CASE WHEN m.n=1 THEN m.numero END,
 CASE WHEN t."SAIDA_COD" IS NULL THEN 'sem_saida' WHEN m.n IS NULL THEN 'sem_correspondencia' WHEN m.n>1 THEN 'ambiguo' ELSE 'mapeado' END
FROM fbw_9d6c6c740c584d28."GEORGE_VENDEDOR_EXTRATO" t LEFT JOIN m ON m.saida_origem=t."SAIDA_COD";
DO $migration$
DECLARE nome text; esperado bigint; obtido bigint;
BEGIN
 FOREACH nome IN ARRAY ARRAY['GEORGE_CARRADA_PEDIDOS','GEORGE_VENDAS_PGTO','GEORGE_SAIDA_OBS','GEORGE_VENDEDOR_EXTRATO'] LOOP
 EXECUTE format('SELECT count(*) FROM fbw_9d6c6c740c584d28.%I',nome) INTO esperado;
 SELECT count(*) INTO obtido FROM erp_operacional.mapa_vinculos_pedido WHERE tabela=nome;
 IF esperado<>obtido THEN RAISE EXCEPTION 'Contagem divergente: %',nome; END IF;
 END LOOP;
END $migration$;
COMMIT;
