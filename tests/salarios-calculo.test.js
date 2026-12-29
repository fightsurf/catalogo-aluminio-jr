'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { calcularHoras, centavos, dataISO, validar } = require('../src/services/funcionario/salarios-calculo');

const segunda = {
  inicio: '2026-12-28', fim: '2026-12-28', trabalhadas: '9:00',
  extras: ['00:00', '00:00', '00:00']
};

test('valores em reais são convertidos sem perda e sem arredondar o que foi digitado', () => {
  assert.equal(centavos(1.15), 115);
  assert.equal(centavos(' -23,5 '), -2350);
  assert.equal(centavos('001.06'), 106);
  assert.equal(centavos('-0,00'), 0);
  assert.equal(centavos(99999999.99), 9999999999);
  assert.equal(centavos('-99999999,99'), -9999999999);
  for (const valor of [1.005, '1.000,00', '1,001', '1e3', '1.', '', null, undefined, [1], true,
    {}, Infinity, NaN, 100000000, '-100000000']) {
    assert.throws(() => centavos(valor), { status: 400 });
  }
  assert.throws(() => validar(false, 'inválido'), { status: 400, message: 'inválido' });
});

test('datas civis reais e limites do calendário', () => {
  for (const data of ['1900-01-01', '2000-02-29', '9999-12-31']) assert.equal(dataISO(data), data);
  for (const data of ['1899-12-31', '1900-02-29', '2026-02-29', '2026-11-31', '2026-13-01',
    '2026-1-01', '2026-01-01T00:00:00Z', '10000-01-01', null, ['2026-12-28']]) {
    assert.throws(() => dataISO(data), { status: 400 });
  }
});

test('jornada do WAR inclui os dois extremos, 9h de segunda a quinta e 8h na sexta', () => {
  const previstas = (inicio, fim = inicio) => calcularHoras({ ...segunda, inicio, fim }).previstasMin;
  assert.equal(previstas('2026-12-21', '2026-12-24'), 36 * 60);
  assert.equal(previstas('2026-12-25'), 8 * 60);
  assert.equal(previstas('2026-12-26', '2026-12-27'), 0);
  assert.equal(previstas('2026-12-25', '2026-12-28'), 17 * 60);
  assert.equal(previstas('2026-12-25', '2027-01-08'), (44 * 2 + 8) * 60);
});

test('horas extras compensam atrasos antes do cálculo do saldo positivo', () => {
  const resultado = calcularHoras({
    ...segunda, trabalhadas: '7:40', extras: ['00:30', '0:50', '01:30'], valorHoraExtra: '10,23',
    desconto: 900, valorExtra: 500, previstasMin: 1
  });
  assert.deepEqual(resultado, {
    inicio: segunda.inicio, fim: segunda.fim, trabalhadas: '07:40',
    extras: ['00:30', '00:50', '01:30'], valorHoraExtra: 10.23, multiplicador: 2,
    previstasMin: 540, trabalhadasMin: 460, extrasMin: 170, totalMin: 630, diferencaMin: 90,
    desconto: 0, valorExtra: 15.35
  });
  assert.deepEqual(calcularHoras(resultado), resultado);
  const saldoZero = calcularHoras({ ...segunda, trabalhadas: '08:45', extras: ['00:05', '00:05', '00:05'] });
  assert.equal(saldoZero.desconto, 0);
  assert.equal(saldoZero.valorExtra, 0);
});

test('déficit em minutos usa R$ 3,67 por hora e o multiplicador configurado', () => {
  const base = { ...segunda, trabalhadas: '07:30' };
  const falta = calcularHoras(base);
  assert.equal(falta.diferencaMin, -90);
  assert.equal(falta.desconto, 11.01);
  assert.equal(falta.valorExtra, 0);
  assert.equal(calcularHoras({ ...base, multiplicador: '1,5' }).desconto, 8.26);
  assert.equal(calcularHoras({ ...base, multiplicador: 0 }).desconto, 0);
  assert.equal(calcularHoras({ ...base, trabalhadas: '08:59' }).desconto, 0.12);
});

test('rejeita entradas inválidas, períodos invertidos, históricos e totais fora da faixa', () => {
  assert.equal(calcularHoras({ ...segunda, trabalhadas: '999:59', multiplicador: 999 }).trabalhadasMin, 59999);
  for (const campo of [
    { fim: '2026-12-27' }, { historico: true }, { trabalhadas: '1000:00' }, { trabalhadas: '-1:31' },
    { trabalhadas: '08:60' }, { extras: [] }, { extras: ['00:00', null, '00:00'] }, { extras: Array(3) },
    { valorHoraExtra: -1 }, { multiplicador: 999.01 }, { multiplicador: -0.01 }, { multiplicador: null },
    { multiplicador: '1,015' }, { trabalhadas: '11:00', valorHoraExtra: 99999999.99 },
    { inicio: '1900-01-01', fim: '9999-12-31', multiplicador: 999 }
  ]) assert.throws(() => calcularHoras({ ...segunda, ...campo }), { status: 400 });
  assert.throws(() => calcularHoras(null), { status: 400 });
});
