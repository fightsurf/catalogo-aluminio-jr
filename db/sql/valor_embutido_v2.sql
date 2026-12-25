BEGIN;
SELECT pg_advisory_xact_lock(78219404);
CREATE TABLE IF NOT EXISTS erp_operacional.pedido_valor_embutido_v2 (
 numero_pedido integer PRIMARY KEY REFERENCES erp_operacional.pedidos_v2(numero_pedido),
 valor_embutido jsonb NOT NULL, atualizado_em timestamptz NOT NULL DEFAULT now()
);
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM erp_operacional.migracoes_v2 WHERE nome='valor_embutido') THEN
 WITH ult AS (
 SELECT DISTINCT ON(pedido_ref) pedido_ref,pedido_numero,valor_embutido,estado,aplicado_em
 FROM public.pedido_valor_embutido_operacoes WHERE pedido_ref IS NOT NULL ORDER BY pedido_ref,ordem DESC
 )
 INSERT INTO erp_operacional.pedido_valor_embutido_v2(numero_pedido,valor_embutido,atualizado_em)
 SELECT m.numero_pedido,u.valor_embutido,COALESCE(u.aplicado_em,now()) FROM ult u
 JOIN erp_operacional.mapa_numero_pedido m ON m.saida_origem=u.pedido_ref AND trim(m.numero_original)=trim(u.pedido_numero)
 WHERE u.estado='aplicado' AND u.valor_embutido IS NOT NULL AND u.valor_embutido<>'null'::jsonb;
 IF (SELECT count(*) FROM erp_operacional.pedido_valor_embutido_v2)<>12 THEN RAISE EXCEPTION 'Contagem de valores embutidos divergente'; END IF;
 INSERT INTO erp_operacional.migracoes_v2(nome) VALUES('valor_embutido');
 END IF;
END $migration$;
COMMIT;
