const prestacaoContasService = require('../../services/prestacao_contas/prestacao_contas.service');
const prestacaoNotaIa = require('../../services/prestacao_contas/prestacaoNotaIa.service');

class PrestacaoContasController {

  // ─── PRESTAÇÕES ───────────────────────────────────────────────

  async listar(req, res) {
    try {
      const { status } = req.query;
      const data = await prestacaoContasService.listar(status || 'ABERTA');
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO listar prestações:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async painelSaldos(req, res) {
    try {
      const data = await prestacaoContasService.listarPainelSaldosAbertos();
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO carregar painel de saldos das prestações:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async buscarPorId(req, res) {
    try {
      const { id } = req.params;
      const data = await prestacaoContasService.buscarPorId(id);
      if (!data) return res.status(404).json({ success: false, message: 'Prestação não encontrada' });
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO buscar prestação:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async criar(req, res) {
    try {
      const { titulo, data_referencia, fornecedor_id } = req.body;
      if (!titulo || !data_referencia || !fornecedor_id) {
        return res.status(400).json({ success: false, message: 'titulo, data_referencia e fornecedor_id são obrigatórios' });
      }
      const data = await prestacaoContasService.criar({ titulo, data_referencia, fornecedor_id });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      console.error('ERRO criar prestação:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async atualizar(req, res) {
    try {
      const { id } = req.params;
      const { titulo, data_referencia, fornecedor_id } = req.body;
      if (!titulo || !data_referencia || !fornecedor_id) {
        return res.status(400).json({ success: false, message: 'titulo, data_referencia e fornecedor_id são obrigatórios' });
      }
      const data = await prestacaoContasService.atualizar(id, { titulo, data_referencia, fornecedor_id });
      if (!data) return res.status(404).json({ success: false, message: 'Prestação não encontrada' });
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO atualizar prestação:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async deletar(req, res) {
    try {
      const { id } = req.params;
      await prestacaoContasService.deletar(id);
      return res.json({ success: true, data: null });
    } catch (error) {
      console.error('ERRO deletar prestação:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async concluir(req, res) {
    try {
      const { id } = req.params;
      const data = await prestacaoContasService.concluir(id);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO concluir prestação:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async reabrir(req, res) {
    try {
      const { id } = req.params;
      const data = await prestacaoContasService.reabrir(id);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO reabrir prestação:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  // ─── LEITURA DE NOTA / IMPORTAÇÃO ───────────────────────────

  async interpretarNota(req, res) {
    try {
      const data = await prestacaoNotaIa.interpretarNota(req.params.id, req.files);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO interpretar nota:', error.message);
      return res.status(error.statusCode || 500).json({
        success: false, message: error.statusCode ? error.message : 'Erro interno ao interpretar a nota.'
      });
    }
  }

  async importarItens(req, res) {
    try {
      const data = await prestacaoContasService.importarItens(req.params.id, req.body?.itens);
      return res.status(201).json({ success: true, data });
    } catch (error) {
      console.error('ERRO importar itens:', error.message);
      return res.status(error.statusCode || 500).json({
        success: false, message: error.statusCode ? error.message : 'Erro interno ao importar itens.'
      });
    }
  }

  // ─── ITENS ────────────────────────────────────────────────────

  async criarItem(req, res) {
    try {
      const { id } = req.params;
      const { material, peso_kg, preco_por_kg, unidade } = req.body;
      if (!material || peso_kg == null || preco_por_kg == null) {
        return res.status(400).json({ success: false, message: 'material, peso_kg e preco_por_kg são obrigatórios' });
      }
      const data = await prestacaoContasService.criarItem(id, { material, peso_kg, preco_por_kg, unidade });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      console.error('ERRO criar item:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async atualizarItem(req, res) {
    try {
      const { id, itemId } = req.params;
      const { material, peso_kg, preco_por_kg, unidade } = req.body;
      if (!material || peso_kg == null || preco_por_kg == null) {
        return res.status(400).json({ success: false, message: 'material, peso_kg e preco_por_kg são obrigatórios' });
      }
      const data = await prestacaoContasService.atualizarItem(id, itemId, { material, peso_kg, preco_por_kg, unidade });
      if (!data) return res.status(404).json({ success: false, message: 'Item não encontrado' });
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO atualizar item:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async deletarItem(req, res) {
    try {
      const { id, itemId } = req.params;
      await prestacaoContasService.deletarItem(id, itemId);
      return res.json({ success: true, data: null });
    } catch (error) {
      console.error('ERRO deletar item:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  // ─── PAGAMENTOS ───────────────────────────────────────────────

  async criarPagamento(req, res) {
    try {
      const { id } = req.params;
      const { data: dataPag, valor, observacao } = req.body;
      if (!dataPag || valor == null) {
        return res.status(400).json({ success: false, message: 'data e valor são obrigatórios' });
      }
      const data = await prestacaoContasService.criarPagamento(id, { data: dataPag, valor, observacao });
      return res.status(201).json({ success: true, data });
    } catch (error) {
      console.error('ERRO criar pagamento:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  async atualizarPagamento(req, res) {
    try {
      const { id, pagamentoId } = req.params;
      const { data, valor, observacao } = req.body || {};
      const pagamento = await prestacaoContasService.atualizarPagamento(id, pagamentoId, { data, valor, observacao });
      return res.json({ success: true, data: pagamento });
    } catch (error) {
      console.error('ERRO atualizar pagamento:', error);
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.statusCode ? error.message : 'Falha ao atualizar pagamento.'
      });
    }
  }

  async deletarPagamento(req, res) {
    try {
      const { id, pagamentoId } = req.params;
      await prestacaoContasService.deletarPagamento(id, pagamentoId);
      return res.json({ success: true, data: null });
    } catch (error) {
      console.error('ERRO deletar pagamento:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }

  // ─── WHATSAPP ─────────────────────────────────────────────────

  async enviarResumoWhatsapp(req, res) {
    try {
      const { id } = req.params;
      // O botão envia a ambos; outros fluxos que exigem confirmação mantêm seus destinatários aprovados.
      const data = await prestacaoContasService.enviarResumoWhatsapp(id, { incluirSecundario: true });
      return res.json({
        success: true,
        message: `Resumo aceito pelo provedor de WhatsApp para ${data.quantidade_enviados} contato(s) do fornecedor.`,
        data
      });
    } catch (error) {
      console.error('ERRO enviar resumo da prestação por WhatsApp:', error.dadosEnvio ? error.message : error);
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || 'Erro ao enviar resumo pelo WhatsApp.',
        ...(error.dadosEnvio ? { data: error.dadosEnvio } : {})
      });
    }
  }

  async enviarPdfWhatsapp(req, res) {
    try {
      const { id } = req.params;
      const data = await prestacaoContasService.enviarPdfWhatsapp(id);
      return res.json({
        success: true,
        message: 'PDF enviado ao fornecedor pelo WhatsApp.',
        data
      });
    } catch (error) {
      console.error('ERRO enviar PDF da prestação por WhatsApp:', error);
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || 'Erro ao enviar PDF pelo WhatsApp.'
      });
    }
  }

  // ─── RESUMO ───────────────────────────────────────────────────

  async resumo(req, res) {
    try {
      const { id } = req.params;
      const data = await prestacaoContasService.gerarResumoPrestacao(id);
      return res.json({ success: true, data });
    } catch (error) {
      console.error('ERRO gerar resumo:', error);
      return res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
  }
}

module.exports = new PrestacaoContasController();
