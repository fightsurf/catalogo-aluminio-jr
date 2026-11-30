-- Guarda excursão/transportadora e agência junto ao perfil reutilizável da etiqueta.
-- Perfis antigos permanecem sem logística e não alteram o destino ao serem aplicados.
-- O redespacho continua pertencendo exclusivamente ao Local de entrega do pedido.

BEGIN;

ALTER TABLE clientes_etiquetas_volumes
  ADD COLUMN IF NOT EXISTS transportadora_id BIGINT REFERENCES transportadoras(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS agencia_recebimento_codigo BIGINT REFERENCES agencias_recebimento(codigo) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS logistica_salva BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
