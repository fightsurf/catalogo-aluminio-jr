'use strict';

// Mesmos contratos do termômetro, consultados nas cópias completas do PostgreSQL.
const db = require('./query');

const EMPRESA_PADRAO = -1;
const PDV_PADRAO = 0;

function hojeFortaleza() {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Fortaleza',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());

  const mapa = Object.fromEntries(partes.map((parte) => [parte.type, parte.value]));
  return {
    ano: Number(mapa.year),
    mes: Number(mapa.month)
  };
}

function normalizarMes(valor, fallback) {
  const bruto = valor === undefined || valor === null || valor === '' ? fallback : valor;
  const mes = Number.parseInt(bruto, 10);

  if (!Number.isInteger(mes) || mes < 1 || mes > 12) {
    throw new Error('Mês inválido. Informe um valor entre 1 e 12.');
  }

  return mes;
}

function normalizarAno(valor, fallback) {
  const bruto = valor === undefined || valor === null || valor === '' ? fallback : valor;
  const ano = Number.parseInt(bruto, 10);

  if (!Number.isInteger(ano) || ano < 2000 || ano > 2100) {
    throw new Error('Ano inválido.');
  }

  return ano;
}

function normalizarItem(valor) {
  const item = Number.parseInt(valor, 10);
  if (!Number.isInteger(item) || item <= 0) {
    throw new Error('Item inválido.');
  }
  return item;
}

function normalizarQuantidadeMeses(valor, fallback = 12) {
  const bruto = valor === undefined || valor === null || valor === '' ? fallback : valor;
  const meses = Number.parseInt(bruto, 10);
  if (!Number.isInteger(meses) || meses < 1 || meses > 36) {
    throw new Error('Quantidade de meses inválida. Informe um valor entre 1 e 36.');
  }
  return meses;
}

function dataMesISO(ano, indiceMes) {
  // DATE e TIMESTAMP sem fuso da origem representam o calendário da fábrica.
  // Parâmetros textuais evitam converter a meia-noite pelo fuso do servidor.
  const data = new Date(Date.UTC(ano, indiceMes, 1));
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function criarPeriodo(mes, ano) {
  return {
    mes,
    ano,
    inicio: dataMesISO(ano, mes - 1),
    fim: dataMesISO(ano, mes)
  };
}

function arredondar(valor, casas = 2) {
  const numero = Number(valor || 0);
  if (!Number.isFinite(numero)) return 0;
  return Number(numero.toFixed(casas));
}

function limparTexto(valor) {
  if (valor === undefined || valor === null) return '';
  return String(valor).trim();
}

function mapItem(row) {
  return {
    item: Number(row.item ?? row.ITEM ?? 0),
    descricao: limparTexto(row.descricao ?? row.DESCRICAO),
    quantidade: arredondar(row.quantidade ?? row.QUANTIDADE, 3),
    valor_total: arredondar(row.valor_total ?? row.VALOR_TOTAL),
    quantidade_pedidos: Number(row.quantidade_pedidos ?? row.QUANTIDADE_PEDIDOS ?? 0)
  };
}

async function carregarVendasMensaisPorItem(filtros = {}) {
  const hoje = hojeFortaleza();
  const mes = normalizarMes(filtros.mes, hoje.mes);
  const ano = normalizarAno(filtros.ano, hoje.ano);
  const periodo = criarPeriodo(mes, ano);

  const sql = `
    SELECT
      SI.ITEM,
      MAX(TRIM(COALESCE(SI.DESCRICAO, I.DESCRICAO, ''))) AS DESCRICAO,
      COALESCE(SUM(SI.QUANTIDADE), 0) AS QUANTIDADE,
      COALESCE(SUM(SI.SUBTOTALITEM), 0) AS VALOR_TOTAL,
      COUNT(DISTINCT S.SAIDA) AS QUANTIDADE_PEDIDOS
    FROM SAIDAS S
    JOIN SAIDASITENS SI
      ON SI.SAIDA = S.SAIDA
     AND SI.EMPRESA = S.EMPRESA
     AND SI.PDV = S.PDV
    LEFT JOIN ITENS I
      ON I.ITEM = SI.ITEM
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND COALESCE(TRIM(SI.SITUACAO), '') <> 'C'
      AND S.DATA >= ?
      AND S.DATA < ?
    GROUP BY SI.ITEM
    ORDER BY COALESCE(SUM(SI.QUANTIDADE), 0) DESC, SI.ITEM ASC NULLS FIRST
  `;

  const rows = await db.query(sql, [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    periodo.inicio,
    periodo.fim
  ]);

  const itens = rows.map(mapItem);

  return {
    periodo: {
      mes,
      ano,
      data_inicial: `${ano}-${String(mes).padStart(2, '0')}-01`
    },
    regra: 'Vendas reais somadas pela data da venda (SAIDAS.DATA). A quantidade vendida vem de SAIDASITENS.QUANTIDADE. Pedidos e itens cancelados são ignorados.',
    totais: {
      itens_distintos: itens.length,
      quantidade_vendida: arredondar(
        itens.reduce((total, item) => total + Number(item.quantidade || 0), 0),
        3
      ),
      valor_total: arredondar(
        itens.reduce((total, item) => total + Number(item.valor_total || 0), 0)
      )
    },
    itens
  };
}

async function carregarHistoricoItem(filtros = {}) {
  const hoje = hojeFortaleza();
  const item = normalizarItem(filtros.item);
  const mes = normalizarMes(filtros.mes, hoje.mes);
  const ano = normalizarAno(filtros.ano, hoje.ano);
  const meses = normalizarQuantidadeMeses(filtros.meses, 12);

  const fim = dataMesISO(ano, mes);
  const inicio = dataMesISO(ano, mes - meses);

  const sql = `
    SELECT
      EXTRACT(YEAR FROM S.DATA) AS ANO,
      EXTRACT(MONTH FROM S.DATA) AS MES,
      COALESCE(SUM(SI.QUANTIDADE), 0) AS QUANTIDADE,
      COALESCE(SUM(SI.SUBTOTALITEM), 0) AS VALOR_TOTAL,
      COALESCE(MIN(SI.PRECO), 0) AS PRECO_MIN,
      COALESCE(MAX(SI.PRECO), 0) AS PRECO_MAX,
      COALESCE(
        CASE
          WHEN SUM(SI.QUANTIDADE) <> 0
            THEN SUM(SI.PRECO * SI.QUANTIDADE) / SUM(SI.QUANTIDADE)
          ELSE 0
        END,
        0
      ) AS PRECO_MEDIO,
      COUNT(DISTINCT S.SAIDA) AS QUANTIDADE_PEDIDOS
    FROM SAIDAS S
    JOIN SAIDASITENS SI
      ON SI.SAIDA = S.SAIDA
     AND SI.EMPRESA = S.EMPRESA
     AND SI.PDV = S.PDV
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND COALESCE(TRIM(SI.SITUACAO), '') <> 'C'
      AND SI.ITEM = ?
      AND S.DATA >= ?
      AND S.DATA < ?
    GROUP BY EXTRACT(YEAR FROM S.DATA), EXTRACT(MONTH FROM S.DATA)
    ORDER BY EXTRACT(YEAR FROM S.DATA), EXTRACT(MONTH FROM S.DATA)
  `;

  const rows = await db.query(sql, [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    item,
    inicio,
    fim
  ]);

  return {
    item,
    periodo: { mes, ano, meses },
    meses: rows.map((row) => ({
      ano: Number(row.ano ?? row.ANO ?? 0),
      mes: Number(row.mes ?? row.MES ?? 0),
      quantidade: arredondar(row.quantidade ?? row.QUANTIDADE, 3),
      valor_total: arredondar(row.valor_total ?? row.VALOR_TOTAL, 2),
      preco_medio: arredondar(row.preco_medio ?? row.PRECO_MEDIO, 2),
      preco_min: arredondar(row.preco_min ?? row.PRECO_MIN, 2),
      preco_max: arredondar(row.preco_max ?? row.PRECO_MAX, 2),
      quantidade_pedidos: Number(row.quantidade_pedidos ?? row.QUANTIDADE_PEDIDOS ?? 0)
    }))
  };
}


// Novo painel simplificado: os meses são definidos exclusivamente por GC.DATA
// (data da carrada), não por SAIDAS.DATA ou pela data de expedição.
async function carregarPainelCarradas(filtros = {}) {
  const hoje = hojeFortaleza();
  const mes = normalizarMes(filtros.mes, hoje.mes);
  const ano = normalizarAno(filtros.ano, hoje.ano);
  const brutos = filtros.itens;
  if (!Array.isArray(brutos) || brutos.length > 500) {
    throw new Error('Informe uma lista de até 500 códigos de itens.');
  }
  const itens = [...new Set(brutos.map(normalizarItem))];
  const periodos = [-1, 0, 1].map((offset) => {
    const data = new Date(Date.UTC(ano, mes - 1 + offset, 1));
    return {
      ano: data.getUTCFullYear(),
      mes: data.getUTCMonth() + 1
    };
  });
  if (!itens.length) return { periodos, itens: [] };

  const inicio = dataMesISO(ano, mes - 2);
  const fim = dataMesISO(ano, mes + 1);
  const marcadores = itens.map(() => '?').join(', ');
  const sql = `
    WITH ultimo_vinculo AS (
      SELECT EMPRESA, PDV, SAIDA, MAX(CODIGO) AS CODIGO
      FROM GEORGE_CARRADA_PEDIDOS
      GROUP BY EMPRESA, PDV, SAIDA
    )
    SELECT
      SI.ITEM AS ITEM,
      EXTRACT(YEAR FROM GC.DATA) AS ANO,
      EXTRACT(MONTH FROM GC.DATA) AS MES,
      COALESCE(SUM(SI.QUANTIDADE), 0) AS QUANTIDADE
    FROM GEORGE_CARRADA GC
    JOIN GEORGE_CARRADA_PEDIDOS GCP ON GCP.CODIGO_CARRADA = GC.CODIGO
    JOIN ultimo_vinculo UV ON UV.CODIGO = GCP.CODIGO
      AND UV.EMPRESA = GCP.EMPRESA AND UV.PDV = GCP.PDV AND UV.SAIDA = GCP.SAIDA
    JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA
     AND S.PDV = GCP.PDV
     AND S.SAIDA = GCP.SAIDA
    JOIN SAIDASITENS SI
      ON SI.EMPRESA = S.EMPRESA
     AND SI.PDV = S.PDV
     AND SI.SAIDA = S.SAIDA
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND COALESCE(TRIM(SI.SITUACAO), '') <> 'C'
      AND GC.DATA >= ?
      AND GC.DATA < ?
      AND SI.ITEM IN (${marcadores})
      -- ultimo_vinculo escolhe o vínculo mais recente antes do filtro de mês,
      -- inclusive quando o pedido foi movido para fora do período consultado.
    GROUP BY SI.ITEM, EXTRACT(YEAR FROM GC.DATA), EXTRACT(MONTH FROM GC.DATA)
  `;
  const rows = await db.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, inicio, fim, ...itens]);
  return {
    periodos,
    regra: 'Quantidade de SAIDASITENS.QUANTIDADE por GEORGE_CARRADA.DATA; pedidos e itens cancelados excluídos; usa o vínculo mais recente do pedido com uma carrada.',
    itens: rows.map((row) => ({
      item: Number(row.item ?? row.ITEM),
      mes: Number(row.mes ?? row.MES),
      ano: Number(row.ano ?? row.ANO),
      quantidade: arredondar(row.quantidade ?? row.QUANTIDADE, 3)
    }))
  };
}

module.exports = {
  carregarVendasMensaisPorItem,
  carregarHistoricoItem,
  carregarPainelCarradas
};
