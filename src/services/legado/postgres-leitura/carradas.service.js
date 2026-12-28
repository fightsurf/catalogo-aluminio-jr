'use strict';

// Consultas do contrato legado executadas exclusivamente no PostgreSQL.
const database = require('./query');

function limparTexto(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function formatarDataConsulta(valor) {
  const texto = limparTexto(valor);

  if (!texto) {
    throw new Error('Informe a data para busca.');
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    const [ano, mes, dia] = texto.split('-');
    return `${ano}-${mes}-${dia}`;
  }

  if (/^\d{2}\/\d{2}\/\d{4}$/.test(texto)) {
    const [dia, mes, ano] = texto.split('/');
    return `${ano}-${mes}-${dia}`;
  }

  throw new Error('Data para busca inválida.');
}

function normalizarInteiro(valor, nomeCampo) {
  const numero = Number(valor);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return numero;
}

function normalizarListaInteiros(valor) {
  const origem = Array.isArray(valor)
    ? valor
    : String(valor || '').split(',');

  return [...new Set(
    origem
      .map((item) => Number.parseInt(item, 10))
      .filter((numero) => Number.isInteger(numero) && numero > 0)
  )];
}

function mapPedidoDisponivel(row) {
  return {
    saida: row.saida ?? null,
    numero: limparTexto(row.numero),
    data: row.data ?? null,
    total: Number(row.total ?? 0),
    cliente: {
      favorecido: row.favorecido ?? null,
      nome: limparTexto(row.cliente_nome),
      cidade: limparTexto(row.cliente_cidade),
      uf: limparTexto(row.cliente_uf)
    }
  };
}

function mapCarrada(row) {
  return {
    codigo: row.codigo ?? null,
    data: row.data ?? null,
    descricao: limparTexto(row.motorista),
    analisado: limparTexto(row.analisado)
  };
}

async function listarPedidosPorCliente(favorecido) {
  const favorecidoId = normalizarInteiro(favorecido, 'favorecido');

  const sql = `
    SELECT
      S.SAIDA,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.FAVORECIDO,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE_PRINCIPAL,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    WHERE S.FAVORECIDO = ?
      AND S.TIPOPADRAO = 1
      AND S.SITUACAO = 'N'
      AND NOT EXISTS (
        SELECT 1
        FROM GEORGE_CARRADA_PEDIDOS GCP
        WHERE GCP.NUMERO = S.NUMERO
      )
    ORDER BY S.DATA DESC NULLS LAST, S.SAIDA DESC NULLS LAST
  `;

  const rows = await database.query(sql, [favorecidoId]);
  return rows.map(mapPedidoDisponivel);
}

async function listarPedidosPorData(data) {
  const dataConsulta = formatarDataConsulta(data);

  const sql = `
    SELECT
      S.SAIDA,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.FAVORECIDO,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    WHERE CAST(S.DATA AS DATE) = CAST(? AS DATE)
      AND S.EMPRESA = -1
      AND S.PDV = 0
      AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
    ORDER BY S.NUMERO NULLS FIRST
  `;

  const rows = await database.query(sql, [dataConsulta]);
  return rows.map(mapPedidoDisponivel);
}

async function listarPedidosPorNumero(numero) {
  const texto = limparTexto(numero);

  if (!texto) {
    return [];
  }

  const sql = `
    SELECT
      S.SAIDA,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.FAVORECIDO,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    WHERE S.TIPOPADRAO = 1
      AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
      AND UPPER(S.NUMERO) LIKE ? ESCAPE ''
      AND NOT EXISTS (
        SELECT 1
        FROM GEORGE_CARRADA_PEDIDOS GCP
        WHERE GCP.NUMERO = S.NUMERO
      )
    ORDER BY S.NUMERO NULLS FIRST
  `;

  const rows = await database.query(sql, [`${texto.toUpperCase()}%`]);
  return rows.map(mapPedidoDisponivel);
}

async function listarCarradasDisponiveis(codigoAtual, dias = 120) {
  const codigoCarradaAtual = normalizarInteiro(codigoAtual, 'codigoAtual');
  const diasNumero = Number(dias);
  const diasLimite = Number.isFinite(diasNumero) && diasNumero > 0 ? Math.trunc(diasNumero) : 120;
  const dataLimite = new Date();
  dataLimite.setHours(0, 0, 0, 0);
  dataLimite.setDate(dataLimite.getDate() - diasLimite);

  const sql = `
    SELECT
      GC.CODIGO,
      GC.DATA,
      GC.MOTORISTA,
      GC.ANALISADO
    FROM GEORGE_CARRADA GC
    WHERE GC.CODIGO <> ?
      AND GC.DATA >= ?
    ORDER BY GC.DATA DESC NULLS LAST, GC.CODIGO DESC NULLS LAST
  `;

  const rows = await database.query(sql, [codigoCarradaAtual, dataLimite]);
  return rows.map(mapCarrada);
}

async function listarSelecaoPedido(codigoPreSelecionado) {
  const codigo = codigoPreSelecionado == null || codigoPreSelecionado === ''
    ? null : normalizarInteiro(codigoPreSelecionado, 'codigo');
  const sql = `
    SELECT GC.CODIGO, GC.DATA::date::text AS DATA, GC.MOTORISTA, GC.ANALISADO
    FROM GEORGE_CARRADA GC
    WHERE (GC.DATA >= CURRENT_DATE - 7${codigo ? ' OR GC.CODIGO = ?' : ''})
    ORDER BY GC.DATA DESC NULLS LAST, GC.CODIGO DESC NULLS LAST
  `;
  const rows = await database.query(sql, codigo ? [codigo] : [], { leituraCompacta: true });
  return rows.map(mapCarrada);
}

async function listarCarradas() {
  const sql = `
    SELECT
      GC.CODIGO,
      GC.DATA,
      GC.MOTORISTA,
      GC.ANALISADO
    FROM GEORGE_CARRADA GC
    ORDER BY GC.CODIGO DESC NULLS LAST
  `;

  const rows = await database.query(sql, []);
  return rows.map((row) => ({
    ...mapCarrada(row),
    totalPedidos: 0
  }));
}

async function listarCarradasComResumoProducao(opcoes = {}) {
  const diasNumero = Number(opcoes?.dias);
  const diasLimite = Number.isFinite(diasNumero) && diasNumero > 0
    ? Math.trunc(diasNumero)
    : null;
  const codigosFiltro = normalizarListaInteiros(opcoes?.codigos);
  const params = [];
  const filtros = [];

  if (codigosFiltro.length) {
    filtros.push(`GC.CODIGO IN (${codigosFiltro.map(() => '?').join(', ')})`);
    params.push(...codigosFiltro);
  }

  if (diasLimite) {
    // O executor define America/Fortaleza na transação. O dia do servidor
    // Node em UTC pode já ter virado quando ainda são 21h na fábrica.
    filtros.push('GC.DATA >= CURRENT_DATE - ?::integer');
    params.push(diasLimite);
  }

  const where = filtros.length ? `WHERE ${filtros.join(' AND ')}` : '';
  const resumoCarradasV2 = database.projecaoV2Ativa?.() === true;
  // A chave (numero_pedido, sequencia) permite somar só os itens do pedido
  // ativo na carrada selecionada, sem agrupar todo o histórico de vendas.
  const sql = resumoCarradasV2 ? `
    SELECT GC.CODIGO, GC.DATA, GC.MOTORISTA, GC.ANALISADO,
      CASE WHEN GCP.HISTORICO THEN GCP.NUMERO ELSE S.NUMERO END AS NUMERO,
      S.EMPRESA, S.PDV, S.SAIDA AS SAIDA_ATIVA, S.TOTAL, T.QUANTIDADE_ITENS
    FROM GEORGE_CARRADA GC
    LEFT JOIN GEORGE_CARRADA_PEDIDOS GCP ON GCP.CODIGO_CARRADA = GC.CODIGO
    LEFT JOIN SAIDAS S
      ON S.NUMERO_PEDIDO = GCP.NUMERO_PEDIDO
     AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
    LEFT JOIN LATERAL (
      SELECT SUM(I.QUANTIDADE) AS QUANTIDADE_ITENS
      FROM SAIDASITENS I
      WHERE I.NUMERO_PEDIDO = S.NUMERO_PEDIDO
        AND COALESCE(TRIM(UPPER(I.SITUACAO)), '') <> 'C'
    ) T ON TRUE
    ${where}
    ORDER BY GC.CODIGO DESC NULLS LAST, GCP.CODIGO NULLS FIRST
  ` : `
    SELECT
      GC.CODIGO,
      GC.DATA,
      GC.MOTORISTA,
      GC.ANALISADO,
      GCP.CODIGO AS CODIGO_PEDIDO_CARRADA,
      GCP.NUMERO,
      GCP.EMPRESA,
      GCP.SAIDA,
      GCP.PDV,
      S.SAIDA AS SAIDA_ATIVA,
      S.TOTAL,
      SUM(COALESCE(T.QUANTIDADE, 0)) AS QUANTIDADE_ITENS
    FROM GEORGE_CARRADA GC
    LEFT JOIN GEORGE_CARRADA_PEDIDOS GCP
      ON GCP.CODIGO_CARRADA = GC.CODIGO
    LEFT JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA
     AND S.SAIDA = GCP.SAIDA
     AND S.PDV = GCP.PDV
     AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
    LEFT JOIN SAIDASITENS T
      ON T.SAIDA = GCP.SAIDA
     AND S.SAIDA IS NOT NULL
     AND COALESCE(TRIM(UPPER(T.SITUACAO)), '') <> 'C'
    ${where}
    GROUP BY
      GC.CODIGO,
      GC.DATA,
      GC.MOTORISTA,
      GC.ANALISADO,
      GCP.CODIGO,
      GCP.NUMERO,
      GCP.EMPRESA,
      GCP.SAIDA,
      GCP.PDV,
      S.SAIDA,
      S.TOTAL
    ORDER BY GC.CODIGO DESC NULLS LAST, GCP.CODIGO NULLS FIRST
  `;

  const rows = await database.query(sql, params, { carradasV2: resumoCarradasV2 ? 'resumo' : null });
  const mapa = new Map();

  rows.forEach((row) => {
    const codigo = row.codigo ?? null;

    if (!codigo) {
      return;
    }

    if (!mapa.has(codigo)) {
      mapa.set(codigo, {
        ...mapCarrada(row),
        totalPedidos: 0,
        quantidadeItens: 0,
        quantidade_itens: 0,
        valorTotalPedidos: 0,
        pedidosResumo: []
      });
    }

    const carrada = mapa.get(codigo);
    const saidaAtiva = row.saida_ativa ?? null;

    // O vínculo em GEORGE_CARRADA_PEDIDOS é mantido como histórico,
    // mas pedidos cancelados (ou órfãos) não participam dos totais da carrada.
    if (!saidaAtiva) {
      return;
    }

    const numero = limparTexto(row.numero);
    const saida = saidaAtiva;

    if (!numero && !saida) {
      return;
    }

    const quantidadeItens = Number(row.quantidade_itens ?? 0);
    const totalPedido = Number(row.total ?? 0);

    carrada.totalPedidos += 1;
    carrada.quantidadeItens += quantidadeItens;
    carrada.quantidade_itens = carrada.quantidadeItens;
    carrada.valorTotalPedidos += totalPedido;

    carrada.pedidosResumo.push({
      numero,
      saida,
      empresa: row.empresa ?? null,
      pdv: row.pdv ?? null,
      total: totalPedido,
      quantidadeItens,
      quantidade_itens: quantidadeItens
    });
  });

  return Array.from(mapa.values());
}

async function listarCarradasDetalhesProducao(opcoes = {}) {
  const codigosFiltro = normalizarListaInteiros(opcoes?.codigos);

  if (!codigosFiltro.length) {
    return [];
  }

  const sql = `
    SELECT
      GC.CODIGO,
      GC.DATA,
      GC.MOTORISTA,
      GC.ANALISADO,
      GCP.CODIGO AS CODIGO_PEDIDO_CARRADA,
      GCP.NUMERO,
      GCP.QTDE_VOLUME,
      GCP.CODIGO_CARRADA,
      GCP.OBSERVACAO,
      GCP.EMPRESA,
      GCP.SAIDA,
      GCP.PDV,
      GCP.ENTREGA,
      GCP.OBS_ENTREGA,
      S.SAIDA AS SAIDA_ATIVA,
      S.DATA AS PEDIDO_DATA,
      S.CAMPO01 AS DATA_EXPEDICAO,
      S.TOTAL,
      S.FAVORECIDO,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE_PRINCIPAL,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      T.ITEM,
      T.DESCRICAO AS DESCRICAO_SAIDA,
      TRIM(COALESCE(I.DESCRICAO, '')) AS DESCRICAO_ITEM_ORIGINAL,
      T.QUANTIDADE,
      T.PRECO,
      T.SUBTOTALITEM
    FROM GEORGE_CARRADA GC
    LEFT JOIN GEORGE_CARRADA_PEDIDOS GCP
      ON GCP.CODIGO_CARRADA = GC.CODIGO
    LEFT JOIN SAIDAS S
      ON S.EMPRESA = GCP.EMPRESA
     AND S.SAIDA = GCP.SAIDA
     AND S.PDV = GCP.PDV
     AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    LEFT JOIN SAIDASITENS T
      ON T.SAIDA = GCP.SAIDA
     AND S.SAIDA IS NOT NULL
     AND COALESCE(TRIM(UPPER(T.SITUACAO)), '') <> 'C'
    LEFT JOIN ITENS I ON I.ITEM = T.ITEM
    WHERE GC.CODIGO IN (${codigosFiltro.map(() => '?').join(', ')})
    ORDER BY GC.CODIGO DESC NULLS LAST, GCP.CODIGO NULLS FIRST, T.SEQUENCIA NULLS FIRST
  `;

  const rows = await database.query(sql, codigosFiltro);
  const mapaCarradas = new Map();

  rows.forEach((row) => {
    const codigoCarrada = row.codigo ?? null;

    if (!codigoCarrada) {
      return;
    }

    if (!mapaCarradas.has(codigoCarrada)) {
      mapaCarradas.set(codigoCarrada, {
        ...mapCarrada(row),
        totalPedidos: 0,
        pedidos: [],
        _pedidosMap: new Map()
      });
    }

    const carrada = mapaCarradas.get(codigoCarrada);
    const saidaAtiva = row.saida_ativa ?? null;

    // Mantém a carrada no retorno mesmo quando todos os seus pedidos foram
    // cancelados, porém não devolve os pedidos cancelados para semana/progresso.
    if (!saidaAtiva) {
      return;
    }

    const codigoPedidoCarrada = row.codigo_pedido_carrada ?? null;
    const numero = limparTexto(row.numero);
    const saida = saidaAtiva;

    if (!codigoPedidoCarrada && !numero && !saida) {
      return;
    }

    const chavePedido = codigoPedidoCarrada || `${numero}|${saida || ''}`;

    if (!carrada._pedidosMap.has(chavePedido)) {
      const pedido = {
        codigo: codigoPedidoCarrada,
        numero,
        qtdeVolume: row.qtde_volume ?? 0,
        codigoCarrada: row.codigo_carrada ?? codigoCarrada,
        observacao: limparTexto(row.observacao),
        empresa: row.empresa ?? null,
        saida,
        pdv: row.pdv ?? null,
        entrega: limparTexto(row.entrega),
        observacaoEntrega: limparTexto(row.obs_entrega),
        data: row.pedido_data ?? null,
        dataExpedicao: limparTexto(row.data_expedicao),
        total: Number(row.total ?? 0),
        vendedor: { nome: limparTexto(row.vendedor_nome) },
        cliente: {
          favorecido: row.favorecido ?? null,
          nome: limparTexto(row.cliente_nome),
          telefonePrincipal: limparTexto(row.cliente_telefone_principal),
          cidade: limparTexto(row.cliente_cidade),
          uf: limparTexto(row.cliente_uf)
        },
        itens: []
      };

      carrada._pedidosMap.set(chavePedido, pedido);
      carrada.pedidos.push(pedido);
    }

    const pedido = carrada._pedidosMap.get(chavePedido);
    const itemCodigo = row.item ?? null;
    const descricao = limparTexto(row.descricao_saida);
    const descricaoOriginal = limparTexto(row.descricao_item_original);
    const quantidade = Number(row.quantidade ?? 0);

    if (itemCodigo || descricao || descricaoOriginal || quantidade) {
      pedido.itens.push({
        item: itemCodigo,
        descricao,
        descricaoOriginal,
        quantidade,
        preco: Number(row.preco ?? 0),
        subtotal: Number(row.subtotalitem ?? 0)
      });
    }
  });

  return Array.from(mapaCarradas.values()).map((carrada) => {
    const { _pedidosMap, ...limpa } = carrada;
    return {
      ...limpa,
      totalPedidos: limpa.pedidos.length
    };
  });
}

async function buscarCarrada(codigo, tx = database) {
  const codigoCarrada = normalizarInteiro(codigo, 'codigo');
  const rows = await tx.query(
    `
      SELECT
        GC.CODIGO,
        GC.DATA,
        GC.MOTORISTA,
        GC.ANALISADO
      FROM GEORGE_CARRADA GC
      WHERE GC.CODIGO = ?
    `,
    [codigoCarrada]
  );

  return rows[0] ? mapCarrada(rows[0]) : null;
}

async function buscarVizinhas(codigo, tx = database) {
  const id = normalizarInteiro(codigo, 'codigo');
  const rows = await tx.query(`
    SELECT
      (SELECT C.CODIGO FROM GEORGE_CARRADA C WHERE C.DATA < A.DATA::date
       ORDER BY C.DATA::date DESC, C.CODIGO DESC LIMIT 1) AS anterior,
      (SELECT C.CODIGO FROM GEORGE_CARRADA C WHERE C.DATA >= A.DATA::date + 1
       ORDER BY C.DATA::date, C.CODIGO LIMIT 1) AS proxima
    FROM GEORGE_CARRADA A WHERE A.CODIGO = ?
  `, [id]);
  return rows[0] || null;
}

function vinculoDaCarrada(tx) {
  if (tx.projecaoV2Ativa?.()) {
    return {
      opcoes: { carradasV2: 'detalhe' },
      numero: 'CASE WHEN GCP.HISTORICO THEN GCP.NUMERO ELSE S.NUMERO END',
      chave: 'S.NUMERO_PEDIDO',
      join: 'S.NUMERO_PEDIDO = GCP.NUMERO_PEDIDO'
    };
  }
  return {
    opcoes: {}, numero: 'GCP.NUMERO', chave: 'S.SAIDA',
    join: 'S.EMPRESA = GCP.EMPRESA AND S.SAIDA = GCP.SAIDA AND S.PDV = GCP.PDV'
  };
}

// O financeiro usa o número do cabeçalho. Para as fases, preservar o número
// exibido no vínculo da carrada, inclusive quando há zeros à esquerda.
async function listarReferenciasDaCarrada(codigo, tx = database) {
  const vinculo = vinculoDaCarrada(tx);
  const rows = await tx.query(`
    SELECT ${vinculo.opcoes.carradasV2 ? 'S.NUMERO_PEDIDO' : 'NULL'} AS CHAVE_PEDIDO_V2,
      S.EMPRESA, S.SAIDA, S.PDV, S.NUMERO, S.DATA, S.TOTAL, S.FAVORECIDO, S.VENDEDOR,
      S.CAMPO01 AS DATA_EXPEDICAO, ${vinculo.numero} AS NUMERO_CARRADA
    FROM GEORGE_CARRADA_PEDIDOS GCP
    JOIN SAIDAS S ON ${vinculo.join}
    WHERE GCP.CODIGO_CARRADA = ? AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
    ORDER BY GCP.CODIGO NULLS FIRST
  `, [normalizarInteiro(codigo, 'codigo')], vinculo.opcoes);
  return rows.map(row => ({
    chavePedidoV2: row.chave_pedido_v2, empresa: row.empresa, saida: row.saida, pdv: row.pdv,
    numero: limparTexto(row.numero), numeroCarrada: limparTexto(row.numero_carrada),
    data: row.data, total: Number(row.total ?? 0), favorecido: row.favorecido,
    vendedor: row.vendedor, dataExpedicao: limparTexto(row.data_expedicao)
  }));
}

async function buscarPedidosDaCarrada(codigoCarrada, tx, vinculo, comReferenciasFinanceiras = false) {
  const codigo = normalizarInteiro(codigoCarrada, 'codigoCarrada');

  const sql = `
    SELECT
      GCP.CODIGO,
      ${vinculo.numero} AS NUMERO,
      ${vinculo.chave} AS CHAVE_ITENS,
      GCP.QTDE_VOLUME,
      GCP.CODIGO_CARRADA,
      GCP.OBSERVACAO,
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      GCP.ENTREGA,
      GCP.OBS_ENTREGA,
      S.DATA,
      S.OBS AS OBS_PEDIDO,
      S.CAMPO01 AS DATA_EXPEDICAO,
      S.TOTAL,
      S.FAVORECIDO,
      ${comReferenciasFinanceiras ? 'S.NUMERO AS NUMERO_FINANCEIRO, S.VENDEDOR AS VENDEDOR_FINANCEIRO,' : ''}
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE_PRINCIPAL,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF
    FROM GEORGE_CARRADA_PEDIDOS GCP
    INNER JOIN SAIDAS S
      ON ${vinculo.join}
     AND COALESCE(TRIM(UPPER(S.SITUACAO)), '') <> 'C'
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    WHERE GCP.CODIGO_CARRADA = ?
    ORDER BY GCP.CODIGO NULLS FIRST
  `;

  const rows = await tx.query(sql, [codigo], vinculo.opcoes);

  return rows.map((row) => ({
    chaveItens: row.chave_itens,
    ...(comReferenciasFinanceiras ? { referenciaFinanceira: {
      chavePedidoV2: vinculo.opcoes.carradasV2 ? row.chave_itens : null,
      empresa: row.empresa, saida: row.saida, pdv: row.pdv,
      numero: limparTexto(row.numero_financeiro), numeroCarrada: limparTexto(row.numero),
      data: row.data, total: Number(row.total ?? 0), favorecido: row.favorecido,
      vendedor: row.vendedor_financeiro, dataExpedicao: limparTexto(row.data_expedicao)
    } } : {}),
    codigo: row.codigo ?? null,
    numero: limparTexto(row.numero),
    qtdeVolume: row.qtde_volume ?? 0,
    codigoCarrada: row.codigo_carrada ?? null,
    observacao: limparTexto(row.observacao),
    empresa: row.empresa ?? null,
    saida: row.saida ?? null,
    pdv: row.pdv ?? null,
    entrega: limparTexto(row.entrega),
    observacaoEntrega: limparTexto(row.obs_entrega),
    observacaoPedido: limparTexto(row.obs_pedido),
    data: row.data ?? null,
    dataExpedicao: limparTexto(row.data_expedicao),
    total: Number(row.total ?? 0),
    vendedor: { nome: limparTexto(row.vendedor_nome) },
    cliente: {
      favorecido: row.favorecido ?? null,
      nome: limparTexto(row.cliente_nome),
      telefonePrincipal: limparTexto(row.cliente_telefone_principal),
      cidade: limparTexto(row.cliente_cidade),
      uf: limparTexto(row.cliente_uf)
    }
  }));
}

async function buscarItensDosPedidos(pedidos, tx, vinculo) {
  const ids = [...new Set(pedidos.map(p => p.chaveItens))];
  const porPedido = new Map(ids.map(id => [id, []]));
  if (!ids.length) return porPedido;
  const chave = vinculo.opcoes.carradasV2 ? 'T.NUMERO_PEDIDO' : 'T.SAIDA';
  const sql = `
    SELECT
      ${chave} AS CHAVE_ITENS,
      T.ITEM,
      T.DESCRICAO AS DESCRICAO_SAIDA,
      TRIM(COALESCE(I.DESCRICAO, '')) AS DESCRICAO_ITEM_ORIGINAL,
      T.QUANTIDADE,
      T.PRECO,
      T.SUBTOTALITEM
    FROM SAIDASITENS T
    LEFT JOIN ITENS I ON I.ITEM = T.ITEM
    WHERE ${chave} IN (${ids.map(() => '?').join(', ')})
      AND COALESCE(TRIM(UPPER(T.SITUACAO)), '') <> 'C'
    ORDER BY ${chave} NULLS FIRST, T.SEQUENCIA NULLS FIRST
  `;

  const rows = await tx.query(sql, ids, vinculo.opcoes);
  for (const row of rows) {
    const itens = porPedido.get(row.chave_itens);
    if (!itens) throw new Error('Itens incompatíveis com os pedidos da carrada.');
    itens.push({
      item: row.item ?? null,
      descricao: limparTexto(row.descricao_saida),
      descricaoOriginal: limparTexto(row.descricao_item_original),
      quantidade: Number(row.quantidade ?? 0),
      preco: Number(row.preco ?? 0),
      subtotal: Number(row.subtotalitem ?? 0)
    });
  }
  return porPedido;
}

async function buscarDetalheCarrada(codigo, tx = database, { comReferenciasFinanceiras = false } = {}) {
  const vinculo = vinculoDaCarrada(tx);
  let carrada, pedidos;
  if (comReferenciasFinanceiras && tx === database) {
    // Somente a leitura interna da matriz usa conexões independentes em
    // paralelo. O contrato público e transações explícitas mantêm sua ordem.
    [carrada, pedidos] = await Promise.all([
      buscarCarrada(codigo, tx),
      buscarPedidosDaCarrada(codigo, tx, vinculo, true)
    ]);
  } else {
    carrada = await buscarCarrada(codigo, tx);
    if (carrada) pedidos = await buscarPedidosDaCarrada(codigo, tx, vinculo, comReferenciasFinanceiras);
  }
  if (!carrada) return null;

  const itensPorPedido = await buscarItensDosPedidos(pedidos, tx, vinculo);
  const pedidosComItens = pedidos.map(({ chaveItens, referenciaFinanceira, ...pedido }) => ({
    ...pedido,
    itens: (itensPorPedido.get(chaveItens) || []).map(item => ({ ...item }))
  }));

  return {
    ...carrada,
    totalPedidos: pedidosComItens.length,
    pedidos: pedidosComItens,
    ...(comReferenciasFinanceiras ? { referenciasFinanceiras: pedidos.map(p => p.referenciaFinanceira) } : {})
  };
}

module.exports = {
  buscarVizinhas,
  listarReferenciasDaCarrada,
  listarPedidosPorCliente,
  listarPedidosPorData,
  listarPedidosPorNumero,
  listarCarradasDisponiveis,
  listarCarradas,
  listarSelecaoPedido,
  listarCarradasComResumoProducao,
  listarCarradasDetalhesProducao,
  buscarDetalheCarrada
};
