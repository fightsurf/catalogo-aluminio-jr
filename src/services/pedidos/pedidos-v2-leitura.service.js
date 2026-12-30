'use strict';
const pool=require('../../../db/connection');
async function consultarNaTransacao(client,n){
 const pedido=await client.query('SELECT *,dtmodificacao::text AS versao FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1',[n]);
 if(!pedido.rowCount)return null;
 const itens=await client.query('SELECT * FROM erp_operacional.pedidos_itens_v2 WHERE numero_pedido=$1 ORDER BY sequencia',[n]);
 const pagamentos=await client.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE numero_pedido=$1 ORDER BY codigo',[n]);
 const carradas=await client.query('SELECT v.*,c.data AS data_carrada,c.motorista AS motorista_carrada FROM erp_operacional.carradas_pedidos_v2 v JOIN erp_operacional.carradas_v2 c ON c.codigo=v.codigo_carrada WHERE v.numero_pedido=$1 ORDER BY v.codigo',[n]);
 const existe=await client.query("SELECT to_regclass('erp_operacional.pedido_valor_embutido_v2') AS tabela");
 const valor=existe.rows[0].tabela?await client.query('SELECT valor_embutido FROM erp_operacional.pedido_valor_embutido_v2 WHERE numero_pedido=$1',[n]):{rows:[]};
 return {pedido:pedido.rows[0],itens:itens.rows,pagamentos:pagamentos.rows,carradas:carradas.rows,valorEmbutido:valor.rows[0]?.valor_embutido??null};
}
async function leitura(operacao){
 const client=await pool.connect();
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const dados=await operacao(client);
  await client.query('COMMIT');
  return dados;
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}
async function consultar(numero){
 const n=Number(numero);
 if(!Number.isSafeInteger(n)||n===0||n<-2147483648||n>2147483647)throw Object.assign(new Error('Número de pedido inválido'),{status:400});
 return leitura(c=>consultarNaTransacao(c,n));
}
// Mapeia somente SAIDA original ou o identificador técnico reservado; nunca adivinha pelo número comercial.
async function consultarItensLegadoNaTransacao(c,idMestre){
 const id=Number(idMestre);
 if(!Number.isSafeInteger(id)||id<-2147483648||id>2147483647)throw Object.assign(new Error('Identificador inválido'),{status:400});
 const mapa=await c.query('SELECT numero_pedido FROM erp_operacional.mapa_numero_pedido WHERE saida_origem=$1',[id]);
 // As leituras históricas continuam disponíveis mesmo antes da preparação da estrutura nova.
 const pronto=await c.query("SELECT to_regclass('erp_operacional.pedidos_v2_saida_compat_seq') IS NOT NULL AS existe");
 const nativo=pronto.rows[0].existe?await c.query('SELECT numero_pedido FROM erp_operacional.pedidos_v2 WHERE saida_compat=$1',[id]):{rows:[],rowCount:0};
 if(mapa.rowCount+nativo.rowCount!==1)return null;
 const historico=mapa.rowCount===1;
 const n=(historico?mapa:nativo).rows[0].numero_pedido;
 // A leitura de itens nao precisa carregar pagamentos, valor embutido
 // nem repetir a lista de itens para verificar a identidade.
 const pedido=await c.query('SELECT 1 FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1',[n]);
 if(!pedido.rowCount)return null;
 const itens=historico?(await c.query('SELECT v.*,COALESCE(m.saidaitem_origem,v.saidaitem_compat) AS saida_item,CASE WHEN m.linha_origem IS NULL THEN v.sequencia ELSE m.sequencia_original END AS sequencia_exibida FROM erp_operacional.pedidos_itens_v2 v LEFT JOIN erp_operacional.mapa_itens_pedido m ON m.numero_pedido=v.numero_pedido AND m.sequencia_nova=v.sequencia WHERE v.numero_pedido=$1 ORDER BY v.sequencia',[n])).rows:(await c.query('SELECT *,saidaitem_compat AS saida_item,sequencia AS sequencia_exibida FROM erp_operacional.pedidos_itens_v2 WHERE numero_pedido=$1 ORDER BY sequencia',[n])).rows;
 // (numero_pedido,sequencia) e PK dos itens. Um JOIN que duplica
 // a sequencia sinaliza mapa ambiguo e deve falhar, como antes.
 if(new Set(itens.map(i=>i.sequencia)).size!==itens.length||itens.some(i=>i.saida_item==null))return null;
 const carradas=await c.query('SELECT v.*,c.data AS data_carrada,c.motorista AS motorista_carrada FROM erp_operacional.carradas_pedidos_v2 v JOIN erp_operacional.carradas_v2 c ON c.codigo=v.codigo_carrada WHERE v.numero_pedido=$1 ORDER BY v.codigo',[n]);
 return {numero_pedido:n,itens:itens.map(i=>({saidaItem:i.saida_item,sequencia:i.sequencia_exibida,item:i.item,descricao:String(i.descricao||'').trim(),quantidade:Number(i.quantidade),preco:Number(i.preco),subtotal:Number(i.subtotalitem)})),carradas:carradas.rows};
}
async function consultarItensLegado(idMestre){
 return leitura(c=>consultarItensLegadoNaTransacao(c,idMestre));
}

// Detalhe nativo: somente a identidade técnica, em uma única fotografia do banco.
// Nunca resolve pelo número comercial ou por um registro histórico semelhante.
async function consultarDetalheNativoNaTransacao(c,idMestre){
 const id=Number(idMestre);
 if(!Number.isSafeInteger(id)||id<=0||id>2147483647)return null;
 const pronto=await c.query("SELECT to_regclass('erp_operacional.pedidos_v2_saida_compat_seq') IS NOT NULL AS existe");
 if(!pronto.rows[0].existe)return null;
 const r=await c.query('SELECT numero_pedido FROM erp_operacional.pedidos_v2 WHERE saida_compat=$1',[id]);
 if(!r.rowCount)return null;
 if(r.rowCount!==1)throw new Error('Identificador nativo ambíguo.');
 const n=r.rows[0].numero_pedido;
 const hist=await c.query('SELECT 1 FROM erp_operacional.mapa_numero_pedido WHERE numero_pedido=$1 OR saida_origem=$2 UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."SAIDAS" WHERE "SAIDA"=$2',[n,id]);
 if(hist.rowCount)throw new Error('Identificador nativo conflita com histórico.');
 return montarDetalhe(c,id,n,null);
}
// Apenas identidade histórica completa e sem colisão com nova identidade.
// Não atribui a uma saída comercial um ID por similaridade de número.
async function identificarHistorico(c,id){
 const m=await c.query('SELECT * FROM erp_operacional.mapa_numero_pedido WHERE saida_origem=$1',[id]);
 if(m.rowCount!==1)return null;
 const mapa=m.rows[0];
 if(mapa.empresa_origem==null||mapa.pdv_origem==null||!String(mapa.numero_original??'').trim())return null;
 const origem=await c.query('SELECT "EMPRESA" AS empresa,"PDV" AS pdv,"NUMERO" AS numero FROM fbw_9d6c6c740c584d28."SAIDAS" WHERE "SAIDA"=$1',[id]);
 if(origem.rowCount!==1)return null;
 const o=origem.rows[0];
 if(o.empresa!==mapa.empresa_origem||o.pdv!==mapa.pdv_origem||Buffer.from(o.numero??[]).toString('latin1').trim()!==String(mapa.numero_original).trim())return null;
 return mapa;
}
async function consultarDetalheHistoricoNaTransacao(c,id,{permitirCancelado=false}={}){
 if(!Number.isSafeInteger(id)||id<=0||id>2147483647)return null;
 const mapa=await identificarHistorico(c,id);
 if(!mapa)return null;
 const colisao=await c.query('SELECT 1 FROM erp_operacional.pedidos_v2 WHERE saida_compat=$1',[id]);
 if(colisao.rowCount)return null;
 return montarDetalhe(c,id,mapa.numero_pedido,mapa,{permitirCancelado});
}
async function montarDetalhe(c,id,n,mapa,{permitirCancelado=false}={}){
 const dados=await consultarNaTransacao(c,n);
 if(!dados)return null;
 const h=dados.pedido;
 if(mapa&&(h.saida_compat!=null||h.tipopadrao!==1||!(h.situacao==='N'&&h.datacancelamento==null||permitirCancelado&&h.situacao==='C'&&h.datacancelamento!=null)||(h.dataentregue!=null&&!String(h.campo01??'').trim())||!h.versao||String(h.numero??'').trim()!==String(mapa.numero_original).trim()))return null;
 const cliente=await c.query('SELECT id,nome,cidade,uf,telefone_principal FROM public.clientes WHERE id=$1',[h.favorecido]);
 const vendedor=await c.query('SELECT id,nome FROM public.vendedores WHERE id=$1',[h.vendedor]);
 if(cliente.rowCount!==1||vendedor.rowCount!==1){if(mapa)return null;throw new Error('Cadastro do pedido nativo não identificado.');}
 let itens;
 if(mapa){
  const lido=await consultarItensLegadoNaTransacao(c,id);
  if(!lido||!lido.itens.length||new Set(lido.itens.map(i=>i.saidaItem)).size!==lido.itens.length)return null;
  itens=lido.itens;
  // Se já existe um registro de rateio antigo, a leitura anterior mantém
  // sua lógica específica. Não esconde nem converte registro antigo.
  if((await c.query('SELECT 1 FROM public.pedido_valor_embutido_operacoes WHERE pedido_ref=$1 OR trim(pedido_numero) IN ($2,$3) LIMIT 1',[id,String(mapa.numero_original).trim(),String(n)])).rowCount)return null;
 }else{
  if(dados.itens.some(i=>i.saidaitem_compat==null))throw new Error('Item nativo sem identificador.');
  itens=dados.itens.map(i=>({saidaItem:i.saidaitem_compat,sequencia:i.sequencia,item:i.item,descricao:String(i.descricao??'').trim(),quantidade:Number(i.quantidade),preco:Number(i.preco),subtotal:Number(i.subtotalitem)}));
 }
 if(dados.carradas.length>1||dados.carradas.some(l=>l.classificacao!=='direto')){if(mapa)return null;throw new Error('Vínculo nativo de carrada em revisão.');}
 const l=dados.carradas[0];
 const carradaAtual=l?{codigo:l.codigo_carrada,data:l.data_carrada,descricao:(l.motorista_carrada instanceof Uint8Array?Buffer.from(l.motorista_carrada).toString('latin1'):String(l.motorista_carrada??'')).trim()}:null;
 // "totalPago" no contrato antigo significa soma de lançamentos, inclusive pendentes.
 // A soma de pagamentos efetivamente liquidados continua disponível separadamente.
 const resumo=(await c.query("SELECT round(COALESCE(sum(valor),0),2) AS total,round(COALESCE(sum(valor) FILTER(WHERE trim(upper(pago))='S'),0),2) AS liquidado,round($2::numeric-COALESCE(sum(valor),0),2) AS saldo FROM erp_operacional.pagamentos_v2 WHERE numero_pedido=$1",[n,h.total])).rows[0];
 const f=cliente.rows[0],v=vendedor.rows[0];
 return {
  origemPostgresV2:true,...(mapa?{historicoPostgresV2:true}:{}),versao:h.versao,idMestre:id,saida:id,empresa:mapa?.empresa_origem??-1,pdv:mapa?.pdv_origem??0,numero:mapa?.numero_original??h.numero,
  data:h.data,dataExpedicao:h.campo01??null,total:Number(h.total),totalPago:Number(resumo.total),totalLiquidado:Number(resumo.liquidado),saldoRestante:Number(resumo.saldo),
  obs:h.obs??'',situacao:h.situacao,motivoCancelamento:h.motivocancelamento??'',funcCancelamento:h.funccancelamento??null,dataCancelamento:h.datacancelamento??null,volumes:Number(h.volumes??0),
  cliente:{favorecido:f.id,nome:f.nome,cidade:f.cidade,uf:f.uf,telefonePrincipal:f.telefone_principal},
  vendedor:{favorecido:v.id,nome:v.nome},carradaAtual,
  itens,
  valorEmbutido:dados.valorEmbutido
 };
}
async function consultarDetalheNativo(idMestre){
 return leitura(c=>consultarDetalheNativoNaTransacao(c,idMestre));
}
// Cópia é uma operação de leitura da origem: não carrega pagamentos,
// expedição, NF, fases, etiquetas ou rateio para o novo pedido. O token
// identifica o cabeçalho e todos os itens apresentados ao usuário.
async function consultarOrigemCopiaNaTransacao(c,id,{bloquear=false}={}){
 id=Number(id);
 if(!Number.isSafeInteger(id)||id<=0||id>2147483647)return null;
 const nativo=await c.query('SELECT numero_pedido FROM erp_operacional.pedidos_v2 WHERE saida_compat=$1',[id]);
 const mapa=await identificarHistorico(c,id);
 if(nativo.rowCount+(mapa?1:0)!==1)return null;
 if(nativo.rowCount&&(await c.query('SELECT 1 FROM fbw_9d6c6c740c584d28."SAIDAS" WHERE "SAIDA"=$1',[id])).rowCount)return null;
 const n=mapa?mapa.numero_pedido:nativo.rows[0].numero_pedido;
 const raw=await c.query('SELECT *,dtmodificacao::text AS versao FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1'+(bloquear?' FOR SHARE':''),[n]);
 if(raw.rowCount!==1)return null;
 const h=raw.rows[0];
 if(h.tipopadrao!==1||h.situacao!=='N'||h.datacancelamento!=null||!Number.isSafeInteger(h.favorecido)||!Number.isSafeInteger(h.vendedor)||h.favorecido<=0||h.vendedor<=0)return null;
 if(mapa?(h.saida_compat!=null||String(h.numero??'').trim()!==String(mapa.numero_original).trim()):(h.saida_compat!==id))return null;
 const itens=(await c.query('SELECT * FROM erp_operacional.pedidos_itens_v2 WHERE numero_pedido=$1 ORDER BY sequencia'+(bloquear?' FOR SHARE':''),[n])).rows;
 const mapeados=await consultarItensLegadoNaTransacao(c,id);
 if(!mapeados||!itens.length||mapeados.itens.length!==itens.length||new Set(mapeados.itens.map(i=>i.saidaItem)).size!==itens.length||itens.some(i=>i.situacao!=='N'))return null;
 const assinatura=require('node:crypto').createHash('sha256').update(JSON.stringify([id,n,h.versao,h.favorecido,h.vendedor,h.obs,h.situacao,h.total,mapeados.itens])).digest('hex');
 return {h,itens,itensExibidos:mapeados.itens,versaoCopia:'copia-v2:'+assinatura};
}
async function consultarVersaoCopia(id,itensExibidos){
 return leitura(async c=>{
  const origem=await consultarOrigemCopiaNaTransacao(c,id);
  if(!origem)return null;
  if(itensExibidos!==undefined){
   const chave=itens=>Array.isArray(itens)?itens.map(i=>JSON.stringify([Number(i.saidaItem??i.SAIDAITEM),Number(i.item??i.ITEM),String(i.descricao??'').trim(),Number(i.quantidade),Number(i.preco)])).sort().join('|'):null;
   if(chave(itensExibidos)!==chave(origem.itensExibidos))return null;
  }
  return origem.versaoCopia;
 });
}
async function consultarDetalheEditavelNaTransacao(c,id){
 const nativo=await consultarDetalheNativoNaTransacao(c,id);
 if(nativo||process.env.PEDIDOS_V2_HISTORICO_EDICAO!=='1')return nativo;
 return consultarDetalheHistoricoNaTransacao(c,Number(id));
}
async function consultarDetalheEditavel(id){return leitura(c=>consultarDetalheEditavelNaTransacao(c,id));}
module.exports={consultar,consultarItensLegado,consultarItensLegadoNaTransacao,consultarDetalheNativo,consultarDetalheNativoNaTransacao,consultarDetalheEditavel,consultarDetalheEditavelNaTransacao,consultarDetalheHistoricoNaTransacao,identificarHistorico,consultarOrigemCopiaNaTransacao,consultarVersaoCopia};
