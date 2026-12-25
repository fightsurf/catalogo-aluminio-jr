'use strict';
// Leitura PostgreSQL; sem fallback para a ponte da fábrica.
const db = require('./query');

const EMPRESA_PADRAO = -1;
const PDV_PADRAO = 0;
const EPSILON_TOTAL = 0.0001;
const DIAS_PEDIDOS = 30;
const DIAS_CARRADAS = 60;

function limparTexto(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function numero(valor) {
  const convertido = Number(valor ?? 0);
  return Number.isFinite(convertido) ? Number(convertido) : 0;
}

function mapPedido(row) {
  const totalPedido = numero(row.total_pedido);
  const totalPago = numero(row.total_pago);
  const codigoCarrada = row.codigo_carrada ?? null;
  const quitado = totalPago + EPSILON_TOTAL >= totalPedido;

  return {
    empresa: row.empresa ?? EMPRESA_PADRAO,
    saida: row.saida ?? null,
    pdv: row.pdv ?? PDV_PADRAO,
    numero: limparTexto(row.numero),
    data: row.data ?? null,
    cliente: {
      favorecido: row.favorecido ?? null,
      nome: limparTexto(row.cliente_nome),
      cidade: limparTexto(row.cliente_cidade),
      uf: limparTexto(row.cliente_uf)
    },
    vendedor: {
      favorecido: row.vendedor ?? null,
      nome: limparTexto(row.vendedor_nome)
    },
    valor: totalPedido,
    totalPago,
    quitado,
    carrada: codigoCarrada
      ? {
          codigo: codigoCarrada,
          data: row.carrada_data ?? null,
          descricao: limparTexto(row.carrada_descricao)
        }
      : null
  };
}

function mapCarrada(row) {
  return {
    codigo: row.codigo ?? null,
    data: row.data ?? null,
    descricao: limparTexto(row.descricao),
    qtdePedidos: numero(row.qtde_pedidos),
    valorTotalPedidos: numero(row.valor_total_pedidos),
    valorPagoPedidos: numero(row.valor_pago_pedidos)
  };
}

// Os dois grupos são disjuntos: um pagamento com chave completa nunca entra
// no grupo histórico. DISTINCT conserva a semântica EXISTS quando há mais
// de uma venda histórica compatível, sem multiplicar o mesmo pagamento.
function pagamentosPeriodoSql(dias) {
  return `WITH pedidos_periodo AS (
      SELECT S.EMPRESA, S.SAIDA, S.PDV, S.NUMERO, S.DATA,
        S.TOTAL, S.FAVORECIDO, S.VENDEDOR
      FROM SAIDAS S
      WHERE S.EMPRESA = ? AND S.PDV = ? AND S.SITUACAO <> 'C'
        AND CAST(S.DATA AS DATE) >=
          ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Fortaleza')::date - INTERVAL '${dias} days')
    ), pagamentos_diretos AS (
      SELECT S.EMPRESA, S.SAIDA, S.PDV, GVP.CODIGO, COALESCE(GVP.VALOR::text::double precision, 0) AS VALOR
      FROM pedidos_periodo S
      JOIN GEORGE_VENDAS_PGTO GVP
        ON GVP.EMPRESA = S.EMPRESA AND GVP.SAIDA = S.SAIDA AND GVP.PDV = S.PDV
    ), pagamentos_historicos AS (
      SELECT DISTINCT S.EMPRESA, S.SAIDA, S.PDV, GVP.CODIGO, COALESCE(GVP.VALOR::text::double precision, 0) AS VALOR
      FROM pedidos_periodo S
      JOIN GEORGE_VENDAS GV ON GV.NUMERO = S.NUMERO AND GV.DATA = S.DATA
        AND COALESCE(GV.FAVORECIDO, -9) = COALESCE(S.FAVORECIDO, -9)
        AND COALESCE(GV.VENDEDOR, -9) = COALESCE(S.VENDEDOR, -9)
        AND ABS(COALESCE(GV.TOTAL, 0) - COALESCE(S.TOTAL, 0)) < ?
      JOIN GEORGE_VENDAS_PGTO GVP ON GVP.COD_VENDA = GV.CODIGO
      WHERE GVP.EMPRESA IS NULL OR GVP.SAIDA IS NULL OR GVP.PDV IS NULL
    ), pagamentos_pedidos AS (
      SELECT EMPRESA, SAIDA, PDV, SUM(VALOR) AS TOTAL_PAGO
      FROM (
        SELECT EMPRESA, SAIDA, PDV, CODIGO, VALOR FROM pagamentos_diretos
        UNION ALL
        SELECT EMPRESA, SAIDA, PDV, CODIGO, VALOR FROM pagamentos_historicos
      ) pagamentos
      GROUP BY EMPRESA, SAIDA, PDV
    )`;
}

async function listarPedidosRecentes() {
  const sql = `${pagamentosPeriodoSql(DIAS_PEDIDOS)}
    SELECT
      S.EMPRESA, S.SAIDA, S.PDV, S.NUMERO, S.DATA,
      S.TOTAL AS TOTAL_PEDIDO, S.FAVORECIDO, S.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME,
      GCP.CODIGO_CARRADA, GC.DATA AS CARRADA_DATA,
      GC.MOTORISTA AS CARRADA_DESCRICAO, COALESCE(PG.TOTAL_PAGO, 0) AS TOTAL_PAGO
    FROM pedidos_periodo S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    LEFT JOIN GEORGE_CARRADA_PEDIDOS GCP
      ON GCP.EMPRESA = S.EMPRESA AND GCP.SAIDA = S.SAIDA AND GCP.PDV = S.PDV
    LEFT JOIN GEORGE_CARRADA GC ON GC.CODIGO = GCP.CODIGO_CARRADA
    LEFT JOIN pagamentos_pedidos PG
      ON PG.EMPRESA = S.EMPRESA AND PG.SAIDA = S.SAIDA AND PG.PDV = S.PDV
    ORDER BY S.DATA DESC NULLS LAST, S.SAIDA DESC NULLS LAST
  `;
  const rows = await db.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, EPSILON_TOTAL]);
  return rows.map(mapPedido);
}

async function listarCarradasRecentes() {
  const sql = `${pagamentosPeriodoSql(DIAS_CARRADAS)}
    SELECT
      GC.CODIGO, GC.DATA, GC.MOTORISTA AS DESCRICAO,
      COUNT(GCP.CODIGO) AS QTDE_PEDIDOS,
      COALESCE(SUM(COALESCE(S.TOTAL, 0)), 0) AS VALOR_TOTAL_PEDIDOS,
      COALESCE(SUM(COALESCE(PG.TOTAL_PAGO, 0)), 0) AS VALOR_PAGO_PEDIDOS
    FROM GEORGE_CARRADA GC
    LEFT JOIN GEORGE_CARRADA_PEDIDOS GCP ON GCP.CODIGO_CARRADA = GC.CODIGO
    LEFT JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA AND S.SAIDA = GCP.SAIDA AND S.PDV = GCP.PDV
    LEFT JOIN pagamentos_pedidos PG
      ON PG.EMPRESA = S.EMPRESA AND PG.SAIDA = S.SAIDA AND PG.PDV = S.PDV
    WHERE CAST(GC.DATA AS DATE) >=
      ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Fortaleza')::date - INTERVAL '${DIAS_CARRADAS} days')
    GROUP BY GC.CODIGO, GC.DATA, GC.MOTORISTA
    ORDER BY GC.DATA DESC NULLS LAST, GC.CODIGO DESC NULLS LAST
  `;
  const rows = await db.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, EPSILON_TOTAL]);
  return rows.map(mapCarrada);
}

async function obterDashboardPedidos() {
  const [pedidos, carradas] = await Promise.all([
    listarPedidosRecentes(),
    listarCarradasRecentes()
  ]);

  return {
    filtros: {
      diasPedidos: DIAS_PEDIDOS,
      diasCarradas: DIAS_CARRADAS
    },
    pedidos,
    carradas
  };
}

module.exports = {
  obterDashboardPedidos
};
