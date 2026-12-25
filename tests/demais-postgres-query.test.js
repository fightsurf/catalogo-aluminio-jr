'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixture } = require('./helpers/favorecidosPg.fixture');
const { inspect, prepare, CONTRACT_HASH } = require('../src/services/legado/postgres-leitura/query');

test('novas projeções usam apenas as cópias privadas de funcionários e salários', async t => {
  const f = await createFixture({ tables: ['FUNCIONARIOS', 'GEORGE_FUNC_SAL_REG'] });
  t.after(() => f.close());
  await f.insert('FUNCIONARIOS', { FUNCIONARIO: 7, CODIGO: '007', NOME: 'José Ç', ATIVO: 1 });
  await f.insert('GEORGE_FUNC_SAL_REG', { CODIGO: 1, FUNCIONARIO: 7, DATA: '2026-12-25', VALOR_PGTO: '1500.25' });
  await f.pg.exec("CREATE TABLE public.funcionarios(funcionario integer, nome text); INSERT INTO public.funcionarios VALUES(7,'OUTRO CADASTRO');");
  const rows = await f.executor.query(`SELECT F.FUNCIONARIO, F.CODIGO, F.NOME, S.VALOR_PGTO
    FROM FUNCIONARIOS F LEFT JOIN GEORGE_FUNC_SAL_REG S ON S.FUNCIONARIO=F.FUNCIONARIO
    WHERE F.FUNCIONARIO=?`, [7]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].nome, 'José Ç');
  assert.equal(rows[0].codigo, '007');
  assert.equal(rows[0].valor_pgto, 1500.25);
  const states = f.tableStates.map(row => row.nome === 'GEORGE_FUNC_SAL_REG' ? { ...row, copied: 0, total: 1 } : row);
  await f.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1 WHERE contract_hash=$2', [states, CONTRACT_HASH]);
  await assert.rejects(f.executor.query('SELECT * FROM GEORGE_FUNC_SAL_REG'), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
  states.find(row => row.nome === 'GEORGE_FUNC_SAL_REG').copied = 1;
  states.find(row => row.nome === 'GEORGE_FUNC_SAL_REG').waiver = { skippedRows: 1 };
  await f.pg.query('UPDATE migracao_web_firebird_v1.jobs SET tables=$1 WHERE contract_hash=$2', [states, CONTRACT_HASH]);
  await assert.rejects(f.executor.query('SELECT * FROM GEORGE_FUNC_SAL_REG'), error => error.code === 'COPIA_POSTGRES_INCOMPLETA');
  await assert.rejects(f.executor.query('SELECT * FROM GEORGE_PROD_GRUPO'), error => error.code === 'SQL_LEITURA_INVALIDO');
});

test('SQL interno não mistura relações físicas ou tabelas excluídas com projeções permitidas', () => {
  const invalid = [
    'SELECT * FROM FUNCIONARIOS F JOIN public.funcionarios P ON P.funcionario=F.funcionario',
    'SELECT * FROM FUNCIONARIOS F, public.funcionarios P',
    'SELECT * FROM FUNCIONARIOS F LEFT JOIN CARGOS C ON C.CARGO=F.CARGO',
    'SELECT * FROM FAVORECIDOS F JOIN GEORGE_PROD_GRUPO G ON true',
    'SELECT * FROM FAVORECIDOS F WHERE EXISTS (SELECT 1 FROM public.clientes)',
    'SELECT * FROM FAVORECIDOS F WHERE EXISTS (SELECT 1 FROM "FUNCIONARIOS")',
    'WITH FUNCIONARIOS AS (SELECT * FROM FAVORECIDOS) SELECT * FROM FUNCIONARIOS',
    'SELECT * FROM FUNCIONARIOS F JOIN untrusted_function() G ON true',
  ];
  for (const sql of invalid) assert.throws(() => inspect(sql, []), error => error.code === 'SQL_LEITURA_INVALIDO', sql);
});

test('CTEs, subconsultas, parâmetros JSON e FROM de expressões continuam aceitos', () => {
  const prepared = prepare(`WITH ultimo_vinculo AS (
    SELECT EMPRESA, PDV, SAIDA, MAX(CODIGO) AS CODIGO FROM GEORGE_CARRADA_PEDIDOS
    GROUP BY EMPRESA,PDV,SAIDA
  ), referencias AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset(?::jsonb) AS p(saida integer)
  ) SELECT S.SAIDA, EXTRACT(YEAR FROM S.DATA), TRIM(BOTH ' ' FROM S.NUMERO)
    FROM SAIDAS S JOIN ultimo_vinculo U ON U.SAIDA=S.SAIDA JOIN referencias R ON R.saida=S.SAIDA
    WHERE S.SAIDA IS DISTINCT FROM ? AND EXISTS (SELECT 1 FROM (SELECT ITEM FROM ITENS) I)`, ['[]', 0], 'fbw_0123456789abcdef');
  assert.deepEqual(prepared.tables.sort(), ['GEORGE_CARRADA_PEDIDOS', 'ITENS', 'SAIDAS']);
  assert.deepEqual(prepared.values, ['[]', 0]);
  assert(prepared.text.includes('jsonb_to_recordset($1::jsonb)'));
  assert(prepared.text.includes('IS DISTINCT FROM $2'));
  assert.deepEqual(inspect("SELECT 'FROM CARGOS' AS texto FROM FUNCIONARIOS -- JOIN public.funcionarios\n", []).tables, ['FUNCIONARIOS']);
});
