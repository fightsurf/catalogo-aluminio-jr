BEGIN;
SELECT pg_advisory_xact_lock(78219403);
CREATE SCHEMA IF NOT EXISTS erp_operacional;
CREATE TABLE IF NOT EXISTS erp_operacional.carradas_operacionais (
 codigo integer PRIMARY KEY, data timestamp, motorista text, km_final text, km_inicial text, tipo text, analisado text
);
CREATE TABLE IF NOT EXISTS erp_operacional.carradas_pedidos_operacionais (
 codigo integer PRIMARY KEY, numero text, qtde_volume integer, codigo_carrada integer NOT NULL, observacao text, empresa integer, saida integer, pdv integer, entrega text, obs_entrega text
);
CREATE TABLE IF NOT EXISTS erp_operacional.migracoes (nome text PRIMARY KEY, concluida_em timestamptz DEFAULT now());
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM erp_operacional.migracoes WHERE nome='carradas_v1') THEN
 INSERT INTO erp_operacional.carradas_operacionais
 SELECT "CODIGO","DATA",convert_from("MOTORISTA",'LATIN1'),convert_from("KM_FINAL",'LATIN1'),convert_from("KM_INICIAL",'LATIN1'),convert_from("TIPO",'LATIN1'),convert_from("ANALISADO",'LATIN1')
 FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA";
 INSERT INTO erp_operacional.carradas_pedidos_operacionais
 SELECT "CODIGO",convert_from("NUMERO",'LATIN1'),"QTDE_VOLUME","CODIGO_CARRADA",convert_from("OBSERVACAO",'LATIN1'),"EMPRESA","SAIDA","PDV",convert_from("ENTREGA",'LATIN1'),convert_from("OBS_ENTREGA",'LATIN1')
 FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS";
 IF (SELECT count(*) FROM erp_operacional.carradas_operacionais) <> (SELECT count(*) FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA") OR (SELECT count(*) FROM erp_operacional.carradas_pedidos_operacionais) <> (SELECT count(*) FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS") THEN RAISE EXCEPTION 'Contagem divergente'; END IF;
 INSERT INTO erp_operacional.migracoes(nome) VALUES ('carradas_v1');
 END IF;
END $migration$;
CREATE INDEX IF NOT EXISTS carradas_pedidos_operacionais_carrada_idx ON erp_operacional.carradas_pedidos_operacionais(codigo_carrada);
CREATE INDEX IF NOT EXISTS carradas_pedidos_operacionais_numero_idx ON erp_operacional.carradas_pedidos_operacionais(numero);
COMMIT;
