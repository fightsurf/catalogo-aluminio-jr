'use strict';

// A recepção do Firebird permanece imutável. Só o saldo operacional
// pode mudar. A identidade e o valor de um cheque histórico precisam
// continuar conferindo com a cópia validada.
const origemValida=(p,o,schema)=>`(
 ${o}."CODIGO" IS NOT NULL AND ${o}."COD_VENDA" IS NOT NULL
 AND ${p}.cliente_id>0 AND EXISTS(SELECT 1 FROM "${schema}"."GEORGE_VENDAS" vh WHERE vh."CODIGO"=${o}."COD_VENDA" AND vh."FAVORECIDO"=${p}.cliente_id)
 AND trim(convert_from(${o}."CONDICAO",'LATIN1'))='C'
 AND trim(convert_from(${o}."PAGO",'LATIN1'))='N'
 AND ${o}."DATA_PGTO" IS NULL
 AND ${p}.valor>0 AND ${p}.valor=round(${o}."VALOR"::double precision::numeric,2)
)`;

// Não vincule automaticamente cheques históricos com dependências
// financeiras anteriores, incluindo créditos de pedidos associados
// pela identidade histórica da venda. Um vínculo criado por ESTE
// encaminhamento pode ser desfeito/liquidado com o recibo conferido.
const semDependencias=(p,o,schema,prestacaoParam=null)=>`(
 NOT EXISTS(SELECT 1 FROM "${schema}"."GEORGE_CHEQUES_ESCOLHA" ce WHERE ce."CARRADA_PEDIDOS_PGTO_COD"=${p}.codigo)
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamentos pp WHERE pp.origem_pagamento_codigo=${p}.codigo)
 AND NOT EXISTS(SELECT 1 FROM public.prestacao_pagamento_origens pp WHERE pp.origem_pagamento_codigo=${p}.codigo${prestacaoParam==null?'':` AND ($${prestacaoParam}::integer IS NULL OR pp.prestacao_pagamento_id<>$${prestacaoParam})`})
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.origem_tipo='GEORGE_VENDAS_PGTO' AND l.origem_id::text=${p}.codigo::text)
 AND NOT EXISTS(SELECT 1 FROM public.cliente_credito_lancamentos l WHERE l.tipo='BAIXA_PARA_CREDITO' AND l.cancelado_em IS NULL AND EXISTS(
  SELECT 1 FROM erp_operacional.mapa_numero_pedido m
  WHERE m.empresa_origem=l.origem_empresa AND m.saida_origem=l.origem_saida AND m.pdv_origem=l.origem_pdv
  AND (m.numero_pedido=${p}.numero_pedido OR EXISTS(
   SELECT 1 FROM "${schema}"."GEORGE_VENDAS" vh WHERE vh."CODIGO"=${o}."COD_VENDA"
   AND trim(convert_from(vh."NUMERO",'LATIN1'))=trim(m.numero_original)
  ))
 ))
)`;

module.exports={origemValida,semDependencias};
