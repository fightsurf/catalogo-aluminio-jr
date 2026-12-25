BEGIN;
SELECT pg_advisory_xact_lock(78219404);
CREATE TABLE IF NOT EXISTS erp_operacional.pagamentos_v2 (
 codigo integer PRIMARY KEY, numero_pedido integer, cliente_id integer,
 condicao text, data_vencimento timestamp, pago text, data_pgto timestamp,
 valor numeric(20,2), titular_cheque text, observacao text, numero_cheque text,
 classificacao text NOT NULL CHECK(classificacao IN ('direto','via_venda','financeiro_cliente','revisar'))
);
CREATE TABLE IF NOT EXISTS erp_operacional.pagamentos_v2_migracao (id integer PRIMARY KEY, concluido_em timestamptz NOT NULL);
DO $migration$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM erp_operacional.pagamentos_v2_migracao WHERE id=1) THEN
 INSERT INTO erp_operacional.pagamentos_v2
 SELECT codigo,numero_pedido,cliente_origem,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,status_migracao
 FROM erp_operacional.pagamentos_migracao;
 IF (SELECT count(*) FROM erp_operacional.pagamentos_v2) <> (SELECT count(*) FROM erp_operacional.pagamentos_migracao) THEN RAISE EXCEPTION 'Contagem divergente'; END IF;
 IF EXISTS (
 SELECT codigo,numero_pedido,cliente_origem,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,status_migracao FROM erp_operacional.pagamentos_migracao
 EXCEPT SELECT codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao FROM erp_operacional.pagamentos_v2
 ) THEN RAISE EXCEPTION 'Dados financeiros divergentes'; END IF;
 INSERT INTO erp_operacional.pagamentos_v2_migracao VALUES(1,now());
 END IF;
END $migration$;
CREATE INDEX IF NOT EXISTS pagamentos_v2_pedido_idx ON erp_operacional.pagamentos_v2(numero_pedido);
CREATE INDEX IF NOT EXISTS pagamentos_v2_cliente_idx ON erp_operacional.pagamentos_v2(cliente_id);
COMMIT;
