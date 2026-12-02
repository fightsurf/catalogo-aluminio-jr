const pool = require('../../../db/connection');

// ===============================
// EXTRAI ITENS DO TEXTO PADRONIZADO
// ===============================
function extrairItens(texto) {
  const itens = [];

  if (!texto) return itens;

  // 🔥 Limpeza pesada contra WhatsApp
  texto = texto
    .replace(/\uFFFD/g, '') // remove caractere inválido
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '') // remove caracteres invisíveis
    .replace(/\r/g, '');

  /*
    Aceita formatos como:

    • PRODUTO | QTD: 1
    * PRODUTO |QTD:1
    - PRODUTO | QTD: 1
    . PRODUTO | QTD:1
  */

  const regex = /(?:^|\n)[^\S\r\n]*[*•\-.]?\s*(.+?)\s*\|\s*QTD:\s*(\d+)/gi;

  let match;

  while ((match = regex.exec(texto)) !== null) {
    const nome = match[1]
      .replace(/^[*•\-.]\s*/, '') // remove marcador residual
      .trim();

    const quantidade = parseInt(match[2]);

    if (nome && !isNaN(quantidade)) {
      itens.push({ nome, quantidade });
    }
  }

  return itens;
}

// ===============================
// BUSCA PRODUTO
// ===============================
function normalizarNome(nome) {
  return String(nome ?? '')
    .normalize('NFC')
    .replace(/\bN\s*[º°]\s*(?=\d)/gi, 'N ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

async function buscarProduto(item = {}) {
  const produtoId = Number(item?.produto_id ?? item?.produtoId ?? 0);
  const itemLegado = Number(item?.item ?? item?.item_legado ?? item?.itemLegado ?? 0);
  const nome = String(item?.nome ?? item?.descricao ?? '').trim();

  if (Number.isInteger(produtoId) && produtoId > 0) {
    const result = await pool.query(
      `
        SELECT id, nome, capacidade_caixa, item_legado
        FROM produtos
        WHERE id = $1
        LIMIT 1
      `,
      [produtoId]
    );

    if (result.rows[0]) return result.rows[0];
  }

  if (Number.isInteger(itemLegado) && itemLegado > 0) {
    const result = await pool.query(
      `
        SELECT id, nome, capacidade_caixa, item_legado
        FROM produtos
        WHERE item_legado = $1
        LIMIT 1
      `,
      [itemLegado]
    );

    if (result.rows[0]) return result.rows[0];
  }

  if (!nome) return null;

  const result = await pool.query(
    `
      SELECT id, nome, capacidade_caixa, item_legado
      FROM produtos
      WHERE nome ILIKE $1
      ORDER BY CASE WHEN LOWER(nome) = LOWER($2) THEN 0 ELSE 1 END, nome
      LIMIT 1
    `,
    [`%${nome}%`, nome]
  );

  const candidatos = await pool.query(`SELECT id, nome, capacidade_caixa, item_legado FROM produtos`);
  const chave = normalizarNome(nome);
  const exatos = candidatos.rows.filter(p => normalizarNome(p.nome) === chave);
  if (exatos.length === 1) return exatos[0];
  if (exatos.length > 1) return null;
  return result.rows[0] || null;
}

// ===============================
// CÁLCULO PRINCIPAL
// ===============================
async function calcular({ texto, itens, multiplicador = 1 }) {

  let listaItens = [];

  if (Array.isArray(itens) && itens.length > 0) {
    listaItens = itens;
  } else if (texto) {
    listaItens = extrairItens(texto);
  }

  if (!listaItens || listaItens.length === 0) {
    throw new Error('Nenhum produto encontrado no texto');
  }

  const naoEncontrados = [];
  const resultado = [];
  let somaVolumes = 0;

  for (const item of listaItens) {
    const produto = await buscarProduto(item);

    if (!produto) {
      naoEncontrados.push(item.nome || item.descricao || `ITEM ${item.item || item.item_legado || '?'}`);
      continue;
    }

    const capacidade = Number(produto.capacidade_caixa);
    const quantidadeFinal = Number(item.quantidade) * multiplicador;

    // 🔥 Capacidade 0 = IGNORADO
    if (capacidade === 0) {
      resultado.push({
        produto_id: produto.id,
        produto: produto.nome,
        quantidade: item.quantidade,
        multiplicador,
        quantidade_final: quantidadeFinal,
        capacidade_caixa: 0,
        volumes: 'IGNORADO'
      });
      continue;
    }

    const volumes = quantidadeFinal / capacidade;
    somaVolumes += volumes;

    resultado.push({
      produto_id: produto.id,
      produto: produto.nome,
      quantidade: item.quantidade,
      multiplicador,
      quantidade_final: quantidadeFinal,
      capacidade_caixa: capacidade,
      volumes
    });
  }

  if (naoEncontrados.length > 0) {
    throw new Error(`Produtos não encontrados: ${naoEncontrados.join(', ')}`);
  }

  const total_volumes = Math.ceil(somaVolumes);

  return {
    itens: resultado,
    total_volumes,
    multiplicador
  };
}

module.exports = {
  calcular
};
