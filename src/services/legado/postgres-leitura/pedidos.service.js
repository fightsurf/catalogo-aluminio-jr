'use strict';

// Consultas do contrato legado executadas exclusivamente no PostgreSQL.
const database = require('./query');

function textoOuVazio(valor) {
  return String(valor || '').trim();
}

function normalizarInteiroPositivo(valor, nomeCampo) {
  const numero = Number.parseInt(valor, 10);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return numero;
}

function mapPedidoBase(row) {
  return {
    idMestre: row.IDMESTRE ?? row.idmestre,
    saida: row.SAIDA ?? row.saida ?? row.IDMESTRE ?? row.idmestre,
    numero: row.NUMERO ?? row.numero,
    data: row.DATA ?? row.data,
    dataExpedicao: row.DATA_EXPEDICAO ?? row.data_expedicao ?? row.CAMPO01 ?? row.campo01 ?? null,
    total: Number(row.TOTAL ?? row.total ?? 0),
    obs: row.OBS ?? row.obs,
    empresa: row.EMPRESA ?? row.empresa ?? -1,
    pdv: row.PDV ?? row.pdv ?? 0,
    situacao: row.SITUACAO ?? row.situacao ?? '',
    motivoCancelamento: row.MOTIVOCANCELAMENTO ?? row.motivocancelamento ?? '',
    funcCancelamento: row.FUNCCANCELAMENTO ?? row.funccancelamento ?? null,
    dataCancelamento: row.DATACANCELAMENTO ?? row.datacancelamento ?? null,
    volumes: Number(row.VOLUMES ?? row.volumes ?? 0),
    vendedor: {
      favorecido: row.VENDEDOR ?? row.vendedor,
      nome: row.V_NOME ?? row.v_nome
    },
    cliente: {
      favorecido: row.FAVORECIDO ?? row.favorecido ?? null,
      nome: row.F_NOME ?? row.f_nome,
      cidade: row.F_CIDADE ?? row.f_cidade,
      uf: row.F_UF ?? row.f_uf,
      telefonePrincipal: row.F_TELEFONE_PRINCIPAL ?? row.f_telefone_principal
    }
  };
}

function mapItemPedido(row) {
  const quantidade = Number(row.QUANTIDADE ?? row.quantidade ?? 0);
  const preco = Number(row.PRECO ?? row.preco ?? 0);
  const subtotal = Number(row.SUBTOTALITEM ?? row.subtotalitem ?? quantidade * preco);

  return {
    saidaItem: row.SAIDAITEM ?? row.saidaitem ?? null,
    sequencia: row.SEQUENCIA ?? row.sequencia ?? null,
    item: row.ITEM ?? row.item ?? null,
    descricao: row.DESCRICAO ?? row.descricao,
    quantidade,
    preco,
    subtotal
  };
}

function mapCarradaAtual(row) {
  if (!row) {
    return null;
  }

  const codigo = row.CODIGO ?? row.codigo;
  if (!codigo) {
    return null;
  }

  return {
    codigo,
    data: row.DATA ?? row.data ?? null,
    descricao: textoOuVazio(row.DESCRICAO ?? row.descricao)
  };
}

async function buscarCarradaAtualDoPedido(numeroPedido, executor = database) {
  const numero = textoOuVazio(numeroPedido);

  if (!numero) {
    return null;
  }

  const rows = await executor.query(
    `
      SELECT
        G.CODIGO,
        G.DATA,
        TRIM(COALESCE(G.MOTORISTA, '')) AS DESCRICAO
      FROM GEORGE_CARRADA_PEDIDOS GCP
      INNER JOIN GEORGE_CARRADA G
        ON G.CODIGO = GCP.CODIGO_CARRADA
      WHERE GCP.NUMERO = ?
      ORDER BY G.CODIGO DESC NULLS LAST
      LIMIT 1
    `,
    [numero], { leituraCompacta: true }
  );

  return mapCarradaAtual(rows[0]);
}

async function consultarCabecalhos(filtros = {}, { referenciaFinanceira = false, numeroExato = false } = {}) {
  const numero = textoOuVazio(filtros.numero);
  const cliente = textoOuVazio(filtros.cliente);
  const data = textoOuVazio(filtros.data);

  const porNumeroPedido = !numeroExato && /^\d{6,}$/.test(numero);
  const chavePedidoV2 = referenciaFinanceira && (porNumeroPedido || numeroExato) && database.projecaoV2Ativa?.() === true;
  let sql = `
    SELECT
      ${chavePedidoV2 ? 'T.CHAVE_PEDIDO_V2,' : ''}
      T.SAIDA AS IDMESTRE,
      T.SAIDA,
      T.EMPRESA,
      T.PDV,
      T.NUMERO,
      T.DATA,
      T.CAMPO01 AS DATA_EXPEDICAO,
      T.TOTAL,
      T.OBS,
      T.VENDEDOR,
      T.FAVORECIDO,
      T.SITUACAO,
      T.MOTIVOCANCELAMENTO,
      T.FUNCCANCELAMENTO,
      T.DATACANCELAMENTO,
      T.VOLUMES,
      F.NOME AS F_NOME,
      F.RAZAO AS F_RAZAO,
      F.CIDADE AS F_CIDADE,
      F.UF AS F_UF,
      F.FONE1 AS F_TELEFONE_PRINCIPAL,
      V.NOME AS V_NOME
    FROM SAIDAS T
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = T.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = T.VENDEDOR
    WHERE T.TIPOPADRAO = 1
  `;

  const params = [];

  if (numero) {
    sql += numeroExato ? ' AND TRIM(T.NUMERO) = ? ' : " AND UPPER(T.NUMERO) LIKE ? ESCAPE '' ";
    params.push(numeroExato ? numero : `${numero.toUpperCase()}%`);
  }

  if (cliente) {
    sql += ` AND (
      UPPER(F.NOME) LIKE ? ESCAPE ''
      OR UPPER(COALESCE(F.RAZAO, '')) LIKE ? ESCAPE ''
    ) `;
    params.push(`%${cliente.toUpperCase()}%`);
    params.push(`%${cliente.toUpperCase()}%`);
  }

  if (data) {
    sql += ` AND CAST(T.DATA AS DATE) = CAST(? AS DATE) `;
    params.push(data);
  }

  sql += ` ORDER BY T.DATA DESC NULLS LAST, T.NUMERO DESC NULLS LAST`;

  return database.query(sql, params, { porNumeroPedido, porNumeroExato: numeroExato, chavePedidoV2, leituraCompacta: true });
}

async function pesquisarPedidos(filtros = {}, options = {}) {
  return consultarCabecalhos(filtros, options);
}

// Links diretos não usam LIKE, completamento por prefixo ou filtros de pesquisa.
// O resultado pode conter mais de uma identidade histórica; o chamador decide.
async function consultarPorNumeroExato(numero) {
  const texto = textoOuVazio(numero);
  if (!texto) throw Object.assign(new Error('Informe o número do pedido.'), { status: 400 });
  return consultarCabecalhos({ numero: texto }, { numeroExato: true, referenciaFinanceira: true });
}

// Somente após o cabeçalho confirmar o identificador e o número nesta mesma
// abertura. Não relê SAIDAS para descobrir novamente o número da carrada.
async function buscarItensDaReferencia(idMestre, numero) {
  const [itens, carradaAtual] = await Promise.all([
    buscarItensPedido(idMestre),
    buscarCarradaAtualDoPedido(numero)
  ]);
  return { itens, carradaAtual };
}

async function buscarPedidoPorId(idMestre, executor = database) {
  const id = normalizarInteiroPositivo(idMestre, 'idMestre');

  const sql = `
    SELECT
      T.SAIDA AS IDMESTRE,
      T.SAIDA,
      T.EMPRESA,
      T.PDV,
      T.NUMERO,
      T.DATA,
      T.CAMPO01 AS DATA_EXPEDICAO,
      T.TOTAL,
      T.OBS,
      T.VENDEDOR,
      T.FAVORECIDO,
      T.SITUACAO,
      T.MOTIVOCANCELAMENTO,
      T.FUNCCANCELAMENTO,
      T.DATACANCELAMENTO,
      T.VOLUMES,
      F.NOME AS F_NOME,
      F.RAZAO AS F_RAZAO,
      F.CIDADE AS F_CIDADE,
      F.UF AS F_UF,
      F.FONE1 AS F_TELEFONE_PRINCIPAL,
      V.NOME AS V_NOME
    FROM SAIDAS T
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = T.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = T.VENDEDOR
    WHERE T.SAIDA = ?
  `;

  const rows = await executor.query(sql, [id], { porSaidaPedido: true, leituraCompacta: true });
  return rows[0] || null;
}

async function buscarItensPedido(idMestre, executor = database) {
  const id = normalizarInteiroPositivo(idMestre, 'idMestre');

  const sql = `
    SELECT
      T.SAIDAITEM,
      T.SEQUENCIA,
      T.ITEM,
      T.DESCRICAO,
      T.QUANTIDADE,
      T.PRECO,
      T.SUBTOTALITEM
    FROM SAIDASITENS T
    WHERE T.SAIDA = ?
    ORDER BY T.SEQUENCIA NULLS FIRST
  `;

  const rows = await executor.query(sql, [id], { porSaidaPedido: true, leituraCompacta: true });
  return rows.map(mapItemPedido);
}

function criarDataLimiteCarradasDisponiveis(diasParaTras = 15) {
  const data = new Date();
  data.setHours(0, 0, 0, 0);
  data.setDate(data.getDate() - diasParaTras);
  return data;
}

async function listarCarradasDisponiveisParaPedido(idMestre, executor = database) {
  const pedidoRow = await buscarPedidoPorId(idMestre, executor);

  if (!pedidoRow) {
    throw new Error('Pedido não encontrado.');
  }

  const pedido = mapPedidoBase(pedidoRow);
  const carradaAtual = await buscarCarradaAtualDoPedido(pedido.numero, executor);
  const dataLimite = criarDataLimiteCarradasDisponiveis(15);

  const rows = await executor.query(
    `
      SELECT
        G.CODIGO,
        G.DATA,
        TRIM(COALESCE(G.MOTORISTA, '')) AS DESCRICAO
      FROM GEORGE_CARRADA G
      WHERE G.DATA >= ?
      ORDER BY G.DATA ASC NULLS FIRST, G.CODIGO ASC NULLS FIRST
    `,
    [dataLimite]
  );

  const carradas = rows
    .map(mapCarradaAtual)
    .filter(Boolean);

  if (carradaAtual && !carradas.some((item) => Number(item.codigo) === Number(carradaAtual.codigo))) {
    carradas.unshift(carradaAtual);
  }

  return {
    carradaAtual,
    carradas
  };
}

async function buscarDetalheEdicaoPedido(idMestre, executor = database, { somenteItens = false } = {}) {
  // /itens não devolve cliente, vendedor ou outros dados do cabeçalho.
  // Para números usuais, localize a carrada e os itens sem reler cadastros.
  // O caminho anterior continua para números incomuns e identidades ambíguas.
  if (somenteItens && executor === database) {
    const id = normalizarInteiroPositivo(idMestre, 'idMestre');
    const sql = `
      SELECT T.NUMERO, C.CODIGO, C.DATA, C.DESCRICAO
      FROM SAIDAS T
      LEFT JOIN LATERAL (
        SELECT G.CODIGO, G.DATA, TRIM(COALESCE(G.MOTORISTA, '')) AS DESCRICAO
        FROM GEORGE_CARRADA_PEDIDOS GCP
        INNER JOIN GEORGE_CARRADA G ON G.CODIGO = GCP.CODIGO_CARRADA
        WHERE GCP.NUMERO = TRIM(T.NUMERO) AND TRIM(T.NUMERO) <> ''
        ORDER BY G.CODIGO DESC NULLS LAST LIMIT 1
      ) C ON TRUE
      WHERE T.SAIDA = ?
    `;
    const [rows, itens] = await Promise.all([
      executor.query(sql, [id], { porSaidaPedido: true, leituraCompacta: true }),
      buscarItensPedido(id, executor)
    ]);
    if (!rows.length) return null;
    if (rows.length === 1 && /^ *\d+ *$/.test(String(rows[0].numero ?? ''))) {
      return { itens, carradaAtual: mapCarradaAtual(rows[0]) };
    }
  }
  const pedidoRow = await buscarPedidoPorId(idMestre, executor);
  if (!pedidoRow) return null;
  const pedido = mapPedidoBase(pedidoRow);
  const [itens, carradaAtual] = executor === database
    ? await Promise.all([
        buscarItensPedido(idMestre, executor),
        buscarCarradaAtualDoPedido(pedido.numero, executor)
      ])
    : [await buscarItensPedido(idMestre, executor), await buscarCarradaAtualDoPedido(pedido.numero, executor)];
  return { ...pedido, carradaAtual, itens };
}

module.exports = {
  pesquisarPedidos,
  consultarPorNumeroExato,
  buscarItensDaReferencia,
  buscarPedidoPorId,
  buscarDetalheEdicaoPedido,
  buscarItensPedido,
  listarCarradasDisponiveisParaPedido,
  mapPedidoBase
};
