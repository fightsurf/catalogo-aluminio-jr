BEGIN;
SELECT pg_advisory_xact_lock(78219404);
CREATE SCHEMA IF NOT EXISTS erp_operacional;
CREATE TABLE IF NOT EXISTS erp_operacional.mapa_numero_pedido (
 empresa_origem integer NOT NULL, saida_origem integer NOT NULL, pdv_origem integer NOT NULL,
 numero_original text NOT NULL, numero_pedido integer NOT NULL UNIQUE, tipo_origem integer,
 motivo text NOT NULL, PRIMARY KEY(empresa_origem,saida_origem,pdv_origem)
);
-- Mapeamento auditável; não altera as tabelas de origem nem ativa novas rotas.
WITH origem AS (
 SELECT "EMPRESA" AS empresa,"SAIDA" AS saida,"PDV" AS pdv,trim(convert_from("NUMERO",'LATIN1')) AS numero,"TIPOPADRAO" AS tipo
 FROM fbw_9d6c6c740c584d28."SAIDAS"
), candidatos AS (
 SELECT *,CASE WHEN numero ~ '^[0-9]+$' THEN CASE WHEN numero::numeric BETWEEN 1 AND 2147483647 THEN numero::integer END END AS candidato FROM origem
), ordenados AS (
 SELECT *,row_number() OVER(PARTITION BY candidato ORDER BY saida DESC,empresa,pdv) AS ordem FROM candidatos
), classificados AS (
 SELECT *,CASE WHEN candidato IS NOT NULL AND ordem=1 THEN 'preservado' WHEN candidato IS NULL THEN 'numero_historico_nao_numerico_ou_fora_faixa' ELSE 'duplicidade_historica' END AS motivo FROM ordenados
), mapa AS (
 SELECT *,CASE WHEN motivo='preservado' THEN candidato ELSE -(row_number() OVER(PARTITION BY (motivo='preservado') ORDER BY empresa,saida,pdv))::integer END AS novo FROM classificados
)
INSERT INTO erp_operacional.mapa_numero_pedido(empresa_origem,saida_origem,pdv_origem,numero_original,numero_pedido,tipo_origem,motivo)
SELECT empresa,saida,pdv,numero,novo,tipo,motivo FROM mapa
ON CONFLICT(empresa_origem,saida_origem,pdv_origem) DO NOTHING;
DO $migration$
BEGIN
 IF (SELECT count(*) FROM erp_operacional.mapa_numero_pedido) <> (SELECT count(*) FROM fbw_9d6c6c740c584d28."SAIDAS") THEN RAISE EXCEPTION 'Mapa incompleto'; END IF;
END $migration$;
COMMIT;
