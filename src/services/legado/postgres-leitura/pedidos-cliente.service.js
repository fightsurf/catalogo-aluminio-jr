'use strict';

// Consultas do contrato legado executadas exclusivamente no PostgreSQL.
const database = require('./query');

async function buscarClientePorFavorecido(favorecido) {
  const sql = `
    Select
      f.Favorecido,
      f.Nome
    From Favorecidos f
    Where f.Favorecido = ?
  `;

  return database.query(sql, [favorecido]);
}

function numeroSeguro(valor) {
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : 0;
}

// Valores financeiros ausentes nunca equivalem a zero. O contrato mantém
// a diferença entre saldo conhecido e uma consulta que exige revisão.
function valorFinanceiro(valor) {
  if (typeof valor !== 'number' &&
      (typeof valor !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(valor.trim()))) return null;
  const numero = Number(valor);
  const centavos = Math.round(numero * 100);
  return Number.isFinite(numero) && Number.isSafeInteger(centavos) ? centavos / 100 : null;
}

function textoSeguro(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function normalizarPedido(row) {
  const situacao = textoSeguro(row.situacao ?? row.SITUACAO).toUpperCase();
  const cancelado = situacao === 'C' || situacao === 'CANCELADO' || situacao === 'CANCELADA';
  const total = valorFinanceiro(row.total === undefined ? row.TOTAL : row.total);
  const totalPago = valorFinanceiro(row.total_pago === undefined ? row.TOTAL_PAGO : row.total_pago);
  const saldoRestante = total === null || totalPago === null ? null : valorFinanceiro(total - totalPago);
  const saldoConfirmado = saldoRestante !== null;

  return {
    empresa: row.empresa ?? row.EMPRESA ?? -1,
    saida: row.saida ?? row.SAIDA ?? null,
    pdv: row.pdv ?? row.PDV ?? 0,
    numero: textoSeguro(row.numero ?? row.NUMERO),
    situacao,
    cancelado,
    data: row.data ?? row.DATA ?? null,
    total,
    totalPago,
    saldoRestante,
    saldoConfirmado,
    resumoFinanceiroDisponivel: saldoConfirmado,
    favorecido: row.favorecido ?? row.FAVORECIDO ?? null,
    clienteNome: textoSeguro(row.cliente_nome ?? row.CLIENTE_NOME),
    clienteTelefone1: textoSeguro(row.cliente_telefone1 ?? row.CLIENTE_TELEFONE1),
    clienteTelefonePrincipal: textoSeguro(row.cliente_telefone_principal ?? row.CLIENTE_TELEFONE_PRINCIPAL),
    carradaCodigo: row.carrada_codigo ?? row.CARRADA_CODIGO ?? null,
    carradaData: row.carrada_data ?? row.CARRADA_DATA ?? null,
    carradaDescricao: textoSeguro(row.carrada_descricao ?? row.CARRADA_DESCRICAO),
    VendedorNome: textoSeguro(row.vendedornome ?? row.VENDEDORNOME ?? row.VendedorNome)
  };
}

async function listarPedidosPorCliente(favorecido, { incluirCancelados = false } = {}) {
  const v2 = database.projecaoV2Ativa?.() === true;
  // Mantém o filtro de situação previsto pelo contrato anterior.
  // Somente a tela que informa incluirCancelados=1 recebe pedidos cancelados.
  const filtroSituacao = incluirCancelados
    ? "And s.situacao In ('N', 'C')"
    : "And s.situacao = 'N'";
  // Resolva a chave completa uma vez. Juntar só por empresa e PDV antes
  // de resolver a saída multiplicava quase todos os pagamentos por pedido.
  const sql = `
    WITH pedidos_cliente AS MATERIALIZED (
      SELECT s.EMPRESA, s.SAIDA, s.PDV, s.NUMERO, s.SITUACAO,
        s.DATA, s.TOTAL, s.FAVORECIDO, s.VENDEDOR, s.TIPOPADRAO
      FROM SAIDAS s
      WHERE s.FAVORECIDO = ?
    ), pedidos_consulta AS MATERIALIZED (
      SELECT s.* FROM pedidos_cliente s
      WHERE s.TIPOPADRAO = 1 ${filtroSituacao}
    ), origens_pagamentos AS MATERIALIZED (
      SELECT CODIGO, EMPRESA, SAIDA, PDV FROM GEORGE_VENDAS_PGTO
    ), pagamentos_diretos AS (
      SELECT s.EMPRESA, s.SAIDA, s.PDV,
        ${v2 ? "CASE WHEN COALESCE(to_jsonb(gvp)->>'classificacao_v2', '') NOT IN ('direto','via_venda') THEN NULL ELSE gvp.VALOR END" : 'gvp.VALOR'} AS VALOR
      FROM pedidos_consulta s
      JOIN origens_pagamentos op
        ON op.EMPRESA = s.EMPRESA AND op.SAIDA = s.SAIDA AND op.PDV = s.PDV
      JOIN GEORGE_VENDAS_PGTO gvp ON gvp.CODIGO = op.CODIGO
    ), candidatos_historicos AS (
      SELECT s.EMPRESA, s.SAIDA, s.PDV, gv.CODIGO,
        COUNT(*) OVER (PARTITION BY gv.CODIGO) AS QUANTIDADE_CANDIDATOS
      FROM pedidos_cliente s
      JOIN GEORGE_VENDAS gv
        ON gv.NUMERO = s.NUMERO AND gv.DATA = s.DATA
       AND COALESCE(gv.FAVORECIDO, -9) = COALESCE(s.FAVORECIDO, -9)
       AND COALESCE(gv.VENDEDOR, -9) = COALESCE(s.VENDEDOR, -9)
       AND ABS(COALESCE(gv.TOTAL, 0) - COALESCE(s.TOTAL, 0)) < 0.0001
    ), pagamentos_historicos AS (
      SELECT s.EMPRESA, s.SAIDA, s.PDV,
        CASE WHEN c.QUANTIDADE_CANDIDATOS = 1
          ${v2 ? "AND COALESCE(to_jsonb(gvp)->>'classificacao_v2', '') IN ('direto','via_venda')" : ''}
          THEN gvp.VALOR ELSE NULL END AS VALOR
      FROM pedidos_consulta s
      JOIN candidatos_historicos c
        ON c.EMPRESA = s.EMPRESA AND c.SAIDA = s.SAIDA AND c.PDV = s.PDV
      JOIN GEORGE_VENDAS_PGTO gvp ON gvp.COD_VENDA = c.CODIGO
      WHERE gvp.EMPRESA IS NULL OR gvp.SAIDA IS NULL OR gvp.PDV IS NULL
    ), pagamentos_somados AS (
      SELECT EMPRESA, SAIDA, PDV,
        COUNT(*) AS QUANTIDADE_PAGAMENTOS,
        CASE WHEN COUNT(*) FILTER (WHERE VALOR IS NULL OR VALOR::text IN ('NaN','Infinity','-Infinity')) > 0 THEN NULL
          ELSE SUM(VALOR::text::double precision) END AS TOTAL_PAGO
      FROM (
        SELECT * FROM pagamentos_diretos
        UNION ALL
        SELECT * FROM pagamentos_historicos
      ) pagamentos
      GROUP BY EMPRESA, SAIDA, PDV
    ), ultima_carrada AS (
      SELECT DISTINCT ON (NUMERO) NUMERO, CODIGO_CARRADA
      FROM GEORGE_CARRADA_PEDIDOS
      ORDER BY NUMERO NULLS FIRST, CODIGO DESC NULLS LAST
    )
    Select
      s.empresa,
      s.saida,
      s.pdv,
      s.numero,
      s.situacao As Situacao,
      s.data,
      s.total,
      s.favorecido,
      Trim(Coalesce(fc.nome, '')) As Cliente_Nome,
      Trim(Coalesce(fc.fone1, '')) As Cliente_Telefone1,
      Trim(Coalesce(fc.fone1, '')) As Cliente_Telefone_Principal,
      gc.codigo As Carrada_Codigo,
      gc.data As Carrada_Data,
      Trim(Coalesce(gc.motorista, '')) As Carrada_Descricao,
      f.nome As VendedorNome,
      ${v2 ? 'NULL::numeric' : 'CASE WHEN pg.QUANTIDADE_PAGAMENTOS IS NULL THEN 0 ELSE pg.TOTAL_PAGO END'} As Total_Pago,
      (pg.QUANTIDADE_PAGAMENTOS IS NOT NULL AND pg.TOTAL_PAGO IS NULL) AS PAGAMENTO_HISTORICO_EM_REVISAO
    From pedidos_consulta s
    Left Join Favorecidos fc On s.Favorecido = fc.Favorecido
    Left Join Favorecidos f On s.Vendedor = f.Favorecido
    Left Join ultima_carrada gcp On gcp.NUMERO = s.NUMERO
    Left Join George_Carrada gc On gc.codigo = gcp.codigo_carrada
    Left Join pagamentos_somados pg
      On pg.EMPRESA = s.EMPRESA And pg.SAIDA = s.SAIDA And pg.PDV = s.PDV
    Order By gc.Data Desc NULLS LAST, s.Data Desc NULLS LAST, s.Saida Desc NULLS LAST
  `;

  const rows = await database.query(sql, [favorecido], {
    porFavorecidoPedido: true, leituraCompacta: true
  });
  const pedidos = Array.isArray(rows) ? rows.map(normalizarPedido) : [];
  if (!v2) return pedidos;
  const conferidos = await require('./pedidos-cliente-financeiro-v2.service').conferir(pedidos);
  // O vínculo antigo serve somente para sinalizar pendência, inclusive quando
  // um pagamento em revisão ainda não recebeu numero_pedido operacional.
  return conferidos.map((pedido, indice) => rows[indice].pagamento_historico_em_revisao === true
    ? { ...pedido, totalPago: null, saldoRestante: null, saldoConfirmado: false,
      resumoFinanceiroDisponivel: false, motivoRevisaoFinanceiro: 'VINCULO_HISTORICO_EM_REVISAO' }
    : pedido);
}

function arredondarQuantidade(valor) {
  const numero = numeroSeguro(valor);
  return Number(numero.toFixed(3));
}

function normalizarItemPerfilCompras(row) {
  const item = Number(row.item ?? row.ITEM ?? 0);
  const descricao = textoSeguro(row.descricao ?? row.DESCRICAO) || `Item ${item || '-'}`;

  return {
    item,
    descricao,
    quantidade: arredondarQuantidade(row.quantidade ?? row.QUANTIDADE),
    pedidos: Number(row.pedidos ?? row.PEDIDOS ?? 0),
    ultimaCompra: row.ultima_compra ?? row.ULTIMA_COMPRA ?? null
  };
}

async function buscarPerfilComprasCliente(favorecido) {
  const sqlItens = `
    SELECT
      SI.ITEM,
      MAX(TRIM(COALESCE(NULLIF(TRIM(SI.DESCRICAO), ''), I.DESCRICAO, ''))) AS DESCRICAO,
      COALESCE(SUM(SI.QUANTIDADE), 0) AS QUANTIDADE,
      COUNT(DISTINCT S.SAIDA) AS PEDIDOS,
      MAX(S.DATA) AS ULTIMA_COMPRA
    FROM SAIDAS S
    JOIN SAIDASITENS SI
      ON SI.SAIDA = S.SAIDA
     AND SI.EMPRESA = S.EMPRESA
     AND SI.PDV = S.PDV
    LEFT JOIN ITENS I
      ON I.ITEM = SI.ITEM
    WHERE S.FAVORECIDO = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND COALESCE(TRIM(SI.SITUACAO), '') <> 'C'
    GROUP BY SI.ITEM
    HAVING COALESCE(SUM(SI.QUANTIDADE), 0) > 0
    ORDER BY COALESCE(SUM(SI.QUANTIDADE), 0) DESC NULLS LAST, SI.ITEM NULLS FIRST
  `;

  const sqlTotais = `
    SELECT COUNT(*) AS TOTAL_PEDIDOS
    FROM SAIDAS S
    WHERE S.FAVORECIDO = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
  `;

  const [clienteRows, itemRows, totalRows] = await Promise.all([
    buscarClientePorFavorecido(favorecido),
    database.query(sqlItens, [favorecido]),
    database.query(sqlTotais, [favorecido])
  ]);

  const itens = Array.isArray(itemRows)
    ? itemRows.map(normalizarItemPerfilCompras).filter((item) => item.quantidade > 0)
    : [];

  const totalUnidades = arredondarQuantidade(
    itens.reduce((soma, item) => soma + numeroSeguro(item.quantidade), 0)
  );

  const topItens = itens.slice(0, 5).map((item) => ({
    ...item,
    percentual: totalUnidades > 0
      ? Number(((item.quantidade / totalUnidades) * 100).toFixed(2))
      : 0
  }));

  const outrosItens = itens.slice(5);
  const quantidadeOutros = arredondarQuantidade(
    outrosItens.reduce((soma, item) => soma + numeroSeguro(item.quantidade), 0)
  );

  const grafico = [...topItens];
  if (quantidadeOutros > 0) {
    grafico.push({
      item: null,
      descricao: 'Outros',
      quantidade: quantidadeOutros,
      pedidos: null,
      ultimaCompra: null,
      percentual: totalUnidades > 0
        ? Number(((quantidadeOutros / totalUnidades) * 100).toFixed(2))
        : 0
    });
  }

  const clienteRow = Array.isArray(clienteRows) && clienteRows.length ? clienteRows[0] : null;
  const totalPedidosRow = Array.isArray(totalRows) && totalRows.length ? totalRows[0] : null;

  return {
    cliente: {
      favorecido: Number(clienteRow?.favorecido ?? clienteRow?.FAVORECIDO ?? favorecido),
      nome: textoSeguro(clienteRow?.nome ?? clienteRow?.NOME)
    },
    totalPedidos: Number(totalPedidosRow?.total_pedidos ?? totalPedidosRow?.TOTAL_PEDIDOS ?? 0),
    totalUnidades,
    totalItensDistintos: itens.length,
    itemMaisComprado: topItens[0] || null,
    itens: topItens,
    grafico
  };
}

module.exports = {
  buscarClientePorFavorecido,
  listarPedidosPorCliente,
  buscarPerfilComprasCliente
};
