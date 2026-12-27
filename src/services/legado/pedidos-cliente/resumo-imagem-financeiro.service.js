'use strict';

// O cliente seleciona identidades e confirma os valores exibidos, mas a imagem
// só utiliza valores conferidos de novo no PostgreSQL, numa única fotografia.
const SQL = `
WITH selecionados AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS r(empresa int, saida int, pdv int)
), candidatos AS (
  SELECT r.*, m.numero_pedido, m.numero_original
  FROM selecionados r
  JOIN erp_operacional.mapa_numero_pedido m
    ON m.empresa_origem=r.empresa AND m.saida_origem=r.saida AND m.pdv_origem=r.pdv
  UNION ALL
  SELECT r.*, h.numero_pedido, NULL::text AS numero_original
  FROM selecionados r
  JOIN erp_operacional.pedidos_v2 h ON h.saida_compat=r.saida
  WHERE r.empresa=-1 AND r.pdv=0
    AND NOT EXISTS (SELECT 1 FROM erp_operacional.mapa_numero_pedido m WHERE m.numero_pedido=h.numero_pedido)
)
SELECT c.empresa,c.saida,c.pdv,h.numero_pedido,
       COALESCE(c.numero_original,h.numero) AS numero,h.data,h.favorecido,h.situacao,h.tipopadrao,
       ROUND(h.total,2)::text AS total,
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
         'codigo',v.codigo,'cliente_id',v.cliente_id,'valor',v.valor::text,
         'classificacao',v.classificacao,'revisao_cliente',a.revisao_cliente))
         FROM erp_operacional.pagamentos_v2 v
         LEFT JOIN erp_operacional.auditoria_vinculos_financeiros_v2 a ON a.codigo=v.codigo
         WHERE v.numero_pedido=h.numero_pedido),'[]'::jsonb) AS pagamentos,
       COALESCE((SELECT jsonb_agg(to_jsonb(b)) FROM public.cliente_credito_lancamentos b
         WHERE b.tipo='BAIXA_PARA_CREDITO' AND b.cancelado_em IS NULL
           AND b.origem_empresa=c.empresa AND b.origem_saida=c.saida AND b.origem_pdv=c.pdv),'[]'::jsonb) AS baixas
FROM candidatos c JOIN erp_operacional.pedidos_v2 h ON h.numero_pedido=c.numero_pedido
`;

function erro(mensagem) {
  return Object.assign(new Error(mensagem), { statusCode: 409, code: 'RESUMO_FINANCEIRO_NAO_CONFIRMADO' });
}
function inteiro(v) {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^-?\d+$/.test(v.trim()))) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= -2147483648 && n <= 2147483647 ? n : null;
}
function centavos(v) {
  if (typeof v !== 'number' && (typeof v !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(v.trim()))) return null;
  const n = Number(v);
  const c = Math.round(n * 100);
  return Number.isFinite(n) && Number.isSafeInteger(c) && Math.abs(n * 100 - c) < 0.00001 ? c : null;
}
function chave(p) {
  const empresa = inteiro(p?.empresa), saida = inteiro(p?.saida), pdv = inteiro(p?.pdv);
  if (empresa === null || saida === null || saida <= 0 || pdv === null) throw erro('Identidade completa do pedido não confirmada. Atualize o histórico.');
  return { empresa, saida, pdv, id: [empresa, saida, pdv].join('|') };
}

async function conferir(favorecido, pedidos, db, credito, consultarHistorico) {
  const cliente = inteiro(favorecido);
  if (cliente === null || cliente <= 0) throw erro('Cliente inválido.');
  if (!Array.isArray(pedidos) || pedidos.length < 1 || pedidos.length > 150) throw erro('Selecione de 1 a 150 pedidos.');
  const selecionados = pedidos.map(p => {
    const identidade = chave(p);
    const valores = [p.total,p.totalPago,p.saldoRestante].map(centavos);
    if (valores.some(v=>v===null) || p.baixaCreditoEmRevisao === true || p.saldoConfirmado === false || p.resumoFinanceiroDisponivel === false) {
      throw erro('Saldo indisponível ou em revisão. Atualize o histórico antes de enviar.');
    }
    const numero = String(p.numero ?? '').trim();
    if (!numero) throw erro('Número do pedido não confirmado.');
    return { ...identidade, numero, valores };
  });
  if (new Set(selecionados.map(p=>p.id)).size !== selecionados.length) throw erro('Pedido repetido na seleção.');
  if (!db) {
    if (process.env.PEDIDOS_V2_PROJECAO !== '1') throw erro('Consulta financeira V2 indisponível.');
    db = require('../../../../db/connection');
  }
  credito = credito || require('../clientes-creditos/clientes-creditos.service');
  // Reutiliza a sinalização do histórico para detectar pagamentos em revisão
  // ainda sem numero_pedido. Não confiar nos indicadores enviados pelo navegador.
  const listarHistorico = consultarHistorico
    || require('../postgres-leitura/pedidos-cliente.service').listarPedidosPorCliente;
  const historico = await listarHistorico(cliente, { incluirCancelados: true });
  if (!Array.isArray(historico)) throw erro('Histórico financeiro incompleto.');
  for (const selecionado of selecionados) {
    const correspondentes = historico.filter(p =>
      inteiro(p.empresa) === selecionado.empresa && inteiro(p.saida) === selecionado.saida
      && inteiro(p.pdv) === selecionado.pdv);
    const atual = correspondentes[0];
    if (correspondentes.length !== 1 || atual.saldoConfirmado !== true
        || atual.resumoFinanceiroDisponivel !== true || atual.baixaCreditoEmRevisao === true
        || [atual.total, atual.totalPago, atual.saldoRestante].some(v => centavos(v) === null)) {
      throw erro('Pagamento com vínculo histórico em revisão. Envio bloqueado.');
    }
  }
  const {rows} = await db.query(SQL,[JSON.stringify(selecionados.map(({empresa,saida,pdv})=>({empresa,saida,pdv})))]);
  if (!Array.isArray(rows) || rows.length !== selecionados.length) throw erro('Pedido ausente ou com identidade ambígua.');
  const porChave = new Map();
  const numerosTecnicos = new Set();
  const codigosGlobais = new Set();
  for (const row of rows) {
    const k = chave(row);
    const tecnico = inteiro(row.numero_pedido);
    if (porChave.has(k.id) || tecnico===null || tecnico===0 || numerosTecnicos.has(tecnico)) throw erro('Identidade de pedido ambígua.');
    numerosTecnicos.add(tecnico);
    porChave.set(k.id,row);
  }
  return selecionados.map(p => {
    const row = porChave.get(p.id);
    if (!row || inteiro(row.favorecido)!==cliente || String(row.numero??'').trim()!==p.numero ||
        String(row.situacao??'').trim().toUpperCase()!=='N' || inteiro(row.tipopadrao)!==1) throw erro('Pedido não corresponde ao cliente ou não está ativo.');
    const total = centavos(row.total);
    if (total===null || !Array.isArray(row.pagamentos) || !Array.isArray(row.baixas)) throw erro('Financeiro incompleto.');
    let pago = 0;
    for (const pg of row.pagamentos) {
      const codigo=inteiro(pg.codigo), valor=centavos(pg.valor);
      if (codigo===null || codigo<=0 || codigosGlobais.has(codigo) || valor===null ||
          inteiro(pg.cliente_id)!==cliente ||
          !['direto','via_venda'].includes(pg.classificacao) ||
          (pg.classificacao==='via_venda' && pg.revisao_cliente!=='cliente_coincidente') ||
          (pg.revisao_cliente!=null && pg.revisao_cliente!=='cliente_coincidente')) {
        throw erro('Pagamento com vínculo ou valor em revisão. Envio bloqueado.');
      }
      codigosGlobais.add(codigo);
      pago += valor;
      if (!Number.isSafeInteger(pago)) throw erro('Total pago inválido.');
    }
    let saldo=total-pago;
    if (!Number.isSafeInteger(saldo) || row.baixas.length>1) throw erro('Saldo ou baixa em revisão.');
    if (row.baixas.length) {
      const avaliacao=credito._avaliarBaixaPedido({...chave(row),favorecido:cliente},
        {saldoRestante:saldo/100,saldoConfirmado:true},row.baixas[0]);
      if (avaliacao.financeiro.saldoConfirmado!==true || avaliacao.financeiro.baixaCreditoEmRevisao ||
          avaliacao.financeiro.baixadoParaCredito!==true || avaliacao.financeiro.saldoRestante!==0) throw erro('Baixa para crédito em revisão.');
      saldo=0;
    }
    if ([total,pago,saldo].some((v,i)=>v!==p.valores[i])) throw erro('Os valores mudaram ou divergem da origem. Atualize o histórico; nada foi enviado.');
    return {numero:p.numero,data:row.data,total:total/100,totalPago:pago/100,saldoRestante:saldo/100};
  });
}

module.exports = { conferir };
