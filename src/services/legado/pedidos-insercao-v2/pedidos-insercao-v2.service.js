const produtoService = require('../../produto/produto.service');
const clientesService = require('../clientes/clientes.service');
const whatsapp = require('../../whatsapp/envio-whatsapp.service');
const controleWhatsapp = require('../../whatsapp/central-controle.service');

function getBridgeBaseUrl() {
  return (
    process.env.LEGADO_BRIDGE_URL ||
    process.env.LEGACY_FIREBIRD_API_URL ||
    ''
  ).replace(/\/$/, '');
}

function limparTexto(valor) {
  if (valor === undefined || valor === null) {
    return '';
  }

  return String(valor).trim();
}

function normalizarNumero(valor, nomeCampo) {
  const numero = Number(valor);

  if (!Number.isFinite(numero)) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return numero;
}

function normalizarInteiroPositivo(valor, nomeCampo) {
  const numero = Number(valor);

  if (!Number.isInteger(numero) || numero <= 0) {
    throw new Error(`Campo inválido: ${nomeCampo}`);
  }

  return numero;
}

async function resolverItemDoLegado(itemEntrada, indice, buscarProduto=produtoService.buscar) {
  const produtoId = itemEntrada?.produto_id ?? itemEntrada?.produtoId;

  if (produtoId === undefined || produtoId === null || String(produtoId).trim() === '') {
    const itemLegado = itemEntrada?.item;
    const descricao = limparTexto(itemEntrada?.descricao);

    if (!itemLegado || !descricao) {
      throw new Error(`Item ${indice + 1}: informe produto_id ou item/descricao do legado.`);
    }

    return {
      item: normalizarInteiroPositivo(itemLegado, `itens[${indice}].item`),
      descricao,
      quantidade: normalizarNumero(itemEntrada?.quantidade, `itens[${indice}].quantidade`),
      preco: normalizarNumero(itemEntrada?.preco, `itens[${indice}].preco`)
    };
  }

  const produto = await buscarProduto(produtoId);
  const itemLegado = produto?.item_legado;

  if (!itemLegado) {
    throw new Error(`Produto "${limparTexto(produto?.nome) || `ID ${produtoId}`}" está sem vínculo com item do legado.`);
  }

  return {
    item: normalizarInteiroPositivo(itemLegado, `itens[${indice}].produto_id`),
    descricao: limparTexto(produto?.nome) || `Produto ${produtoId}`,
    quantidade: normalizarNumero(itemEntrada?.quantidade, `itens[${indice}].quantidade`),
    preco: normalizarNumero(itemEntrada?.preco, `itens[${indice}].preco`)
  };
}

async function prepararPayloadLegado(payload = {}, buscarProduto=produtoService.buscar) {
  const itensEntrada = Array.isArray(payload?.itens) ? payload.itens : [];

  if (!itensEntrada.length) {
    throw new Error('Informe ao menos 1 item para o pedido.');
  }

  const itens = [];

  for (let i = 0; i < itensEntrada.length; i += 1) {
    const itemResolvido = await resolverItemDoLegado(itensEntrada[i], i, buscarProduto);

    if (itemResolvido.quantidade <= 0) {
      throw new Error(`Item ${i + 1}: quantidade deve ser maior que zero.`);
    }

    if (itemResolvido.preco < 0) {
      throw new Error(`Item ${i + 1}: preço não pode ser negativo.`);
    }

    itens.push(itemResolvido);
  }

    const carradaCodigoBruto = payload?.carrada_codigo ?? payload?.carradaCodigo ?? null;
  const carradaCodigo =
    carradaCodigoBruto === undefined || carradaCodigoBruto === null || String(carradaCodigoBruto).trim() === ''
      ? null
      : normalizarInteiroPositivo(carradaCodigoBruto, 'carrada_codigo');

  return {
    data: payload?.data,
    favorecido: payload?.favorecido,
    obs: payload?.obs,
    vendedor: payload?.vendedor,
    volumes: payload?.volumes,
    total: payload?.total,
    carrada_codigo: carradaCodigo,
    itens
  };
}


const ATRASO_PEDIDO_DETALHADO_MS = 10_000;

function telefoneDoCliente(cliente) {
  return limparTexto(cliente?.telefonePrincipal || cliente?.telefone1 || cliente?.telefone)
    .replace(/\D+/g, '');
}

// O segundo aviso é independente da requisição de salvamento. A leitura é
// exclusivamente nativa do PostgreSQL e o destinatário é reconfirmado antes
// do envio, para não revelar itens e preços após cancelamento/troca de cliente.
function agendarPedidoDetalhado({ favorecido, numeroPedido, idMestre, telefone }) {
  const id = Number(idMestre);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  setTimeout(async () => {
    try {
      const detalhe = await require('../../pedidos/pedidos-v2-leitura.service').consultarDetalheNativo(id);
      if (!detalhe || detalhe.origemPostgresV2 !== true ||
          Number(detalhe.idMestre) !== id ||
          Number(detalhe.numero) !== Number(numeroPedido) ||
          Number(detalhe.cliente?.favorecido) !== Number(favorecido) ||
          limparTexto(detalhe.situacao).toUpperCase() !== 'N' ||
          detalhe.dataCancelamento || !detalhe.itens?.length) {
        console.warn('[pedidos-v2] Pedido detalhado não enviado: identidade ou situação inválida.');
        return;
      }

      const clienteAtual = await clientesService.buscarCliente(favorecido);
      if (telefoneDoCliente(clienteAtual) !== telefone) {
        console.warn('[pedidos-v2] Pedido detalhado não enviado: telefone alterado.');
        return;
      }

      const { montarMensagem } = require('../../../../public/js/pedido-mensagem-whatsapp');
      const mensagem = montarMensagem(detalhe);
      if (!mensagem) return;
      await controleWhatsapp.comFuncionalidade('pedidos_texto', () =>
        whatsapp.enviarMensagem({ telefone, mensagem })
      );
    } catch {
      // Nunca regravar o pedido, reenviar automaticamente após resultado
      // incerto ou registrar detalhes/credenciais do transporte.
      console.warn('[pedidos-v2] Pedido detalhado não enviado ou resultado incerto.');
    }
  }, ATRASO_PEDIDO_DETALHADO_MS);
  return true;
}

// Reutilizada pela tela e pelas integrações que autorizam o aviso automático.
// O envio ocorre somente após a confirmação do vínculo e da gravação.
async function notificarEntradaCarrada({ favorecido, numeroPedido, carrada, idMestrePostgres }) {
  try {
    const cliente = await clientesService.buscarCliente(favorecido);
    if (!cliente) return { status: 'nao_enviado', motivo: 'cliente_nao_encontrado' };
    const telefone = telefoneDoCliente(cliente);
    if (!telefone) return { status: 'nao_enviado', motivo: 'sem_telefone' };
    const { montarMensagemEntradaCarrada } = require('./mensagem-entrada-carrada');
    const mensagem = montarMensagemEntradaCarrada({ cliente, numeroPedido, carrada });

    // A tela antes enviava a mesma mensagem via /api/whatsapp/enviar-pedido,
    // que aplica a funcionalidade pedidos_texto.
    await controleWhatsapp.comFuncionalidade('pedidos_texto', () =>
      whatsapp.enviarMensagem({ telefone, mensagem })
    );
    const agendado = idMestrePostgres != null && agendarPedidoDetalhado({
      favorecido, numeroPedido, idMestre: idMestrePostgres, telefone
    });
    return {
      status: 'aceito_pelo_provedor',
      ...(agendado ? { pedidoDetalhado: { status: 'agendado', atrasoSegundos: 10 } } : {})
    };
  } catch (error) {
    if (error?.codigo === 'WHATSAPP_ENVIO_DESATIVADO') {
      return { status: 'nao_enviado', motivo: 'envio_bloqueado_central' };
    }
    // Pedido já foi gravado: falha ou resultado incerto no WhatsApp não
    // pode induzir nova tentativa de gravar nem reenviar automaticamente.
    // Erros do transporte podem conter URL de provedor e credenciais no caminho.
    // O retorno do pedido expõe somente um motivo estável, sem a mensagem bruta.
    return { status: 'resultado_incerto', motivo: 'falha_ou_resultado_incerto_no_aviso_whatsapp' };
  }
}

async function inserirPedido(payload) {
  if (process.env.PEDIDOS_V2_ESCRITA === '1') return inserirPedidoPostgres(payload);
  require('../postgres-leitura/dispatcher').assertReadOnly('POST', '/api/pedidos-insercao-v2');
  const baseUrl = getBridgeBaseUrl();

  if (!baseUrl) {
    const erro = new Error('LEGADO_BRIDGE_URL ou LEGACY_FIREBIRD_API_URL não configurada.');
    erro.pedidoNaoGravado = true;
    throw erro;
  }

  let payloadLegado;
  try {
    payloadLegado = await prepararPayloadLegado(payload);
  } catch (error) {
    error.pedidoNaoGravado = true;
    throw error;
  }
  const valorEmbutidoService = payload?.valorEmbutido !== undefined && payload?.valorEmbutido !== null
    ? require('../pedido/valor-embutido.service') : null;
  const operacao = valorEmbutidoService
    ? await valorEmbutidoService.prepararOperacao({ valorEmbutido: payload.valorEmbutido, itens: payloadLegado.itens })
    : null;
  if (operacao) {
    // O total acompanha os preços conferidos, incluindo o acréscimo uniforme
    // arredondado para cima em cada unidade.
    payloadLegado.total = operacao.itens.reduce((soma, item) =>
      soma + Math.round(item.preco * 100) * item.quantidade, 0) / 100;
  }

  let data;
  try {
    const response = await fetch(`${baseUrl}/api/pedidos-insercao-v2`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payloadLegado)
    });

    data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data?.detalhe || data?.erro || `Falha HTTP ${response.status}`);
    }
    if (operacao && !data?.pedido) throw new Error('O bridge não retornou o pedido salvo.');
  } catch (error) {
    if (!operacao) throw error;
    await valorEmbutidoService.marcarIncerto(operacao);
    return valorEmbutidoService.resultadoIncerto(operacao);
  }

  if (operacao) {
    const resultadoValor = await valorEmbutidoService.concluirOperacao(operacao, data.pedido);
    data = { ...data, ...resultadoValor, pedido: { ...data.pedido, valorEmbutido: resultadoValor.valorEmbutido } };
  }

  // O frontend e as integrações podem solicitar explicitamente o aviso automático;
  // outras integrações que já chamavam este serviço não mudam de comportamento.
  if (payload?.aviso_whatsapp_carrada === true) {
    const carrada = data?.carradaVinculada;
    const numero = limparTexto(data?.pedido?.numero);
    const avisoWhatsappCarrada = carrada?.sucesso === true && numero
      ? await notificarEntradaCarrada({ favorecido: payloadLegado.favorecido, numeroPedido: numero, carrada })
      : { status: 'nao_enviado', motivo: 'carrada_nao_vinculada' };
    return { ...data, avisoWhatsappCarrada };
  }

  return data;
}

// A requisição, o pedido, os itens, o vínculo e o comprovante são gravados
// no mesmo COMMIT. Não há nova consulta ao cadastro em um reenvio confirmado.
async function prepararPayloadPostgres(c,payload){
  if(process.env.PEDIDOS_V2_PROJECAO!=='1')throw Object.assign(new Error('A projeção V2 de pedidos ainda não está habilitada. Nenhum pedido gravado.'),{isValidation:true});
  const carrada=payload?.carrada_codigo??payload?.carradaCodigo;
  if(carrada!=null&&String(carrada).trim()!==''&&process.env.CARRADAS_V2_ESCRITA!=='1')throw Object.assign(new Error('Escrita de carradas ainda não habilitada. Nenhum pedido gravado.'),{isValidation:true});
  try{
    return await prepararPayloadLegado(payload,async id=>{
      const n=Number(id);
      if(!Number.isSafeInteger(n)||n<=0)throw new Error('Produto inválido.');
      const r=await c.query('SELECT id,nome,item_legado FROM public.produtos WHERE id=$1 AND ativo=true FOR SHARE',[n]);
      if(r.rowCount!==1)throw new Error('Produto ativo não encontrado.');
      return r.rows[0];
    });
  }catch(e){if(!e.code)e.isValidation=true;throw e;}
}
function respostaPostgres(resultado){
  const pedido={...resultado.pedido,numero:String(resultado.pedido.numero).padStart(7,'0'),idMestre:resultado.pedido.saidaCompat,saida:resultado.pedido.saidaCompat,empresa:-1,pdv:0,valorEmbutido:resultado.valorEmbutido};
  return {success:true,pedido,carradaVinculada:resultado.carradaVinculada,reutilizada:resultado.reutilizada===true};
}
async function inserirPedidoPostgres(payload) {
  const resultado=await require('../../pedidos/pedidos-escrita.service').inserirComRequisicao(payload,prepararPayloadPostgres);
  const resposta=respostaPostgres(resultado),{pedido,carradaVinculada}=resposta;
  if(payload?.aviso_whatsapp_carrada===true){
    resposta.avisoWhatsappCarrada=resultado.reutilizada
      ? {status:'nao_enviado',motivo:'pedido_ja_gravado_aviso_nao_reenviado'}
      : carradaVinculada?.sucesso===true
      ? await notificarEntradaCarrada({favorecido:pedido.favorecido,numeroPedido:pedido.numero,carrada:carradaVinculada,idMestrePostgres:pedido.idMestre})
      : {status:'nao_enviado',motivo:'carrada_nao_vinculada'};
  }
  return resposta;
}
async function consultarPedidoPorRequisicao(payload){
  const r=await require('../../pedidos/pedidos-escrita.service').consultarInsercao(payload);
  return r?respostaPostgres(r):null;
}
module.exports = { inserirPedido, consultarPedidoPorRequisicao };
