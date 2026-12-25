BEGIN;
CREATE OR REPLACE VIEW erp_operacional.cliente_credito_migracao AS
SELECT l.id,l.favorecido,l.cliente_nome_snapshot,l.data_lancamento,l.tipo,l.descricao,
 m.numero_pedido,l.origem_tipo,l.origem_id,l.valor_debito,l.valor_credito,l.observacao,l.cancelado_em,l.created_at,l.updated_at,
 CASE WHEN l.origem_saida IS NOT NULL AND m.numero_pedido IS NULL THEN 'revisar' WHEN l.numero_pedido IS NOT NULL AND m.numero_pedido IS NULL THEN 'revisar' ELSE 'preservado' END status_migracao
FROM public.cliente_credito_lancamentos l LEFT JOIN erp_operacional.mapa_numero_pedido m
 ON (m.empresa_origem,m.saida_origem,m.pdv_origem)=(l.origem_empresa,l.origem_saida,l.origem_pdv);
DO $migration$
BEGIN
 IF (SELECT count(*) FROM erp_operacional.cliente_credito_migracao) <> (SELECT count(*) FROM public.cliente_credito_lancamentos) THEN RAISE EXCEPTION 'Contagem de extrato divergente'; END IF;
 IF EXISTS (
 SELECT favorecido,sum(valor_debito),sum(valor_credito) FROM public.cliente_credito_lancamentos WHERE cancelado_em IS NULL GROUP BY favorecido
 EXCEPT
 SELECT favorecido,sum(valor_debito),sum(valor_credito) FROM erp_operacional.cliente_credito_migracao WHERE cancelado_em IS NULL GROUP BY favorecido
 ) THEN RAISE EXCEPTION 'Saldo de cliente divergente'; END IF;
END $migration$;
COMMIT;
