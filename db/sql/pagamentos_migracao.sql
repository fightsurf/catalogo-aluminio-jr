BEGIN;
SELECT pg_advisory_xact_lock(78219404);
CREATE OR REPLACE VIEW erp_operacional.pagamentos_migracao AS
WITH vendas AS (
 SELECT g."CODIGO" codigo,count(m.numero_pedido) n,min(m.numero_pedido) numero
 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS" g
 LEFT JOIN erp_operacional.mapa_numero_pedido m ON m.numero_original=trim(convert_from(g."NUMERO",'LATIN1'))
 GROUP BY g."CODIGO"
)
SELECT p."__fb_linha" linha_origem,p."CODIGO" codigo,
 CASE WHEN d.status='mapeado' THEN d.numero_pedido WHEN d.status='sem_saida' AND v.n=1 THEN v.numero END numero_pedido,
 COALESCE(s."FAVORECIDO",g."FAVORECIDO") cliente_origem,
 convert_from(p."CONDICAO",'LATIN1') condicao,p."DATA_VENCIMENTO" data_vencimento,
 convert_from(p."PAGO",'LATIN1') pago,p."DATA_PGTO" data_pgto,round(p."VALOR"::double precision::numeric,2) valor,
 convert_from(p."TITULAR_CHEQUE",'LATIN1') titular_cheque,convert_from(p."OBSERVACAO",'LATIN1') observacao,
 convert_from(p."NUMERO_CHEQUE",'LATIN1') numero_cheque,
 CASE WHEN d.status='mapeado' THEN 'direto' WHEN d.status='sem_saida' AND v.n=1 THEN 'via_venda' WHEN d.status='sem_saida' AND v.n=0 AND trim(convert_from(g."NUMERO",'LATIN1'))='C'||g."FAVORECIDO"::text THEN 'financeiro_cliente' ELSE 'revisar' END status_migracao
FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" p
JOIN erp_operacional.mapa_vinculos_pedido d ON d.tabela='GEORGE_VENDAS_PGTO' AND d.linha_origem=p."__fb_linha"
LEFT JOIN vendas v ON v.codigo=p."COD_VENDA"
LEFT JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS" g ON g."CODIGO"=p."COD_VENDA"
LEFT JOIN fbw_9d6c6c740c584d28."SAIDAS" s ON (s."EMPRESA",s."SAIDA",s."PDV")=(p."EMPRESA",p."SAIDA",p."PDV");
DO $migration$
BEGIN
 IF (SELECT count(*) FROM erp_operacional.pagamentos_migracao) <> (SELECT count(*) FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO") THEN RAISE EXCEPTION 'Contagem de pagamentos divergente'; END IF;
 IF EXISTS (SELECT 1 FROM erp_operacional.pagamentos_migracao v JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" p ON p."__fb_linha"=v.linha_origem WHERE v.valor IS DISTINCT FROM round(p."VALOR"::double precision::numeric,2)) THEN RAISE EXCEPTION 'Valor individual divergente'; END IF;
END $migration$;
COMMIT;
