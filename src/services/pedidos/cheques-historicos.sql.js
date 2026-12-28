'use strict';

// A recepção do Firebird permanece imutável. Só o saldo operacional
// pode mudar. A identidade e o valor de um cheque histórico precisam
// continuar conferindo com a cópia validada.
// O overlay só estorna escolhas físicas se o grupo inteiro conferir com
// a origem: identidade, quantidade, valor e as marcas de estorno de todos
// os itens. Falta/divergência de qualquer item mantém o grupo bloqueado.
const itemHistoricoEstornado=(ce,ei)=>`(
 ${ei}.codigo=${ce}."CODIGO" AND ${ei}.carrada_pedidos_pgto_cod=${ce}."CARRADA_PEDIDOS_PGTO_COD"
 AND ${ei}.cheque_encaminha_cod=${ce}."CHEQUE_ENCAMINHA_COD"
 AND ${ei}.estornado_em IS NOT NULL AND ${ei}.snapshot @> '{"origemHistorica":true}'::jsonb
)`;

const grupoHistoricoEstornado=(eg,schema)=>`(
 ${eg}.estornado_em IS NOT NULL AND ${eg}.estorno_requisicao_id IS NOT NULL
 AND ${eg}.recibo @> '{"origemHistorica":true}'::jsonb AND ${eg}.recibo->'codigo'=to_jsonb(${eg}.codigo)
 AND EXISTS(SELECT 1 FROM "${schema}"."GEORGE_CHEQUES_ESCOLHA" ce WHERE ce."CHEQUE_ENCAMINHA_COD"=${eg}.codigo)
 AND ${eg}.recibo->'quantidade'=to_jsonb((SELECT count(*) FROM "${schema}"."GEORGE_CHEQUES_ESCOLHA" ce WHERE ce."CHEQUE_ENCAMINHA_COD"=${eg}.codigo))
 AND ${eg}.recibo->'quantidade'=to_jsonb((SELECT count(*) FROM erp_operacional.cheques_encaminhamentos_itens_v2 ei WHERE ei.cheque_encaminha_cod=${eg}.codigo))
 AND ${eg}.recibo->'valorTotal'=to_jsonb((SELECT sum(ei.valor) FROM erp_operacional.cheques_encaminhamentos_itens_v2 ei WHERE ei.cheque_encaminha_cod=${eg}.codigo))
 AND NOT EXISTS(SELECT 1 FROM "${schema}"."GEORGE_CHEQUES_ESCOLHA" ce WHERE ce."CHEQUE_ENCAMINHA_COD"=${eg}.codigo
  AND NOT EXISTS(SELECT 1 FROM erp_operacional.cheques_encaminhamentos_itens_v2 ei WHERE ${itemHistoricoEstornado('ce','ei')}))
)`;

const cabecalhoHistoricoEstornado=(g,schema)=>`EXISTS(SELECT 1 FROM erp_operacional.cheques_encaminhamentos_v2 eg
 WHERE eg.codigo=${g}."CODIGO" AND ${grupoHistoricoEstornado('eg',schema)})`;

const escolhaHistoricaEstornada=(ce,schema)=>`EXISTS(
 SELECT 1 FROM erp_operacional.cheques_encaminhamentos_v2 eg
 WHERE eg.codigo=${ce}."CHEQUE_ENCAMINHA_COD" AND ${grupoHistoricoEstornado('eg',schema)})`;

const semEncaminhamentoOriginal=(p,schema)=>`NOT EXISTS(
 SELECT 1 FROM "${schema}"."GEORGE_CHEQUES_ESCOLHA" ce WHERE ce."CARRADA_PEDIDOS_PGTO_COD"=${p}.codigo
 AND NOT ${escolhaHistoricaEstornada('ce',schema)})`;

const origemConfere=(p,o,schema)=>`(
 ${o}."CODIGO" IS NOT NULL AND ${o}."COD_VENDA" IS NOT NULL
 AND ${p}.classificacao IN ('direto','via_venda','financeiro_cliente')
 AND ${p}.cliente_id>0 AND EXISTS(SELECT 1 FROM "${schema}"."GEORGE_VENDAS" vh WHERE vh."CODIGO"=${o}."COD_VENDA" AND vh."FAVORECIDO"=${p}.cliente_id)
 AND trim(convert_from(${o}."CONDICAO",'LATIN1'))='C'
 AND ${o}."DATA_PGTO" IS NULL
 AND ${p}.valor>0 AND ${p}.valor=round(${o}."VALOR"::double precision::numeric,2)
)`;

// Só após estorno operacional comprovado o cheque originalmente marcado como
// encaminhado (C) volta a ser elegível. A cópia histórica segue imutável.
const origemValida=(p,o,schema)=>`(
 ${origemConfere(p,o,schema)}
 AND (trim(convert_from(${o}."PAGO",'LATIN1'))='N'
  OR (trim(convert_from(${o}."PAGO",'LATIN1'))='C'
   AND EXISTS(SELECT 1 FROM "${schema}"."GEORGE_CHEQUES_ESCOLHA" ce
    WHERE ce."CARRADA_PEDIDOS_PGTO_COD"=${p}.codigo AND ${escolhaHistoricaEstornada('ce',schema)})
   AND ${semEncaminhamentoOriginal(p,schema)}
  ))
)`;

// Na exclusão inicial, exija que a origem efetivamente estava encaminhada.
const origemValidaParaEstorno=(p,o,schema)=>`(
 ${origemConfere(p,o,schema)} AND trim(convert_from(${o}."PAGO",'LATIN1'))='C'
)`;

// Crédito recebido no legado tem lançamento financeiro migrado, e não
// recibo de inclusão V2. Só o encaminhamento/liquidação/estorno pode utilizá-lo
// se a identidade do cheque e o lançamento único continuarem íntegros.
const creditoHistoricoValido=(p,o,schema)=>`(
 ${p}.classificacao='financeiro_cliente' AND ${p}.numero_pedido IS NULL
 AND ${o}."EMPRESA" IS NULL AND ${o}."SAIDA" IS NULL AND ${o}."PDV" IS NULL
 AND EXISTS(SELECT 1 FROM "${schema}"."GEORGE_VENDAS" vh WHERE vh."CODIGO"=${o}."COD_VENDA"
  AND vh."FAVORECIDO"=${p}.cliente_id AND trim(convert_from(vh."NUMERO",'LATIN1'))='C'||${p}.cliente_id::text)
 AND (SELECT count(*) FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=${p}.codigo::text)=1
 AND EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=${p}.codigo::text
  AND l.tipo='PAGAMENTO_CLIENTE' AND l.cancelado_em IS NULL AND l.favorecido=${p}.cliente_id
  AND l.valor_credito=${p}.valor AND l.valor_debito=0 AND l.data_lancamento IS NOT NULL
  AND l.numero_pedido IS NULL AND l.origem_empresa IS NULL AND l.origem_saida IS NULL AND l.origem_pdv IS NULL)
 AND NOT EXISTS(SELECT 1 FROM erp_operacional.pagamentos_v2_operacoes op WHERE op.codigo=${p}.codigo AND op.acao='credito_cliente_incluir')
)`;

// Não vincule automaticamente cheques históricos com dependências
// financeiras anteriores, incluindo créditos de pedidos associados
// pela identidade histórica da venda. Um vínculo criado por ESTE
// encaminhamento pode ser desfeito/liquidado com o recibo conferido.
const semDependenciasFinanceiras=(p,o,schema,prestacaoParam=null)=>`(
 NOT EXISTS(SELECT 1 FROM public.prestacao_pagamentos pp WHERE pp.origem_pagamento_codigo=${p}.codigo)
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamento_origens pp WHERE pp.origem_pagamento_codigo=${p}.codigo${prestacaoParam==null?'':` AND ($${prestacaoParam}::integer IS NULL OR pp.prestacao_pagamento_id<>$${prestacaoParam})`})
 AND (
  ${creditoHistoricoValido(p,o,schema)}
  OR (${p}.classificacao IS DISTINCT FROM 'financeiro_cliente' AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=${p}.codigo::text))
 )
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.tipo='BAIXA_PARA_CREDITO' AND l.cancelado_em IS NULL AND EXISTS(
  SELECT 1 FROM erp_operacional.mapa_numero_pedido m
  WHERE m.empresa_origem=l.origem_empresa AND m.saida_origem=l.origem_saida AND m.pdv_origem=l.origem_pdv
  AND (m.numero_pedido=${p}.numero_pedido OR EXISTS(
   SELECT 1 FROM "${schema}"."GEORGE_VENDAS" vh WHERE vh."CODIGO"=${o}."COD_VENDA"
   AND trim(convert_from(vh."NUMERO",'LATIN1'))=trim(m.numero_original)
  ))
 ))
)`;

const semDependencias=(p,o,schema,prestacaoParam=null)=>`(
 ${semEncaminhamentoOriginal(p,schema)} AND ${semDependenciasFinanceiras(p,o,schema,prestacaoParam)}
)`;

module.exports={origemValida,origemValidaParaEstorno,semDependencias,semDependenciasFinanceiras,creditoHistoricoValido,grupoHistoricoEstornado,cabecalhoHistoricoEstornado,escolhaHistoricaEstornada,semEncaminhamentoOriginal};
