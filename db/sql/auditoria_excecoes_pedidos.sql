BEGIN;
CREATE OR REPLACE VIEW erp_operacional.itens_pedido_excecoes AS
SELECT t.*,m.status AS status_migracao
FROM fbw_9d6c6c740c584d28."SAIDASITENS" t JOIN erp_operacional.mapa_itens_pedido m ON m.linha_origem=t."__fb_linha"
WHERE m.status='sem_correspondencia';
CREATE OR REPLACE VIEW erp_operacional.extrato_vendedor_excecoes AS
SELECT t.*,m.status AS status_migracao
FROM fbw_9d6c6c740c584d28."GEORGE_VENDEDOR_EXTRATO" t JOIN erp_operacional.mapa_vinculos_pedido m ON m.tabela='GEORGE_VENDEDOR_EXTRATO' AND m.linha_origem=t."__fb_linha"
WHERE m.status IN ('sem_correspondencia','ambiguo');
COMMIT;
