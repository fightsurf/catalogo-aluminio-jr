const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');
const botEvents = require('./src/services/bot/botEvents');
const { authRoutes, requireAuth, isAuthenticated } = require('./src/middlewares/adminAuth.middleware');
const avnUsuarioRoutes = require('./src/routes/avn/avn-usuario.routes');
const avnSistemaRoutes = require('./src/routes/avn/avn-sistema.routes');
const avnHealthRoutes = require('./src/routes/avn/avn-health.routes');
const avnSyncRoutes = require('./src/routes/avn/avn-sync.routes');

// =====================================================
// 📦 IMPORTAÇÃO DE ROTAS MODULARES
// =====================================================
const pedidosLegadoPageRoutes = require('./src/routes/legado/pedido/pedidosLegadoPage.routes');
const pedidosLegadoRoutes = require('./src/routes/legado/pedido/pedidosLegado.routes');
const clientesLegadoRoutes = require('./src/routes/legado/clientes/clientes.routes');
const clientesLegadoViewRoutes = require('./src/routes/legado/clientes/clientes.view.routes');
const pedidosClienteApiRoutes = require('./src/routes/legado/pedidos-cliente/pedidos-cliente.routes');
const pedidosClienteViewRoutes = require('./src/routes/legado/pedidos-cliente/pedidos-cliente.view.routes');
const pedidosInsercaoLegadoRoutes = require('./src/routes/legado/pedidos-insercao/pedidos-insercao.routes');
const pedidosInsercaoLegadoViewRoutes = require('./src/routes/legado/pedidos-insercao/pedidos-insercao.view.routes');
const itensLegadoRoutes = require('./src/routes/legado/itens/itens.routes');
const itensLegadoViewRoutes = require('./src/routes/legado/itens/itens.view.routes');
const carradasLegadoRoutes = require('./src/routes/legado/carradas/carradas.routes');
const carradasLegadoViewRoutes = require('./src/routes/legado/carradas/carradas.view.routes');
const carradasProgressoLegadoRoutes = require('./src/routes/legado/carradas-progresso/carradas-progresso.routes');
const progressoNotificacoesConfigRoutes = require('./src/routes/legado/carradas-progresso/progresso-notificacoes-config.routes');
const semanasLegadoRoutes = require('./src/routes/legado/semanas/semanas.routes');
const semanasLegadoViewRoutes = require('./src/routes/legado/semanas/semanas.view.routes');
const pagamentosLegadoRoutes = require('./src/routes/legado/pagamentos/pagamentos.routes');
const pagamentosLegadoViewRoutes = require('./src/routes/legado/pagamentos/pagamentos.view.routes');
const chequesLegadoRoutes = require('./src/routes/legado/cheques/cheques.routes');
const chequesLegadoViewRoutes = require('./src/routes/legado/cheques/cheques.view.routes');
const clientesCreditosLegadoRoutes = require('./src/routes/legado/clientes-creditos/clientes-creditos.routes');
const clientesCreditosLegadoViewRoutes = require('./src/routes/legado/clientes-creditos/clientes-creditos.view.routes');
const vendedoresLegadoRoutes = require('./src/routes/legado/vendedores/vendedores.routes');
const vendedoresLegadoViewRoutes = require('./src/routes/legado/vendedores/vendedores.view.routes');
const dashboardPedidosLegadoRoutes = require('./src/routes/legado/dashboard-pedidos/dashboard-pedidos.routes');
const dashboardPedidosLegadoViewRoutes = require('./src/routes/legado/dashboard-pedidos/dashboard-pedidos.view.routes');
const pedidosRelatorioViewRoutes = require('./src/routes/legado/pedidos-relatorio/pedidos-relatorio.view.routes');

const botAutonomiaService = require('./src/services/bot/botAutonomia.services');
const whatsappControle = require('./src/services/whatsapp/central-controle.service');
const whatsappCentralRoutes = require('./src/routes/whatsapp/central-controle.routes');
const botAutonomiaRoutes = require('./src/routes/bot/botAutonomia.routes');

const transportadorasRoutes = require('./src/routes/logistica/transportadorasRoutes');
const agenciasRecebimentoRoutes = require('./src/routes/logistica/agenciasRecebimentoRoutes');
const logisticaRoutes = require('./src/routes/logistica/logisticaRoutes');
const importacaoExcursoesRoutes = require('./src/routes/logistica/importacaoExcursoesRoutes');
const importacaoCidadesRoutes = require('./src/routes/logistica/importacaoCidadesRoutes');
const mcpLogisticaRoutes = require('./src/routes/integracao/mcpLogistica.routes');
const mcpClientesRoutes = require('./src/routes/integracao/mcpClientes.routes');
const mcpClientesOAuthRoutes = require('./src/routes/integracao/mcpClientesOAuth.routes');

const funcionarioRoutes = require('./src/routes/funcionario/funcionario.routes');
const fornecedorRoutes = require('./src/routes/fornecedor/fornecedor.routes');
const produtoRoutes = require('./src/routes/produto/produto.routes');
const assistenteProdutosRoutes = require('./src/routes/assistente/assistente-produtos.routes');
const assistenteCatalogoRoutes = require('./src/routes/assistente/assistente-catalogo.routes');
const assistentePedidosRoutes = require('./src/routes/assistente-pedidos/assistente-pedidos.routes');
const produtoCategoriaRoutes = require('./src/routes/produtoCategoria/produtoCategoria.routes');
const insumoCategoriaRoutes = require('./src/routes/insumoCategoria/insumoCategoria.routes');
const insumoRoutes = require('./src/routes/insumo/insumo.routes');
const insumoDiscoRoutes = require('./src/routes/insumoDisco/insumoDisco.routes');
const insumoFornecedorRoutes = require('./src/routes/insumoFornecedor/insumoFornecedor.routes');
const pedidoFornecedorRoutes = require('./src/routes/pedidoFornecedor/pedidoFornecedor.routes');
const produtoComposicaoRoutes = require('./src/routes/produtoComposicao/produtoComposicao.routes');
const produtoResumoCustoRoutes = require('./src/routes/produtoResumoCusto/produtoResumoCusto.routes');
const volumeRoutes = require('./src/routes/volume/volume.routes');
const adminVolumeRoutes = require('./src/routes/volume/adminVolume.routes');
const prestacaoContasRoutes = require('./src/routes/prestacao_contas/prestacao_contas.routes');
const saidaCategoriaRoutes = require('./src/routes/saidas/saidaCategoria.routes');
const saidaItemRoutes = require('./src/routes/saidas/saidaItem.routes');
const saidaRoutes = require('./src/routes/saidas/saida.routes');
const fechamentoMensalRoutes = require('./src/routes/fechamento-mensal/fechamento-mensal.routes');

const botRoutes = require('./src/routes/bot/bot.routes');
const botAdminRoutes = require('./src/routes/bot/bot.admin.routes');
const executarIntencaoRoutes = require('./src/routes/bot/executar-intencao.routes');
const botContatosRoutes = require('./src/routes/bot/botContatos.routes');
const botIntencoesRoutes = require('./src/routes/bot/botIntencoes.routes');
const classificadorIntencaoRoutes = require('./src/routes/bot/classificadorIntencao.routes');
const botFluxoRoutes = require('./src/routes/bot/botFluxo.routes');
const relatorioAcrescimoApiRoutes = require('./src/routes/vendas/relatorio-acrescimo.routes');
const relatorioAcrescimoViewRoutes = require('./src/routes/vendas/relatorio-acrescimo.view.routes');
const performanceVendasApiRoutes = require('./src/routes/vendas/performance-vendas.routes');
const performanceVendasViewRoutes = require('./src/routes/vendas/performance-vendas.view.routes');
const performanceExpedicaoApiRoutes = require('./src/routes/vendas/performance-expedicao.routes');
const performanceExpedicaoViewRoutes = require('./src/routes/vendas/performance-expedicao.view.routes');
const termometroVendasApiRoutes = require('./src/routes/vendas/termometro-vendas.routes');
const termometroVendasViewRoutes = require('./src/routes/vendas/termometro-vendas.view.routes');
const sqlTerminalApiRoutes = require('./src/routes/admin/sql-terminal.routes');
const sqlTerminalViewRoutes = require('./src/routes/admin/sql-terminal.view.routes');
const pedidosInsercaoLegadoV2Routes = require('./src/routes/legado/pedidos-insercao-v2/pedidos-insercao-v2.routes');
const promocaoPosVendaRoutes = require('./src/routes/legado/pedidos-insercao-v2/promocao-posvenda.routes');
const promocaoPosVendaService = require('./src/services/legado/pedidos-insercao-v2/promocao-posvenda.service');
const pedidosInsercaoLegadoV2ViewRoutes = require('./src/routes/legado/pedidos-insercao-v2/pedidos-insercao-v2.view.routes');
const pedidosInsercaoMobileViewRoutes = require('./src/routes/legado/pedidos-insercao-mobile/pedidos-insercao-mobile.view.routes');
const malaDiretaRoutes = require('./src/routes/mala-direta/mala-direta.routes');
const malaDiretaService = require('./src/services/mala-direta/mala-direta.service');
const envioWhatsappRoutes = require('./src/routes/whatsapp/envio-whatsapp.routes');
const zapiWebhookRecebimentoRoutes = require('./src/routes/whatsapp/zapi-webhook-recebimento.routes');
const transcricoesPilotoRoutes = require('./src/routes/whatsapp/transcricoes-piloto.routes');
const elevenlabsJrRoutes = require('./src/routes/whatsapp/elevenlabs-jr.routes');
const envioWhatsappViewRoutes = require('./src/routes/whatsapp/envio-whatsapp.view.routes');
const statusWhatsappRoutes = require('./src/routes/whatsapp/status-whatsapp.routes');
const statusWhatsappViewRoutes = require('./src/routes/whatsapp/status-whatsapp.view.routes');
const relatorioFotosWhatsappRoutes = require('./src/routes/whatsapp/relatorio-fotos-whatsapp.routes');
const relatorioFotosWhatsappViewRoutes = require('./src/routes/whatsapp/relatorio-fotos-whatsapp.view.routes');
const relatoriosWhatsappRoutes = require('./src/routes/whatsapp/relatorios-recebidos.routes');
const relatoriosWhatsappViewRoutes = require('./src/routes/whatsapp/relatorios-recebidos.view.routes');
const hubRoutes = require('./src/routes/hub/hub.routes');
const ofertasRoutes = require('./src/routes/ofertas/ofertas.routes');
const ofertasViewRoutes = require('./src/routes/ofertas/ofertas.view.routes');
const statusVideosRoutes = require('./src/routes/status-videos/status-videos.routes');
const statusVideosViewRoutes = require('./src/routes/status-videos/status-videos.view.routes');
const republicadorYoutubeRoutes = require('./src/routes/marketing/republicador-youtube.routes');
const centralPublicacoesRoutes = require('./src/routes/marketing/central-publicacoes.routes');
const tiktokPilotoRoutes = require('./src/routes/marketing/tiktok-piloto.routes');
const sistemaRoutes = require('./src/routes/sistema/sistema.routes');
const perfisPrecoRoutes = require('./src/routes/perfis-preco/perfisPreco.routes');

// Projeto demonstrativo Mirian (isolado do sistema da fábrica)
const mirianApiRoutes = require('./mirian/routes/mirian.api.routes');
const mirianViewRoutes = require('./mirian/routes/mirian.view.routes');


const app = express();
app.set('trust proxy', 1);
// A assinatura da Amazon precisa do corpo original, antes de express.json().
if (process.env.AVN_ALEXA_ATIVA === '1') {
  require('./alexa/servidor').instalar(app, {
    requireAuth, pool: require('./db/connection'), ffmpeg: require('ffmpeg-static')
  });
}

// =====================================================
// 🔧 MIDDLEWARES
// =====================================================
app.use('/api/whatsapp/mala-direta', express.json({ limit: '32mb' })); // Sequências com várias fotos compactadas (limite verificado no serviço).
app.use('/api/whatsapp/webhook', express.json({ limit: '1mb' }));
// Health Connect: lotes do sincronizador podem ultrapassar o limite JSON padrão (100 KB).
// Aplicar o limite ampliado somente à API de sincronização, antes do parser global.
app.use('/api/avn/health/sync', express.json({ limit: '1mb' }));
app.use('/api/avn/treinos-mobile/sono', express.json({ limit: '1mb' }));
// A programação de circuitos inclui uma ocorrência por exercício e por volta.
app.use('/avn/sistema/api/treinos/mobile/web/execucoes', requireAuth, express.json({ limit: '8mb' }));
// Importacao de planilhas autorizadas: limite ampliado somente nesta API autenticada.
app.use('/api/logistica/importacao-modacenter', requireAuth, express.json({ limit: '2mb' }));
app.use('/api/logistica/transportadoras/:id/importacao-cidades', requireAuth, express.json({ limit: '256kb' }));
app.use('/mcp/clientes', express.json({ limit: '256kb' }));
// O mapa tem parser próprio para diagramas grandes, depois do login administrativo.
const maquinaPool = require('./db/connection');
const mapasAPI = require('./src/routes/maquinas/mapa-fios.routes')(maquinaPool);
app.use('/api/maquinas', requireAuth, mapasAPI);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(authRoutes);
// Identifica o módulo de origem dos envios para aplicar o botão ON/OFF no transporte.
app.use(whatsappControle.middleware);
// AVN: aplicativo pessoal de avaliação física (acesso administrativo obrigatório)
app.use('/api/avn/usuarios', requireAuth, avnUsuarioRoutes);
app.get('/avn/usuarios', requireAuth, (_req, res) => res.sendFile(path.join(__dirname, 'views/avn/usuarios.html')));
// Central AVN independente: a fábrica continua em /sistema.
app.get('/avn', requireAuth, (_req, res) => res.sendFile(path.join(__dirname, 'views/avn/index.html')));
app.use('/avn/sistema', requireAuth, avnSistemaRoutes);
// AVN: painéis e API de saúde, todas as rotas exigem autenticação administrativa.
app.use('/api/avn/health/sync', avnSyncRoutes);
app.use('/api/avn/treinos-mobile', require('./src/routes/avn/avn-treino-mobile.routes').mobile);
app.use('/api/avn/health', requireAuth, avnHealthRoutes);
app.get('/avn/evolucao-corporal', requireAuth, (_req,res)=>res.sendFile(path.join(__dirname,'views/avn/evolucao-corporal.html')));
app.get('/avn/gastos-caloricos', requireAuth, (_req,res)=>res.sendFile(path.join(__dirname,'views/avn/gastos-caloricos.html')));
app.get('/maquinas', requireAuth, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'views/maquinas/index.html'));
});
app.get('/maquinas/:maquinaId/diagramas/:diagramaId', requireAuth, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'views/maquinas/editor.html'));
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/prestacao_contas', express.static(path.join(__dirname, 'views', 'prestacao_contas')));

// Arquivos estáticos exclusivos do Projeto Mirian
app.use('/mirian/assets', express.static(path.join(__dirname, 'mirian', 'public')));

// =====================================================
// 📡 APIs
// =====================================================
app.use('/api/legado', pedidosLegadoRoutes);
app.use('/', pedidosLegadoPageRoutes);
app.use('/api/legado/clientes', clientesLegadoRoutes);
app.use('/legado/clientes', clientesLegadoViewRoutes);
app.use('/api/legado/pedidos-cliente', pedidosClienteApiRoutes);
app.use('/pedidos-cliente', pedidosClienteViewRoutes);
app.get('/legado/pedidos-cliente', (req, res) => {
  const inicio = req.originalUrl.indexOf('?');
  return res.redirect(308, '/pedidos-cliente' + (inicio < 0 ? '' : req.originalUrl.slice(inicio)));
});
app.use('/api/legado/pedidos-insercao', pedidosInsercaoLegadoRoutes);
app.use('/legado/pedidos-insercao', pedidosInsercaoLegadoViewRoutes);
app.use('/api/legado/itens', itensLegadoRoutes);
app.use('/legado/itens', requireAuth, itensLegadoViewRoutes);
app.use('/api/legado/carradas', carradasLegadoRoutes);
app.use('/api/legado/progresso-configuracoes', progressoNotificacoesConfigRoutes);
app.use('/api/legado/carradas-progresso', carradasProgressoLegadoRoutes);
app.use('/carradas', carradasLegadoViewRoutes);
app.use('/legado/carradas', (req, res) => res.redirect(308, `/carradas${req.url === '/' ? '' : req.url}`));
app.use('/api/legado/semanas', semanasLegadoRoutes);
app.use('/legado/semanas', semanasLegadoViewRoutes);
app.use('/api/legado/pagamentos', pagamentosLegadoRoutes);
app.use('/pagamentos', pagamentosLegadoViewRoutes);
app.use('/legado/pagamentos', (req, res) => {
  const sufixo = req.url === '/' ? '' : req.url.startsWith('/?') ? req.url.slice(1) : req.url;
  return res.redirect(308, `/pagamentos${sufixo}`);
});
app.use('/api/legado/cheques', chequesLegadoRoutes);
app.get('/cheques/controle', require('./src/controllers/legado/cheques/cheques.view.controller').abrirControleCheques);
app.get('/cheques/controle/preparar', require('./src/controllers/legado/cheques/cheques.view.controller').abrirControleCheques);
app.get('/cheques/controle/localizar', requireAuth, require('./src/controllers/legado/cheques/cheques.view.controller').abrirLocalizarCheques);
app.get('/legado/cheques/controle', (req, res) => {
  const inicio = req.originalUrl.indexOf('?');
  return res.redirect(308, '/cheques/controle' + (inicio < 0 ? '' : req.originalUrl.slice(inicio)));
});
app.get('/legado/cheques/controle/preparar', (req, res) => {
  const inicio = req.originalUrl.indexOf('?');
  return res.redirect(308, '/cheques/controle/preparar' + (inicio < 0 ? '' : req.originalUrl.slice(inicio)));
});
app.use('/legado/cheques', chequesLegadoViewRoutes);
app.use('/api/legado/clientes-creditos', clientesCreditosLegadoRoutes);
app.get('/clientes-creditos/extrato', require('./src/controllers/legado/clientes-creditos/clientes-creditos.view.controller').abrirExtrato);
app.get('/legado/clientes-creditos/extrato', (req, res) => {
  const inicio = req.originalUrl.indexOf('?');
  return res.redirect(308, '/clientes-creditos/extrato' + (inicio < 0 ? '' : req.originalUrl.slice(inicio)));
});
app.use('/legado/clientes-creditos', clientesCreditosLegadoViewRoutes);
app.use('/api/legado/vendedores', vendedoresLegadoRoutes);
app.use('/legado/vendedores', vendedoresLegadoViewRoutes);
app.use('/api/legado/dashboard-pedidos', dashboardPedidosLegadoRoutes);
app.use('/legado/dashboard-pedidos', dashboardPedidosLegadoViewRoutes);
app.use('/legado/pedidos-relatorio', pedidosRelatorioViewRoutes);
app.use('/api/vendas', relatorioAcrescimoApiRoutes);
app.use('/api/vendas', performanceVendasApiRoutes);
app.use('/api/vendas', performanceExpedicaoApiRoutes);
app.use('/api/vendas', termometroVendasApiRoutes);
app.use('/vendas', relatorioAcrescimoViewRoutes);
app.use('/vendas', performanceVendasViewRoutes);
app.use('/vendas', performanceExpedicaoViewRoutes);
app.use('/vendas', termometroVendasViewRoutes);
app.use('/api/admin/sql-terminal', requireAuth, sqlTerminalApiRoutes);
app.use('/admin/sql-terminal', requireAuth, sqlTerminalViewRoutes);
app.use('/api/admin/migracao-firebird', requireAuth, require('./src/routes/admin/migracao-firebird.routes'));
app.get('/admin/migracao-firebird', requireAuth, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'views/admin/migracao-firebird.html'));
});

app.use('/bot/autonomia', botAutonomiaRoutes);
app.use('/api/produtos-categorias', produtoCategoriaRoutes);
app.use('/api/insumos-categorias', insumoCategoriaRoutes);
app.use('/api/insumos', insumoRoutes);
app.use('/api/insumos-discos', insumoDiscoRoutes);
app.use('/api/insumos-fornecedores', insumoFornecedorRoutes);
app.use('/api/pedidos-fornecedores', pedidoFornecedorRoutes);
app.use('/api/produtos-composicoes', produtoComposicaoRoutes);
app.use('/api/produtos-resumo-custos', produtoResumoCustoRoutes);
app.use('/api/produtos', produtoRoutes);
app.use('/api/perfis-preco', perfisPrecoRoutes);
app.use('/api/assistente/produtos', assistenteProdutosRoutes);
app.use('/api/assistente/catalogo', assistenteCatalogoRoutes);
app.use('/api/assistente-pedidos', assistentePedidosRoutes);
app.use('/api/logistica/importacao-modacenter', requireAuth, importacaoExcursoesRoutes);
app.use('/api/logistica/transportadoras/:id/importacao-cidades', importacaoCidadesRoutes);
app.use('/api/transportadoras', transportadorasRoutes);
app.use('/api/agencias-recebimento', agenciasRecebimentoRoutes);
app.use('/api/logistica', logisticaRoutes);
// MCP temporariamente sem autenticação: apenas consultas filtradas, sem contatos ou gravação.
app.use('/mcp', mcpLogisticaRoutes);
// MCP de clientes: endpoints isolados, desativados até habilitação no Render.
app.use(mcpClientesOAuthRoutes);
app.use('/mcp/clientes', mcpClientesRoutes);
app.use('/api/funcionarios', funcionarioRoutes);
app.use('/api/salarios', require('./src/routes/funcionario/salarios.routes'));
app.use('/api/fornecedores', fornecedorRoutes);
app.use('/api/admin/migracao-fornecedores', requireAuth, require('./src/routes/fornecedor/migracao.routes'));
app.get('/admin-fornecedores/migracao', requireAuth, (_req,res)=>res.sendFile(path.join(__dirname,'views/fornecedor/migracao.html')));
// Compras de insumos: APIs privadas, incluindo upload efêmero de fotos.
app.use('/api/compras', requireAuth, require('./src/routes/compras/compras.routes'));
// Preparação fiscal autenticada: rascunhos isolados; a análise de XML não grava notas.
app.use('/api/fiscal/clientes', requireAuth, require('./src/routes/fiscal/clientes.routes'));
app.use('/api/fiscal/nfe/preparacao', requireAuth, require('./src/routes/fiscal/preparacao.routes'));
app.use('/api/fiscal/nfe/rascunho', requireAuth, require('./src/routes/fiscal/rascunho.routes'));
app.use('/api/fiscal/nfe/certificado', requireAuth, require('./src/routes/fiscal/certificado.routes'));
app.use('/api/fiscal/nfe', requireAuth, require('./src/routes/fiscal/nfe.routes'));
app.use('/api/volume', volumeRoutes);
app.use('/api/admin-volume', adminVolumeRoutes);
app.use('/api/prestacoes', prestacaoContasRoutes);
app.use('/api/saidas-categorias', saidaCategoriaRoutes);
app.use('/api/saidas-itens', saidaItemRoutes);
app.use('/api/saidas', saidaRoutes);
app.use('/api/fechamento-mensal', fechamentoMensalRoutes);
app.use('/api/legado/pedidos-insercao-v2', pedidosInsercaoLegadoV2Routes);
app.use('/api/legado/pedidos-insercao-v2/promocao-posvenda', promocaoPosVendaRoutes);
app.use('/pedidos-insercao-v2', pedidosInsercaoLegadoV2ViewRoutes);
app.use('/legado/pedidos-insercao-v2', (req, res) => res.redirect(308, req.originalUrl.replace(/^\/legado\/pedidos-insercao-v2(?=\/|\?|$)/, '/pedidos-insercao-v2')));
app.use('/legado/pedidos-insercao-mobile', pedidosInsercaoMobileViewRoutes);
app.use('/api/whatsapp', envioWhatsappRoutes);
// Central administrativa de configuração de envios e monitoramento.
app.use('/whatsapp/central-controle', whatsappCentralRoutes);
// Recebimento direto da Z-API: somente registra mensagens, sem respostas automáticas.
app.use('/api/whatsapp/webhook', zapiWebhookRecebimentoRoutes);
// Piloto privado: apenas exibe transcrições de áudios autorizados.
app.use('/whatsapp/transcricoes', transcricoesPilotoRoutes);
// Integração de teste: somente administrador autenticado, sem webhooks públicos.
app.use('/api/whatsapp/elevenlabs-jr', requireAuth, elevenlabsJrRoutes);
app.get('/whatsapp/elevenlabs-jr', requireAuth, (req,res) => res.sendFile(path.join(__dirname, 'views/whatsapp/elevenlabs-jr.html')));
app.use('/api/whatsapp/mala-direta', malaDiretaRoutes);
app.get('/whatsapp/mala-direta', requireAuth, (req,res)=>res.sendFile(path.join(__dirname,'views/whatsapp/mala-direta.html')));
app.use('/whatsapp', envioWhatsappViewRoutes);
app.use('/api/whatsapp/status', statusWhatsappRoutes);
app.use('/whatsapp', statusWhatsappViewRoutes);
app.use('/api/whatsapp/relatorio-fotos', relatorioFotosWhatsappRoutes);
app.use('/whatsapp', requireAuth, relatorioFotosWhatsappViewRoutes);
app.use('/api/whatsapp/relatorios', relatoriosWhatsappRoutes);
app.use('/whatsapp', requireAuth, relatoriosWhatsappViewRoutes);
app.use('/hub', hubRoutes);
app.use('/api/ofertas', ofertasRoutes);
app.use('/', ofertasViewRoutes);
app.use('/api/status-videos', statusVideosRoutes);
app.use('/status-videos', statusVideosViewRoutes);
// Republicador YouTube: somente administrador. Os publicadores existentes permanecem inalterados.
app.get('/marketing/republicador-youtube', requireAuth, (_req, res) => res.sendFile(path.join(__dirname, 'views/marketing/republicador-youtube.html')));
app.use('/marketing/republicador-youtube', republicadorYoutubeRoutes);
app.use('/marketing/central-publicacoes', centralPublicacoesRoutes);
// TikTok: piloto autenticado, upload via API oficial para revisao no app (sem publicacao direta).
app.use('/marketing/tiktok', tiktokPilotoRoutes);
app.use('/sistema', sistemaRoutes);

// Projeto Mirian: API e páginas isoladas pelo prefixo /mirian
app.use('/api/mirian', mirianApiRoutes);
app.use('/mirian', mirianViewRoutes);

app.use('/bot', botRoutes);
app.use('/bot/admin', botAdminRoutes);
app.use('/bot/admin', executarIntencaoRoutes);
app.use('/api/bot', botContatosRoutes);
app.use('/bot', botIntencoesRoutes);
app.use('/bot', classificadorIntencaoRoutes);
app.use('/bot/fluxo', botFluxoRoutes);

app.use('/bot-admin', requireAuth, express.static(path.join(__dirname, 'views', 'bot-admin')));

app.get('/bot/admin', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'bot-admin', 'index.html'));
});

// =====================================================
// 📦 ROTAS DE PÁGINAS (VIEWS)
// =====================================================

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'catalogo.html'));
});

app.get('/catalogo-celular', (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.query, 'perfil_venda')) res.set('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'views', 'catalogo-celular.html'));
});

/**
 * Link de apresentação: a mesma página mobile, com dados limitados no servidor.
 * Nenhuma informação de preço ou custos é enviada nesta resposta.
 */
const CATALOGO_APRESENTACAO_CODIGO = 'cn5H9uab2pUBzYMuhZLqo3F73T3y3O1X';
app.get(`/catalogo-celular/${CATALOGO_APRESENTACAO_CODIGO}/itens`, async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  try {
    const todos = await require('./src/services/produto/produto.service').listar({ apenasAtivos: true });
    const dados = todos.map(({ id, nome, categoria, categorias, foto, fotos }) =>
      ({ id, nome, categoria, categorias, foto, fotos }));
    res.json({ success: true, data: dados });
  } catch (erro) {
    console.error('[catalogo-apresentacao] Falha ao carregar produtos:', erro);
    res.status(500).json({ success: false, message: 'Erro ao carregar produtos.' });
  }
});
app.get(`/catalogo-celular/${CATALOGO_APRESENTACAO_CODIGO}`, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.sendFile(path.join(__dirname, 'views', 'catalogo-celular.html'));
});

app.get('/admin-1234', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'admin.html'));
});

app.get('/admin-perfis-precos', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'perfis-preco', 'admin.html'));
});

app.get('/admin-produtos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'produto', 'admin-produtos.html'));
});

app.get('/admin-produtos-perfis', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'produto', 'admin-produtos-perfis.html'));
});

app.get('/admin-insumos-categorias', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'insumoCategoria', 'admin-insumo-categoria.html'));
});

app.get('/admin-insumos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'insumo', 'admin-insumo.html'));
});

app.get('/admin-insumos-discos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'insumoDisco', 'admin-insumo-disco.html'));
});

app.get('/admin-insumos-fornecedores', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'insumoFornecedor', 'admin-insumo-fornecedor.html'));
});

app.get('/admin-pedido-fornecedor', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'pedidoFornecedor', 'admin-pedido-fornecedor.html'));
});

app.get('/admin-produtos-composicao', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'produtoComposicao', 'admin-produto-composicao.html'));
});

app.get('/admin-produtos-resumo-custos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'produtoResumoCusto', 'admin-produtos-resumo-custos.html'));
});

app.get('/kits-feirinha', (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.query, 'perfil_venda')) res.set('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'views', 'kits-feirinha.html'));
});

app.get('/kits-feirinha-retomar', (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.query, 'perfil_venda')) res.set('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'views', 'kits-feirinha-retomar.html'));
});

app.get('/orcamento', (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.query, 'perfil_venda')) res.set('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'views', 'orcamento.html'));
});

app.get('/orcamento-retomar', (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.query, 'perfil_venda')) res.set('Referrer-Policy', 'no-referrer');
  res.sendFile(path.join(__dirname, 'views', 'orcamento-retomar.html'));
});

app.get('/pedido/:token', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'assistente-pedidos', 'wizard.html'));
});

app.get('/admin-assistente-pedidos', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'assistente-pedidos', 'admin.html'));
});


app.get('/conversor-relatorios-venda', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'vendas', 'conversor-relatorios-venda.html'));
});

app.get('/combinador', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'combinador.html'));
});

// 🔥 LOGÍSTICA (MOVIDO PARA PASTA /logistica)

app.get('/admin-logistica/importacao-modacenter', requireAuth, (_req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'logistica', 'importacao-modacenter.html'));
});

app.get('/admin-logistica', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'logistica', 'logistica-admin.html'));
});

app.get('/admin-logistica/agencias', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'logistica', 'agencias-admin.html'));
});

app.get('/logistica-estado', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'logistica', 'logistica-estado.html'));
});

app.get('/frete', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'logistica', 'frete-bot.html'));
});

// 🔥 FUNCIONÁRIOS
app.get('/salarios', requireAuth, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'views', 'funcionario', 'salarios.html'));
});

app.get('/admin-funcionarios', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'funcionario', 'admin-funcionario.html'));
});

// NF-e: leitura de XML para preparação do emissor próprio.
app.get('/fiscal/nfe', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'views', 'fiscal', 'nfe.html'));
});
// 🔥 COMPRAS DE INSUMOS
app.get('/compras', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'compras', 'index.html'));
});
app.get('/compras/boletos', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'compras', 'boletos.html'));
});

// 🔥 FORNECEDORES
app.get('/admin-fornecedores', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'fornecedor', 'admin-fornecedor.html'));
});

// 🔥 FOTOS
app.get('/admin-fotos-1234', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'admin-fotos.html'));
});

// 🔥 VOLUME
app.get('/calcular-volumes', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'volume', 'volume.html'));
});

app.get('/admin-volume', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'volume', 'admin-volume.html'));
});

// 🔥 PRESTAÇÃO DE CONTAS
app.get('/prestacao-contas', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'prestacao_contas', 'prestacao.html'));
});


app.get('/prestacao-contas-saldos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'prestacao_contas', 'saldos.html'));
});

// 🔥 SAÍDAS DE DINHEIRO
app.get('/admin-saidas-categorias', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'admin-saida-categoria.html'));
});

app.get('/admin-saidas-itens', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'admin-saida-item.html'));
});

app.get('/admin-saidas', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'admin-saidas.html'));
});

app.get('/admin-saidas-consulta', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'admin-saidas-consulta.html'));
});

app.get('/admin-saidas-carne', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'admin-saidas-carne.html'));
});

app.get('/admin-saidas-boletos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'admin-saidas-boletos.html'));
});

app.get('/relatorio-saidas', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'saidas', 'relatorio-saidas.html'));
});

app.get('/fechamento-mensal', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'fechamento-mensal', 'fechamento-mensal.html'));
});

// 🔥 BOT
app.get('/bot/contatos', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'bot-admin', 'bot-contatos.html'));
});

app.get('/bot/intencoes-admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'views', 'bot-admin', 'bot-intencoes.html'));
});

app.get('/bot/fluxo', (req, res) => {
  res.redirect(302, '/bot/intencoes-admin');
});

// =====================================================
// 🚀 SERVER
// =====================================================

const PORT = process.env.PORT || 10000;

// Criar índices ao iniciar
const botAdminService = require('./src/services/bot/bot.admin.service');
botAdminService.criarIndices().catch(err =>
  console.warn('⚠️  Índices bot (não crítico):', err.message)
);

const saidaSchemaService = require('./src/services/saidas/saidaSchema.service');
saidaSchemaService.criarEstrutura().catch(err =>
  console.warn('⚠️  Estrutura de saídas (não crítico):', err.message)
);

const produtoComposicaoSchemaService = require('./src/services/produtoComposicao/produtoComposicaoSchema.service');
produtoComposicaoSchemaService.criarEstrutura().catch(err =>
  console.warn('⚠️  Estrutura de composição/custos dos produtos (não crítico):', err.message)
);

const produtoFotosSchemaService = require('./src/services/produto/produtoFotosSchema.service');
produtoFotosSchemaService.criarEstrutura().catch(err =>
  console.warn('⚠️  Estrutura de fotos dos produtos (não crítico):', err.message)
);

const assistentePedidosService = require('./src/services/assistente-pedidos/assistente-pedidos.service');
assistentePedidosService.criarEstrutura().catch(err =>
  console.warn('⚠️  Estrutura do assistente de pedidos (não crítico):', err.message)
);

const mirianSchemaService = require('./mirian/services/mirianSchema.service');
mirianSchemaService.criarEstrutura().catch(err =>
  console.warn('⚠️  Estrutura do Projeto Mirian (não crítico):', err.message)
);

// =====================================================
// 🔌 WEBSOCKET – Bot Admin
// =====================================================

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/bot-admin' });

wss.on('connection', (ws, req) => {
  if (!isAuthenticated(req)) {
    ws.close(1008, 'Sessão administrativa obrigatória');
    return;
  }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
});

const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

function broadcast(data) {
  const msg = JSON.stringify(data);
  wss.clients.forEach((ws) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  });
}

botEvents.on('webhook_recebido', () => {
  broadcast({ tipo: 'webhook_recebido' });
});

// Entrega em tempo real somente aos navegadores conectados, sem histórico no servidor.
botEvents.on('mensagem_ao_vivo', mensagem => {
  broadcast({ ...mensagem, evento: 'mensagem_ao_vivo' });
});

botEvents.on('nova_mensagem', ({ telefone, somentePainel = false }) => {
  broadcast({ tipo: 'nova_mensagem', telefone });
  if (somentePainel) return;

  botAutonomiaService
    .processarTelefoneAutonomamente({ telefone, porta: PORT })
    .catch(err =>
      console.error('[botAutonomia] erro ao disparar processamento:', err.message)
    );
});

// Migração AVN idempotente: executada antes de disponibilizar a API.
const avnMigration = require('./src/services/avn/avn-migration.service');
(async () => {
  try {
    await avnMigration();
    // Uma falha na inicialização deste módulo não deve interromper os pedidos.
    await mapasAPI.preparar().catch(err => console.error('[mapa-fios] esquema', err.code || 'ERRO'));
    // Tabelas de compras verificadas antes de publicar a API no Render.
    await require('./src/services/compras/comprasSchema.service').criarEstrutura();
    // Permite importar fornecedores somente com nome e referência Firebird.
    await require('./src/services/fornecedor/migracaoSchema.service').criarEstrutura();
    // Limpeza única e transacional após instalar o recebimento sem persistência.
    await require('./src/services/whatsapp/whatsapp-limpeza-historico.service').executarUmaVez();
    const filaSaudacao = require('./src/services/bot/primeiro-contato-fila.service');
    await filaSaudacao.preparar();
    server.listen(PORT, () => {
      console.log('🟢 Catálogo Alumínio JR rodando na porta', PORT);
      promocaoPosVendaService.iniciarTrabalhador();
      filaSaudacao.iniciar();
      // Retoma somente a cópia iniciada pelo administrador, com checkpoints no PostgreSQL.
      require('./src/services/admin/migracao-firebird').startWorker();
      // As verificações com dados de referência só rodam na preparação.
      // Uma vez liberada a escrita, os pedidos reais podem mudar. Não executar
      // testes com reversão nem reimportações de referência em cada reinício.
      if(process.env.PEDIDOS_V2_ESCRITA!=='1' && process.env.PEDIDOS_V2_EDICAO_POSTGRES!=='1' && process.env.PEDIDOS_V2_OPERACOES_POSTGRES!=='1'){
      // Auditoria paralela autorizada: não substitui tabelas operacionais.
      const mapaPedidos = require('./src/services/admin/migracao-firebird/mapa-pedidos.service').executar();
      const auditoriaLeitura = mapaPedidos
        .then(resultado => console.log('[mapa-pedidos] auditoria concluída', JSON.stringify(resultado)))
        .then(() => require('./src/services/admin/migracao-firebird/auditoria-pagamentos-origem.service').conferirPersistida())
        .then(resultado => console.log('[auditoria-firebird-pagamentos]', JSON.stringify(resultado)))
        .then(async () => {
          const resultado=await require('./src/services/pedidos/pedidos-v2-leitura.service').consultar(20215);
          if(!resultado || resultado.pedido.numero_pedido!==20215 || resultado.itens.length!==1 || resultado.carradas.length!==1) throw new Error('Teste de leitura v2 divergente');
          console.log('[pedidos-v2-teste] leitura validada');
          const adaptado=await require('./src/services/pedidos/pedidos-v2-leitura.service').consultarItensLegado(271974);
          if(!adaptado || adaptado.numero_pedido!==20215 || adaptado.itens.length!==1 || adaptado.itens[0].saidaItem==null) throw new Error('Teste adaptador v2 divergente');
          console.log('[pedidos-v2-adaptador] leitura validada');
          const financeiro=require('./src/services/pedidos/pagamentos-v2-leitura.service');
          const normal=await financeiro.consultar(20210);
          const revisao=await financeiro.consultar(9677);
          if(!normal || normal.pagamentos.length!==1 || Number(normal.resumo.total_pago)!==67.25 || !revisao || revisao.pagamentos.length!==2 || Number(revisao.resumo.total_lancado)!==7671 || !revisao.revisaoPendente) throw new Error('Teste financeiro v2 divergente');
          console.log('[pagamentos-v2-teste] leitura e revisão validadas');

        })
        .catch(err => console.error('[mapa-pedidos] auditoria falhou', err.code || 'ERRO', err.message));
      // Funcionários usam uma sobreposição operacional; não mescla public.funcionarios.
      const funcionariosEscrita = require('./src/services/funcionario/funcionario-escrita.service');
      auditoriaLeitura.then(()=>funcionariosEscrita.preparar())
        .then(resultado=>console.log('[funcionarios-postgres-preparo]',JSON.stringify(resultado)))
        .then(()=>funcionariosEscrita.testarCiclo())
        .then(resultado=>console.log('[funcionarios-postgres-ciclo]',JSON.stringify(resultado)))
        .catch(err=>console.error('[funcionarios-postgres-ciclo] falhou',err.code||'ERRO',err.message));
      auditoriaLeitura.then(()=>require('./src/services/legado/itens/itens.service').testarCicloPostgres())
        .then(resultado=>console.log('[itens-preco-associacao-postgres]',JSON.stringify(resultado)))
        .catch(err=>console.error('[itens-preco-associacao-postgres] falhou',err.code||'ERRO',err.message));
      // Os pedidos e vínculos são testados após a estrutura local, sem chamar a ponte Firebird.
      const testePedidos = mapaPedidos
        .then(() => auditoriaLeitura)
        .then(() => require('./src/services/pedidos/identificadores-compat.service').preparar())
        .then(resultado => console.log('[pedidos-v2-identificadores]', JSON.stringify(resultado)))
        .then(() => require('./src/services/pedidos/pedidos-escrita.service').prepararSequenciaVinculos())
        .then(() => require('./src/services/pedidos/pedidos-escrita.service').testarCicloCarradas({data:'2026-12-25',favorecido:257436,vendedor:42742,volumes:1,carrada_codigo:1718,itens:[{item:104635,descricao:'PANELA PRESSÃO 4.5L CRAQ S/ CAIXA',quantidade:1,preco:35}]},1717,20215))
        .then(resultado => console.log('[pedidos-v2-ciclo-carradas]', JSON.stringify(resultado)))
        .then(() => require('./src/services/pedidos/pedidos-escrita.service').testarCicloMutacoes({data:'2026-12-25',favorecido:257436,vendedor:42742,volumes:1,carrada_codigo:1718,itens:[{item:104635,descricao:'PANELA PRESSÃO 4.5L CRAQ S/ CAIXA',quantidade:1,preco:35}]},271974))
        .then(resultado => console.log('[pedidos-v2-mutacoes]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pedidos-escrita.service').testarCicloHistorico())
        .then(resultado=>console.log('[pedidos-v2-historico-edicao]',JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pedidos-escrita.service').testarCicloOperacional({data:'2026-12-26',favorecido:257436,vendedor:42742,carrada_codigo:1718,itens:[{item:104635,descricao:'PANELA PRESSÃO 4.5L CRAQ S/ CAIXA',quantidade:1,preco:35}]}))
        .then(resultado=>console.log('[pedidos-v2-fluxo-operacional]',JSON.stringify(resultado)))
        .then(() => require('./src/services/pedidos/pedidos-escrita.service').testarCicloInsercaoIdempotente({data:'2026-12-25',favorecido:257436,vendedor:42742,volumes:1,carrada_codigo:1718,itens:[{item:104635,descricao:'PANELA PRESSÃO 4.5L CRAQ S/ CAIXA',quantidade:1,preco:35}]}))
        .then(resultado => console.log('[pedidos-v2-insercao-idempotente]', JSON.stringify(resultado)))
        .then(() => require('./src/services/legado/carradas/carradas-v2-cabecalho.service').testarCicloSemana())
        .then(resultado => console.log('[carradas-v2-semana-ciclo]', JSON.stringify(resultado)))
        .catch(err => console.error('[pedidos-v2-ciclo-carradas/mutacoes] falhou', err.code || 'ERRO', err.message));
      // Os testes de pedidos e pagamentos usam os mesmos locks e pedidos de referência.
      // Executá-los em sequência evita falso negativo por timeout de lock entre os testes.
      // Teste PostgreSQL independente da ponte Firebird; todas as gravações são revertidas.
      testePedidos
        .then(() => require('./src/services/pedidos/pagamentos-v2-escrita.service').prepararSequencia())
        .then(() => require('./src/services/pedidos/pagamentos-v2-escrita.service').testarCiclo(20215))
        .then(resultado => console.log('[pagamentos-v2-ciclo]', JSON.stringify(resultado)))
        .then(() => require('./src/services/pedidos/pagamentos-v2-escrita.service').testarFluxoDireto({empresa:-1,saida:271974,pdv:0}))
        .then(resultado => console.log('[pagamentos-v2-direto]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarBaixaCredito({empresa:-1,saida:271974,pdv:0}))
        .then(resultado=>console.log('[pagamentos-v2-baixa-credito]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarDistribuicao([{empresa:-1,saida:83372,pdv:0},{empresa:-1,saida:83388,pdv:0}]))
        .then(resultado=>console.log('[pagamentos-v2-distribuicao]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarPrestacao({empresa:-1,saida:271974,pdv:0},[{empresa:-1,saida:83372,pdv:0},{empresa:-1,saida:83388,pdv:0}],182,9))
        .then(resultado=>console.log('[pagamentos-v2-prestacao]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarCheque({empresa:-1,saida:271974,pdv:0}))
        .then(resultado=>console.log('[pagamentos-v2-cheque]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarEncaminhamentoCheque({empresa:-1,saida:271974,pdv:0}))
        .then(resultado=>console.log('[cheques-v2-encaminhamento]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarMovimentosCheque({empresa:-1,saida:271974,pdv:0}))
        .then(resultado=>console.log('[cheques-v2-movimentos]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarMovimentosCheque({empresa:-1,saida:271974,pdv:0},true))
        .then(resultado=>console.log('[cheques-v2-prestacao]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarMovimentosCheque({empresa:-1,saida:271974,pdv:0},'nativa'))
        .then(resultado=>console.log('[cheques-v2-fornecedor-postgres]', JSON.stringify(resultado)))
        .then(()=>require('./src/services/pedidos/pagamentos-v2-escrita.service').testarCreditoCliente(103068))
        .then(resultado=>console.log('[credito-cliente-v2]', JSON.stringify(resultado)))
        .catch(err => console.error('[pagamentos-v2-ciclo] falhou', err.code || 'ERRO', err.message));
      }else console.log('[migracao-v2] Operação liberada; testes com reversão de inicialização suspensos.');
    });
  } catch (err) {
    console.error('[AVN] Falha na migração inicial; servidor não iniciado:', err);
    process.exitCode = 1;
    process.exit(1);
  }
})();

// Mala Direta: fila persistente; nenhum disparo começa sem campanha aprovada.
malaDiretaService.iniciarTrabalhador();
// Histórico e limpeza exclusiva do republicador; inicialização não bloqueia as outras rotas.
require('./src/services/marketing/republicador-youtube.service').inicializar();
// Retoma somente uploads YouTube adiados; resultados das demais redes são preservados.
require('./src/services/integracoes/youtube-fila.service').iniciar();
require('./src/services/marketing/agendadorModulos.service').iniciar();
// Consulta periodica ao Google Contatos apenas quando o bot esta ligado.
require('./src/services/bot/google-contatos.service').iniciarSincronizador();
