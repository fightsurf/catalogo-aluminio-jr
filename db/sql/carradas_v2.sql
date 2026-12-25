BEGIN;
SELECT pg_advisory_xact_lock(78219404);
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM erp_operacional.migracoes_v2 WHERE nome='carradas') THEN
 CREATE TABLE erp_operacional.carradas_v2 AS SELECT "CODIGO" codigo,"DATA" data,"MOTORISTA" motorista,"KM_FINAL" km_final,"KM_INICIAL" km_inicial,"TIPO" tipo,"ANALISADO" analisado FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA";
 ALTER TABLE erp_operacional.carradas_v2 ADD PRIMARY KEY(codigo);
 CREATE TABLE erp_operacional.carradas_pedidos_v2 AS
 WITH n AS (SELECT numero_original,min(numero_pedido) numero_pedido FROM erp_operacional.mapa_numero_pedido GROUP BY numero_original HAVING count(*)=1)
 SELECT t."CODIGO" codigo,t."CODIGO_CARRADA" codigo_carrada,
 CASE WHEN m.status='mapeado' THEN m.numero_pedido WHEN m.status='sem_saida' THEN n.numero_pedido END numero_pedido,
 t."QTDE_VOLUME" qtde_volume,convert_from(t."OBSERVACAO",'LATIN1') observacao,t."ENTREGA" entrega,convert_from(t."OBS_ENTREGA",'LATIN1') obs_entrega,
 CASE WHEN m.status='mapeado' THEN 'direto' WHEN n.numero_pedido IS NOT NULL AND m.status='sem_saida' THEN 'via_numero' ELSE 'revisar' END classificacao
 FROM fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS" t JOIN erp_operacional.mapa_vinculos_pedido m ON m.tabela='GEORGE_CARRADA_PEDIDOS' AND m.linha_origem=t."__fb_linha"
 LEFT JOIN n ON n.numero_original=trim(convert_from(t."NUMERO",'LATIN1'));
 ALTER TABLE erp_operacional.carradas_pedidos_v2 ADD PRIMARY KEY(codigo), ADD FOREIGN KEY(numero_pedido) REFERENCES erp_operacional.pedidos_v2(numero_pedido), ADD FOREIGN KEY(codigo_carrada) REFERENCES erp_operacional.carradas_v2(codigo);
 IF (SELECT count(*) FROM erp_operacional.carradas_v2)<>1647 OR (SELECT count(*) FROM erp_operacional.carradas_pedidos_v2)<>7939 THEN RAISE EXCEPTION 'Contagem divergente carradas'; END IF;
 INSERT INTO erp_operacional.migracoes_v2(nome) VALUES('carradas');
 END IF;
END $migration$;
COMMIT;
