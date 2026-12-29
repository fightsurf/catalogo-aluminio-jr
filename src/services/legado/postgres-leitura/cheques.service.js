'use strict';
// Leitura PostgreSQL; sem fallback para a ponte da fábrica.
const db = require('./query');
const crypto = require('node:crypto');

function limparTexto(valor) {
  if (valor === undefined || valor === null) return '';
  return String(valor).trim();
}

function inteiroOpcional(valor, nomeCampo) {
  const texto = limparTexto(valor);
  if (!texto) return null;
  const numero = Number(texto);
  if (!Number.isInteger(numero)) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }
  return numero;
}

function numeroOpcional(valor, nomeCampo) {
  const texto = limparTexto(valor).replace(',', '.');
  if (!texto) return null;
  const numero = Number(texto);
  if (!Number.isFinite(numero)) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }
  return numero;
}

function dataOpcional(valor, nomeCampo) {
  const texto = limparTexto(valor);
  if (!texto) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }
  const parsed = new Date(`${texto}T00:00:00Z`);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== texto) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }
  return texto;
}

function mapCheque(row) {
  const aberto = limparTexto(row.pago)==='N' && row.data_pgto==null && row.cheque_encaminha_cod==null && Boolean(row.favorecido);
  const historico = row.cod_venda!=null && row.historico_encaminhavel===true && Boolean(row.vendedor);
  const nativo = row.cod_venda==null && Boolean(row.versao_operacao && (row.numero||row.classificacao_v2==='financeiro_cliente'));
  const encaminhavel = aberto && (historico || nativo) && Number.isSafeInteger(Math.round(Number(row.valor)*100)) && Number(row.valor)>0;
  // Token de concorrência exclusivo para encaminhamento histórico; não
  // transforma uma cópia histórica em pagamento editável ou liquidável.
  let versaoEncaminhamento = encaminhavel ? row.versao_operacao : null;
  if (encaminhavel && historico && !versaoEncaminhamento) {
    const h=crypto.createHash('sha256').update(JSON.stringify(['historico-encaminhamento-v1',row.codigo,row.cod_venda,Math.round(Number(row.valor)*100)])).digest('hex');
    versaoEncaminhamento=h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20,32);
  }
  return {
    codigo: row.codigo ?? null,
    versaoOperacao: row.versao_operacao ?? null,
    versaoEncaminhamento: versaoEncaminhamento ?? null,
    disponivelEncaminhamento: Boolean(encaminhavel),
    codVenda: row.cod_venda ?? null,
    classificacao:row.classificacao_v2??null,
    condicao: limparTexto(row.condicao),
    dataVencimento: row.data_vencimento ?? null,
    pago: limparTexto(row.pago),
    dataPgto: row.data_pgto ?? null,
    valor: Number(row.valor ?? 0),
    titularCheque: limparTexto(row.titular_cheque),
    numeroCheque: limparTexto(row.numero_cheque),
    numeroPedido: limparTexto(row.numero),
    cliente: limparTexto(row.favorecido),
    clienteId: row.cliente_id ?? null,
    vendedor: limparTexto(row.vendedor),
    fornecedorEncaminhamento: limparTexto(row.fornecedor_encaminhamento),
    chequeEncaminhaCod: row.cheque_encaminha_cod ?? null,
    chequeEncaminhadoDescricao: limparTexto(row.cheque_encaminhado_descricao),
    chequeEncaminhadoData: row.cheque_encaminhado_data ?? null
  };
}

async function listarCheques(filtros = {},tx=db) {
  const condicoes = ["UPPER(TRIM(COALESCE(GVP.CONDICAO, ''))) = 'C'"];
  const parametros = [];
  // A listagem de estoque reproduz o INNER JOIN da consulta
  // getChequesDisponiveis do AlumínioWeb: cheque aberto, venda, cliente e vendedor.
  // Novas origens PostgreSQL (pedido e crédito de cliente) têm vínculos próprios.
  // A elegibilidade histórica adicional é conferida pela projeção PostgreSQL
  // e repetida na transação de encaminhamento, sem liberar edição.
  if (filtros.disponiveis === true) {
    condicoes.push("UPPER(TRIM(COALESCE(GVP.PAGO, ''))) = 'N'");
    condicoes.push('GVP.DATA_PGTO IS NULL AND GCES.CHEQUE_ENCAMINHA_COD IS NULL');
    condicoes.push(`(
      (GV.CODIGO IS NOT NULL AND F2.FAVORECIDO IS NOT NULL
        AND EXISTS (SELECT 1 FROM FAVORECIDOS FC WHERE FC.FAVORECIDO=GV.FAVORECIDO))
      OR (GVP.VERSAO_OPERACAO IS NOT NULL AND F1.FAVORECIDO IS NOT NULL AND (
        GVP.CLASSIFICACAO_V2='financeiro_cliente'
        OR (GVP.CLASSIFICACAO_V2='direto' AND GVP.COD_VENDA IS NULL AND S.NUMERO IS NOT NULL AND S.SITUACAO='N')
      ))
    )`);
  }

  // Uso interno da transação: confira somente os itens selecionados
  // e não reexecute a consulta de todo o estoque enquanto os locks estão ativos.
  if (filtros.codigosInternos != null) {
    const ids=filtros.codigosInternos;
    if (!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(x=>!Number.isSafeInteger(x)||x<=0)||new Set(ids).size!==ids.length) throw new Error('Códigos de cheques inválidos.');
    condicoes.push('GVP.CODIGO IN ('+ids.map(()=>'?').join(',')+')');
    parametros.push(...ids);
  }

  const codigo = inteiroOpcional(filtros.codigo, 'codigo');
  const codVenda = inteiroOpcional(filtros.codVenda || filtros.cod_venda, 'codVenda');
  const chequeEncaminhaCod = inteiroOpcional(
    filtros.chequeEncaminhaCod || filtros.cheque_encaminha_cod,
    'chequeEncaminhaCod'
  );
  const valorMin = numeroOpcional(filtros.valorMin || filtros.valor_min, 'valorMin');
  const valorMax = numeroOpcional(filtros.valorMax || filtros.valor_max, 'valorMax');
  const vencimentoInicial = dataOpcional(
    filtros.vencimentoInicial || filtros.vencimento_inicial,
    'vencimentoInicial'
  );
  const vencimentoFinal = dataOpcional(
    filtros.vencimentoFinal || filtros.vencimento_final,
    'vencimentoFinal'
  );
  const pagamentoInicial = dataOpcional(
    filtros.pagamentoInicial || filtros.pagamento_inicial,
    'pagamentoInicial'
  );
  const pagamentoFinal = dataOpcional(
    filtros.pagamentoFinal || filtros.pagamento_final,
    'pagamentoFinal'
  );
  const encaminhamentoInicial = dataOpcional(
    filtros.encaminhamentoInicial || filtros.encaminhamento_inicial,
    'encaminhamentoInicial'
  );
  const encaminhamentoFinal = dataOpcional(
    filtros.encaminhamentoFinal || filtros.encaminhamento_final,
    'encaminhamentoFinal'
  );

  if (vencimentoInicial && vencimentoFinal && vencimentoInicial > vencimentoFinal) {
    throw new Error('A data inicial de vencimento não pode ser maior que a data final.');
  }
  if (pagamentoInicial && pagamentoFinal && pagamentoInicial > pagamentoFinal) {
    throw new Error('A data inicial de pagamento não pode ser maior que a data final.');
  }
  if (encaminhamentoInicial && encaminhamentoFinal && encaminhamentoInicial > encaminhamentoFinal) {
    throw new Error('A data inicial de encaminhamento não pode ser maior que a data final.');
  }
  if (valorMin !== null && valorMax !== null && valorMin > valorMax) {
    throw new Error('O valor mínimo não pode ser maior que o valor máximo.');
  }

  if (codigo !== null) {
    condicoes.push('GVP.CODIGO = ?');
    parametros.push(codigo);
  }
  if (codVenda !== null) {
    condicoes.push('GVP.COD_VENDA = ?');
    parametros.push(codVenda);
  }

  const numeroPedido = limparTexto(filtros.numeroPedido || filtros.numero_pedido);
  if (numeroPedido) {
    condicoes.push("COALESCE(GVP.CLASSIFICACAO_V2,'')<>'financeiro_cliente' AND STRPOS(UPPER(TRIM(COALESCE(GV.NUMERO, S.NUMERO, ''))), UPPER(?)) > 0");
    parametros.push(numeroPedido);
  }

  if (filtros.localizacao === true && filtros.clienteId != null) {
    condicoes.push('F1.FAVORECIDO = ?');
    parametros.push(filtros.clienteId);
  }

  const cliente = limparTexto(filtros.cliente || filtros.favorecido);
  if (cliente) {
    condicoes.push('STRPOS(UPPER(TRIM(COALESCE(F1.NOME, \'\'))), UPPER(?)) > 0');
    parametros.push(cliente);
  }

  const vendedor = limparTexto(filtros.vendedor);
  if (vendedor) {
    condicoes.push('STRPOS(UPPER(TRIM(COALESCE(F2.NOME, \'\'))), UPPER(?)) > 0');
    parametros.push(vendedor);
  }

  const titularCheque = limparTexto(filtros.titularCheque || filtros.titular_cheque);
  if (titularCheque) {
    condicoes.push('STRPOS(UPPER(TRIM(COALESCE(GVP.TITULAR_CHEQUE, \'\'))), UPPER(?)) > 0');
    parametros.push(titularCheque);
  }

  const numeroCheque = limparTexto(filtros.numeroCheque || filtros.numero_cheque);
  if (numeroCheque) {
    condicoes.push('STRPOS(UPPER(TRIM(COALESCE(GVP.NUMERO_CHEQUE, \'\'))), UPPER(?)) > 0');
    parametros.push(numeroCheque);
  }

  const pago = limparTexto(filtros.pago).toUpperCase();
  if (pago) {
    if (!['S', 'N', 'C', 'D'].includes(pago)) {
      throw new Error('Campo inválido: pago');
    }
    condicoes.push("UPPER(TRIM(COALESCE(GVP.PAGO, ''))) = ?");
    parametros.push(pago);
  }

  if (vencimentoInicial) {
    condicoes.push('CAST(GVP.DATA_VENCIMENTO AS DATE) >= CAST(? AS DATE)');
    parametros.push(vencimentoInicial);
  }
  if (vencimentoFinal) {
    condicoes.push('CAST(GVP.DATA_VENCIMENTO AS DATE) <= CAST(? AS DATE)');
    parametros.push(vencimentoFinal);
  }
  if (pagamentoInicial) {
    condicoes.push('CAST(GVP.DATA_PGTO AS DATE) >= CAST(? AS DATE)');
    parametros.push(pagamentoInicial);
  }
  if (pagamentoFinal) {
    condicoes.push('CAST(GVP.DATA_PGTO AS DATE) <= CAST(? AS DATE)');
    parametros.push(pagamentoFinal);
  }
  if (valorMin !== null) {
    condicoes.push('GVP.VALOR >= ?');
    parametros.push(valorMin);
  }
  if (valorMax !== null) {
    condicoes.push('GVP.VALOR <= ?');
    parametros.push(valorMax);
  }
  if (filtros.localizacao === true && filtros.valorInicial != null && filtros.valorFinal != null) {
    condicoes.push('ROUND(GVP.VALOR::numeric, 2) BETWEEN CAST(? AS NUMERIC) AND CAST(? AS NUMERIC)');
    parametros.push(filtros.valorInicial, filtros.valorFinal);
  }
  if (filtros.localizacao === true && filtros.valorExato != null) {
    // As importações históricas podem conter ponto flutuante. Compare o
    // valor monetário em centavos, não a representação binária original.
    condicoes.push('ROUND(GVP.VALOR::numeric, 2) = CAST(? AS NUMERIC)');
    parametros.push(filtros.valorExato);
  }

  const fornecedor = limparTexto(
    filtros.fornecedorEncaminhamento || filtros.fornecedor_encaminhamento
  );
  if (fornecedor) {
    condicoes.push('STRPOS(UPPER(TRIM(COALESCE(GCEN.FORNECEDOR_NOME_NATIVO, F3.NOME, \'\'))), UPPER(?)) > 0');
    parametros.push(fornecedor);
  }

  if (chequeEncaminhaCod !== null) {
    condicoes.push('GCES.CHEQUE_ENCAMINHA_COD = ?');
    parametros.push(chequeEncaminhaCod);
  }

  const descricao = limparTexto(
    filtros.chequeEncaminhadoDescricao || filtros.cheque_encaminhado_descricao
  );
  if (descricao) {
    condicoes.push('STRPOS(UPPER(TRIM(COALESCE(GCEN.DESCRICAO, \'\'))), UPPER(?)) > 0');
    parametros.push(descricao);
  }

  if (encaminhamentoInicial) {
    condicoes.push('CAST(GCEN.DATA AS DATE) >= CAST(? AS DATE)');
    parametros.push(encaminhamentoInicial);
  }
  if (encaminhamentoFinal) {
    condicoes.push('CAST(GCEN.DATA AS DATE) <= CAST(? AS DATE)');
    parametros.push(encaminhamentoFinal);
  }

  const sql = `
    ${filtros.localizacao === true ? 'WITH localizados AS MATERIALIZED (' : ''}
    SELECT ${filtros.localizacao === true ? 'DISTINCT ON (GVP.CODIGO)' : ''}
      GVP.CODIGO,
      ${filtros.disponiveis === true ? 'GVP.HISTORICO_ENCAMINHAVEL,' : 'false AS HISTORICO_ENCAMINHAVEL,'}
      GVP.VERSAO_OPERACAO,
      GVP.CLASSIFICACAO_V2,
      GVP.COD_VENDA,
      GVP.CONDICAO,
      GVP.DATA_VENCIMENTO,
      GVP.PAGO,
      GVP.DATA_PGTO,
      GVP.VALOR,
      GVP.TITULAR_CHEQUE,
      GVP.NUMERO_CHEQUE,
      CASE WHEN GVP.CLASSIFICACAO_V2='financeiro_cliente' THEN NULL ELSE COALESCE(GV.NUMERO,S.NUMERO) END AS NUMERO,
      F1.FAVORECIDO AS CLIENTE_ID,
      TRIM(COALESCE(F1.NOME, '')) AS FAVORECIDO,
      TRIM(COALESCE(F2.NOME, '')) AS VENDEDOR,
      TRIM(COALESCE(GCEN.FORNECEDOR_NOME_NATIVO, F3.NOME, '')) AS FORNECEDOR_ENCAMINHAMENTO,
      GCES.CHEQUE_ENCAMINHA_COD,
      TRIM(COALESCE(GCEN.DESCRICAO, '')) AS CHEQUE_ENCAMINHADO_DESCRICAO,
      GCEN.DATA AS CHEQUE_ENCAMINHADO_DATA
    FROM GEORGE_VENDAS_PGTO GVP
    LEFT JOIN GEORGE_VENDAS GV
      ON GVP.COD_VENDA = GV.CODIGO
    LEFT JOIN SAIDAS S ON GVP.COD_VENDA IS NULL AND GVP.VERSAO_OPERACAO IS NOT NULL
      AND S.EMPRESA=GVP.EMPRESA AND S.SAIDA=GVP.SAIDA AND S.PDV=GVP.PDV
    LEFT JOIN FAVORECIDOS F1
      ON COALESCE(GVP.CLIENTE_ID_CREDITO,GV.FAVORECIDO,S.FAVORECIDO) = F1.FAVORECIDO
    LEFT JOIN FAVORECIDOS F2
      ON COALESCE(GV.VENDEDOR,S.VENDEDOR) = F2.FAVORECIDO
    LEFT JOIN GEORGE_CHEQUES_ESCOLHA GCES
      ON GVP.CODIGO = GCES.CARRADA_PEDIDOS_PGTO_COD
    LEFT JOIN GEORGE_CHEQUES_ENCAMINHA GCEN
      ON GCEN.CODIGO = GCES.CHEQUE_ENCAMINHA_COD
    LEFT JOIN FAVORECIDOS F3
      ON GCEN.FAVORECIDO = F3.FAVORECIDO
    WHERE ${condicoes.join('\n      AND ')}
    ${filtros.localizacao === true ? `
    ORDER BY GVP.CODIGO, GCEN.DATA DESC NULLS LAST, GCES.CHEQUE_ENCAMINHA_COD DESC NULLS LAST
    ), resumo AS (
      SELECT COUNT(*) AS TOTAL_RESULTADOS,
        COALESCE(SUM(ROUND(VALOR::numeric,2)),0) AS VALOR_TOTAL_RESULTADOS
      FROM localizados
    ), pagina AS (
      SELECT * FROM localizados
      ORDER BY DATA_VENCIMENTO DESC NULLS LAST, CODIGO DESC NULLS LAST
      ${filtros.exportacao === true ? '' : 'LIMIT ? OFFSET ?'}
    )
    SELECT pagina.*, resumo.TOTAL_RESULTADOS, resumo.VALOR_TOTAL_RESULTADOS
    FROM resumo LEFT JOIN pagina ON TRUE
    ORDER BY pagina.DATA_VENCIMENTO DESC NULLS LAST, pagina.CODIGO DESC NULLS LAST` : `ORDER BY GVP.DATA_VENCIMENTO ${filtros.disponiveis === true ? 'ASC' : 'DESC'} NULLS LAST, GVP.CODIGO DESC NULLS LAST`}
  `;

  if (filtros.localizacao === true && filtros.exportacao !== true) parametros.push(filtros.limite, filtros.offset);
  const rows = await tx.query(sql, parametros, {estoqueCheques:filtros.disponiveis === true});
  if (filtros.localizacao === true) {
    return {
      dados: rows.filter(row => row.codigo != null).map(mapCheque),
      total: Number(rows[0]?.total_resultados || 0),
      valorTotal: Number(rows[0]?.valor_total_resultados || 0)
    };
  }
  return rows.map(mapCheque);
}

function filtroInvalido(message) {
  return Object.assign(new Error(message), { status: 400, code: 'FILTRO_CHEQUE_INVALIDO' });
}

function filtrosLocalizacao(filtros) {
  const campos = ['numeroCheque', 'valor', 'valorInicial', 'valorFinal', 'cliente', 'clienteId', 'titularCheque', 'encaminhamentoInicial', 'encaminhamentoFinal', 'limite', 'offset'];
  for (const campo of Object.keys(filtros)) {
    if (!campos.includes(campo) || typeof filtros[campo] !== 'string') {
      throw filtroInvalido('Filtro de localização inválido.');
    }
  }
  const valores = Object.fromEntries(campos.map(campo => [campo, limparTexto(filtros[campo])]));
  const { numeroCheque, valor, valorInicial, valorFinal, cliente, clienteId, titularCheque, encaminhamentoInicial, encaminhamentoFinal } = valores;
  if ([numeroCheque, valor, valorInicial || valorFinal, cliente, clienteId, titularCheque, encaminhamentoInicial || encaminhamentoFinal].filter(Boolean).length !== 1) {
    throw filtroInvalido('Informe apenas um critério de busca.');
  }
  const texto = { numeroCheque, cliente, titularCheque };
  if (Object.values(texto).some(v => v.length > 200 || v.includes('\x00'))) throw filtroInvalido('Texto de busca inválido.');
  function moeda(raw) {
    if (!raw) return null;
    // Aceita 1234.56, 1234,56 e 1.234,56, sem interpretação ambígua.
    const normalizado = /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(raw) ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(',', '.');
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(normalizado)) throw filtroInvalido('Informe um valor monetário válido (até duas casas decimais).');
    return normalizado;
  }
  const valorExato = moeda(valor);
  const valorMinimo = moeda(valorInicial);
  const valorMaximo = moeda(valorFinal);
  if ((valorMinimo === null) !== (valorMaximo === null)) throw filtroInvalido('Informe o valor inicial e o valor final.');
  if (valorMinimo !== null && Number(valorMinimo) > Number(valorMaximo)) {
    throw filtroInvalido('O valor inicial não pode ser maior que o final.');
  }
  let id = null;
  if (clienteId) {
    id = Number(clienteId);
    if (!/^-?\d{1,10}$/.test(clienteId) || !Number.isSafeInteger(id) || id < -2147483648 || id > 2147483647) {
      throw filtroInvalido('Selecione um cliente válido.');
    }
  }
  let inicial = null, final = null;
  try {
    inicial = dataOpcional(encaminhamentoInicial || encaminhamentoFinal, 'encaminhamentoInicial');
    final = dataOpcional(encaminhamentoFinal || encaminhamentoInicial, 'encaminhamentoFinal');
  } catch (_) {
    throw filtroInvalido('Informe uma data de encaminhamento válida.');
  }
  if (inicial && final && inicial > final) throw filtroInvalido('A data inicial não pode ser maior que a final.');
  function pagina(campo, padrao, min, max) {
    if (!valores[campo]) return padrao;
    const n = Number(valores[campo]);
    if (!/^\d{1,10}$/.test(valores[campo]) || !Number.isSafeInteger(n) || n < min || n > max) {
      throw filtroInvalido('Página de resultados inválida.');
    }
    return n;
  }
  return { ...texto, clienteId: id, valorExato, valorInicial: valorMinimo, valorFinal: valorMaximo,
    encaminhamentoInicial: inicial, encaminhamentoFinal: final,
    localizacao: true, limite: pagina('limite', 50, 1, 100), offset: pagina('offset', 0, 0, 2147483647) };
}

function mapLocalizacao(rows) {
  return rows.map(row => ({
    codigo: row.codigo,
    numeroCheque: row.numeroCheque,
    numeroPedido: row.numeroPedido,
    valor: row.valor,
    dataVencimento: row.dataVencimento,
    cliente: row.cliente,
    titularCheque: row.titularCheque,
    pago: row.pago,
    fornecedorEncaminhamento: row.fornecedorEncaminhamento,
    chequeEncaminhadoData: row.chequeEncaminhadoData,
    situacao: ({ N: 'Disponível', C: 'Encaminhado', D: 'Devolvido', S: 'Pago' })[row.pago.toUpperCase()] || row.pago || 'Não informado'
  }));
}

async function localizarCheques(filtros = {}, tx = db) {
  const consulta = filtrosLocalizacao(filtros);
  const { dados, total, valorTotal } = await listarCheques(consulta, tx);
  const nextOffset = consulta.offset + dados.length < total && dados.length ? consulta.offset + dados.length : null;
  return { dados: mapLocalizacao(dados), total, valorTotal, nextOffset };
}

// Exportação usa a mesma consulta validada, sem paginação e sem múltiplas
// transações concorrentes, preservando o total e o snapshot dos resultados.
async function exportarCheques(filtros = {}, tx = db) {
  const consulta = filtrosLocalizacao(filtros);
  const { dados, total, valorTotal } = await listarCheques({ ...consulta, exportacao: true }, tx);
  return { dados: mapLocalizacao(dados), total, valorTotal };
}

async function listarChequesDisponiveis(tx=db) {
  const dados = await listarCheques({disponiveis:true},tx);
  const codigos = new Set();
  let centavos = 0;
  for (const cheque of dados) {
    if (cheque.codigo == null || codigos.has(cheque.codigo) || !Number.isFinite(cheque.valor)) {
      throw new Error('Consulta de cheques disponíveis com código duplicado ou valor inválido.');
    }
    codigos.add(cheque.codigo);
    centavos += Math.round(cheque.valor * 100);
  }
  return { dados, total:dados.length, valorTotal:centavos/100 };
}

module.exports = {
  listarCheques,
  localizarCheques,
  exportarCheques,
  listarChequesDisponiveis
};




