'use strict';

// A projeção usa a revisão mais recente por funcionário/data, preservando a origem.
const db = require('./query');

function limparTexto(valor) {
  return String(valor ?? '').trim();
}

function normalizarData(valor) {
  if (!valor) return null;
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function arredondar(valor) {
  const n = Number(valor || 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

async function listarUltimosSalarios() {
  const rows = await db.query(`
    SELECT
      F.FUNCIONARIO,
      TRIM(COALESCE(F.NOME, '')) AS NOME,
      U.DATA::text AS REFERENCIA,
      SUM(COALESCE(S.VALOR_PGTO, 0)) AS VALOR_SALARIO
    FROM FUNCIONARIOS F
    LEFT JOIN (
      SELECT
        GFSR.FUNCIONARIO,
        MAX(GFSR.DATA) AS DATA
      FROM GEORGE_FUNC_SAL_REG GFSR
      GROUP BY GFSR.FUNCIONARIO
    ) U ON U.FUNCIONARIO = F.FUNCIONARIO
    LEFT JOIN GEORGE_FUNC_SAL_REG S
      ON S.FUNCIONARIO = U.FUNCIONARIO
     AND S.DATA = U.DATA
    GROUP BY F.FUNCIONARIO, F.NOME, U.DATA
    ORDER BY F.NOME ASC NULLS FIRST
  `);

  const funcionarios = rows.map((row) => ({
    funcionario: Number(row.funcionario),
    nome: limparTexto(row.nome),
    referencia: normalizarData(row.referencia),
    valor_salario: arredondar(row.valor_salario),
    calculado: Boolean(row.referencia)
  }));

  const total = arredondar(
    funcionarios.reduce((acc, f) => acc + Number(f.valor_salario || 0), 0)
  );

  const agora = new Date();
  const partes = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit' }).formatToParts(agora);
  const anoAtual = Number(partes.find(p => p.type === 'year').value);
  const mesAtual = Number(partes.find(p => p.type === 'month').value);
  let atualizadosMesAtual = 0;
  let referenciaAnterior = 0;
  let semCalculo = 0;

  for (const f of funcionarios) {
    if (!f.referencia) {
      semCalculo += 1;
      continue;
    }
    const [ano, mes] = f.referencia.split('-').map(Number);
    if (ano === anoAtual && mes === mesAtual) atualizadosMesAtual += 1;
    else referenciaAnterior += 1;
  }

  const referencias = funcionarios
    .map((f) => f.referencia)
    .filter(Boolean)
    .sort();

  return {
    total,
    quantidade_funcionarios: funcionarios.length,
    atualizados_mes_atual: atualizadosMesAtual,
    referencia_anterior: referenciaAnterior,
    sem_calculo: semCalculo,
    referencia_mais_recente: referencias.length ? referencias[referencias.length - 1] : null,
    funcionarios
  };
}

module.exports = {
  listarUltimosSalarios
};
