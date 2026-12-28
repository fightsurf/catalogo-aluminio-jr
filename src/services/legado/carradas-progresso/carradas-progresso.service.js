const pool = require('../../../../db/connection');
const { randomUUID, createHash } = require('crypto');
const sharp = require('sharp');
const carradasService = require('../carradas/carradas.service');
const pagamentosService = require('../pagamentos/pagamentos.service');
const whatsappService = require('../../whatsapp/envio-whatsapp.service');
const notificacoesConfig = require('./progresso-notificacoes-config.service');
const carradasStatusResumoService = require('./carradas-status-resumo.service');
const legadoBridgeService = require('../legadoBridge.service');
const pedidosClienteService = require('../pedidos-cliente/pedidos-cliente.service');
const agenciasRecebimentoService = require('../../logistica/agenciaRecebimentoService');

// Os textos e áudios do progresso são carregados do PostgreSQL/R2.
// Nunca gerar TTS no clique de fase ou no envio em lote.
const FASES_BOOLEANAS = {
  EM_PRODUCAO: { nome:'Em produção' },
  PEDIDO_PRONTO: { nome:'Pedido pronto' },
  QTDE_VOLUMES: { nome:'Quantidade de volumes' },
  VIDEO_FEITO: { nome:'Vídeo feito' },
  QUER_NOTA_FISCAL: { nome:'Quer nota fiscal' },
  LOCAL_ENTREGA: { nome:'Local de entrega' },
  LIGACAO_POS_VENDA: { nome:'Ligação pós-venda' },
  PAGAMENTO_QUITADO: { nome:'Pagamento quitado' }
};

const FASES_MATRIZ = [
  { codigo: 'EM_PRODUCAO', nome: 'Em produção', tipo: 'boolean' },
  { codigo: 'PEDIDO_PRONTO', nome: 'Pedido pronto', tipo: 'boolean' },
  { codigo: 'QTDE_VOLUMES', nome: 'Qtde Vols', tipo: 'volumes' },
  { codigo: 'ETIQUETA_VOLUMES', nome: 'Etiqueta volumes', tipo: 'especial' },
  { codigo: 'VIDEO_FEITO', nome: 'Vídeo feito', tipo: 'boolean' },
  { codigo: 'QUER_NOTA_FISCAL', nome: 'Quer nota fiscal', tipo: 'boolean' },
  { codigo: 'LOCAL_ENTREGA', nome: 'Local de entrega', tipo: 'especial' },
  { codigo: 'PAGAMENTO_QUITADO', nome: 'Pagamento quitado', tipo: 'automatico' },
  { codigo: 'DATA_EXPEDICAO', nome: 'Data de expedição', tipo: 'expedicao' },
  { codigo: 'LIGACAO_POS_VENDA', nome: 'Ligação pós-venda', tipo: 'boolean' }
];

let estruturaRedespachoPromise = null;
let estruturaPerfisEtiquetaPromise = null;

function criarErro(message, status = 400) {
  const error = new Error(message);
  error.statusCode = status;
  return error;
}

async function tabelasModuloExistem(client = pool) {
  const result = await client.query(`
    SELECT
      to_regclass('public.carradas_pedidos_fases') AS fases,
      to_regclass('public.clientes_etiquetas_volumes') AS etiquetas_clientes,
      to_regclass('public.carradas_pedidos_etiquetas_volumes') AS etiquetas_pedidos,
      to_regclass('public.carradas_pedidos_local_entrega') AS local_entrega,
      to_regclass('public.carradas_pedidos_fases_notificacoes') AS notificacoes
  `);

  const row = result.rows[0] || {};

  return Boolean(row.fases)
    && Boolean(row.etiquetas_clientes)
    && Boolean(row.etiquetas_pedidos)
    && Boolean(row.local_entrega)
    && Boolean(row.notificacoes);
}

async function garantirTabelasModulo(client = pool) {
  const existem = await tabelasModuloExistem(client);

  if (!existem) {
    throw criarErro(
      'As tabelas do módulo de progresso das carradas ainda não foram criadas no PostgreSQL. Execute o arquivo render/db/sql/20260406_carradas_progresso.sql antes de usar este módulo.',
      500
    );
  }

  await agenciasRecebimentoService.garantirEstruturaAgencias(client);

  if (!estruturaRedespachoPromise) {
    estruturaRedespachoPromise = (async () => {
      await client.query(`
        ALTER TABLE carradas_pedidos_local_entrega
        ADD COLUMN IF NOT EXISTS redespacho_transportadora_id BIGINT REFERENCES transportadoras(id) ON DELETE SET NULL
      `);

      await client.query(`
        CREATE INDEX IF NOT EXISTS idx_carradas_pedidos_local_entrega_redespacho
        ON carradas_pedidos_local_entrega(redespacho_transportadora_id)
      `);
    })().catch((error) => {
      estruturaRedespachoPromise = null;
      throw error;
    });
  }

  await estruturaRedespachoPromise;

  if (!estruturaPerfisEtiquetaPromise) {
    estruturaPerfisEtiquetaPromise = (async () => {
      await client.query(`
        ALTER TABLE clientes_etiquetas_volumes
          ADD COLUMN IF NOT EXISTS nome_impressao VARCHAR(180),
          ADD COLUMN IF NOT EXISTS telefone_impressao VARCHAR(40),
          ADD COLUMN IF NOT EXISTS cidade_impressao VARCHAR(140),
          ADD COLUMN IF NOT EXISTS uf_impressao VARCHAR(2),
          ADD COLUMN IF NOT EXISTS transportadora_id BIGINT REFERENCES transportadoras(id) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS agencia_recebimento_codigo BIGINT REFERENCES agencias_recebimento(codigo) ON DELETE SET NULL,
          ADD COLUMN IF NOT EXISTS logistica_salva BOOLEAN NOT NULL DEFAULT FALSE
      `);

      await client.query(`
        ALTER TABLE carradas_pedidos_etiquetas_volumes
          ADD COLUMN IF NOT EXISTS nome_snapshot VARCHAR(180),
          ADD COLUMN IF NOT EXISTS telefone_snapshot VARCHAR(40),
          ADD COLUMN IF NOT EXISTS cidade_snapshot VARCHAR(140),
          ADD COLUMN IF NOT EXISTS uf_snapshot VARCHAR(2)
      `);
    })().catch((error) => {
      estruturaPerfisEtiquetaPromise = null;
      throw error;
    });
  }

  await estruturaPerfisEtiquetaPromise;
}

function limparTexto(value) {
  return String(value || '').trim();
}

function parseCodigoCarrada(value) {
  const codigo = Number.parseInt(value, 10);

  if (!Number.isInteger(codigo) || codigo <= 0) {
    throw criarErro('Código da carrada inválido.', 400);
  }

  return codigo;
}

function normalizarNumeroPedido(value) {
  const numero = limparTexto(value);

  if (!numero) {
    throw criarErro('Número do pedido inválido.', 400);
  }

  return numero;
}

function normalizarBoolean(value) {
  if (typeof value === 'boolean') {
    return value;
  }

  if (value === 'true' || value === '1' || value === 1) {
    return true;
  }

  if (value === 'false' || value === '0' || value === 0) {
    return false;
  }

  throw criarErro('Valor booleano inválido.', 400);
}

function normalizarQuantidadeVolumes(value) {
  const texto = String(value ?? '').trim();

  if (!/^\d+$/.test(texto)) {
    throw criarErro('Informe uma quantidade de volumes inteira e não negativa.', 400);
  }

  const quantidade = Number.parseInt(texto, 10);

  if (!Number.isSafeInteger(quantidade) || quantidade < 0) {
    throw criarErro('Informe uma quantidade de volumes inteira e não negativa.', 400);
  }

  return quantidade;
}

function formatarMoeda(value) {
  return Number(value || 0).toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  });
}

function formatarDataBR(value) {
  if (!value) {
    return '';
  }

  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleDateString('pt-BR');
}

function formatarTelefoneExibicao(value) {
  const telefoneOriginal = limparTexto(value);

  if (!telefoneOriginal) {
    return '';
  }

  let digitos = telefoneOriginal.replace(/\D/g, '');

  // O telefone usado pelo WhatsApp pode estar armazenado com DDI 55.
  // No texto da mensagem exibimos apenas DDD + número no padrão brasileiro.
  if ((digitos.length === 12 || digitos.length === 13) && digitos.startsWith('55')) {
    digitos = digitos.slice(2);
  }

  if (digitos.length === 11) {
    return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 7)}-${digitos.slice(7)}`;
  }

  if (digitos.length === 10) {
    return `(${digitos.slice(0, 2)}) ${digitos.slice(2, 6)}-${digitos.slice(6)}`;
  }

  return telefoneOriginal;
}

function montarNomeComTelefone(nome, telefone) {
  const nomeNormalizado = limparTexto(nome) || '-';
  const telefoneFormatado = formatarTelefoneExibicao(telefone);
  return telefoneFormatado ? `${nomeNormalizado} - ${telefoneFormatado}` : nomeNormalizado;
}

function dataHojeFortalezaBR() {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Fortaleza',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(new Date());
}

/**
 * A data da carrada vem do legado como data civil (sem horário).
 * Evita converter strings ISO de meia-noite para o fuso do servidor,
 * o que poderia antecipar a data um dia e liberar avisos indevidamente.
 */
function dataCivilCarradaBR(valor) {
  if (!valor) return '';

  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) return '';
    const dia = String(valor.getUTCDate()).padStart(2, '0');
    const mes = String(valor.getUTCMonth() + 1).padStart(2, '0');
    return `${dia}/${mes}/${valor.getUTCFullYear()}`;
  }

  const texto = String(valor).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?=$|[T\s])/.exec(texto);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;

  const br = /^(\d{2})\/(\d{2})\/(\d{4})(?=$|\s)/.exec(texto);
  if (br) return `${br[1]}/${br[2]}/${br[3]}`;

  return '';
}

function normalizarDataExpedicao(value) {
  const texto = limparTexto(value);

  if (!texto) {
    return '';
  }

  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(texto)) {
    throw criarErro('Informe a data de expedição no formato DD/MM/AAAA.', 400);
  }

  const [dia, mes, ano] = texto.split('/').map(Number);
  const data = new Date(ano, mes - 1, dia);

  if (
    data.getFullYear() !== ano
    || data.getMonth() !== mes - 1
    || data.getDate() !== dia
  ) {
    throw criarErro('Informe uma data de expedição válida.', 400);
  }

  return `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${String(ano).padStart(4, '0')}`;
}

function formatarDataHoraBR(value) {
  if (!value) {
    return '';
  }

  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return String(value);
  }

  return date.toLocaleString('pt-BR');
}

function calcularQuantidadeItens(itens) {
  return (Array.isArray(itens) ? itens : []).reduce((acc, item) => acc + Number(item?.quantidade || 0), 0);
}

// O contrato financeiro PostgreSQL fornece números; não converta ausência em zero.
function valorFinanceiroConfirmado(valor) {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

function saldoFinanceiroConfirmado(detalhePagamento) {
  const resumo = detalhePagamento?.resumo;
  if (resumo?.resumoFinanceiroDisponivel === false || resumo?.saldoConfirmado === false ||
      detalhePagamento?.resumoFinanceiroDisponivel === false) return null;
  return valorFinanceiroConfirmado(resumo?.saldoRestante);
}

function calcularPagamentoQuitado(detalhePagamento) {
  const saldo = saldoFinanceiroConfirmado(detalhePagamento);
  return saldo !== null && saldo <= 0.009;
}

function normalizarTelefonePedido(detalhePagamento) {
  return limparTexto(
    detalhePagamento?.pedido?.cliente?.telefonePrincipal
      || detalhePagamento?.pedido?.cliente?.telefone1
  );
}

function normalizarTelefoneLote(pedido, detalhePagamento) {
  return limparTexto(
    detalhePagamento?.pedido?.cliente?.telefonePrincipal
      || detalhePagamento?.pedido?.cliente?.telefone1
      || pedido?.cliente?.telefonePrincipal
      || pedido?.cliente?.telefone1
  );
}

function montarMensagemWhatsappCarradaPedido({ pedido, carrada, mensagemPersonalizada }) {
  const nomeCliente = limparTexto(pedido?.cliente?.nome) || '-';
  const numeroPedido = limparTexto(pedido?.numero) || '-';
  const dataCarrada = formatarDataBR(carrada?.data) || '-';
  const descricaoCarrada = limparTexto(carrada?.descricao) || 'Sem descrição';
  const mensagemLivre = limparTexto(mensagemPersonalizada);

  return [
    'MENSAGEM AUTOMÁTICA - ALUMÍNIO JR',
    `Nome cliente: ${nomeCliente}`,
    `Número pedido: ${numeroPedido}`,
    `Carrada: ${dataCarrada} - ${descricaoCarrada}`,
    '',
    mensagemLivre
  ].join('\n');
}

function encontrarPedidoNaCarrada(carrada, numeroPedido) {
  const pedido = (Array.isArray(carrada?.pedidos) ? carrada.pedidos : []).find(
    (item) => String(item?.numero) === String(numeroPedido)
  );

  if (!pedido) {
    throw criarErro(`O pedido ${numeroPedido} não pertence à carrada ${carrada?.codigo || ''}.`, 404);
  }

  return pedido;
}

function normalizarSaida(value) {
  const saida = Number.parseInt(value, 10);
  return Number.isInteger(saida) && saida > 0 ? saida : null;
}

function criarChavePedido({ saida, numero }) {
  const saidaNormalizada = normalizarSaida(saida);

  if (saidaNormalizada !== null) {
    return `saida:${saidaNormalizada}`;
  }

  const numeroNormalizado = limparTexto(numero);
  return numeroNormalizado ? `numero:${numeroNormalizado}` : '';
}

function criarIndicePedidos(pedidosParam = []) {
  const pedidos = Array.isArray(pedidosParam) ? pedidosParam : [];
  const porChave = new Map();
  const porSaida = new Map();
  const porNumero = new Map();
  const saidas = [];
  const numeros = [];

  pedidos.forEach((pedido) => {
    const numero = limparTexto(pedido?.numero);
    const saida = normalizarSaida(pedido?.saida);
    const chave = criarChavePedido({ saida, numero });

    if (!chave) {
      return;
    }

    porChave.set(chave, pedido);

    if (saida !== null) {
      porSaida.set(saida, chave);
      saidas.push(saida);
    }

    if (numero) {
      porNumero.set(numero, chave);
      numeros.push(numero);
    }
  });

  return {
    porChave,
    porSaida,
    porNumero,
    saidas: [...new Set(saidas)],
    numeros: [...new Set(numeros)]
  };
}

function obterChavePedidoNoIndice(row, indicePedidos) {
  const saida = normalizarSaida(row?.saida);

  if (saida !== null) {
    return indicePedidos.porSaida.get(saida) || '';
  }

  const numero = limparTexto(row?.numero_pedido || row?.numeroPedido || row?.numero);
  return numero ? indicePedidos.porNumero.get(numero) || '' : '';
}

function obterIdentificadoresPedido(pedido, numeroPedidoParam) {
  return {
    saida: normalizarSaida(pedido?.saida),
    numero: normalizarNumeroPedido(numeroPedidoParam || pedido?.numero)
  };
}

function montarCondicaoPedidoPorSaidaOuNumero(alias = '') {
  const prefixo = alias ? `${alias}.` : '';

  return `(
    (${prefixo}saida IS NOT NULL AND ${prefixo}saida = $1::bigint)
    OR (${prefixo}saida IS NULL AND ${prefixo}numero_pedido = $2)
    OR ($1::bigint IS NULL AND ${prefixo}numero_pedido = $2)
  )`;
}

function linhaMaisNovaQueAtual(novaLinha, linhaAtual) {
  if (!linhaAtual) {
    return true;
  }

  const novaData = new Date(novaLinha?.updated_at || novaLinha?.updatedAt || novaLinha?.created_at || novaLinha?.createdAt || 0).getTime();
  const atualData = new Date(linhaAtual?.updated_at || linhaAtual?.updatedAt || linhaAtual?.created_at || linhaAtual?.createdAt || 0).getTime();

  return novaData >= atualData;
}

async function buscarUltimaFaseBooleanaPorPedido({ saida, numeroPedido, faseCodigo }) {
  const result = await pool.query(
    `
      SELECT codigo_carrada, numero_pedido, saida, fase_codigo, valor_boolean, created_at, updated_at
      FROM carradas_pedidos_fases
      WHERE fase_codigo = $3
        AND ${montarCondicaoPedidoPorSaidaOuNumero()}
      ORDER BY COALESCE(updated_at, created_at) DESC, codigo_carrada DESC
      LIMIT 1
    `,
    [saida, numeroPedido, faseCodigo]
  );

  return result.rows[0] || null;
}

async function sincronizarFaseBooleanaPorPedido({ codigoCarrada, numeroPedido, saida, faseCodigo, valorBoolean }) {
  await pool.query(
    `
      UPDATE carradas_pedidos_fases
      SET valor_boolean = $4,
          updated_at = NOW()
      WHERE fase_codigo = $3
        AND ${montarCondicaoPedidoPorSaidaOuNumero()}
    `,
    [saida, numeroPedido, faseCodigo, valorBoolean]
  );

  const result = await pool.query(
    `
      INSERT INTO carradas_pedidos_fases (
        codigo_carrada,
        numero_pedido,
        saida,
        fase_codigo,
        valor_boolean
      ) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (codigo_carrada, numero_pedido, fase_codigo)
      DO UPDATE SET
        saida = EXCLUDED.saida,
        valor_boolean = EXCLUDED.valor_boolean,
        updated_at = NOW()
      RETURNING codigo_carrada, numero_pedido, saida, fase_codigo, valor_boolean, created_at, updated_at
    `,
    [codigoCarrada, numeroPedido, saida, faseCodigo, valorBoolean]
  );

  return result.rows[0] || null;
}

async function excluirFaseBooleanaPorPedido({ saida, numeroPedido, faseCodigo }, client = pool) {
  await client.query(
    `
      DELETE FROM carradas_pedidos_fases
      WHERE fase_codigo = $3
        AND ${montarCondicaoPedidoPorSaidaOuNumero()}
    `,
    [saida, numeroPedido, faseCodigo]
  );
}

async function buscarCarradaOuFalhar(codigoCarrada) {
  const carrada = await carradasService.buscarCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }

  return carrada;
}

async function buscarDetalhePagamentoDoPedido(pedido) {
  if (!pedido?.saida) {
    return null;
  }

  try {
    return await pagamentosService.buscarPedidoComPagamentos({
      empresa: pedido.empresa ?? -1,
      saida: pedido.saida,
      pdv: pedido.pdv ?? 0
    });
  } catch (error) {
    return null;
  }
}

function montarResumoPedido(pedido, detalhePagamento = null) {
  const resumoPagamento = detalhePagamento?.resumo || {};
  const clientePagamento = detalhePagamento?.pedido?.cliente || {};

  return {
    numeroPedido: pedido?.numero || '',
    data: pedido?.data || null,
    cliente: {
      favorecido: pedido?.cliente?.favorecido ?? null,
      nome: clientePagamento.nome || pedido?.cliente?.nome || '',
      cidade: clientePagamento.cidade || pedido?.cliente?.cidade || '',
      uf: clientePagamento.uf || pedido?.cliente?.uf || '',
      telefonePrincipal: clientePagamento.telefonePrincipal || clientePagamento.telefone1 || pedido?.cliente?.telefonePrincipal || ''
    },
    valorPedido: Number(detalhePagamento?.pedido?.total ?? pedido?.total ?? 0),
    totalPago: valorFinanceiroConfirmado(resumoPagamento.totalPago),
    saldoRestante: saldoFinanceiroConfirmado(detalhePagamento),
    saldoConfirmado: saldoFinanceiroConfirmado(detalhePagamento) !== null,
    quantidadeTiposItens: Array.isArray(pedido?.itens) ? pedido.itens.length : 0,
    quantidadeItens: calcularQuantidadeItens(pedido?.itens),
    itens: Array.isArray(pedido?.itens) ? pedido.itens : []
  };
}

async function registrarNotificacao(payload) {
  const faseCodigo = limparTexto(payload?.faseCodigo).toUpperCase();
  const codigoCarrada = parseCodigoCarrada(payload?.codigoCarrada);
  const numeroPedido = normalizarNumeroPedido(payload?.numeroPedido);

  await pool.query(
    `
      INSERT INTO carradas_pedidos_fases_notificacoes (
        fase_codigo,
        codigo_carrada,
        numero_pedido,
        telefone,
        mensagem,
        status_envio,
        resposta_api
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
    `,
    [
      faseCodigo,
      codigoCarrada,
      numeroPedido,
      limparTexto(payload?.telefone) || null,
      limparTexto(payload?.mensagem),
      limparTexto(payload?.statusEnvio) || 'erro',
      payload?.respostaApi ? payload.respostaApi : null
    ]
  );
}

// Substituições são feitas SOMENTE no servidor e somente para variáveis conhecidas.
function montarVariaveisNotificacao({faseCodigo, codigoCarrada, numeroPedido, carrada, pedido, resumoPedido, extras={}}) {
  const descricao = limparTexto(carrada?.descricao);
  const descricaoPrevisao = descricao.replace(/\bcarrada\b/gi,'').replace(/\s+/g,' ').trim();
  const dataCarrada = formatarDataBR(carrada?.data);
  const previsao = [dataCarrada,descricaoPrevisao].filter(Boolean).join(' - ');
  return {
    cliente: resumoPedido?.cliente?.nome || pedido?.cliente?.nome || 'Cliente',
    pedido:numeroPedido,
    carrada:codigoCarrada,
    fase:FASES_MATRIZ.find(f=>f.codigo===faseCodigo)?.nome || faseCodigo,
    data:dataHojeFortalezaBR(),
    data_carrada:dataCarrada,
    descricao_carrada:descricao,
    previsao,
    valor_pedido:formatarMoeda(resumoPedido?.valorPedido??pedido?.total??0),
    quantidade_itens:resumoPedido?.quantidadeItens??calcularQuantidadeItens(pedido?.itens),
    volumes:pedido?.fases?.QTDE_VOLUMES?.quantidade??'',
    vendedor:pedido?.vendedor?.nome||'',
    cidade:resumoPedido?.cliente?.cidade||pedido?.cliente?.cidade||'',
    empresa:'Alumínio JR',
    data_expedicao:'',
    etiqueta_texto:'',
    detalhes_entrega:'',
    pedido_anterior:'',transportadora_anterior:'',redespacho_anterior:'',agencia_anterior:'',
    ...extras
  };
}
async function enviarAvisoFaseConfigurado({faseCodigo,codigoCarrada,numeroPedido,carrada,pedido,detalhePagamento=null,telefone=null,extras={}}) {
  const resumoPedido=montarResumoPedido(pedido,detalhePagamento);
  const context=montarVariaveisNotificacao({faseCodigo,codigoCarrada,numeroPedido,carrada,pedido,resumoPedido,extras});
  const destino=telefone===null?normalizarTelefoneLote(pedido,detalhePagamento):telefone;
  const envios=await notificacoesConfig.enviar({codigo:faseCodigo,telefone:destino,contexto:context,
    registro:async({tipo,mensagem,sucesso,resposta,telefone:tel})=>registrarNotificacao({
      faseCodigo,codigoCarrada,numeroPedido,telefone:tel,mensagem,
      statusEnvio:sucesso?'sucesso':'erro',respostaApi:{tipo,...(resposta||{})}
    })
  });
  const falha=envios.texto?.success===false?envios.texto:envios.audio?.success===false?envios.audio:null;
  return {
    notificacao:envios.texto?{success:envios.texto.success,telefone:destino,error:envios.texto.error||null}:null,
    audio:envios.audio?{success:envios.audio.success,erro:envios.audio.error||null,idMensagem:envios.audio.idMensagem||null}:null,
    falha:falha?.error||null,
    enviado:Boolean(envios.texto?.success||envios.audio?.success)
  };
}

async function buscarBooleanRowsDosPedidos(pedidos = []) {
  const indicePedidos = criarIndicePedidos(pedidos);
  const mapa = new Map();

  if (!indicePedidos.saidas.length && !indicePedidos.numeros.length) {
    return mapa;
  }

  const result = await pool.query(
    `
      SELECT codigo_carrada, numero_pedido, saida, fase_codigo, valor_boolean, created_at, updated_at
      FROM carradas_pedidos_fases
      WHERE (saida IS NOT NULL AND saida = ANY($1::bigint[]))
         OR numero_pedido = ANY($2::text[])
      ORDER BY COALESCE(updated_at, created_at) ASC, codigo_carrada ASC
    `,
    [indicePedidos.saidas, indicePedidos.numeros]
  );

  result.rows.forEach((row) => {
    const chavePedido = obterChavePedidoNoIndice(row, indicePedidos);

    if (!chavePedido) {
      return;
    }

    if (!mapa.has(chavePedido)) {
      mapa.set(chavePedido, {});
    }

    mapa.get(chavePedido)[String(row.fase_codigo).toUpperCase()] = {
      valorBoolean: Boolean(row.valor_boolean),
      codigoCarrada: row.codigo_carrada ?? null,
      numeroPedido: row.numero_pedido || '',
      saida: row.saida ?? null,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null
    };
  });

  return mapa;
}

async function buscarEtiquetasRowsDosPedidos(pedidos = []) {
  const indicePedidos = criarIndicePedidos(pedidos);
  const mapa = new Map();

  if (!indicePedidos.saidas.length && !indicePedidos.numeros.length) {
    return mapa;
  }

  const result = await pool.query(
    `
      SELECT
        p.codigo_carrada,
        p.numero_pedido,
        p.saida,
        p.etiqueta_cliente_id,
        p.texto_snapshot,
        p.confirmado_boolean,
        p.enviado_em,
        p.confirmado_em,
        p.created_at,
        p.updated_at,
        c.favorecido,
        c.apelido,
        c.texto_etiqueta,
        c.nome_impressao,
        c.telefone_impressao,
        c.cidade_impressao,
        c.uf_impressao,
        p.nome_snapshot,
        p.telefone_snapshot,
        p.cidade_snapshot,
        p.uf_snapshot,
        c.ativo
      FROM carradas_pedidos_etiquetas_volumes p
      INNER JOIN clientes_etiquetas_volumes c ON c.id = p.etiqueta_cliente_id
      WHERE (p.saida IS NOT NULL AND p.saida = ANY($1::bigint[]))
         OR p.numero_pedido = ANY($2::text[])
      ORDER BY COALESCE(p.updated_at, p.created_at) ASC, p.codigo_carrada ASC
    `,
    [indicePedidos.saidas, indicePedidos.numeros]
  );

  result.rows.forEach((row) => {
    const chavePedido = obterChavePedidoNoIndice(row, indicePedidos);

    if (!chavePedido || !linhaMaisNovaQueAtual(row, mapa.get(chavePedido))) {
      return;
    }

    mapa.set(chavePedido, {
      codigoCarrada: row.codigo_carrada,
      numeroPedido: row.numero_pedido,
      saida: row.saida,
      etiquetaClienteId: row.etiqueta_cliente_id,
      favorecido: row.favorecido,
      apelido: row.apelido,
      nomeImpressao: row.nome_snapshot || row.nome_impressao || '',
      cidadeImpressao: row.cidade_snapshot || row.cidade_impressao || '',
      ufImpressao: row.uf_snapshot || row.uf_impressao || '',
      textoSnapshot: row.texto_snapshot,
      textoEtiqueta: row.texto_etiqueta,
      ativo: row.ativo,
      confirmadoBoolean: Boolean(row.confirmado_boolean),
      enviadoEm: row.enviado_em,
      confirmadoEm: row.confirmado_em,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    });
  });

  return mapa;
}

async function buscarLocalEntregaRowsDosPedidos(pedidos = [], client = pool) {
  const indicePedidos = criarIndicePedidos(pedidos);
  const mapa = new Map();

  if (!indicePedidos.saidas.length && !indicePedidos.numeros.length) {
    return mapa;
  }

  const result = await client.query(
    `
      SELECT
        le.codigo_carrada,
        le.numero_pedido,
        le.saida,
        le.transportadora_id,
        le.redespacho_transportadora_id,
        le.agencia_recebimento_codigo,
        le.agencia_cidade,
        le.created_at,
        le.updated_at,
        t.nome AS transportadora_nome,
        t.telefone_principal AS transportadora_telefone_principal,
        t.observacao AS transportadora_observacao,
        r.nome AS redespacho_transportadora_nome,
        r.telefone_principal AS redespacho_transportadora_telefone_principal,
        a.nome AS agencia_recebimento_nome,
        a.telefone AS agencia_recebimento_telefone,
        a.cidade_id AS agencia_recebimento_cidade_id,
        ac.nome AS agencia_recebimento_cidade_nome,
        ac.estado AS agencia_recebimento_cidade_estado
      FROM carradas_pedidos_local_entrega le
      INNER JOIN transportadoras t ON t.id = le.transportadora_id
      LEFT JOIN transportadoras r ON r.id = le.redespacho_transportadora_id
      LEFT JOIN agencias_recebimento a ON a.codigo = le.agencia_recebimento_codigo
      LEFT JOIN cidades ac ON ac.id = a.cidade_id
      WHERE (le.saida IS NOT NULL AND le.saida = ANY($1::bigint[]))
         OR le.numero_pedido = ANY($2::text[])
      ORDER BY COALESCE(le.updated_at, le.created_at) ASC, le.codigo_carrada ASC
    `,
    [indicePedidos.saidas, indicePedidos.numeros]
  );

  result.rows.forEach((row) => {
    const chavePedido = obterChavePedidoNoIndice(row, indicePedidos);

    if (!chavePedido || !linhaMaisNovaQueAtual(row, mapa.get(chavePedido))) {
      return;
    }

    mapa.set(chavePedido, {
      codigoCarrada: row.codigo_carrada,
      numeroPedido: row.numero_pedido,
      saida: row.saida,
      transportadoraId: row.transportadora_id,
      transportadoraNome: row.transportadora_nome || '',
      transportadoraTelefonePrincipal: row.transportadora_telefone_principal || '',
      transportadoraObservacao: row.transportadora_observacao || '',
      redespachoTransportadoraId: row.redespacho_transportadora_id || null,
      redespachoTransportadoraNome: row.redespacho_transportadora_nome || '',
      redespachoTransportadoraTelefonePrincipal: row.redespacho_transportadora_telefone_principal || '',
      agenciaRecebimentoCodigo: row.agencia_recebimento_codigo || null,
      agenciaRecebimentoNome: row.agencia_recebimento_nome || row.agencia_cidade || '',
      agenciaRecebimentoTelefone: row.agencia_recebimento_telefone || '',
      agenciaRecebimentoCidadeId: row.agencia_recebimento_cidade_id || null,
      agenciaRecebimentoCidadeNome: row.agencia_recebimento_cidade_nome || '',
      agenciaRecebimentoCidadeUf: row.agencia_recebimento_cidade_estado || '',
      agenciaCidade: row.agencia_cidade || row.agencia_recebimento_nome || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at
    });
  });

  return mapa;
}

function montarFasesDoPedido({ pedido, booleanRows = {}, etiquetaRow = null, localEntregaRow = null, detalhePagamento = null }) {
  const faseEmProducao = Boolean(booleanRows.EM_PRODUCAO?.valorBoolean);
  const fasePedidoPronto = Boolean(booleanRows.PEDIDO_PRONTO?.valorBoolean);
  const faseQtdeVolumes = Boolean(booleanRows.QTDE_VOLUMES?.valorBoolean);
  const quantidadeVolumesBruta = Number(pedido?.qtdeVolume ?? pedido?.volumes ?? 0);
  const quantidadeVolumes = Number.isFinite(quantidadeVolumesBruta) && quantidadeVolumesBruta >= 0
    ? Math.trunc(quantidadeVolumesBruta)
    : 0;
  const qtdeVolumesCalculada = Boolean(booleanRows.QTDE_VOLUMES) || quantidadeVolumes > 0;
  const faseVideoFeito = Boolean(booleanRows.VIDEO_FEITO?.valorBoolean);
  const faseQuerNotaFiscal = Boolean(booleanRows.QUER_NOTA_FISCAL?.valorBoolean);
  const faseLocalEntregaSilencioso = Boolean(booleanRows.LOCAL_ENTREGA?.valorBoolean);
  const faseLigacaoPosVenda = Boolean(booleanRows.LIGACAO_POS_VENDA?.valorBoolean);
  const etiquetaSilenciosa = Boolean(booleanRows.ETIQUETA_VOLUMES?.valorBoolean);
  const etiquetaConfirmada = Boolean(etiquetaRow?.confirmadoBoolean) || etiquetaSilenciosa;
  const localEntregaDefinido = Boolean(localEntregaRow?.transportadoraId) || faseLocalEntregaSilencioso;
  const pagamentoQuitadoAutomatico = calcularPagamentoQuitado(detalhePagamento);
  const pagamentoMarcadoManual = Boolean(booleanRows.PAGAMENTO_QUITADO?.valorBoolean);
  const pagamentoQuitado = pagamentoQuitadoAutomatico || pagamentoMarcadoManual;
  const dataExpedicao = limparTexto(pedido?.dataExpedicao);

  return {
    EM_PRODUCAO: {
      codigo: 'EM_PRODUCAO',
      concluido: faseEmProducao,
      tipo: 'boolean',
      updatedAt: booleanRows.EM_PRODUCAO?.updatedAt || null
    },
    PEDIDO_PRONTO: {
      codigo: 'PEDIDO_PRONTO',
      concluido: fasePedidoPronto,
      tipo: 'boolean',
      updatedAt: booleanRows.PEDIDO_PRONTO?.updatedAt || null
    },
    QTDE_VOLUMES: {
      codigo: 'QTDE_VOLUMES',
      concluido: faseQtdeVolumes,
      tipo: 'volumes',
      quantidade: quantidadeVolumes,
      calculadoAutomaticamente: !faseQtdeVolumes && qtdeVolumesCalculada,
      updatedAt: booleanRows.QTDE_VOLUMES?.updatedAt || null
    },
    ETIQUETA_VOLUMES: {
      codigo: 'ETIQUETA_VOLUMES',
      concluido: etiquetaConfirmada,
      confirmadoPeloCliente: Boolean(etiquetaRow?.confirmadoBoolean),
      tipo: 'especial',
      etiquetaClienteId: etiquetaRow?.etiquetaClienteId || null,
      apelido: etiquetaRow?.apelido || '',
      nomeImpressao: etiquetaRow?.nomeImpressao || '',
      cidadeImpressao: etiquetaRow?.cidadeImpressao || '',
      ufImpressao: etiquetaRow?.ufImpressao || '',
      textoSnapshot: etiquetaRow?.textoSnapshot || '',
      enviadoEm: etiquetaRow?.enviadoEm || null,
      confirmadoEm: etiquetaRow?.confirmadoEm || (etiquetaSilenciosa ? booleanRows.ETIQUETA_VOLUMES?.updatedAt || null : null)
    },
    VIDEO_FEITO: {
      codigo: 'VIDEO_FEITO',
      concluido: faseVideoFeito,
      tipo: 'boolean',
      updatedAt: booleanRows.VIDEO_FEITO?.updatedAt || null
    },
    QUER_NOTA_FISCAL: {
      codigo: 'QUER_NOTA_FISCAL',
      concluido: faseQuerNotaFiscal,
      tipo: 'boolean',
      updatedAt: booleanRows.QUER_NOTA_FISCAL?.updatedAt || null
    },
    LOCAL_ENTREGA: {
      codigo: 'LOCAL_ENTREGA',
      concluido: localEntregaDefinido,
      tipo: 'especial',
      transportadoraId: localEntregaRow?.transportadoraId || null,
      transportadoraNome: localEntregaRow?.transportadoraNome || '',
      transportadoraTelefonePrincipal: localEntregaRow?.transportadoraTelefonePrincipal || '',
      transportadoraObservacao: localEntregaRow?.transportadoraObservacao || '',
      redespachoTransportadoraId: localEntregaRow?.redespachoTransportadoraId || null,
      redespachoTransportadoraNome: localEntregaRow?.redespachoTransportadoraNome || '',
      redespachoTransportadoraTelefonePrincipal: localEntregaRow?.redespachoTransportadoraTelefonePrincipal || '',
      agenciaRecebimentoCodigo: localEntregaRow?.agenciaRecebimentoCodigo || null,
      agenciaRecebimentoNome: localEntregaRow?.agenciaRecebimentoNome || localEntregaRow?.agenciaCidade || '',
      agenciaRecebimentoTelefone: localEntregaRow?.agenciaRecebimentoTelefone || '',
      agenciaRecebimentoCidadeId: localEntregaRow?.agenciaRecebimentoCidadeId || null,
      agenciaRecebimentoCidadeNome: localEntregaRow?.agenciaRecebimentoCidadeNome || '',
      agenciaRecebimentoCidadeUf: localEntregaRow?.agenciaRecebimentoCidadeUf || '',
      agenciaCidade: localEntregaRow?.agenciaCidade || localEntregaRow?.agenciaRecebimentoNome || '',
      marcadoSilencioso: faseLocalEntregaSilencioso,
      updatedAt: localEntregaRow?.updatedAt || booleanRows.LOCAL_ENTREGA?.updatedAt || null
    },
    PAGAMENTO_QUITADO: {
      codigo: 'PAGAMENTO_QUITADO',
      concluido: pagamentoQuitado,
      tipo: 'automatico',
      marcadoManual: pagamentoMarcadoManual,
      automaticoQuitado: pagamentoQuitadoAutomatico,
      updatedAt: booleanRows.PAGAMENTO_QUITADO?.updatedAt || null,
      totalPago: valorFinanceiroConfirmado(detalhePagamento?.resumo?.totalPago),
      saldoRestante: saldoFinanceiroConfirmado(detalhePagamento),
      saldoConfirmado: saldoFinanceiroConfirmado(detalhePagamento) !== null,
      saldoRestanteReal: saldoFinanceiroConfirmado(detalhePagamento) === null ? null
        : valorFinanceiroConfirmado(detalhePagamento?.resumo?.saldoRestanteReal ?? detalhePagamento?.resumo?.saldoRestante),
      baixadoParaCredito: saldoFinanceiroConfirmado(detalhePagamento) !== null && Boolean(detalhePagamento?.resumo?.baixadoParaCredito),
      valorBaixadoParaCredito: valorFinanceiroConfirmado(detalhePagamento?.resumo?.valorBaixadoParaCredito),
      statusFinanceiroLabel: detalhePagamento?.resumo?.statusFinanceiroLabel || ''
    },
    DATA_EXPEDICAO: {
      codigo: 'DATA_EXPEDICAO',
      concluido: Boolean(dataExpedicao),
      tipo: 'expedicao',
      dataExpedicao
    },
    LIGACAO_POS_VENDA: {
      codigo: 'LIGACAO_POS_VENDA',
      concluido: faseLigacaoPosVenda,
      tipo: 'boolean',
      updatedAt: booleanRows.LIGACAO_POS_VENDA?.updatedAt || null
    }
  };
}

// A tela de detalhe já tem os itens. Consultar fases e saldos em lote,
// sem carregar etiquetas, volumes, prestações ou recalcular a matriz completa.
async function buscarIndicadoresDetalhe(codigoCarradaParam) {
  const codigo = parseCodigoCarrada(codigoCarradaParam);
  const referencias = await require('../postgres-leitura/carradas.service').listarReferenciasDaCarrada(codigo);
  if (!referencias.length) return { pedidos: [] };

  const pedidos = referencias.map(p => ({ ...p, numero: p.numeroCarrada }));
  const financeiro = require('../postgres-leitura/pagamentos.service');
  const creditos = require('../clientes-creditos/clientes-creditos.service');
  const [booleanos, saldos] = await Promise.all([
    buscarBooleanRowsDosPedidos(pedidos),
    financeiro.enriquecerPedidosComResumo(referencias).then(lista => creditos.aplicarBaixasEmPedidos(lista))
  ]);

  return {
    pedidos: pedidos.map((pedido, indice) => {
      const { numero, empresa, saida, pdv } = pedido;
      const resumo = saldos[indice];
      if (!Number.isFinite(resumo?.saldoRestante) || resumo.saida !== saida ||
          resumo.empresa !== empresa || resumo.pdv !== pdv) {
        throw criarErro('Não foi possível confirmar o saldo dos pedidos.', 503);
      }
      const fases = montarFasesDoPedido({
        pedido,
        booleanRows: booleanos.get(criarChavePedido(pedido)) || {},
        detalhePagamento: { resumo }
      });
      return { numero, empresa, saida, pdv, fases: {
        PEDIDO_PRONTO: { concluido: fases.PEDIDO_PRONTO.concluido },
        DATA_EXPEDICAO: { dataExpedicao: fases.DATA_EXPEDICAO.dataExpedicao },
        PAGAMENTO_QUITADO: {
          concluido: fases.PAGAMENTO_QUITADO.concluido,
          saldoRestante: fases.PAGAMENTO_QUITADO.saldoRestante
        }
      } };
    })
  };
}

// A matriz só precisa dos totais financeiros e do cliente já presente no
// cabeçalho. Reutiliza a leitura indexada do detalhe: não carrega prestações,
// distribuições e histórico de pagamentos para cada linha.
function chaveFinanceiraMatriz(pedido, numero = pedido?.numero) {
  const empresa = pedido?.empresa;
  const saida = pedido?.saida;
  const pdv = pedido?.pdv;
  if (![empresa, saida, pdv].every(Number.isInteger) || saida <= 0 || !limparTexto(numero)) return null;
  return JSON.stringify([empresa, saida, pdv, limparTexto(numero)]);
}

async function buscarPagamentosMatriz(referencias, pedidos) {
  if (!pedidos.length) return new Map();

  const financeiro = require('../postgres-leitura/pagamentos.service');
  const creditos = require('../clientes-creditos/clientes-creditos.service');
  if (!Array.isArray(referencias)) throw criarErro('Referências financeiras indisponíveis. Atualize a tela.', 503);
  const saldos = await creditos.aplicarBaixasEmPedidos(await financeiro.enriquecerPedidosComResumo(referencias));
  const porChave = new Map();

  // Nunca associar por posição entre a carrada e o financeiro, nem apenas
  // pelo número comercial. Preservar inclusive os zeros do vínculo histórico.
  if (referencias.length !== saldos.length || referencias.length !== pedidos.length) {
    throw criarErro('Não foi possível confirmar os saldos da carrada. Atualize a tela.', 503);
  }
  for (let i = 0; i < referencias.length; i++) {
    const ref = referencias[i];
    const saldo = saldos[i];
    const chave = chaveFinanceiraMatriz(ref, ref.numeroCarrada);
    if (!chave || !saldo || chave !== chaveFinanceiraMatriz(saldo, saldo.numeroCarrada) ||
        !Number.isFinite(saldo.totalPago) || !Number.isFinite(saldo.saldoRestante) ||
        !Number.isFinite(saldo.totalVenda) || saldo.total !== ref.total || saldo.numero !== ref.numero ||
        saldo.chavePedidoV2 !== ref.chavePedidoV2) {
      throw criarErro('Não foi possível confirmar os saldos da carrada. Atualize a tela.', 503);
    }
    // Um vínculo repetido com a mesma identidade mantém o mesmo saldo; uma
    // divergência não pode ser resolvida escolhendo arbitrariamente uma linha.
    const anterior = porChave.get(chave);
    if (anterior && JSON.stringify(anterior) !== JSON.stringify(saldo)) {
      throw criarErro('Referências financeiras divergentes na carrada. Atualize a tela.', 503);
    }
    porChave.set(chave, saldo);
  }

  const resultado = new Map();
  for (const pedido of pedidos) {
    const resumo = porChave.get(chaveFinanceiraMatriz(pedido));
    if (!resumo || resumo.total !== Number(pedido.total)) {
      throw criarErro('Não foi possível confirmar os saldos da carrada. Atualize a tela.', 503);
    }
    resultado.set(chaveFinanceiraMatriz(pedido), { pedido: { total: resumo.total, cliente: pedido.cliente }, resumo });
  }
  return resultado;
}

async function buscarMatriz(codigoCarradaParam) {
  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const reader = require('../postgres-leitura/carradas.service');
  const inicio = Date.now();
  const tempos = {};
  async function medir(nome, fn) {
    const t = Date.now();
    try { return await fn(); }
    finally { tempos[nome] = Date.now() - t; }
  }
  const [, carradaBase] = await Promise.all([
    medir('estrutura', () => garantirTabelasModulo()),
    medir('pedidosItens', () => reader.buscarDetalheCarrada(codigoCarrada, undefined, { comReferenciasFinanceiras: true }))
  ]);

  if (!carradaBase) {
    throw criarErro('Carrada não encontrada.', 404);
  }
  const pedidosBase = Array.isArray(carradaBase.pedidos) ? carradaBase.pedidos : [];
  const volumesHabilitados = ['PEDIDOS_V2_PROJECAO','PEDIDOS_V2_ESCRITA','CARRADAS_V2_ESCRITA'].every(k=>process.env[k]==='1');

  // As consultas independentes não precisam esperar umas pelas outras.
  // A fase PEDIDO_PRONTO e o status final já serão calculados aqui, evitando
  // o enriquecimento redundante de resumo de produção/bloqueio de vendas.
  const [booleanRowsMap, etiquetasMap, localEntregaMap, versoesVolumes, pagamentoMap, carradasComNomes] = await Promise.all([
    medir('fases', () => buscarBooleanRowsDosPedidos(pedidosBase)),
    medir('etiquetas', () => buscarEtiquetasRowsDosPedidos(pedidosBase)),
    medir('entregas', () => buscarLocalEntregaRowsDosPedidos(pedidosBase)),
    volumesHabilitados ? medir('volumes', () => require('./volumes-v2.service').buscarVersoesDaCarrada(pool,codigoCarrada)) : [],
    medir('financeiro', () => buscarPagamentosMatriz(carradaBase.referenciasFinanceiras, pedidosBase)),
    medir('nomes', () => require('../produtos-nomes-resumo.service').aplicarNomesPostgresEmCarradas([carradaBase]))
  ]);
  const carrada = carradasComNomes[0];
  const pedidos = Array.isArray(carrada.pedidos) ? carrada.pedidos : [];

  const contagemNumeros = new Map();
  const versoesPorNumero = new Map();
  for (const pedido of pedidos) {
    const numero = String(pedido.numero);
    contagemNumeros.set(numero, (contagemNumeros.get(numero) || 0) + 1);
  }
  for (const versao of versoesVolumes) {
    const lista = versoesPorNumero.get(versao.numero) || [];
    lista.push(versao);
    versoesPorNumero.set(versao.numero, lista);
  }

  // Soma os saldos individuais já calculados pelo módulo de pagamentos.
  // Não compensa pedidos em aberto com pagamentos excedentes de outros pedidos.
  // Se uma consulta falhar, não apresenta um total incompleto como se fosse definitivo.
  let saldoReceberCentavos = 0;
  let saldosIndisponiveis = 0;
  pedidos.forEach((pedido) => {
    const saldo = saldoFinanceiroConfirmado(pagamentoMap.get(chaveFinanceiraMatriz(pedido)));
    if (saldo === null) {
      saldosIndisponiveis += 1;
      return;
    }
    saldoReceberCentavos += Math.max(0, Math.round(Number(saldo) * 100));
  });

  const linhas = pedidos.map((pedido) => {
    const numeroPedido = String(pedido.numero);
    const chavePedido = criarChavePedido({ saida: pedido.saida, numero: numeroPedido });
    const detalhePagamento = pagamentoMap.get(chaveFinanceiraMatriz(pedido)) || null;
    const resumoPedido = montarResumoPedido(pedido, detalhePagamento);
    const fases = montarFasesDoPedido({
      pedido,
      booleanRows: booleanRowsMap.get(chavePedido) || {},
      etiquetaRow: etiquetasMap.get(chavePedido) || null,
      localEntregaRow: localEntregaMap.get(chavePedido) || null,
      detalhePagamento
    });

    return {
      numero: numeroPedido,
      // O vínculo da carrada pode ter uma numeração histórica diferente.
      numeroPagamento: limparTexto(detalhePagamento?.resumo?.numero),
      expedicaoIdentidade: (() => {
        const rows=(versoesPorNumero.get(numeroPedido) || []).filter(v=>v.codigo===pedido.codigo && v.numero===numeroPedido &&
          v.saida===pedido.saida && v.empresa===pedido.empresa && v.pdv===pedido.pdv &&
          [v.saida,v.empresa,v.pdv].every(Number.isInteger) && typeof v.versao==='string' && v.versao &&
          limparTexto(v.data_expedicao)===limparTexto(pedido.dataExpedicao));
        if(rows.length!==1 || contagemNumeros.get(numeroPedido)!==1)return null;
        const {saida,empresa,pdv,versao,data_expedicao}=rows[0];
        return {saida,empresa,pdv,versao,dataAnterior:limparTexto(data_expedicao)};
      })(),
      volumesIdentidade: (() => {
        const rows=(versoesPorNumero.get(numeroPedido) || []).filter(v=>v.codigo===pedido.codigo && v.numero===numeroPedido &&
          v.saida===pedido.saida && v.empresa===pedido.empresa && v.pdv===pedido.pdv &&
          Number(v.qtde_volume??0)===Number(pedido.qtdeVolume??pedido.volumes??0) &&
          (v.fases===0 || (v.fases===1 && typeof v.fase==='boolean')) && Boolean(v.fase)===Boolean(fases.QTDE_VOLUMES.concluido) &&
          [v.saida,v.empresa,v.pdv].every(Number.isInteger) && typeof v.versao==='string' && v.versao);
        if(rows.length!==1 || contagemNumeros.get(numeroPedido)!==1)return null;
        const {saida,empresa,pdv,versao}=rows[0];
        return {saida,empresa,pdv,versao};
      })(),
      saida: pedido.saida ?? null,
      empresa: pedido.empresa ?? -1,
      pdv: pedido.pdv ?? 0,
      data: pedido.data || null,
      total: Number(pedido.total ?? 0),
      vendedor: { nome: limparTexto(pedido?.vendedor?.nome) },
      quantidadeItens: resumoPedido.quantidadeItens,
      observacaoPedido: limparTexto(pedido?.observacaoPedido),
      cliente: {
        favorecido: pedido?.cliente?.favorecido ?? null,
        nome: pedido?.cliente?.nome || '',
        cidade: pedido?.cliente?.cidade || '',
        uf: pedido?.cliente?.uf || '',
        telefonePrincipal: resumoPedido?.cliente?.telefonePrincipal || pedido?.cliente?.telefonePrincipal || ''
      },
      resumoPedido,
      fases
    };
  }).sort((a, b) => {
    const nomeA = limparTexto(a?.cliente?.nome);
    const nomeB = limparTexto(b?.cliente?.nome);

    if (!nomeA && !nomeB) {
      return String(a?.numero || '').localeCompare(String(b?.numero || ''), 'pt-BR', { numeric: true });
    }
    if (!nomeA) return 1;
    if (!nomeB) return -1;

    const comparacaoNome = nomeA.localeCompare(nomeB, 'pt-BR', { sensitivity: 'base' });
    if (comparacaoNome !== 0) return comparacaoNome;

    return String(a?.numero || '').localeCompare(String(b?.numero || ''), 'pt-BR', { numeric: true });
  });

  const totaisFases = FASES_MATRIZ.reduce((acc, fase) => {
    acc[fase.codigo] = {
      codigo: fase.codigo,
      nome: fase.nome,
      concluidos: linhas.filter((linha) => Boolean(linha?.fases?.[fase.codigo]?.concluido)).length,
      total: linhas.length
    };
    return acc;
  }, {});

  const fasesSemLigacao = FASES_MATRIZ.filter((fase) => fase.codigo !== 'LIGACAO_POS_VENDA');
  const semicompleta = linhas.length > 0 && linhas.every((linha) => (
    fasesSemLigacao.every((fase) => Boolean(linha?.fases?.[fase.codigo]?.concluido))
  ));
  const concluida = semicompleta && linhas.every((linha) => Boolean(linha?.fases?.LIGACAO_POS_VENDA?.concluido));
  const statusLinha = concluida ? 'completa' : (semicompleta ? 'semicompleta' : 'incompleta');

  await medir('status', () => carradasStatusResumoService.salvarStatusLinha(codigoCarrada, statusLinha));
  const totalMs = Date.now() - inicio;
  if (totalMs >= 500) {
    console.info('[carradas-progresso-matriz]', JSON.stringify({ codigo: codigoCarrada, pedidos: linhas.length, totalMs, ...tempos }));
  }

  return {
    carrada: {
      codigo: carrada.codigo,
      data: carrada.data || null,
      descricao: carrada.descricao || '',
      totalPedidos: linhas.length,
      totalItens: linhas.reduce((acc, linha) => acc + Number(linha?.resumoPedido?.quantidadeItens || 0), 0),
      totalValorPedidos: linhas.reduce((acc, linha) => acc + Number(linha?.total || 0), 0),
      totalSaldoReceber: saldosIndisponiveis ? null : saldoReceberCentavos / 100,
      saldosIndisponiveis
    },
    fases: FASES_MATRIZ,
    pedidos: linhas,
    totaisFases
  };
}


function calcularResumoConclusaoDaMatriz(matriz) {
  const pedidos = Array.isArray(matriz?.pedidos) ? matriz.pedidos : [];
  const fases = Array.isArray(matriz?.fases) ? matriz.fases : [];

  const totalCelulas = pedidos.length * fases.length;

  if (!totalCelulas) {
    return {
      totalPedidos: pedidos.length,
      totalFases: fases.length,
      totalCelulas,
      celulasConcluidas: 0,
      percentualConclusao: 0,
      concluida: false
    };
  }

  const celulasConcluidas = pedidos.reduce((acc, pedido) => {
    return acc + fases.reduce((subtotal, fase) => {
      return subtotal + (pedido?.fases?.[fase.codigo]?.concluido ? 1 : 0);
    }, 0);
  }, 0);

  const percentualConclusao = Number(((celulasConcluidas / totalCelulas) * 100).toFixed(2));

  return {
    totalPedidos: pedidos.length,
    totalFases: fases.length,
    totalCelulas,
    celulasConcluidas,
    percentualConclusao,
    concluida: celulasConcluidas === totalCelulas
  };
}

const FASES_BOOLEANAS_CODIGOS = Object.keys(FASES_BOOLEANAS);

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


async function buscarResumoBooleanosConcluidosDosPedidos(pedidos = []) {
  const indicePedidos = criarIndicePedidos(pedidos);
  const mapa = new Map();

  if (!indicePedidos.saidas.length && !indicePedidos.numeros.length) {
    return mapa;
  }

  const result = await pool.query(
    `
      SELECT numero_pedido, saida, fase_codigo, valor_boolean, created_at, updated_at
      FROM carradas_pedidos_fases
      WHERE fase_codigo = ANY($3::text[])
        AND ((saida IS NOT NULL AND saida = ANY($1::bigint[])) OR numero_pedido = ANY($2::text[]))
      ORDER BY COALESCE(updated_at, created_at) ASC
    `,
    [indicePedidos.saidas, indicePedidos.numeros, FASES_BOOLEANAS_CODIGOS]
  );

  result.rows.forEach((row) => {
    const chavePedido = obterChavePedidoNoIndice(row, indicePedidos);
    const faseCodigo = String(row.fase_codigo || '').toUpperCase();

    if (!chavePedido || !faseCodigo) {
      return;
    }

    if (!mapa.has(chavePedido)) {
      mapa.set(chavePedido, new Map());
    }

    mapa.get(chavePedido).set(faseCodigo, Boolean(row.valor_boolean));
  });

  const resultado = new Map();

  mapa.forEach((fasesMap, chavePedido) => {
    const concluidas = new Set();

    fasesMap.forEach((valorBoolean, faseCodigo) => {
      if (valorBoolean) {
        concluidas.add(faseCodigo);
      }
    });

    resultado.set(chavePedido, concluidas);
  });

  return resultado;
}

async function buscarResumoEtiquetasConfirmadasDosPedidos(pedidos = []) {
  const indicePedidos = criarIndicePedidos(pedidos);
  const mapa = new Map();

  if (!indicePedidos.saidas.length && !indicePedidos.numeros.length) {
    return new Set();
  }

  const [etiquetasResult, silenciosoResult] = await Promise.all([
    pool.query(
      `
        SELECT numero_pedido, saida, confirmado_boolean, created_at, updated_at
        FROM carradas_pedidos_etiquetas_volumes
        WHERE (saida IS NOT NULL AND saida = ANY($1::bigint[]))
           OR numero_pedido = ANY($2::text[])
        ORDER BY COALESCE(updated_at, created_at) ASC
      `,
      [indicePedidos.saidas, indicePedidos.numeros]
    ),
    pool.query(
      `
        SELECT numero_pedido, saida, valor_boolean AS confirmado_boolean, created_at, updated_at
        FROM carradas_pedidos_fases
        WHERE fase_codigo = 'ETIQUETA_VOLUMES'
          AND ((saida IS NOT NULL AND saida = ANY($1::bigint[])) OR numero_pedido = ANY($2::text[]))
        ORDER BY COALESCE(updated_at, created_at) ASC
      `,
      [indicePedidos.saidas, indicePedidos.numeros]
    )
  ]);

  [...etiquetasResult.rows, ...silenciosoResult.rows].forEach((row) => {
    const chavePedido = obterChavePedidoNoIndice(row, indicePedidos);

    if (!chavePedido || !linhaMaisNovaQueAtual(row, mapa.get(chavePedido))) {
      return;
    }

    mapa.set(chavePedido, row);
  });

  return new Set(
    [...mapa.entries()]
      .filter(([, row]) => Boolean(row.confirmado_boolean))
      .map(([chavePedido]) => chavePedido)
  );
}

async function buscarResumoLocalEntregaDosPedidos(pedidos = []) {
  const indicePedidos = criarIndicePedidos(pedidos);
  const mapa = new Map();

  if (!indicePedidos.saidas.length && !indicePedidos.numeros.length) {
    return new Set();
  }

  const [localEntregaResult, silenciosoResult] = await Promise.all([
    pool.query(
      `
        SELECT numero_pedido, saida, TRUE AS concluido, created_at, updated_at
        FROM carradas_pedidos_local_entrega
        WHERE transportadora_id IS NOT NULL
          AND ((saida IS NOT NULL AND saida = ANY($1::bigint[])) OR numero_pedido = ANY($2::text[]))
        ORDER BY COALESCE(updated_at, created_at) ASC
      `,
      [indicePedidos.saidas, indicePedidos.numeros]
    ),
    pool.query(
      `
        SELECT numero_pedido, saida, valor_boolean AS concluido, created_at, updated_at
        FROM carradas_pedidos_fases
        WHERE fase_codigo = 'LOCAL_ENTREGA'
          AND ((saida IS NOT NULL AND saida = ANY($1::bigint[])) OR numero_pedido = ANY($2::text[]))
        ORDER BY COALESCE(updated_at, created_at) ASC
      `,
      [indicePedidos.saidas, indicePedidos.numeros]
    )
  ]);

  [...localEntregaResult.rows, ...silenciosoResult.rows].forEach((row) => {
    const chavePedido = obterChavePedidoNoIndice(row, indicePedidos);

    if (!chavePedido || !linhaMaisNovaQueAtual(row, mapa.get(chavePedido))) {
      return;
    }

    mapa.set(chavePedido, row);
  });

  return new Set(
    [...mapa.entries()]
      .filter(([, row]) => Boolean(row.concluido))
      .map(([chavePedido]) => chavePedido)
  );
}

async function calcularResumoRapidoCarrada(codigoCarrada) {
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }
  const pedidos = Array.isArray(carrada?.pedidos) ? carrada.pedidos : [];
  const totalPedidos = pedidos.length;
  const totalFases = FASES_MATRIZ.length;
  const totalCelulas = totalPedidos * totalFases;

  if (!totalPedidos) {
    return {
      codigoCarrada,
      concluida: false,
      semicompleta: false,
      statusLinha: 'incompleta',
      percentualConclusao: 0,
      totalPedidos,
      totalFases,
      totalCelulas,
      celulasConcluidas: 0
    };
  }

  const [booleanMap, etiquetasSet, localEntregaSet] = await Promise.all([
    buscarResumoBooleanosConcluidosDosPedidos(pedidos),
    buscarResumoEtiquetasConfirmadasDosPedidos(pedidos),
    buscarResumoLocalEntregaDosPedidos(pedidos)
  ]);

  const resumosPedidos = await mapearComConcorrencia(pedidos, 6, async (pedido) => {
    const numeroPedido = String(pedido?.numero || '');
    const chavePedido = criarChavePedido({ saida: pedido?.saida, numero: numeroPedido });
    const booleanSet = booleanMap.get(chavePedido) || new Set();
    const emProducao = booleanSet.has('EM_PRODUCAO');
    const pedidoPronto = booleanSet.has('PEDIDO_PRONTO');
    const qtdeVolumesConfirmada = booleanSet.has('QTDE_VOLUMES');
    const videoFeito = booleanSet.has('VIDEO_FEITO');
    const querNotaFiscal = booleanSet.has('QUER_NOTA_FISCAL');
    const ligacaoPosVenda = booleanSet.has('LIGACAO_POS_VENDA');
    const etiquetaConcluida = etiquetasSet.has(chavePedido);
    const localEntregaConcluido = localEntregaSet.has(chavePedido) || booleanSet.has('LOCAL_ENTREGA');
    const detalhePagamento = await buscarDetalhePagamentoDoPedido(pedido);
    const pagamentoQuitado = booleanSet.has('PAGAMENTO_QUITADO') || calcularPagamentoQuitado(detalhePagamento);
    const dataExpedicaoConcluida = Boolean(limparTexto(pedido?.dataExpedicao));

    const fasesSemLigacao = [
      emProducao,
      pedidoPronto,
      qtdeVolumesConfirmada,
      etiquetaConcluida,
      videoFeito,
      querNotaFiscal,
      localEntregaConcluido,
      pagamentoQuitado,
      dataExpedicaoConcluida
    ];
    const concluidasSemLigacao = fasesSemLigacao.filter(Boolean).length;
    const semLigacaoConcluido = fasesSemLigacao.every(Boolean);

    return {
      semLigacaoConcluido,
      completo: semLigacaoConcluido && ligacaoPosVenda,
      totalConcluido: concluidasSemLigacao + (ligacaoPosVenda ? 1 : 0)
    };
  });

  const celulasConcluidas = resumosPedidos.reduce((total, item) => total + item.totalConcluido, 0);
  const semicompleta = resumosPedidos.every((item) => item.semLigacaoConcluido);
  const concluida = resumosPedidos.every((item) => item.completo);
  const statusLinha = concluida ? 'completa' : (semicompleta ? 'semicompleta' : 'incompleta');

  return {
    codigoCarrada,
    concluida,
    semicompleta,
    statusLinha,
    percentualConclusao: Number(((celulasConcluidas / totalCelulas) * 100).toFixed(2)),
    totalPedidos,
    totalFases,
    totalCelulas,
    celulasConcluidas
  };
}

async function buscarResumoListaCarradas(codigosParam) {
  return carradasStatusResumoService.listarResumoListaCarradasPersistido(codigosParam);
}

async function salvarMarcacaoSilenciosaEspecial({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, faseCodigo: faseCodigoParam, valor }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const faseCodigo = limparTexto(faseCodigoParam).toUpperCase();
  const valorBoolean = normalizarBoolean(valor);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }
  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);

  return sincronizarFaseBooleanaPorPedido({
    codigoCarrada,
    numeroPedido,
    saida: identificadores.saida,
    faseCodigo,
    valorBoolean
  });
}

// A tela envia a versão lida e a identidade técnica completa. Nunca resolve
// escrita pelo número comercial isolado nem cai na ponte antiga.
async function gravarVolumesV2({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, identidade, quantidade, automatico }) {
  const escritor=require('../carradas/carradas-escrita.service');
  if (!escritor.habilitada()) throw criarErro('Escrita V2 de volumes ainda não liberada. Nenhuma alteração realizada.',409);
  const codigoCarrada=parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido=normalizarNumeroPedido(numeroPedidoParam);
  if (!identidade || ![identidade.saida,identidade.empresa,identidade.pdv].every(Number.isInteger) ||
      typeof identidade.versao!=='string' || !identidade.versao) throw criarErro('Atualize a tela para obter a identidade e versão do pedido.',409);
  if (!automatico) quantidade=normalizarQuantidadeVolumes(quantidade);
  await garantirTabelasModulo();
  const carrada=await carradasService.buscarResumoCarrada(codigoCarrada);
  if(!carrada) throw criarErro('Carrada não encontrada.',404);
  const candidatos=(carrada.pedidos||[]).filter(p=>String(p.numero)===numeroPedido);
  if(candidatos.length!==1) throw criarErro('Pedido inexistente ou ambíguo na carrada.',409);
  const pedido=candidatos[0];
  if(pedido.saida!==identidade.saida || pedido.empresa!==identidade.empresa || pedido.pdv!==identidade.pdv)
    throw criarErro('Identidade do pedido divergente. Atualize a tela.',409);
  const salvo=await escritor.salvarVolumes({
    codigoCarrada,numeroPedido,saida:identidade.saida,empresa:identidade.empresa,pdv:identidade.pdv,
    versao:identidade.versao,quantidade,automatico,concluido:!automatico
  });

  // Só o primeiro commit que conclui a fase pode disparar o aviso. Falha
  // posterior não deve induzir o operador a repetir a gravação já confirmada.
  let aviso=null;
  if(salvo.confirmacaoNova) {
    try {
      const detalhePagamento=await buscarDetalhePagamentoDoPedido(pedido);
      aviso=await enviarAvisoFaseConfigurado({faseCodigo:'QTDE_VOLUMES',codigoCarrada,numeroPedido,carrada,pedido,detalhePagamento,extras:{volumes:salvo.quantidade}});
    } catch(error) {
      aviso={notificacao:{success:false,error:'Volumes gravados; aviso não confirmado. Confira o histórico antes de reenviar.'}};
    }
  }
  try { await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada); }
  catch(error) { console.error('[volumes-v2] Falha no resumo após gravação:',error.code||'ERRO'); }
  return {numeroPedido,quantidade:salvo.quantidade,concluido:salvo.concluido,calculadoAutomaticamente:automatico,
    versao:salvo.versao,itens:salvo.itens||[],etiquetaPrecisaReimpressao:salvo.etiquetaPrecisaReimpressao===true,notificacao:aviso?.notificacao||null,audio:aviso?.audio||null};
}

async function calcularQuantidadeVolumesPedido(params) {
  return gravarVolumesV2({...params,automatico:true});
}
async function salvarQuantidadeVolumesManual(params) {
  return gravarVolumesV2({...params,automatico:false});
}

// Consulta da identidade também usada pela prévia do assistente. Não grava.
async function buscarIdentidadeExpedicao({codigoCarrada,numeroPedido,saida}) {
  const rows=await require('./volumes-v2.service').buscarVersoesDaCarrada(pool,parseCodigoCarrada(codigoCarrada));
  const encontrados=rows.filter(v=>v.numero===normalizarNumeroPedido(numeroPedido));
  if(encontrados.length!==1 || encontrados[0].saida!==saida)throw criarErro('Identidade de expedição ausente ou ambígua.',409);
  const r=encontrados[0];
  if(![r.saida,r.empresa,r.pdv].every(Number.isInteger)||typeof r.versao!=='string'||!r.versao)
    throw criarErro('Identidade de expedição incompleta.',409);
  return {saida:r.saida,empresa:r.empresa,pdv:r.pdv,versao:r.versao,dataAnterior:limparTexto(r.data_expedicao)};
}
async function salvarDataExpedicao({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, dataExpedicao: dataExpedicaoParam, silencioso = false, identidade }) {
  const escritor=require('../carradas/carradas-escrita.service');
  if(!escritor.habilitada()) throw criarErro('Escrita V2 de expedição ainda não liberada. Nenhuma alteração realizada.',409);
  if(typeof dataExpedicaoParam!=='string')throw criarErro('Informe a data ou vazio para retirar a data.',400);
  const codigoCarrada=parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido=normalizarNumeroPedido(numeroPedidoParam);
  const dataExpedicao=normalizarDataExpedicao(dataExpedicaoParam);
  if(!identidade || ![identidade.saida,identidade.empresa,identidade.pdv].every(Number.isInteger) ||
    typeof identidade.versao!=='string'||!identidade.versao||typeof identidade.dataAnterior!=='string')
    throw criarErro('Atualize a tela para confirmar identidade, versão e data anterior.',409);
  await garantirTabelasModulo();
  const carrada=await carradasService.buscarResumoCarrada(codigoCarrada);
  if(!carrada)throw criarErro('Carrada não encontrada.',404);
  const candidatos=(carrada.pedidos||[]).filter(p=>String(p.numero)===numeroPedido);
  if(candidatos.length!==1)throw criarErro('Pedido inexistente ou ambíguo na carrada.',409);
  const pedido=candidatos[0];
  if(pedido.saida!==identidade.saida||pedido.empresa!==identidade.empresa||pedido.pdv!==identidade.pdv||
    limparTexto(pedido.dataExpedicao)!==identidade.dataAnterior)
    throw criarErro('Identidade ou data anterior divergente. Atualize a tela.',409);
  const salvo=await escritor.salvarExpedicao({codigoCarrada,numeroPedido,saida:identidade.saida,empresa:identidade.empresa,
    pdv:identidade.pdv,versao:identidade.versao,dataAnterior:identidade.dataAnterior,dataExpedicao});
  let aviso=null;
  if(salvo.alterado && salvo.dataExpedicao && !silencioso){
    try {
      const detalhePagamento=await buscarDetalhePagamentoDoPedido(pedido);
      aviso=await enviarAvisoFaseConfigurado({faseCodigo:'DATA_EXPEDICAO',codigoCarrada,numeroPedido,carrada,pedido,detalhePagamento,extras:{data_expedicao:salvo.dataExpedicao}});
    }catch(error){
      aviso={notificacao:{success:false,error:'Data gravada; aviso não confirmado. Confira o histórico antes de reenviar.'}};
    }
  }
  try{await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);}
  catch(error){console.error('[expedicao-v2] Falha no resumo após gravação:',error.code||'ERRO');}
  return {numeroPedido,concluido:Boolean(salvo.dataExpedicao),dataExpedicao:salvo.dataExpedicao,versao:salvo.versao,
    notificacao:aviso?.notificacao||null,audio:aviso?.audio||null};
}

async function salvarFaseBooleana({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, faseCodigo: faseCodigoParam, valor, silencioso, _sobTrava = false }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const faseCodigo = limparTexto(faseCodigoParam).toUpperCase();
  const valorBoolean = normalizarBoolean(valor);

  if(faseCodigo==='QTDE_VOLUMES' && ['PEDIDOS_V2_PROJECAO','PEDIDOS_V2_ESCRITA','CARRADAS_V2_ESCRITA'].every(k=>process.env[k]==='1'))
    throw criarErro('Use a edição de volumes para atualizar quantidade e fase juntas.',409);

  // Serializa os cliques normais para evitar dois envios na mesma fase/pedido.
  if (valorBoolean && !silencioso && !_sobTrava && !['EM_PRODUCAO','QUER_NOTA_FISCAL'].includes(faseCodigo)) {
    const c=await pool.connect();let travado=false;
    const chave=`fase:${faseCodigo}:${numeroPedido}`;
    try {
      const row=await c.query('SELECT pg_try_advisory_lock($1::integer,hashtext($2::text)) AS ok',[20261021,chave]);
      travado=row.rows[0]?.ok===true;
      if(!travado)throw criarErro('Atualização desta fase já está em andamento. Aguarde a conclusão.',409);
      return await salvarFaseBooleana({codigoCarrada:codigoCarrada,numeroPedido,faseCodigo,valor,silencioso,_sobTrava:true});
    } finally {
      let descartar=false;
      if(travado)try{await c.query('SELECT pg_advisory_unlock($1::integer,hashtext($2::text))',[20261021,chave]);}
      catch(e){descartar=true;console.error('Trava de fase não liberada:',e.message)}
      c.release(descartar);
    }
  }

  // O botão individual usa a MESMA rotina do envio em lote.
  // A opção silenciosa continua marcando/desmarcando sem mandar WhatsApp.
  if (['EM_PRODUCAO','QUER_NOTA_FISCAL'].includes(faseCodigo) && valorBoolean && !silencioso) {
    const resultado = await concluirFaseComAviso({ codigoCarrada, numeroPedido, faseCodigo });
    return {
      fase: resultado.fase || { codigo: faseCodigo, concluido: true },
      notificacao: resultado.notificacao || (resultado.erroNotificacao ? { success:false,error:resultado.erroNotificacao } : null),
      audio: resultado.audio || null,
      jaConcluido: resultado.jaConcluido === true
    };
  }

  if (faseCodigo === 'ETIQUETA_VOLUMES' && silencioso) {
    return confirmarEtiquetaVolumes({
      codigoCarrada,
      numeroPedido,
      confirmado: valorBoolean
    });
  }

  if (faseCodigo === 'LOCAL_ENTREGA' && silencioso) {
    const marcado = await salvarMarcacaoSilenciosaEspecial({
      codigoCarrada,
      numeroPedido,
      faseCodigo,
      valor: valorBoolean
    });

    await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);

    return {
      numeroPedido,
      concluido: Boolean(marcado?.valor_boolean),
      transportadoraId: null,
      transportadoraNome: '',
      agenciaRecebimentoCodigo: null,
      agenciaRecebimentoNome: '',
      agenciaCidade: '',
      updatedAt: marcado?.updated_at || null
    };
  }

  if (!FASES_BOOLEANAS[faseCodigo]) {
    throw criarErro('Fase booleana inválida.', 400);
  }

  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }
  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);
  const anterior = await buscarUltimaFaseBooleanaPorPedido({
    saida: identificadores.saida,
    numeroPedido,
    faseCodigo
  });
  const valorAnterior = anterior ? Boolean(anterior.valor_boolean) : false;

  const marcado = await sincronizarFaseBooleanaPorPedido({
    codigoCarrada,
    numeroPedido,
    saida: identificadores.saida,
    faseCodigo,
    valorBoolean
  });

  const detalhePagamento = await buscarDetalhePagamentoDoPedido(pedido);
  const resumoPedido = montarResumoPedido(pedido, detalhePagamento);

  let notificacao = null;

  let audio = null;
  if (valorBoolean && !valorAnterior && !silencioso) {
    const resultado = await enviarAvisoFaseConfigurado({
      faseCodigo,codigoCarrada,numeroPedido,carrada,pedido,detalhePagamento
    });
    notificacao=resultado.notificacao;
    audio=resultado.audio;
  }

  await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);

  return {
    fase: {
      codigo: faseCodigo,
      nome: FASES_BOOLEANAS[faseCodigo].nome,
      concluido: Boolean(marcado?.valor_boolean),
      updatedAt: marcado?.updated_at || null
    },
    resumoPedido,
    notificacao,
    audio
  };
}

// A trava do PostgreSQL impede envio duplicado individual e em lote.
// Marcação silenciosa é tratada separadamente, sem chegar a esta rotina.
async function concluirFaseComAviso({codigoCarrada:codigoParam,numeroPedido:pedidoParam,faseCodigo}) {
  await garantirTabelasModulo();
  const codigoCarrada=parseCodigoCarrada(codigoParam);
  const numeroPedido=normalizarNumeroPedido(pedidoParam);
  const conexao=await pool.connect();
  let travado=false;
  try {
    const trava=await conexao.query('SELECT pg_try_advisory_lock($1::integer,hashtext($2::text)) AS ok',
      [20261021,`fase:${faseCodigo}:${numeroPedido}`]);
    travado=trava.rows[0]?.ok===true;
    if(!travado)throw criarErro(`Envio em andamento para o pedido ${numeroPedido}.`,409);
    const carrada=await carradasService.buscarResumoCarrada(codigoCarrada);
    if(!carrada)throw criarErro('Carrada não encontrada.',404);
    const pedido=encontrarPedidoNaCarrada(carrada,numeroPedido);
    const {saida}=obterIdentificadoresPedido(pedido,numeroPedido);
    const anterior=await buscarUltimaFaseBooleanaPorPedido({saida,numeroPedido,faseCodigo});
    if(anterior?.valor_boolean===true)return {numeroPedido,enviado:false,jaConcluido:true,
      fase:{codigo:faseCodigo,concluido:true,updatedAt:anterior.updated_at}};
    // Marca uma vez antes de transmitir, para nunca reenviar após falha parcial da Z-API.
    const marcado=await sincronizarFaseBooleanaPorPedido({codigoCarrada,numeroPedido,saida,faseCodigo,valorBoolean:true});
    const detalhePagamento=await buscarDetalhePagamentoDoPedido(pedido);
    let aviso={notificacao:null,audio:null,enviado:false};
    try {aviso=await enviarAvisoFaseConfigurado({faseCodigo,codigoCarrada,numeroPedido,carrada,pedido,detalhePagamento});}
    catch(e){console.error('[Progresso] Fase concluída, falha ao preparar configuração:',e.message);
      aviso.falha=e.message;}
    try{await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada)}
    catch(e){console.warn('Não foi possível atualizar resumo da carrada:',e.message)}
    return {numeroPedido,enviado:true,jaConcluido:false,
      notificacao:aviso.notificacao,audio:aviso.audio,erroNotificacao:aviso.falha||null,
      fase:{codigo:faseCodigo,concluido:true,updatedAt:marcado?.updated_at||null}};
  }finally{
    let descartar=false;
    if(travado)try{await conexao.query('SELECT pg_advisory_unlock($1::integer,hashtext($2::text))',
      [20261021,`fase:${faseCodigo}:${numeroPedido}`]);}
    catch(e){descartar=true;console.error('Falha ao liberar trava de fase:',e.message)}
    conexao.release(descartar);
  }
}
async function enviarInicioProducaoPedido({codigoCarrada,numeroPedido}) {
  return concluirFaseComAviso({codigoCarrada,numeroPedido,faseCodigo:'EM_PRODUCAO'});
}
async function enviarNotaFiscalPedido({codigoCarrada,numeroPedido}) {
  return concluirFaseComAviso({codigoCarrada,numeroPedido,faseCodigo:'QUER_NOTA_FISCAL'});
}

async function listarEtiquetasDoCliente(favorecido, client = pool) {
  const result = await client.query(
    `
      SELECT c.id, c.favorecido, c.apelido, c.texto_etiqueta, c.nome_impressao,
             c.telefone_impressao, c.cidade_impressao, c.uf_impressao,
             c.transportadora_id, t.nome AS transportadora_nome,
             c.agencia_recebimento_codigo, a.nome AS agencia_recebimento_nome,
             c.logistica_salva, c.ativo, c.created_at, c.updated_at
      FROM clientes_etiquetas_volumes c
      LEFT JOIN transportadoras t ON t.id = c.transportadora_id
      LEFT JOIN agencias_recebimento a ON a.codigo = c.agencia_recebimento_codigo
      WHERE c.favorecido = $1
        AND c.ativo = TRUE
      ORDER BY LOWER(c.apelido), c.id DESC
    `,
    [favorecido]
  );

  return result.rows.map((row) => ({
    id: row.id,
    favorecido: row.favorecido,
    apelido: row.apelido || '',
    textoEtiqueta: row.texto_etiqueta || '',
    nomeImpressao: row.nome_impressao || '',
    telefoneImpressao: row.telefone_impressao || '',
    cidadeImpressao: row.cidade_impressao || '',
    ufImpressao: row.uf_impressao || '',
    transportadoraId: row.transportadora_id || null,
    transportadoraNome: row.transportadora_nome || '',
    agenciaRecebimentoCodigo: row.agencia_recebimento_codigo || null,
    agenciaRecebimentoNome: row.agencia_recebimento_nome || '',
    logisticaSalva: Boolean(row.logistica_salva),
    ativo: Boolean(row.ativo),
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  }));
}


function escaparXmlEtiqueta(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function quebrarTextoEtiqueta(value, maxCaracteres = 42, maxLinhas = 3) {
  const texto = limparTexto(value);
  if (!texto) return [];

  const palavras = texto.split(/\s+/);
  const linhas = [];
  let atual = '';

  for (const palavra of palavras) {
    const tentativa = atual ? `${atual} ${palavra}` : palavra;
    if (tentativa.length <= maxCaracteres) {
      atual = tentativa;
      continue;
    }

    if (atual) linhas.push(atual);
    atual = palavra;

    if (linhas.length >= maxLinhas - 1) break;
  }

  if (atual && linhas.length < maxLinhas) linhas.push(atual);
  if (linhas.length === maxLinhas && palavras.join(' ').length > linhas.join(' ').length) {
    linhas[maxLinhas - 1] = `${linhas[maxLinhas - 1].slice(0, Math.max(0, maxCaracteres - 1))}…`;
  }

  return linhas;
}

function quebrarTextoEtiquetaPorLimites(value, limites = [42], maxLinhas = limites.length) {
  const texto = limparTexto(value);
  if (!texto) return [];

  const palavras = texto.split(/\s+/).filter(Boolean);
  const linhas = [];
  let atual = '';
  let indiceLimite = 0;

  const limiteAtual = () => {
    const limite = Number(limites[Math.min(indiceLimite, limites.length - 1)] || 42);
    return Number.isFinite(limite) && limite > 0 ? Math.trunc(limite) : 42;
  };

  while (palavras.length && linhas.length < maxLinhas) {
    const limite = limiteAtual();
    let palavra = palavras[0];

    if (!atual && palavra.length > limite) {
      atual = palavra.slice(0, limite);
      palavras[0] = palavra.slice(limite);
      linhas.push(atual);
      atual = '';
      indiceLimite += 1;
      continue;
    }

    const tentativa = atual ? `${atual} ${palavra}` : palavra;
    if (tentativa.length <= limite) {
      atual = tentativa;
      palavras.shift();
      continue;
    }

    if (atual) {
      linhas.push(atual);
      atual = '';
      indiceLimite += 1;
      continue;
    }
  }

  if (atual && linhas.length < maxLinhas) {
    linhas.push(atual);
    atual = '';
  }

  if ((palavras.length || atual) && linhas.length) {
    const ultimoIndice = linhas.length - 1;
    const limite = Number(limites[Math.min(ultimoIndice, limites.length - 1)] || 42);
    const base = linhas[ultimoIndice].replace(/…$/, '');
    linhas[ultimoIndice] = `${base.slice(0, Math.max(1, limite - 1)).trimEnd()}…`;
  }

  return linhas;
}

function montarSvgEtiquetaImpressao(dados) {
  const largura = 1754;
  const altura = 1240;
  const nome = escaparXmlEtiqueta(dados.clienteNome || '-');
  const telefone = escaparXmlEtiqueta(dados.clienteTelefone || '-');
  const cidade = escaparXmlEtiqueta([dados.clienteCidade, dados.clienteUf].filter(Boolean).join(' - ') || '-');
  const pedido = escaparXmlEtiqueta(dados.numeroPedido || '-');

  // O bloco de logística possui altura reservada entre y=555 e y=810.
  // Cada campo é quebrado explicitamente em linhas SVG. Assim, uma linha longa
  // aumenta a altura do bloco e a próxima informação sempre começa abaixo dela.
  const transportadoraLinhas = quebrarTextoEtiquetaPorLimites(
    dados.transportadoraNome || 'NÃO INFORMADA',
    [28, 66, 66],
    3
  );
  const observacaoLinhas = quebrarTextoEtiquetaPorLimites(
    dados.transportadoraObservacao,
    [72, 72],
    2
  );
  const redespachoLinhas = quebrarTextoEtiquetaPorLimites(
    dados.redespachoTransportadoraNome,
    [58, 76],
    2
  );
  const agenciaLinhas = quebrarTextoEtiquetaPorLimites(
    dados.agenciaRecebimentoNome,
    [64, 80],
    2
  );

  const grupos = [
    { tipo: 'transportadora', linhas: transportadoraLinhas },
    { tipo: 'observacao', linhas: observacaoLinhas },
    { tipo: 'redespacho', linhas: redespachoLinhas },
    { tipo: 'agencia', linhas: agenciaLinhas }
  ].filter((grupo) => grupo.linhas.length);

  const totalLinhas = grupos.reduce((total, grupo) => total + grupo.linhas.length, 0);
  const yInicialLogistica = 555;
  const yLimiteLogistica = 810;
  const espacamentoGrupo = 8;
  const totalEspacamentosGrupo = Math.max(0, grupos.length - 1) * espacamentoGrupo;
  const intervalos = Math.max(1, totalLinhas - 1);
  const alturaLinha = totalLinhas <= 1
    ? 48
    : Math.max(28, Math.min(48, Math.floor((yLimiteLogistica - yInicialLogistica - totalEspacamentosGrupo) / intervalos)));
  const fonteTransportadora = Math.max(28, Math.min(46, Math.floor(alturaLinha * 0.96)));
  const fonteDetalhe = Math.max(25, Math.min(38, Math.floor(alturaLinha * 0.82)));

  let yAtual = yInicialLogistica;
  const partesLogistica = [];

  grupos.forEach((grupo, indiceGrupo) => {
    grupo.linhas.forEach((linha, indiceLinha) => {
      const texto = escaparXmlEtiqueta(linha);

      if (grupo.tipo === 'transportadora') {
        if (indiceLinha === 0) {
          partesLogistica.push(
            `<text x="90" y="${yAtual}" font-family="Arial,Helvetica,sans-serif" font-size="${fonteTransportadora}">` +
              `<tspan font-weight="900">EXCURSÃO / TRANSPORTADORA:</tspan>` +
              `<tspan dx="18" font-weight="800">${texto}</tspan>` +
            `</text>`
          );
        } else {
          partesLogistica.push(
            `<text x="90" y="${yAtual}" font-family="Arial,Helvetica,sans-serif" font-size="${fonteTransportadora}" font-weight="800">${texto}</text>`
          );
        }
      } else if (grupo.tipo === 'observacao') {
        partesLogistica.push(
          `<text x="90" y="${yAtual}" font-family="Arial,Helvetica,sans-serif" font-size="${fonteDetalhe}" font-weight="700">${texto}</text>`
        );
      } else {
        const rotulo = grupo.tipo === 'redespacho' ? 'REDESPACHO:' : 'AGÊNCIA:';
        if (indiceLinha === 0) {
          partesLogistica.push(
            `<text x="90" y="${yAtual}" font-family="Arial,Helvetica,sans-serif" font-size="${fonteDetalhe}">` +
              `<tspan font-weight="900">${rotulo}</tspan>` +
              `<tspan dx="14" font-weight="800">${texto}</tspan>` +
            `</text>`
          );
        } else {
          partesLogistica.push(
            `<text x="90" y="${yAtual}" font-family="Arial,Helvetica,sans-serif" font-size="${fonteDetalhe}" font-weight="800">${texto}</text>`
          );
        }
      }

      yAtual += alturaLinha;
    });

    if (indiceGrupo < grupos.length - 1) yAtual += espacamentoGrupo;
  });

  const logisticaSvg = partesLogistica.join('');

  return `
    <svg width="${largura}" height="${altura}" viewBox="0 0 ${largura} ${altura}" xmlns="http://www.w3.org/2000/svg">
      <rect width="1754" height="1240" fill="#ffffff"/>
      <rect x="34" y="34" width="1686" height="1172" fill="none" stroke="#111111" stroke-width="5"/>

      <text x="877" y="105" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="54" font-weight="800">PANELAS DE PRESSÃO ALUMÍNIO JR</text>
      <text x="877" y="165" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="44" font-weight="700">(83) 9.9979-2085</text>
      <line x1="70" y1="205" x2="1684" y2="205" stroke="#111" stroke-width="3"/>

      <text x="90" y="300" font-family="Arial,Helvetica,sans-serif" font-size="52" font-weight="700">CLIENTE:</text>
      <text x="350" y="300" font-family="Arial,Helvetica,sans-serif" font-size="52" font-weight="800">${nome}</text>

      <text x="90" y="385" font-family="Arial,Helvetica,sans-serif" font-size="50" font-weight="700">TELEFONE:</text>
      <text x="395" y="385" font-family="Arial,Helvetica,sans-serif" font-size="50" font-weight="700">${telefone}</text>

      <text x="90" y="470" font-family="Arial,Helvetica,sans-serif" font-size="50" font-weight="700">CIDADE:</text>
      <text x="335" y="470" font-family="Arial,Helvetica,sans-serif" font-size="50" font-weight="700">${cidade}</text>

      ${logisticaSvg}

      <rect x="70" y="830" width="1614" height="110" rx="8" fill="#fff" stroke="#111" stroke-width="4"/>
      <text x="877" y="875" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="48" font-weight="900">PEDIDO ${pedido}</text>
      ${dados.quantidadeVolumesConfirmada ? `<text x="877" y="925" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="38" font-weight="900">VOLUME 1 DE ${dados.quantidadeVolumes}</text>` : ''}

      <rect x="70" y="975" width="1614" height="180" rx="10" fill="#fff" stroke="#111" stroke-width="7"/>
      <text x="877" y="1100" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-size="128" font-weight="900">FRÁGIL</text>
    </svg>
  `;
}

// Reutiliza apenas imagem gerada no servidor com o mesmo SVG; o envio
// continua validando e consultando o pedido atual, sem confiar no navegador.
const cacheImagensEtiqueta = new Map();
async function gerarImagemEtiquetaImpressao(dados) {
  const svg = montarSvgEtiquetaImpressao(dados);
  const chave = createHash('sha256').update(svg).digest('hex');
  const agora = Date.now();
  for (const [id, entrada] of cacheImagensEtiqueta) {
    if (entrada.expira <= agora) cacheImagensEtiqueta.delete(id);
  }
  const cache = cacheImagensEtiqueta.get(chave);
  if (cache) return cache.imagem;
  // PNG sem perdas, mesma resolução, compressão mais rápida.
  const imagem = await sharp(Buffer.from(svg)).png({ compressionLevel: 5 }).toBuffer();
  // Limite de 8 imagens de até 512 KiB (4 MiB), com validade de 60 segundos.
  if (imagem.length <= 512 * 1024) {
    if (cacheImagensEtiqueta.size >= 8) cacheImagensEtiqueta.delete(cacheImagensEtiqueta.keys().next().value);
    cacheImagensEtiqueta.set(chave, { imagem, expira: Date.now() + 60000 });
  }
  return imagem;
}

async function montarDadosEtiquetaImpressao({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, permitirSemVolumes = false }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) throw criarErro('Carrada não encontrada.', 404);

  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const quantidadeVolumesBruta = Number(pedido?.qtdeVolume ?? pedido?.volumes ?? 0);
  const quantidadeVolumes = Number.isFinite(quantidadeVolumesBruta) && quantidadeVolumesBruta > 0
    ? Math.trunc(quantidadeVolumesBruta)
    : 0;

  if (quantidadeVolumes <= 0 && !permitirSemVolumes) {
    throw criarErro('Faltou quantidade de volumes. Calcule ou informe a quantidade antes de montar as etiquetas.', 400);
  }

  const [detalhePagamento, locaisEntrega, booleanRowsMap] = await Promise.all([
    buscarDetalhePagamentoDoPedido(pedido),
    buscarLocalEntregaRowsDosPedidos([pedido]),
    buscarBooleanRowsDosPedidos([pedido])
  ]);
  const resumoPedido = montarResumoPedido(pedido, detalhePagamento);
  const chavePedido = criarChavePedido({ saida: pedido.saida, numero: numeroPedido });
  const localEntrega = locaisEntrega.get(chavePedido) || null;
  const quantidadeVolumesConfirmada = Boolean(booleanRowsMap.get(chavePedido)?.QTDE_VOLUMES?.valorBoolean);

  const perfilResult = await pool.query(
    `
      SELECT
        p.etiqueta_cliente_id, p.nome_snapshot, p.telefone_snapshot, p.cidade_snapshot, p.uf_snapshot, p.confirmado_boolean,
        c.apelido, c.nome_impressao, c.telefone_impressao, c.cidade_impressao, c.uf_impressao
      FROM carradas_pedidos_etiquetas_volumes p
      LEFT JOIN clientes_etiquetas_volumes c ON c.id = p.etiqueta_cliente_id
      WHERE ${montarCondicaoPedidoPorSaidaOuNumero('p')}
      ORDER BY COALESCE(p.updated_at, p.created_at) DESC, p.codigo_carrada DESC
      LIMIT 1
    `,
    [pedido.saida ?? null, numeroPedido]
  );
  const perfil = perfilResult.rows[0] || null;
  const nomePerfil = limparTexto(perfil?.nome_snapshot || perfil?.nome_impressao);
  const telefonePerfil = limparTexto(perfil?.telefone_snapshot || perfil?.telefone_impressao);
  const cidadePerfil = limparTexto(perfil?.cidade_snapshot || perfil?.cidade_impressao);
  const ufPerfil = limparTexto(perfil?.uf_snapshot || perfil?.uf_impressao).toUpperCase();

  return {
    codigoCarrada,
    numeroPedido,
    saida: pedido.saida ?? null,
    clienteNome: nomePerfil || pedido?.cliente?.nome || resumoPedido?.cliente?.nome || '',
    nomeClientePedido: limparTexto(pedido?.cliente?.nome || resumoPedido?.cliente?.nome),
    observacaoPedido: limparTexto(pedido?.observacaoPedido),
    clienteTelefone: formatarTelefoneExibicao(telefonePerfil || resumoPedido?.cliente?.telefonePrincipal || pedido?.cliente?.telefonePrincipal || ''),
    clienteCidade: cidadePerfil || pedido?.cliente?.cidade || '',
    clienteUf: ufPerfil || pedido?.cliente?.uf || '',
    perfilEtiquetaId: perfil?.etiqueta_cliente_id || null,
    perfilEtiquetaApelido: perfil?.apelido || '',
    etiquetaConfirmada: Boolean(perfil?.confirmado_boolean),
    etiquetaSilenciosa: Boolean(booleanRowsMap.get(chavePedido)?.ETIQUETA_VOLUMES?.valorBoolean),
    etiquetaSilenciosaEm: booleanRowsMap.get(chavePedido)?.ETIQUETA_VOLUMES?.updatedAt || null,
    quantidadeVolumes: quantidadeVolumes > 0 ? quantidadeVolumes : 1,
    quantidadeVolumesInformada: quantidadeVolumes > 0,
    quantidadeVolumesConfirmada: quantidadeVolumes > 0 ? quantidadeVolumesConfirmada : false,
    transportadoraNome: localEntrega?.transportadoraNome || '',
    transportadoraObservacao: localEntrega?.transportadoraObservacao || '',
    redespachoTransportadoraNome: localEntrega?.redespachoTransportadoraNome || '',
    agenciaRecebimentoNome: localEntrega?.agenciaRecebimentoNome || localEntrega?.agenciaCidade || '',
    telefoneWhatsapp: normalizarTelefonePedido(detalhePagamento)
  };
}

async function buscarDadosEtiquetaImpressao(params) {
  const dados = await montarDadosEtiquetaImpressao(params);
  const imagem = await gerarImagemEtiquetaImpressao(dados);

  return {
    ...dados,
    telefoneWhatsapp: undefined,
    imagemDataUrl: `data:image/png;base64,${imagem.toString('base64')}`
  };
}

async function gerarPreviewEtiquetaImpressao(params) {
  const dadosBase = await montarDadosEtiquetaImpressao({ ...params, permitirSemVolumes: true });
  const dados = {
    ...dadosBase,
    clienteNome: limparTexto(params?.nomeImpressao) || dadosBase.clienteNome,
    clienteTelefone: formatarTelefoneExibicao(limparTexto(params?.telefoneImpressao) || dadosBase.clienteTelefone),
    clienteCidade: limparTexto(params?.cidadeImpressao) || dadosBase.clienteCidade,
    clienteUf: (limparTexto(params?.ufImpressao) || dadosBase.clienteUf || '').toUpperCase()
  };
  const imagem = await gerarImagemEtiquetaImpressao(dados);
  return { imagemDataUrl: `data:image/png;base64,${imagem.toString('base64')}` };
}

async function enviarEtiquetaImpressaoWhatsapp(params) {
  // O envio ao cliente não deve depender da quantidade de volumes cadastrada.
  const inicio = Date.now();
  const dados = await montarDadosEtiquetaImpressao({ ...params, permitirSemVolumes: true });
  const fimDados = Date.now();
  const imagem = await gerarImagemEtiquetaImpressao(dados);
  const fimImagem = Date.now();
  const imagemDataUrl = `data:image/png;base64,${imagem.toString('base64')}`;
  const textoVolumes = !dados.quantidadeVolumesInformada
    ? ''
    : dados.quantidadeVolumesConfirmada
      ? `Serão ${dados.quantidadeVolumes} volume(s).`
      : `PREVISÃO DE VOLUMES: ${dados.quantidadeVolumes} volume(s).`;
  // Apenas o botão "Salvar e enviar imagem ao cliente" usa a mensagem resumida.
  // Outros envios da etiqueta mantêm a legenda de confirmação já existente.
  const legenda = params?.mensagemResumida === true
    ? [
        `Pedido nº ${dados.numeroPedido} - Cliente: ${dados.nomeClientePedido || '-'}`,
        ...(dados.observacaoPedido ? ['', `Observação: ${dados.observacaoPedido}`] : [])
      ].join('\n')
    : [
        `📦 Pedido nº ${dados.numeroPedido}`,
        '',
        'Confirma se os dados desta etiqueta estão corretos para imprimirmos e colarmos nas caixas?',
        ...(textoVolumes ? [textoVolumes] : [])
      ].join('\n');

  let notificacao;
  let atualizacaoEtiqueta = null;
  let envio;
  const inicioEnvio = Date.now();
  try {
    envio = await whatsappService.enviarImagem({
      telefone: dados.telefoneWhatsapp, imagem: imagemDataUrl, legenda
    }, { timeoutMs: 30000 });
    notificacao = { success: true, telefone: envio.telefone, legenda, response: envio };
  } catch (error) {
    const incerto = error.code === 'ZAPI_TIMEOUT';
    notificacao = { success: false, incerto, telefone: dados.telefoneWhatsapp, legenda,
      error: incerto ? 'Tempo de espera esgotado; verifique se a imagem foi enviada antes de repetir.' : error.message };
  }
  const fimEnvio = Date.now();
  try {
    await registrarNotificacao({
      faseCodigo: 'ETIQUETA_VOLUMES', codigoCarrada: dados.codigoCarrada, numeroPedido: dados.numeroPedido,
      telefone: notificacao.telefone, mensagem: legenda, statusEnvio: envio ? 'sucesso' : 'erro',
      respostaApi: envio ? (envio.zapi || envio) : { error: notificacao.error, incerto: notificacao.incerto }
    });
  } catch (error) {
    notificacao.registroPendente = true;
    console.warn('[etiqueta] Falha no histórico do envio:', error.message);
  }
  if (envio) {
    // Aceitação do provedor e gravação local são resultados distintos.
    // Erro posterior não deve induzir o usuário a duplicar a mensagem.
    try {
      const result = await pool.query(`
        UPDATE carradas_pedidos_etiquetas_volumes
        SET enviado_em = NOW(), confirmado_boolean = FALSE, confirmado_em = NULL, updated_at = NOW()
        WHERE codigo_carrada = $1 AND numero_pedido = $2
        RETURNING enviado_em, confirmado_boolean, confirmado_em, updated_at
      `, [dados.codigoCarrada, dados.numeroPedido]);
      const row = result.rows[0];
      if (row) {
        atualizacaoEtiqueta = {
          confirmadoBoolean: Boolean(row.confirmado_boolean), enviadoEm: row.enviado_em,
          confirmadoEm: row.confirmado_em, updatedAt: row.updated_at,
          concluido: dados.etiquetaSilenciosa, confirmadoPeloCliente: false,
          confirmadoEmFase: dados.etiquetaSilenciosa ? dados.etiquetaSilenciosaEm : null
        };
        if (dados.etiquetaConfirmada) await recalcularStatusAposSalvarEtiqueta(dados.codigoCarrada);
      } else if (params?.mensagemResumida === true) {
        notificacao.registroPendente = true;
      }
    } catch (error) {
      notificacao.registroPendente = true;
      console.warn('[etiqueta] Imagem aceita; falha ao atualizar etiqueta:', error.message);
    }
  }
  console.info('[etiqueta:tempo]', { acao: 'enviar', dadosMs: fimDados - inicio,
    imagemMs: fimImagem - fimDados, whatsappMs: fimEnvio - inicioEnvio, totalMs: Date.now() - inicio,
    imagemBytes: imagem.length, sucesso: notificacao.success });
  return { notificacao, atualizacaoEtiqueta };
}

async function buscarDadosEtiquetaPedido({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }
  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  return montarDadosEtiquetaPedido({ pedido, numeroPedido });
}

async function montarDadosEtiquetaPedido({ pedido, numeroPedido }, client = pool) {
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);
  const etiquetasCliente = await listarEtiquetasDoCliente(pedido?.cliente?.favorecido ?? null, client);

  const atualResult = await client.query(
    `
      SELECT
        p.codigo_carrada,
        p.numero_pedido,
        p.saida,
        p.etiqueta_cliente_id,
        p.texto_snapshot,
        p.confirmado_boolean,
        p.enviado_em,
        p.confirmado_em,
        p.created_at,
        p.updated_at,
        c.apelido,
        c.texto_etiqueta,
        c.nome_impressao,
        c.telefone_impressao,
        c.cidade_impressao,
        c.uf_impressao,
        p.nome_snapshot,
        p.telefone_snapshot,
        p.cidade_snapshot,
        p.uf_snapshot
      FROM carradas_pedidos_etiquetas_volumes p
      LEFT JOIN clientes_etiquetas_volumes c ON c.id = p.etiqueta_cliente_id
      WHERE ${montarCondicaoPedidoPorSaidaOuNumero('p')}
      ORDER BY COALESCE(p.updated_at, p.created_at) DESC, p.codigo_carrada DESC
      LIMIT 1
    `,
    [identificadores.saida, numeroPedido]
  );

  const atual = atualResult.rows[0]
    ? {
        etiquetaClienteId: atualResult.rows[0].etiqueta_cliente_id,
        apelido: atualResult.rows[0].apelido || '',
        textoSnapshot: atualResult.rows[0].texto_snapshot || '',
        textoEtiqueta: atualResult.rows[0].texto_etiqueta || '',
        nomeImpressao: atualResult.rows[0].nome_snapshot || atualResult.rows[0].nome_impressao || '',
        telefoneImpressao: atualResult.rows[0].telefone_snapshot || atualResult.rows[0].telefone_impressao || '',
        cidadeImpressao: atualResult.rows[0].cidade_snapshot || atualResult.rows[0].cidade_impressao || '',
        ufImpressao: atualResult.rows[0].uf_snapshot || atualResult.rows[0].uf_impressao || '',
        confirmadoBoolean: Boolean(atualResult.rows[0].confirmado_boolean),
        enviadoEm: atualResult.rows[0].enviado_em || null,
        confirmadoEm: atualResult.rows[0].confirmado_em || null,
        createdAt: atualResult.rows[0].created_at || null,
        updatedAt: atualResult.rows[0].updated_at || null
      }
    : null;

  const locaisEntrega = await buscarLocalEntregaRowsDosPedidos([pedido], client);
  const chavePedido = criarChavePedido({ saida: identificadores.saida, numero: numeroPedido });

  return {
    pedido: {
      numero: pedido.numero,
      cliente: pedido.cliente || {},
      etiquetaCadastro: {
        nomeImpressao: pedido?.cliente?.nome || '',
        telefoneImpressao: pedido?.cliente?.telefonePrincipal || '',
        cidadeImpressao: pedido?.cliente?.cidade || '',
        ufImpressao: pedido?.cliente?.uf || ''
      },
      data: pedido.data || null,
      total: Number(pedido.total ?? 0)
    },
    etiquetas: etiquetasCliente,
    atual,
    localEntrega: locaisEntrega.get(chavePedido) || null,
    localEntregaAplicado: false
  };
}

async function executarTransacaoEtiqueta(operacao) {
  const client = await pool.connect();
  let transacaoAberta = false;
  let descartarConexao = false;
  try {
    await client.query('BEGIN');
    transacaoAberta = true;
    const resultado = await operacao(client);
    await client.query('COMMIT');
    transacaoAberta = false;
    return resultado;
  } catch (error) {
    if (transacaoAberta) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        descartarConexao = true;
        console.warn('[carradas-progresso] Falha ao desfazer alteração da etiqueta:', rollbackError.message);
      }
    }
    throw error;
  } finally {
    client.release(descartarConexao);
  }
}

async function recalcularStatusAposSalvarEtiqueta(codigoCarrada, carrada) {
  try {
    await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada, { carrada });
  } catch (error) {
    // A gravação já foi confirmada. Falha no resumo não pode sugerir ao usuário
    // que precisa repetir uma operação concluída, nem disparar novo salvamento.
    console.warn('[carradas-progresso] Etiqueta salva; resumo da carrada pendente:', codigoCarrada, error.message);
  }
}

async function gravarSnapshotPerfilEtiqueta({ codigoCarrada, numeroPedido, saida, perfil }, client) {
  await client.query(`
    INSERT INTO carradas_pedidos_etiquetas_volumes
      (codigo_carrada, numero_pedido, saida, etiqueta_cliente_id, texto_snapshot, nome_snapshot, telefone_snapshot, cidade_snapshot, uf_snapshot, confirmado_boolean, enviado_em, confirmado_em)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,FALSE,NULL,NULL)
    ON CONFLICT (codigo_carrada, numero_pedido) DO UPDATE SET
      saida = EXCLUDED.saida, etiqueta_cliente_id = EXCLUDED.etiqueta_cliente_id,
      texto_snapshot = EXCLUDED.texto_snapshot, nome_snapshot = EXCLUDED.nome_snapshot,
      telefone_snapshot = EXCLUDED.telefone_snapshot, cidade_snapshot = EXCLUDED.cidade_snapshot,
      uf_snapshot = EXCLUDED.uf_snapshot, confirmado_boolean = FALSE, enviado_em = NULL,
      confirmado_em = NULL, updated_at = NOW()
  `, [codigoCarrada, numeroPedido, saida, perfil.id, limparTexto(perfil.texto_etiqueta),
    limparTexto(perfil.nome_impressao), limparTexto(perfil.telefone_impressao),
    limparTexto(perfil.cidade_impressao), limparTexto(perfil.uf_impressao).toUpperCase()]);

  await excluirFaseBooleanaPorPedido({ saida, numeroPedido, faseCodigo: 'ETIQUETA_VOLUMES' }, client);
}

async function salvarPerfilEtiquetaPedido({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, etiquetaClienteId, apelido, textoEtiqueta, nomeImpressao, telefoneImpressao, cidadeImpressao, ufImpressao }) {
  const inicio = Date.now();
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);
  if (!carrada) throw criarErro('Carrada não encontrada.', 404);

  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);
  const favorecido = pedido?.cliente?.favorecido;
  if (!favorecido) throw criarErro('Cliente do pedido não encontrado.', 400);

  const apelidoNormalizado = limparTexto(apelido);
  const nomeNormalizado = limparTexto(nomeImpressao);
  const telefoneNormalizado = limparTexto(telefoneImpressao);
  const cidadeNormalizada = limparTexto(cidadeImpressao);
  const ufNormalizada = limparTexto(ufImpressao).toUpperCase().slice(0, 2);
  const textoNormalizado = limparTexto(textoEtiqueta);

  if (!apelidoNormalizado) throw criarErro('Informe um apelido para o perfil da etiqueta.', 400);
  if (!nomeNormalizado) throw criarErro('Informe o nome que deve aparecer na etiqueta.', 400);
  if (!telefoneNormalizado) throw criarErro('Informe o telefone que deve aparecer na etiqueta.', 400);
  if (!cidadeNormalizada) throw criarErro('Informe a cidade que deve aparecer na etiqueta.', 400);
  if (ufNormalizada.length !== 2) throw criarErro('Informe uma UF válida com 2 letras.', 400);

  const payload = await executarTransacaoEtiqueta(async (client) => {
    if (etiquetaClienteId) {
      const perfilId = Number(etiquetaClienteId);
      if (!Number.isSafeInteger(perfilId) || perfilId <= 0) throw criarErro('Perfil de etiqueta inválido.', 400);
      const existente = await client.query(
        'SELECT id, favorecido FROM clientes_etiquetas_volumes WHERE id = $1 FOR UPDATE',
        [perfilId]
      );
      if (!existente.rows[0]) throw criarErro('Perfil de etiqueta não encontrado.', 404);
      if (Number(existente.rows[0].favorecido) !== Number(favorecido)) throw criarErro('Este perfil não pertence ao cliente do pedido.', 400);
    }

    // A logística guardada no perfil é sempre a do pedido atual no servidor.
    // Nenhum ID vindo do formulário pode substituir essa origem.
    const locaisEntrega = await buscarLocalEntregaRowsDosPedidos([pedido], client);
    const chavePedido = criarChavePedido({ saida: identificadores.saida, numero: numeroPedido });
    const localEntrega = locaisEntrega.get(chavePedido) || null;
    const logisticaSalva = Boolean(localEntrega?.transportadoraId);
    const transportadoraId = logisticaSalva ? localEntrega.transportadoraId : null;
    const agenciaRecebimentoCodigo = logisticaSalva ? localEntrega.agenciaRecebimentoCodigo : null;

    let perfil;
    if (etiquetaClienteId) {
      const result = await client.query(`
        UPDATE clientes_etiquetas_volumes
        SET apelido = $2, texto_etiqueta = $3, nome_impressao = $4, telefone_impressao = $5,
            cidade_impressao = $6, uf_impressao = $7, transportadora_id = $8,
            agencia_recebimento_codigo = $9, logistica_salva = $10, ativo = TRUE, updated_at = NOW()
        WHERE id = $1
        RETURNING id, favorecido, apelido, texto_etiqueta, nome_impressao, telefone_impressao, cidade_impressao, uf_impressao,
                  transportadora_id, agencia_recebimento_codigo, logistica_salva
      `, [Number(etiquetaClienteId), apelidoNormalizado, textoNormalizado, nomeNormalizado, telefoneNormalizado,
        cidadeNormalizada, ufNormalizada, transportadoraId, agenciaRecebimentoCodigo, logisticaSalva]);
      perfil = result.rows[0];
    } else {
      const result = await client.query(`
        INSERT INTO clientes_etiquetas_volumes
          (favorecido, apelido, texto_etiqueta, nome_impressao, telefone_impressao, cidade_impressao, uf_impressao,
           transportadora_id, agencia_recebimento_codigo, logistica_salva, ativo)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE)
        RETURNING id, favorecido, apelido, texto_etiqueta, nome_impressao, telefone_impressao, cidade_impressao, uf_impressao,
                  transportadora_id, agencia_recebimento_codigo, logistica_salva
      `, [favorecido, apelidoNormalizado, textoNormalizado, nomeNormalizado, telefoneNormalizado,
        cidadeNormalizada, ufNormalizada, transportadoraId, agenciaRecebimentoCodigo, logisticaSalva]);
      perfil = result.rows[0];
    }

    await gravarSnapshotPerfilEtiqueta({ codigoCarrada, numeroPedido, saida: identificadores.saida, perfil }, client);
    return montarDadosEtiquetaPedido({ pedido, numeroPedido }, client);
  });

  const fimGravacao = Date.now();
  await recalcularStatusAposSalvarEtiqueta(codigoCarrada, carrada);
  console.info('[etiqueta:tempo]', { acao: 'salvar', gravacaoMs: fimGravacao - inicio,
    statusMs: Date.now() - fimGravacao, totalMs: Date.now() - inicio });
  return payload;
}

async function selecionarPerfilEtiquetaPedido({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, etiquetaClienteId }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const perfilId = Number(etiquetaClienteId);
  if (!Number.isSafeInteger(perfilId) || perfilId <= 0) throw criarErro('Perfil de etiqueta inválido.', 400);

  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);
  if (!carrada) throw criarErro('Carrada não encontrada.', 404);
  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);
  const favorecido = pedido?.cliente?.favorecido;
  if (!favorecido) throw criarErro('Cliente do pedido não encontrado.', 400);

  const payload = await executarTransacaoEtiqueta(async (client) => {
    const perfilResult = await client.query(`
      SELECT id, favorecido, apelido, texto_etiqueta, nome_impressao, telefone_impressao,
             cidade_impressao, uf_impressao, transportadora_id, agencia_recebimento_codigo, logistica_salva, ativo
      FROM clientes_etiquetas_volumes
      WHERE id = $1
      FOR SHARE
    `, [perfilId]);
    const perfil = perfilResult.rows[0];
    if (!perfil || !perfil.ativo) throw criarErro('Perfil de etiqueta não encontrado ou excluído.', 404);
    if (Number(perfil.favorecido) !== Number(favorecido)) throw criarErro('Este perfil não pertence ao cliente do pedido.', 400);

    let localEntregaAplicado = false;
    if (perfil.logistica_salva) {
      const transportadoraId = Number(perfil.transportadora_id);
      if (!Number.isSafeInteger(transportadoraId) || transportadoraId <= 0) {
        throw criarErro('A excursão/transportadora salva neste perfil não está mais disponível. Atualize o Local de entrega e salve o perfil novamente.', 409);
      }
      const transportadoraResult = await client.query('SELECT id, nome FROM transportadoras WHERE id = $1', [transportadoraId]);
      if (!transportadoraResult.rows[0]) {
        throw criarErro('A excursão/transportadora salva neste perfil não está mais disponível. Atualize o Local de entrega e salve o perfil novamente.', 409);
      }

      let agencia = null;
      if (perfil.agencia_recebimento_codigo !== null && perfil.agencia_recebimento_codigo !== undefined) {
        const agenciaResult = await client.query('SELECT codigo, nome FROM agencias_recebimento WHERE codigo = $1', [perfil.agencia_recebimento_codigo]);
        agencia = agenciaResult.rows[0];
        if (!agencia) throw criarErro('A agência salva neste perfil não está mais disponível. Atualize o Local de entrega e salve o perfil novamente.', 409);
      }

      const locaisEntrega = await buscarLocalEntregaRowsDosPedidos([pedido], client);
      const chavePedido = criarChavePedido({ saida: identificadores.saida, numero: numeroPedido });
      const localAtual = locaisEntrega.get(chavePedido) || null;

      // Aplicar um perfil restaura apenas excursão e agência. O redespacho já
      // definido no pedido permanece, e nenhum aviso ou cálculo de volumes é executado.
      await client.query(`
        INSERT INTO carradas_pedidos_local_entrega
          (codigo_carrada, numero_pedido, saida, transportadora_id, redespacho_transportadora_id, agencia_recebimento_codigo, agencia_cidade)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (codigo_carrada, numero_pedido) DO UPDATE SET
          saida = EXCLUDED.saida,
          transportadora_id = EXCLUDED.transportadora_id,
          redespacho_transportadora_id = EXCLUDED.redespacho_transportadora_id,
          agencia_recebimento_codigo = EXCLUDED.agencia_recebimento_codigo,
          agencia_cidade = EXCLUDED.agencia_cidade,
          updated_at = NOW()
      `, [codigoCarrada, numeroPedido, identificadores.saida, transportadoraId,
        localAtual?.redespachoTransportadoraId || null, agencia?.codigo || null, agencia?.nome || null]);
      await excluirFaseBooleanaPorPedido({ saida: identificadores.saida, numeroPedido, faseCodigo: 'LOCAL_ENTREGA' }, client);
      localEntregaAplicado = true;
    }

    await gravarSnapshotPerfilEtiqueta({ codigoCarrada, numeroPedido, saida: identificadores.saida, perfil }, client);
    const dados = await montarDadosEtiquetaPedido({ pedido, numeroPedido }, client);
    return { ...dados, localEntregaAplicado };
  });

  await recalcularStatusAposSalvarEtiqueta(codigoCarrada, carrada);
  return payload;
}

async function excluirPerfilEtiquetaPedido({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, etiquetaClienteId }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const perfilId = Number(etiquetaClienteId);
  if (!Number.isInteger(perfilId) || perfilId <= 0) throw criarErro('Perfil de etiqueta inválido.', 400);

  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);
  if (!carrada) throw criarErro('Carrada não encontrada.', 404);

  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);
  const favorecido = pedido?.cliente?.favorecido;
  if (!favorecido) throw criarErro('Cliente do pedido não encontrado.', 400);

  const existente = await pool.query(
    'SELECT id, favorecido, apelido, ativo FROM clientes_etiquetas_volumes WHERE id = $1',
    [perfilId]
  );
  const perfil = existente.rows[0];
  if (!perfil) throw criarErro('Perfil de etiqueta não encontrado.', 404);
  if (Number(perfil.favorecido) !== Number(favorecido)) throw criarErro('Este perfil não pertence ao cliente do pedido.', 400);

  await pool.query(`
    UPDATE clientes_etiquetas_volumes
    SET ativo = FALSE, updated_at = NOW()
    WHERE id = $1
  `, [perfilId]);

  await pool.query(`
    DELETE FROM carradas_pedidos_etiquetas_volumes
    WHERE ${montarCondicaoPedidoPorSaidaOuNumero()}
      AND etiqueta_cliente_id = $3
  `, [identificadores.saida, numeroPedido, perfilId]);

  await excluirFaseBooleanaPorPedido({
    saida: identificadores.saida,
    numeroPedido,
    faseCodigo: 'ETIQUETA_VOLUMES'
  });

  await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);
  return buscarDadosEtiquetaPedido({ codigoCarrada, numeroPedido });
}

async function resolverEtiquetaCliente({ favorecido, etiquetaClienteId, apelido, textoEtiqueta }) {
  if (etiquetaClienteId) {
    const result = await pool.query(
      `
        SELECT id, favorecido, apelido, texto_etiqueta, ativo
        FROM clientes_etiquetas_volumes
        WHERE id = $1
      `,
      [Number(etiquetaClienteId)]
    );

    const etiqueta = result.rows[0];

    if (!etiqueta) {
      throw criarErro('Etiqueta de volumes não encontrada.', 404);
    }

    if (Number(etiqueta.favorecido) !== Number(favorecido)) {
      throw criarErro('A etiqueta selecionada não pertence ao cliente deste pedido.', 400);
    }

    return {
      id: etiqueta.id,
      favorecido: etiqueta.favorecido,
      apelido: etiqueta.apelido || '',
      textoEtiqueta: etiqueta.texto_etiqueta || ''
    };
  }

  const apelidoNormalizado = limparTexto(apelido);
  const textoNormalizado = limparTexto(textoEtiqueta);

  if (!apelidoNormalizado) {
    throw criarErro('Informe o apelido do texto da etiqueta.', 400);
  }

  if (!textoNormalizado) {
    throw criarErro('Informe o texto da etiqueta.', 400);
  }

  const result = await pool.query(
    `
      INSERT INTO clientes_etiquetas_volumes (
        favorecido,
        apelido,
        texto_etiqueta,
        ativo
      ) VALUES ($1, $2, $3, TRUE)
      RETURNING id, favorecido, apelido, texto_etiqueta, ativo
    `,
    [favorecido, apelidoNormalizado, textoNormalizado]
  );

  return {
    id: result.rows[0].id,
    favorecido: result.rows[0].favorecido,
    apelido: result.rows[0].apelido || '',
    textoEtiqueta: result.rows[0].texto_etiqueta || ''
  };
}

async function enviarEtiquetaVolumes({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, etiquetaClienteId, apelido, textoEtiqueta }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }
  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);
  const favorecido = pedido?.cliente?.favorecido;

  if (!favorecido) {
    throw criarErro('Cliente do pedido não encontrado para etiqueta de volumes.', 400);
  }

  const etiqueta = await resolverEtiquetaCliente({
    favorecido,
    etiquetaClienteId,
    apelido,
    textoEtiqueta
  });

  const textoSnapshot = etiqueta.textoEtiqueta;

  await pool.query(
    `
      INSERT INTO carradas_pedidos_etiquetas_volumes (
        codigo_carrada,
        numero_pedido,
        saida,
        etiqueta_cliente_id,
        texto_snapshot,
        confirmado_boolean,
        enviado_em,
        confirmado_em
      ) VALUES ($1, $2, $3, $4, $5, FALSE, NOW(), NULL)
      ON CONFLICT (codigo_carrada, numero_pedido)
      DO UPDATE SET
        saida = EXCLUDED.saida,
        etiqueta_cliente_id = EXCLUDED.etiqueta_cliente_id,
        texto_snapshot = EXCLUDED.texto_snapshot,
        confirmado_boolean = FALSE,
        enviado_em = NOW(),
        confirmado_em = NULL,
        updated_at = NOW()
      RETURNING codigo_carrada, numero_pedido, etiqueta_cliente_id, texto_snapshot, confirmado_boolean, enviado_em, confirmado_em, updated_at
    `,
    [codigoCarrada, numeroPedido, identificadores.saida, etiqueta.id, textoSnapshot]
  );

  await excluirFaseBooleanaPorPedido({
    saida: identificadores.saida,
    numeroPedido,
    faseCodigo: 'ETIQUETA_VOLUMES'
  });

  const detalhePagamento = await buscarDetalhePagamentoDoPedido(pedido);
  const telefone = normalizarTelefonePedido(detalhePagamento);
  const avisoEtiqueta = await enviarAvisoFaseConfigurado({
    faseCodigo:'ETIQUETA_VOLUMES',codigoCarrada,numeroPedido,carrada,pedido,detalhePagamento,
    extras:{etiqueta_texto:textoSnapshot}
  });
  const notificacao=avisoEtiqueta.notificacao;
  const audio=avisoEtiqueta.audio;

  await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);

  return {
    pedido: {
      numero: pedido.numero,
      cliente: pedido.cliente || {},
      data: pedido.data || null,
      total: Number(pedido.total ?? 0)
    },
    etiqueta: {
      etiquetaClienteId: etiqueta.id,
      apelido: etiqueta.apelido,
      textoSnapshot,
      confirmadoBoolean: false,
      enviadoEm: new Date().toISOString(),
      confirmadoEm: null
    },
    notificacao,
    audio
  };
}

async function confirmarEtiquetaVolumes({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam, confirmado }) {
  const inicio = Date.now();
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const confirmadoBoolean = normalizarBoolean(confirmado);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }

  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);

  const result = await pool.query(
    `
      UPDATE carradas_pedidos_etiquetas_volumes
      SET confirmado_boolean = $3,
          confirmado_em = CASE WHEN $3 THEN NOW() ELSE NULL END,
          updated_at = NOW()
      WHERE ${montarCondicaoPedidoPorSaidaOuNumero()}
      RETURNING codigo_carrada, numero_pedido, etiqueta_cliente_id, texto_snapshot, confirmado_boolean, enviado_em, confirmado_em, updated_at
    `,
    [identificadores.saida, numeroPedido, confirmadoBoolean]
  );

  if (!result.rows.length) {
    const fallback = await sincronizarFaseBooleanaPorPedido({
      codigoCarrada, numeroPedido, saida: identificadores.saida,
      faseCodigo: 'ETIQUETA_VOLUMES', valorBoolean: confirmadoBoolean
    });
    await recalcularStatusAposSalvarEtiqueta(codigoCarrada, carrada);
    console.info('[etiqueta:tempo]', { acao: 'confirmar-silencioso', totalMs: Date.now() - inicio });

    return {
      numeroPedido,
      confirmadoBoolean: Boolean(fallback?.valor_boolean),
      confirmadoPeloCliente: false,
      enviadoEm: null,
      confirmadoEm: confirmadoBoolean ? fallback?.updated_at || null : null,
      updatedAt: fallback?.updated_at || null
    };
  }

  await excluirFaseBooleanaPorPedido({
    saida: identificadores.saida,
    numeroPedido,
    faseCodigo: 'ETIQUETA_VOLUMES'
  });

  await recalcularStatusAposSalvarEtiqueta(codigoCarrada, carrada);
  console.info('[etiqueta:tempo]', { acao: 'confirmar', totalMs: Date.now() - inicio });

  const atualizada = result.rows
    .slice()
    .sort((a, b) => new Date(b.updated_at || 0).getTime() - new Date(a.updated_at || 0).getTime())[0];

  return {
    numeroPedido,
    confirmadoBoolean: Boolean(atualizada.confirmado_boolean),
    confirmadoPeloCliente: Boolean(atualizada.confirmado_boolean),
    enviadoEm: atualizada.enviado_em || null,
    confirmadoEm: atualizada.confirmado_em || null,
    updatedAt: atualizada.updated_at || null
  };
}

async function buscarHistoricoPosVenda({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam }) {
  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }

  const pedidoAtual = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const favorecido = Number.parseInt(pedidoAtual?.cliente?.favorecido, 10);

  if (!Number.isInteger(favorecido) || favorecido <= 0) {
    throw criarErro('Não foi possível identificar o cliente deste pedido.', 400);
  }

  const [response, perfilCompras] = await Promise.all([
    legadoBridgeService.get(`/api/pedidos-cliente/${favorecido}`),
    pedidosClienteService.buscarPerfilCompras(favorecido)
  ]);
  const pedidos = Array.isArray(response?.dados) ? response.dados : [];
  const saidaAtual = normalizarSaida(pedidoAtual?.saida);

  const timestampPedido = (pedido) => {
    const valor = pedido?.carradaData || pedido?.carrada_data || pedido?.data || pedido?.DATA || null;
    const ts = valor ? new Date(valor).getTime() : 0;
    return Number.isFinite(ts) ? ts : 0;
  };

  const ultimosPedidos = pedidos
    .slice()
    .sort((a, b) => timestampPedido(b) - timestampPedido(a))
    .slice(0, 10)
    .map((pedido) => {
      const saida = normalizarSaida(pedido?.saida);
      const numero = limparTexto(pedido?.numero);
      const pedidoAtualBoolean = saidaAtual !== null && saida !== null
        ? saida === saidaAtual
        : numero === numeroPedido;

      return {
        numero,
        saida,
        data: pedido?.data || null,
        carradaCodigo: pedido?.carradaCodigo ?? pedido?.carrada_codigo ?? null,
        carradaData: pedido?.carradaData ?? pedido?.carrada_data ?? null,
        carradaDescricao: limparTexto(pedido?.carradaDescricao ?? pedido?.carrada_descricao),
        total: Number(pedido?.total ?? 0),
        atual: pedidoAtualBoolean
      };
    });

  return {
    cliente: {
      favorecido,
      nome: pedidoAtual?.cliente?.nome || response?.cliente?.nome || '',
      cidade: pedidoAtual?.cliente?.cidade || '',
      uf: pedidoAtual?.cliente?.uf || '',
      telefonePrincipal: pedidoAtual?.cliente?.telefonePrincipal || ''
    },
    numeroPedidoAtual: numeroPedido,
    totalPedidosEncontrados: pedidos.length,
    pedidos: ultimosPedidos,
    perfilCompras
  };
}

async function buscarPedidoAnteriorComLocalEntregaValido(pedidoAtual) {
  const favorecido = Number.parseInt(pedidoAtual?.cliente?.favorecido, 10);

  if (!Number.isInteger(favorecido) || favorecido <= 0) {
    throw criarErro('Não foi possível identificar o cliente deste pedido.', 400);
  }

  const response = await legadoBridgeService.get(`/api/pedidos-cliente/${favorecido}`);
  const pedidos = Array.isArray(response?.dados) ? response.dados : [];
  const saidaAtual = normalizarSaida(pedidoAtual?.saida);
  const numeroAtual = limparTexto(pedidoAtual?.numero);

  const indiceAtual = pedidos.findIndex((item) => {
    const saida = normalizarSaida(item?.saida);
    if (saidaAtual !== null && saida !== null) {
      return saida === saidaAtual;
    }
    return limparTexto(item?.numero) === numeroAtual;
  });

  if (indiceAtual < 0) {
    throw criarErro('O pedido atual não foi localizado no histórico do cliente.', 404);
  }

  const pedidosAnteriores = pedidos.slice(indiceAtual + 1);

  if (!pedidosAnteriores.length) {
    throw criarErro('Este cliente não possui pedido anterior ao pedido atual.', 404);
  }

  // Carrega os locais de entrega de todos os pedidos anteriores de uma só vez e
  // percorre o histórico do mais recente para o mais antigo. Assim, pedidos sem
  // LOCAL DE ENTREGA não bloqueiam a busca pelo último registro aproveitável.
  const locaisEntrega = await buscarLocalEntregaRowsDosPedidos(pedidosAnteriores);

  for (const pedidoAnterior of pedidosAnteriores) {
    const chave = criarChavePedido({
      saida: pedidoAnterior?.saida,
      numero: pedidoAnterior?.numero
    });
    const localEntrega = chave ? locaisEntrega.get(chave) || null : null;

    if (localEntrega?.transportadoraId) {
      return { pedidoAnterior, localEntrega };
    }
  }

  throw criarErro('Nenhum pedido anterior deste cliente possui local de entrega registrado.', 404);
}

async function buscarHistoricoLocalEntrega({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }

  const pedidoAtual = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const favorecido = Number.parseInt(pedidoAtual?.cliente?.favorecido, 10);

  if (!Number.isInteger(favorecido) || favorecido <= 0) {
    throw criarErro('Não foi possível identificar o cliente deste pedido.', 400);
  }

  const response = await legadoBridgeService.get(`/api/pedidos-cliente/${favorecido}`);
  const pedidos = Array.isArray(response?.dados) ? response.dados : [];
  const saidaAtual = normalizarSaida(pedidoAtual?.saida);
  const numeroAtual = limparTexto(pedidoAtual?.numero);

  const indiceAtual = pedidos.findIndex((item) => {
    const saida = normalizarSaida(item?.saida);
    if (saidaAtual !== null && saida !== null) {
      return saida === saidaAtual;
    }
    return limparTexto(item?.numero) === numeroAtual;
  });

  if (indiceAtual < 0) {
    throw criarErro('O pedido atual não foi localizado no histórico do cliente.', 404);
  }

  const pedidosAnteriores = pedidos.slice(indiceAtual + 1);
  if (!pedidosAnteriores.length) {
    return [];
  }

  const locaisEntrega = await buscarLocalEntregaRowsDosPedidos(pedidosAnteriores);
  const historico = [];

  for (const pedidoAnterior of pedidosAnteriores) {
    const chave = criarChavePedido({
      saida: pedidoAnterior?.saida,
      numero: pedidoAnterior?.numero
    });
    const localEntrega = chave ? locaisEntrega.get(chave) || null : null;

    if (!localEntrega?.transportadoraId) {
      continue;
    }

    historico.push({
      numeroPedido: limparTexto(pedidoAnterior?.numero),
      saida: normalizarSaida(pedidoAnterior?.saida),
      carradaData: pedidoAnterior?.carradaData || pedidoAnterior?.carrada_data || null,
      transportadoraNome: limparTexto(localEntrega.transportadoraNome),
      redespachoTransportadoraNome: limparTexto(localEntrega.redespachoTransportadoraNome),
      agenciaRecebimentoNome: limparTexto(localEntrega.agenciaRecebimentoNome || localEntrega.agenciaCidade)
    });

    if (historico.length >= 5) {
      break;
    }
  }

  return historico;
}

async function perguntarRepeticaoLocalEntrega({ codigoCarrada: codigoCarradaParam, numeroPedido: numeroPedidoParam }) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }

  const pedidoAtual = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const { pedidoAnterior, localEntrega: localEntregaAnterior } = await buscarPedidoAnteriorComLocalEntregaValido(pedidoAtual);

  const detalhePagamento = await buscarDetalhePagamentoDoPedido(pedidoAtual);
  const telefone = normalizarTelefoneLote(pedidoAtual, detalhePagamento);

  if (!telefone) {
    throw criarErro('O cliente não possui telefone de WhatsApp cadastrado.', 400);
  }

  const numeroPedidoAnterior = limparTexto(pedidoAnterior?.numero) || '-';
  const transportadoraNome = limparTexto(localEntregaAnterior?.transportadoraNome) || '-';
  const redespachoTransportadoraNome = limparTexto(localEntregaAnterior?.redespachoTransportadoraNome);
  const agenciaRecebimentoNome = limparTexto(localEntregaAnterior?.agenciaRecebimentoNome || localEntregaAnterior?.agenciaCidade);
  const agenciaRecebimentoCidadeNome = limparTexto(localEntregaAnterior?.agenciaRecebimentoCidadeNome);
  const agenciaRecebimentoCidadeUf = limparTexto(localEntregaAnterior?.agenciaRecebimentoCidadeUf).toUpperCase();
  const agenciaLocalizacao = agenciaRecebimentoCidadeNome
    ? `${agenciaRecebimentoCidadeNome}${agenciaRecebimentoCidadeUf ? ` / ${agenciaRecebimentoCidadeUf}` : ''}`
    : '';
  const agenciaDescricao = [agenciaRecebimentoNome, agenciaLocalizacao].filter(Boolean).join(' - ');
  const avisoRepeticao = await enviarAvisoFaseConfigurado({
    faseCodigo:'LOCAL_ENTREGA_REPETICAO',codigoCarrada,numeroPedido,carrada,pedido:pedidoAtual,
    detalhePagamento,telefone,
    extras:{pedido_anterior:numeroPedidoAnterior,transportadora_anterior:transportadoraNome,
      redespacho_anterior:redespachoTransportadoraNome||'não informado',
      agencia_anterior:agenciaDescricao||'não informada'}
  });
  const notificacao=avisoRepeticao.notificacao;
  return {
    numeroPedido,
    pedidoAnterior: {
      numero: numeroPedidoAnterior,
      saida: normalizarSaida(pedidoAnterior?.saida),
      data: pedidoAnterior?.data || null
    },
    localEntregaAnterior: {
      transportadoraId: localEntregaAnterior.transportadoraId,
      transportadoraNome,
      redespachoTransportadoraId: localEntregaAnterior.redespachoTransportadoraId || null,
      redespachoTransportadoraNome,
      agenciaRecebimentoCodigo: localEntregaAnterior.agenciaRecebimentoCodigo || null,
      agenciaRecebimentoNome,
      agenciaRecebimentoCidadeNome,
      agenciaRecebimentoCidadeUf,
      agenciaCidade: localEntregaAnterior.agenciaCidade || agenciaRecebimentoNome
    },
    notificacao
  };
}

async function enviarNotificacaoLocalEntrega({ codigoCarrada, numeroPedido, telefone, mensagem, telefoneObrigatorioMensagem }) {
  const telefoneNormalizado = limparTexto(telefone);

  if (!telefoneNormalizado) {
    const error = telefoneObrigatorioMensagem || 'Telefone não cadastrado.';
    await registrarNotificacao({
      faseCodigo: 'LOCAL_ENTREGA',
      codigoCarrada,
      numeroPedido,
      telefone: '',
      mensagem,
      statusEnvio: 'erro',
      respostaApi: { error }
    });

    return {
      success: false,
      telefone: '',
      mensagem,
      error,
      telefonePendente: true
    };
  }

  try {
    const envio = await whatsappService.enviarMensagem({ telefone: telefoneNormalizado, mensagem });
    await registrarNotificacao({
      faseCodigo: 'LOCAL_ENTREGA',
      codigoCarrada,
      numeroPedido,
      telefone: envio.telefone,
      mensagem,
      statusEnvio: 'sucesso',
      respostaApi: envio.zapi || envio
    });

    return {
      success: true,
      telefone: envio.telefone,
      mensagem,
      response: envio
    };
  } catch (error) {
    await registrarNotificacao({
      faseCodigo: 'LOCAL_ENTREGA',
      codigoCarrada,
      numeroPedido,
      telefone: telefoneNormalizado,
      mensagem,
      statusEnvio: 'erro',
      respostaApi: { error: error.message }
    });

    return {
      success: false,
      telefone: telefoneNormalizado,
      mensagem,
      error: error.message
    };
  }
}

function montarMensagemDestinoLocalEntrega({ pedido, numeroPedido, carrada, telefoneCliente, transportadoraNome = '', textoModelo }) {
  const nomeCliente=limparTexto(pedido?.cliente?.nome)||'-';
  const cidade=limparTexto(pedido?.cliente?.cidade)||'-';
  const uf=limparTexto(pedido?.cliente?.uf).toUpperCase();
  const v=Number(pedido?.qtdeVolume??pedido?.volumes??0);
  const volumes=Number.isFinite(v)&&v>=0?Math.trunc(v):0;
  return notificacoesConfig.renderizar(textoModelo,{
    cliente_telefone:montarNomeComTelefone(nomeCliente,telefoneCliente),
    cidade_uf:`${cidade}${uf?' / '+uf:''}`,
    pedido:numeroPedido,
    data_carrada:formatarDataBR(carrada?.data)||'-',
    descricao_carrada:limparTexto(carrada?.descricao)||'-',
    linha_transportadora:limparTexto(transportadoraNome)?`\nExcursão / Transportadora: ${limparTexto(transportadoraNome)}`:'',
    transportadora_nome:limparTexto(transportadoraNome)||'-',
    volumes
  });
}

// Consulta individual do mesmo vínculo exibido na matriz de Progresso.
// Sugestão global por transportadora, baseada na última combinação realmente salva.
async function buscarUltimaEntregaTransportadora(transportadoraId) {
  const id = Number(transportadoraId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw criarErro('Transportadora inválida.', 400);
  }
  await garantirTabelasModulo();
  const result = await pool.query(
    `
      SELECT redespacho_transportadora_id, agencia_recebimento_codigo
      FROM carradas_pedidos_local_entrega
      WHERE transportadora_id = $1
      ORDER BY COALESCE(updated_at, created_at) DESC NULLS LAST,
        codigo_carrada DESC, numero_pedido DESC
      LIMIT 1
    `,
    [id]
  );
  const ultima = result.rows[0];
  if (!ultima) return null;
  return {
    redespachoTransportadoraId: ultima.redespacho_transportadora_id ?? null,
    agenciaRecebimentoCodigo: ultima.agencia_recebimento_codigo ?? null
  };
}

async function buscarLocalEntregaPedido({ codigoCarrada, numeroPedido, idMestre }) {
  await garantirTabelasModulo();
  const codigo = parseCodigoCarrada(codigoCarrada);
  const numero = normalizarNumeroPedido(numeroPedido);
  const carrada = await carradasService.buscarResumoCarrada(codigo);
  if (!carrada) throw criarErro('Carrada não encontrada.', 404);
  const encontrados = (carrada.pedidos || []).filter(p => String(p.numero) === String(numero));
  if (encontrados.length !== 1 || normalizarSaida(encontrados[0].saida) !== Number(idMestre)) {
    throw criarErro('Pedido ausente ou ambíguo na carrada.', 409);
  }
  const pedido = encontrados[0];
  const chave = criarChavePedido({ saida: pedido.saida, numero });
  const locais = await buscarLocalEntregaRowsDosPedidos([pedido]);
  const fases = await buscarBooleanRowsDosPedidos([pedido]);
  const local = locais.get(chave) || null;
  const silencioso = fases.get(chave)?.LOCAL_ENTREGA;
  return { local, marcadoSilencioso: Boolean(silencioso?.valorBoolean),
    faseAtualizadaEm: silencioso?.updatedAt || null,
    carrada: { codigo, data: carrada.data || null, descricao: carrada.descricao || '' } };
}

async function salvarLocalEntrega({
  codigoCarrada: codigoCarradaParam,
  numeroPedido: numeroPedidoParam,
  transportadoraId,
  redespachoTransportadoraId,
  agenciaRecebimentoCodigo
}) {
  await garantirTabelasModulo();

  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const numeroPedido = normalizarNumeroPedido(numeroPedidoParam);
  const carrada = await carradasService.buscarResumoCarrada(codigoCarrada);

  if (!carrada) {
    throw criarErro('Carrada não encontrada.', 404);
  }

  const pedido = encontrarPedidoNaCarrada(carrada, numeroPedido);
  const identificadores = obterIdentificadoresPedido(pedido, numeroPedido);

  if (transportadoraId === null || transportadoraId === undefined || transportadoraId === '') {
    await pool.query(
      `DELETE FROM carradas_pedidos_local_entrega WHERE ${montarCondicaoPedidoPorSaidaOuNumero()}`,
      [identificadores.saida, numeroPedido]
    );

    await excluirFaseBooleanaPorPedido({
      saida: identificadores.saida,
      numeroPedido,
      faseCodigo: 'LOCAL_ENTREGA'
    });

    await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);

    return {
      numeroPedido,
      concluido: false,
      transportadoraId: null,
      transportadoraNome: '',
      redespachoTransportadoraId: null,
      redespachoTransportadoraNome: '',
      agenciaRecebimentoCodigo: null,
      agenciaRecebimentoNome: '',
      agenciaRecebimentoCidadeNome: '',
      agenciaRecebimentoCidadeUf: '',
      agenciaCidade: ''
    };
  }

  const transportadoraIdInt = Number.parseInt(transportadoraId, 10);

  if (!Number.isInteger(transportadoraIdInt) || transportadoraIdInt <= 0) {
    throw criarErro('Transportadora inválida.', 400);
  }

  let redespachoTransportadoraIdInt = null;
  if (redespachoTransportadoraId !== null && redespachoTransportadoraId !== undefined && redespachoTransportadoraId !== '') {
    redespachoTransportadoraIdInt = Number.parseInt(redespachoTransportadoraId, 10);
    if (!Number.isInteger(redespachoTransportadoraIdInt) || redespachoTransportadoraIdInt <= 0) {
      throw criarErro('Transportadora de redespacho inválida.', 400);
    }
  }

  const idsTransportadoras = [transportadoraIdInt, redespachoTransportadoraIdInt].filter(Boolean);
  const transportadorasResult = await pool.query(
    `SELECT id, nome, telefone_principal FROM transportadoras WHERE id = ANY($1::bigint[])`,
    [idsTransportadoras]
  );
  const transportadorasPorId = new Map(transportadorasResult.rows.map((item) => [Number(item.id), item]));
  const transportadora = transportadorasPorId.get(transportadoraIdInt);
  const redespachoTransportadora = redespachoTransportadoraIdInt
    ? transportadorasPorId.get(redespachoTransportadoraIdInt)
    : null;

  if (!transportadora) {
    throw criarErro('Transportadora não encontrada.', 404);
  }
  if (redespachoTransportadoraIdInt && !redespachoTransportadora) {
    throw criarErro('Transportadora de redespacho não encontrada.', 404);
  }

  let agenciaRecebimentoCodigoInt = null;
  let agenciaRecebimento = null;
  if (agenciaRecebimentoCodigo !== null && agenciaRecebimentoCodigo !== undefined && agenciaRecebimentoCodigo !== '') {
    agenciaRecebimentoCodigoInt = Number.parseInt(agenciaRecebimentoCodigo, 10);
    if (!Number.isInteger(agenciaRecebimentoCodigoInt) || agenciaRecebimentoCodigoInt <= 0) {
      throw criarErro('Agência de Recebimento inválida.', 400);
    }

    const agenciaResult = await pool.query(
      `
        SELECT
          a.codigo,
          a.nome,
          a.telefone,
          a.cidade_id,
          c.nome AS cidade_nome,
          c.estado AS cidade_estado
        FROM agencias_recebimento a
        LEFT JOIN cidades c ON c.id = a.cidade_id
        WHERE a.codigo = $1
        LIMIT 1
      `,
      [agenciaRecebimentoCodigoInt]
    );
    agenciaRecebimento = agenciaResult.rows[0] || null;

    if (!agenciaRecebimento) {
      throw criarErro('Agência de Recebimento não encontrada.', 404);
    }
  }

  // Salvar o destino não calcula nem altera os volumes do pedido.
  // A coluna Qtde Vols permanece independente, inclusive quando ainda está vazia.
  const quantidadeVolumesBruta = Number(pedido?.qtdeVolume ?? pedido?.volumes ?? 0);
  const quantidadeVolumes = Number.isFinite(quantidadeVolumesBruta) && quantidadeVolumesBruta > 0
    ? Math.trunc(quantidadeVolumesBruta)
    : 0;

  // Mantém o texto legado preenchido com o nome da agência para compatibilidade
  // com rotinas antigas. A associação nova é feita pelo código da entidade.
  const agenciaCidadeNormalizada = agenciaRecebimento?.nome || null;
  const result = await pool.query(
    `
      INSERT INTO carradas_pedidos_local_entrega (
        codigo_carrada,
        numero_pedido,
        saida,
        transportadora_id,
        redespacho_transportadora_id,
        agencia_recebimento_codigo,
        agencia_cidade
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (codigo_carrada, numero_pedido)
      DO UPDATE SET
        saida = EXCLUDED.saida,
        transportadora_id = EXCLUDED.transportadora_id,
        redespacho_transportadora_id = EXCLUDED.redespacho_transportadora_id,
        agencia_recebimento_codigo = EXCLUDED.agencia_recebimento_codigo,
        agencia_cidade = EXCLUDED.agencia_cidade,
        updated_at = NOW()
      RETURNING codigo_carrada, numero_pedido, saida, transportadora_id, redespacho_transportadora_id, agencia_recebimento_codigo, agencia_cidade, updated_at
    `,
    [
      codigoCarrada,
      numeroPedido,
      identificadores.saida,
      transportadoraIdInt,
      redespachoTransportadoraIdInt,
      agenciaRecebimentoCodigoInt,
      agenciaCidadeNormalizada
    ]
  );

  await excluirFaseBooleanaPorPedido({
    saida: identificadores.saida,
    numeroPedido,
    faseCodigo: 'LOCAL_ENTREGA'
  });

  // O cliente continua usando exatamente o mesmo telefone já utilizado pelo módulo.
  // telefone_principal abaixo é exclusivo da entidade TRANSPORTADORA.
  const detalhePagamento = await buscarDetalhePagamentoDoPedido(pedido);
  const telefoneCliente = normalizarTelefoneLote(pedido, detalhePagamento);
  const clienteDetalhePagamento = detalhePagamento?.pedido?.cliente || {};
  const pedidoComDadosCliente = {
    ...pedido,
    cliente: {
      ...(pedido?.cliente || {}),
      nome: clienteDetalhePagamento.nome || pedido?.cliente?.nome || '',
      cidade: clienteDetalhePagamento.cidade || pedido?.cliente?.cidade || '',
      uf: clienteDetalhePagamento.uf || pedido?.cliente?.uf || ''
    }
  };

  const nomeCliente = limparTexto(pedidoComDadosCliente?.cliente?.nome) || '-';
  const dataCarrada = formatarDataBR(carrada?.data) || '-';
  const descricaoCarrada = limparTexto(carrada?.descricao) || '-';
  const detalhesEntrega=[
    `Transportadora / Excursão: ${montarNomeComTelefone(transportadora.nome,transportadora.telefone_principal)}`
  ];
  if(redespachoTransportadora)detalhesEntrega.push(`Redespacho: ${montarNomeComTelefone(redespachoTransportadora.nome,redespachoTransportadora.telefone_principal)}`);
  if(agenciaRecebimento)detalhesEntrega.push(`Agência de recebimento: ${montarNomeComTelefone(agenciaRecebimento.nome,agenciaRecebimento.telefone)}`);
  const avisoLocalEntrega=await enviarAvisoFaseConfigurado({
    faseCodigo:'LOCAL_ENTREGA',codigoCarrada,numeroPedido,carrada,pedido:pedidoComDadosCliente,
    telefone:telefoneCliente,
    extras:{detalhes_entrega:detalhesEntrega.join('\n\n')}
  });
  const notificacaoCliente=avisoLocalEntrega.notificacao;
  // Salvar o local de entrega não dispara mensagens automáticas para
  // transportadora/excursão, redespacho ou agência de recebimento.
  // O aviso ao cliente acima e o envio manual de romaneios não são alterados.
  const notificacaoTransportadora = null;
  const notificacaoRedespacho = null;
  const notificacaoAgencia = null;

  await carradasStatusResumoService.recalcularStatusCarrada(codigoCarrada);

  return {
    numeroPedido,
    concluido: true,
    transportadoraId: result.rows[0].transportadora_id,
    transportadoraNome: transportadora.nome || '',
    transportadoraTelefonePrincipal: transportadora.telefone_principal || '',
    redespachoTransportadoraId: result.rows[0].redespacho_transportadora_id || null,
    redespachoTransportadoraNome: redespachoTransportadora?.nome || '',
    redespachoTransportadoraTelefonePrincipal: redespachoTransportadora?.telefone_principal || '',
    agenciaRecebimentoCodigo: result.rows[0].agencia_recebimento_codigo || null,
    agenciaRecebimentoNome: agenciaRecebimento?.nome || result.rows[0].agencia_cidade || '',
    agenciaRecebimentoTelefone: agenciaRecebimento?.telefone || '',
    agenciaRecebimentoCidadeId: agenciaRecebimento?.cidade_id || null,
    agenciaRecebimentoCidadeNome: agenciaRecebimento?.cidade_nome || '',
    agenciaRecebimentoCidadeUf: agenciaRecebimento?.cidade_estado || '',
    agenciaCidade: result.rows[0].agencia_cidade || agenciaRecebimento?.nome || '',
    updatedAt: result.rows[0].updated_at || null,
    quantidadeVolumes,
    volumesCalculadosAutomaticamente: false,
    notificacao: notificacaoCliente,
    audio:avisoLocalEntrega.audio,
    notificacaoCliente,
    notificacaoTransportadora,
    notificacaoRedespacho,
    notificacaoAgencia
  };
}

async function enviarWhatsappCarradaLote({ codigoCarrada: codigoCarradaParam, mensagemPersonalizada, ignorarPedidosProntos = false }) {
  const codigoCarrada = parseCodigoCarrada(codigoCarradaParam);
  const mensagemLivre = limparTexto(mensagemPersonalizada);
  const deveIgnorarPedidosProntos = ignorarPedidosProntos === true
    || ignorarPedidosProntos === 1
    || ignorarPedidosProntos === '1'
    || String(ignorarPedidosProntos).toLowerCase() === 'true';

  if (!mensagemLivre) {
    throw criarErro('A mensagem personalizada é obrigatória.', 400);
  }

  const carrada = await buscarCarradaOuFalhar(codigoCarrada);
  const pedidos = Array.isArray(carrada?.pedidos) ? carrada.pedidos : [];
  let booleanRowsMap = new Map();

  if (deveIgnorarPedidosProntos && pedidos.length) {
    await garantirTabelasModulo();
    booleanRowsMap = await buscarBooleanRowsDosPedidos(pedidos);
  }

  const itens = [];
  let enviadosSucesso = 0;
  let semTelefone = 0;
  let comErro = 0;
  let ignoradosPedidoPronto = 0;

  for (const pedido of pedidos) {
    const numeroPedido = normalizarNumeroPedido(pedido?.numero);
    const chavePedido = criarChavePedido({ saida: pedido?.saida, numero: numeroPedido });
    const pedidoPronto = Boolean(booleanRowsMap.get(chavePedido)?.PEDIDO_PRONTO?.valorBoolean);

    if (deveIgnorarPedidosProntos && pedidoPronto) {
      ignoradosPedidoPronto += 1;
      itens.push({
        numeroPedido,
        nomeCliente: pedido?.cliente?.nome || '',
        telefone: '',
        status: 'ignorado_pedido_pronto'
      });
      continue;
    }
    const detalhePagamento = await buscarDetalhePagamentoDoPedido(pedido);
    const resumoPedido = montarResumoPedido(pedido, detalhePagamento);
    const telefone = normalizarTelefoneLote(pedido, detalhePagamento);
    const mensagem = montarMensagemWhatsappCarradaPedido({
      pedido: {
        numero: resumoPedido.numeroPedido,
        cliente: { nome: resumoPedido?.cliente?.nome || pedido?.cliente?.nome || '' }
      },
      carrada,
      mensagemPersonalizada: mensagemLivre
    });

    if (!telefone) {
      semTelefone += 1;
      itens.push({
        numeroPedido,
        nomeCliente: resumoPedido?.cliente?.nome || pedido?.cliente?.nome || '',
        telefone: '',
        status: 'sem_telefone'
      });
      continue;
    }

    try {
      await whatsappService.enviarMensagem({ telefone, mensagem });
      enviadosSucesso += 1;
      itens.push({
        numeroPedido,
        nomeCliente: resumoPedido?.cliente?.nome || pedido?.cliente?.nome || '',
        telefone,
        status: 'enviado'
      });
    } catch (error) {
      comErro += 1;
      itens.push({
        numeroPedido,
        nomeCliente: resumoPedido?.cliente?.nome || pedido?.cliente?.nome || '',
        telefone,
        status: 'erro',
        erro: error?.message || 'Erro ao enviar WhatsApp.'
      });
    }
  }

  return {
    codigoCarrada,
    totalPedidos: pedidos.length,
    pedidosConsiderados: pedidos.length - ignoradosPedidoPronto,
    ignoradosPedidoPronto,
    enviadosSucesso,
    semTelefone,
    comErro,
    itens
  };
}

module.exports = {
  buscarIndicadoresDetalhe,
  FASES_MATRIZ,
  buscarMatriz,
  buscarResumoListaCarradas,
  calcularQuantidadeVolumesPedido,
  salvarQuantidadeVolumesManual,
  salvarDataExpedicao,
  buscarIdentidadeExpedicao,
  buscarHistoricoPosVenda,
  salvarFaseBooleana,
  enviarNotaFiscalPedido,
  enviarInicioProducaoPedido,
  buscarDadosEtiquetaPedido,
  buscarDadosEtiquetaImpressao,
  gerarPreviewEtiquetaImpressao,
  enviarEtiquetaImpressaoWhatsapp,
  salvarPerfilEtiquetaPedido,
  selecionarPerfilEtiquetaPedido,
  excluirPerfilEtiquetaPedido,
  enviarEtiquetaVolumes,
  confirmarEtiquetaVolumes,
  buscarLocalEntregaPedido,
  buscarUltimaEntregaTransportadora,
  salvarLocalEntrega,
  buscarHistoricoLocalEntrega,
  perguntarRepeticaoLocalEntrega,
  enviarWhatsappCarradaLote
};

