const pool = require('../../../db/connection');
const produtoFotosSchemaService = require('./produtoFotosSchema.service');
const produtoNcm = require('./produtoNcm.service');

const FOTO_COLUMNS = {
  1: 'foto',
  2: 'foto_2',
  3: 'foto_3',
  4: 'foto_4',
  5: 'foto_5',
  6: 'foto_6',
};

function normalizarItemLegado(valor) {
  if (valor === undefined || valor === null || `${valor}`.trim() === '') {
    return null;
  }

  const numero = Number.parseInt(valor, 10);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error('ITEM do legado inválido.');
  }

  return numero;
}

function normalizarPesoKg(valor) {
  if (valor === undefined || valor === null || String(valor).trim() === '') return null;

  const texto = String(valor).trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,6})?$/.test(texto)) {
    throw new Error('Peso inválido. Informe um valor numérico em kg com até 6 casas decimais.');
  }

  const peso = Number(texto);
  if (!Number.isFinite(peso) || peso <= 0 || peso >= 1000000) {
    throw new Error('Peso inválido. Informe um valor em kg maior que zero.');
  }

  return peso;
}

function normalizarFoto(valor) {
  if (valor === undefined || valor === null) return null;
  const texto = String(valor).trim();
  return texto || null;
}

function normalizarObservacao(valor) {
  if (valor === undefined || valor === null) return null;
  const texto = String(valor).trim();
  return texto || null;
}

function normalizarBooleano(valor, nomeCampo) {
  if (typeof valor === 'boolean') return valor;

  if (valor === undefined || valor === null || String(valor).trim() === '') {
    return null;
  }

  if (typeof valor === 'number') {
    if (valor === 1) return true;
    if (valor === 0) return false;
  }

  const texto = String(valor).trim().toLowerCase();

  if (['true', '1', 'sim', 's', 'yes', 'y'].includes(texto)) return true;
  if (['false', '0', 'nao', 'não', 'n', 'no'].includes(texto)) return false;

  throw new Error(`${nomeCampo} inválido. Use true ou false.`);
}

function normalizarPerfil(valor) {
  if (valor === undefined || valor === null || String(valor).trim() === '') {
    return null;
  }

  const texto = String(valor)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-')
    .replace(/\s+/g, '-');

  if (['kit', 'kit-feirinha', 'kits-feirinha', 'feirinha'].includes(texto)) {
    return 'kit-feirinha';
  }

  if (['orcamento', 'orçamento', 'pedido', 'pedido-comum', 'comum'].includes(texto)) {
    return 'orcamento';
  }

  throw new Error('Perfil de produto inválido. Use kit-feirinha ou orcamento.');
}

function normalizarPosicaoFoto(posicao) {
  const numero = Number.parseInt(posicao, 10);

  if (!FOTO_COLUMNS[numero]) {
    throw new Error('Posicao de foto invalida. Use uma posicao de 1 a 6.');
  }

  return numero;
}

function camposFotosSelect(alias = 'p') {
  return `
      ${alias}.video_url,
      ${alias}.video_url_2,
      ${alias}.video_url_3,
      COALESCE((SELECT json_agg(json_build_object('id', cat.id, 'nome', cat.nome) ORDER BY cat.nome)
        FROM produtos_categorias cat WHERE cat.id = ${alias}.categoria_id OR EXISTS
        (SELECT 1 FROM produto_categoria_vinculos v WHERE v.produto_id = ${alias}.id AND v.categoria_id = cat.id)), '[]'::json) AS categorias,
      ${alias}.foto,
      ${alias}.foto_2,
      ${alias}.foto_3,
      ${alias}.foto_4,
      ${alias}.foto_5,
      ${alias}.foto_6`;
}

function montarArrayFotos(produto) {
  return [
    produto.foto || null,
    produto.foto_2 || null,
    produto.foto_3 || null,
    produto.foto_4 || null,
    produto.foto_5 || null,
    produto.foto_6 || null,
  ];
}

function anexarArrayFotos(produto) {
  if (!produto) return produto;
  return {
    ...produto,
    fotos: montarArrayFotos(produto),
    categoria_ids: (produto.categorias || []).map(c => Number(c.id)),
  };
}

// Projeção específica da inserção de pedidos: não precisa de categorias,
// vídeos, dados fiscais ou das outras cinco fotos. A conferência de preços
// ainda lê diretamente do PostgreSQL, sem reaproveitar valores antigos.
async function listarParaPedido({ ids, busca } = {}) {
  const values = [];
  let sql = 'SELECT id, nome, preco, item_legado, foto FROM produtos WHERE ativo = true AND item_legado > 0';
  if (ids !== undefined) {
    const partes = String(ids).split(',');
    if (!partes.length || partes.some(id => !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) {
      throw Object.assign(new Error('IDs de produtos inválidos.'), { status: 400 });
    }
    values.push([...new Set(partes.map(Number))]);
    sql += ` AND id = ANY($${values.length}::bigint[])`;
  }
  if (busca) {
    values.push(`%${busca}%`);
    sql += ` AND nome ILIKE $${values.length}`;
  }
  sql += ' ORDER BY nome ASC';
  const result = await pool.query(sql, values);
  return result.rows;
}

async function listar(filtros = {}) {
  await produtoFotosSchemaService.criarEstrutura();
  await produtoNcm.criarEstrutura(pool);

  let query = `
    SELECT 
      p.id,
      p.nome,
      p.preco, p.peso_kg, p.ncm,${camposFotosSelect('p')},
      p.capacidade_caixa,
      p.observacao,
      p.ativo,
      p.item_legado,
      p.perfil_kit_feirinha,
      p.perfil_orcamento,
      c.id AS categoria_id,
      c.nome AS categoria
    FROM produtos p
    LEFT JOIN produtos_categorias c 
      ON p.categoria_id = c.id
    WHERE 1=1
  `;

  const values = [];

  if (filtros.busca) {
    values.push(`%${filtros.busca}%`);
    query += ` AND p.nome ILIKE $${values.length}`;
  }

  if (filtros.apenasAtivos) {
    query += ` AND p.ativo = true`;
  }

  const perfil = normalizarPerfil(filtros.perfil);

  if (perfil === 'kit-feirinha') {
    query += ` AND p.perfil_kit_feirinha = true`;
  }

  if (perfil === 'orcamento') {
    query += ` AND p.perfil_orcamento = true`;
  }

  query += ` ORDER BY p.nome ASC`;

  const result = await pool.query(query, values);

  return result.rows.map(anexarArrayFotos);
}

async function buscar(id) {
  await produtoFotosSchemaService.criarEstrutura();
  await produtoNcm.criarEstrutura(pool);

  const result = await pool.query(`
    SELECT 
      p.id,
      p.nome,
      p.preco, p.peso_kg, p.ncm,${camposFotosSelect('p')},
      p.capacidade_caixa,
      p.observacao,
      p.ativo,
      p.item_legado,
      p.perfil_kit_feirinha,
      p.perfil_orcamento,
      c.id AS categoria_id,
      c.nome AS categoria
    FROM produtos p
    LEFT JOIN produtos_categorias c 
      ON p.categoria_id = c.id
    WHERE p.id = $1
  `, [id]);

  if (result.rows.length === 0) {
    throw new Error('Produto não encontrado');
  }

  return anexarArrayFotos(result.rows[0]);
}

async function criar(data) {
  await produtoFotosSchemaService.criarEstrutura();
  await produtoNcm.criarEstrutura(pool);

  const ids = normalizarCategorias(data.categoria_ids);
  const video = normalizarVideo(data.video_url);
  const video2 = normalizarVideo(data.video_url_2);
  const video3 = normalizarVideo(data.video_url_3);
  if (ids !== null) data = { ...data, categoria_id: ids.includes(Number(data.categoria_id)) ? Number(data.categoria_id) : (ids[0] || null) };
  const client = await pool.connect();
  let produtoId;
  try {
  await client.query('BEGIN');
  const {
    nome,
    preco,
    categoria_id,
    foto,
    foto_2,
    foto_3,
    foto_4,
    foto_5,
    foto_6,
    capacidade_caixa,
    observacao,
    ativo,
  } = data;
  const itemLegado = normalizarItemLegado(data?.item_legado);
  const pesoKg = normalizarPesoKg(data.peso_kg);
  const ncm = produtoNcm.normalizarNcm(data.ncm);

  const result = await client.query(`
    INSERT INTO produtos
    (nome, preco, categoria_id, foto, foto_2, foto_3, foto_4, foto_5, foto_6, capacidade_caixa, observacao, ativo, item_legado, peso_kg, ncm)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
    RETURNING *
  `, [
    nome,
    preco,
    categoria_id || null,
    normalizarFoto(foto),
    normalizarFoto(foto_2),
    normalizarFoto(foto_3),
    normalizarFoto(foto_4),
    normalizarFoto(foto_5),
    normalizarFoto(foto_6),
    capacidade_caixa || 1,
    normalizarObservacao(observacao),
    ativo !== false,
    itemLegado,
    pesoKg,
    ncm,
  ]);

  produtoId = result.rows[0].id;
  if (ids !== null) {
    await client.query('DELETE FROM produto_categoria_vinculos WHERE produto_id = $1', [produtoId]);
    await client.query('INSERT INTO produto_categoria_vinculos (produto_id, categoria_id) SELECT $1, unnest($2::int[])', [produtoId, ids]);
  }
  if (data.video_url !== undefined) await client.query('UPDATE produtos SET video_url = $1 WHERE id = $2', [video, produtoId]);
  if (data.video_url_2 !== undefined) await client.query('UPDATE produtos SET video_url_2 = $1 WHERE id = $2', [video2, produtoId]);
  if (data.video_url_3 !== undefined) await client.query('UPDATE produtos SET video_url_3 = $1 WHERE id = $2', [video3, produtoId]);
  await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  return buscar(produtoId);
}

async function atualizar(id, data) {
  await produtoFotosSchemaService.criarEstrutura();
  await produtoNcm.criarEstrutura(pool);

  // PUTs antigos que não enviam peso_kg não devem apagar o peso existente.
  const pesoInformado = Object.prototype.hasOwnProperty.call(data, 'peso_kg');
  const pesoKg = pesoInformado ? normalizarPesoKg(data.peso_kg) : null;
  const ncmInformado = Object.prototype.hasOwnProperty.call(data, 'ncm');
  const ncm = ncmInformado ? produtoNcm.normalizarNcm(data.ncm) : null;
  const ids = normalizarCategorias(data.categoria_ids);
  const video = normalizarVideo(data.video_url);
  const video2 = normalizarVideo(data.video_url_2);
  const video3 = normalizarVideo(data.video_url_3);
  if (ids !== null) data = { ...data, categoria_id: ids.includes(Number(data.categoria_id)) ? Number(data.categoria_id) : (ids[0] || null) };
  const client = await pool.connect();
  let produtoId;
  try {
  await client.query('BEGIN');
  const {
    nome,
    preco,
    categoria_id,
    foto,
    foto_2,
    foto_3,
    foto_4,
    foto_5,
    foto_6,
    capacidade_caixa,
    observacao,
    ativo,
  } = data;

  const result = await client.query(`
    UPDATE produtos SET
      nome = $1,
      preco = $2,
      categoria_id = $3,
      foto = $4,
      foto_2 = $5,
      foto_3 = $6,
      foto_4 = $7,
      foto_5 = $8,
      foto_6 = $9,
      capacidade_caixa = $10,
      observacao = $11,
      ativo = $12,
      peso_kg = CASE WHEN $13::boolean THEN $14::numeric ELSE peso_kg END,
      ncm = CASE WHEN $15::boolean THEN $16::varchar ELSE ncm END,
      updated_at = NOW()
    WHERE id = $17
    RETURNING *
  `, [
    nome,
    preco,
    categoria_id || null,
    normalizarFoto(foto),
    normalizarFoto(foto_2),
    normalizarFoto(foto_3),
    normalizarFoto(foto_4),
    normalizarFoto(foto_5),
    normalizarFoto(foto_6),
    capacidade_caixa || 1,
    normalizarObservacao(observacao),
    ativo !== false,
    pesoInformado,
    pesoKg,
    ncmInformado,
    ncm,
    id,
  ]);

  if (result.rows.length === 0) {
    throw new Error('Produto não encontrado');
  }

  produtoId = result.rows[0].id;
  if (ids !== null) {
    await client.query('DELETE FROM produto_categoria_vinculos WHERE produto_id = $1', [produtoId]);
    await client.query('INSERT INTO produto_categoria_vinculos (produto_id, categoria_id) SELECT $1, unnest($2::int[])', [produtoId, ids]);
  }
  if (data.video_url !== undefined) await client.query('UPDATE produtos SET video_url = $1 WHERE id = $2', [video, produtoId]);
  if (data.video_url_2 !== undefined) await client.query('UPDATE produtos SET video_url_2 = $1 WHERE id = $2', [video2, produtoId]);
  if (data.video_url_3 !== undefined) await client.query('UPDATE produtos SET video_url_3 = $1 WHERE id = $2', [video3, produtoId]);
  await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  return buscar(produtoId);
}

async function atualizarFoto(id, posicao, url) {
  await produtoFotosSchemaService.criarEstrutura();

  const posicaoNormalizada = normalizarPosicaoFoto(posicao);
  const coluna = FOTO_COLUMNS[posicaoNormalizada];

  const result = await pool.query(`
    UPDATE produtos
    SET ${coluna} = $1,
        updated_at = NOW()
    WHERE id = $2
    RETURNING *
  `, [normalizarFoto(url), id]);

  if (result.rows.length === 0) {
    throw new Error('Produto não encontrado');
  }

  return anexarArrayFotos(result.rows[0]);
}

async function associarItemLegado(produtoId, itemLegado) {
  await produtoFotosSchemaService.criarEstrutura();

  const itemNormalizado = normalizarItemLegado(itemLegado);

  try {
    const result = await pool.query(`
      UPDATE produtos
      SET item_legado = $1,
          updated_at = NOW()
      WHERE id = $2
      RETURNING id, nome, preco, foto, foto_2, foto_3, foto_4, foto_5, foto_6, capacidade_caixa, ativo, item_legado, perfil_kit_feirinha, perfil_orcamento, categoria_id
    `, [itemNormalizado, produtoId]);

    if (result.rows.length === 0) {
      throw new Error('Produto não encontrado');
    }

    return anexarArrayFotos(result.rows[0]);
  } catch (error) {
    if (error?.code === '23505') {
      throw new Error(`O ITEM legado ${itemNormalizado} já está associado a outro produto no PostgreSQL.`);
    }

    throw error;
  }
}

async function desassociarItemLegado(produtoId) {
  await produtoFotosSchemaService.criarEstrutura();

  const result = await pool.query(`
    UPDATE produtos
    SET item_legado = NULL,
        updated_at = NOW()
    WHERE id = $1
    RETURNING id, nome, preco, foto, foto_2, foto_3, foto_4, foto_5, foto_6, capacidade_caixa, ativo, item_legado, perfil_kit_feirinha, perfil_orcamento, categoria_id
  `, [produtoId]);

  if (result.rows.length === 0) {
    throw new Error('Produto não encontrado');
  }

  return anexarArrayFotos(result.rows[0]);
}

async function transferirItemLegado(produtoIdDestino, itemLegado) {
  await produtoFotosSchemaService.criarEstrutura();

  const itemNormalizado = normalizarItemLegado(itemLegado);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const produtoDestinoResult = await client.query(`
      SELECT id, nome, item_legado
      FROM produtos
      WHERE id = $1
      FOR UPDATE
    `, [produtoIdDestino]);

    if (produtoDestinoResult.rows.length === 0) {
      throw new Error('Produto de destino não encontrado.');
    }

    const produtoDestino = produtoDestinoResult.rows[0];

    const produtoAtualResult = await client.query(`
      SELECT id, nome, item_legado
      FROM produtos
      WHERE item_legado = $1
      FOR UPDATE
    `, [itemNormalizado]);

    const produtoAtual = produtoAtualResult.rows[0] || null;

    if (produtoAtual && Number(produtoAtual.id) !== Number(produtoDestino.id)) {
      await client.query(`
        UPDATE produtos
        SET item_legado = NULL,
            updated_at = NOW()
        WHERE id = $1
      `, [produtoAtual.id]);
    }

    const produtoAtualizadoResult = await client.query(`
      UPDATE produtos
      SET item_legado = $1,
          updated_at = NOW()
      WHERE id = $2
      RETURNING id, nome, preco, foto, foto_2, foto_3, foto_4, foto_5, foto_6, capacidade_caixa, ativo, item_legado, perfil_kit_feirinha, perfil_orcamento, categoria_id
    `, [itemNormalizado, produtoIdDestino]);

    await client.query('COMMIT');

    return {
      produto: anexarArrayFotos(produtoAtualizadoResult.rows[0]),
      produtoAnterior: produtoAtual && Number(produtoAtual.id) !== Number(produtoIdDestino)
        ? produtoAtual
        : null
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function atualizarPerfisComerciais(produtoId, data = {}) {
  await produtoFotosSchemaService.criarEstrutura();

  const kitRaw = data.perfil_kit_feirinha ?? data.kit_feirinha ?? data.kitFeirinha;
  const orcamentoRaw = data.perfil_orcamento ?? data.orcamento ?? data.pedido_comum ?? data.pedidoComum;

  const perfilKitFeirinha = normalizarBooleano(kitRaw, 'perfil_kit_feirinha');
  const perfilOrcamento = normalizarBooleano(orcamentoRaw, 'perfil_orcamento');

  if (perfilKitFeirinha === null && perfilOrcamento === null) {
    throw new Error('Informe ao menos um perfil comercial para atualizar.');
  }

  const result = await pool.query(`
    UPDATE produtos
    SET perfil_kit_feirinha = COALESCE($1, perfil_kit_feirinha),
        perfil_orcamento = COALESCE($2, perfil_orcamento),
        updated_at = NOW()
    WHERE id = $3
    RETURNING id
  `, [perfilKitFeirinha, perfilOrcamento, produtoId]);

  if (result.rows.length === 0) {
    throw new Error('Produto não encontrado');
  }

  return buscar(produtoId);
}

async function buscarPorItemLegado(itemLegado, opcoes = {}) {
  await produtoFotosSchemaService.criarEstrutura();
  await produtoNcm.criarEstrutura(pool);

  const itemNormalizado = normalizarItemLegado(itemLegado);

  if (itemNormalizado === null) {
    return null;
  }

  const values = [itemNormalizado];
  let query = `
    SELECT
      p.id,
      p.nome,
      p.preco, p.peso_kg, p.ncm,${camposFotosSelect('p')},
      p.capacidade_caixa,
      p.ativo,
      p.item_legado,
      p.perfil_kit_feirinha,
      p.perfil_orcamento,
      p.categoria_id
    FROM produtos p
    WHERE p.item_legado = $1
  `;

  if (opcoes.ignorarProdutoId !== undefined && opcoes.ignorarProdutoId !== null && `${opcoes.ignorarProdutoId}` !== '') {
    values.push(opcoes.ignorarProdutoId);
    query += ` AND p.id <> $${values.length}`;
  }

  query += ' LIMIT 1';

  const result = await pool.query(query, values);

  return result.rows[0] ? anexarArrayFotos(result.rows[0]) : null;
}

async function excluir(id) {
  await pool.query(
    'DELETE FROM produtos WHERE id = $1',
    [id]
  );
}

module.exports = {
  listar,
  listarParaPedido,
  buscar,
  criar,
  atualizar,
  atualizarFoto,
  associarItemLegado,
  desassociarItemLegado,
  transferirItemLegado,
  atualizarPerfisComerciais,
  buscarPorItemLegado,
  excluir
};

function normalizarCategorias(valor) {
  if (valor === undefined) return null;
  if (!Array.isArray(valor) || valor.some(id => !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) throw new Error('Categorias inválidas.');
  const ids = [...new Set(valor.map(Number))];
  if (!ids.length) throw new Error('Selecione pelo menos uma categoria.');
  return ids;
}
function normalizarVideo(valor) {
  if (valor == null || String(valor).trim() === '') return null;
  const texto = String(valor).trim();
  let url;
  try { url = new URL(texto); } catch (_) { throw new Error('URL do vídeo inválida.'); }
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Use uma URL HTTP ou HTTPS para o vídeo.');
  return texto;
}
async function atualizarVideo(id, url, posicao = 1) {
  await produtoFotosSchemaService.criarEstrutura();
  const colunas = { 1: 'video_url', 2: 'video_url_2', 3: 'video_url_3' };
  const coluna = colunas[posicao];
  if (!coluna) throw new Error('Posição de vídeo inválida. Use de 1 a 3.');
  const result = await pool.query(`UPDATE produtos SET ${coluna} = $1, updated_at = NOW() WHERE id = $2 RETURNING id`, [normalizarVideo(url), id]);
  if (!result.rows.length) throw new Error('Produto não encontrado');
  return buscar(id);
}
module.exports.atualizarVideo = atualizarVideo;

