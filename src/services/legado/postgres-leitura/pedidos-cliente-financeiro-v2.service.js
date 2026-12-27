'use strict';

// Uma única fotografia do cabeçalho, pagamentos e auditoria operacional.
// A lista conserva os metadados visuais, mas não confirma vínculos por heurística.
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
    WHERE v.numero_pedido=h.numero_pedido),'[]'::jsonb) AS pagamentos
FROM candidatos c JOIN erp_operacional.pedidos_v2 h ON h.numero_pedido=c.numero_pedido
`;

function inteiro(valor) {
  if (typeof valor !== 'number' && (typeof valor !== 'string' || !/^-?\d+$/.test(valor.trim()))) return null;
  const numero = Number(valor);
  return Number.isInteger(numero) && numero >= -2147483648 && numero <= 2147483647 ? numero : null;
}

function centavos(valor) {
  if (typeof valor !== 'number' && (typeof valor !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(valor.trim()))) return null;
  const numero = Number(valor);
  const convertido = Math.round(numero * 100);
  return Number.isFinite(numero) && Number.isSafeInteger(convertido)
    && Math.abs(numero * 100 - convertido) < 0.00001 ? convertido : null;
}

function chave(pedido) {
  const valores = [pedido?.empresa, pedido?.saida, pedido?.pdv].map(inteiro);
  return valores.some(v => v === null) || valores[1] === 0 ? null : valores.join('|');
}

function emRevisao(pedido, motivo, total = null) {
  return {
    ...pedido, total, totalPago: null, saldoRestante: null,
    saldoConfirmado: false, resumoFinanceiroDisponivel: false,
    motivoRevisaoFinanceiro: motivo
  };
}

async function conferir(pedidos, db) {
  if (!Array.isArray(pedidos) || pedidos.length === 0) return [];
  const contagemChaves = new Map();
  for (const pedido of pedidos) {
    const id = chave(pedido);
    if (id !== null) contagemChaves.set(id, (contagemChaves.get(id) || 0) + 1);
  }
  const selecionados = pedidos.filter(p => chave(p) !== null && contagemChaves.get(chave(p)) === 1);
  if (!selecionados.length) return pedidos.map(p => emRevisao(p, 'IDENTIDADE_PEDIDO_NAO_CONFIRMADA'));
  db = db || require('../../../../db/connection');
  const { rows } = await db.query(SQL, [JSON.stringify(selecionados.map(p => ({
    empresa: inteiro(p.empresa), saida: inteiro(p.saida), pdv: inteiro(p.pdv)
  })))]);
  if (!Array.isArray(rows)) throw new Error('Resposta da conferência financeira incompatível.');

  const porChave = new Map();
  const numerosTecnicos = new Map();
  const codigosPagamentos = new Map();
  for (const row of rows) {
    const id = chave(row);
    const tecnico = inteiro(row.numero_pedido);
    if (id !== null) porChave.set(id, [...(porChave.get(id) || []), row]);
    if (tecnico !== null) numerosTecnicos.set(tecnico, (numerosTecnicos.get(tecnico) || 0) + 1);
    for (const pg of Array.isArray(row.pagamentos) ? row.pagamentos : []) {
      const codigo = inteiro(pg?.codigo);
      if (codigo !== null) codigosPagamentos.set(codigo, (codigosPagamentos.get(codigo) || 0) + 1);
    }
  }

  return pedidos.map(pedido => {
    const id = chave(pedido);
    const candidatos = porChave.get(id) || [];
    if (id === null || contagemChaves.get(id) !== 1 || candidatos.length !== 1) {
      return emRevisao(pedido, 'IDENTIDADE_PEDIDO_NAO_CONFIRMADA');
    }
    const row = candidatos[0];
    const tecnico = inteiro(row.numero_pedido);
    const cliente = inteiro(row.favorecido);
    const total = centavos(row.total);
    if (tecnico === null || tecnico === 0 || numerosTecnicos.get(tecnico) !== 1
        || cliente === null || cliente <= 0 || cliente !== inteiro(pedido.favorecido)
        || String(row.numero ?? '').trim() !== String(pedido.numero ?? '').trim()
        || String(row.situacao ?? '').trim() !== String(pedido.situacao ?? '').trim()
        || inteiro(row.tipopadrao) !== 1) {
      return emRevisao(pedido, 'IDENTIDADE_PEDIDO_DIVERGENTE');
    }
    if (total === null || total !== centavos(pedido.total)) {
      return emRevisao(pedido, 'TOTAL_PEDIDO_ALTERADO_OU_INVALIDO', total === null ? null : total / 100);
    }
    if (!Array.isArray(row.pagamentos)) return emRevisao(pedido, 'PAGAMENTOS_NAO_CONFIRMADOS', total / 100);
    let pago = 0;
    for (const pg of row.pagamentos) {
      const codigo = inteiro(pg?.codigo);
      const valor = centavos(pg?.valor);
      if (codigo === null || codigo <= 0 || codigosPagamentos.get(codigo) !== 1 || valor === null
          || inteiro(pg.cliente_id) !== cliente || !['direto', 'via_venda'].includes(pg.classificacao)
          || (pg.classificacao === 'via_venda' && pg.revisao_cliente !== 'cliente_coincidente')
          || (pg.revisao_cliente != null && pg.revisao_cliente !== 'cliente_coincidente')) {
        return emRevisao(pedido, 'VINCULO_OU_VALOR_PAGAMENTO_EM_REVISAO', total / 100);
      }
      pago += valor;
      if (!Number.isSafeInteger(pago)) return emRevisao(pedido, 'TOTAL_PAGO_INVALIDO', total / 100);
    }
    const saldo = total - pago;
    if (!Number.isSafeInteger(saldo)) return emRevisao(pedido, 'SALDO_INVALIDO', total / 100);
    return {
      ...pedido, total: total / 100, totalPago: pago / 100, saldoRestante: saldo / 100,
      saldoConfirmado: true, resumoFinanceiroDisponivel: true, motivoRevisaoFinanceiro: null
    };
  });
}

module.exports = { conferir };
