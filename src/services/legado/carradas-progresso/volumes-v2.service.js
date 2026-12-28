'use strict';
const H = 'erp_operacional.pedidos_v2';
const V = 'erp_operacional.carradas_pedidos_v2';
const M = 'erp_operacional.mapa_numero_pedido';
const O = 'fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"';
const F = 'public.carradas_pedidos_fases';
const E = 'public.carradas_pedidos_etiquetas_volumes';
const I = 'erp_operacional.pedidos_itens_v2';

// A versão e as três chaves técnicas são entregues à tela sem fallback.
async function buscarVersoesDaCarrada(c, codigoCarrada) {
  const r = await c.query(`SELECT v.codigo, trim(CASE WHEN m.numero_pedido IS NULL THEN h.numero ELSE m.numero_original END) AS numero,
    CASE WHEN m.numero_pedido IS NULL THEN h.saida_compat ELSE m.saida_origem END AS saida,
    CASE WHEN m.numero_pedido IS NULL THEN -1 ELSE m.empresa_origem END AS empresa,
    CASE WHEN m.numero_pedido IS NULL THEN 0 ELSE m.pdv_origem END AS pdv,
    h.dtmodificacao::text AS versao,v.qtde_volume,trim(h.campo01) AS data_expedicao,
    (SELECT count(*)::int FROM ${F} f WHERE f.fase_codigo='QTDE_VOLUMES' AND (f.saida=CASE WHEN m.numero_pedido IS NULL THEN h.saida_compat ELSE m.saida_origem END OR trim(f.numero_pedido)=trim(CASE WHEN m.numero_pedido IS NULL THEN h.numero ELSE m.numero_original END))) AS fases,
    (SELECT bool_or(f.valor_boolean) FROM ${F} f WHERE f.fase_codigo='QTDE_VOLUMES' AND (f.saida IS NULL OR f.saida=CASE WHEN m.numero_pedido IS NULL THEN h.saida_compat ELSE m.saida_origem END) AND trim(f.numero_pedido)=trim(CASE WHEN m.numero_pedido IS NULL THEN h.numero ELSE m.numero_original END)) AS fase
    FROM ${V} v JOIN ${H} h USING(numero_pedido) LEFT JOIN ${M} m USING(numero_pedido)
    WHERE v.codigo_carrada=$1 AND v.classificacao='direto'`, [codigoCarrada]);
  return r.rows;
}
async function calcularNaTransacao(c, numeroPedido) {
  const r = await c.query(`SELECT i.sequencia,i.item,i.descricao,i.quantidade,p.id AS produto_id,p.nome AS produto,p.capacidade_caixa
    FROM ${I} i LEFT JOIN public.produtos p ON p.item_legado=i.item
    WHERE i.numero_pedido=$1 AND COALESCE(trim(upper(i.situacao)),'')<>'C'
    ORDER BY i.sequencia`,[numeroPedido]);
  if (!r.rows.length) fail('Pedido sem itens para calcular volumes.');
  const vistos = new Set();
  let soma = 0;
  const itens = r.rows.map(row=>{
    if (vistos.has(row.sequencia) || row.produto_id == null || row.capacidade_caixa == null ||
      !Number.isFinite(Number(row.capacidade_caixa)) || Number(row.capacidade_caixa)<0 ||
      row.quantidade == null || !Number.isFinite(Number(row.quantidade)) || Number(row.quantidade)<0) fail('Item sem capacidade ou associação única: informe os volumes manualmente.');
    vistos.add(row.sequencia);
    const capacidade=Number(row.capacidade_caixa), quantidade=Number(row.quantidade);
    const volumes=capacidade===0?'IGNORADO':quantidade/capacidade;
    if (capacidade) soma+=volumes;
    return {produto_id:row.produto_id,produto:row.produto,quantidade,multiplicador:1,quantidade_final:quantidade,capacidade_caixa:capacidade,volumes};
  });
  const quantidade=Math.ceil(soma);
  if (!inteiro(quantidade) || quantidade<0) fail('Quantidade calculada fora da faixa.');
  return {quantidade,itens};
}
const fail = message => { throw Object.assign(new Error(message), {statusCode:409}); };
const inteiro = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
const texto = n => String(n ?? '').trim();

async function resolverPedidoNaTransacao(c, {codigoCarrada,numeroPedido,saida,empresa,pdv,versao}) {
  if (![codigoCarrada,saida,empresa,pdv].every(inteiro) || codigoCarrada<=0 || typeof versao!=='string' || !versao || typeof numeroPedido!=='string' || !numeroPedido || numeroPedido!==numeroPedido.trim()) fail('Identidade ou versao invalidas.');
  const r = await c.query('SELECT h.*, h.dtmodificacao::text AS versao, m.numero_pedido AS mapa, m.numero_original, m.saida_origem, m.empresa_origem, m.pdv_origem FROM '+H+' h LEFT JOIN '+M+' m USING(numero_pedido) WHERE ((m.numero_pedido IS NOT NULL AND m.saida_origem=$1 AND m.empresa_origem=$2 AND m.pdv_origem=$3) OR (m.numero_pedido IS NULL AND h.saida_compat=$1 AND $2=-1 AND $3=0)) FOR UPDATE OF h',[saida,empresa,pdv]);
  if (r.rows.length !== 1) fail('Identidade de pedido inexistente ou ambigua.');
  const h = r.rows[0];
  if (texto(h.mapa == null ? h.numero : h.numero_original) !== numeroPedido) fail('Numero comercial divergente.');
  if (h.versao !== versao) fail('Versao desatualizada. Atualize a tela.');
  if (h.situacao !== 'N' || h.tipopadrao !== 1 || h.dataentregue != null || h.datacancelamento != null) fail('Pedido cancelado, entregue ou inativo.');
  const links = (await c.query('SELECT * FROM '+V+' WHERE numero_pedido=$1 FOR UPDATE',[h.numero_pedido])).rows;
  if (links.length !== 1 || links[0].codigo_carrada !== codigoCarrada || links[0].classificacao !== 'direto') fail('Vinculo unico direto obrigatorio.');
  const v = links[0];
  const raw = (await c.query('SELECT "SAIDA" AS saida,"EMPRESA" AS empresa,"PDV" AS pdv,"NUMERO" AS numero FROM '+O+' WHERE "CODIGO"=$1',[v.codigo])).rows;
  if (raw.length > 1 || (raw.length && (h.mapa == null || raw[0].saida !== saida || raw[0].empresa !== empresa || raw[0].pdv !== pdv || texto(Buffer.from(raw[0].numero ?? []).toString('latin1')) !== numeroPedido))) fail('Identidade original do vinculo divergente.');
  return {h,v};
}

// Somente dentro de transacao com as mesmas travas do escritor de carradas.
// Nenhum aviso externo e nenhuma atualizacao do espelho de origem.
async function salvarNaTransacao(c, p) {
  const {codigoCarrada, numeroPedido, saida, empresa, pdv, concluido, versao, automatico=false} = p;
  let quantidade=p.quantidade, itens=[];
  if (![codigoCarrada,saida,empresa,pdv].every(inteiro) || codigoCarrada <= 0 || (automatico !== false && automatico !== true) || (automatico ? concluido !== false : !inteiro(quantidade) || quantidade < 0) || typeof concluido !== 'boolean' || typeof versao !== 'string' || !versao || typeof numeroPedido !== 'string' || !numeroPedido || numeroPedido !== numeroPedido.trim()) fail('Identidade, versao ou volumes invalidos.');
  const {h,v}=await resolverPedidoNaTransacao(c,p);
  // A expedição e os dados de entrega não tornam a quantidade imutável.
  // A gravação altera apenas volumes e sua fase, sem tocar campo01,
  // entrega ou observações. O resolvedor mantém a identidade/conflitos.
  const fases = (await c.query("SELECT * FROM "+F+" WHERE fase_codigo='QTDE_VOLUMES' AND (saida=$1 OR trim(numero_pedido)=$2) FOR UPDATE",[saida,numeroPedido])).rows;
  // A identidade deve ser inequívoca mesmo para fases históricas. Se
  // houver somente uma fase do pedido em outra carrada, restaura seu vínculo.
  if (fases.length > 1 || fases.some(f=>texto(f.numero_pedido)!==numeroPedido || (f.saida!=null && f.saida!==saida))) fail('Fase de volumes ambigua ou com identidade divergente.');
  const anterior = fases[0];
  const faseAtual = anterior?.codigo_carrada===codigoCarrada && anterior.saida===saida && anterior.numero_pedido===numeroPedido;
  if (automatico) ({quantidade,itens}=await calcularNaTransacao(c,h.numero_pedido));
  // Etiquetas e notificações permanecem intactas. Quando a quantidade ou
  // sua confirmação muda, informe ao operador que o material anterior pode
  // precisar de reimpressão; nunca dispare novo envio automaticamente.
  const mudouQuantidadeOuConfirmacao=h.volumes==null || v.qtde_volume==null || Number(h.volumes)!==quantidade || Number(v.qtde_volume)!==quantidade || anterior?.valor_boolean!==concluido;
  if (!mudouQuantidadeOuConfirmacao && faseAtual) return {alterado:false,versao,quantidade,concluido,confirmacaoNova:false,itens};
  let etiquetaPrecisaReimpressao=false;
  if(mudouQuantidadeOuConfirmacao){
    const etiquetas=(await c.query('SELECT 1 FROM '+E+' WHERE (saida=$1 OR trim(numero_pedido)=$2) AND (confirmado_boolean IS TRUE OR enviado_em IS NOT NULL) LIMIT 1',[saida,numeroPedido])).rows;
    const silenciosas=(await c.query("SELECT 1 FROM "+F+" WHERE fase_codigo='ETIQUETA_VOLUMES' AND (saida=$1 OR trim(numero_pedido)=$2) AND valor_boolean IS TRUE LIMIT 1",[saida,numeroPedido])).rows;
    etiquetaPrecisaReimpressao=Boolean(etiquetas.length||silenciosas.length);
  }
  if (anterior && !faseAtual) {
    await c.query("UPDATE "+F+" SET codigo_carrada=$1,numero_pedido=$2,saida=$3 WHERE fase_codigo='QTDE_VOLUMES' AND codigo_carrada=$4 AND numero_pedido=$5",[codigoCarrada,numeroPedido,saida,anterior.codigo_carrada,anterior.numero_pedido]);
  }
  const atualizado = (await c.query("UPDATE "+H+" SET volumes=$2,dtmodificacao=greatest(clock_timestamp()::timestamp,dtmodificacao+interval '1 microsecond') WHERE numero_pedido=$1 RETURNING dtmodificacao::text AS versao",[h.numero_pedido,quantidade])).rows[0];
  await c.query('UPDATE '+V+' SET qtde_volume=$2 WHERE codigo=$1',[v.codigo,quantidade]);
  await c.query("INSERT INTO "+F+" (codigo_carrada,numero_pedido,saida,fase_codigo,valor_boolean) VALUES ($1,$2,$3,'QTDE_VOLUMES',$4) ON CONFLICT (codigo_carrada,numero_pedido,fase_codigo) DO UPDATE SET valor_boolean=EXCLUDED.valor_boolean,updated_at=now()",[codigoCarrada,numeroPedido,saida,concluido]);
  return {alterado:true,versao:atualizado.versao,quantidade,concluido,confirmacaoNova:concluido && anterior?.valor_boolean!==true,itens,etiquetaPrecisaReimpressao};
}
module.exports = {salvarNaTransacao,buscarVersoesDaCarrada,resolverPedidoNaTransacao};

