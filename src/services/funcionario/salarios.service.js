'use strict';

const { createExecutor, prepare } = require('../legado/postgres-leitura/query');
const { calcularHoras, centavos, dataISO, validar } = require('./salarios-calculo');
const { schemaPara } = createExecutor({ metadataTTL: 0 });
const TABELAS = ['FUNCIONARIOS', 'GEORGE_FUNC_SAL_REG', 'GEORGE_FUNC_HORAS_REG', 'GEORGE_FUNC_SAL'];
const REVISOES = 'erp_operacional.salarios_revisoes';
const erro = (status, mensagem) => Object.assign(new Error(mensagem), { status });

function codigoFuncionario(valor) {
  validar(/^[1-9]\d{0,5}$/.test(String(valor)), 'Funcionário inválido.');
  return Number(valor);
}

function resumo(data, versao, itens, horas) {
  // Descontos já são lançamentos. Não subtraí-los novamente no resumo.
  const total = itens.reduce((soma, item) => soma + centavos(item.valor), 0) / 100;
  return { data, versao, itens, horas, total };
}

async function preparar(c) {
  // Somente no primeiro uso de escrita. A consulta da tela nunca cria tabelas.
  await c.query('SELECT pg_advisory_xact_lock(78219412)');
  await c.query('CREATE SCHEMA IF NOT EXISTS erp_operacional');
  await c.query(`CREATE TABLE IF NOT EXISTS ${REVISOES} (
    funcionario integer NOT NULL,
    data date NOT NULL,
    versao integer NOT NULL CHECK (versao > 0),
    itens jsonb NOT NULL CHECK (jsonb_typeof(itens)='array'),
    horas jsonb CHECK (jsonb_typeof(horas)='object'),
    operacao text NOT NULL,
    autor text NOT NULL,
    gravado_em timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (funcionario, data, versao)
  )`);
}

async function transacao(id, escrita, executar) {
  const funcionario = codigoFuncionario(id);
  const c = await require('../../../db/connection').connect();
  try {
    await c.query(escrita ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query("SET LOCAL lock_timeout = '5s'");
    if (escrita) await c.query('SELECT pg_advisory_xact_lock(78219412, $1::int)', [funcionario]);
    const schema = await schemaPara(c, TABELAS);
    const { rows: [estado] } = await c.query(`SELECT
      to_regclass('erp_operacional.funcionarios_edicoes') IS NOT NULL AS funcionarios,
      to_regclass('${REVISOES}') IS NOT NULL AS salarios,
      to_char(now() AT TIME ZONE 'America/Fortaleza', 'YYYY-MM-DD') AS hoje`);
    const consultar = async (sql, params, salarios = false) => {
      const q = prepare(sql, params, schema, { funcionarios: estado.funcionarios, salarios });
      return (await c.query(q.text, q.values)).rows;
    };
    const pessoas = await consultar('SELECT funcionario FROM FUNCIONARIOS WHERE funcionario=?', [funcionario]);
    if (pessoas.length !== 1) throw erro(404, 'Funcionário não encontrado.');
    if (escrita && !estado.salarios) {
      await preparar(c);
      estado.salarios = true;
    }
    const resultado = await executar({ c, funcionario, consultar, ...estado });
    await c.query('COMMIT');
    return resultado;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

async function listar(id) {
  return transacao(id, false, async ({ funcionario, consultar, hoje, salarios }) => {
    const linhas = await consultar(`SELECT data::text AS referencia, sum(coalesce(valor_pgto,0)) AS total
      FROM GEORGE_FUNC_SAL_REG WHERE funcionario=? AND data IS NOT NULL
      GROUP BY data ORDER BY data DESC`, [funcionario], salarios);
    return { hoje, datas: linhas.map(r => ({ data: r.referencia, total: Number(r.total) })) };
  });
}

function horasOriginais(h) {
  if (!h) return null;
  const minutos = horas => Math.round(Number(horas ?? 0) * 60);
  return {
    historico: true, inicio: h.inicio, fim: h.fim,
    previstasMin: minutos(h.horas_a_trabalhar), trabalhadasMin: minutos(h.horas_trabalhadas),
    extrasMin: minutos(h.horas_extras_total), totalMin: minutos(h.horas_total),
    diferencaMin: minutos(h.horas_diferenca), desconto: Number(h.valor_descontar ?? 0),
    valorExtra: null
  };
}

async function ler({ c, funcionario, consultar, salarios }, data) {
  if (salarios) {
    const { rows: [r] } = await c.query(`SELECT versao, itens, horas FROM ${REVISOES}
      WHERE funcionario=$1 AND data=$2 ORDER BY versao DESC LIMIT 1`, [funcionario, data]);
    if (r) return resumo(data, r.versao, r.itens, r.horas);
  }
  const linhas = await consultar(`SELECT descricao_pgto, valor_pgto FROM GEORGE_FUNC_SAL_REG
    WHERE funcionario=? AND data=? ORDER BY codigo`, [funcionario, data]);
  const itens = linhas.map(r => ({
    tipo: 'historico', descricao: r.descricao_pgto ?? '', valor: Number(r.valor_pgto ?? 0)
  }));
  const [h] = await consultar(`SELECT data_inicial::text AS inicio, data_final::text AS fim,
      horas_a_trabalhar, horas_trabalhadas, horas_extras_total, horas_total, horas_diferenca, valor_descontar
    FROM GEORGE_FUNC_HORAS_REG WHERE funcionario_cod=? AND data_salario=? ORDER BY codigo DESC LIMIT 1`,
  [funcionario, data]);
  return resumo(data, 0, itens, horasOriginais(h));
}

function detalhar(id, data) {
  dataISO(data);
  return transacao(id, false, async ctx => {
    const folha = await ler(ctx, data);
    if (!folha.itens.length && !folha.versao && !folha.horas) throw erro(404, 'Data de salário não encontrada.');
    return folha;
  });
}

async function registrar({ c, funcionario }, folha, operacao, autor) {
  const { data, versao, itens, horas } = folha;
  const nova = resumo(data, versao + 1, itens, horas);
  await c.query(`INSERT INTO ${REVISOES} (funcionario, data, versao, itens, horas, operacao, autor)
    VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)`,
  [funcionario, data, nova.versao, JSON.stringify(itens), horas && JSON.stringify(horas), operacao, autor]);
  return nova;
}

function abrir(id, autor) {
  return transacao(id, true, async ctx => {
    const folha = await ler(ctx, ctx.hoje);
    if (folha.itens.length) return folha;
    const [base] = await ctx.consultar(`SELECT salario_bruto, gratificacao, sal_familia, insalubridade, inss
      FROM GEORGE_FUNC_SAL WHERE funcionario=? ORDER BY codigo DESC LIMIT 1`, [ctx.funcionario]);
    if (!base) throw erro(409, 'Funcionário sem salário cadastrado. Nenhum lançamento foi criado.');
    // SalarioServlet.abreData lança o INSS do cadastro com sinal positivo.
    const campos = [
      ['Salário bruto', base.salario_bruto], ['Gratificação', base.gratificacao],
      ['Salário família', base.sal_familia], ['Insalubridade', base.insalubridade], ['INSS', base.inss]
    ];
    folha.itens = campos.filter(([, valor], i) => i === 0 || Number(valor) > 0)
      .map(([descricao, valor]) => ({ tipo: 'base', descricao, valor: centavos(valor ?? 0) / 100 }));
    return registrar(ctx, folha, 'abreData', autor);
  });
}

async function localizarPedido(c, numero, bloquear = false) {
  validar(typeof numero === 'string' && /^\d{1,8}$/.test(numero) && Number(numero) > 0,
    'Informe o número do pedido, com até oito dígitos.');
  // Números comerciais podem ter zeros à esquerda ou repetições históricas.
  // Uma referência ambígua nunca deve escolher uma compra silenciosamente.
  const { rows } = await c.query(`SELECT trim(p.numero) AS numero, p.data::text AS data,
      trim(cl.nome) AS cliente, round(p.total,2) AS total, p.situacao, p.datacancelamento
    FROM erp_operacional.pedidos_v2 p LEFT JOIN public.clientes cl ON cl.id=p.favorecido
    WHERE p.numero_pedido=$1 OR (p.numero_pedido < 0 AND ltrim(trim(p.numero),'0')=$2)
    LIMIT 2 ${bloquear ? 'FOR SHARE OF p' : ''}`, [Number(numero), String(Number(numero))]);
  if (!rows.length) throw erro(404, 'Pedido não encontrado.');
  const p = rows[0];
  if (rows.length !== 1 || !/^\d+$/.test(p.numero) || Number(p.numero) !== Number(numero)) {
    throw erro(409, 'Não foi possível identificar um único pedido com esse número.');
  }
  if (p.situacao !== 'N' || p.datacancelamento || !p.cliente || !(Number(p.total) > 0)) {
    throw erro(409, 'Pedido cancelado ou sem cliente ou valor válido.');
  }
  return { numero: p.numero, data: p.data, cliente: p.cliente, total: centavos(p.total) / 100 };
}

async function inserir(c, item) {
  validar(item && typeof item === 'object', 'Lançamento inválido.');
  const valor = centavos(item.valor) / 100;
  if (item.tipo === 'pedido') {
    const pedido = await localizarPedido(c, item.numero, true);
    if (valor !== -pedido.total) throw erro(409, 'Valor do pedido divergente. Localize-o novamente.');
    return { tipo: 'pedido', descricao: 'Compra ' + pedido.numero, numero: pedido.numero, valor };
  }
  if (item.tipo === 'inss') {
    validar(valor <= 0, 'Informe o INSS como desconto.');
    return { tipo: 'inss', descricao: 'INSS', valor };
  }
  validar(item.tipo === 'manual' && typeof item.descricao === 'string' && item.descricao.trim() &&
    item.descricao.length <= 50 && !/[\x00-\x1f\x7f]/.test(item.descricao), 'Informe uma descrição de até 50 caracteres.');
  return { tipo: 'manual', descricao: item.descricao.trim(), valor };
}

function alterar(id, data, dados, autor) {
  dataISO(data);
  validar(dados && Number.isSafeInteger(dados.versao) && dados.versao >= 0, 'Versão do cálculo obrigatória.');
  return transacao(id, true, async ctx => {
    const folha = await ler(ctx, data);
    if (folha.versao !== dados.versao) throw erro(409, 'Cálculo alterado. Recarregue a página antes de continuar.');
    if (!folha.itens.length && !folha.versao) throw erro(404, 'Data de salário não encontrada.');
    switch (dados.operacao) {
      case 'insereRegistro':
        folha.itens.push(await inserir(ctx.c, dados.item));
        break;
      case 'excluiRegistro':
        validar(Number.isInteger(dados.indice) && dados.indice >= 0 && dados.indice < folha.itens.length,
          'Lançamento não encontrado.');
        folha.itens.splice(dados.indice, 1);
        break;
      case 'calculaHoras':
        if (folha.horas) throw erro(409, 'Exclua o cálculo de horas anterior antes de recalcular.');
        folha.horas = calcularHoras(dados.horas);
        if (folha.horas.diferencaMin < 0) {
          folha.itens.push({ tipo: 'falta', descricao: 'Desconto por falta ou atraso', valor: -folha.horas.desconto });
        }
        break;
      case 'excluiRegistroSalarioHoras':
        if (!folha.horas) throw erro(409, 'Não há horas calculadas.');
        // No WAR, excluir horas e excluir um lançamento são ações distintas.
        folha.horas = null;
        break;
      default:
        throw erro(400, 'Operação de salário inválida.');
    }
    return registrar(ctx, folha, dados.operacao, autor);
  });
}

module.exports = {
  listar, detalhar, abrir, alterar,
  pedido: numero => localizarPedido(require('../../../db/connection'), numero)
};
