'use strict';

const { query } = require('./query');

const text = value => typeof value === 'string' ? value.trim() : '';
function itemId(value) {
  const id = Number.parseInt(value, 10);
  if (!Number.isInteger(id) || id <= 0) {
    throw Object.assign(new Error('Código do item legado inválido.'), { status: 400 });
  }
  return id;
}
function limit(value) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 200) : 50;
}
function mapItem(row) {
  return {
    item: row.item ?? null,
    codigo: text(row.codigo), descricao: text(row.descricao), desativado: text(row.desativado),
    produtoPrecoId: row.produto_preco_id ?? null,
    tabelaPrecoAtual: row.tabela_preco_atual ?? null,
    unidadePrecoAtual: text(row.unidade_preco_atual),
    precoAtual: row.preco_atual == null ? null : Number(row.preco_atual),
    precoPromocionalAtual: row.preco_promocional_atual == null ? null : Number(row.preco_promocional_atual),
  };
}

// A tabela de preço 0 tem preferência; depois vem a menor tabela disponível.
// Calcular a escolha uma vez evita cinco subconsultas para cada item.
const SELECT_ITEMS = `WITH precos AS (
  SELECT DISTINCT ON (PP.ITEM) PP.ITEM, PP.PRODUTOPRECO, PP.TABELAPRECO,
    PP.PRECO, PP.PRECOPROMOCAO, PP.UNIDADE
  FROM PRODUTOSPRECO PP
  ORDER BY PP.ITEM, CASE WHEN PP.TABELAPRECO = 0 THEN 0 ELSE 1 END,
    PP.TABELAPRECO NULLS FIRST, PP.PRODUTOPRECO NULLS FIRST
)
SELECT I.ITEM, I.CODIGO, I.DESCRICAO, I.DESATIVADO,
  P.PRODUTOPRECO AS PRODUTO_PRECO_ID, P.TABELAPRECO AS TABELA_PRECO_ATUAL,
  P.PRECO AS PRECO_ATUAL, P.PRECOPROMOCAO AS PRECO_PROMOCIONAL_ATUAL,
  P.UNIDADE AS UNIDADE_PRECO_ATUAL
FROM ITENS I LEFT JOIN precos P ON P.ITEM = I.ITEM`;

async function listarItens(filters = {}) {
  const description = text(filters.descricao);
  const params = [];
  let sql = SELECT_ITEMS;
  if (description) {
    sql += ' WHERE POSITION(UPPER(?) IN UPPER(I.DESCRICAO)) > 0';
    params.push(description);
  }
  sql += ' ORDER BY I.DESCRICAO NULLS FIRST, I.ITEM LIMIT ?';
  params.push(limit(filters.limite));
  return (await query(sql, params)).map(mapItem);
}

async function buscarItem(value, executar = query) {
  const rows = await executar(SELECT_ITEMS + ' WHERE I.ITEM = ? LIMIT 1', [itemId(value)]);
  if (!rows.length) throw Object.assign(new Error('Item do legado não encontrado.'), { status: 404 });
  return mapItem(rows[0]);
}

module.exports = { listarItens, buscarItem };
