const pool = require('../../../../db/connection');
const carradasService = require('../carradas/carradas.service');
const whatsappService = require('../../whatsapp/envio-whatsapp.service');

function criarErro(message, status = 400) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

async function tabelasSemanaExistem(client = pool) {
  const result = await client.query(
    `SELECT to_regclass('public.semanas') AS semanas, to_regclass('public.semana_carradas') AS semana_carradas`
  );

  return Boolean(result.rows[0]?.semanas) && Boolean(result.rows[0]?.semana_carradas);
}

async function garantirTabelasSemana(client = pool) {
  const existem = await tabelasSemanaExistem(client);

  if (!existem) {
    throw criarErro('As tabelas do módulo de semanas ainda não foram criadas no PostgreSQL. Execute o arquivo render/db/sql/20260402_semanas.sql antes de usar este módulo.', 500);
  }
}

function parseId(value, fieldName = 'ID') {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw criarErro(`${fieldName} inválido.`, 400);
  }

  return parsed;
}

function normalizarDataIso(value) {
  if (!value) return null;
  const text = String(value).trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return text;
  }

  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date.toISOString().slice(0, 10);
}

function normalizarTexto(value) {
  const text = String(value || '').trim();
  return text ? text : null;
}

function limparTexto(value) {
  return String(value || '').trim();
}

function formatarDataBR(value) {
  const iso = normalizarDataIso(value);

  if (!iso) {
    return limparTexto(value);
  }

  return formatarDataCurtaIso(iso);
}

function normalizarTelefonePedido(pedido) {
  return limparTexto(
    pedido?.cliente?.telefonePrincipal
      || pedido?.cliente?.telefone1
      || pedido?.cliente?.fone1
      || pedido?.cliente?.telefone
      || pedido?.telefonePrincipal
      || pedido?.telefone
  );
}


async function mapearComConcorrencia(itens, limite, worker) {
  const lista = Array.isArray(itens) ? itens : [];
  const maximo = Number.isInteger(limite) && limite > 0 ? limite : 1;
  const resultados = new Array(lista.length);
  let indiceAtual = 0;

  async function executar() {
    while (true) {
      const indice = indiceAtual;
      indiceAtual += 1;

      if (indice >= lista.length) {
        return;
      }

      resultados[indice] = await worker(lista[indice], indice);
    }
  }

  const workers = Array.from({ length: Math.min(maximo, lista.length) }, () => executar());
  await Promise.all(workers);
  return resultados;
}

function pedidoEstaPronto(pedido) {
  return Boolean(pedido?.pedidoPronto || pedido?.pedido_pronto);
}

function calcularQuantidadeItensPedido(pedido) {
  const itens = Array.isArray(pedido?.itens) ? pedido.itens : [];
  return itens.reduce((total, item) => total + Number(item?.quantidade || 0), 0);
}

function montarLinhaPedidoWhatsappSemana({ pedido, carrada }) {
  const numeroPedido = limparTexto(pedido?.numero) || '-';
  const dataCarrada = formatarDataBR(carrada?.data) || '-';
  const descricaoCarrada = limparTexto(carrada?.descricao) || 'Sem descrição';

  return {
    numeroPedido,
    dataCarrada,
    descricaoCarrada,
    textoCarrada: `${dataCarrada} - ${descricaoCarrada}`
  };
}

function montarMensagemWhatsappSemanaCliente({ grupo, mensagemPersonalizada }) {
  const nomeCliente = limparTexto(grupo?.nomeCliente) || '-';
  const pedidos = Array.isArray(grupo?.pedidos) ? grupo.pedidos : [];
  const mensagemLivre = limparTexto(mensagemPersonalizada);
  const linhas = [
    'MENSAGEM AUTOMÁTICA - ALUMÍNIO JR',
    '',
    `Nome cliente: ${nomeCliente}`
  ];

  if (pedidos.length === 1) {
    const detalhe = montarLinhaPedidoWhatsappSemana(pedidos[0]);
    linhas.push(`Número pedido: ${detalhe.numeroPedido}`);
    linhas.push(`Carrada: ${detalhe.textoCarrada}`);
  } else {
    linhas.push('Pedidos da semana:');
    pedidos.forEach((item) => {
      const detalhe = montarLinhaPedidoWhatsappSemana(item);
      linhas.push(`- Pedido ${detalhe.numeroPedido} | Carrada: ${detalhe.textoCarrada}`);
    });
  }

  linhas.push('');
  linhas.push(mensagemLivre);
  return linhas.join('\n');
}

function normalizarTelefoneChave(telefone) {
  const texto = limparTexto(telefone);
  const apenasNumeros = texto.replace(/\D/g, '');
  return apenasNumeros || texto.toLowerCase();
}

function obterChaveClienteWhatsappSemana({ pedido, telefone, carrada, indicePedido }) {
  const favorecido = limparTexto(pedido?.cliente?.favorecido ?? pedido?.favorecido);
  if (favorecido) {
    return `favorecido:${favorecido}`;
  }

  const telefoneChave = normalizarTelefoneChave(telefone);
  if (telefoneChave) {
    return `telefone:${telefoneChave}`;
  }

  const nomeCliente = limparTexto(pedido?.cliente?.nome).toUpperCase();
  if (nomeCliente) {
    return `nome:${nomeCliente}`;
  }

  const numeroPedido = limparTexto(pedido?.numero);
  const codigoCarrada = limparTexto(carrada?.codigo);
  return `pedido:${codigoCarrada}:${indicePedido}:${numeroPedido}`;
}

function resumirGrupoWhatsappSemana(grupo, status, extra = {}) {
  const pedidos = Array.isArray(grupo?.pedidos) ? grupo.pedidos : [];
  const numerosPedidos = pedidos.map((item) => limparTexto(item?.pedido?.numero) || '-');
  const codigosCarradas = pedidos.map((item) => limparTexto(item?.carrada?.codigo) || '-');

  return {
    codigoCarrada: Array.from(new Set(codigosCarradas)).join(', '),
    codigosCarradas: Array.from(new Set(codigosCarradas)),
    numeroPedido: numerosPedidos.join(', '),
    numerosPedidos,
    nomeCliente: grupo?.nomeCliente || '',
    telefone: grupo?.telefone || '',
    totalPedidosCliente: pedidos.length,
    status,
    ...extra
  };
}

function agruparPedidosWhatsappSemana(carradasDetalhadas) {
  const grupos = new Map();
  let totalPedidos = 0;

  for (const carrada of carradasDetalhadas) {
    const pedidos = Array.isArray(carrada?.pedidos) ? carrada.pedidos : [];

    pedidos.forEach((pedido, indicePedido) => {
      totalPedidos += 1;
      const telefone = normalizarTelefonePedido(pedido);
      const nomeCliente = limparTexto(pedido?.cliente?.nome);
      const chave = obterChaveClienteWhatsappSemana({ pedido, telefone, carrada, indicePedido });

      if (!grupos.has(chave)) {
        grupos.set(chave, {
          chave,
          nomeCliente,
          telefone,
          pedidos: []
        });
      }

      const grupo = grupos.get(chave);
      if (!grupo.nomeCliente && nomeCliente) {
        grupo.nomeCliente = nomeCliente;
      }
      if (!grupo.telefone && telefone) {
        grupo.telefone = telefone;
      }

      grupo.pedidos.push({ pedido, carrada });
    });
  }

  return {
    totalPedidos,
    grupos: Array.from(grupos.values())
  };
}

function normalizarListaCarradas(carradas) {
  if (!Array.isArray(carradas)) {
    return [];
  }

  const codigos = carradas
    .map((item) => {
      if (item && typeof item === 'object') {
        return Number.parseInt(item.codigo ?? item.codigo_carrada, 10);
      }

      return Number.parseInt(item, 10);
    })
    .filter((codigo) => Number.isInteger(codigo) && codigo > 0);

  return Array.from(new Set(codigos));
}

function validarPayloadSemana(payload) {
  const dataInicial = normalizarDataIso(payload?.data_inicial);
  const dataFinal = normalizarDataIso(payload?.data_final);
  const descricao = normalizarTexto(payload?.descricao);
  const carradas = normalizarListaCarradas(payload?.carradas);

  if (!dataInicial) {
    throw criarErro('Informe a data inicial da semana.', 400);
  }

  if (!dataFinal) {
    throw criarErro('Informe a data final da semana.', 400);
  }

  if (dataFinal < dataInicial) {
    throw criarErro('A data final não pode ser menor que a data inicial.', 400);
  }

  if (!carradas.length) {
    throw criarErro('Selecione ao menos uma carrada.', 400);
  }

  return {
    dataInicial,
    dataFinal,
    descricao,
    carradas
  };
}

function resumirCarradaDetalhada(carrada) {
  const pedidos = Array.isArray(carrada?.pedidos) ? carrada.pedidos : [];

  const resumo = pedidos.reduce((acc, pedido) => {
    const quantidadeItensPedido = calcularQuantidadeItensPedido(pedido);
    const pronto = pedidoEstaPronto(pedido);

    acc.quantidadePedidos += 1;
    acc.quantidadeItens += quantidadeItensPedido;
    acc.totalPedidos += Number(pedido?.total || 0);

    if (pronto) {
      acc.quantidadePedidosProntos += 1;
      acc.quantidadeItensProntos += quantidadeItensPedido;
    } else {
      acc.quantidadePedidosAProduzir += 1;
      acc.quantidadeItensAProduzir += quantidadeItensPedido;
    }

    return acc;
  }, {
    quantidadePedidos: 0,
    quantidadePedidosProntos: 0,
    quantidadePedidosAProduzir: 0,
    quantidadeItens: 0,
    quantidadeItensProntos: 0,
    quantidadeItensAProduzir: 0,
    totalPedidos: 0
  });

  return {
    codigo: carrada?.codigo,
    data: carrada?.data || null,
    descricao: carrada?.descricao || '',
    vendasBloqueadas: Boolean(carrada?.vendasBloqueadas ?? carrada?.vendas_bloqueadas),
    quantidade_pedidos: resumo.quantidadePedidos,
    quantidade_pedidos_prontos: resumo.quantidadePedidosProntos,
    quantidade_pedidos_a_produzir: resumo.quantidadePedidosAProduzir,
    quantidade_itens: resumo.quantidadeItens,
    quantidade_itens_prontos: resumo.quantidadeItensProntos,
    quantidade_itens_a_produzir: resumo.quantidadeItensAProduzir,
    total_pedidos: resumo.totalPedidos
  };
}


function normalizarListaCodigosCarradas(valor) {
  const origem = Array.isArray(valor)
    ? valor
    : String(valor || '').split(',');

  return [...new Set(
    origem
      .map((item) => Number.parseInt(item, 10))
      .filter((codigo) => Number.isInteger(codigo) && codigo > 0)
  )];
}

function obterNumero(valor) {
  const numero = Number(valor);
  return Number.isFinite(numero) ? numero : 0;
}

function resumirCarradaResumoProducao(carrada) {
  return {
    codigo: carrada?.codigo,
    data: carrada?.data || null,
    descricao: carrada?.descricao || '',
    vendasBloqueadas: Boolean(carrada?.vendasBloqueadas ?? carrada?.vendas_bloqueadas),
    quantidade_pedidos: obterNumero(carrada?.quantidade_pedidos ?? carrada?.quantidadePedidos ?? carrada?.totalPedidos),
    quantidade_pedidos_prontos: obterNumero(carrada?.quantidade_pedidos_prontos ?? carrada?.quantidadePedidosProntos ?? carrada?.totalPedidosProntos),
    quantidade_pedidos_a_produzir: obterNumero(carrada?.quantidade_pedidos_a_produzir ?? carrada?.quantidadePedidosAProduzir ?? carrada?.totalPedidosAProduzir),
    quantidade_itens: obterNumero(carrada?.quantidade_itens ?? carrada?.quantidadeItens),
    quantidade_itens_prontos: obterNumero(carrada?.quantidade_itens_prontos ?? carrada?.quantidadeItensProntos),
    quantidade_itens_a_produzir: obterNumero(carrada?.quantidade_itens_a_produzir ?? carrada?.quantidadeItensAProduzir),
    total_pedidos: obterNumero(carrada?.total_pedidos ?? carrada?.valorTotalPedidos)
  };
}

function calcularTotaisCarradasResumidas(carradas) {
  return carradas.reduce((acc, carrada) => {
    acc.quantidade_carradas += 1;
    acc.quantidade_pedidos += obterNumero(carrada.quantidade_pedidos);
    acc.quantidade_pedidos_prontos += obterNumero(carrada.quantidade_pedidos_prontos);
    acc.quantidade_pedidos_a_produzir += obterNumero(carrada.quantidade_pedidos_a_produzir);
    acc.quantidade_itens += obterNumero(carrada.quantidade_itens);
    acc.quantidade_itens_prontos += obterNumero(carrada.quantidade_itens_prontos);
    acc.quantidade_itens_a_produzir += obterNumero(carrada.quantidade_itens_a_produzir);
    acc.total_geral_pedidos += obterNumero(carrada.total_pedidos);
    return acc;
  }, {
    quantidade_carradas: 0,
    quantidade_pedidos: 0,
    quantidade_pedidos_prontos: 0,
    quantidade_pedidos_a_produzir: 0,
    quantidade_itens: 0,
    quantidade_itens_prontos: 0,
    quantidade_itens_a_produzir: 0,
    total_geral_pedidos: 0
  });
}

async function buscarMapaResumoProducaoCarradas(codigosCarradas) {
  const codigos = normalizarListaCodigosCarradas(codigosCarradas);
  const mapa = new Map();

  if (!codigos.length) {
    return mapa;
  }

  const carradas = await carradasService.listarCarradas({ codigos });

  carradas.forEach((carrada) => {
    const codigo = Number.parseInt(carrada?.codigo, 10);
    if (Number.isInteger(codigo) && codigo > 0) {
      mapa.set(codigo, resumirCarradaResumoProducao(carrada));
    }
  });

  return mapa;
}

async function carregarResumosCarradas(codigosCarradas) {
  const codigos = normalizarListaCodigosCarradas(codigosCarradas);
  if (!codigos.length) {
    return [];
  }

  const mapa = await buscarMapaResumoProducaoCarradas(codigos);
  return codigos
    .map((codigo) => mapa.get(codigo))
    .filter(Boolean);
}

function ordenarCarradasPorDataDecrescente(carradas) {
  return [...carradas].sort((a, b) => {
    const dataA = normalizarDataIso(a?.data) || '';
    const dataB = normalizarDataIso(b?.data) || '';

    if (dataA !== dataB) {
      return dataB.localeCompare(dataA);
    }

    return Number(b?.codigo || 0) - Number(a?.codigo || 0);
  });
}


function parseDataIsoParaUtc(value, fieldName = 'data') {
  const iso = normalizarDataIso(value);

  if (!iso) {
    throw criarErro(`${fieldName} inválida.`, 400);
  }

  const [ano, mes, dia] = iso.split('-').map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, dia));

  if (
    data.getUTCFullYear() !== ano
    || data.getUTCMonth() !== mes - 1
    || data.getUTCDate() !== dia
  ) {
    throw criarErro(`${fieldName} inválida.`, 400);
  }

  return data;
}

function formatarIsoUtc(data) {
  return `${data.getUTCFullYear()}-${String(data.getUTCMonth() + 1).padStart(2, '0')}-${String(data.getUTCDate()).padStart(2, '0')}`;
}

function somarDiasIso(dataIso, dias) {
  const data = parseDataIsoParaUtc(dataIso);
  data.setUTCDate(data.getUTCDate() + dias);
  return formatarIsoUtc(data);
}

function diaSemanaIso(dataIso) {
  return parseDataIsoParaUtc(dataIso).getUTCDay();
}

function ehSegunda(dataIso) {
  return diaSemanaIso(dataIso) === 1;
}

function ehDomingo(dataIso) {
  return diaSemanaIso(dataIso) === 0;
}

function proximaSegundaIso(dataReferencia = new Date()) {
  const data = new Date(Date.UTC(
    dataReferencia.getFullYear(),
    dataReferencia.getMonth(),
    dataReferencia.getDate()
  ));

  const dia = data.getUTCDay();
  const diasAteSegunda = dia === 0 ? 1 : 8 - dia;
  data.setUTCDate(data.getUTCDate() + diasAteSegunda);
  return formatarIsoUtc(data);
}

function formatarDataCurtaIso(dataIso) {
  const data = parseDataIsoParaUtc(dataIso);
  return `${String(data.getUTCDate()).padStart(2, '0')}/${String(data.getUTCMonth() + 1).padStart(2, '0')}/${data.getUTCFullYear()}`;
}

function formatarDataSemAnoIso(dataIso) {
  return formatarDataCurtaIso(dataIso).slice(0, 5);
}

function gerarDescricaoIntervaloSemana(dataInicial, dataFinal) {
  return `SEMANA ${formatarDataSemAnoIso(dataInicial)} A ${formatarDataCurtaIso(dataFinal)}`;
}

function descricaoCarradaAutomatica(dataIso) {
  const nomes = {
    0: 'DOMINGO',
    1: 'SEGUNDA-FEIRA',
    2: 'TERÇA-FEIRA',
    3: 'QUARTA-FEIRA',
    4: 'QUINTA-FEIRA',
    5: 'SEXTA-FEIRA',
    6: 'SÁBADO'
  };

  return nomes[diaSemanaIso(dataIso)] || 'CARRADA';
}

function listarDatasDaSemana(dataInicial, dataFinal) {
  const datas = [];
  let atual = dataInicial;

  while (atual <= dataFinal) {
    datas.push(atual);
    atual = somarDiasIso(atual, 1);
  }

  return datas;
}

function validarSemanaSegundaADomingo(dataInicial, dataFinal) {
  if (!ehSegunda(dataInicial)) {
    throw criarErro('A semana automática precisa iniciar em uma segunda-feira.', 400);
  }

  if (!ehDomingo(dataFinal)) {
    throw criarErro('A semana automática precisa terminar em um domingo.', 400);
  }

  if (listarDatasDaSemana(dataInicial, dataFinal).length !== 7) {
    throw criarErro('A semana automática precisa ter exatamente 7 dias.', 400);
  }
}

async function buscarUltimaSemana(client = pool) {
  const result = await client.query(
    `
      SELECT id, data_inicial, data_final, descricao
      FROM semanas
      ORDER BY data_final DESC, id DESC
      LIMIT 1
    `
  );

  return result.rows[0] || null;
}

async function validarIntervaloSemanaLivre(dataInicial, dataFinal, semanaIdAtual = null, client = pool) {
  const values = [dataInicial, dataFinal];
  let query = `
    SELECT id, data_inicial, data_final, descricao
    FROM semanas
    WHERE data_inicial = $1
      AND data_final = $2
  `;

  if (semanaIdAtual) {
    values.push(semanaIdAtual);
    query += ' AND id <> $3';
  }

  query += ' LIMIT 1';

  const result = await client.query(query, values);

  if (result.rows.length) {
    throw criarErro(`Já existe uma semana cadastrada para ${dataInicial} até ${dataFinal}.`, 409);
  }
}

function agruparCarradasPorData(carradas) {
  const mapa = new Map();

  (Array.isArray(carradas) ? carradas : []).forEach((carrada) => {
    const dataIso = normalizarDataIso(carrada?.data);
    const codigo = Number.parseInt(carrada?.codigo, 10);

    if (!dataIso || !Number.isInteger(codigo) || codigo <= 0) {
      return;
    }

    if (!mapa.has(dataIso)) {
      mapa.set(dataIso, []);
    }

    mapa.get(dataIso).push(carrada);
  });

  return mapa;
}

async function garantirCarradasAutomaticasDaSemana(dataInicial, dataFinal) {
  const carradasExistentes = await carradasService.listarCarradas({ incluirResumoProducao: false });
  const carradasPorData = agruparCarradasPorData(carradasExistentes);
  const plano = [];
  const codigosExistentes = [];

  for (const data of listarDatasDaSemana(dataInicial, dataFinal)) {
    const encontradas = carradasPorData.get(data) || [];

    if (encontradas.length > 1) {
      const codigos = encontradas.map((item) => item.codigo).join(', ');
      throw criarErro(`Existe mais de uma carrada cadastrada em ${data}: ${codigos}. Resolva antes de criar a semana automática.`, 409);
    }

    if (encontradas.length === 1) {
      const codigo = Number.parseInt(encontradas[0].codigo, 10);
      codigosExistentes.push(codigo);
      plano.push({ data, codigo, reaproveitada: true });
    } else {
      plano.push({ data, descricao: descricaoCarradaAutomatica(data), criar: true });
    }
  }

  await validarConflitoCarradas(codigosExistentes);

  const codigos = [];

  for (const item of plano) {
    if (!item.criar) {
      codigos.push(item.codigo);
      continue;
    }

    const carradaCriada = await carradasService.criarCarrada({
      data: item.data,
      descricao: item.descricao,
      pedidos: []
    });

    const codigoCriado = Number.parseInt(carradaCriada?.codigo, 10);

    if (!Number.isInteger(codigoCriado) || codigoCriado <= 0) {
      throw criarErro(`Não foi possível criar a carrada automática do dia ${item.data}.`, 500);
    }

    codigos.push(codigoCriado);
  }

  return codigos;
}

async function carregarDetalhesCarradas(codigosCarradas) {
  const codigos = normalizarListaCodigosCarradas(codigosCarradas);

  if (!codigos.length) {
    return [];
  }

  if (typeof carradasService.listarDetalhesCarradasPorCodigos === 'function') {
    try {
      return await carradasService.listarDetalhesCarradasPorCodigos(codigos);
    } catch (error) {
      console.error('Falha ao buscar detalhes de carradas em lote. Usando carregamento individual:', error.message);
    }
  }

  const carradas = await Promise.all(
    codigos.map((codigoCarrada) => carradasService.buscarCarrada(codigoCarrada))
  );

  return carradas.filter(Boolean);
}

function consolidarResumoSemana(semana, carradasDetalhadas) {
  const mapa = new Map();
  let totalPedidos = 0;
  let totalPedidosProntos = 0;
  let totalPedidosAProduzir = 0;
  let totalItens = 0;
  let totalItensProntos = 0;
  let totalItensAProduzir = 0;
  let totalGeral = 0;

  carradasDetalhadas.forEach((carrada) => {
    const codigoCarrada = carrada?.codigo ? String(carrada.codigo) : '';
    const pedidos = Array.isArray(carrada?.pedidos) ? carrada.pedidos : [];

    totalPedidos += pedidos.length;

    pedidos.forEach((pedido) => {
      const numeroPedido = pedido?.numero ? String(pedido.numero) : '';
      const pronto = pedidoEstaPronto(pedido);
      totalGeral += Number(pedido?.total || 0);

      if (pronto) {
        totalPedidosProntos += 1;
      } else {
        totalPedidosAProduzir += 1;
      }

      const itens = Array.isArray(pedido?.itens) ? pedido.itens : [];
      itens.forEach((item) => {
        const codigoItem = Number(item?.item || 0);
        const descricao = String(item?.descricaoPostgres || item?.descricaoOriginal || item?.descricao || '').trim();
        const chave = codigoItem > 0
          ? String(codigoItem)
          : `SEM-CODIGO::${descricao.toUpperCase()}`;
        const quantidade = Number(item?.quantidade || 0);

        totalItens += quantidade;
        if (pronto) {
          totalItensProntos += quantidade;
        } else {
          totalItensAProduzir += quantidade;
        }

        if (!mapa.has(chave)) {
          mapa.set(chave, {
            item: codigoItem > 0 ? codigoItem : null,
            descricao,
            quantidade: 0,
            quantidadePronta: 0,
            quantidadeAProduzir: 0,
            pedidos: new Set(),
            pedidosProntos: new Set(),
            pedidosAProduzir: new Set(),
            carradas: new Set()
          });
        }

        const atual = mapa.get(chave);
        if (!atual.descricao && descricao) {
          atual.descricao = descricao;
        }
        atual.quantidade += quantidade;
        if (pronto) {
          atual.quantidadePronta += quantidade;
        } else {
          atual.quantidadeAProduzir += quantidade;
        }
        if (numeroPedido) {
          atual.pedidos.add(numeroPedido);
          if (pronto) {
            atual.pedidosProntos.add(numeroPedido);
          } else {
            atual.pedidosAProduzir.add(numeroPedido);
          }
        }
        if (codigoCarrada) {
          atual.carradas.add(codigoCarrada);
        }
      });
    });
  });

  const ordenarNumeros = (valores) => Array.from(valores).sort((a, b) => String(a).localeCompare(String(b), 'pt-BR', { numeric: true }));

  const itens = Array.from(mapa.values())
    .map((item) => ({
      item: item.item,
      descricao: item.descricao,
      quantidade: item.quantidade,
      quantidade_pronta: item.quantidadePronta,
      quantidade_a_produzir: item.quantidadeAProduzir,
      totalPedidos: item.pedidos.size,
      totalPedidosProntos: item.pedidosProntos.size,
      totalPedidosAProduzir: item.pedidosAProduzir.size,
      totalCarradas: item.carradas.size,
      numerosPedidos: ordenarNumeros(item.pedidos),
      numerosPedidosProntos: ordenarNumeros(item.pedidosProntos),
      numerosPedidosAProduzir: ordenarNumeros(item.pedidosAProduzir),
      codigosCarradas: ordenarNumeros(item.carradas)
    }))
    .sort((a, b) => String(a.descricao || '').localeCompare(String(b.descricao || ''), 'pt-BR'));

  const carradas = carradasDetalhadas
    .map((carrada) => resumirCarradaDetalhada(carrada))
    .sort((a, b) => Number(a.codigo || 0) - Number(b.codigo || 0));

  return {
    semana: {
      id: semana.id,
      data_inicial: semana.data_inicial,
      data_final: semana.data_final,
      descricao: semana.descricao || ''
    },
    carradas,
    itens,
    totais: {
      quantidade_carradas: carradas.length,
      quantidade_pedidos: totalPedidos,
      quantidade_pedidos_prontos: totalPedidosProntos,
      quantidade_pedidos_a_produzir: totalPedidosAProduzir,
      quantidade_itens: totalItens,
      quantidade_itens_prontos: totalItensProntos,
      quantidade_itens_a_produzir: totalItensAProduzir,
      total_geral_pedidos: totalGeral,
      quantidade_tipos_itens: itens.length
    }
  };
}

async function validarCarradasExistentes(codigosCarradas) {
  const carradas = await carradasService.listarCarradas({ incluirResumoProducao: false });
  const codigosExistentes = new Set(
    carradas
      .map((carrada) => Number.parseInt(carrada?.codigo, 10))
      .filter((codigo) => Number.isInteger(codigo) && codigo > 0)
  );

  const codigosInvalidos = codigosCarradas.filter((codigo) => !codigosExistentes.has(codigo));

  if (codigosInvalidos.length) {
    throw criarErro(`Carrada(s) não encontrada(s): ${codigosInvalidos.join(', ')}.`, 400);
  }
}

async function validarConflitoCarradas(codigosCarradas, semanaIdAtual = null, client = pool) {
  if (!codigosCarradas.length) {
    return;
  }

  const values = [codigosCarradas];
  let query = `
    SELECT sc.codigo_carrada, s.id, s.descricao, s.data_inicial, s.data_final
    FROM semana_carradas sc
    INNER JOIN semanas s ON s.id = sc.semana_id
    WHERE sc.codigo_carrada = ANY($1::int[])
  `;

  if (semanaIdAtual) {
    values.push(semanaIdAtual);
    query += ' AND sc.semana_id <> $2';
  }

  const result = await client.query(query, values);

  if (result.rows.length) {
    const conflito = result.rows[0];
    throw criarErro(
      `A carrada ${conflito.codigo_carrada} já pertence à semana de ${conflito.data_inicial} até ${conflito.data_final}${conflito.descricao ? ` (${conflito.descricao})` : ''}.`,
      409
    );
  }
}

async function listarIndiceSemanasDashboard() {
  await garantirTabelasSemana();
  // Índice leve: não busca as carradas nem calcula totais de TODAS as semanas.
  // O detalhe da semana selecionada continua usando buscarSemanaPorId.
  const resultado = await pool.query(`
    SELECT id, data_inicial, data_final, descricao
    FROM semanas
    ORDER BY data_inicial ASC, id ASC
  `);
  return resultado.rows;
}

async function listarSemanas(filtros = {}) {
  await garantirTabelasSemana();

  const where = [];
  const values = [];

  const descricao = normalizarTexto(filtros.descricao);
  const dataInicial = normalizarDataIso(filtros.data_inicial);
  const dataFinal = normalizarDataIso(filtros.data_final);

  if (descricao) {
    values.push(`%${descricao}%`);
    where.push(`COALESCE(s.descricao, '') ILIKE $${values.length}`);
  }

  if (dataInicial) {
    values.push(dataInicial);
    where.push(`s.data_inicial >= $${values.length}`);
  }

  if (dataFinal) {
    values.push(dataFinal);
    where.push(`s.data_final <= $${values.length}`);
  }

  const query = `
    SELECT
      s.id,
      s.data_inicial,
      s.data_final,
      s.descricao,
      COUNT(sc.id)::int AS quantidade_carradas,
      COALESCE(
        ARRAY_AGG(sc.codigo_carrada ORDER BY sc.ordem ASC, sc.id ASC)
          FILTER (WHERE sc.codigo_carrada IS NOT NULL),
        ARRAY[]::int[]
      ) AS codigos_carradas
    FROM semanas s
    LEFT JOIN semana_carradas sc ON sc.semana_id = s.id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    GROUP BY s.id, s.data_inicial, s.data_final, s.descricao
    ORDER BY s.data_inicial DESC, s.id DESC
  `;

  const result = await pool.query(query, values);
  const semanas = result.rows;
  const todosCodigos = semanas.flatMap((semana) => normalizarListaCodigosCarradas(semana.codigos_carradas));
  const mapaCarradas = await buscarMapaResumoProducaoCarradas(todosCodigos);

  return semanas.map((semana) => {
    const codigosSemana = normalizarListaCodigosCarradas(semana.codigos_carradas);
    const carradas = codigosSemana
      .map((codigo) => mapaCarradas.get(codigo))
      .filter(Boolean);
    const totais = calcularTotaisCarradasResumidas(carradas);

    return {
      id: semana.id,
      data_inicial: semana.data_inicial,
      data_final: semana.data_final,
      descricao: semana.descricao,
      quantidade_carradas: Number(semana.quantidade_carradas || totais.quantidade_carradas || 0),
      quantidade_pedidos: Number(totais.quantidade_pedidos || 0),
      quantidade_pedidos_prontos: Number(totais.quantidade_pedidos_prontos || 0),
      quantidade_pedidos_a_produzir: Number(totais.quantidade_pedidos_a_produzir || 0),
      quantidade_itens: Number(totais.quantidade_itens || 0),
      quantidade_itens_prontos: Number(totais.quantidade_itens_prontos || 0),
      quantidade_itens_a_produzir: Number(totais.quantidade_itens_a_produzir || 0),
      total_geral_pedidos: Number(totais.total_geral_pedidos || 0)
    };
  });
}

async function listarCarradasDisponiveis(filtros = {}) {
  await garantirTabelasSemana();

  const semanaIdExcluir = filtros.semana_id_excluir ? parseId(filtros.semana_id_excluir, 'Semana') : null;
  const dataExata = normalizarDataIso(filtros.data);
  const dataInicial = normalizarDataIso(filtros.data_inicial);
  const dataFinal = normalizarDataIso(filtros.data_final);
  const descricao = String(filtros.descricao || '').trim().toLowerCase();

  if (dataInicial && dataFinal && dataFinal < dataInicial) {
    throw criarErro('O período informado é inválido.', 400);
  }

  const carradas = await carradasService.listarCarradas({ incluirResumoProducao: false });

  const query = semanaIdExcluir
    ? 'SELECT codigo_carrada FROM semana_carradas WHERE semana_id <> $1'
    : 'SELECT codigo_carrada FROM semana_carradas';
  const params = semanaIdExcluir ? [semanaIdExcluir] : [];
  const vinculos = await pool.query(query, params);
  const usadas = new Set(
    vinculos.rows
      .map((row) => Number.parseInt(row.codigo_carrada, 10))
      .filter((codigo) => Number.isInteger(codigo))
  );

  return carradas
    .filter((carrada) => !usadas.has(Number.parseInt(carrada?.codigo, 10)))
    .filter((carrada) => {
      const descricaoCarrada = String(carrada?.descricao || '').toLowerCase();
      const dataCarrada = normalizarDataIso(carrada?.data);

      if (descricao && !descricaoCarrada.includes(descricao)) {
        return false;
      }

      if (dataExata && dataCarrada !== dataExata) {
        return false;
      }

      if (dataInicial && (!dataCarrada || dataCarrada < dataInicial)) {
        return false;
      }

      if (dataFinal && (!dataCarrada || dataCarrada > dataFinal)) {
        return false;
      }

      return true;
    })
    .sort((a, b) => {
      const dataA = normalizarDataIso(a?.data) || '';
      const dataB = normalizarDataIso(b?.data) || '';
      if (dataA !== dataB) {
        return dataB.localeCompare(dataA);
      }
      return Number(b?.codigo || 0) - Number(a?.codigo || 0);
    });
}

async function buscarSemanaPorId(id) {
  await garantirTabelasSemana();
  const semanaId = parseId(id, 'Semana');

  const semanaResult = await pool.query(
    'SELECT id, data_inicial, data_final, descricao FROM semanas WHERE id = $1',
    [semanaId]
  );

  const semana = semanaResult.rows[0];
  if (!semana) {
    return null;
  }

  const vinculosResult = await pool.query(
    `
      SELECT codigo_carrada
      FROM semana_carradas
      WHERE semana_id = $1
      ORDER BY ordem ASC, id ASC
    `,
    [semanaId]
  );

  const codigosCarradas = vinculosResult.rows
    .map((row) => Number.parseInt(row.codigo_carrada, 10))
    .filter((codigo) => Number.isInteger(codigo) && codigo > 0);

  const carradas = ordenarCarradasPorDataDecrescente(
    await carregarResumosCarradas(codigosCarradas)
  );
  const totais = calcularTotaisCarradasResumidas(carradas);

  return {
    ...semana,
    carradas,
    totais
  };
}

async function buscarResumoSemana(id) {
  await garantirTabelasSemana();
  const semanaId = parseId(id, 'Semana');
  const semana = await buscarSemanaPorId(semanaId);

  if (!semana) {
    return null;
  }

  const codigosCarradas = semana.carradas
    .map((carrada) => Number.parseInt(carrada.codigo, 10))
    .filter((codigo) => Number.isInteger(codigo));

  const carradasDetalhadas = await carregarDetalhesCarradas(codigosCarradas);

  return consolidarResumoSemana(semana, carradasDetalhadas);
}

async function criarSemana(payload) {
  await garantirTabelasSemana();
  const dados = validarPayloadSemana(payload);
  await validarCarradasExistentes(dados.carradas);

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await validarConflitoCarradas(dados.carradas, null, client);

    const insertSemana = await client.query(
      `
        INSERT INTO semanas (data_inicial, data_final, descricao, created_at, updated_at)
        VALUES ($1, $2, $3, NOW(), NOW())
        RETURNING id, data_inicial, data_final, descricao
      `,
      [dados.dataInicial, dados.dataFinal, dados.descricao]
    );

    const semana = insertSemana.rows[0];

    for (let index = 0; index < dados.carradas.length; index += 1) {
      await client.query(
        `
          INSERT INTO semana_carradas (semana_id, codigo_carrada, ordem, created_at)
          VALUES ($1, $2, $3, NOW())
        `,
        [semana.id, dados.carradas[index], index]
      );
    }

    await client.query('COMMIT');
    return buscarSemanaPorId(semana.id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}


async function preverProximaSemanaV2() {
  if (process.env.CARRADAS_V2_ESCRITA !== '1' || process.env.PEDIDOS_V2_PROJECAO !== '1' || process.env.PEDIDOS_V2_ESCRITA !== '1') {
    throw criarErro('Criação de semanas v2 ainda não habilitada.', 503);
  }
  await garantirTabelasSemana();
  const ultima = (await pool.query('SELECT data_final::text AS fim FROM public.semanas ORDER BY data_final DESC,id DESC LIMIT 1')).rows[0];
  const dataInicial = ultima ? somarDiasIso(ultima.fim,1) : proximaSegundaIso(new Date());
  if (ultima && !ehDomingo(ultima.fim)) throw criarErro('Última semana não termina em domingo.',409);
  return {dataInicial,dataFinal:somarDiasIso(dataInicial,6)};
}

async function criarProximaSemanaV2(payload) {
  if (process.env.CARRADAS_V2_ESCRITA !== '1' || process.env.PEDIDOS_V2_PROJECAO !== '1' || process.env.PEDIDOS_V2_ESCRITA !== '1') {
    throw criarErro('Criação de semanas v2 ainda não habilitada.', 503);
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(k=>!['dataInicial','dataFinal','requisicaoId'].includes(k))) {
    throw criarErro('Informe o intervalo confirmado e a chave de requisição.', 400);
  }
  const {dataInicial,dataFinal,requisicaoId} = payload;
  const datasValidas = [dataInicial,dataFinal].every(d=>typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(Date.parse(d+'T00:00:00Z')) && new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d && !d.startsWith('0000'));
  if (!datasValidas || somarDiasIso(dataInicial,6)!==dataFinal || !ehSegunda(dataInicial)) {
    throw criarErro('Informe uma semana de segunda a domingo.',400);
  }
  if (typeof requisicaoId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requisicaoId)) throw criarErro('UUID obrigatório.',400);
  await garantirTabelasSemana();
  const dias = Array.from({length:7},(_,i)=>{
    const data=somarDiasIso(dataInicial,i);
    return {data,descricao:descricaoCarradaAutomatica(data)};
  });
  return require('../carradas/carradas-v2-cabecalho.service').criarSemana({
    dataInicial,dataFinal,requisicaoId,dias,descricao:gerarDescricaoIntervaloSemana(dataInicial,dataFinal)
  },{proximaSemHistorico:proximaSegundaIso(new Date())});
}

async function criarProximaSemana() {
  if (process.env.PEDIDOS_V2_PROJECAO === '1' || process.env.CARRADAS_V2_ESCRITA === '1') {
    throw criarErro('Utilize a criação v2 com intervalo explícito e UUID. Gravação antiga bloqueada.',409);
  }
  await garantirTabelasSemana();

  const ultimaSemana = await buscarUltimaSemana();
  let dataInicial;

  if (ultimaSemana) {
    const ultimaDataFinal = normalizarDataIso(ultimaSemana.data_final);

    if (!ultimaDataFinal) {
      throw criarErro('A última semana cadastrada possui data final inválida.', 500);
    }

    if (!ehDomingo(ultimaDataFinal)) {
      throw criarErro(`A última semana cadastrada termina em ${ultimaDataFinal}. Ajuste manualmente para terminar em um domingo antes de usar o botão automático.`, 409);
    }

    dataInicial = somarDiasIso(ultimaDataFinal, 1);
  } else {
    dataInicial = proximaSegundaIso(new Date());
  }

  const dataFinal = somarDiasIso(dataInicial, 6);
  validarSemanaSegundaADomingo(dataInicial, dataFinal);

  const descricao = gerarDescricaoIntervaloSemana(dataInicial, dataFinal);

  await validarIntervaloSemanaLivre(dataInicial, dataFinal);

  const codigosCarradas = await garantirCarradasAutomaticasDaSemana(dataInicial, dataFinal);

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await validarIntervaloSemanaLivre(dataInicial, dataFinal, null, client);
    await validarConflitoCarradas(codigosCarradas, null, client);

    const insertSemana = await client.query(
      `
        INSERT INTO semanas (data_inicial, data_final, descricao, created_at, updated_at)
        VALUES ($1, $2, $3, NOW(), NOW())
        RETURNING id, data_inicial, data_final, descricao
      `,
      [dataInicial, dataFinal, descricao]
    );

    const semana = insertSemana.rows[0];

    for (let index = 0; index < codigosCarradas.length; index += 1) {
      await client.query(
        `
          INSERT INTO semana_carradas (semana_id, codigo_carrada, ordem, created_at)
          VALUES ($1, $2, $3, NOW())
        `,
        [semana.id, codigosCarradas[index], index]
      );
    }

    await client.query('COMMIT');
    return buscarSemanaPorId(semana.id);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function atualizarSemana(id, payload) {
  await garantirTabelasSemana();
  const semanaId = parseId(id, 'Semana');
  const dados = validarPayloadSemana(payload);
  await validarCarradasExistentes(dados.carradas);

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const existe = await client.query("SELECT id,to_jsonb(semanas)->>'requisicao_id' AS requisicao_id FROM semanas WHERE id = $1 FOR UPDATE", [semanaId]);
    if (!existe.rows.length) {
      throw criarErro('Semana não encontrada.', 404);
    }

    if (existe.rows[0].requisicao_id) throw criarErro('Semana v2 protegida; edição ainda não migrada.',409);
    await validarConflitoCarradas(dados.carradas, semanaId, client);

    await client.query(
      `
        UPDATE semanas
        SET data_inicial = $1,
            data_final = $2,
            descricao = $3,
            updated_at = NOW()
        WHERE id = $4
      `,
      [dados.dataInicial, dados.dataFinal, dados.descricao, semanaId]
    );

    await client.query('DELETE FROM semana_carradas WHERE semana_id = $1', [semanaId]);

    for (let index = 0; index < dados.carradas.length; index += 1) {
      await client.query(
        `
          INSERT INTO semana_carradas (semana_id, codigo_carrada, ordem, created_at)
          VALUES ($1, $2, $3, NOW())
        `,
        [semanaId, dados.carradas[index], index]
      );
    }

    await client.query('COMMIT');
    return buscarSemanaPorId(semanaId);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function excluirSemana(id) {
  await garantirTabelasSemana();
  const semanaId = parseId(id, 'Semana');

  const result = await pool.query(
    "DELETE FROM semanas s WHERE id = $1 AND to_jsonb(s)->>'requisicao_id' IS NULL RETURNING id, data_inicial, data_final, descricao",
    [semanaId]
  );

  if (!result.rows.length) {
    const protegida = await pool.query("SELECT id FROM semanas s WHERE id=$1 AND to_jsonb(s)->>'requisicao_id' IS NOT NULL",[semanaId]);
    if (protegida.rows.length) throw criarErro('Semana v2 protegida; exclusão ainda não migrada.',409);
  }
  return result.rows[0] || null;
}

async function enviarWhatsappSemanaLote({ semanaId: semanaIdParam, mensagemPersonalizada }) {
  await garantirTabelasSemana();

  const semanaId = parseId(semanaIdParam, 'Semana');
  const mensagemLivre = limparTexto(mensagemPersonalizada);

  if (!mensagemLivre) {
    throw criarErro('A mensagem personalizada é obrigatória.', 400);
  }

  const semana = await buscarSemanaPorId(semanaId);

  if (!semana) {
    throw criarErro('Semana não encontrada.', 404);
  }

  const codigosCarradas = (Array.isArray(semana.carradas) ? semana.carradas : [])
    .map((carrada) => Number.parseInt(carrada?.codigo, 10))
    .filter((codigo) => Number.isInteger(codigo) && codigo > 0);

  const carradasDetalhadas = await carregarDetalhesCarradas(codigosCarradas);
  const { totalPedidos, grupos } = agruparPedidosWhatsappSemana(carradasDetalhadas);
  const itens = [];
  let enviadosSucesso = 0;
  let semTelefone = 0;
  let comErro = 0;

  for (const grupo of grupos) {
    const telefone = grupo.telefone;
    const mensagem = montarMensagemWhatsappSemanaCliente({
      grupo,
      mensagemPersonalizada: mensagemLivre
    });

    if (!telefone) {
      semTelefone += 1;
      itens.push(resumirGrupoWhatsappSemana(grupo, 'sem_telefone'));
      continue;
    }

    try {
      await whatsappService.enviarMensagem({ telefone, mensagem });
      enviadosSucesso += 1;
      itens.push(resumirGrupoWhatsappSemana(grupo, 'enviado'));
    } catch (error) {
      comErro += 1;
      itens.push(resumirGrupoWhatsappSemana(grupo, 'erro', {
        erro: error?.message || 'Erro ao enviar WhatsApp.'
      }));
    }
  }

  return {
    semanaId,
    totalCarradas: carradasDetalhadas.length,
    totalPedidos,
    totalClientes: grupos.length,
    clientesAgrupados: grupos.filter((grupo) => Array.isArray(grupo?.pedidos) && grupo.pedidos.length > 1).length,
    enviadosSucesso,
    semTelefone,
    comErro,
    itens
  };
}

async function buscarSemanaDaCarrada(codigoCarrada) {
  const codigo = parseId(codigoCarrada, 'Carrada');

  const existem = await tabelasSemanaExistem();
  if (!existem) {
    return null;
  }

  const result = await pool.query(
    `
      SELECT s.id, s.data_inicial, s.data_final, s.descricao, sc.codigo_carrada
      FROM semana_carradas sc
      INNER JOIN semanas s ON s.id = sc.semana_id
      WHERE sc.codigo_carrada = $1
      LIMIT 1
    `,
    [codigo]
  );

  return result.rows[0] || null;
}

module.exports = {
  listarIndiceSemanasDashboard,
  listarSemanas,
  listarCarradasDisponiveis,
  buscarSemanaPorId,
  buscarResumoSemana,
  criarSemana,
  criarProximaSemana,
  criarProximaSemanaV2,
  preverProximaSemanaV2,
  atualizarSemana,
  excluirSemana,
  enviarWhatsappSemanaLote,
  buscarSemanaDaCarrada
};
