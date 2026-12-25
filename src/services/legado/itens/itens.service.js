const produtoService = require('../../produto/produto.service');
const consultas = require('../postgres-leitura/itens.service');
const { assertReadOnly } = require('../postgres-leitura/dispatcher');

function limparTexto(valor) {
  if (typeof valor !== 'string') {
    return '';
  }

  return valor.trim();
}

function normalizarInteiroPositivo(valor, mensagem) {
  const numero = Number.parseInt(valor, 10);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error(mensagem);
  }

  return numero;
}

function normalizarPrecoProduto(valor) {
  if (valor === undefined || valor === null || `${valor}`.trim() === '') {
    throw new Error('Produto do Render sem preço válido para sincronismo.');
  }

  const numero = Number.parseFloat(`${valor}`.replace(',', '.'));

  if (!Number.isFinite(numero) || numero < 0) {
    throw new Error('Produto do Render sem preço válido para sincronismo.');
  }

  return Math.round(numero * 1000) / 1000;
}

function baseUrlLegado() {
  const baseUrl = limparTexto(process.env.LEGADO_BRIDGE_URL);

  if (!baseUrl) {
    throw new Error('LEGADO_BRIDGE_URL não configurada.');
  }

  return baseUrl.replace(/\/+$/, '');
}

function montarUrlItens(filtros = {}) {
  const url = new URL(`${baseUrlLegado()}/api/itens`);

  if (limparTexto(filtros.descricao)) {
    url.searchParams.set('descricao', limparTexto(filtros.descricao));
  }

  if (
    filtros.limite !== undefined &&
    filtros.limite !== null &&
    `${filtros.limite}` !== ''
  ) {
    url.searchParams.set('limite', `${filtros.limite}`);
  }

  return url.toString();
}

async function lerJson(response) {
  const rawBody = await response.text();

  let parsed = {};

  try {
    parsed = rawBody ? JSON.parse(rawBody) : {};
  } catch (error) {
    throw new Error(`API local não respondeu JSON válido. Corpo recebido: ${rawBody}`);
  }

  if (!response.ok) {
    throw new Error(parsed?.detalhe || parsed?.erro || `API local respondeu com status ${response.status}.`);
  }

  return parsed;
}

function mapearTabelasPrecoAtualizadas(tabelas) {
  if (!Array.isArray(tabelas)) {
    return [];
  }

  return tabelas.map((linha) => ({
    produtoPrecoId: linha?.produtoPrecoId ?? linha?.produto_preco_id ?? null,
    tabelaPreco: linha?.tabelaPreco ?? linha?.tabela_preco ?? null,
    unidade: limparTexto(linha?.unidade),
    precoAnterior: linha?.precoAnterior === null || linha?.precoAnterior === undefined ? null : Number(linha.precoAnterior),
    precoAplicado: linha?.precoAplicado === null || linha?.precoAplicado === undefined ? null : Number(linha.precoAplicado)
  }));
}

function mapearItem(item) {
  return {
    item: item?.item ?? null,
    codigo: limparTexto(item?.codigo),
    descricao: limparTexto(item?.descricao),
    desativado: limparTexto(item?.desativado),
    produtoPrecoId: item?.produtoPrecoId ?? item?.produto_preco_id ?? null,
    tabelaPrecoAtual: item?.tabelaPrecoAtual ?? item?.tabela_preco_atual ?? null,
    unidadePrecoAtual: limparTexto(item?.unidadePrecoAtual ?? item?.unidade_preco_atual),
    precoAtual: item?.precoAtual === null || item?.precoAtual === undefined ? null : Number(item.precoAtual),
    precoPromocionalAtual: item?.precoPromocionalAtual === null || item?.precoPromocionalAtual === undefined
      ? null
      : Number(item.precoPromocionalAtual),
    descricaoOriginal: limparTexto(item?.descricaoOriginal),
    descricaoAplicada: limparTexto(item?.descricaoAplicada),
    descricaoTruncada: Boolean(item?.descricaoTruncada),
    precoOriginalInformado: item?.precoOriginalInformado === null || item?.precoOriginalInformado === undefined
      ? null
      : Number(item.precoOriginalInformado),
    precoAplicado: item?.precoAplicado === null || item?.precoAplicado === undefined
      ? null
      : Number(item.precoAplicado),
    tabelaPrecoAlterada: item?.tabelaPrecoAlterada ?? null,
    tabelaPrecoPrincipalUsada: item?.tabelaPrecoPrincipalUsada ?? item?.tabela_preco_principal_usada ?? null,
    precoPrincipalAnterior: item?.precoPrincipalAnterior === null || item?.precoPrincipalAnterior === undefined
      ? null
      : Number(item.precoPrincipalAnterior),
    quantidadeTabelasAtualizadas: item?.quantidadeTabelasAtualizadas ?? item?.quantidade_tabelas_atualizadas ?? 0,
    tabelasPrecoAtualizadas: mapearTabelasPrecoAtualizadas(item?.tabelasPrecoAtualizadas ?? item?.tabelas_preco_atualizadas)
  };
}

async function listarItens(filtros = {}) {
  const dados = (await consultas.listarItens(filtros)).map(mapearItem);

  return {
    total: dados.length,
    dados
  };
}

async function buscarItem(item) {
  const itemNormalizado = normalizarInteiroPositivo(item, 'ITEM do legado inválido.');

  return {
    dado: mapearItem(await consultas.buscarItem(itemNormalizado))
  };
}

async function gravarItem({item, descricao, preco}) {
  const id = normalizarInteiroPositivo(item, 'ITEM inválido.');
  const pool = require('../../../../db/connection');
  const client = await pool.connect();
  const p = String.fromCharCode(36);
  const schema = '"fbw_9d6c6c740c584d28"';
  let tabelas = [];
  try {
    await client.query('BEGIN');
    // Preserva a cópia de importação: alterações operacionais ficam em tabelas próprias.
    await client.query('SELECT pg_advisory_xact_lock(78219402)');
    await client.query('CREATE SCHEMA IF NOT EXISTS erp_operacional');
    await client.query('CREATE TABLE IF NOT EXISTS erp_operacional.item_edicoes (item integer PRIMARY KEY, descricao text)');
    await client.query('CREATE TABLE IF NOT EXISTS erp_operacional.preco_edicoes (produtopreco integer PRIMARY KEY, preco numeric NOT NULL)');
    const found = await client.query('SELECT "ITEM" FROM '+schema+'."ITENS" WHERE "ITEM" = '+p+'1',[id]);
    if (!found.rowCount) throw new Error('Item não encontrado.');
    if (descricao !== undefined) {
      const nome = limparTexto(descricao);
      if (!nome) throw new Error('Descrição obrigatória.');
      await client.query('INSERT INTO erp_operacional.item_edicoes(item,descricao) VALUES ('+p+'1,'+p+'2) ON CONFLICT(item) DO UPDATE SET descricao=EXCLUDED.descricao',[id,nome]);
    }
    if (preco !== undefined) {
      const valor = normalizarPrecoProduto(preco);
      const rows = await client.query('SELECT pp."PRODUTOPRECO" AS id,pp."TABELAPRECO" AS tabela,convert_from(pp."UNIDADE",\'LATIN1\') AS unidade,COALESCE(e.preco,pp."PRECO") AS anterior FROM '+schema+'."PRODUTOSPRECO" pp LEFT JOIN erp_operacional.preco_edicoes e ON e.produtopreco=pp."PRODUTOPRECO" WHERE pp."ITEM" = '+p+'1',[id]);
      if (rows.rowCount !== 14 || new Set(rows.rows.map(r=>r.tabela)).size !== 14) throw new Error('Item sem as 14 tabelas de preços esperadas.');
      for (const row of rows.rows) {
        await client.query('INSERT INTO erp_operacional.preco_edicoes(produtopreco,preco) VALUES ('+p+'1,'+p+'2) ON CONFLICT(produtopreco) DO UPDATE SET preco=EXCLUDED.preco',[row.id,valor]);
        tabelas.push({produtoPrecoId:row.id,tabelaPreco:row.tabela,unidade:row.unidade,precoAnterior:row.anterior,precoAplicado:valor});
      }
    }
    await client.query('COMMIT');
  } catch(e) {await client.query('ROLLBACK').catch(()=>{});throw e;}
  finally {client.release();}
  const dado=mapearItem({...await consultas.buscarItem(id),descricaoAplicada:descricao,precoAplicado:preco,quantidadeTabelasAtualizadas:tabelas.length,tabelasPrecoAtualizadas:tabelas});
  return {mensagem:'Item atualizado no PostgreSQL.',dado};
}
async function atualizarDescricaoItem({item,descricao}) {return gravarItem({item,descricao});}
async function atualizarPrecoItem({item,preco}) {return gravarItem({item,preco});}
async function sincronizarDescricaoProduto({produtoId,item}) {
  const produto=await produtoService.buscar(produtoId);
  const preco=normalizarPrecoProduto(produto.preco);
  const result=await gravarItem({item,descricao:produto.nome,preco});
  return {...result,produto:{id:produto.id,nome:produto.nome,preco,item_legado:produto.item_legado}};
}

async function associarProdutoAoItemLegado({ produtoId, item }) {
  const produto = await produtoService.buscar(produtoId);
  const itemNormalizado = normalizarInteiroPositivo(item, 'ITEM do legado inválido.');

  if (!limparTexto(produto?.nome)) {
    throw new Error('Produto do Render sem nome válido para associação.');
  }

  normalizarPrecoProduto(produto?.preco);

  const produtoJaAssociado = await produtoService.buscarPorItemLegado(itemNormalizado, {
    ignorarProdutoId: produto.id
  });

  if (produtoJaAssociado) {
    throw new Error(`O ITEM legado ${itemNormalizado} já está associado ao produto "${limparTexto(produtoJaAssociado.nome) || `ID ${produtoJaAssociado.id}`}" (ID ${produtoJaAssociado.id}).`);
  }

  const atualizadoLegado = await sincronizarDescricaoProduto({
    produtoId: produto.id,
    item: itemNormalizado
  });

  const produtoAssociado = await produtoService.associarItemLegado(produto.id, itemNormalizado);

  return {
    mensagem: 'Associação concluída com sucesso.',
    produto: {
      id: produtoAssociado.id,
      nome: limparTexto(produtoAssociado.nome),
      preco: produtoAssociado?.preco === null || produtoAssociado?.preco === undefined ? null : Number(produtoAssociado.preco),
      item_legado: produtoAssociado.item_legado
    },
    dado: atualizadoLegado.dado
  };
}

async function desassociarProdutoDoItemLegado({ produtoId }) {
  const produto = await produtoService.buscar(produtoId);
  const itemAnterior = produto?.item_legado ?? null;

  const produtoDesassociado = await produtoService.desassociarItemLegado(produto.id);

  return {
    mensagem: itemAnterior
      ? `Produto desassociado do ITEM legado ${itemAnterior} com sucesso.`
      : 'Produto já estava sem ITEM legado associado.',
    produto: {
      id: produtoDesassociado.id,
      nome: limparTexto(produtoDesassociado.nome),
      preco: produtoDesassociado?.preco === null || produtoDesassociado?.preco === undefined ? null : Number(produtoDesassociado.preco),
      item_legado: produtoDesassociado.item_legado ?? null
    },
    itemAnterior
  };
}

async function transferirAssociacaoProdutoAoItemLegado({ produtoId, item }) {
  const produtoDestino = await produtoService.buscar(produtoId);
  const itemNormalizado = normalizarInteiroPositivo(item, 'ITEM do legado inválido.');

  if (!limparTexto(produtoDestino?.nome)) {
    throw new Error('Produto do Render sem nome válido para transferência.');
  }

  normalizarPrecoProduto(produtoDestino?.preco);

  const produtoOrigem = await produtoService.buscarPorItemLegado(itemNormalizado, {
    ignorarProdutoId: produtoDestino.id
  });

  const atualizadoLegado = await sincronizarDescricaoProduto({
    produtoId: produtoDestino.id,
    item: itemNormalizado
  });

  const transferencia = await produtoService.transferirItemLegado(produtoDestino.id, itemNormalizado);

  return {
    mensagem: produtoOrigem
      ? `ITEM legado ${itemNormalizado} transferido do produto "${limparTexto(produtoOrigem.nome) || `ID ${produtoOrigem.id}`}" para "${limparTexto(produtoDestino.nome) || `ID ${produtoDestino.id}`}" com sucesso.`
      : 'Associação atribuída com sucesso.',
    produto: {
      id: transferencia.produto.id,
      nome: limparTexto(transferencia.produto.nome),
      preco: transferencia.produto?.preco === null || transferencia.produto?.preco === undefined ? null : Number(transferencia.produto.preco),
      item_legado: transferencia.produto.item_legado
    },
    produtoAnterior: transferencia.produtoAnterior
      ? {
          id: transferencia.produtoAnterior.id,
          nome: limparTexto(transferencia.produtoAnterior.nome),
          preco: transferencia.produtoAnterior?.preco === null || transferencia.produtoAnterior?.preco === undefined ? null : Number(transferencia.produtoAnterior.preco),
          item_legado: transferencia.produtoAnterior.item_legado ?? null
        }
      : null,
    dado: atualizadoLegado.dado
  };
}

module.exports = {
  listarItens,
  buscarItem,
  atualizarDescricaoItem,
  atualizarPrecoItem,
  sincronizarDescricaoProduto,
  associarProdutoAoItemLegado,
  desassociarProdutoDoItemLegado,
  transferirAssociacaoProdutoAoItemLegado
};
