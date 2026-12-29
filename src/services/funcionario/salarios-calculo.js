'use strict';

const MAX_CENTAVOS = 9_999_999_999;
const HORAS_POR_DIA = [0, 9, 9, 9, 9, 8, 0]; // Domingo a sábado, conforme calculoSalario.jsp.
const FALTA_CENTAVOS_HORA = 367;

function validar(condicao, mensagem) {
  if (!condicao) throw Object.assign(new Error(mensagem), { status: 400 });
}

function dataISO(valor) {
  const erro = 'Informe uma data válida no formato AAAA-MM-DD.';
  validar(typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor) && valor >= '1900-01-01', erro);
  const data = new Date(valor);
  validar(Number.isFinite(data.getTime()) && data.toISOString().slice(0, 10) === valor, erro);
  return valor;
}

function centavos(valor) {
  const erro = 'Informe um valor de até R$ 99.999.999,99, com no máximo duas casas decimais.';
  validar(typeof valor === 'number' || typeof valor === 'string', erro);
  const partes = /^([+-]?)(\d+)(?:[.,](\d{1,2}))?$/.exec(String(valor).trim());
  validar(partes, erro);
  const total = Number(partes[2]) * 100 + Number((partes[3] || '').padEnd(2, '0'));
  validar(total <= MAX_CENTAVOS, erro);
  return partes[1] === '-' && total !== 0 ? -total : total;
}

function minutos(valor) {
  validar(typeof valor === 'string' && /^\d{1,3}:[0-5]\d$/.test(valor),
    'Informe as horas no formato HH:MM, de 00:00 até 999:59.');
  const [h, m] = valor.split(':').map(Number);
  return h * 60 + m;
}

function formatar(min) {
  return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
}

function jornada(inicio, fim) {
  // Datas civis inclusivas. UTC evita que horários de verão mudem o número de dias.
  const dias = (Date.parse(fim) - Date.parse(inicio)) / 86_400_000 + 1;
  const primeiro = new Date(inicio).getUTCDay();
  let horas = Math.floor(dias / 7) * 44;
  for (let i = 0; i < dias % 7; i++) horas += HORAS_POR_DIA[(primeiro + i) % 7];
  return horas * 60;
}

function valorEmReais(min, tarifaCentavos, fatorCentesimos = 100) {
  // Arredonda uma única vez, depois de multiplicar os minutos pelo preço e pelo fator.
  const total = (BigInt(min) * BigInt(tarifaCentavos) * BigInt(fatorCentesimos) + 3000n) / 6000n;
  validar(total <= MAX_CENTAVOS, 'O cálculo das horas ultrapassa R$ 99.999.999,99.');
  return Number(total) / 100;
}

function calcularHoras(dados) {
  validar(dados && typeof dados === 'object' && !Array.isArray(dados) && !dados.historico,
    'Informe o período e as horas para o cálculo.');
  const inicio = dataISO(dados.inicio);
  const fim = dataISO(dados.fim);
  validar(fim >= inicio, 'A data final deve ser igual ou posterior à inicial.');
  validar(Array.isArray(dados.extras) && dados.extras.length === 3, 'Informe os três campos de horas extras.');
  const { valorHoraExtra = 0, multiplicador = 2 } = dados;
  const tarifa = centavos(valorHoraExtra);
  const fator = centavos(multiplicador);
  validar(tarifa >= 0, 'O valor da hora extra deve ser igual ou superior a zero.');
  validar(fator >= 0 && fator <= 99_900, 'O multiplicador de falta deve estar entre 0 e 999.');

  const previstasMin = jornada(inicio, fim);
  const trabalhadasMin = minutos(dados.trabalhadas);
  const blocos = Array.from(dados.extras, minutos);
  const extrasMin = blocos.reduce((soma, min) => soma + min, 0);
  const totalMin = trabalhadasMin + extrasMin;
  const diferencaMin = totalMin - previstasMin;
  return {
    inicio, fim, trabalhadas: formatar(trabalhadasMin), extras: blocos.map(formatar),
    valorHoraExtra: tarifa / 100, multiplicador: fator / 100,
    previstasMin, trabalhadasMin, extrasMin, totalMin, diferencaMin,
    desconto: valorEmReais(Math.max(0, -diferencaMin), FALTA_CENTAVOS_HORA, fator),
    // No WAR o saldo positivo é exibido, sem lançamento automático na folha.
    valorExtra: valorEmReais(Math.max(0, diferencaMin), tarifa)
  };
}

module.exports = { calcularHoras, centavos, dataISO, validar };
