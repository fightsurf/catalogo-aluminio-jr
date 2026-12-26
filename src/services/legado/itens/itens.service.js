const consultas = require('../postgres-leitura/itens.service');
const { prepare, CONTRACT_HASH } = require('../postgres-leitura/query');

function limparTexto(valor) {
  if (typeof valor !== 'string') {
    return '';
  }

  return valor.trim();
}

function normalizarInteiroPositivo(valor, mensagem) {
  const numero = Number(valor);

  if (!/^\d+$/.test(String(valor)) || !Number.isInteger(numero) || numero <= 0) {
    throw new Error(mensagem);
  }

  return numero;
}

function normalizarPrecoProduto(valor) {
  if (valor === undefined || valor === null || `${valor}`.trim() === '') {
    throw new Error('Produto do Render sem preço válido para sincronismo.');
  }

  const texto = String(valor).trim().replace(',', '.');
  const numero = /^\d+(?:\.\d+)?$/.test(texto) ? Number(texto) : NaN;

  if (!Number.isFinite(numero) || numero < 0) {
    throw new Error('Produto do Render sem preço válido para sincronismo.');
  }

  return Math.round(numero * 1000) / 1000;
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

// Nome, preço e associação são gravados na mesma transação PostgreSQL.
async function transacao(fn, {teste=false}={}) {
  const client=await require('../../../../db/connection').connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query('SELECT pg_advisory_xact_lock(78219402)');
    const result=await client.query('SELECT target_schema,tables FROM migracao_web_firebird_v1.jobs WHERE contract_hash=$1',[CONTRACT_HASH]);
    const job=result.rows[0];
    const copiaCompleta=name=>{
      const table=job?.tables?.find(t=>t.nome===name);
      return table && /^\d+$/.test(String(table.total)) && /^\d+$/.test(String(table.copied)) &&
        String(table.total)===String(table.copied) && !table.error && !Object.hasOwn(table,'waiver');
    };
    if(result.rows.length!==1 || !/^fbw_[0-9a-f]{16}$/.test(job?.target_schema||'') ||
       !['ITENS','PRODUTOSPRECO'].every(copiaCompleta)) throw new Error('Cópia PostgreSQL de itens e preços incompleta.');
    await client.query('CREATE SCHEMA IF NOT EXISTS erp_operacional');
    await client.query('CREATE TABLE IF NOT EXISTS erp_operacional.item_edicoes (item integer PRIMARY KEY, descricao text)');
    await client.query('CREATE TABLE IF NOT EXISTS erp_operacional.preco_edicoes (produtopreco integer PRIMARY KEY, preco numeric NOT NULL)');
    const value=await fn(client,job.target_schema);
    await client.query(teste?'ROLLBACK':'COMMIT');
    return value;
  } catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}
  finally{client.release();}
}
async function gravarItemNaTransacao(client,schema,{item,descricao,preco}) {
  const id=normalizarInteiroPositivo(item,'ITEM inválido.');
  const physical='"'+schema+'"';
  const found=await client.query('SELECT "ITEM" FROM '+physical+'."ITENS" WHERE "ITEM"=$1',[id]);
  if(found.rows.length!==1)throw new Error('Item não encontrado.');
  const nome=descricao===undefined?undefined:limparTexto(descricao);
  if(nome!==undefined&&!nome)throw new Error('Descrição obrigatória.');
  const valor=preco===undefined?undefined:normalizarPrecoProduto(preco);
  if(nome!==undefined) await client.query('INSERT INTO erp_operacional.item_edicoes(item,descricao) VALUES($1,$2) ON CONFLICT(item) DO UPDATE SET descricao=EXCLUDED.descricao',[id,nome]);
  const tabelas=[];
  if(valor!==undefined){
    const rows=await client.query('SELECT pp."PRODUTOPRECO" AS id,pp."TABELAPRECO" AS tabela,convert_from(pp."UNIDADE",\'LATIN1\') AS unidade,COALESCE(e.preco,pp."PRECO") AS anterior FROM '+physical+'."PRODUTOSPRECO" pp LEFT JOIN erp_operacional.preco_edicoes e ON e.produtopreco=pp."PRODUTOPRECO" WHERE pp."ITEM"=$1',[id]);
    if(rows.rows.length!==14 || new Set(rows.rows.map(r=>r.tabela)).size!==14 || rows.rows.some(r=>r.tabela==null||r.id==null))throw new Error('Item sem as 14 tabelas de preços esperadas.');
    for(const row of rows.rows){
      await client.query('INSERT INTO erp_operacional.preco_edicoes(produtopreco,preco) VALUES($1,$2) ON CONFLICT(produtopreco) DO UPDATE SET preco=EXCLUDED.preco',[row.id,valor]);
      tabelas.push({produtoPrecoId:row.id,tabelaPreco:row.tabela,unidade:row.unidade,precoAnterior:row.anterior,precoAplicado:valor});
    }
  }
  // Consulta o comprovante dentro da própria transação; uma falha de leitura também reverte a escrita.
  const query=async(sql,params)=>{const q=prepare(sql,params,schema,{itens:true,precos:true});return (await client.query(q.text,q.values)).rows;};
  const dado=mapearItem({...await consultas.buscarItem(id,query),descricaoAplicada:nome,precoAplicado:valor,quantidadeTabelasAtualizadas:tabelas.length,tabelasPrecoAtualizadas:tabelas});
  return {mensagem:'Item atualizado no PostgreSQL.',dado};
}
async function atualizarDescricaoItem({item,descricao}) {
  if(descricao===undefined)throw new Error('Descrição obrigatória.');
  return transacao((c,s)=>gravarItemNaTransacao(c,s,{item,descricao}));
}
async function atualizarPrecoItem({item,preco}) {
  if(preco===undefined)throw new Error('Preço obrigatório.');
  return transacao((c,s)=>gravarItemNaTransacao(c,s,{item,preco}));
}
function dtoProduto(p){return {id:p.id,nome:limparTexto(p.nome),preco:p.preco==null?null:Number(p.preco),item_legado:p.item_legado??null};}
async function produtoNaTransacao(client,schema,{produtoId,item},modo){
  const id=normalizarInteiroPositivo(produtoId,'Produto inválido.');
  const itemId=normalizarInteiroPositivo(item,'ITEM inválido.');
  // A ordenação dos locks impede inversões entre transferências e alterações de cadastro.
  const locked=await client.query('SELECT id,nome,preco,item_legado FROM public.produtos WHERE id=$1 OR item_legado=$2 ORDER BY id FOR UPDATE',[id,itemId]);
  const produto=locked.rows.find(r=>Number(r.id)===id);
  if(!produto)throw new Error('Produto não encontrado.');
  const anterior=locked.rows.find(r=>Number(r.item_legado)===itemId&&Number(r.id)!==id)||null;
  if(modo==='associar'&&anterior)throw new Error(`O ITEM legado ${itemId} já está associado a outro produto no PostgreSQL.`);
  const atualizado=await gravarItemNaTransacao(client,schema,{item:itemId,descricao:produto.nome,preco:produto.preco});
  if(modo==='sincronizar')return {...atualizado,produto:dtoProduto(produto)};
  if(modo==='transferir'&&anterior)await client.query('UPDATE public.produtos SET item_legado=NULL,updated_at=NOW() WHERE id=$1',[anterior.id]);
  const saved=await client.query('UPDATE public.produtos SET item_legado=$1,updated_at=NOW() WHERE id=$2 RETURNING id,nome,preco,item_legado',[itemId,id]);
  if(saved.rows.length!==1)throw new Error('Não foi possível confirmar a associação.');
  return {mensagem:modo==='transferir'&&anterior?'Associação transferida com sucesso.':'Associação concluída com sucesso.',
    produto:dtoProduto(saved.rows[0]),...(modo==='transferir'?{produtoAnterior:anterior?{id:anterior.id,nome:limparTexto(anterior.nome),item_legado:anterior.item_legado}:null}:{}),dado:atualizado.dado};
}
async function sincronizarDescricaoProduto(payload){return transacao((c,s)=>produtoNaTransacao(c,s,payload,'sincronizar'));}
async function associarProdutoAoItemLegado(payload){return transacao((c,s)=>produtoNaTransacao(c,s,payload,'associar'));}
async function transferirAssociacaoProdutoAoItemLegado(payload){return transacao((c,s)=>produtoNaTransacao(c,s,payload,'transferir'));}
async function desassociarProdutoDoItemLegado({produtoId}){
  const id=normalizarInteiroPositivo(produtoId,'Produto inválido.');
  const c=await require('../../../../db/connection').connect();
  try{
    await c.query('BEGIN');await c.query("SET LOCAL lock_timeout = '5s'");await c.query('SELECT pg_advisory_xact_lock(78219402)');
    const result=await c.query('SELECT id,item_legado FROM public.produtos WHERE id=$1 FOR UPDATE',[id]);
    if(result.rows.length!==1)throw new Error('Produto não encontrado.');
    const itemAnterior=result.rows[0].item_legado??null;
    const saved=await c.query('UPDATE public.produtos SET item_legado=NULL,updated_at=NOW() WHERE id=$1 RETURNING id,nome,preco,item_legado',[id]);
    if(saved.rows.length!==1)throw new Error('Não foi possível confirmar a desassociação.');
    await c.query('COMMIT');
    return {mensagem:itemAnterior?'Produto desassociado com sucesso.':'Produto já estava sem ITEM legado associado.',produto:dtoProduto(saved.rows[0]),itemAnterior};
  }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function testarCicloPostgres(){
  return transacao(async(c,s)=>{
    const r=await c.query("SELECT id,item_legado FROM public.produtos WHERE ativo AND item_legado IS NOT NULL AND preco IS NOT NULL ORDER BY id LIMIT 2");
    if(r.rows.length!==2)throw new Error('Sem dois produtos associados para o teste.');
    const [origem,destino]=r.rows, item=origem.item_legado;
    const resultado=await produtoNaTransacao(c,s,{produtoId:destino.id,item},'transferir');
    const check=await c.query('SELECT id,item_legado FROM public.produtos WHERE id IN($1,$2) ORDER BY id',[origem.id,destino.id]);
    if(resultado.dado.quantidadeTabelasAtualizadas!==14||Number(resultado.produto.item_legado)!==Number(item)||
      check.rows.find(v=>v.id===origem.id)?.item_legado!==null||Number(check.rows.find(v=>v.id===destino.id)?.item_legado)!==Number(item))
      throw new Error('Transferência atômica de item divergente.');
    return {item,produtoOrigem:origem.id,produtoDestino:destino.id,itemAnteriorDestino:destino.item_legado,
      tabelasAtualizadas:14,transferenciaAtomica:true,comprovanteNaTransacao:true,semPersistencia:true};
  },{teste:true});
}
module.exports={listarItens,buscarItem,atualizarDescricaoItem,atualizarPrecoItem,sincronizarDescricaoProduto,
  associarProdutoAoItemLegado,desassociarProdutoDoItemLegado,transferirAssociacaoProdutoAoItemLegado,testarCicloPostgres};
