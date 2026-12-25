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

function textoSeguro(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function normalizarPedido(row) {
  const situacao = textoSeguro(row.situacao ?? row.SITUACAO).toUpperCase();
  const cancelado = situacao === 'C' || situacao === 'CANCELADO' || situacao === 'CANCELADA';
  const total = numeroSeguro(row.total ?? row.TOTAL);
  const totalPago = numeroSeguro(row.total_pago ?? row.TOTAL_PAGO);

  return {
    empresa: row.empresa ?? row.EMPRESA ?? -1,
    saida: row.saida ?? row.SAIDA ?? null,
    pdv: row.pdv ?? row.PDV ?? 0,
    numero: textoSeguro(row.numero ?? row.NUMERO),
    situacao,
    cancelado,
    data: row.data ?? row.DATA ?? null,
    total,
    totalPago: Number(totalPago.toFixed(2)),
    saldoRestante: Number((total - totalPago).toFixed(2)),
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
  // Mantém o filtro de situação previsto pelo contrato anterior.
  // Somente a tela que informa incluirCancelados=1 recebe pedidos cancelados.
  const filtroSituacao = incluirCancelados
    ? "And s.situacao In ('N', 'C')"
    : "And s.situacao = 'N'";
  const sql = `
    WITH pedidos_consulta AS MATERIALIZED (
      SELECT s.EMPRESA, s.SAIDA, s.PDV, s.NUMERO, s.SITUACAO,
        s.DATA, s.TOTAL, s.FAVORECIDO, s.VENDEDOR
      FROM SAIDAS s
      WHERE s.FAVORECIDO = ? AND s.TIPOPADRAO = 1 ${filtroSituacao}
    ), pagamentos_diretos AS (
      SELECT s.EMPRESA, s.SAIDA, s.PDV, gvp.VALOR
      FROM pedidos_consulta s
      JOIN GEORGE_VENDAS_PGTO gvp
        ON gvp.EMPRESA = s.EMPRESA AND gvp.SAIDA = s.SAIDA AND gvp.PDV = s.PDV
    ), pagamentos_historicos AS (
      SELECT s.EMPRESA, s.SAIDA, s.PDV, gvp.VALOR
      FROM pedidos_consulta s
      JOIN GEORGE_VENDAS gv
        ON gv.NUMERO = s.NUMERO AND gv.DATA = s.DATA
       AND COALESCE(gv.FAVORECIDO, -9) = COALESCE(s.FAVORECIDO, -9)
       AND COALESCE(gv.VENDEDOR, -9) = COALESCE(s.VENDEDOR, -9)
       AND ABS(COALESCE(gv.TOTAL, 0) - COALESCE(s.TOTAL, 0)) < 0.0001
      JOIN GEORGE_VENDAS_PGTO gvp ON gvp.COD_VENDA = gv.CODIGO
      WHERE gvp.EMPRESA IS NULL OR gvp.SAIDA IS NULL OR gvp.PDV IS NULL
    ), pagamentos_somados AS (
      SELECT EMPRESA, SAIDA, PDV,
        SUM(COALESCE(VALOR::text::double precision, 0)) AS TOTAL_PAGO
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
      Coalesce(pg.TOTAL_PAGO, 0) As Total_Pago
    From pedidos_consulta s
    Left Join Favorecidos fc On s.Favorecido = fc.Favorecido
    Left Join Favorecidos f On s.Vendedor = f.Favorecido
    Left Join ultima_carrada gcp On gcp.NUMERO = s.NUMERO
    Left Join George_Carrada gc On gc.codigo = gcp.codigo_carrada
    Left Join pagamentos_somados pg
      On pg.EMPRESA = s.EMPRESA And pg.SAIDA = s.SAIDA And pg.PDV = s.PDV
    Order By gc.Data Desc NULLS LAST, s.Data Desc NULLS LAST, s.Saida Desc NULLS LAST
  `;

  const rows = await database.query(sql, [favorecido]);
  return Array.isArray(rows) ? rows.map(normalizarPedido) : [];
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
