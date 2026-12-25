'use strict';
const db = require('./query');
const text = value => typeof value === 'string' ? value.trim() : '';
function id(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw Object.assign(new Error('Favorecido inválido.'), { status: 400, code: 'FAVORECIDO_INVALIDO' });
  return n;
}
function limit(value) { const n = Number(value); return Number.isInteger(n) && n > 0 ? Math.min(n, 500) : null; }
function status(filters) {
  const raw = filters.incluirInativos;
  const include = typeof raw === 'boolean' ? raw : typeof raw === 'number' ? raw !== 0
    : ['1', 'true', 's', 'sim', 'ativo', 'ativos'].includes(text(String(raw ?? '')).toLowerCase());
  const value = text(filters.status || (include ? 'todos' : 'ativos')).toLowerCase();
  if (['inativo', 'inativos'].includes(value)) return 'inativos';
  if (['todos', 'all'].includes(value)) return 'todos';
  return 'ativos';
}
function mapVendedor(row) {
  const desativado = text(row.desativado).toUpperCase() === 'S' ? 'S' : 'N';
  return { favorecido: row.favorecido, nome: text(row.nome), codigo: text(row.codigo), comissao: Number(row.comissao || 0), ativo: desativado !== 'S', desativado };
}
function criarServico({ query = db.query } = {}) {
  async function listarVendedores(filters = {}) {
    let sql = `SELECT F.FAVORECIDO, F.NOME, F.CODIGO, COALESCE(F.COMISSAO, 0) AS COMISSAO, F.DESATIVADO
      FROM FAVORECIDOS F WHERE COALESCE(F.ISVENDEDOR, 'N') = 'S'`;
    const params = [];
    const selected = status(filters);
    if (selected !== 'todos') { sql += ` AND COALESCE(F.DESATIVADO, 'N') = ?`; params.push(selected === 'ativos' ? 'N' : 'S'); }
    if (text(filters.nome)) { sql += ` AND UPPER(COALESCE(F.NOME, '')) LIKE ? ESCAPE ''`; params.push(`%${text(filters.nome).toUpperCase()}%`); }
    sql += ' ORDER BY F.NOME ASC NULLS FIRST, F.FAVORECIDO';
    if (limit(filters.limite)) { sql += ' LIMIT ?'; params.push(limit(filters.limite)); }
    return (await query(sql, params)).map(mapVendedor);
  }
  async function buscarVendedor(value) {
    const rows = await query(`SELECT F.FAVORECIDO, F.NOME, F.CODIGO, COALESCE(F.COMISSAO, 0) AS COMISSAO, F.DESATIVADO
      FROM FAVORECIDOS F WHERE F.FAVORECIDO = ? AND COALESCE(F.ISVENDEDOR, 'N') = 'S'`, [id(value)]);
    return rows.length ? mapVendedor(rows[0]) : null;
  }
  async function listarClientesPorNome(value) {
    const nome = text(value);
    if (!nome) return [];
    const rows = await query(`SELECT F.FAVORECIDO, F.NOME, F.CIDADE, F.UF FROM FAVORECIDOS F
      WHERE F.TIPOFAVORECIDO = ? AND UPPER(F.NOME) LIKE ? ESCAPE ''
      ORDER BY F.NOME ASC NULLS FIRST, F.FAVORECIDO LIMIT 50`, [1, `%${nome.toUpperCase()}%`]);
    return rows.map(row => ({ favorecido: row.favorecido, nome: text(row.nome), cidade: text(row.cidade), uf: text(row.uf) }));
  }
  const supplierFilter = `F.TIPOFAVORECIDO = 2 AND (F.DESATIVADO = 'N' OR EXISTS
    (SELECT 1 FROM GEORGE_CHEQUES_ENCAMINHA GCE WHERE GCE.FAVORECIDO = F.FAVORECIDO))`;
  async function listarFornecedores({ apos = 0, codigo = null, limite = null } = {}) {
    const params = [];
    let sql = `SELECT F.FAVORECIDO AS CODIGO, F.NOME, F.DESATIVADO FROM FAVORECIDOS F WHERE ${supplierFilter}`;
    if (codigo != null) { sql += ' AND F.FAVORECIDO = ?'; params.push(id(codigo)); }
    else { sql += ' AND F.FAVORECIDO > ?'; params.push(apos === 0 ? 0 : id(apos)); }
    sql += ' ORDER BY F.FAVORECIDO';
    if (limite != null) { sql += ' LIMIT ?'; params.push(id(limite)); }
    return (await query(sql, params)).map(row => ({ codigo: Number(row.codigo), nome: text(row.nome), ativo: text(row.desativado) === 'N' }));
  }
  async function listarFornecedoresEncaminhamento() {
    const rows = await query(`SELECT F.FAVORECIDO AS ID, F.NOME FROM FAVORECIDOS F
      WHERE F.TIPOFAVORECIDO = 2 AND F.DESATIVADO = 'N' AND F.FAVORECIDO > 0
      ORDER BY F.NOME ASC NULLS FIRST, F.FAVORECIDO`);
    return rows.map(row => ({ id: Number(row.id), nome: text(row.nome) })).filter(row => row.nome);
  }
  return { listarVendedores, buscarVendedor, listarClientesPorNome, listarFornecedores, listarFornecedoresEncaminhamento };
}
async function alteracaoIndisponivel() {
  throw Object.assign(new Error('Alterações de favorecidos estão temporariamente indisponíveis durante a migração. A consulta continua disponível.'),
    { status: 409, code: 'FAVORECIDOS_SOMENTE_LEITURA' });
}
module.exports = { ...criarServico(), criarServico, alteracaoIndisponivel };
