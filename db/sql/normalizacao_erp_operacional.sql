-- Normalização inicial: executar em janela de manutenção após auditoria.

-- Preserva integralmente o schema de importação. Falha integral em caso de erro.

BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE SCHEMA "erp_operacional";

CREATE TABLE "erp_operacional"."discos_george" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "QTDE" AS "qtde",
  CAST(convert_from("LAMINACAO", 'LATIN1') AS char(1)) AS "laminacao"
FROM "fbw_9d6c6c740c584d28"."DISCOS_GEORGE";

ALTER TABLE "erp_operacional"."discos_george" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."discos_george" ALTER COLUMN "descricao" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."DISCOS_GEORGE") <> (SELECT count(*) FROM "erp_operacional"."discos_george") THEN RAISE EXCEPTION 'Contagem divergente: DISCOS_GEORGE'; END IF; END $$;

CREATE TABLE "erp_operacional"."funcionarios" AS SELECT
  "FUNCIONARIO" AS "funcionario",
  convert_from("CODIGO", 'LATIN1') AS "codigo",
  convert_from("NOME", 'LATIN1') AS "nome",
  "CARGO" AS "cargo",
  "CUSTOHORA" AS "custohora",
  "ATIVO" AS "ativo"
FROM "fbw_9d6c6c740c584d28"."FUNCIONARIOS";

ALTER TABLE "erp_operacional"."funcionarios" ADD PRIMARY KEY ("funcionario");

ALTER TABLE "erp_operacional"."funcionarios" ALTER COLUMN "codigo" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."FUNCIONARIOS") <> (SELECT count(*) FROM "erp_operacional"."funcionarios") THEN RAISE EXCEPTION 'Contagem divergente: FUNCIONARIOS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_alm_categoria" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao"
FROM "fbw_9d6c6c740c584d28"."GEORGE_ALM_CATEGORIA";

ALTER TABLE "erp_operacional"."george_alm_categoria" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_ALM_CATEGORIA") <> (SELECT count(*) FROM "erp_operacional"."george_alm_categoria") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_ALM_CATEGORIA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_alm_historico" AS SELECT
  "CODIGO" AS "codigo",
  "ITEM_CODIGO" AS "item_codigo",
  "FUNCIONARIO_CODIGO" AS "funcionario_codigo",
  "DATA_HORA" AS "data_hora",
  "QTDE" AS "qtde"
FROM "fbw_9d6c6c740c584d28"."GEORGE_ALM_HISTORICO";

ALTER TABLE "erp_operacional"."george_alm_historico" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_ALM_HISTORICO") <> (SELECT count(*) FROM "erp_operacional"."george_alm_historico") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_ALM_HISTORICO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_alm_item" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "CATEGORIA_CODIGO" AS "categoria_codigo",
  "QTDE" AS "qtde",
  "ESTOQUE_MIN" AS "estoque_min",
  "PEDIDO_QTDE" AS "pedido_qtde"
FROM "fbw_9d6c6c740c584d28"."GEORGE_ALM_ITEM";

ALTER TABLE "erp_operacional"."george_alm_item" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_ALM_ITEM") <> (SELECT count(*) FROM "erp_operacional"."george_alm_item") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_ALM_ITEM'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_carrada" AS SELECT
  "CODIGO" AS "codigo",
  "DATA" AS "data",
  convert_from("MOTORISTA", 'LATIN1') AS "motorista",
  convert_from("KM_FINAL", 'LATIN1') AS "km_final",
  convert_from("KM_INICIAL", 'LATIN1') AS "km_inicial",
  CAST(convert_from("TIPO", 'LATIN1') AS char(1)) AS "tipo",
  CAST(convert_from("ANALISADO", 'LATIN1') AS char(1)) AS "analisado"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA";

ALTER TABLE "erp_operacional"."george_carrada" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA") <> (SELECT count(*) FROM "erp_operacional"."george_carrada") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CARRADA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_carrada_abast" AS SELECT
  "CODIGO" AS "codigo",
  "CODIGO_CARRADA" AS "codigo_carrada",
  "COD_CIDADE" AS "cod_cidade",
  "DATA" AS "data",
  convert_from("NOME_POSTO", 'LATIN1') AS "nome_posto",
  "LITRO_QTDE" AS "litro_qtde",
  "LITRO_VLR" AS "litro_vlr",
  "VLR_TOTAL" AS "vlr_total"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_ABAST";

ALTER TABLE "erp_operacional"."george_carrada_abast" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_carrada_abast" ALTER COLUMN "codigo" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_ABAST") <> (SELECT count(*) FROM "erp_operacional"."george_carrada_abast") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CARRADA_ABAST'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_carrada_desp" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "DATA" AS "data",
  "VALOR" AS "valor",
  "CARRADA_COD" AS "carrada_cod"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_DESP";

ALTER TABLE "erp_operacional"."george_carrada_desp" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_DESP") <> (SELECT count(*) FROM "erp_operacional"."george_carrada_desp") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CARRADA_DESP'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_carrada_pedidos" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("NUMERO", 'LATIN1') AS "numero",
  "QTDE_VOLUME" AS "qtde_volume",
  "CODIGO_CARRADA" AS "codigo_carrada",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao",
  "EMPRESA" AS "empresa",
  "SAIDA" AS "saida",
  "PDV" AS "pdv",
  CAST(convert_from("ENTREGA", 'LATIN1') AS char(1)) AS "entrega",
  convert_from("OBS_ENTREGA", 'LATIN1') AS "obs_entrega"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_PEDIDOS";

ALTER TABLE "erp_operacional"."george_carrada_pedidos" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_carrada_pedidos" ALTER COLUMN "codigo_carrada" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_PEDIDOS") <> (SELECT count(*) FROM "erp_operacional"."george_carrada_pedidos") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CARRADA_PEDIDOS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_carrada_pedidos_pgto" AS SELECT
  "CODIGO" AS "codigo",
  "COD_CARRADA_PED" AS "cod_carrada_ped",
  CAST(convert_from("CONDICAO", 'LATIN1') AS char(1)) AS "condicao",
  "DATA_VENCIMENTO" AS "data_vencimento",
  CAST(convert_from("PAGO", 'LATIN1') AS char(1)) AS "pago",
  "DATA_PGTO" AS "data_pgto",
  "VALOR" AS "valor",
  convert_from("TITULAR_CHEQUE", 'LATIN1') AS "titular_cheque"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_PEDIDOS_PGTO";

ALTER TABLE "erp_operacional"."george_carrada_pedidos_pgto" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_carrada_pedidos_pgto" ALTER COLUMN "codigo" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_carrada_pedidos_pgto" ALTER COLUMN "cod_carrada_ped" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_carrada_pedidos_pgto" ALTER COLUMN "condicao" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_PEDIDOS_PGTO") <> (SELECT count(*) FROM "erp_operacional"."george_carrada_pedidos_pgto") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CARRADA_PEDIDOS_PGTO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_carrada_pousada" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("POUSADA_NOME", 'LATIN1') AS "pousada_nome",
  "MUNICIPIO" AS "municipio",
  "COD_CARRADA" AS "cod_carrada",
  "VALOR" AS "valor",
  "DATA" AS "data"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_POUSADA";

ALTER TABLE "erp_operacional"."george_carrada_pousada" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_carrada_pousada" ALTER COLUMN "codigo" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_carrada_pousada" ALTER COLUMN "municipio" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CARRADA_POUSADA") <> (SELECT count(*) FROM "erp_operacional"."george_carrada_pousada") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CARRADA_POUSADA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_cheques_encaminha" AS SELECT
  "CODIGO" AS "codigo",
  "DATA" AS "data",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "FAVORECIDO" AS "favorecido"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CHEQUES_ENCAMINHA";

ALTER TABLE "erp_operacional"."george_cheques_encaminha" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CHEQUES_ENCAMINHA") <> (SELECT count(*) FROM "erp_operacional"."george_cheques_encaminha") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CHEQUES_ENCAMINHA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_cheques_escolha" AS SELECT
  "CODIGO" AS "codigo",
  "CARRADA_PEDIDOS_PGTO_COD" AS "carrada_pedidos_pgto_cod",
  "CHEQUE_ENCAMINHA_COD" AS "cheque_encaminha_cod"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CHEQUES_ESCOLHA";

ALTER TABLE "erp_operacional"."george_cheques_escolha" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_cheques_escolha" ALTER COLUMN "carrada_pedidos_pgto_cod" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_cheques_escolha" ALTER COLUMN "cheque_encaminha_cod" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CHEQUES_ESCOLHA") <> (SELECT count(*) FROM "erp_operacional"."george_cheques_escolha") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CHEQUES_ESCOLHA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_clientes_pontos" AS SELECT
  "CODIGO" AS "codigo",
  "QTDE" AS "qtde",
  "FAVORECIDO" AS "favorecido"
FROM "fbw_9d6c6c740c584d28"."GEORGE_CLIENTES_PONTOS";

ALTER TABLE "erp_operacional"."george_clientes_pontos" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_clientes_pontos" ALTER COLUMN "favorecido" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_CLIENTES_PONTOS") <> (SELECT count(*) FROM "erp_operacional"."george_clientes_pontos") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_CLIENTES_PONTOS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_cobranca_obs" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao",
  "COD_VENDA" AS "cod_venda",
  "DATA" AS "data"
FROM "fbw_9d6c6c740c584d28"."GEORGE_COBRANCA_OBS";

ALTER TABLE "erp_operacional"."george_cobranca_obs" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_COBRANCA_OBS") <> (SELECT count(*) FROM "erp_operacional"."george_cobranca_obs") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_COBRANCA_OBS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_compras" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "COD_CAT" AS "cod_cat",
  "VALOR" AS "valor",
  "DATA" AS "data",
  CAST(convert_from("PAGO", 'LATIN1') AS char(1)) AS "pago"
FROM "fbw_9d6c6c740c584d28"."GEORGE_COMPRAS";

ALTER TABLE "erp_operacional"."george_compras" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_compras" ALTER COLUMN "codigo" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_compras" ALTER COLUMN "cod_cat" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_COMPRAS") <> (SELECT count(*) FROM "erp_operacional"."george_compras") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_COMPRAS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_compras_cat" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao"
FROM "fbw_9d6c6c740c584d28"."GEORGE_COMPRAS_CAT";

ALTER TABLE "erp_operacional"."george_compras_cat" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_COMPRAS_CAT") <> (SELECT count(*) FROM "erp_operacional"."george_compras_cat") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_COMPRAS_CAT'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_despesas_fixas" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "COD_CAT" AS "cod_cat",
  "VALOR" AS "valor",
  "DIA_MES" AS "dia_mes"
FROM "fbw_9d6c6c740c584d28"."GEORGE_DESPESAS_FIXAS";

ALTER TABLE "erp_operacional"."george_despesas_fixas" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_despesas_fixas" ALTER COLUMN "codigo" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_despesas_fixas" ALTER COLUMN "cod_cat" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_DESPESAS_FIXAS") <> (SELECT count(*) FROM "erp_operacional"."george_despesas_fixas") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_DESPESAS_FIXAS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_disco" AS SELECT
  "CODIGO" AS "codigo",
  "DIAMETRO" AS "diametro",
  "ESPESSURA" AS "espessura",
  "PESO_TOTAL_DISPONIVEL" AS "peso_total_disponivel",
  "ESTOQUE_MIN" AS "estoque_min"
FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCO";

ALTER TABLE "erp_operacional"."george_disco" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCO") <> (SELECT count(*) FROM "erp_operacional"."george_disco") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_DISCO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_discos_historico" AS SELECT
  "CODIGO" AS "codigo",
  "DISCO_CODIGO" AS "disco_codigo",
  "QTDE" AS "qtde",
  "DATA_HORA" AS "data_hora",
  "FUNCIONARIO" AS "funcionario",
  "SERIE_CODIGO" AS "serie_codigo",
  "CODIGO_DISCO_GRUPO" AS "codigo_disco_grupo",
  CAST(convert_from("CALCULADO", 'LATIN1') AS char(1)) AS "calculado"
FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCOS_HISTORICO";

ALTER TABLE "erp_operacional"."george_discos_historico" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCOS_HISTORICO") <> (SELECT count(*) FROM "erp_operacional"."george_discos_historico") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_DISCOS_HISTORICO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_disco_grupo" AS SELECT
  "CODIGO" AS "codigo",
  "COD_DISCO" AS "cod_disco",
  "COD_GRUPO" AS "cod_grupo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "QTDE_PRODUCAO_TABELA" AS "qtde_producao_tabela"
FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCO_GRUPO";

ALTER TABLE "erp_operacional"."george_disco_grupo" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_disco_grupo" ALTER COLUMN "cod_disco" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCO_GRUPO") <> (SELECT count(*) FROM "erp_operacional"."george_disco_grupo") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_DISCO_GRUPO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_disco_item" AS SELECT
  "CODIGO" AS "codigo",
  "COD_DISCO" AS "cod_disco",
  "COD_ITEM" AS "cod_item",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "QTDE_PRODUCAO_TABELA" AS "qtde_producao_tabela"
FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCO_ITEM";

ALTER TABLE "erp_operacional"."george_disco_item" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_disco_item" ALTER COLUMN "cod_disco" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_DISCO_ITEM") <> (SELECT count(*) FROM "erp_operacional"."george_disco_item") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_DISCO_ITEM'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_entrada_discos" AS SELECT
  "CODIGO" AS "codigo",
  "DATA" AS "data",
  "COD_DISCO" AS "cod_disco",
  "QTDE" AS "qtde",
  CAST(convert_from("LAMINACAO", 'LATIN1') AS char(1)) AS "laminacao"
FROM "fbw_9d6c6c740c584d28"."GEORGE_ENTRADA_DISCOS";

ALTER TABLE "erp_operacional"."george_entrada_discos" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_entrada_discos" ALTER COLUMN "codigo" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_ENTRADA_DISCOS") <> (SELECT count(*) FROM "erp_operacional"."george_entrada_discos") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_ENTRADA_DISCOS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_func_horas_reg" AS SELECT
  "CODIGO" AS "codigo",
  "DATA_SALARIO" AS "data_salario",
  "FUNCIONARIO_COD" AS "funcionario_cod",
  "DATA_INICIAL" AS "data_inicial",
  "DATA_FINAL" AS "data_final",
  "HORAS_A_TRABALHAR" AS "horas_a_trabalhar",
  "HORAS_TRABALHADAS" AS "horas_trabalhadas",
  "HORAS_EXTRAS_TOTAL" AS "horas_extras_total",
  "HORAS_TOTAL" AS "horas_total",
  "HORAS_DIFERENCA" AS "horas_diferenca",
  "VALOR_DESCONTAR" AS "valor_descontar"
FROM "fbw_9d6c6c740c584d28"."GEORGE_FUNC_HORAS_REG";

ALTER TABLE "erp_operacional"."george_func_horas_reg" ADD PRIMARY KEY ("codigo", "data_salario", "funcionario_cod");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_FUNC_HORAS_REG") <> (SELECT count(*) FROM "erp_operacional"."george_func_horas_reg") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_FUNC_HORAS_REG'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_func_sal" AS SELECT
  "CODIGO" AS "codigo",
  "SALARIO_BRUTO" AS "salario_bruto",
  "GRATIFICACAO" AS "gratificacao",
  "SAL_FAMILIA" AS "sal_familia",
  "INSALUBRIDADE" AS "insalubridade",
  "INSS" AS "inss",
  "FUNCIONARIO" AS "funcionario"
FROM "fbw_9d6c6c740c584d28"."GEORGE_FUNC_SAL";

ALTER TABLE "erp_operacional"."george_func_sal" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_func_sal" ALTER COLUMN "funcionario" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_FUNC_SAL") <> (SELECT count(*) FROM "erp_operacional"."george_func_sal") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_FUNC_SAL'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_func_sal_reg" AS SELECT
  "CODIGO" AS "codigo",
  "DATA" AS "data",
  "FUNCIONARIO" AS "funcionario",
  convert_from("DESCRICAO_PGTO", 'LATIN1') AS "descricao_pgto",
  "VALOR_PGTO" AS "valor_pgto"
FROM "fbw_9d6c6c740c584d28"."GEORGE_FUNC_SAL_REG";

ALTER TABLE "erp_operacional"."george_func_sal_reg" ADD PRIMARY KEY ("codigo", "data", "funcionario");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_FUNC_SAL_REG") <> (SELECT count(*) FROM "erp_operacional"."george_func_sal_reg") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_FUNC_SAL_REG'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_item_observacoes" AS SELECT
  "CODIGO" AS "codigo",
  "ITEM" AS "item",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao"
FROM "fbw_9d6c6c740c584d28"."GEORGE_ITEM_OBSERVACOES";

ALTER TABLE "erp_operacional"."george_item_observacoes" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_item_observacoes" ALTER COLUMN "observacao" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_ITEM_OBSERVACOES") <> (SELECT count(*) FROM "erp_operacional"."george_item_observacoes") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_ITEM_OBSERVACOES'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_peca_tornearia" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "META" AS "meta",
  "VALOR" AS "valor"
FROM "fbw_9d6c6c740c584d28"."GEORGE_PECA_TORNEARIA";

ALTER TABLE "erp_operacional"."george_peca_tornearia" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_peca_tornearia" ALTER COLUMN "descricao" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_PECA_TORNEARIA") <> (SELECT count(*) FROM "erp_operacional"."george_peca_tornearia") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_PECA_TORNEARIA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_prod_grupo" AS SELECT
  "CODIGO" AS "codigo",
  "CODIGO_DISCO_GRUPO" AS "codigo_disco_grupo",
  "CODIGO_SERIE" AS "codigo_serie",
  "QTDE_ENTREGUE" AS "qtde_entregue",
  "VALOR_TABELA" AS "valor_tabela",
  "VALOR_A_PAGAR" AS "valor_a_pagar",
  "DATA_HORA" AS "data_hora",
  "QTDE_TABELA" AS "qtde_tabela"
FROM "fbw_9d6c6c740c584d28"."GEORGE_PROD_GRUPO";

ALTER TABLE "erp_operacional"."george_prod_grupo" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_PROD_GRUPO") <> (SELECT count(*) FROM "erp_operacional"."george_prod_grupo") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_PROD_GRUPO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_prod_serie" AS SELECT
  "CODIGO" AS "codigo",
  "DATA_INICIO" AS "data_inicio",
  "DATA_FIM" AS "data_fim",
  "VALOR" AS "valor",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao",
  "FUNCIONARIO" AS "funcionario",
  "CONCLUIDO" AS "concluido"
FROM "fbw_9d6c6c740c584d28"."GEORGE_PROD_SERIE";

ALTER TABLE "erp_operacional"."george_prod_serie" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_prod_serie" ALTER COLUMN "funcionario" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_PROD_SERIE") <> (SELECT count(*) FROM "erp_operacional"."george_prod_serie") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_PROD_SERIE'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_prod_sucata" AS SELECT
  "CODIGO" AS "codigo",
  "CODIGO_GEORGE_DISCO_ITEM" AS "codigo_george_disco_item",
  "CODIGO_SERIE" AS "codigo_serie",
  "QTDE_ENTREGUE" AS "qtde_entregue",
  "DATA_HORA" AS "data_hora"
FROM "fbw_9d6c6c740c584d28"."GEORGE_PROD_SUCATA";

ALTER TABLE "erp_operacional"."george_prod_sucata" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_PROD_SUCATA") <> (SELECT count(*) FROM "erp_operacional"."george_prod_sucata") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_PROD_SUCATA'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_saida_obs" AS SELECT
  "CODIGO" AS "codigo",
  "SAIDA_CODIGO" AS "saida_codigo",
  "DATA" AS "data",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao"
FROM "fbw_9d6c6c740c584d28"."GEORGE_SAIDA_OBS";

ALTER TABLE "erp_operacional"."george_saida_obs" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_saida_obs" ALTER COLUMN "codigo" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_SAIDA_OBS") <> (SELECT count(*) FROM "erp_operacional"."george_saida_obs") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_SAIDA_OBS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_serie_prod_torn" AS SELECT
  "CODIGO" AS "codigo",
  "COD_TORNEIRO" AS "cod_torneiro",
  "COD_PECA_TORNEARIA" AS "cod_peca_tornearia",
  "DATA_INICIO" AS "data_inicio",
  "DATA_FIM" AS "data_fim",
  "VALOR" AS "valor",
  CAST(convert_from("FINALIZADO", 'LATIN1') AS char(1)) AS "finalizado",
  "META_NEGOCIADA" AS "meta_negociada"
FROM "fbw_9d6c6c740c584d28"."GEORGE_SERIE_PROD_TORN";

ALTER TABLE "erp_operacional"."george_serie_prod_torn" ADD COLUMN id_operacional bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;

ALTER TABLE "erp_operacional"."george_serie_prod_torn" ALTER COLUMN "codigo" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_SERIE_PROD_TORN") <> (SELECT count(*) FROM "erp_operacional"."george_serie_prod_torn") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_SERIE_PROD_TORN'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_torneiros" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("NOME", 'LATIN1') AS "nome"
FROM "fbw_9d6c6c740c584d28"."GEORGE_TORNEIROS";

ALTER TABLE "erp_operacional"."george_torneiros" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_torneiros" ALTER COLUMN "nome" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_TORNEIROS") <> (SELECT count(*) FROM "erp_operacional"."george_torneiros") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_TORNEIROS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_vendas" AS SELECT
  "CODIGO" AS "codigo",
  convert_from("NUMERO", 'LATIN1') AS "numero",
  "DATA" AS "data",
  "FAVORECIDO" AS "favorecido",
  "TOTAL" AS "total",
  "VENDEDOR" AS "vendedor",
  "LUCRO" AS "lucro",
  "QTDE_ITENS" AS "qtde_itens"
FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDAS";

ALTER TABLE "erp_operacional"."george_vendas" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_vendas" ALTER COLUMN "numero" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDAS") <> (SELECT count(*) FROM "erp_operacional"."george_vendas") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_VENDAS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_vendas_pgto" AS SELECT
  "CODIGO" AS "codigo",
  "COD_VENDA" AS "cod_venda",
  CAST(convert_from("CONDICAO", 'LATIN1') AS char(1)) AS "condicao",
  "DATA_VENCIMENTO" AS "data_vencimento",
  CAST(convert_from("PAGO", 'LATIN1') AS char(1)) AS "pago",
  "DATA_PGTO" AS "data_pgto",
  "VALOR" AS "valor",
  convert_from("TITULAR_CHEQUE", 'LATIN1') AS "titular_cheque",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao",
  convert_from("NUMERO_CHEQUE", 'LATIN1') AS "numero_cheque",
  "EMPRESA" AS "empresa",
  "SAIDA" AS "saida",
  "PDV" AS "pdv"
FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDAS_PGTO";

ALTER TABLE "erp_operacional"."george_vendas_pgto" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_vendas_pgto" ALTER COLUMN "cod_venda" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_vendas_pgto" ALTER COLUMN "condicao" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDAS_PGTO") <> (SELECT count(*) FROM "erp_operacional"."george_vendas_pgto") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_VENDAS_PGTO'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_vendas_pgto_obs" AS SELECT
  "CODIGO" AS "codigo",
  "CODIGO_GEORGE_VENDAS_PGTO_OBS" AS "codigo_george_vendas_pgto_obs",
  convert_from("OBSERVACOES", 'LATIN1') AS "observacoes",
  "DATAOBS" AS "dataobs"
FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDAS_PGTO_OBS";

ALTER TABLE "erp_operacional"."george_vendas_pgto_obs" ADD PRIMARY KEY ("codigo");

ALTER TABLE "erp_operacional"."george_vendas_pgto_obs" ALTER COLUMN "codigo_george_vendas_pgto_obs" SET NOT NULL;

ALTER TABLE "erp_operacional"."george_vendas_pgto_obs" ALTER COLUMN "observacoes" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDAS_PGTO_OBS") <> (SELECT count(*) FROM "erp_operacional"."george_vendas_pgto_obs") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_VENDAS_PGTO_OBS'; END IF; END $$;

CREATE TABLE "erp_operacional"."george_vendedor_extrato" AS SELECT
  "CODIGO" AS "codigo",
  "VENDEDOR_COD" AS "vendedor_cod",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "VALOR" AS "valor",
  "DATA" AS "data",
  "SAIDA_COD" AS "saida_cod"
FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDEDOR_EXTRATO";

ALTER TABLE "erp_operacional"."george_vendedor_extrato" ADD PRIMARY KEY ("codigo");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GEORGE_VENDEDOR_EXTRATO") <> (SELECT count(*) FROM "erp_operacional"."george_vendedor_extrato") THEN RAISE EXCEPTION 'Contagem divergente: GEORGE_VENDEDOR_EXTRATO'; END IF; END $$;

CREATE TABLE "erp_operacional"."grupos" AS SELECT
  "GRUPO" AS "grupo",
  "GRUPOPAI" AS "grupopai",
  convert_from("CODIGO", 'LATIN1') AS "codigo",
  convert_from("DESCRICAOGRUPO", 'LATIN1') AS "descricaogrupo",
  "TIPOITEM" AS "tipoitem",
  "IMPORTACAO" AS "importacao",
  convert_from("FOTO", 'LATIN1') AS "foto",
  "DESCONTOMAXIMO" AS "descontomaximo",
  "COMISSAO" AS "comissao",
  convert_from("TAXINCLUSO", 'LATIN1') AS "taxincluso",
  "PTAXINCLUSO" AS "ptaxincluso",
  "CUSTODESPESAS" AS "custodespesas",
  "FATORLUCRO" AS "fatorlucro",
  convert_from("TAXAVEL", 'LATIN1') AS "taxavel",
  convert_from("DESATIVADO", 'LATIN1') AS "desativado",
  convert_from("CST", 'LATIN1') AS "cst",
  "REDUCAOCST" AS "reducaocst",
  "ALIQICMS" AS "aliqicms",
  convert_from("SITUACAOECF", 'LATIN1') AS "situacaoecf",
  "TVA" AS "tva",
  "TVAFONTE" AS "tvafonte",
  "DTHALTERACAO" AS "dthalteracao",
  "MODALIDADEBCICMS" AS "modalidadebcicms",
  "MODALIDADEBCICMSST" AS "modalidadebcicmsst",
  convert_from("CSTPISCOFINS", 'LATIN1') AS "cstpiscofins",
  "ALIQPIS" AS "aliqpis",
  "ALIQCOFINS" AS "aliqcofins",
  convert_from("CSTIPI", 'LATIN1') AS "cstipi",
  convert_from("GENERO", 'LATIN1') AS "genero",
  "ALIQIR" AS "aliqir",
  "ALIQSS" AS "aliqss",
  "IDTRIBFEDERAL" AS "idtribfederal",
  "ORIGEMMERCADORIA" AS "origemmercadoria",
  "IPICOMPRA" AS "ipicompra",
  "IPIVENDA" AS "ipivenda",
  convert_from("CSTPISCOFINSSAIDA", 'LATIN1') AS "cstpiscofinssaida",
  "NATURAZARECEITAPISCOFINS" AS "naturazareceitapiscofins",
  "ALIQPISSAIDA" AS "aliqpissaida",
  "ALIQCOFINSSAIDA" AS "aliqcofinssaida",
  convert_from("VINCULOCREDITOPISCOFINS", 'LATIN1') AS "vinculocreditopiscofins",
  convert_from("BASECREDITOPISCOFINS", 'LATIN1') AS "basecreditopiscofins",
  CAST(convert_from("PISCOFINS", 'LATIN1') AS char(1)) AS "piscofins",
  "DESPESASFIXAS" AS "despesasfixas",
  "ENCARGOSCARTOES" AS "encargoscartoes",
  "COMISSAOAPLICADA" AS "comissaoaplicada",
  "IMPOSTOSFEDERAIS" AS "impostosfederais",
  "MENORVALORVENDA" AS "menorvalorvenda",
  convert_from("NCM", 'LATIN1') AS "ncm",
  CAST(convert_from("ORIGEMREPLIC", 'LATIN1') AS char(1)) AS "origemreplic",
  "CSTIPIENTRADA" AS "cstipientrada"
FROM "fbw_9d6c6c740c584d28"."GRUPOS";

ALTER TABLE "erp_operacional"."grupos" ADD PRIMARY KEY ("grupo");

ALTER TABLE "erp_operacional"."grupos" ALTER COLUMN "descricaogrupo" SET NOT NULL;

ALTER TABLE "erp_operacional"."grupos" ALTER COLUMN "tipoitem" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."GRUPOS") <> (SELECT count(*) FROM "erp_operacional"."grupos") THEN RAISE EXCEPTION 'Contagem divergente: GRUPOS'; END IF; END $$;

CREATE TABLE "erp_operacional"."itens" AS SELECT
  "ITEM" AS "item",
  "EMPRESA" AS "empresa",
  "TIPOITEM" AS "tipoitem",
  convert_from("CODIGO", 'LATIN1') AS "codigo",
  convert_from("DESCRICAOCOMPRA", 'LATIN1') AS "descricaocompra",
  "GRUPO" AS "grupo",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  CAST(convert_from("TAXAVEL", 'LATIN1') AS char(1)) AS "taxavel",
  "CUSTOMEDIO" AS "customedio",
  "ULTIMOFORNECEDOR" AS "ultimofornecedor",
  "QTDEMINIMO" AS "qtdeminimo",
  "QTDEMAXIMO" AS "qtdemaximo",
  "PONTOPEDIDO" AS "pontopedido",
  "PERCENTUAL" AS "percentual",
  CAST(convert_from("APLICARANTESTAX", 'LATIN1') AS char(1)) AS "aplicarantestax",
  convert_from("UNIDADE", 'LATIN1') AS "unidade",
  "LOCALIZACAO" AS "localizacao",
  CAST(convert_from("DESATIVADO", 'LATIN1') AS char(1)) AS "desativado",
  "ESTOQUE" AS "estoque",
  "IMPORTACAO" AS "importacao",
  "COMISSAO" AS "comissao",
  "DESCONTOMAXIMO" AS "descontomaximo",
  convert_from("TAXINCLUSO", 'LATIN1') AS "taxincluso",
  "CONTA_VENDA" AS "conta_venda",
  "CONTA_CUSTO" AS "conta_custo",
  "CONTA_INVENT" AS "conta_invent",
  "FABRICANTE" AS "fabricante",
  convert_from("BALANCO", 'LATIN1') AS "balanco",
  convert_from("CAMPO01", 'LATIN1') AS "campo01",
  convert_from("CAMPO02", 'LATIN1') AS "campo02",
  convert_from("CAMPO03", 'LATIN1') AS "campo03",
  convert_from("CAMPO04", 'LATIN1') AS "campo04",
  convert_from("CAMPO05", 'LATIN1') AS "campo05",
  "PRECOCOMPRA" AS "precocompra",
  convert_from("CAMPO06", 'LATIN1') AS "campo06",
  "CUSTOCONTABIL" AS "custocontabil",
  convert_from("ISITEMCOMPRA", 'LATIN1') AS "isitemcompra",
  convert_from("CAMPO07", 'LATIN1') AS "campo07",
  convert_from("CAMPO08", 'LATIN1') AS "campo08",
  "PTAXINCLUSO" AS "ptaxincluso",
  convert_from("CAMPO09", 'LATIN1') AS "campo09",
  "CUSTODESPESAS" AS "custodespesas",
  convert_from("CAMPO10", 'LATIN1') AS "campo10",
  convert_from("FOTO", 'LATIN1') AS "foto",
  convert_from("PROMOCAO", 'LATIN1') AS "promocao",
  "FATORLUCRO" AS "fatorlucro",
  convert_from("HASCHILDREN", 'LATIN1') AS "haschildren",
  convert_from("REFERENCIA", 'LATIN1') AS "referencia",
  "SEMLUCRO" AS "semlucro",
  "PRI_CUSTOMEDIO" AS "pri_customedio",
  "PRI_CUSTOCONTABIL" AS "pri_custocontabil",
  "PRI_PRECOCOMPRA" AS "pri_precocompra",
  "DATACADASTRO" AS "datacadastro",
  "CUSTOPRODUTO" AS "custoproduto",
  convert_from("CONTROLEVALIDADE", 'LATIN1') AS "controlevalidade",
  "TEMPOMEDIOVALIDADE" AS "tempomediovalidade",
  "FORNECPREFERENCIA" AS "fornecpreferencia",
  convert_from("REVENDA", 'LATIN1') AS "revenda",
  "ULTIMACOMPRA" AS "ultimacompra",
  "COMPENSACUSTO" AS "compensacusto",
  "COMLUCRO" AS "comlucro",
  convert_from("UNIDADEENTRADA", 'LATIN1') AS "unidadeentrada",
  convert_from("UNIDADECARGA", 'LATIN1') AS "unidadecarga",
  convert_from("UNIDADEVAREJO", 'LATIN1') AS "unidadevarejo",
  "ULTQTDECOMPRA" AS "ultqtdecompra",
  "UNIDADEMINIMA" AS "unidademinima",
  "FATORUNDVENDA" AS "fatorundvenda",
  "FATORUNDCOMPRA" AS "fatorundcompra",
  "ULTIMAVENDA" AS "ultimavenda",
  "ESTOQUECONSIGSAIDA" AS "estoqueconsigsaida",
  "ESTOQUECONSIGENTRADA" AS "estoqueconsigentrada",
  convert_from("ABC", 'LATIN1') AS "abc",
  convert_from("DESCRICAOCOMPLEMENTAR", 'LATIN1') AS "descricaocomplementar",
  convert_from("DESCRICAOTECNICA", 'LATIN1') AS "descricaotecnica",
  convert_from("CST", 'LATIN1') AS "cst",
  "REDUCAOCST" AS "reducaocst",
  "IPICOMPRA" AS "ipicompra",
  "IPIVENDA" AS "ipivenda",
  "PESOBRUTO" AS "pesobruto",
  "PESOLIQUIDO" AS "pesoliquido",
  "ALIQICMS" AS "aliqicms",
  convert_from("SITUACAOECF", 'LATIN1') AS "situacaoecf",
  "TVA" AS "tva",
  "TVAFONTE" AS "tvafonte",
  convert_from("CLASFISCAL", 'LATIN1') AS "clasfiscal",
  "LEITURAATUAL" AS "leituraatual",
  "LEITURAMAXIMA" AS "leituramaxima",
  convert_from("IDENTIFICACAO", 'LATIN1') AS "identificacao",
  "ULTDESCONTO" AS "ultdesconto",
  convert_from("CODIGOBARRAS", 'LATIN1') AS "codigobarras",
  convert_from("ENCERRANTE", 'LATIN1') AS "encerrante",
  convert_from("AGENDARCONTATO", 'LATIN1') AS "agendarcontato",
  CAST(convert_from("PISCOFINS", 'LATIN1') AS char(1)) AS "piscofins",
  "REDUCAOCSTENTRADA" AS "reducaocstentrada",
  "ESTOQUEINICIAL" AS "estoqueinicial",
  CAST(convert_from("EXPORTACAO", 'LATIN1') AS char(1)) AS "exportacao",
  "DATA_HORA_ALTERACAO" AS "data_hora_alteracao",
  "GRUPOCOMISSAO" AS "grupocomissao",
  "INDEXADOR" AS "indexador",
  "PED_COMPRA_EM_ABERTO" AS "ped_compra_em_aberto",
  "DIASPERIODO" AS "diasperiodo",
  "ESTOQUEFISCAL" AS "estoquefiscal",
  "CUSTOMANUAL" AS "customanual",
  "IDTRIBFEDERAL" AS "idtribfederal",
  "QTDMINGONDOLA" AS "qtdmingondola",
  "GIROESTOQUEMINIMO" AS "giroestoqueminimo",
  "ESTOQUEVOLUME" AS "estoquevolume",
  "ORIGEMMERCADORIA" AS "origemmercadoria",
  "MODALIDADEBCICMS" AS "modalidadebcicms",
  "MODALIDADEBCICMSST" AS "modalidadebcicmsst",
  convert_from("CSTPISCOFINS", 'LATIN1') AS "cstpiscofins",
  "ALIQPIS" AS "aliqpis",
  "ALIQCOFINS" AS "aliqcofins",
  convert_from("CSTIPI", 'LATIN1') AS "cstipi",
  convert_from("GENERO", 'LATIN1') AS "genero",
  "ALIQIR" AS "aliqir",
  "ALIQSS" AS "aliqss",
  "MENSAGEM" AS "mensagem",
  "PRINCIPIOATIVO" AS "principioativo",
  "TIPOSERVICO" AS "tiposervico",
  CAST(convert_from("IPPT", 'LATIN1') AS char(1)) AS "ippt",
  convert_from("MD5", 'LATIN1') AS "md5",
  CAST(convert_from("IAT", 'LATIN1') AS char(1)) AS "iat",
  "ALIQIPI" AS "aliqipi",
  convert_from("CSTPISCOFINSSAIDA", 'LATIN1') AS "cstpiscofinssaida",
  "NATURAZARECEITAPISCOFINS" AS "naturazareceitapiscofins",
  "ALIQPISSAIDA" AS "aliqpissaida",
  "ALIQCOFINSSAIDA" AS "aliqcofinssaida",
  convert_from("VINCULOCREDITOPISCOFINS", 'LATIN1') AS "vinculocreditopiscofins",
  convert_from("BASECREDITOPISCOFINS", 'LATIN1') AS "basecreditopiscofins",
  "CODIGOAUX" AS "codigoaux",
  convert_from("CODANP", 'LATIN1') AS "codanp",
  convert_from("CODIF", 'LATIN1') AS "codif",
  convert_from("PESAVEL", 'LATIN1') AS "pesavel",
  "ITEMMVA" AS "itemmva",
  "ALIQICMSCOMPRA" AS "aliqicmscompra",
  "TIPOMATERIAPRIMA" AS "tipomateriaprima",
  CAST(convert_from("ORIGEMREPLIC", 'LATIN1') AS char(1)) AS "origemreplic",
  "TIPOINV" AS "tipoinv",
  convert_from("CODIGOVENDA", 'LATIN1') AS "codigovenda",
  convert_from("CEST_OPC", 'LATIN1') AS "cest_opc",
  convert_from("CSTIPIENTRADA", 'LATIN1') AS "cstipientrada",
  convert_from("CENQIPICOMPRA", 'LATIN1') AS "cenqipicompra",
  convert_from("CENQIPIVENDA", 'LATIN1') AS "cenqipivenda",
  CAST(convert_from("FABRICACAOPROPRIA", 'LATIN1') AS char(1)) AS "fabricacaopropria",
  CAST(convert_from("ENTRADECRETO", 'LATIN1') AS char(1)) AS "entradecreto",
  convert_from("DECRETO", 'LATIN1') AS "decreto",
  "MVADECRETO" AS "mvadecreto",
  convert_from("DESCRICAOANP", 'LATIN1') AS "descricaoanp",
  "PGLP" AS "pglp",
  "PGNV" AS "pgnv",
  CAST(convert_from("MATERIAPRIMA", 'LATIN1') AS char(1)) AS "materiaprima",
  "CUBAGEM" AS "cubagem",
  CAST(convert_from("DESONERACAOICMS", 'LATIN1') AS char(1)) AS "desoneracaoicms",
  convert_from("TIPOITEMSPED", 'LATIN1') AS "tipoitemsped",
  convert_from("BEMUSADO", 'LATIN1') AS "bemusado",
  convert_from("CSTIBS", 'LATIN1') AS "cstibs",
  convert_from("CLASSTRIB", 'LATIN1') AS "classtrib"
FROM "fbw_9d6c6c740c584d28"."ITENS";

ALTER TABLE "erp_operacional"."itens" ADD PRIMARY KEY ("item");

ALTER TABLE "erp_operacional"."itens" ALTER COLUMN "ultimofornecedor" SET NOT NULL;

ALTER TABLE "erp_operacional"."itens" ALTER COLUMN "fornecpreferencia" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."ITENS") <> (SELECT count(*) FROM "erp_operacional"."itens") THEN RAISE EXCEPTION 'Contagem divergente: ITENS'; END IF; END $$;

CREATE TABLE "erp_operacional"."produtospreco" AS SELECT
  "PRODUTOPRECO" AS "produtopreco",
  "ITEM" AS "item",
  "TABELAPRECO" AS "tabelapreco",
  "PRECO" AS "preco",
  convert_from("PRECOMANUAL", 'LATIN1') AS "precomanual",
  convert_from("TIPOUPDATE", 'LATIN1') AS "tipoupdate",
  convert_from("UNIDADE", 'LATIN1') AS "unidade",
  convert_from("ID_ALTPRECO", 'LATIN1') AS "id_altpreco",
  "HORA_ALTPRECO" AS "hora_altpreco",
  "PRECOPROMOCAO" AS "precopromocao",
  CAST(convert_from("EXPORTACAO", 'LATIN1') AS char(1)) AS "exportacao",
  CAST(convert_from("ORIGEMREPLIC", 'LATIN1') AS char(1)) AS "origemreplic"
FROM "fbw_9d6c6c740c584d28"."PRODUTOSPRECO";

ALTER TABLE "erp_operacional"."produtospreco" ADD PRIMARY KEY ("produtopreco");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."PRODUTOSPRECO") <> (SELECT count(*) FROM "erp_operacional"."produtospreco") THEN RAISE EXCEPTION 'Contagem divergente: PRODUTOSPRECO'; END IF; END $$;

CREATE TABLE "erp_operacional"."saidas" AS SELECT
  "EMPRESA" AS "empresa",
  "SAIDA" AS "saida",
  "PDV" AS "pdv",
  convert_from("NUMERO", 'LATIN1') AS "numero",
  "DATA" AS "data",
  "FAVORECIDO" AS "favorecido",
  convert_from("OBS", 'LATIN1') AS "obs",
  "TAX" AS "tax",
  "PERCENTUALTAX" AS "percentualtax",
  "DESCONTO" AS "desconto",
  "PLANOPAGAMENTO" AS "planopagamento",
  "VENDEDOR" AS "vendedor",
  "FRETE" AS "frete",
  "TOTAL" AS "total",
  "TIPOENTREGA" AS "tipoentrega",
  "DATAENTREGA" AS "dataentrega",
  "IMPORTACAO" AS "importacao",
  convert_from("SITUACAO", 'LATIN1') AS "situacao",
  "TIPOMOVIMENTO" AS "tipomovimento",
  convert_from("PEDIDO_CLIENTE", 'LATIN1') AS "pedido_cliente",
  "OUTRASDESPESAS" AS "outrasdespesas",
  "JUROS" AS "juros",
  convert_from("POSSUITAX", 'LATIN1') AS "possuitax",
  convert_from("BAIXAESTOQUE", 'LATIN1') AS "baixaestoque",
  convert_from("CALCCOMISSAO", 'LATIN1') AS "calccomissao",
  convert_from("POSSUIENTREGA", 'LATIN1') AS "possuientrega",
  convert_from("CAMPO01", 'LATIN1') AS "campo01",
  convert_from("CAMPO02", 'LATIN1') AS "campo02",
  convert_from("CAMPO03", 'LATIN1') AS "campo03",
  convert_from("CAMPO04", 'LATIN1') AS "campo04",
  convert_from("IMPRESSO", 'LATIN1') AS "impresso",
  "IMPOSTO" AS "imposto",
  "IMPOSTO_INCLUSO" AS "imposto_incluso",
  "PCOMISSAO" AS "pcomissao",
  "CAIXA" AS "caixa",
  "LOCALENTREGA" AS "localentrega",
  "TABELAPADRAO" AS "tabelapadrao",
  "TIPOPADRAO" AS "tipopadrao",
  "DATACANCELAMENTO" AS "datacancelamento",
  "FUNCCANCELAMENTO" AS "funccancelamento",
  convert_from("MOTIVOCANCELAMENTO", 'LATIN1') AS "motivocancelamento",
  "PJUROS" AS "pjuros",
  "VALORCOMISSAO" AS "valorcomissao",
  "TOTALITENS" AS "totalitens",
  "VALIDADE" AS "validade",
  convert_from("CONDICOESPGTO", 'LATIN1') AS "condicoespgto",
  "DATAENTREGUE" AS "dataentregue",
  convert_from("STATUS", 'LATIN1') AS "status",
  "TOTALITENS123" AS "totalitens123",
  "BASEIMPOSTO" AS "baseimposto",
  "BASEINCLUSO" AS "baseincluso",
  "DESCONTOITENS" AS "descontoitens",
  convert_from("TIPOIMPRESSAO", 'LATIN1') AS "tipoimpressao",
  "TOTALPGTOS" AS "totalpgtos",
  convert_from("STATUSANTERIOR", 'LATIN1') AS "statusanterior",
  "REDUCOESBASE" AS "reducoesbase",
  "ACRESCIMOSBASE" AS "acrescimosbase",
  "DTMODIFICACAO" AS "dtmodificacao",
  "VOLUMES" AS "volumes",
  convert_from("TERMOCONTRATO", 'LATIN1') AS "termocontrato",
  "ALMOXPADRAO" AS "almoxpadrao",
  convert_from("CFOPNOTA", 'LATIN1') AS "cfopnota",
  convert_from("SERIENOTA", 'LATIN1') AS "serienota",
  convert_from("UFDESTINO", 'LATIN1') AS "ufdestino",
  "BASECALCICMS" AS "basecalcicms",
  "VALORICMS" AS "valoricms",
  "VALORISS" AS "valoriss",
  "VALORIPI" AS "valoripi",
  "BASECALCSUBST" AS "basecalcsubst",
  "VALORICMSSUBST" AS "valoricmssubst",
  "VALORSEGURO" AS "valorseguro",
  convert_from("TIPOFRETE", 'LATIN1') AS "tipofrete",
  "TRANSPORTADORA" AS "transportadora",
  "PESOBRUTO" AS "pesobruto",
  "PESOLIQUIDO" AS "pesoliquido",
  "ALIQICMSVENDA" AS "aliqicmsvenda",
  "VALORISENTAS" AS "valorisentas",
  "TOTALSERVICOS" AS "totalservicos",
  convert_from("DESCESPECIE", 'LATIN1') AS "descespecie",
  convert_from("DESCMARCA", 'LATIN1') AS "descmarca",
  convert_from("DESCNUMERO", 'LATIN1') AS "descnumero",
  "INDICADOPELOFAV" AS "indicadopelofav",
  convert_from("POSSUIICMS", 'LATIN1') AS "possuiicms",
  convert_from("POSSUIIPI", 'LATIN1') AS "possuiipi",
  convert_from("POSSUIISS", 'LATIN1') AS "possuiiss",
  convert_from("CONTABILIZAICMS", 'LATIN1') AS "contabilizaicms",
  convert_from("MODELO", 'LATIN1') AS "modelo",
  "VALOROUTRASICMS" AS "valoroutrasicms",
  "VALORISENTASIPI" AS "valorisentasipi",
  "VALOROUTRASIPI" AS "valoroutrasipi",
  convert_from("FONTE", 'LATIN1') AS "fonte",
  convert_from("PLACAVEIC", 'LATIN1') AS "placaveic",
  convert_from("ATRATAR", 'LATIN1') AS "atratar",
  convert_from("INTRODUCAO", 'LATIN1') AS "introducao",
  convert_from("PRAZOENTREGA", 'LATIN1') AS "prazoentrega",
  convert_from("GARANTIA", 'LATIN1') AS "garantia",
  convert_from("SEESTOQUE", 'LATIN1') AS "seestoque",
  convert_from("PROCESSO", 'LATIN1') AS "processo",
  convert_from("CARTACONVITE", 'LATIN1') AS "cartaconvite",
  convert_from("TOMADAPRECOS", 'LATIN1') AS "tomadaprecos",
  convert_from("DATAABERTURA", 'LATIN1') AS "dataabertura",
  convert_from("EXPLICACOES", 'LATIN1') AS "explicacoes",
  "LICITACAOICMS" AS "licitacaoicms",
  convert_from("SUBSTTRIB", 'LATIN1') AS "substtrib",
  "PJUROSNEGOCIADO" AS "pjurosnegociado",
  convert_from("CONDICOESPAGTO", 'LATIN1') AS "condicoespagto",
  "TOTALPRODUTOS" AS "totalprodutos",
  "VALORIPIITENS" AS "valoripiitens",
  "BASECALCICMSITENS" AS "basecalcicmsitens",
  "VALORICMSITENS" AS "valoricmsitens",
  "BASECALCSUBSTITENS" AS "basecalcsubstitens",
  "COBRANCA" AS "cobranca",
  "CARTEIRA" AS "carteira",
  "MEDICO" AS "medico",
  convert_from("NF_CUPOM", 'LATIN1') AS "nf_cupom",
  "DEVOLUCAO" AS "devolucao",
  CAST(convert_from("BAIXAESTOQUEFISCAL", 'LATIN1') AS char(1)) AS "baixaestoquefiscal",
  "HORA" AS "hora",
  convert_from("MENSAGEMITEM", 'LATIN1') AS "mensagemitem",
  convert_from("NUMEROSERIEECF", 'LATIN1') AS "numeroserieecf",
  convert_from("NUMEROECF", 'LATIN1') AS "numeroecf",
  convert_from("CCF", 'LATIN1') AS "ccf",
  convert_from("CRZ", 'LATIN1') AS "crz",
  "DETALHEIMPORTACAO" AS "detalheimportacao",
  convert_from("MD5", 'LATIN1') AS "md5",
  CAST(convert_from("ORIGEMREPLIC", 'LATIN1') AS char(1)) AS "origemreplic",
  convert_from("NUMREMESSA", 'LATIN1') AS "numremessa",
  convert_from("OBSVOLUMES", 'LATIN1') AS "obsvolumes",
  "EMBALAGENS" AS "embalagens",
  "CUBAGEMTOTAL" AS "cubagemtotal",
  "CUBAGEMTOTALITEM" AS "cubagemtotalitem",
  "ICMSDESONERADO" AS "icmsdesonerado",
  "REDUCOESBASESUBST" AS "reducoesbasesubst",
  "PROFISSIONAL" AS "profissional",
  CAST(convert_from("STASTUSTITULOS", 'LATIN1') AS char(1)) AS "stastustitulos"
FROM "fbw_9d6c6c740c584d28"."SAIDAS";

ALTER TABLE "erp_operacional"."saidas" ADD PRIMARY KEY ("empresa", "saida", "pdv");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."SAIDAS") <> (SELECT count(*) FROM "erp_operacional"."saidas") THEN RAISE EXCEPTION 'Contagem divergente: SAIDAS'; END IF; END $$;

CREATE TABLE "erp_operacional"."saidasitens" AS SELECT
  "EMPRESA" AS "empresa",
  "SAIDA" AS "saida",
  "SAIDAITEM" AS "saidaitem",
  "PDV" AS "pdv",
  "SEQUENCIA" AS "sequencia",
  "ITEM" AS "item",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "QUANTIDADE" AS "quantidade",
  "PRECO" AS "preco",
  convert_from("TAXAVEL", 'LATIN1') AS "taxavel",
  "IMPORTACAO" AS "importacao",
  "CONTAVENDA" AS "contavenda",
  "TABELAPRECO" AS "tabelapreco",
  "PRECOTABELA" AS "precotabela",
  convert_from("USOTIPOITEM", 'LATIN1') AS "usotipoitem",
  "SUBTOTALITEM" AS "subtotalitem",
  "ORDEM" AS "ordem",
  "CUSTOMEDIO" AS "customedio",
  "CUSTOCONTABIL" AS "custocontabil",
  "RATEIODESCONTO" AS "rateiodesconto",
  convert_from("HASCHILDREN", 'LATIN1') AS "haschildren",
  "PRODUCAO" AS "producao",
  "FUNCPRODUCAO" AS "funcproducao",
  convert_from("COLUNA1", 'LATIN1') AS "coluna1",
  convert_from("COLUNA2", 'LATIN1') AS "coluna2",
  convert_from("COLUNA3", 'LATIN1') AS "coluna3",
  convert_from("COLUNA4", 'LATIN1') AS "coluna4",
  "MAXDESCONTO" AS "maxdesconto",
  "DESPESA" AS "despesa",
  "ENTRADAITEM" AS "entradaitem",
  "CONTRATOREF" AS "contratoref",
  "QTDFATURADA" AS "qtdfaturada",
  convert_from("MESCLADO", 'LATIN1') AS "mesclado",
  convert_from("STATUS", 'LATIN1') AS "status",
  "QTDMONTAGEM" AS "qtdmontagem",
  convert_from("NUMEROLOTE", 'LATIN1') AS "numerolote",
  convert_from("UNIDADE", 'LATIN1') AS "unidade",
  "FATOR" AS "fator",
  "N_USOTIPOITEM" AS "n_usotipoitem",
  "DESCONTO" AS "desconto",
  convert_from("DESCRICAOCOMPLEMENTAR", 'LATIN1') AS "descricaocomplementar",
  convert_from("PROMOCAO", 'LATIN1') AS "promocao",
  "PRECOSEMPROMOCAO" AS "precosempromocao",
  convert_from("BAIXAESTOQUE", 'LATIN1') AS "baixaestoque",
  "ALMOXARIFADO" AS "almoxarifado",
  convert_from("ORDEMMONTAGEM", 'LATIN1') AS "ordemmontagem",
  "BASECALCICMSPROD" AS "basecalcicmsprod",
  "IPI" AS "ipi",
  "ALIQICMS" AS "aliqicms",
  convert_from("CST", 'LATIN1') AS "cst",
  "REDUCAOCST" AS "reducaocst",
  convert_from("SITUACAOECF", 'LATIN1') AS "situacaoecf",
  convert_from("CFOPNOTA", 'LATIN1') AS "cfopnota",
  "BASECALCSUBSTPROD" AS "basecalcsubstprod",
  "VALORIPIPROD" AS "valoripiprod",
  "TVA" AS "tva",
  convert_from("NUMEROITEM", 'LATIN1') AS "numeroitem",
  convert_from("REGISTRO", 'LATIN1') AS "registro",
  "VALORICMSPROD" AS "valoricmsprod",
  "VALORISENTASPROD" AS "valorisentasprod",
  "VALORICMSSUBSTPROD" AS "valoricmssubstprod",
  "PDESCONTO" AS "pdesconto",
  "QTDDEVOLVIDO" AS "qtddevolvido",
  "QTDACERTADO" AS "qtdacertado",
  "DATACONTATO" AS "datacontato",
  convert_from("CFOPCST", 'LATIN1') AS "cfopcst",
  convert_from("IDCFOPCST", 'LATIN1') AS "idcfopcst",
  CAST(convert_from("BAIXAESTOQUEFISCAL", 'LATIN1') AS char(1)) AS "baixaestoquefiscal",
  "IDTRIBFEDERAL" AS "idtribfederal",
  "QUANTIDADEVOLUME" AS "quantidadevolume",
  convert_from("CSTPISCOFINS", 'LATIN1') AS "cstpiscofins",
  "ALIQPIS" AS "aliqpis",
  "ALIQCOFINS" AS "aliqcofins",
  convert_from("CSTIPI", 'LATIN1') AS "cstipi",
  "ALIQIPI" AS "aliqipi",
  "VALORPISPROD" AS "valorpisprod",
  "VALORCOFINSPROD" AS "valorcofinsprod",
  "ULTIMOPRECOCOMPRA" AS "ultimoprecocompra",
  "V_BCII" AS "v_bcii",
  "V_DESPADUII" AS "v_despaduii",
  "V_II" AS "v_ii",
  "V_IOFII" AS "v_iofii",
  "PCOMISSAO" AS "pcomissao",
  CAST(convert_from("SITUACAO", 'LATIN1') AS char(1)) AS "situacao",
  convert_from("MD5", 'LATIN1') AS "md5",
  "ACRESCIMO" AS "acrescimo",
  "RATEIODESPESAS" AS "rateiodespesas",
  "RATEIOFRETE" AS "rateiofrete",
  "RATEIOSEGURO" AS "rateioseguro",
  CAST(convert_from("ORIGEMREPLIC", 'LATIN1') AS char(1)) AS "origemreplic",
  "PRECOCUSTOLICITACAO" AS "precocustolicitacao",
  "QTDENTRADA" AS "qtdentrada",
  "CUSTOMANUAL" AS "customanual",
  "CUBAGEMTOTALITEM" AS "cubagemtotalitem",
  "VFCPUFDEST" AS "vfcpufdest",
  "VICMSUFDEST" AS "vicmsufdest",
  "VICMSUFREMET" AS "vicmsufremet",
  "VBCUFDEST" AS "vbcufdest",
  "VBCFCPUFDEST_OPC" AS "vbcfcpufdest_opc",
  "PFCPUFDEST_OPC" AS "pfcpufdest_opc",
  "PICMSUFDEST" AS "picmsufdest",
  "PICMSINTER" AS "picmsinter",
  "PICMSINTERPART" AS "picmsinterpart",
  "VFCPUFDEST_OPC" AS "vfcpufdest_opc",
  "QBCMONO_OPC" AS "qbcmono_opc",
  "VICMSMONO_OPC" AS "vicmsmono_opc",
  "QBCMONORETEN_OPC" AS "qbcmonoreten_opc",
  "VICMSMONORETEN_OPC" AS "vicmsmonoreten_opc",
  "QBCMONORET_OPC" AS "qbcmonoret_opc",
  "VICMSMONORET_OPC" AS "vicmsmonoret_opc",
  "ADREMICMSRET" AS "adremicmsret",
  "ADREMICMS" AS "adremicms",
  "PBIO_OPC" AS "pbio_opc",
  "PREDADREM_OPC" AS "predadrem_opc",
  convert_from("ORIGCOMB_OPC", 'LATIN1') AS "origcomb_opc",
  "MOTREDADREM_OPC" AS "motredadrem_opc",
  "PDIF_OPC" AS "pdif_opc",
  "VICMSMONODIF_OPC" AS "vicmsmonodif_opc",
  convert_from("CPRODANP", 'LATIN1') AS "cprodanp",
  convert_from("CODIF", 'LATIN1') AS "codif",
  convert_from("UFCONS", 'LATIN1') AS "ufcons",
  convert_from("ENCERRANTE_OPC", 'LATIN1') AS "encerrante_opc",
  convert_from("DESCANP", 'LATIN1') AS "descanp",
  "VALIQPROD" AS "valiqprod",
  "VCIDE" AS "vcide",
  "PGLP" AS "pglp",
  "PGNN" AS "pgnn",
  "PGNI" AS "pgni",
  "VPART" AS "vpart",
  "QBCPROD" AS "qbcprod",
  "INDIMPORT" AS "indimport",
  "CUFORIG" AS "cuforig",
  "PORIG" AS "porig",
  convert_from("OBSERVACAO", 'LATIN1') AS "observacao",
  "DESONERACAO" AS "desoneracao",
  CAST(convert_from("BEMUSADO", 'LATIN1') AS char(1)) AS "bemusado",
  convert_from("CSTIBS", 'LATIN1') AS "cstibs",
  convert_from("CLASSTRIB", 'LATIN1') AS "classtrib",
  "SUBTOTALCOMPRA" AS "subtotalcompra"
FROM "fbw_9d6c6c740c584d28"."SAIDASITENS";

ALTER TABLE "erp_operacional"."saidasitens" ADD PRIMARY KEY ("empresa", "saida", "saidaitem", "pdv");

ALTER TABLE "erp_operacional"."saidasitens" ALTER COLUMN "situacao" SET NOT NULL;

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."SAIDASITENS") <> (SELECT count(*) FROM "erp_operacional"."saidasitens") THEN RAISE EXCEPTION 'Contagem divergente: SAIDASITENS'; END IF; END $$;

CREATE TABLE "erp_operacional"."tabelaspreco" AS SELECT
  "TABELAPRECO" AS "tabelapreco",
  convert_from("DESCRICAO", 'LATIN1') AS "descricao",
  "PERCENTUAL" AS "percentual",
  convert_from("DESATIVADO", 'LATIN1') AS "desativado",
  convert_from("BASEADA", 'LATIN1') AS "baseada",
  "ADD_COMISSAO" AS "add_comissao",
  CAST(convert_from("EXPORTACAO", 'LATIN1') AS char(1)) AS "exportacao",
  CAST(convert_from("ORIGEMREPLIC", 'LATIN1') AS char(1)) AS "origemreplic"
FROM "fbw_9d6c6c740c584d28"."TABELASPRECO";

ALTER TABLE "erp_operacional"."tabelaspreco" ADD PRIMARY KEY ("tabelapreco");

DO $$ BEGIN IF (SELECT count(*) FROM "fbw_9d6c6c740c584d28"."TABELASPRECO") <> (SELECT count(*) FROM "erp_operacional"."tabelaspreco") THEN RAISE EXCEPTION 'Contagem divergente: TABELASPRECO'; END IF; END $$;

COMMIT;
