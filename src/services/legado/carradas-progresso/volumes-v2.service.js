'use strict';
const H = 'erp_operacional.pedidos_v2';
const V = 'erp_operacional.carradas_pedidos_v2';
const M = 'erp_operacional.mapa_numero_pedido';
const O = 'fbw_9d6c6c740c584d28."GEORGE_CARRADA_PEDIDOS"';
const F = 'public.carradas_pedidos_fases';
const E = 'public.carradas_pedidos_etiquetas_volumes';
const fail = message => { throw Object.assign(new Error(message), {statusCode:409}); };
const inteiro = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
const texto = n => String(n ?? '').trim();

// Somente dentro de transacao com as mesmas travas do escritor de carradas.
// Nenhum aviso externo e nenhuma atualizacao do espelho de origem.
async function salvarNaTransacao(c, p) {
  const {codigoCarrada, numeroPedido, saida, empresa, pdv, quantidade, concluido, versao} = p;
  if (![codigoCarrada,saida,empresa,pdv,quantidade].every(inteiro) || codigoCarrada <= 0 || quantidade < 0 || typeof concluido !== 'boolean' || typeof versao !== 'string' || !versao || typeof numeroPedido !== 'string' || !numeroPedido || numeroPedido !== numeroPedido.trim()) fail('Identidade, versao ou volumes invalidos.');
  const r = await c.query('SELECT h.*, h.dtmodificacao::text AS versao, m.numero_pedido AS mapa, m.numero_original, m.saida_origem, m.empresa_origem, m.pdv_origem FROM '+H+' h LEFT JOIN '+M+' m USING(numero_pedido) WHERE ((m.numero_pedido IS NOT NULL AND m.saida_origem=$1 AND m.empresa_origem=$2 AND m.pdv_origem=$3) OR (m.numero_pedido IS NULL AND h.saida_compat=$1 AND $2=-1 AND $3=0)) FOR UPDATE OF h',[saida,empresa,pdv]);
  if (r.rows.length !== 1) fail('Identidade de pedido inexistente ou ambigua.');
  const h = r.rows[0];
  if (texto(h.mapa == null ? h.numero : h.numero_original) !== numeroPedido) fail('Numero comercial divergente.');
  if (h.versao !== versao) fail('Versao desatualizada.');
  if (h.situacao !== 'N' || h.tipopadrao !== 1 || h.dataentregue != null || h.datacancelamento != null || texto(h.campo01)) fail('Pedido cancelado, entregue ou expedido.');
  const links = (await c.query('SELECT * FROM '+V+' WHERE numero_pedido=$1 FOR UPDATE',[h.numero_pedido])).rows;
  if (links.length !== 1 || links[0].codigo_carrada !== codigoCarrada || links[0].classificacao !== 'direto' || links[0].entrega != null || texto(links[0].obs_entrega)) fail('Vinculo unico direto e sem entrega obrigatorio.');
  const v = links[0];
  const raw = (await c.query('SELECT "SAIDA" AS saida,"EMPRESA" AS empresa,"PDV" AS pdv,"NUMERO" AS numero FROM '+O+' WHERE "CODIGO"=$1',[v.codigo])).rows;
  if (raw.length > 1 || (raw.length && (h.mapa == null || raw[0].saida !== saida || raw[0].empresa !== empresa || raw[0].pdv !== pdv || texto(Buffer.from(raw[0].numero ?? []).toString('latin1')) !== numeroPedido))) fail('Identidade original do vinculo divergente.');
  const fases = (await c.query("SELECT * FROM "+F+" WHERE fase_codigo='QTDE_VOLUMES' AND (saida=$1 OR trim(numero_pedido)=$2) FOR UPDATE",[saida,numeroPedido])).rows;
  if (fases.length > 1 || fases.some(f=>f.codigo_carrada!==codigoCarrada || f.saida!==saida || f.numero_pedido!==numeroPedido)) fail('Fase de volumes ambigua ou em outra carrada.');
  const etiquetas = (await c.query('SELECT 1 FROM '+E+' WHERE (saida=$1 OR trim(numero_pedido)=$2) AND (confirmado_boolean IS TRUE OR enviado_em IS NOT NULL) LIMIT 1',[saida,numeroPedido])).rows;
  // A confirmação silenciosa também pode existir apenas como fase booleana.
  const etiquetasSilenciosas = (await c.query("SELECT 1 FROM "+F+" WHERE fase_codigo='ETIQUETA_VOLUMES' AND (saida=$1 OR trim(numero_pedido)=$2) AND valor_boolean IS TRUE LIMIT 1",[saida,numeroPedido])).rows;
  const anterior = fases[0];
  if ((etiquetas.length || etiquetasSilenciosas.length) && (h.volumes == null || v.qtde_volume == null || Number(h.volumes)!==quantidade || Number(v.qtde_volume)!==quantidade || !concluido || anterior?.valor_boolean!==true)) fail('Etiqueta enviada ou confirmada: revisao necessaria.');
  if (h.volumes != null && v.qtde_volume != null && Number(h.volumes)===quantidade && Number(v.qtde_volume)===quantidade && anterior?.valor_boolean===concluido) return {alterado:false,versao,quantidade,concluido};
  const atualizado = (await c.query("UPDATE "+H+" SET volumes=$2,dtmodificacao=greatest(clock_timestamp()::timestamp,dtmodificacao+interval '1 microsecond') WHERE numero_pedido=$1 RETURNING dtmodificacao::text AS versao",[h.numero_pedido,quantidade])).rows[0];
  await c.query('UPDATE '+V+' SET qtde_volume=$2 WHERE codigo=$1',[v.codigo,quantidade]);
  await c.query("INSERT INTO "+F+" (codigo_carrada,numero_pedido,saida,fase_codigo,valor_boolean) VALUES ($1,$2,$3,'QTDE_VOLUMES',$4) ON CONFLICT (codigo_carrada,numero_pedido,fase_codigo) DO UPDATE SET valor_boolean=EXCLUDED.valor_boolean,updated_at=now()",[codigoCarrada,numeroPedido,saida,concluido]);
  return {alterado:true,versao:atualizado.versao,quantidade,concluido};
}
module.exports = {salvarNaTransacao};
