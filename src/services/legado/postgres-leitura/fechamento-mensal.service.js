'use strict';

// Mantém as regras do fechamento por data de carrada na cópia PostgreSQL.
const db = require('./query');

function limparTexto(valor) {
  if (valor === undefined || valor === null) return '';
  return String(valor).trim();
}

function normalizarMes(valor) {
  const mes = Number.parseInt(valor, 10);
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) {
    throw new Error('Mês inválido. Informe um valor entre 1 e 12.');
  }
  return mes;
}

function normalizarAno(valor) {
  const ano = Number.parseInt(valor, 10);
  if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) {
    throw new Error('Ano inválido.');
  }
  return ano;
}

function criarPeriodoMes(mes, ano) {
  const mesNormalizado = normalizarMes(mes);
  const anoNormalizado = normalizarAno(ano);

  return {
    mes: mesNormalizado,
    ano: anoNormalizado,
    // Limites civis: timestamp sem fuso não pode receber um deslocamento UTC do host.
    inicio: `${anoNormalizado}-${String(mesNormalizado).padStart(2, '0')}-01`,
    fim: `${mesNormalizado === 12 ? anoNormalizado + 1 : anoNormalizado}-${String(mesNormalizado === 12 ? 1 : mesNormalizado + 1).padStart(2, '0')}-01`
  };
}

function arredondar(valor, casas = 2) {
  const numero = Number(valor || 0);
  if (!Number.isFinite(numero)) return 0;
  return Number(numero.toFixed(casas));
}

function mapCarrada(row) {
  return {
    codigo: row.codigo ?? null,
    data: row.data ?? null,
    descricao: limparTexto(row.descricao),
    quantidade_pedidos: Number(row.quantidade_pedidos || 0),
    valor_total_vendido: arredondar(row.valor_total_vendido)
  };
}

function mapItem(row) {
  const quantidade = Number(row.quantidade || 0);
  const valorTotal = Number(row.valor_total || 0);

  return {
    item: row.item ?? null,
    descricao: limparTexto(row.descricao),
    quantidade: arredondar(quantidade, 3),
    valor_total: arredondar(valorTotal),
    preco_medio: quantidade > 0 ? arredondar(valorTotal / quantidade) : 0,
    quantidade_pedidos: Number(row.quantidade_pedidos || 0)
  };
}

async function buscarResumoCarradas({ inicio, fim }) {
  const sql = `
    SELECT
      GC.CODIGO,
      GC.DATA,
      TRIM(COALESCE(GC.MOTORISTA, '')) AS DESCRICAO,
      COUNT(DISTINCT S.NUMERO) AS QUANTIDADE_PEDIDOS,
      COALESCE(SUM(S.TOTAL), 0) AS VALOR_TOTAL_VENDIDO
    FROM GEORGE_CARRADA GC
    LEFT JOIN GEORGE_CARRADA_PEDIDOS GCP
      ON GCP.CODIGO_CARRADA = GC.CODIGO
    LEFT JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA
     AND S.SAIDA = GCP.SAIDA
     AND S.PDV = GCP.PDV
     AND S.SITUACAO <> 'C'
    WHERE GC.DATA >= ?
      AND GC.DATA < ?
    GROUP BY GC.CODIGO, GC.DATA, GC.MOTORISTA
    ORDER BY GC.DATA ASC, GC.CODIGO ASC
  `;

  const rows = await db.query(sql, [inicio, fim]);
  return rows.map(mapCarrada);
}

async function buscarItensVendidos({ inicio, fim }) {
  const sql = `
    SELECT
      SI.ITEM,
      MAX(TRIM(COALESCE(SI.DESCRICAO, I.DESCRICAO, ''))) AS DESCRICAO,
      COALESCE(SUM(SI.QUANTIDADE), 0) AS QUANTIDADE,
      COALESCE(SUM(SI.SUBTOTALITEM), 0) AS VALOR_TOTAL,
      COUNT(DISTINCT S.NUMERO) AS QUANTIDADE_PEDIDOS
    FROM GEORGE_CARRADA GC
    JOIN GEORGE_CARRADA_PEDIDOS GCP
      ON GCP.CODIGO_CARRADA = GC.CODIGO
    JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA
     AND S.SAIDA = GCP.SAIDA
     AND S.PDV = GCP.PDV
     AND S.SITUACAO <> 'C'
    JOIN SAIDASITENS SI
      ON SI.SAIDA = S.SAIDA
    LEFT JOIN ITENS I
      ON I.ITEM = SI.ITEM
    WHERE GC.DATA >= ?
      AND GC.DATA < ?
    GROUP BY SI.ITEM
    ORDER BY COALESCE(SUM(SI.QUANTIDADE), 0) DESC, MAX(TRIM(COALESCE(SI.DESCRICAO, I.DESCRICAO, ''))) ASC
  `;

  const rows = await db.query(sql, [inicio, fim]);
  return rows.map(mapItem);
}

async function itensVendidosPorMes({ mes, ano }) {
  const periodo = criarPeriodoMes(mes, ano);
  const [carradas, itens] = await Promise.all([
    buscarResumoCarradas(periodo),
    buscarItensVendidos(periodo)
  ]);

  const codigosPedidos = await db.query(
    `
      SELECT COUNT(DISTINCT S.NUMERO) AS QUANTIDADE_PEDIDOS
      FROM GEORGE_CARRADA GC
      JOIN GEORGE_CARRADA_PEDIDOS GCP
        ON GCP.CODIGO_CARRADA = GC.CODIGO
      JOIN SAIDAS S
        ON S.EMPRESA = GCP.EMPRESA
       AND S.SAIDA = GCP.SAIDA
       AND S.PDV = GCP.PDV
       AND S.SITUACAO <> 'C'
      WHERE GC.DATA >= ?
        AND GC.DATA < ?
    `,
    [periodo.inicio, periodo.fim]
  );

  const quantidadeItensVendidos = itens.reduce((acc, item) => acc + Number(item.quantidade || 0), 0);
  const valorTotalItens = itens.reduce((acc, item) => acc + Number(item.valor_total || 0), 0);
  const valorTotalVendido = carradas.reduce((acc, carrada) => acc + Number(carrada.valor_total_vendido || 0), 0);

  return {
    periodo: {
      mes: periodo.mes,
      ano: periodo.ano,
      data_inicial: `${periodo.ano}-${String(periodo.mes).padStart(2, '0')}-01`,
      regra: 'Itens vendidos contados pela data da carrada.'
    },
    totais: {
      quantidade_carradas: carradas.length,
      quantidade_pedidos: Number(codigosPedidos[0]?.quantidade_pedidos || 0),
      quantidade_itens_vendidos: arredondar(quantidadeItensVendidos, 3),
      valor_total_itens: arredondar(valorTotalItens),
      valor_total_vendido: arredondar(valorTotalVendido)
    },
    carradas,
    itens
  };
}

module.exports = {
  itensVendidosPorMes
};
