'use strict';

// Consultas do contrato legado executadas exclusivamente no PostgreSQL.
const database = require('./query');

const EMPRESA_PADRAO = -1;
const PDV_PADRAO = 0;
const EPSILON_TOTAL = 0.0001;

function limparTexto(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function normalizarInteiro(valor, nomeCampo) {
  const numero = Number(valor);

  if (!Number.isInteger(numero)) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return numero;
}

function normalizarInteiroPositivo(valor, nomeCampo) {
  const numero = Number(valor);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return numero;
}

function normalizarNumeroTexto(valor) {
  const texto = limparTexto(valor);

  if (!texto) {
    return '';
  }

  return texto;
}

function normalizarValorFiltro(valor, nomeCampo) {
  const texto = limparTexto(valor);

  if (!texto) {
    return null;
  }

  let numero;

  if (typeof valor === 'number') {
    numero = valor;
  } else {
    const textoOriginal = texto
      .replace(/\s+/g, '')
      .replace(/[^0-9,.-]/g, '');

    if (!textoOriginal) {
      throw new Error(`Campo inválido: ${nomeCampo}`);
    }

    const ultimaVirgula = textoOriginal.lastIndexOf(',');
    const ultimoPonto = textoOriginal.lastIndexOf('.');
    let textoNormalizado = textoOriginal;

    if (ultimaVirgula >= 0 && ultimoPonto >= 0) {
      const separadorDecimal = ultimaVirgula > ultimoPonto ? ',' : '.';
      const separadorMilhar = separadorDecimal === ',' ? '.' : ',';
      textoNormalizado = textoOriginal
        .split(separadorMilhar).join('')
        .replace(separadorDecimal, '.');
    } else if (ultimaVirgula >= 0) {
      textoNormalizado = textoOriginal.replace(/\./g, '').replace(',', '.');
    } else if (ultimoPonto >= 0) {
      const partes = textoOriginal.split('.');
      const casasFinais = partes[partes.length - 1].length;
      const pontosComoMilhar = partes.length > 2 || casasFinais === 3;
      textoNormalizado = pontosComoMilhar ? partes.join('') : textoOriginal;
    }

    numero = Number(textoNormalizado);
  }

  if (!Number.isFinite(numero) || numero < 0) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return Number(numero.toFixed(2));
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

function normalizarDataISO(valor, nomeCampo) {
  const texto = limparTexto(valor);

  if (!texto) {
    return null;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return new Date(`${texto}T00:00:00`);
}

function mapPedido(row) {
  return {
    empresa: row.empresa ?? EMPRESA_PADRAO,
    saida: row.saida ?? null,
    pdv: row.pdv ?? PDV_PADRAO,
    numero: limparTexto(row.numero),
    data: row.data ?? null,
    total: Number(row.total ?? 0),
    desconto: Number(row.desconto ?? 0),
    observacao: limparTexto(row.obs),
    favorecido: row.favorecido ?? null,
    vendedor: row.vendedor ?? null,
    cliente: {
      favorecido: row.favorecido ?? null,
      nome: limparTexto(row.cliente_nome),
      cidade: limparTexto(row.cliente_cidade),
      uf: limparTexto(row.cliente_uf),
      telefone1: limparTexto(row.cliente_telefone1 || row.cliente_telefone_principal),
      telefonePrincipal: limparTexto(row.cliente_telefone1 || row.cliente_telefone_principal)
    },
    vendedorInfo: {
      favorecido: row.vendedor ?? null,
      nome: limparTexto(row.vendedor_nome)
    }
  };
}

function mapPagamento(row) {
  const valor = Number(row.valor ?? 0);
  const condicao = limparTexto(row.condicao).toUpperCase();
  const pago = limparTexto(row.pago).toUpperCase();

  return {
    codigo: row.codigo ?? null,
    versaoOperacao: row.versao_operacao ?? null,
    codVenda: row.cod_venda ?? null,
    empresa: row.empresa ?? null,
    saida: row.saida ?? null,
    pdv: row.pdv ?? null,
    condicao,
    tipoLabel: condicao === 'C' ? 'Cheque' : condicao === 'V' ? 'À vista' : condicao,
    dataVencimento: row.data_vencimento ?? null,
    pago,
    situacaoLabel: pago === 'S' ? 'Pago' : pago === 'N' ? 'Pendente' : condicao==='C'&&pago==='C'?'Encaminhado':condicao==='C'&&pago==='D'?'Devolvido':pago,
    dataPgto: row.data_pgto ?? null,
    valor,
    titularCheque: limparTexto(row.titular_cheque),
    observacao: limparTexto(row.observacao),
    numeroCheque: limparTexto(row.numero_cheque)
  };
}

function mapPagamentoRealizado(row) {
  return {
    codigo: row.codigo ?? null,
    dataPagamento: row.data_pgto ?? null,
    valor: Number(row.valor ?? 0),
    numeroPedido: limparTexto(row.numero_pedido),
    nomeCliente: limparTexto(row.nome_cliente),
    favorecido: row.favorecido ?? null,
    empresa: row.empresa ?? null,
    saida: row.saida ?? null,
    pdv: row.pdv ?? null
  };
}

async function listarPagamentosRealizados(filtros = {}) {
  const dataInicial = normalizarDataISO(filtros.dataInicial || filtros.data_inicial, 'dataInicial');
  const dataFinal = normalizarDataISO(filtros.dataFinal || filtros.data_final, 'dataFinal');
  const cliente = limparTexto(filtros.cliente || filtros.nomeCliente || filtros.nome_cliente);
  const valorInicial = normalizarValorFiltro(
    filtros.valorInicial ?? filtros.valor_inicial,
    'valorInicial'
  );
  const valorFinal = normalizarValorFiltro(
    filtros.valorFinal ?? filtros.valor_final,
    'valorFinal'
  );

  if (dataInicial && dataFinal && dataInicial > dataFinal) {
    throw new Error('A data inicial não pode ser maior que a data final.');
  }

  if (valorInicial !== null && valorFinal !== null && valorInicial > valorFinal) {
    throw new Error('O valor inicial não pode ser maior que o valor final.');
  }

  const condicoes = [
    "UPPER(TRIM(COALESCE(GVP.PAGO, ''))) = 'S'",
    'GVP.DATA_PGTO IS NOT NULL'
  ];
  const parametros = [];

  if (dataInicial) {
    condicoes.push('CAST(GVP.DATA_PGTO AS DATE) >= CAST(? AS DATE)');
    parametros.push(dataInicial);
  }

  if (dataFinal) {
    condicoes.push('CAST(GVP.DATA_PGTO AS DATE) <= CAST(? AS DATE)');
    parametros.push(dataFinal);
  }

  if (cliente) {
    condicoes.push("UPPER(TRIM(COALESCE(F.NOME, ''))) LIKE ? ESCAPE ''");
    parametros.push(`%${cliente.toUpperCase()}%`);
  }

  if (valorInicial !== null) {
    condicoes.push('GVP.VALOR >= ?');
    parametros.push(valorInicial);
  }

  if (valorFinal !== null) {
    condicoes.push('GVP.VALOR <= ?');
    parametros.push(valorFinal);
  }

  const sql = `
    SELECT
      GVP.CODIGO,
      GVP.DATA_PGTO,
      GVP.VALOR,
      GVP.EMPRESA,
      GVP.SAIDA,
      GVP.PDV,
      COALESCE(S.NUMERO, GV.NUMERO, '') AS NUMERO_PEDIDO,
      COALESCE(S.FAVORECIDO, GV.FAVORECIDO) AS FAVORECIDO,
      TRIM(COALESCE(F.NOME, '')) AS NOME_CLIENTE
    FROM GEORGE_VENDAS_PGTO GVP
    LEFT JOIN GEORGE_VENDAS GV
      ON GV.CODIGO = GVP.COD_VENDA
    LEFT JOIN SAIDAS S
      ON S.EMPRESA = GVP.EMPRESA
     AND S.SAIDA = GVP.SAIDA
     AND S.PDV = GVP.PDV
    LEFT JOIN FAVORECIDOS F
      ON F.FAVORECIDO = COALESCE(S.FAVORECIDO, GV.FAVORECIDO)
    WHERE ${condicoes.join('\n      AND ')}
    ORDER BY GVP.DATA_PGTO DESC NULLS LAST, GVP.CODIGO DESC NULLS LAST
  `;

  const rows = await database.query(sql, parametros);
  return rows.map(mapPagamentoRealizado);
}

async function listarPedidosPorCliente(favorecido) {
  const favorecidoId = normalizarInteiroPositivo(favorecido, 'favorecido');
  const v2 = database.projecaoV2Ativa?.() === true;

  const sql = `
    SELECT
      ${v2 ? 'S.CHAVE_PEDIDO_V2,' : ''}
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.DESCONTO,
      S.OBS,
      S.FAVORECIDO,
      S.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE1,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    WHERE S.FAVORECIDO = ?
      AND S.EMPRESA = ?
      AND S.PDV = ?
      AND S.SITUACAO <> 'C'
    ORDER BY S.DATA DESC NULLS LAST, S.SAIDA DESC NULLS LAST
  `;

  const rows = await database.query(sql, [favorecidoId, EMPRESA_PADRAO, PDV_PADRAO], {
    porFavorecidoPedido: true, chavePedidoV2: v2, leituraCompacta: true
  });
  const pedidos = rows.map(row => ({ ...mapPedido(row), chavePedidoV2: row.chave_pedido_v2 }));
  const resumidos = await enriquecerPedidosComResumo(pedidos, database, { conferirVenda: v2 });
  return resumidos.map(({ chavePedidoV2, ...pedido }) => pedido);
}

async function listarPedidosPorData(data) {
  const dataConsulta = formatarDataConsulta(data);

  const sql = `
    SELECT
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.DESCONTO,
      S.OBS,
      S.FAVORECIDO,
      S.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE1,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    WHERE CAST(S.DATA AS DATE) = CAST(? AS DATE)
      AND S.EMPRESA = ?
      AND S.PDV = ?
      AND S.SITUACAO <> 'C'
    ORDER BY S.NUMERO NULLS FIRST
  `;

  const rows = await database.query(sql, [dataConsulta, EMPRESA_PADRAO, PDV_PADRAO]);
  const pedidos = rows.map(mapPedido);
  return enriquecerPedidosComResumo(pedidos);
}

async function listarPedidosPorNumero(numero) {
  const texto = normalizarNumeroTexto(numero);

  if (!texto) {
    return [];
  }

  const v2 = database.projecaoV2Ativa?.() === true;
  const sql = `
    SELECT
      ${v2 ? "S.CHAVE_PEDIDO_V2," : ""}
      S.EMPRESA,
      S.SAIDA,
      S.PDV,
      S.NUMERO,
      S.DATA,
      S.TOTAL,
      S.DESCONTO,
      S.OBS,
      S.FAVORECIDO,
      S.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE1,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME
    FROM SAIDAS S
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = S.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = S.VENDEDOR
    WHERE S.EMPRESA = ?
      AND S.PDV = ?
      AND S.SITUACAO <> 'C'
      AND UPPER(S.NUMERO) LIKE ? ESCAPE ''
    ORDER BY S.NUMERO NULLS FIRST
  `;

  const rows = await database.query(sql, [EMPRESA_PADRAO, PDV_PADRAO, `${texto.toUpperCase()}%`], {
    carradasV2: v2 ? 'pedidos-financeiro' : null, leituraCompacta: true
  });
  const pedidos = rows.map(row => v2 ? { ...mapPedido(row), chavePedidoV2: row.chave_pedido_v2 } : mapPedido(row));
  const resumidos = await enriquecerPedidosComResumo(pedidos);
  return resumidos.map(({ chavePedidoV2, ...pedido }) => pedido);
}

// Só para converter favoritos antigos antes de servir a página. Não carregar
// clientes, saldos nem pagamentos durante o redirecionamento.
async function numeroDoLinkAntigo({ empresa, saida, pdv }, tx = database) {
  if (![empresa, saida, pdv].every(v => typeof v === 'string' && /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v))) ||
      Number(saida) <= 0) return null;
  const rows = await tx.query(
    'SELECT T.NUMERO, T.EMPRESA, T.PDV FROM SAIDAS T WHERE T.SAIDA = ?',
    [Number(saida)], { porSaidaPedido: true, leituraCompacta: true }
  );
  const exatos = rows.filter(row => row.empresa === Number(empresa) && row.pdv === Number(pdv));
  return exatos.length === 1 ? limparTexto(exatos[0].numero) || null : null;
}

// O número comercial é texto e pode se repetir no histórico. A chave V2
// só pode vir do cabeçalho encontrado, nunca da conversão do número exibido.
async function buscarCabecalhosPagamento({ numero, empresa = EMPRESA_PADRAO, saida, pdv = PDV_PADRAO }, tx) {
  const porNumeroExato = numero !== undefined && saida === undefined;
  const v2 = tx.projecaoV2Ativa?.() === true;
  const porSaidaPedido = !porNumeroExato && v2;
  let filtro, parametros, empresaId, pdvId;
  if (porNumeroExato) {
    const texto = normalizarNumeroTexto(numero);
    if (!texto) return [];
    filtro = 'TRIM(T.NUMERO) = ?';
    parametros = [texto];
  } else {
    empresaId = normalizarInteiro(empresa, 'empresa');
    const saidaId = normalizarInteiroPositivo(saida, 'saida');
    pdvId = normalizarInteiro(pdv, 'pdv');
    filtro = porSaidaPedido ? 'T.SAIDA = ?' : 'T.EMPRESA = ? AND T.SAIDA = ? AND T.PDV = ?';
    parametros = porSaidaPedido ? [saidaId] : [empresaId, saidaId, pdvId];
  }

  const sql = `
    SELECT
      ${v2 ? 'T.CHAVE_PEDIDO_V2,' : ''}
      T.EMPRESA, T.SAIDA, T.PDV, T.NUMERO, T.DATA, T.TOTAL, T.DESCONTO,
      T.OBS, T.FAVORECIDO, T.VENDEDOR,
      TRIM(COALESCE(F.NOME, '')) AS CLIENTE_NOME,
      TRIM(COALESCE(F.CIDADE, '')) AS CLIENTE_CIDADE,
      TRIM(COALESCE(F.UF, '')) AS CLIENTE_UF,
      TRIM(COALESCE(F.FONE1, '')) AS CLIENTE_TELEFONE1,
      TRIM(COALESCE(V.NOME, '')) AS VENDEDOR_NOME
    FROM SAIDAS T
    LEFT JOIN FAVORECIDOS F ON F.FAVORECIDO = T.FAVORECIDO
    LEFT JOIN FAVORECIDOS V ON V.FAVORECIDO = T.VENDEDOR
    WHERE ${filtro}
  `;
  const rows = await tx.query(sql, parametros, {
    porNumeroExato, porSaidaPedido, chavePedidoV2: v2, leituraCompacta: true
  });
  // A projeção por saída aceita apenas um parâmetro. Conferir os demais
  // componentes antes de usar qualquer dado financeiro de um link antigo.
  return porSaidaPedido ? rows.filter(r => r.empresa === empresaId && r.pdv === pdvId) : rows;
}

// Consulta o conjunto de pagamentos uma vez para toda a lista. Os dois ramos
// são disjuntos: chaves completas usam a referência direta; uma chave parcial
// usa o pareamento histórico. Isso permite hash joins sem índices de negócio.
async function listarPagamentosEmLote(pedidos, tx = database, { conferirVenda = false } = {}) {
  if (!pedidos.length) return [];
  // Quando a carrada já identificou a chave operacional, o índice localiza os
  // pagamentos diretos. A validação da origem e o ramo histórico permanecem.
  const porChaveV2 = tx.projecaoV2Ativa?.() && pedidos.every(p => Number.isInteger(p.chavePedidoV2));
  // Alguns totais importados têm resíduos de ponto flutuante. Só aceite
  // equivalência em centavos com vínculo auditado para este pedido e cliente.
  const vendaAuditada = porChaveV2 && conferirVenda;
  // Sem chave V2, o plano precisa comparar empresa, saída e PDV juntos.
  // Materialize somente as referências, sem excluir pagamentos históricos.
  const agruparOrigens = !porChaveV2 && pedidos.length > 1;
  const referencias = pedidos.map((pedido, indice) => ({
    indice,
    chave_v2: porChaveV2 ? pedido.chavePedidoV2 : undefined,
    empresa: Number(pedido.empresa),
    saida: Number(pedido.saida),
    pdv: Number(pedido.pdv),
    numero: pedido.numero,
    data: pedido.data,
    favorecido: Number(pedido.favorecido ?? -9),
    vendedor: Number(pedido.vendedor ?? -9),
    total: Number(pedido.total ?? 0)
  }));
  const sql = `
    WITH referencias AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset(?::jsonb) AS p(
        indice integer, chave_v2 integer, empresa integer, saida integer, pdv integer,
        numero text, data date, favorecido integer, vendedor integer, total numeric
      )
    ), ${agruparOrigens ? `origens_pagamentos AS MATERIALIZED (
      SELECT CODIGO, EMPRESA, SAIDA, PDV FROM GEORGE_VENDAS_PGTO
    ),` : ''} correspondencias AS (
      SELECT r.INDICE, gvp.CODIGO
      FROM referencias r
      JOIN ${agruparOrigens ? 'origens_pagamentos' : 'GEORGE_VENDAS_PGTO'} gvp
        ON ${porChaveV2 ? 'gvp.NUMERO_PEDIDO = r.CHAVE_V2 AND' : ''}
           gvp.EMPRESA = r.EMPRESA AND gvp.SAIDA = r.SAIDA AND gvp.PDV = r.PDV
      UNION ALL
      SELECT r.INDICE, gvp.CODIGO
      FROM referencias r
      JOIN GEORGE_VENDAS gv
        ON gv.NUMERO = r.NUMERO AND gv.DATA = r.DATA
       AND COALESCE(gv.FAVORECIDO, -9) = r.FAVORECIDO
       AND COALESCE(gv.VENDEDOR, -9) = r.VENDEDOR
      JOIN GEORGE_VENDAS_PGTO gvp ON gvp.COD_VENDA = gv.CODIGO
      WHERE (gvp.EMPRESA IS NULL OR gvp.SAIDA IS NULL OR gvp.PDV IS NULL)
        AND (ABS(COALESCE(gv.TOTAL, 0) - r.TOTAL) < ?
          ${vendaAuditada ? `OR (gvp.NUMERO_PEDIDO = r.CHAVE_V2
            AND gvp.CLIENTE_VENDA_CONFIRMADO = r.FAVORECIDO
            AND ROUND(gv.TOTAL::numeric, 2) = ROUND(r.TOTAL, 2))` : ''})
    )
    SELECT r.INDICE AS PEDIDO_INDICE,
      GVP.CODIGO, GVP.COD_VENDA, GVP.EMPRESA, GVP.SAIDA, GVP.PDV,
      GVP.CONDICAO, GVP.DATA_VENCIMENTO, GVP.PAGO, GVP.DATA_PGTO,
      GVP.VALOR, GVP.TITULAR_CHEQUE, GVP.OBSERVACAO, GVP.NUMERO_CHEQUE, GVP.VERSAO_OPERACAO
    FROM correspondencias r
    JOIN GEORGE_VENDAS_PGTO GVP ON GVP.CODIGO = r.CODIGO
    ORDER BY r.INDICE NULLS FIRST,
      COALESCE(GVP.DATA_PGTO, GVP.DATA_VENCIMENTO) DESC NULLS LAST,
      GVP.CODIGO DESC NULLS LAST
  `;
  const rows = await tx.query(sql, [JSON.stringify(referencias), EPSILON_TOTAL], {
    carradasV2: porChaveV2 ? 'indicadores' : null,
    vendaAuditada,
    leituraCompacta: porChaveV2 || agruparOrigens
  });
  const porPedido = pedidos.map(() => []);
  for (const row of rows) {
    const indice = Number(row.pedido_indice);
    if (!Number.isInteger(indice) || !porPedido[indice]) {
      throw new Error('Resposta de pagamentos incompatível com os pedidos consultados.');
    }
    porPedido[indice].push(mapPagamento(row));
  }
  return porPedido;
}

async function listarPagamentosDoPedido(pedido, tx = database) {
  return (await listarPagamentosEmLote([pedido], tx))[0];
}

function montarResumo(pedido, pagamentos) {
  const totalVenda = Number(pedido.total ?? 0);
  const totalPago = pagamentos.reduce((acc, pagamento) => acc + Number(pagamento.valor ?? 0), 0);
  const saldo = Number((totalVenda - totalPago).toFixed(2));
  const excedente = totalPago > totalVenda ? Number((totalPago - totalVenda).toFixed(2)) : 0;

  return {
    totalVenda: Number(totalVenda.toFixed(2)),
    totalPago: Number(totalPago.toFixed(2)),
    saldoRestante: saldo,
    excedente,
    quantidadePagamentos: pagamentos.length
  };
}

async function enriquecerPedidosComResumo(pedidos, tx = database, opcoes) {
  if (!Array.isArray(pedidos) || !pedidos.length) return [];
  const pagamentos = await listarPagamentosEmLote(pedidos, tx, opcoes);
  return pedidos.map((pedido, indice) => ({
    ...pedido,
    ...montarResumo(pedido, pagamentos[indice])
  }));
}

async function buscarDetalhePedidoComPagamentos(filtros, tx = database) {
  const rows = await buscarCabecalhosPagamento(filtros, tx);
  if (!rows.length) return null;
  if (rows.length > 1) {
    if (filtros.saida !== undefined) throw Object.assign(new Error('Referência de pedido ambígua.'), { statusCode: 409 });
    return { opcoes: await enriquecerPedidosComResumo(rows.map(mapPedido), tx) };
  }
  const pedido = mapPedido(rows[0]);
  const referencia = { ...pedido, chavePedidoV2: rows[0].chave_pedido_v2 };
  let pagamentos = await listarPagamentosDoPedido(referencia, tx);
  if(process.env.PAGAMENTOS_V2_AUDITORIA==='1' && tx===database){
    try{
      const pool=require('../../../../db/connection');
      const mapa=await pool.query('SELECT numero_pedido FROM erp_operacional.mapa_numero_pedido WHERE empresa_origem=$1 AND saida_origem=$2 AND pdv_origem=$3',[pedido.empresa,pedido.saida,pedido.pdv]);
      if(mapa.rowCount===1){
        const novo=await require('../../pedidos/pagamentos-v2-leitura.service').consultar(mapa.rows[0].numero_pedido);
        const chave=lista=>lista.map(p=>JSON.stringify([Number(p.codigo),Math.round(Number(p.valor)*100),limparTexto(p.pago),limparTexto(p.condicao)])).sort().join('|');
        const igual=Boolean(novo && chave(novo.pagamentos)===chave(pagamentos));
        console.log('[pagamentos-v2-comparacao]',igual?'igual':'divergente');
        if(igual && !novo.revisaoPendente && process.env.PAGAMENTOS_V2_LEITURA==='1'){
          const porCodigo=new Map(novo.pagamentos.map(p=>[p.codigo,p]));
          pagamentos=pagamentos.map(p=>({...p,valor:Number(porCodigo.get(p.codigo).valor)}));
        }
      }
    }catch(_){console.warn('[pagamentos-v2-comparacao] falha');}
  }

  return {
    pedido,
    pagamentos,
    resumo: montarResumo(pedido, pagamentos)
  };
}

module.exports = {
  numeroDoLinkAntigo,
  enriquecerPedidosComResumo,
  listarPagamentosRealizados,
  listarPedidosPorCliente,
  listarPedidosPorData,
  listarPedidosPorNumero,
  buscarDetalhePedidoComPagamentos
};

