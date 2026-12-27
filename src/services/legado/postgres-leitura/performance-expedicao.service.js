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

function formatarDataExpedicaoLegado(valor) {
  const iso = formatarDataISO(valor);
  if (!iso) throw new Error('Data de expedição inválida.');
  const [ano, mes, dia] = iso.split('-');
  return `${dia}/${mes}/${ano}`;
}

function limparTexto(valor) {
  if (valor === undefined || valor === null) return '';
  return String(valor).trim();
}

function arredondar(valor, casas = 2) {
  const numero = Number(valor || 0);
  if (!Number.isFinite(numero)) return 0;
  return Number(numero.toFixed(casas));
}

function mapPedido(row) {
  return {
    empresa: Number(row.empresa ?? row.EMPRESA ?? EMPRESA_PADRAO),
    saida: Number(row.saida ?? row.SAIDA ?? 0),
    pdv: Number(row.pdv ?? row.PDV ?? PDV_PADRAO),
    numero: limparTexto(row.numero ?? row.NUMERO),
    data: formatarDataISO(row.data ?? row.DATA),
    data_carrada: formatarDataISO(row.data_carrada ?? row.DATA_CARRADA),
    codigo_carrada: Number(row.codigo_carrada ?? row.CODIGO_CARRADA ?? 0),
    data_expedicao: formatarDataISO(row.data_expedicao ?? row.DATA_EXPEDICAO),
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

function nomeMes(mes) {
  const nomes = [
    'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
  ];
  return nomes[mes - 1];
}

function criarPeriodo(mes, ano) {
  const diasNoMes = new Date(ano, mes, 0).getDate();

  return {
    mes,
    ano,
    diasNoMes,
    data_inicial: `${ano}-${pad2(mes)}-01`,
    data_final: `${ano}-${pad2(mes)}-${pad2(diasNoMes)}`,
    descricao: `${nomeMes(mes)} de ${ano}`,
    sufixo_campo01: `/${pad2(mes)}/${ano}`
  };
}

function periodoAnterior(periodo) {
  const mes = periodo.mes === 1 ? 12 : periodo.mes - 1;
  const ano = periodo.mes === 1 ? periodo.ano - 1 : periodo.ano;
  return criarPeriodo(mes, ano);
}

async function consultarExpedicoesPorDia(periodo) {
  const sql = `
    SELECT
      TRIM(S.CAMPO01) AS DATA_EXPEDICAO,
      COUNT(DISTINCT S.SAIDA) AS QUANTIDADE_PEDIDOS,
      COALESCE(SUM(S.TOTAL), 0) AS VALOR_TOTAL
    FROM SAIDAS S
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND COALESCE(TRIM(S.CAMPO01), '') <> ''
      AND TRIM(S.CAMPO01) LIKE ?
    GROUP BY TRIM(S.CAMPO01)
    ORDER BY TRIM(S.CAMPO01) ASC NULLS FIRST
  `;

  return db.query(sql, [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    `__${periodo.sufixo_campo01}`
  ]);
}

function montarSerie(periodo, rows, dataHoje = null) {
  const valoresPorData = new Map();

  rows.forEach((row) => {
    const data = formatarDataISO(row.data_expedicao ?? row.DATA_EXPEDICAO);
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
  const diasComExpedicao = dias.filter((item) => Number(item.valor || 0) > 0).length;
  const melhorDia = dias.reduce((melhor, item) => {
    if (!melhor || Number(item.valor || 0) > Number(melhor.valor || 0)) return item;
    return melhor;
  }, null);
  const itemHoje = dataHoje
    ? dias.find((item) => item.data === dataHoje)
    : null;
  const totalExpedidoHoje = Number(itemHoje?.valor || 0);
  const totalExpedidoAteHoje = itemHoje
    ? dias
      .filter((item) => item.dia <= itemHoje.dia)
      .reduce((acc, item) => acc + Number(item.valor || 0), 0)
    : 0;
  const mediaExpedicaoDiaAteHoje = itemHoje && itemHoje.dia > 0
    ? arredondar(totalExpedidoAteHoje / itemHoje.dia)
    : 0;

  return {
    mes: periodo.mes,
    ano: periodo.ano,
    descricao: periodo.descricao,
    data_inicial: periodo.data_inicial,
    data_final: periodo.data_final,
    total: arredondar(total),
    total_expedido_hoje: arredondar(totalExpedidoHoje),
    media_expedicao_dia_ate_hoje: mediaExpedicaoDiaAteHoje,
    quantidade_pedidos: quantidadePedidos,
    dias_com_expedicao: diasComExpedicao,
    media_por_dia_do_mes: periodo.diasNoMes > 0 ? arredondar(total / periodo.diasNoMes) : 0,
    media_por_dia_com_expedicao: diasComExpedicao > 0 ? arredondar(total / diasComExpedicao) : 0,
    melhor_dia: melhorDia,
    dias
  };
}

async function listarPedidosDoDia(filtros = {}) {
  const dataExpedicao = formatarDataExpedicaoLegado(filtros.data);

  const sql = `
    SELECT
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      S.NUMERO,
      S.DATA,
      S.CAMPO01 AS DATA_EXPEDICAO,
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
      AND TRIM(COALESCE(S.CAMPO01, '')) = ?
    ORDER BY S.NUMERO ASC NULLS FIRST
  `;

  const rows = await db.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, dataExpedicao]);
  const pedidos = rows.map(mapPedido);
  const total = pedidos.reduce((acc, pedido) => acc + Number(pedido.total || 0), 0);

  return {
    data: formatarDataISO(filtros.data),
    total: arredondar(total),
    quantidade_pedidos: pedidos.length,
    pedidos
  };
}

function criarPeriodosSemExpedicao() {
  const hoje = hojeFortaleza();
  const hojeDate = new Date(hoje.ano, hoje.mes - 1, hoje.dia, 0, 0, 0, 0);

  // Semana operacional: segunda-feira a domingo.
  // Como a referência agora é a DATA DA CARRADA, a semana corrente inclui
  // também carradas futuras já cadastradas até o domingo desta semana.
  const diasDesdeSegunda = (hojeDate.getDay() + 6) % 7;
  const inicioSemanaCorrente = new Date(hojeDate);
  inicioSemanaCorrente.setDate(inicioSemanaCorrente.getDate() - diasDesdeSegunda);

  const inicioSemanaPassada = new Date(inicioSemanaCorrente);
  inicioSemanaPassada.setDate(inicioSemanaPassada.getDate() - 7);

  const fimSemanaPassada = new Date(inicioSemanaCorrente);
  fimSemanaPassada.setDate(fimSemanaPassada.getDate() - 1);

  const fimSemanaCorrente = new Date(inicioSemanaCorrente);
  fimSemanaCorrente.setDate(fimSemanaCorrente.getDate() + 6);

  const fimConsultaExclusivo = new Date(inicioSemanaCorrente);
  fimConsultaExclusivo.setDate(fimConsultaExclusivo.getDate() + 7);

  return {
    inicio_consulta: inicioSemanaPassada,
    fim_consulta_exclusivo: fimConsultaExclusivo,
    semana_passada: {
      periodo: 'semana_passada',
      data_inicial: formatarISODate(inicioSemanaPassada),
      data_final: formatarISODate(fimSemanaPassada)
    },
    semana_corrente: {
      periodo: 'semana_corrente',
      data_inicial: formatarISODate(inicioSemanaCorrente),
      data_final: formatarISODate(fimSemanaCorrente)
    }
  };
}

function resumirPedidosSemExpedicao(pedidos, periodo, incluirPedidos = false) {
  const filtrados = pedidos.filter((pedido) => {
    const data = pedido.data_carrada;
    return data && data >= periodo.data_inicial && data <= periodo.data_final;
  });

  const total = filtrados.reduce((acc, pedido) => acc + Number(pedido.total || 0), 0);
  const resumo = {
    periodo: periodo.periodo,
    data_inicial: periodo.data_inicial,
    data_final: periodo.data_final,
    total: arredondar(total),
    quantidade_pedidos: filtrados.length
  };

  if (incluirPedidos) resumo.pedidos = filtrados;
  return resumo;
}

async function consultarPedidosSemExpedicaoSemanas(incluirPedidos = false) {
  const periodos = criarPeriodosSemExpedicao();

  const sql = `
    SELECT
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      S.NUMERO,
      S.DATA,
      GC.CODIGO AS CODIGO_CARRADA,
      GC.DATA AS DATA_CARRADA,
      S.CAMPO01 AS DATA_EXPEDICAO,
      S.TOTAL,
      S.FAVORECIDO,
      S.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME
    FROM GEORGE_CARRADA GC
    INNER JOIN GEORGE_CARRADA_PEDIDOS GCP
      ON GCP.CODIGO_CARRADA = GC.CODIGO
    INNER JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA
     AND S.SAIDA = GCP.SAIDA
     AND S.PDV = GCP.PDV
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND COALESCE(TRIM(S.SITUACAO), '') <> 'C'
      AND COALESCE(TRIM(S.CAMPO01), '') = ''
      AND GC.DATA >= ?
      AND GC.DATA < ?
    ORDER BY GC.DATA DESC NULLS LAST, S.NUMERO DESC NULLS LAST
  `;

  const rows = await db.query(sql, [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    periodos.inicio_consulta,
    periodos.fim_consulta_exclusivo
  ]);

  const pedidos = rows.map(mapPedido);

  return {
    semana_passada: resumirPedidosSemExpedicao(pedidos, periodos.semana_passada, incluirPedidos),
    semana_corrente: resumirPedidosSemExpedicao(pedidos, periodos.semana_corrente, incluirPedidos)
  };
}

function subtrairMesesData(ano, mes, dia, meses) {
  const base = new Date(ano, mes - 1, 1, 0, 0, 0, 0);
  base.setMonth(base.getMonth() - meses);
  const ultimoDia = new Date(base.getFullYear(), base.getMonth() + 1, 0).getDate();
  base.setDate(Math.min(dia, ultimoDia));
  return base;
}

function criarPeriodoExpedidosPendentes() {
  const hoje = hojeFortaleza();
  const fim = new Date(hoje.ano, hoje.mes - 1, hoje.dia, 0, 0, 0, 0);
  const inicio = subtrairMesesData(hoje.ano, hoje.mes, hoje.dia, 6);

  const sufixos = [];
  const cursor = new Date(inicio.getFullYear(), inicio.getMonth(), 1, 0, 0, 0, 0);
  const limite = new Date(fim.getFullYear(), fim.getMonth(), 1, 0, 0, 0, 0);

  while (cursor <= limite) {
    sufixos.push(`/${pad2(cursor.getMonth() + 1)}/${cursor.getFullYear()}`);
    cursor.setMonth(cursor.getMonth() + 1);
  }

  return {
    inicio,
    fim,
    data_inicial: formatarISODate(inicio),
    data_final: formatarISODate(fim),
    sufixos
  };
}

function chavePedidoSaida(pedido) {
  return `${Number(pedido.empresa ?? EMPRESA_PADRAO)}|${Number(pedido.saida ?? 0)}|${Number(pedido.pdv ?? PDV_PADRAO)}`;
}

function dividirEmLotes(itens, tamanho = 500) {
  const lotes = [];
  for (let i = 0; i < itens.length; i += tamanho) {
    lotes.push(itens.slice(i, i + tamanho));
  }
  return lotes;
}

// Não confundir ausência ou dado financeiro inválido com zero confirmado.
function valorFinanceiro(valor) {
  if (typeof valor !== 'number' && (typeof valor !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(valor.trim()))) return null;
  const n = Number(valor);
  return Number.isFinite(n) && Number.isSafeInteger(Math.round(n * 100)) ? arredondar(n) : null;
}

function mapPedidoExpedidoCandidato(row) {
  return {
    empresa: Number(row.empresa ?? row.EMPRESA ?? EMPRESA_PADRAO),
    saida: Number(row.saida ?? row.SAIDA ?? 0),
    pdv: Number(row.pdv ?? row.PDV ?? PDV_PADRAO),
    numero: limparTexto(row.numero ?? row.NUMERO),
    data: formatarDataISO(row.data ?? row.DATA),
    total: valorFinanceiro(row.total ?? row.TOTAL),
    favorecido: Number(row.favorecido ?? row.FAVORECIDO ?? -9),
    vendedor: Number(row.vendedor ?? row.VENDEDOR ?? -9),
    cliente_nome: limparTexto(row.cliente_nome ?? row.CLIENTE_NOME),
    data_expedicao: formatarDataISO(row.data_expedicao ?? row.DATA_EXPEDICAO),
    data_carrada: null,
    codigo_carrada: null,
    total_pago: 0,
    valor: 0
  };
}

async function consultarCandidatosExpedidos(tx, periodo) {
  // CAMPO01 é texto no legado (DD/MM/AAAA). Filtramos só os meses do período
  // nesta primeira etapa e fazemos o corte exato das datas no Node.
  // Assim o banco não executa consultas financeiras correlacionadas para
  // cada linha de SAIDAS.
  const filtrosMes = periodo.sufixos.map(() => `S.CAMPO01 LIKE ?`).join(' OR ');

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
      S.CAMPO01 AS DATA_EXPEDICAO,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.TIPOPADRAO = 1
      AND (S.SITUACAO IS NULL OR S.SITUACAO <> 'C')
      AND (${filtrosMes})
  `;

  const parametros = [
    EMPRESA_PADRAO,
    PDV_PADRAO,
    ...periodo.sufixos.map((sufixo) => `__${sufixo}%`)
  ];

  const rows = await tx.query(sql, parametros);

  return rows
    .map(mapPedidoExpedidoCandidato)
    .filter((pedido) => (
      pedido.data_expedicao
      && pedido.data_expedicao >= periodo.data_inicial
      && pedido.data_expedicao <= periodo.data_final
    ));
}

async function carregarCarradasEmLote(tx, pedidos) {
  if (!pedidos.length) return;

  const porChave = new Map(pedidos.map((pedido) => [chavePedidoSaida(pedido), pedido]));
  const saidas = [...new Set(pedidos.map((pedido) => Number(pedido.saida)).filter(Number.isFinite))];

  for (const lote of dividirEmLotes(saidas)) {
    const placeholders = lote.map(() => '?').join(', ');
    const sql = `
      SELECT
        GCP.EMPRESA,
        GCP.SAIDA,
        GCP.PDV,
        GCP.CODIGO,
        GCP.CODIGO_CARRADA,
        GC.DATA AS DATA_CARRADA
      FROM GEORGE_CARRADA_PEDIDOS GCP
      LEFT JOIN GEORGE_CARRADA GC ON GC.CODIGO = GCP.CODIGO_CARRADA
      WHERE GCP.EMPRESA = ?
        AND GCP.PDV = ?
        AND GCP.SAIDA IN (${placeholders})
      ORDER BY GCP.CODIGO DESC NULLS LAST
    `;

    const rows = await tx.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, ...lote]);

    // ORDER BY CODIGO DESC: em caso de algum vínculo histórico duplicado,
    // preserva o vínculo mais recente, sem subconsulta FIRST 1 por pedido.
    rows.forEach((row) => {
      const chave = `${Number(row.empresa ?? row.EMPRESA ?? EMPRESA_PADRAO)}|${Number(row.saida ?? row.SAIDA ?? 0)}|${Number(row.pdv ?? row.PDV ?? PDV_PADRAO)}`;
      const pedido = porChave.get(chave);
      if (!pedido || pedido.codigo_carrada) return;

      pedido.codigo_carrada = Number(row.codigo_carrada ?? row.CODIGO_CARRADA ?? 0) || null;
      pedido.data_carrada = formatarDataISO(row.data_carrada ?? row.DATA_CARRADA);
    });
  }
}

async function carregarPagamentosDiretosEmLote(tx, pedidos) {
  const totais = new Map();
  if (!pedidos.length) return totais;

  const saidas = [...new Set(pedidos.map((pedido) => Number(pedido.saida)).filter(Number.isFinite))];

  for (const lote of dividirEmLotes(saidas)) {
    const placeholders = lote.map(() => '?').join(', ');
    const sql = `
      SELECT
        GVP.EMPRESA,
        GVP.SAIDA,
        GVP.PDV,
        SUM(GVP.VALOR::text::double precision) AS TOTAL_PAGO,
        COUNT(*) FILTER (WHERE GVP.VALOR IS NULL) AS PAGAMENTOS_SEM_VALOR
      FROM GEORGE_VENDAS_PGTO GVP
      WHERE GVP.EMPRESA = ?
        AND GVP.PDV = ?
        AND GVP.SAIDA IN (${placeholders})
      GROUP BY GVP.EMPRESA, GVP.SAIDA, GVP.PDV
    `;

    const rows = await tx.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, ...lote]);
    rows.forEach((row) => {
      const chave = `${Number(row.empresa ?? row.EMPRESA ?? EMPRESA_PADRAO)}|${Number(row.saida ?? row.SAIDA ?? 0)}|${Number(row.pdv ?? row.PDV ?? PDV_PADRAO)}`;
      totais.set(chave, Number(row.pagamentos_sem_valor ?? row.PAGAMENTOS_SEM_VALOR ?? 0) > 0
        ? null : valorFinanceiro(row.total_pago ?? row.TOTAL_PAGO));
    });
  }

  return totais;
}

function mesmoPedidoLegado(pedido, pagamentoLegado) {
  if (limparTexto(pagamentoLegado.numero ?? pagamentoLegado.NUMERO) !== pedido.numero) return false;

  const dataVenda = formatarDataISO(pagamentoLegado.data ?? pagamentoLegado.DATA);
  if (dataVenda !== pedido.data) return false;

  const favorecido = Number(pagamentoLegado.favorecido ?? pagamentoLegado.FAVORECIDO ?? -9);
  const vendedor = Number(pagamentoLegado.vendedor ?? pagamentoLegado.VENDEDOR ?? -9);
  if (favorecido !== Number(pedido.favorecido ?? -9)) return false;
  if (vendedor !== Number(pedido.vendedor ?? -9)) return false;

  const bruto = pagamentoLegado.total ?? pagamentoLegado.TOTAL;
  if (valorFinanceiro(bruto) === null || pedido.total === null) return false;
  // Manter a tolerância original; não ampliar correspondências históricas.
  return Math.abs(Number(bruto) - pedido.total) < 0.0001;
}

async function carregarPagamentosLegadosEmLote(tx, pedidos) {
  const totais = new Map();
  if (!pedidos.length) return totais;

  const pedidosPorNumero = new Map();
  pedidos.forEach((pedido) => {
    if (!pedidosPorNumero.has(pedido.numero)) pedidosPorNumero.set(pedido.numero, []);
    pedidosPorNumero.get(pedido.numero).push(pedido);
  });

  const numeros = [...pedidosPorNumero.keys()].filter(Boolean);

  for (const lote of dividirEmLotes(numeros)) {
    const placeholders = lote.map(() => '?').join(', ');
    const sql = `
      SELECT
        GV.NUMERO,
        GV.DATA,
        GV.FAVORECIDO,
        GV.VENDEDOR,
        GV.TOTAL,
        SUM(GVP.VALOR::text::double precision) AS TOTAL_PAGO,
        COUNT(*) FILTER (WHERE GVP.VALOR IS NULL) AS PAGAMENTOS_SEM_VALOR
      FROM GEORGE_VENDAS GV
      INNER JOIN GEORGE_VENDAS_PGTO GVP ON GVP.COD_VENDA = GV.CODIGO
      WHERE GV.NUMERO IN (${placeholders})
        AND (GVP.EMPRESA IS NULL OR GVP.SAIDA IS NULL OR GVP.PDV IS NULL)
      GROUP BY GV.NUMERO, GV.DATA, GV.FAVORECIDO, GV.VENDEDOR, GV.TOTAL
    `;

    const rows = await tx.query(sql, lote);

    rows.forEach((row) => {
      const numero = limparTexto(row.numero ?? row.NUMERO);
      const candidatos = pedidosPorNumero.get(numero) || [];
      const totalPago = Number(row.pagamentos_sem_valor ?? row.PAGAMENTOS_SEM_VALOR ?? 0) > 0
        ? null : valorFinanceiro(row.total_pago ?? row.TOTAL_PAGO);
      const correspondentes = candidatos.filter(pedido => mesmoPedidoLegado(pedido, row));
      correspondentes.forEach((pedido) => {
        const chave = chavePedidoSaida(pedido);
        const anterior = totais.has(chave) ? totais.get(chave) : 0;
        // Não atribuir um pagamento legado a mais de uma identidade.
        totais.set(chave, correspondentes.length !== 1 || anterior === null || totalPago === null
          ? null : valorFinanceiro(anterior + totalPago));
      });
    });
  }

  return totais;
}

async function executarConsultaExpedidosPagamentoPendente() {
  const periodo = criarPeriodoExpedidosPendentes();

  const tx = db;
  const pedidos = await consultarCandidatosExpedidos(tx, periodo);

  if (!pedidos.length) {
    return {
      periodo: {
        data_inicial: periodo.data_inicial,
        data_final: periodo.data_final,
        meses: 6
      },
      quantidade_pedidos: 0,
      total_pendente: 0,
      pedidos: []
    };
  }

  await carregarCarradasEmLote(tx, pedidos);
  const pagamentosDiretos = await carregarPagamentosDiretosEmLote(tx, pedidos);
  const pagamentosLegados = await carregarPagamentosLegadosEmLote(tx, pedidos);

  const candidatos = pedidos.map((pedido) => {
      const chave = chavePedidoSaida(pedido);
      const direto = pagamentosDiretos.has(chave) ? pagamentosDiretos.get(chave) : 0;
      const legado = pagamentosLegados.has(chave) ? pagamentosLegados.get(chave) : 0;
      const totalPago = direto === null || legado === null ? null : valorFinanceiro(direto + legado);
      const saldoRestante = pedido.total === null || totalPago === null ? null : valorFinanceiro(pedido.total - totalPago);

      return {
        empresa: pedido.empresa,
        saida: pedido.saida,
        pdv: pedido.pdv,
        numero: pedido.numero,
        cliente_nome: pedido.cliente_nome,
        favorecido: pedido.favorecido,
        saldoRestante,
        saldoConfirmado: saldoRestante !== null,
        resumoFinanceiroDisponivel: saldoRestante !== null,
        total_pedido: pedido.total,
        total_pago: totalPago,
        data_expedicao: pedido.data_expedicao,
        data_carrada: pedido.data_carrada,
        codigo_carrada: pedido.codigo_carrada
      };
    });
  // Conferir todas as baixas ANTES de retirar pedidos pagos da lista.
  // Inclusive saldo anterior zero com baixa conflitante precisa aparecer em revisão.
  const avaliados = await require('../clientes-creditos/clientes-creditos.service').aplicarBaixasEmPedidos(candidatos);
  const pendentes = avaliados.map(pedido => ({
    ...pedido,
    valor: pedido.saldoConfirmado === false || pedido.baixaCreditoEmRevisao === true
      ? null : pedido.saldoRestante,
    em_revisao: pedido.saldoConfirmado === false || pedido.baixaCreditoEmRevisao === true
      || pedido.saldoRestante === null
  })).filter(pedido => pedido.em_revisao || pedido.valor > 0.009)
    .sort((a, b) => {
      // Ordem decrescente: expedições mais recentes no topo.
      const porExpedicao = String(b.data_expedicao || '').localeCompare(String(a.data_expedicao || ''));
      if (porExpedicao !== 0) return porExpedicao;
      const porCarrada = String(b.data_carrada || '').localeCompare(String(a.data_carrada || ''));
      if (porCarrada !== 0) return porCarrada;
      return String(b.numero || '').localeCompare(String(a.numero || ''), 'pt-BR', { numeric: true });
    });

  return {
    periodo: {
      data_inicial: periodo.data_inicial,
      data_final: periodo.data_final,
      meses: 6
    },
    quantidade_pedidos: pendentes.length,
    quantidade_em_revisao: pendentes.filter(pedido => pedido.em_revisao).length,
    total_pendente: pendentes.some(pedido => pedido.em_revisao)
      ? null : arredondar(pendentes.reduce((acc, pedido) => acc + pedido.valor, 0)),
    total_pendente_confirmado: arredondar(pendentes.reduce((acc, pedido) => acc + (pedido.em_revisao ? 0 : pedido.valor), 0)),
    pedidos: pendentes
  };
}

let cacheExpedidosPendentes = null;
let cacheExpedidosPendentesAte = 0;
let consultaExpedidosPendentesEmAndamento = null;
const CACHE_EXPEDIDOS_PENDENTES_MS = 10000;

async function listarExpedidosPagamentoPendente() {
  const agora = Date.now();

  if (cacheExpedidosPendentes && agora < cacheExpedidosPendentesAte) {
    return cacheExpedidosPendentes;
  }

  // Se duas telas pedirem atualização juntas, ambas reaproveitam a mesma consulta.
  if (consultaExpedidosPendentesEmAndamento) {
    return consultaExpedidosPendentesEmAndamento;
  }

  consultaExpedidosPendentesEmAndamento = executarConsultaExpedidosPagamentoPendente();

  try {
    const dados = await consultaExpedidosPendentesEmAndamento;
    cacheExpedidosPendentes = dados;
    cacheExpedidosPendentesAte = Date.now() + CACHE_EXPEDIDOS_PENDENTES_MS;
    return dados;
  } finally {
    consultaExpedidosPendentesEmAndamento = null;
  }
}

async function carregarPerformanceMensal(filtros = {}) {
  const hoje = hojeFortaleza();
  const mes = normalizarMes(filtros.mes, hoje.mes);
  const ano = normalizarAno(filtros.ano, hoje.ano);

  const atualPeriodo = criarPeriodo(mes, ano);
  const anteriorPeriodo = periodoAnterior(atualPeriodo);

  const [atualRows, anteriorRows, semExpedicao] = await Promise.all([
    consultarExpedicoesPorDia(atualPeriodo),
    consultarExpedicoesPorDia(anteriorPeriodo),
    consultarPedidosSemExpedicaoSemanas()
  ]);

  const dataHoje = `${hoje.ano}-${pad2(hoje.mes)}-${pad2(hoje.dia)}`;

  return {
    regra: 'Pedidos agrupados pela data de expedição armazenada em SAIDAS.CAMPO01. Pedidos cancelados (SITUACAO = C) são ignorados.',
    atual: montarSerie(atualPeriodo, atualRows, dataHoje),
    anterior: montarSerie(anteriorPeriodo, anteriorRows),
    sem_data_expedicao_semanas: semExpedicao
  };
}

async function listarPedidosSemExpedicaoSemanas(filtros = {}) {
  const dados = await consultarPedidosSemExpedicaoSemanas(true);
  const periodo = limparTexto(filtros.periodo);

  if (periodo === 'semana_passada' || periodo === 'semana_corrente') {
    return dados[periodo];
  }

  throw new Error('Período inválido. Use semana_passada ou semana_corrente.');
}

module.exports = {
  carregarPerformanceMensal,
  listarPedidosDoDia,
  listarPedidosSemExpedicaoSemanas,
  listarExpedidosPagamentoPendente
};
