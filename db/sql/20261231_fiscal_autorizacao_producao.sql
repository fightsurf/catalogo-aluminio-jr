-- NF-e 55 de produção: isolada das tentativas de homologação.
CREATE TABLE IF NOT EXISTS public.fiscal_nfe_autorizacao_producao (
  chave TEXT PRIMARY KEY CHECK (chave ~ '^25[0-9]{42}$'),
  cnpj TEXT NOT NULL CHECK (cnpj ~ '^[0-9]{14}$'),
  ambiente TEXT NOT NULL DEFAULT '1' CHECK (ambiente = '1'),
  serie INTEGER NOT NULL CHECK (serie BETWEEN 0 AND 889),
  numero INTEGER NOT NULL CHECK (numero BETWEEN 1 AND 999999999),
  pedido_id TEXT NOT NULL,
  pedido_numero TEXT NOT NULL,
  revisao TEXT NOT NULL CHECK (length(revisao)=64),
  idempotencia TEXT NOT NULL CHECK (length(idempotencia)=64),
  xml TEXT NOT NULL,
  digest TEXT NOT NULL,
  estado TEXT NOT NULL CHECK (estado IN ('preparado','descartado','enviando','incerto','rejeitado','autorizado')),
  cstat TEXT,
  cstat_lote TEXT,
  motivo TEXT,
  protocolo TEXT,
  recebido_em TEXT,
  retorno_xml TEXT,
  xml_processado TEXT,
  config_hash TEXT NOT NULL CHECK (length(config_hash)=64),
  criado_por TEXT NOT NULL,
  enviado_por TEXT,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  enviado_em TIMESTAMPTZ,
  consultado_em TIMESTAMPTZ,
  UNIQUE(cnpj,serie,numero),
  UNIQUE(cnpj,idempotencia),
  CHECK (estado <> 'autorizado' OR (protocolo IS NOT NULL AND cstat IN ('100','150')))
);
CREATE INDEX IF NOT EXISTS fiscal_nfe_aut_prod_pedido_idx ON public.fiscal_nfe_autorizacao_producao(pedido_id,pedido_numero,criado_em DESC);

CREATE UNIQUE INDEX IF NOT EXISTS fiscal_nfe_aut_prod_ativa_idx ON public.fiscal_nfe_autorizacao_producao(cnpj, pedido_numero) WHERE estado IN ('preparado','enviando','incerto','autorizado');
