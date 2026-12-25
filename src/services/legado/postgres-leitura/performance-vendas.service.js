'use strict';
// Leitura PostgreSQL; sem fallback para a ponte da fábrica.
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
    mes: Number(mapa.month),
    dia: Number(mapa.day)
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

function pad2(valor) {
  return String(valor).padStart(2, '0');
}

function formatarISODate(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatarDataISO(valor) {
  if (!valor) return null;

  if (valor instanceof Date) {
    return formatarISODate(valor);
  }

  const texto = String(valor).trim();
  const iso = texto.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const br = texto.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (br) return `${br[3]}-${br[2]}-${br[1]}`;

  const date = new Date(texto);
  if (!Number.isNaN(date.getTime())) {
    return formatarISODate(date);
  }

  return null;
}


function limparTexto(valor) {
  if (valor === undefined || valor === null) return '';
  return String(valor).trim();
}

function formatarDataConsulta(valor) {
  const texto = limparTexto(valor);
  if (!texto) throw new Error('Informe a data para busca.');
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(texto)
    ? texto
    : /^\d{2}\/\d{2}\/\d{4}$/.test(texto)
      ? texto.split('/').reverse().join('-') : null;
  const data = iso && new Date(`${iso}T00:00:00Z`);
  if (!data || !Number.isFinite(+data) || data.toISOString().slice(0, 10) !== iso) {
    throw new Error('Data para busca inválida.');
  }
  return iso;
}

function mapPedidoDia(row) {
  return {
    empresa: Number(row.empresa ?? row.EMPRESA ?? EMPRESA_PADRAO),
    saida: Number(row.saida ?? row.SAIDA ?? 0),
    pdv: Number(row.pdv ?? row.PDV ?? PDV_PADRAO),
    numero: limparTexto(row.numero ?? row.NUMERO),
    data: formatarDataISO(row.data ?? row.DATA),
    total: arredondar(row.total ?? row.TOTAL),
    favorecido: Number(row.favorecido ?? row.FAVORECIDO ?? 0),
    vendedor: Number(row.vendedor ?? row.VENDEDOR ?? 0),
    cliente_nome: limparTexto(row.cliente_nome ?? row.CLIENTE_NOME),
    cliente_cidade: limparTexto(row.cliente_cidade ?? row.CLIENTE_CIDADE),
    cliente_uf: limparTexto(row.cliente_uf ?? row.CLIENTE_UF),
    cliente_telefone: limparTexto(row.cliente_telefone ?? row.CLIENTE_TELEFONE),
    vendedor_nome: limparTexto(row.vendedor_nome ?? row.VENDEDOR_NOME)
  };
}

async function listarPedidosDoDia(filtros = {}) {
  const dataConsulta = formatarDataConsulta(filtros.data);

  const sql = `
    SELECT
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.FAVORECIDO,
      S.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND CAST(S.DATA AS DATE) = CAST(? AS DATE)
    ORDER BY S.NUMERO ASC NULLS FIRST
  `;

  const rows = await db.query(sql, [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    dataConsulta
  ]);

  const pedidos = rows.map(mapPedidoDia);
  const total = pedidos.reduce((acc, pedido) => acc + Number(pedido.total || 0), 0);

  return {
    data: formatarDataISO(filtros.data),
    total: arredondar(total),
    quantidade_pedidos: pedidos.length,
    pedidos
  };
}

function nomeMes(mes) {
  const nomes = [
    'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
  ];
  return nomes[mes - 1];
}

function criarPeriodo(mes, ano) {
  const inicio = new Date(ano, mes - 1, 1, 0, 0, 0, 0);
  const fim = new Date(ano, mes, 1, 0, 0, 0, 0);
  const diasNoMes = new Date(ano, mes, 0).getDate();

  return {
    mes,
    ano,
    inicio,
    fim,
    diasNoMes,
    data_inicial: `${ano}-${pad2(mes)}-01`,
    data_final: `${ano}-${pad2(mes)}-${pad2(diasNoMes)}`,
    descricao: `${nomeMes(mes)} de ${ano}`
  };
}

function periodoAnterior(periodo) {
  const mes = periodo.mes === 1 ? 12 : periodo.mes - 1;
  const ano = periodo.mes === 1 ? periodo.ano - 1 : periodo.ano;
  return criarPeriodo(mes, ano);
}

function arredondar(valor, casas = 2) {
  const numero = Number(valor || 0);
  if (!Number.isFinite(numero)) return 0;
  return Number(numero.toFixed(casas));
}

async function consultarVendasPorDia(periodo) {
  const sql = `
    SELECT
      CAST(S.DATA AS DATE) AS DATA_VENDA,
      COUNT(DISTINCT S.SAIDA) AS QUANTIDADE_PEDIDOS,
      COALESCE(SUM(S.TOTAL), 0) AS VALOR_TOTAL
    FROM SAIDAS S
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND S.DATA >= ?
      AND S.DATA < ?
    GROUP BY CAST(S.DATA AS DATE)
    ORDER BY CAST(S.DATA AS DATE) ASC NULLS FIRST
  `;

  const rows = await db.query(sql, [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    periodo.inicio,
    periodo.fim
  ]);

  return rows;
}

function montarSerie(periodo, rows, dataHoje = null) {
  const valoresPorData = new Map();

  rows.forEach((row) => {
    const data = formatarDataISO(row.data_venda ?? row.DATA_VENDA);
    if (!data) return;

    valoresPorData.set(data, {
      valor: arredondar(row.valor_total ?? row.VALOR_TOTAL),
      quantidade_pedidos: Number(row.quantidade_pedidos ?? row.QUANTIDADE_PEDIDOS ?? 0)
    });
  });

  const dias = [];

  for (let dia = 1; dia <= periodo.diasNoMes; dia += 1) {
    const data = `${periodo.ano}-${pad2(periodo.mes)}-${pad2(dia)}`;
    const existente = valoresPorData.get(data) || { valor: 0, quantidade_pedidos: 0 };

    dias.push({
      dia,
      data,
      rotulo: `${pad2(dia)}/${pad2(periodo.mes)}`,
      valor: arredondar(existente.valor),
      quantidade_pedidos: Number(existente.quantidade_pedidos || 0)
    });
  }

  const total = dias.reduce((acc, item) => acc + Number(item.valor || 0), 0);
  const quantidadePedidos = dias.reduce((acc, item) => acc + Number(item.quantidade_pedidos || 0), 0);
  const diasComVenda = dias.filter((item) => Number(item.valor || 0) > 0).length;
  const melhorDia = dias.reduce((melhor, item) => {
    if (!melhor || Number(item.valor || 0) > Number(melhor.valor || 0)) return item;
    return melhor;
  }, null);
  const itemHoje = dataHoje
    ? dias.find((item) => item.data === dataHoje)
    : null;
  const totalVendidoHoje = Number(itemHoje?.valor || 0);
  const totalVendidoAteHoje = itemHoje
    ? dias
      .filter((item) => item.dia <= itemHoje.dia)
      .reduce((acc, item) => acc + Number(item.valor || 0), 0)
    : 0;
  const mediaVendaDiaAteHoje = itemHoje && itemHoje.dia > 0
    ? arredondar(totalVendidoAteHoje / itemHoje.dia)
    : 0;

  return {
    mes: periodo.mes,
    ano: periodo.ano,
    descricao: periodo.descricao,
    data_inicial: periodo.data_inicial,
    data_final: periodo.data_final,
    total: arredondar(total),
    total_vendido_hoje: arredondar(totalVendidoHoje),
    media_venda_dia_ate_hoje: mediaVendaDiaAteHoje,
    quantidade_pedidos: quantidadePedidos,
    dias_com_venda: diasComVenda,
    media_por_dia_do_mes: periodo.diasNoMes > 0 ? arredondar(total / periodo.diasNoMes) : 0,
    media_por_dia_com_venda: diasComVenda > 0 ? arredondar(total / diasComVenda) : 0,
    melhor_dia: melhorDia,
    dias
  };
}

async function carregarPerformanceMensal(filtros = {}) {
  const hoje = hojeFortaleza();
  const mes = normalizarMes(filtros.mes, hoje.mes);
  const ano = normalizarAno(filtros.ano, hoje.ano);

  const atualPeriodo = criarPeriodo(mes, ano);
  const anteriorPeriodo = periodoAnterior(atualPeriodo);

  const [atualRows, anteriorRows] = await Promise.all([
    consultarVendasPorDia(atualPeriodo),
    consultarVendasPorDia(anteriorPeriodo)
  ]);

  const dataHoje = `${hoje.ano}-${pad2(hoje.mes)}-${pad2(hoje.dia)}`;

  return {
    regra: 'Vendas agrupadas pela data do pedido (SAIDAS.DATA). Pedidos cancelados (SITUACAO = C) são ignorados.',
    atual: montarSerie(atualPeriodo, atualRows, dataHoje),
    anterior: montarSerie(anteriorPeriodo, anteriorRows)
  };
}

module.exports = {
  carregarPerformanceMensal,
  listarPedidosDoDia
};
