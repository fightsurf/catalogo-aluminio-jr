const fornecedorService = require('../../services/fornecedor/fornecedor.service');

// undefined preserva o campo em atualizações de clientes antigos; vazio/null limpa.
const normalizarOpcional = valor => valor === undefined ? undefined : (valor === null ? null : valor.trim() || null);
const opcionalInvalido = valor => valor != null && typeof valor !== 'string';

class FornecedorController {

  async listar(req, res) {
    try {
      const { nome } = req.query;
      const fornecedores = await fornecedorService.listar(nome);
      return res.json(fornecedores);
    } catch (error) {
      console.error("ERRO LISTAR:", error);
      return res.status(500).json({ error: error.message });
    }
  }

  async buscarPorId(req, res) {
    try {
      const { id } = req.params;
      const fornecedor = await fornecedorService.buscarPorId(id);

      if (!fornecedor) {
        return res.status(404).json({ error: 'Fornecedor não encontrado' });
      }

      return res.json(fornecedor);

    } catch (error) {
      console.error("ERRO BUSCAR:", error);
      return res.status(500).json({ error: error.message });
    }
  }

  async criar(req, res) {
    try {
      const { nome, contato_principal, telefone, cidade_id, contato_secundario, telefone_secundario } = req.body;

      if ([contato_secundario, telefone_secundario].some(opcionalInvalido)) {
        return res.status(400).json({ error: 'Contato e telefone secundários devem ser texto.' });
      }
      if (!nome || !contato_principal || !telefone || !cidade_id) {
        return res.status(400).json({ error: 'Todos os campos são obrigatórios' });
      }

      const novoFornecedor = await fornecedorService.criar({
        nome,
        contato_principal,
        telefone,
        cidade_id,
        contato_secundario: normalizarOpcional(contato_secundario),
        telefone_secundario: normalizarOpcional(telefone_secundario)
      });

      return res.status(201).json(novoFornecedor);

    } catch (error) {
      console.error("ERRO CRIAR:", error);
      return res.status(500).json({ error: error.message });
    }
  }

  async atualizar(req, res) {
    try {
      const { id } = req.params;
      const { nome, contato_principal, telefone, cidade_id, contato_secundario, telefone_secundario } = req.body;

      if ([contato_secundario, telefone_secundario].some(opcionalInvalido)) {
        return res.status(400).json({ error: 'Contato e telefone secundários devem ser texto.' });
      }
      if (!nome || !contato_principal || !telefone || !cidade_id) {
        return res.status(400).json({ error: 'Todos os campos são obrigatórios' });
      }

      const atualizado = await fornecedorService.atualizar(id, {
        nome,
        contato_principal,
        telefone,
        cidade_id,
        contato_secundario: normalizarOpcional(contato_secundario),
        telefone_secundario: normalizarOpcional(telefone_secundario)
      });

      if (!atualizado) {
        return res.status(404).json({ error: 'Fornecedor não encontrado' });
      }

      return res.json(atualizado);

    } catch (error) {
      console.error("ERRO ATUALIZAR:", error);
      return res.status(500).json({ error: error.message });
    }
  }

  async deletar(req, res) {
    try {
      const { id } = req.params;
      await fornecedorService.deletar(id);
      return res.json({ message: 'Fornecedor removido com sucesso' });
    } catch (error) {
      console.error("ERRO DELETE:", error);
      return res.status(500).json({ error: error.message });
    }
  }

}

module.exports = new FornecedorController();
