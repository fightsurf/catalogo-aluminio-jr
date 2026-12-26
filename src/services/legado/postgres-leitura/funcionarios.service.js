'use strict';

// Mesmos filtros e DTOs do cadastro legado, consultando somente o PostgreSQL.
const db = require('./query');

function normalizarId(valor) {
  const id = Number(valor);
  if (!/^\d+$/.test(String(valor)) || !Number.isInteger(id) || id <= 0) {
    throw new Error('Código de funcionário inválido.');
  }
  return id;
}

function normalizarAtivo(valor, padrao = true) {
  if (valor === undefined || valor === null || valor === '') return padrao;
  if (typeof valor === 'boolean') return valor;
  if (Number(valor) === 1) return true;
  if (Number(valor) === 0) return false;
  const texto = String(valor).trim().toLowerCase();
  if (['true', '1', 'sim', 's'].includes(texto)) return true;
  if (['false', '0', 'nao', 'não', 'n'].includes(texto)) return false;
  throw new Error('Status ativo inválido.');
}

function mapearFuncionario(row, incluirVersao = false) {
  if (!row) return null;
  return {
    funcionario: Number(row.funcionario),
    codigo: row.codigo == null ? null : String(row.codigo).trim(),
    nome: row.nome == null ? '' : String(row.nome).trim(),
    ativo: Number(row.ativo) !== 0,
    ...(incluirVersao ? { versao: row.versao_operacao ?? null } : {})
  };
}

async function listar({ nome, ativo, incluirVersao = false } = {}) {
  let sql = `
    SELECT FUNCIONARIO, CODIGO, NOME, ATIVO, VERSAO_OPERACAO
    FROM FUNCIONARIOS
    WHERE 1 = 1
  `;
  const params = [];

  const nomeFiltro = String(nome || '').trim();
  if (nomeFiltro) {
    sql += ' AND UPPER(NOME) LIKE UPPER(?) ESCAPE \'\'';
    params.push(`%${nomeFiltro}%`);
  }

  if (ativo !== undefined && ativo !== null && ativo !== '') {
    sql += ' AND ATIVO = ?';
    params.push(normalizarAtivo(ativo) ? 1 : 0);
  }

  sql += ' ORDER BY NOME ASC NULLS FIRST';
  const rows = await db.query(sql, params);
  return rows.map(row => mapearFuncionario(row,incluirVersao));
}

async function buscarPorId(valorId, incluirVersao = false) {
  const id = normalizarId(valorId);
  const rows = await db.query(
    `SELECT FUNCIONARIO, CODIGO, NOME, ATIVO, VERSAO_OPERACAO
       FROM FUNCIONARIOS
      WHERE FUNCIONARIO = ?`,
    [id]
  );
  return mapearFuncionario(rows[0],incluirVersao);
}

module.exports = { listar, buscarPorId };
