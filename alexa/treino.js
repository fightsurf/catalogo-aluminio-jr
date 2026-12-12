'use strict';

// O relógio é o do áudio. Todos os instantes, inclusive limiteMs, são absolutos.
const MAX_ETAPAS = 5000;
const MAX_MS = 3 * 60 * 60 * 1000;
const FINAL_MS = 5000;
const ordinais = ['', 'Primeira', 'Segunda', 'Terceira', 'Quarta', 'Quinta',
  'Sexta', 'Sétima', 'Oitava', 'Nona', 'Décima'];

function inteiro(valor, min, max) {
  if ((typeof valor !== 'number' && !(typeof valor === 'string' && /^\d+$/.test(valor))) ||
      !Number.isSafeInteger(Number(valor)) || Number(valor) < min || Number(valor) > max) {
    throw new Error('Valor inválido no planejamento do AVN.');
  }
  return Number(valor);
}

function id(item) {
  return inteiro(item?.exercicio_id ?? item?.id ?? item, 1, Number.MAX_SAFE_INTEGER);
}

function texto(valor) {
  return typeof valor === 'string' ? valor.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
}

// Mesma precedência de cargaParaSessao no executor web. Não infere carga pelo nome.
function carga(item) {
  const recente = ['kg', 'placas'].includes(item.ultima_carga_unidade);
  const unidade = recente ? item.ultima_carga_unidade : item.carga_unidade;
  const placas = unidade === 'placas';
  const valor = item[(recente ? 'ultima_' : '') + (placas ? 'carga_placas' : 'carga_kg')];
  if (valor == null || valor === '') return '';
  const n = Number(valor);
  if (!Number.isFinite(n) || n < 0 || n > (placas ? 200 : 2000) || (placas && !Number.isInteger(n))) {
    throw new Error('Carga inválida no planejamento.');
  }
  if (n === 0) return '';
  const nome = placas ? (n === 1 ? 'placa' : 'placas') : (n === 1 ? 'quilo' : 'quilos');
  return n.toLocaleString('pt-BR') + ' ' + nome;
}

function avisoVolta(etapa) {
  if (etapa.posicao !== 0) return '';
  if (etapa.voltas === 1) return 'Volta única.';
  const ordinal = ordinais[etapa.volta] || 'Volta ' + etapa.volta;
  return ordinal + ' de ' + etapa.voltas + ' voltas.';
}

function sonorizar(etapas, duracaoMs) {
  const eventos = [];
  function bipes(inicio, fim) {
    for (let t = Math.max(inicio, fim - 3000); t < fim; t += 1000) {
      eventos.push({ tipo: 'bip', emMs: t });
    }
  }
  function fala(emMs, limiteMs, texto, curta, minima) {
    eventos.push({ tipo: 'fala', emMs, limiteMs, texto, curta, minima });
  }

  for (const [i, e] of etapas.entries()) {
    const anterior = etapas[i - 1];
    const proxima = etapas[i + 1];
    const inicioAviso = anterior?.fimMs ?? 0;
    e.avisoMs = inicioAviso;
    const troca = anterior && anterior.circuito !== e.circuito;
    const prefixo = !anterior ? 'Prepare-se. Primeiro exercício, ' :
      (troca ? 'Circuito concluído. ' : '') + 'Próximo exercício, ';
    const nome = e.nome + '.';
    const detalhes = [e.carga, e.repeticoes].filter(Boolean).map(x => x + '.').join(' ');
    const volta = avisoVolta(e);
    // Se faltar espaço, o aviso pode continuar no início da execução. Os bipes
    // continuam em sua posição original, sem alongar o descanso ou a execução.
    const limiteTrabalho = e.fimMs - e.inicioMs >= 5000 ? e.fimMs - 3000 : e.fimMs;
    const avisoLongo = e.inicioMs - inicioAviso >= 7000;
    const separarVolta = avisoLongo && e.fimMs - e.inicioMs >= 6000;
    const limite = avisoLongo ? e.inicioMs - 3000 : limiteTrabalho;
    const cabecalho = separarVolta ? '' : volta;
    const mensagem = [prefixo + nome, detalhes, cabecalho].filter(Boolean).join(' ');
    const curta = [troca && 'Circuito concluído.', nome, cabecalho].filter(Boolean).join(' ');
    fala(inicioAviso, limite, mensagem, curta, nome);
    bipes(inicioAviso, e.inicioMs);
    eventos.push({ tipo: 'sino', batidas: 3, emMs: e.inicioMs });
    if (separarVolta && volta) {
      fala(e.inicioMs, limiteTrabalho, volta, 'Volta ' + e.volta + '.', 'Volta ' + e.volta + '.');
    }
    bipes(e.inicioMs, e.fimMs);
    // Sem intervalo, o sino de início já assinala a troca no mesmo instante.
    if (!proxima || e.descansoMs > 0) eventos.push({ tipo: 'sino', batidas: 2, emMs: e.fimMs });
  }
  fala(etapas.at(-1).fimMs, duracaoMs, 'Circuito concluído. Treino concluído.',
    'Treino concluído.', 'Fim do treino.');
  return eventos;
}

function montarTreino(payload) {
  if (!payload || !Array.isArray(payload.blocos) || !Array.isArray(payload.exercicios)) {
    throw new Error('Resposta inválida do planejamento do AVN.');
  }
  const { plano, blocos, exercicios, catalogo = [] } = payload;
  const nomePlano = texto(plano?.nome);
  const vazio = (status, primeiro = '') => ({
    status, nomePlano, primeiro, duracaoMs: 0, etapas: [], eventos: []
  });
  if (plano === null) return vazio('sem_plano');
  if (!plano || typeof plano !== 'object' || !Array.isArray(catalogo) ||
      blocos.length > 50 || exercicios.length > 50) {
    throw new Error('Planejamento inválido.');
  }
  if (!blocos.length && !exercicios.length) return vazio('sem_treino');

  const porCatalogo = new Map(catalogo.map(item => [id(item), item]));
  const porId = new Map();
  for (const item of exercicios) {
    if (!porId.has(id(item))) porId.set(id(item), item);
  }
  function nomeDe(item) {
    const codigo = id(item);
    const nome = texto(porId.get(codigo)?.exercicio_nome) || texto(porCatalogo.get(codigo)?.nome) ||
      texto(item.exercicio_nome) || texto(item.nome);
    if (!nome) throw new Error('Exercício sem nome no planejamento.');
    return nome;
  }
  for (const b of blocos) {
    if (b?.tipo === 'exercicio') continue;
    if (b?.tipo !== 'circuito' || !Array.isArray(b.exercicios) ||
        !b.exercicios.length || b.exercicios.length > 40) {
      throw new Error('Bloco de treino inválido.');
    }
  }
  // O executor individual aguarda a conclusão manual de séries avulsas.
  // Nunca omitir esses blocos nem converter repetições em segundos.
  if (!blocos.length || blocos.some(b => b.tipo === 'exercicio')) {
    const inicio = blocos[0] ?? exercicios[0];
    return vazio('sem_tempo', nomeDe(inicio.tipo === 'circuito' ? inicio.exercicios[0] : inicio));
  }

  let cursor = inteiro(payload.preparacao_seg ?? 30, 0, 3600) * 1000;
  const etapas = [];
  for (const [indice, b] of blocos.entries()) {
    const voltas = inteiro(b.voltas, 1, 999);
    const tempo = inteiro(b.tempo, 1, 999) * 1000;
    const descanso = inteiro(b.descanso ?? 0, 0, 3600) * 1000;
    const entreVoltas = inteiro(b.entreVoltas ?? 0, 0, 3600) * 1000;
    const apos = inteiro(b.apos ?? 0, 0, 3600) * 1000;
    if (etapas.length + voltas * b.exercicios.length > MAX_ETAPAS) {
      throw new Error('Treino com mais de 5.000 etapas.');
    }
    const itens = b.exercicios.map(item => {
      const exercicioId = id(item);
      const base = porId.get(exercicioId) ?? porCatalogo.get(exercicioId) ?? {};
      // Somente uma meta explícita do circuito vale para este intervalo.
      const reps = item?.repeticoes == null ? 0 : inteiro(item.repeticoes, 0, 1000);
      return {
        exercicioId, nome: nomeDe(item), carga: carga({ ...base, ...item }),
        repeticoes: reps ? reps + (reps === 1 ? ' repetição' : ' repetições') : ''
      };
    });
    for (let volta = 1; volta <= voltas; volta++) {
      for (const [posicao, item] of itens.entries()) {
        let descansoMs = descanso;
        if (posicao === itens.length - 1) {
          descansoMs = volta < voltas ? entreVoltas : (indice < blocos.length - 1 ? apos : 0);
        }
        etapas.push({
          ...item, circuito: indice + 1, volta, voltas, posicao, inicioMs: cursor,
          fimMs: cursor + tempo, descansoMs
        });
        cursor += tempo + descansoMs;
        if (cursor + FINAL_MS > MAX_MS) throw new Error('Treino maior que três horas de áudio.');
      }
    }
  }
  const duracaoMs = cursor + FINAL_MS;
  const eventos = sonorizar(etapas, duracaoMs);
  return { status: 'pronto', nomePlano, primeiro: etapas[0].nome, etapas, duracaoMs, eventos };
}

module.exports = { montarTreino };
