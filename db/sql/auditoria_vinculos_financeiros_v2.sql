CREATE OR REPLACE VIEW erp_operacional.auditoria_vinculos_financeiros_v2 AS
SELECT v.codigo,v.numero_pedido,v.valor,g."CODIGO" AS venda_origem,
 g."FAVORECIDO" AS cliente_venda,p.favorecido AS cliente_pedido,
 g."DATA" AS data_venda,p.data AS data_pedido,
 g."VENDEDOR" AS vendedor_venda,p.vendedor AS vendedor_pedido,
 g."TOTAL" AS total_venda,p.total AS total_pedido,
 g."FAVORECIDO" IS DISTINCT FROM p.favorecido AS cliente_divergente,
 g."DATA" IS DISTINCT FROM p.data::date AS data_divergente,
 g."VENDEDOR" IS DISTINCT FROM p.vendedor AS vendedor_divergente,
 abs(coalesce(g."TOTAL",0)-coalesce(p.total,0))>=0.0001 AS total_divergente,
 CASE WHEN g."FAVORECIDO" IS DISTINCT FROM p.favorecido THEN
 CASE WHEN g."FAVORECIDO"=28705 THEN 'consumidor_final_revisar' ELSE 'cliente_distinto_revisar' END
 ELSE 'cliente_coincidente' END AS revisao_cliente
FROM erp_operacional.pagamentos_v2 v
JOIN erp_operacional.pedidos_v2 p USING(numero_pedido)
JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" o ON o."CODIGO"=v.codigo
JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS" g ON g."CODIGO"=o."COD_VENDA"
WHERE v.classificacao='via_venda';
