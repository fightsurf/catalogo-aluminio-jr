const pool = require('../../../db/connection');
const envioWhatsappService = require('../whatsapp/envio-whatsapp.service');
const prestacaoPdfService = require('./prestacaoPdf.service');
const { validarPagamentoEditavel, validarAtualizacaoPagamento } = require('./prestacao-pagamentos-validacao');

class PrestacaoContasService {
  constructor() {
    this._schemaReady = null;
  }

  // ─── PRESTAÇÕES ───────────────────────────────────────────────

  async listar(status = 'ABERTA') {
    await this._ensureSchema();
    const statusNormalizado = this._normalizarStatusFiltro(status);
    const statusExpr = this._statusSql('p.status');

    const result = await pool.query(`
      SELECT p.*, f.nome AS fornecedor_nome
      FROM prestacoes p
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE ($1::text = 'TODAS' OR ${statusExpr} = $1)
      ORDER BY
        CASE WHEN ${statusExpr} = 'ABERTA' THEN 0 ELSE 1 END,
        COALESCE(p.concluida_em, p.data_referencia, NOW()) DESC,
        p.id DESC
    `, [statusNormalizado]);
    return result.rows;
  }


  async listarPainelSaldosAbertos() {
    await this._ensureSchema();
    const statusExpr = this._statusSql('p.status');

    const prestacoesRes = await pool.query(`
      SELECT
        p.id,
        p.titulo,
        p.data_referencia,
        p.fornecedor_id,
        p.total_material,
        p.total_pago,
        p.saldo_restante,
        f.nome AS fornecedor_nome
      FROM prestacoes p
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE ${statusExpr} = 'ABERTA'
      ORDER BY
        COALESCE(NULLIF(TRIM(f.nome), ''), 'Fornecedor sem nome') ASC,
        p.data_referencia DESC NULLS LAST,
        p.id DESC
    `);

    const movimentosRes = await pool.query(`
      WITH movimentos AS (
        SELECT
          i.prestacao_id,
          'MATERIAL'::text AS tipo,
          i.id AS registro_id,
          COALESCE(i.movimentado_em, p.data_referencia::timestamp, NOW()) AS movimentada_em,
          COALESCE(NULLIF(TRIM(i.descricao_material), ''), 'Material') AS descricao,
          i.total_item AS valor,
          2 AS ordem_tipo
        FROM prestacao_itens i
        INNER JOIN prestacoes p ON p.id = i.prestacao_id
        WHERE ${statusExpr} = 'ABERTA'

        UNION ALL

        SELECT
          pg.prestacao_id,
          CASE WHEN pg.credito_origem_id IS NULL THEN 'PAGAMENTO' ELSE 'CREDITO' END AS tipo,
          pg.id AS registro_id,
          COALESCE(pg.data_pagamento::timestamp, p.data_referencia::timestamp, NOW()) AS movimentada_em,
          COALESCE(
            NULLIF(TRIM(pg.observacao), ''),
            CASE WHEN pg.credito_origem_id IS NULL THEN 'Pagamento' ELSE 'Crédito de prestação anterior' END
          ) AS descricao,
          pg.valor AS valor,
          1 AS ordem_tipo
        FROM prestacao_pagamentos pg
        INNER JOIN prestacoes p ON p.id = pg.prestacao_id
        WHERE ${statusExpr} = 'ABERTA'
      ),
      ranqueados AS (
        SELECT
          movimentos.*,
          ROW_NUMBER() OVER (
            PARTITION BY prestacao_id
            ORDER BY movimentada_em DESC, ordem_tipo DESC, registro_id DESC
          ) AS posicao
        FROM movimentos
      )
      SELECT
        prestacao_id,
        tipo,
        registro_id,
        movimentada_em,
        descricao,
        valor
      FROM ranqueados
      WHERE posicao <= 5
      ORDER BY
        prestacao_id ASC,
        movimentada_em ASC,
        ordem_tipo ASC,
        registro_id ASC
    `);

    const movimentosPorPrestacao = new Map();
    for (const movimento of movimentosRes.rows) {
      const chave = String(movimento.prestacao_id);
      if (!movimentosPorPrestacao.has(chave)) movimentosPorPrestacao.set(chave, []);
      movimentosPorPrestacao.get(chave).push(movimento);
    }

    return prestacoesRes.rows.map((prestacao) => ({
      ...prestacao,
      movimentacoes: movimentosPorPrestacao.get(String(prestacao.id)) || []
    }));
  }

  async buscarPorId(id) {
    await this._ensureSchema();
    const result = await pool.query(`
      SELECT p.*, f.nome AS fornecedor_nome
      FROM prestacoes p
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE p.id = $1
    `, [id]);
    return result.rows[0] || null;
  }

  async criar(data) {
    await this._ensureSchema();
    const { titulo, data_referencia, fornecedor_id } = data;
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const result = await client.query(`
        INSERT INTO prestacoes (titulo, data_referencia, fornecedor_id, total_material, total_pago, saldo_restante, status)
        VALUES ($1, $2, $3, 0, 0, 0, 'ABERTA')
        RETURNING *
      `, [titulo, this._parseDate(data_referencia), fornecedor_id]);

      const prestacao = result.rows[0];
      await this._registrarLog(prestacao.id, 'CRIAR_PRESTACAO', `Prestação criada: ${titulo}`, client);

      const creditosAplicados = await this._aplicarCreditosPendentes(prestacao, client);
      if (creditosAplicados.length) {
        await this._recalcular(prestacao.id, client);
      }

      const finalRes = await client.query(`SELECT * FROM prestacoes WHERE id = $1`, [prestacao.id]);
      await client.query('COMMIT');

      return {
        ...finalRes.rows[0],
        creditos_aplicados: creditosAplicados
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // O cabeçalho e os itens usam a mesma trava da integração financeira.
  async _transacaoPrestacaoAberta(id, executar) {
    await this._ensureSchema();
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      const previa=await this._assertAberta(id,client);
      const result=await executar(client,previa);
      await client.query('COMMIT');
      return result;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }

  async atualizar(id, data) {
    return this._transacaoPrestacaoAberta(id,async (client,previa)=>{
      const { titulo, data_referencia, fornecedor_id } = data;
      if(Number(previa.fornecedor_id)!==Number(fornecedor_id)){
        const r=await client.query("SELECT 1 FROM prestacao_pagamentos WHERE prestacao_id=$1 AND origem_sistema='PEDIDO_LEGADO_CHEQUE' LIMIT 1",[id]);
        if(r.rowCount){const e=new Error('Prestação vinculada a encaminhamento de cheques; mudança de fornecedor bloqueada.');e.statusCode=409;throw e;}
      }
      const result=await client.query(`
        UPDATE prestacoes SET titulo=$1,data_referencia=$2,fornecedor_id=$3 WHERE id=$4 RETURNING *
      `,[titulo,this._parseDate(data_referencia),fornecedor_id,id]);
      const prestacao=result.rows[0]||null;
      if(prestacao)await this._registrarLog(id,'ATUALIZAR_PRESTACAO',`Prestação atualizada: ${titulo}`,client);
      return prestacao;
    });
  }

  async deletar(id) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await this._assertAberta(id, client);

      const vinculadosRes = await client.query(`
        SELECT COUNT(*)::integer AS total
        FROM prestacao_pagamentos
        WHERE prestacao_id = $1
          AND origem_sistema LIKE 'PEDIDO_LEGADO%'
      `, [id]);

      if (Number(vinculadosRes.rows[0]?.total || 0) > 0) {
        const err = new Error('Esta prestação possui pagamentos vinculados a pedidos. Exclua os pagamentos pela tela de pagamentos dos pedidos antes de apagar a prestação.');
        err.statusCode = 409;
        throw err;
      }

      await this._devolverCreditosConsumidosPelaPrestacao(id, client);
      await client.query(`DELETE FROM prestacao_pagamentos WHERE prestacao_id = $1`, [id]);
      await client.query(`DELETE FROM prestacao_itens WHERE prestacao_id = $1`, [id]);
      await client.query(`DELETE FROM prestacao_logs WHERE prestacao_id = $1`, [id]);
      await client.query(`DELETE FROM prestacoes WHERE id = $1`, [id]);

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return true;
  }

  async concluir(id) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const prestacao = await this._assertAberta(id, client);
      await this._recalcular(id, client);

      const atualizadaRes = await client.query(`
        SELECT p.*, f.nome AS fornecedor_nome
        FROM prestacoes p
        LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
        WHERE p.id = $1
        FOR UPDATE OF p
      `, [id]);
      const atualizada = atualizadaRes.rows[0];
      const saldo = this._toNumber(atualizada.saldo_restante);
      let creditoGerado = null;

      if (saldo < -0.004) {
        const valorCredito = Math.abs(saldo);
        const creditoRes = await client.query(`
          INSERT INTO prestacao_creditos_fornecedor
            (fornecedor_id, prestacao_origem_id, valor, status, observacao, criado_em)
          VALUES
            ($1, $2, $3, 'PENDENTE', $4, NOW())
          ON CONFLICT (prestacao_origem_id) DO UPDATE
          SET fornecedor_id = EXCLUDED.fornecedor_id,
              valor = EXCLUDED.valor,
              status = 'PENDENTE',
              prestacao_destino_id = NULL,
              pagamento_destino_id = NULL,
              utilizado_em = NULL,
              cancelado_em = NULL,
              observacao = EXCLUDED.observacao,
              criado_em = NOW()
          WHERE prestacao_creditos_fornecedor.status NOT IN ('UTILIZADO', 'EXCLUIDO')
          RETURNING *
        `, [
          atualizada.fornecedor_id,
          id,
          valorCredito,
          `Crédito gerado por pagamento a maior na prestação #${id}`
        ]);
        creditoGerado = creditoRes.rows[0] || null;
        if (creditoGerado) {
          await this._registrarLog(id, 'GERAR_CREDITO', `Crédito gerado para próxima prestação: R$ ${valorCredito.toFixed(2)}`, client);
        }
      }

      const conclRes = await client.query(`
        UPDATE prestacoes
        SET status = 'CONCLUIDA', concluida_em = NOW()
        WHERE id = $1
        RETURNING *
      `, [id]);

      await this._registrarLog(id, 'CONCLUIR_PRESTACAO', 'Prestação concluída e arquivada.', client);
      await client.query('COMMIT');

      return {
        prestacao: conclRes.rows[0],
        credito_gerado: creditoGerado
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async reabrir(id) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const prestacao = await this._buscarPrestacaoForUpdate(id, client);
      if (!prestacao) {
        const err = new Error('Prestação não encontrada');
        err.statusCode = 404;
        throw err;
      }
      if (this._statusPrestacao(prestacao) !== 'CONCLUIDA') {
        throw new Error('Prestação não está concluída.');
      }

      const creditoRes = await client.query(`
        SELECT *
        FROM prestacao_creditos_fornecedor
        WHERE prestacao_origem_id = $1
        FOR UPDATE
      `, [id]);

      const credito = creditoRes.rows[0] || null;
      if (credito && credito.status === 'UTILIZADO') {
        throw new Error('Não é possível reabrir: o crédito desta prestação já foi usado em outra prestação.');
      }

      if (credito && credito.status === 'PENDENTE') {
        await client.query(`
          UPDATE prestacao_creditos_fornecedor
          SET status = 'CANCELADO', cancelado_em = NOW()
          WHERE id = $1
        `, [credito.id]);
        await this._registrarLog(id, 'CANCELAR_CREDITO', `Crédito pendente cancelado ao reabrir prestação: R$ ${this._toNumber(credito.valor).toFixed(2)}`, client);
      }

      const result = await client.query(`
        UPDATE prestacoes
        SET status = 'ABERTA', concluida_em = NULL
        WHERE id = $1
        RETURNING *
      `, [id]);

      await this._registrarLog(id, 'REABRIR_PRESTACAO', 'Prestação reaberta.', client);
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ─── ITENS ────────────────────────────────────────────────────

  async criarItem(prestacao_id, data) {
    const itemValidado=this._validarItemMaterial(data);
    return this._transacaoPrestacaoAberta(prestacao_id,async client=>{
      const result=await client.query(`
        INSERT INTO prestacao_itens(prestacao_id,descricao_material,peso_kg,preco_por_kg,unidade,total_item)
        VALUES($1,$2,$3,$4,$5,ROUND($3::numeric*$4::numeric,2)) RETURNING *
      `,[prestacao_id,itemValidado.material,itemValidado.quantidade,itemValidado.preco,itemValidado.unidade]);
      await this._recalcular(prestacao_id,client);
      await this._registrarLog(prestacao_id,'CRIAR_ITEM',`Item adicionado: ${itemValidado.material}`,client);
      return result.rows[0];
    });
  }

  async atualizarItem(prestacao_id,itemId,data){
    const itemValidado=this._validarItemMaterial(data);
    return this._transacaoPrestacaoAberta(prestacao_id,async client=>{
      const result=await client.query(`
        UPDATE prestacao_itens SET descricao_material=$1,peso_kg=$2,preco_por_kg=$3,unidade=$4,
        total_item=ROUND($2::numeric*$3::numeric,2),movimentado_em=NOW()
        WHERE id=$5 AND prestacao_id=$6 RETURNING *
      `,[itemValidado.material,itemValidado.quantidade,itemValidado.preco,itemValidado.unidade,itemId,prestacao_id]);
      const item=result.rows[0]||null;
      if(item){await this._recalcular(prestacao_id,client);await this._registrarLog(prestacao_id,'ATUALIZAR_ITEM',`Item atualizado: ${itemValidado.material}`,client);}
      return item;
    });
  }

  async deletarItem(prestacao_id,itemId){
    return this._transacaoPrestacaoAberta(prestacao_id,async client=>{
      await client.query('DELETE FROM prestacao_itens WHERE id=$1 AND prestacao_id=$2',[itemId,prestacao_id]);
      await this._recalcular(prestacao_id,client);await this._registrarLog(prestacao_id,'DELETAR_ITEM',`Item removido: id=${itemId}`,client);
      return true;
    });
  }

  // Importação revisada: transação única, sem importação parcial ou edição de prestação concluída.
  async importarItens(prestacao_id, itens) {
    await this._ensureSchema();
    if (!Array.isArray(itens) || itens.length < 1 || itens.length > 200) {
      const err = new Error('Informe entre 1 e 200 itens para importar.');
      err.statusCode = 400; throw err;
    }
    const validados = itens.map((item, indice) => {
      try {
        if (!['KG', 'UN'].includes(String(item?.unidade || '').toUpperCase())) {
          throw new Error('Selecione a unidade KG ou UN.');
        }
        return this._validarItemMaterial({
          material: item?.material,
          peso_kg: item?.quantidade,
          preco_por_kg: item?.preco_unitario,
          unidade: item?.unidade
        });
      } catch (err) {
        err.message = 'Item ' + (indice + 1) + ': ' + err.message;
        err.statusCode = 400;
        throw err;
      }
    });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this._assertAberta(prestacao_id, client);
      for (const item of validados) {
        await client.query(`
          INSERT INTO prestacao_itens
            (prestacao_id, descricao_material, peso_kg, preco_por_kg, unidade, total_item)
          VALUES ($1, $2, $3, $4, $5, ROUND($3::numeric * $4::numeric, 2))
        `, [prestacao_id, item.material, item.quantidade, item.preco, item.unidade]);
      }
      await this._recalcular(prestacao_id, client);
      await this._registrarLog(prestacao_id, 'IMPORTAR_NOTA_IA',
        validados.length + ' item(ns) importado(s) após revisão do usuário.', client);
      await client.query('COMMIT');
      return { quantidade: validados.length };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  _validarItemMaterial(data) {
    const material = String(data?.material || '').trim();
    if (!material || material.length > 120) {
      const err = new Error('Descrição deve ter entre 1 e 120 caracteres.');
      err.statusCode = 400; throw err;
    }
    const unidade = String(data?.unidade || 'KG').trim().toUpperCase();
    if (unidade !== 'KG' && unidade !== 'UN') {
      const err = new Error('Unidade precisa ser KG ou UN.');
      err.statusCode = 400; throw err;
    }
    if (data?.peso_kg == null || data?.peso_kg === '' ||
        data?.preco_por_kg == null || data?.preco_por_kg === '') {
      const err = new Error('Quantidade e preço unitário são obrigatórios.');
      err.statusCode = 400; throw err;
    }
    const quantidade = this._validarNumeroPositivo(data?.peso_kg, 'Quantidade');
    const preco = this._validarNumeroNaoNegativo(data?.preco_por_kg, 'Preço unitário');
    if (unidade === 'UN' && !Number.isInteger(quantidade)) {
      const err = new Error('Quantidade em peças precisa ser inteira.');
      err.statusCode = 400; throw err;
    }
    if (quantidade > 999999 || preco > 9999999) {
      const err = new Error('Quantidade ou preço acima do limite.');
      err.statusCode = 400; throw err;
    }
    if (Math.abs(quantidade - Math.round(quantidade * 1000) / 1000) > 0.0000001 ||
        Math.abs(preco - Math.round(preco * 100) / 100) > 0.0000001) {
      const err = new Error('Use até 3 decimais na quantidade e 2 no preço.');
      err.statusCode = 400; throw err;
    }
    return { material, quantidade, preco, unidade };
  }

  // ─── PAGAMENTOS ───────────────────────────────────────────────

  async criarPagamento(prestacao_id, data, { validarPrestacao } = {}) {
    await this._ensureSchema();
    const { data: dataPag, valor, observacao } = data;
    const valorNumber = this._validarNumeroPositivo(valor, 'valor');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const prestacao = await this._assertAberta(prestacao_id, client);
      if (validarPrestacao) await validarPrestacao(prestacao);
      const result = await client.query(`
        INSERT INTO prestacao_pagamentos (prestacao_id, data_pagamento, valor, observacao)
        VALUES ($1, $2, $3, $4)
        RETURNING *
      `, [prestacao_id, this._parseDate(dataPag), valorNumber, observacao || null]);
      const pagamento = result.rows[0];
      await this._recalcular(prestacao_id, client);
      await this._registrarLog(prestacao_id, 'CRIAR_PAGAMENTO', `Pagamento registrado: R$ ${valorNumber.toFixed(2)}`, client);
      await client.query('COMMIT');
      return pagamento;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async atualizarPagamento(prestacao_id, pagamentoId, data) {
    await this._ensureSchema();
    const valores = validarAtualizacaoPagamento(data);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this._assertAberta(prestacao_id, client);
      const atual = await client.query(`
        SELECT * FROM prestacao_pagamentos
        WHERE id = $1 AND prestacao_id = $2
        FOR UPDATE
      `, [pagamentoId, prestacao_id]);
      const pagamento = atual.rows[0] || null;
      validarPagamentoEditavel(pagamento);
      const origem = await client.query(
        'SELECT EXISTS (SELECT 1 FROM prestacao_pagamento_origens WHERE prestacao_pagamento_id = $1) AS vinculado',
        [pagamentoId]
      );
      if (origem.rows[0]?.vinculado) {
        const error = new Error('Pagamento distribuído entre pedidos. Altere pela tela de pagamentos dos pedidos.');
        error.statusCode = 409;
        throw error;
      }
      const result = await client.query(`
        UPDATE prestacao_pagamentos
        SET data_pagamento = $1, valor = $2, observacao = $3
        WHERE id = $4 AND prestacao_id = $5
        RETURNING *
      `, [valores.data, valores.valor, valores.observacao, pagamentoId, prestacao_id]);
      await this._recalcular(prestacao_id, client);
      await this._registrarLog(prestacao_id, 'ALTERAR_PAGAMENTO',
        `Pagamento id=${pagamentoId} alterado: data ${this._formatarDataBr(pagamento.data_pagamento)} -> ${this._formatarDataBr(valores.data)}, valor R$ ${Number(pagamento.valor).toFixed(2)} -> R$ ${valores.valor.toFixed(2)}`,
        client);
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async deletarPagamento(prestacao_id, pagamentoId) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await this._assertAberta(prestacao_id, client);

      const pagRes = await client.query(`
        SELECT *
        FROM prestacao_pagamentos
        WHERE id = $1 AND prestacao_id = $2
        FOR UPDATE
      `, [pagamentoId, prestacao_id]);
      const pagamento = pagRes.rows[0] || null;

      if (pagamento && String(pagamento.origem_sistema || '').startsWith('PEDIDO_LEGADO')) {
        const err = new Error('Este pagamento veio da tela de pagamentos de pedidos. Exclua-o naquela tela para manter os dois módulos sincronizados.');
        err.statusCode = 409;
        throw err;
      }

      if (pagamento && pagamento.credito_origem_id) {
        await client.query(`
          UPDATE prestacao_creditos_fornecedor
          SET status = 'EXCLUIDO',
              prestacao_destino_id = NULL,
              pagamento_destino_id = NULL,
              utilizado_em = NULL,
              cancelado_em = NOW()
          WHERE id = $1 AND status = 'UTILIZADO'
        `, [pagamento.credito_origem_id]);
        await this._registrarLog(prestacao_id, 'EXCLUIR_CREDITO', `Crédito automático excluído definitivamente ao remover pagamento id=${pagamentoId}`, client);
      }

      await client.query(`DELETE FROM prestacao_pagamentos WHERE id = $1 AND prestacao_id = $2`, [pagamentoId, prestacao_id]);
      await this._recalcular(prestacao_id, client);
      await this._registrarLog(prestacao_id, 'DELETAR_PAGAMENTO', `Pagamento removido: id=${pagamentoId}`, client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return true;
  }

  async listarVinculosPagamentosPedido(codigos = []) {
    await this._ensureSchema();

    const ids = Array.from(new Set((Array.isArray(codigos) ? codigos : [])
      .map((codigo) => Number(codigo))
      .filter((codigo) => Number.isInteger(codigo) && codigo > 0)));

    if (!ids.length) return [];

    const result = await pool.query(`
      SELECT
        pg.id AS prestacao_pagamento_id,
        pg.prestacao_id,
        pg.origem_pagamento_codigo,
        pg.origem_empresa,
        pg.origem_saida,
        pg.origem_pdv,
        p.titulo AS prestacao_titulo,
        p.status AS prestacao_status,
        f.nome AS fornecedor_nome
      FROM prestacao_pagamentos pg
      INNER JOIN prestacoes p ON p.id = pg.prestacao_id
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE pg.origem_sistema = 'PEDIDO_LEGADO'
        AND pg.origem_pagamento_codigo = ANY($1::bigint[])

      UNION ALL

      SELECT
        pg.id AS prestacao_pagamento_id,
        pg.prestacao_id,
        o.origem_pagamento_codigo,
        o.origem_empresa,
        o.origem_saida,
        o.origem_pdv,
        p.titulo AS prestacao_titulo,
        p.status AS prestacao_status,
        f.nome AS fornecedor_nome
      FROM prestacao_pagamento_origens o
      INNER JOIN prestacao_pagamentos pg ON pg.id = o.prestacao_pagamento_id
      INNER JOIN prestacoes p ON p.id = pg.prestacao_id
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE o.origem_pagamento_codigo = ANY($1::bigint[])
    `, [ids]);

    return result.rows;
  }

  async buscarPagamentoVinculadoPedido(codigoPagamento, client = pool) {
    await this._ensureSchema();
    const codigo = Number(codigoPagamento);

    if (!Number.isInteger(codigo) || codigo <= 0) return null;

    const result = await client.query(`
      SELECT
        pg.*,
        p.status AS prestacao_status,
        p.titulo AS prestacao_titulo,
        f.nome AS fornecedor_nome,
        o.id AS origem_mapeamento_id,
        COALESCE(o.origem_pagamento_codigo, pg.origem_pagamento_codigo) AS vinculo_origem_pagamento_codigo,
        COALESCE(o.origem_empresa, pg.origem_empresa) AS vinculo_origem_empresa,
        COALESCE(o.origem_saida, pg.origem_saida) AS vinculo_origem_saida,
        COALESCE(o.origem_pdv, pg.origem_pdv) AS vinculo_origem_pdv
      FROM prestacao_pagamentos pg
      INNER JOIN prestacoes p ON p.id = pg.prestacao_id
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      LEFT JOIN prestacao_pagamento_origens o
        ON o.prestacao_pagamento_id = pg.id
       AND o.origem_pagamento_codigo = $1
      WHERE (
        pg.origem_sistema = 'PEDIDO_LEGADO'
        AND pg.origem_pagamento_codigo = $1
      ) OR o.id IS NOT NULL
      LIMIT 1
    `, [codigo]);

    return result.rows[0] || null;
  }

  async criarPagamentoVinculadoPedido(data = {}) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const prestacaoId = Number(data.prestacaoId);
      const codigoPagamento = Number(data.codigoPagamento);

      if (!Number.isInteger(prestacaoId) || prestacaoId <= 0) {
        const err = new Error('Prestação inválida para o vínculo do pagamento.');
        err.statusCode = 400;
        throw err;
      }
      if (!Number.isInteger(codigoPagamento) || codigoPagamento <= 0) {
        const err = new Error('Código do pagamento do pedido inválido.');
        err.statusCode = 400;
        throw err;
      }

      await this._assertAberta(prestacaoId, client);
      const existente = await this.buscarPagamentoVinculadoPedido(codigoPagamento, client);
      if (existente) {
        const err = new Error('Este pagamento já está vinculado a uma prestação.');
        err.statusCode = 409;
        throw err;
      }

      const valor = this._validarNumeroPositivo(data.valor, 'valor');
      const result = await client.query(`
        INSERT INTO prestacao_pagamentos (
          prestacao_id,
          data_pagamento,
          valor,
          observacao,
          origem_sistema,
          origem_pagamento_codigo,
          origem_empresa,
          origem_saida,
          origem_pdv,
          origem_atualizado_em
        )
        VALUES ($1, $2, $3, $4, 'PEDIDO_LEGADO', $5, $6, $7, $8, NOW())
        RETURNING *
      `, [
        prestacaoId,
        this._parseDate(data.data),
        valor,
        data.observacao || null,
        codigoPagamento,
        data.empresa ?? null,
        data.saida ?? null,
        data.pdv ?? null
      ]);

      await this._recalcular(prestacaoId, client);
      await this._registrarLog(
        prestacaoId,
        'CRIAR_PAGAMENTO_PEDIDO',
        `Pagamento do pedido vinculado: código ${codigoPagamento}, valor R$ ${valor.toFixed(2)}`,
        client
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async criarPagamentosVinculadosDistribuicao(prestacaoId, pagamentos = []) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const idPrestacao = Number(prestacaoId);

      if (!Number.isInteger(idPrestacao) || idPrestacao <= 0) {
        const err = new Error('Prestação inválida para o vínculo do pagamento distribuído.');
        err.statusCode = 400;
        throw err;
      }

      if (!Array.isArray(pagamentos) || !pagamentos.length) {
        const err = new Error('Nenhum pagamento distribuído foi informado para vincular à prestação.');
        err.statusCode = 400;
        throw err;
      }

      await this._assertAberta(idPrestacao, client);

      const normalizados = pagamentos.map((item, indice) => {
        const codigoPagamento = Number(item?.codigoPagamento);
        if (!Number.isInteger(codigoPagamento) || codigoPagamento <= 0) {
          const err = new Error(`Código inválido no pagamento distribuído ${indice + 1}.`);
          err.statusCode = 400;
          throw err;
        }

        return {
          codigoPagamento,
          valor: this._validarNumeroPositivo(item?.valor, `valor do pagamento ${indice + 1}`),
          data: this._parseDate(item?.data),
          observacao: item?.observacao || null,
          empresa: item?.empresa ?? null,
          saida: item?.saida ?? null,
          pdv: item?.pdv ?? null
        };
      });

      const codigos = normalizados.map((item) => item.codigoPagamento);
      if (new Set(codigos).size !== codigos.length) {
        const err = new Error('Há código de pagamento repetido na distribuição.');
        err.statusCode = 400;
        throw err;
      }

      const existentes = await client.query(`
        SELECT origem_pagamento_codigo
        FROM prestacao_pagamentos
        WHERE origem_sistema = 'PEDIDO_LEGADO'
          AND origem_pagamento_codigo = ANY($1::bigint[])

        UNION ALL

        SELECT origem_pagamento_codigo
        FROM prestacao_pagamento_origens
        WHERE origem_pagamento_codigo = ANY($1::bigint[])
      `, [codigos]);

      if (existentes.rows.length) {
        const err = new Error('Um dos pagamentos distribuídos já está vinculado a uma prestação.');
        err.statusCode = 409;
        throw err;
      }

      const valorTotal = Number(
        normalizados.reduce((total, item) => total + item.valor, 0).toFixed(2)
      );
      const primeiro = normalizados[0];

      // Na prestação existe somente um pagamento: o valor original do comprovante.
      // A divisão entre pedidos fica guardada em uma tabela técnica de origens,
      // sem quebrar o valor que o fornecedor enxerga.
      const pagamentoRes = await client.query(`
        INSERT INTO prestacao_pagamentos (
          prestacao_id,
          data_pagamento,
          valor,
          observacao,
          origem_sistema,
          origem_pagamento_codigo,
          origem_empresa,
          origem_saida,
          origem_pdv,
          origem_atualizado_em
        )
        VALUES ($1, $2, $3, $4, 'PEDIDO_LEGADO_DISTRIBUICAO', NULL, NULL, NULL, NULL, NOW())
        RETURNING *
      `, [
        idPrestacao,
        primeiro.data,
        valorTotal,
        primeiro.observacao
      ]);

      const pagamentoPrestacao = pagamentoRes.rows[0];

      for (const item of normalizados) {
        await client.query(`
          INSERT INTO prestacao_pagamento_origens (
            prestacao_pagamento_id,
            origem_pagamento_codigo,
            origem_empresa,
            origem_saida,
            origem_pdv,
            atualizado_em
          ) VALUES ($1, $2, $3, $4, $5, NOW())
        `, [
          pagamentoPrestacao.id,
          item.codigoPagamento,
          item.empresa,
          item.saida,
          item.pdv
        ]);
      }

      await this._recalcular(idPrestacao, client);
      await this._registrarLog(
        idPrestacao,
        'CRIAR_PAGAMENTO_DISTRIBUIDO',
        `Pagamento único vinculado: R$ ${valorTotal.toFixed(2)} distribuído internamente entre ${normalizados.length} pedido(s)`,
        client
      );
      await client.query('COMMIT');
      return [pagamentoPrestacao];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async atualizarPagamentoVinculadoPedido(codigoPagamento, data = {}) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const vinculo = await this.buscarPagamentoVinculadoPedido(codigoPagamento, client);
      if (!vinculo) {
        const err = new Error('Vínculo do pagamento com a prestação não encontrado.');
        err.statusCode = 404;
        throw err;
      }

      if(vinculo.origem_sistema==='PEDIDO_LEGADO_CHEQUE'){const e=new Error('Altere o encaminhamento integral no controle de cheques.');e.statusCode=409;throw e;}
      await this._assertAberta(vinculo.prestacao_id, client);

      if (vinculo.origem_mapeamento_id) {
        await client.query(`
          UPDATE prestacao_pagamento_origens
          SET origem_empresa = $1,
              origem_saida = $2,
              origem_pdv = $3,
              atualizado_em = NOW()
          WHERE id = $4
        `, [
          data.empresa ?? vinculo.vinculo_origem_empresa ?? null,
          data.saida ?? vinculo.vinculo_origem_saida ?? null,
          data.pdv ?? vinculo.vinculo_origem_pdv ?? null,
          vinculo.origem_mapeamento_id
        ]);

        await this._registrarLog(
          vinculo.prestacao_id,
          'ATUALIZAR_ORIGEM_PAGAMENTO_DISTRIBUIDO',
          `Origem interna atualizada: código ${codigoPagamento}. O valor original da prestação foi mantido.`,
          client
        );
        await client.query('COMMIT');
        return vinculo;
      }

      const valor = this._validarNumeroPositivo(data.valor, 'valor');
      const result = await client.query(`
        UPDATE prestacao_pagamentos
        SET data_pagamento = $1,
            valor = $2,
            observacao = $3,
            origem_empresa = $4,
            origem_saida = $5,
            origem_pdv = $6,
            origem_atualizado_em = NOW()
        WHERE id = $7
        RETURNING *
      `, [
        this._parseDate(data.data),
        valor,
        data.observacao || null,
        data.empresa ?? vinculo.origem_empresa,
        data.saida ?? vinculo.origem_saida,
        data.pdv ?? vinculo.origem_pdv,
        vinculo.id
      ]);

      await this._recalcular(vinculo.prestacao_id, client);
      await this._registrarLog(
        vinculo.prestacao_id,
        'ATUALIZAR_PAGAMENTO_PEDIDO',
        `Pagamento do pedido atualizado: código ${codigoPagamento}, valor R$ ${valor.toFixed(2)}`,
        client
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async deletarPagamentoVinculadoPedido(codigoPagamento) {
    await this._ensureSchema();
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const vinculo = await this.buscarPagamentoVinculadoPedido(codigoPagamento, client);
      if (!vinculo) {
        await client.query('COMMIT');
        return null;
      }

      if(vinculo.origem_sistema==='PEDIDO_LEGADO_CHEQUE'){const e=new Error('Altere o encaminhamento integral no controle de cheques.');e.statusCode=409;throw e;}
      await this._assertAberta(vinculo.prestacao_id, client);

      if (vinculo.origem_mapeamento_id) {
        await client.query(`DELETE FROM prestacao_pagamento_origens WHERE id = $1`, [vinculo.origem_mapeamento_id]);
        const restantes = await client.query(`
          SELECT COUNT(*)::int AS quantidade
          FROM prestacao_pagamento_origens
          WHERE prestacao_pagamento_id = $1
        `, [vinculo.id]);
        const quantidadeRestante = Number(restantes.rows[0]?.quantidade || 0);

        if (quantidadeRestante === 0) {
          await client.query(`DELETE FROM prestacao_pagamentos WHERE id = $1`, [vinculo.id]);
          await this._recalcular(vinculo.prestacao_id, client);
          await this._registrarLog(
            vinculo.prestacao_id,
            'DELETAR_PAGAMENTO_DISTRIBUIDO',
            `Pagamento original removido da prestação após exclusão da última origem: código ${codigoPagamento}`,
            client
          );
        } else {
          await this._registrarLog(
            vinculo.prestacao_id,
            'DELETAR_ORIGEM_PAGAMENTO_DISTRIBUIDO',
            `Origem interna removida: código ${codigoPagamento}. O valor original da prestação foi mantido.`,
            client
          );
        }

        await client.query('COMMIT');
        return vinculo;
      }

      await client.query(`DELETE FROM prestacao_pagamentos WHERE id = $1`, [vinculo.id]);
      await this._recalcular(vinculo.prestacao_id, client);
      await this._registrarLog(
        vinculo.prestacao_id,
        'DELETAR_PAGAMENTO_PEDIDO',
        `Pagamento do pedido removido: código ${codigoPagamento}`,
        client
      );
      await client.query('COMMIT');
      return vinculo;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async atualizarOrigemPagamentoVinculado(codigoPagamentoAtual, data = {}) {
    await this._ensureSchema();
    const codigoAtual = Number(codigoPagamentoAtual);
    const novoCodigo = Number(data.novoCodigoPagamento);

    if (!Number.isInteger(codigoAtual) || codigoAtual <= 0 || !Number.isInteger(novoCodigo) || novoCodigo <= 0) {
      const err = new Error('Código inválido ao restaurar o vínculo do pagamento.');
      err.statusCode = 400;
      throw err;
    }

    const mapeado = await pool.query(`
      UPDATE prestacao_pagamento_origens
      SET origem_pagamento_codigo = $1,
          origem_empresa = $2,
          origem_saida = $3,
          origem_pdv = $4,
          atualizado_em = NOW()
      WHERE origem_pagamento_codigo = $5
        AND NOT EXISTS(SELECT 1 FROM prestacao_pagamentos pg WHERE pg.id=prestacao_pagamento_origens.prestacao_pagamento_id AND pg.origem_sistema='PEDIDO_LEGADO_CHEQUE')
      RETURNING *
    `, [
      novoCodigo,
      data.empresa ?? null,
      data.saida ?? null,
      data.pdv ?? null,
      codigoAtual
    ]);

    if (mapeado.rows[0]) {
      return mapeado.rows[0];
    }

    const result = await pool.query(`
      UPDATE prestacao_pagamentos
      SET origem_pagamento_codigo = $1,
          origem_empresa = $2,
          origem_saida = $3,
          origem_pdv = $4,
          origem_atualizado_em = NOW()
      WHERE origem_sistema = 'PEDIDO_LEGADO'
        AND origem_pagamento_codigo = $5
      RETURNING *
    `, [
      novoCodigo,
      data.empresa ?? null,
      data.saida ?? null,
      data.pdv ?? null,
      codigoAtual
    ]);

    return result.rows[0] || null;
  }


  async sincronizarParticaoPagamentosPedido({ pagamentos = {}, pedidoOriginal = {}, pedidoNovo = {} } = {}) {
    await this._ensureSchema();

    const movidos = Array.isArray(pagamentos?.movidos) ? pagamentos.movidos : [];
    const divididos = Array.isArray(pagamentos?.divididos) ? pagamentos.divididos : [];

    if (!movidos.length && !divididos.length) {
      return { atualizados: 0, divididos: 0, prestacoesRecalculadas: 0 };
    }

    const client = await pool.connect();
    const prestacoesAfetadas = new Set();
    let atualizados = 0;
    let quantidadeDivididos = 0;

    try {
      await client.query('BEGIN');

      for (const movimento of movidos) {
        const codigo = Number(movimento?.codigo);
        if (!Number.isInteger(codigo) || codigo <= 0) continue;

        const direto = await client.query(
          `
            UPDATE prestacao_pagamentos
               SET origem_empresa = $1,
                   origem_saida = $2,
                   origem_pdv = $3,
                   origem_atualizado_em = NOW()
             WHERE origem_sistema = 'PEDIDO_LEGADO'
               AND origem_pagamento_codigo = $4
            RETURNING prestacao_id
          `,
          [
            pedidoNovo?.empresa ?? null,
            pedidoNovo?.saida ?? pedidoNovo?.idMestre ?? null,
            pedidoNovo?.pdv ?? null,
            codigo
          ]
        );

        direto.rows.forEach((row) => prestacoesAfetadas.add(Number(row.prestacao_id)));
        atualizados += direto.rowCount || 0;

        const mapeado = await client.query(
          `
            WITH alterados AS (
              UPDATE prestacao_pagamento_origens
                 SET origem_empresa = $1,
                     origem_saida = $2,
                     origem_pdv = $3,
                     atualizado_em = NOW()
               WHERE origem_pagamento_codigo = $4
                 AND NOT EXISTS(SELECT 1 FROM prestacao_pagamentos pg WHERE pg.id=prestacao_pagamento_origens.prestacao_pagamento_id AND pg.origem_sistema='PEDIDO_LEGADO_CHEQUE')
              RETURNING prestacao_pagamento_id
            )
            SELECT pg.prestacao_id
            FROM alterados a
            INNER JOIN prestacao_pagamentos pg ON pg.id = a.prestacao_pagamento_id
          `,
          [
            pedidoNovo?.empresa ?? null,
            pedidoNovo?.saida ?? pedidoNovo?.idMestre ?? null,
            pedidoNovo?.pdv ?? null,
            codigo
          ]
        );

        mapeado.rows.forEach((row) => prestacoesAfetadas.add(Number(row.prestacao_id)));
        atualizados += mapeado.rowCount || 0;
      }

      for (const divisao of divididos) {
        const codigoOriginal = Number(divisao?.codigoOriginal);
        const codigoNovo = Number(divisao?.codigoNovo);
        const valorOriginal = Number(divisao?.valorOriginal);
        const valorNovo = Number(divisao?.valorNovo);

        if (
          !Number.isInteger(codigoOriginal) || codigoOriginal <= 0
          || !Number.isInteger(codigoNovo) || codigoNovo <= 0
          || !Number.isFinite(valorOriginal) || valorOriginal <= 0
          || !Number.isFinite(valorNovo) || valorNovo <= 0
        ) {
          continue;
        }

        // Se o pagamento já fazia parte de uma distribuição, apenas acrescenta
        // a nova origem técnica. O valor do comprovante na prestação não muda.
        const mapaAtualRes = await client.query(`
          SELECT o.*, pg.prestacao_id,pg.origem_sistema
          FROM prestacao_pagamento_origens o
          INNER JOIN prestacao_pagamentos pg ON pg.id = o.prestacao_pagamento_id
          WHERE o.origem_pagamento_codigo = $1
          FOR UPDATE OF o, pg
        `, [codigoOriginal]);
        const mapaAtual = mapaAtualRes.rows[0] || null;

        if (mapaAtual) {
          if(mapaAtual.origem_sistema==='PEDIDO_LEGADO_CHEQUE'){const e=new Error('Cheque vinculado a encaminhamento não pode ser dividido.');e.statusCode=409;throw e;}
          await client.query(`
            UPDATE prestacao_pagamento_origens
            SET origem_empresa = $1,
                origem_saida = $2,
                origem_pdv = $3,
                atualizado_em = NOW()
            WHERE id = $4
          `, [
            pedidoOriginal?.empresa ?? mapaAtual.origem_empresa,
            pedidoOriginal?.saida ?? pedidoOriginal?.idMestre ?? mapaAtual.origem_saida,
            pedidoOriginal?.pdv ?? mapaAtual.origem_pdv,
            mapaAtual.id
          ]);

          await client.query(`
            INSERT INTO prestacao_pagamento_origens (
              prestacao_pagamento_id,
              origem_pagamento_codigo,
              origem_empresa,
              origem_saida,
              origem_pdv,
              atualizado_em
            ) VALUES ($1, $2, $3, $4, $5, NOW())
          `, [
            mapaAtual.prestacao_pagamento_id,
            codigoNovo,
            pedidoNovo?.empresa ?? null,
            pedidoNovo?.saida ?? pedidoNovo?.idMestre ?? null,
            pedidoNovo?.pdv ?? null
          ]);

          prestacoesAfetadas.add(Number(mapaAtual.prestacao_id));
          quantidadeDivididos += 1;
          continue;
        }

        // Pagamento simples que acabou de ser dividido pela partição do pedido:
        // converte o vínculo para múltiplas origens, mas mantém uma única linha
        // e o valor original do comprovante na prestação do fornecedor.
        const atualResult = await client.query(
          `
            SELECT *
            FROM prestacao_pagamentos
            WHERE origem_sistema = 'PEDIDO_LEGADO'
              AND origem_pagamento_codigo = $1
            FOR UPDATE
          `,
          [codigoOriginal]
        );

        const atual = atualResult.rows[0];
        if (!atual) continue;

        await client.query(`
          UPDATE prestacao_pagamentos
          SET origem_sistema = 'PEDIDO_LEGADO_DISTRIBUICAO',
              origem_pagamento_codigo = NULL,
              origem_empresa = NULL,
              origem_saida = NULL,
              origem_pdv = NULL,
              origem_atualizado_em = NOW()
          WHERE id = $1
        `, [atual.id]);

        await client.query(`
          INSERT INTO prestacao_pagamento_origens (
            prestacao_pagamento_id,
            origem_pagamento_codigo,
            origem_empresa,
            origem_saida,
            origem_pdv,
            atualizado_em
          ) VALUES
            ($1, $2, $3, $4, $5, NOW()),
            ($1, $6, $7, $8, $9, NOW())
        `, [
          atual.id,
          codigoOriginal,
          pedidoOriginal?.empresa ?? atual.origem_empresa,
          pedidoOriginal?.saida ?? pedidoOriginal?.idMestre ?? atual.origem_saida,
          pedidoOriginal?.pdv ?? atual.origem_pdv,
          codigoNovo,
          pedidoNovo?.empresa ?? null,
          pedidoNovo?.saida ?? pedidoNovo?.idMestre ?? null,
          pedidoNovo?.pdv ?? null
        ]);

        prestacoesAfetadas.add(Number(atual.prestacao_id));
        quantidadeDivididos += 1;
      }

      // O valor da prestação não é fracionado. O recálculo apenas confirma os
      // totais após eventuais conversões de vínculo.
      for (const prestacaoId of prestacoesAfetadas) {
        if (Number.isInteger(prestacaoId) && prestacaoId > 0) {
          await this._recalcular(prestacaoId, client);
        }
      }

      await client.query('COMMIT');
      return {
        atualizados,
        divididos: quantidadeDivididos,
        prestacoesRecalculadas: prestacoesAfetadas.size
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async prepararResumoWhatsapp(prestacao_id, { incluirSecundario = false } = {}) {
    await this._ensureSchema();

    const cabecalhoRes = await pool.query(`
      SELECT
        p.*,
        f.nome AS fornecedor_nome,
        f.telefone AS fornecedor_telefone,
        f.telefone_secundario AS fornecedor_telefone_secundario
      FROM prestacoes p
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE p.id = $1
    `, [prestacao_id]);

    const cabecalho = cabecalhoRes.rows[0] || null;
    if (!cabecalho) {
      const err = new Error('Prestação não encontrada');
      err.statusCode = 404;
      throw err;
    }

    if (this._statusPrestacao(cabecalho) !== 'ABERTA') {
      const err = new Error('O resumo do WhatsApp só pode ser enviado para uma prestação aberta.');
      err.statusCode = 400;
      throw err;
    }

    const contatos = [{ contato: 'principal', telefone: cabecalho.fornecedor_telefone }];
    if (incluirSecundario) {
      contatos.push({ contato: 'secundário', telefone: cabecalho.fornecedor_telefone_secundario });
    }
    const destinatarios = [];
    const numeros = new Set();
    for (const contato of contatos) {
      const telefone = String(contato.telefone || '').trim();
      if (!telefone) continue;
      // Mesma normalização utilizada pelo provedor (ignora espaços e pontuação).
      const chave = envioWhatsappService.normalizarTelefone(telefone) || telefone;
      if (numeros.has(chave)) continue;
      numeros.add(chave);
      destinatarios.push({ contato: contato.contato, telefone });
    }
    if (!destinatarios.length) {
      const err = new Error('O fornecedor desta prestação não possui telefone cadastrado.');
      err.statusCode = 400;
      throw err;
    }

    const pagamentosRes = await pool.query(`
      SELECT *
      FROM prestacao_pagamentos
      WHERE prestacao_id = $1
      ORDER BY data_pagamento DESC, id DESC
      LIMIT 5
    `, [prestacao_id]);

    const pagamentos = pagamentosRes.rows.reverse();
    Object.assign(cabecalho, await this._calcularTotais(prestacao_id));
    const mensagem = this._montarMensagemResumoWhatsapp(cabecalho, pagamentos);
    return { fornecedor_id: cabecalho.fornecedor_id, fornecedor: cabecalho.fornecedor_nome,
      telefone: String(cabecalho.fornecedor_telefone || destinatarios[0].telefone),
      destinatarios, quantidade_pagamentos: pagamentos.length, mensagem };
  }

  async enviarResumoWhatsapp(prestacao_id, { validarResumo, incluirSecundario = false } = {}) {
    await this._ensureSchema();
    await this._recalcular(prestacao_id);
    const previa = await this.prepararResumoWhatsapp(prestacao_id, { incluirSecundario });
    if (validarResumo) await validarResumo(previa);
    const envios = [];
    for (const destinatario of previa.destinatarios) {
      const { contato, telefone } = destinatario;
      try {
        const envio = await envioWhatsappService.enviarMensagem({
          telefone,
          mensagem: previa.mensagem
        });
        if (!envio || envio.success !== true) throw new Error('Provedor não confirmou o aceite.');
        envios.push({ contato, telefone: envio.telefone || telefone, aceito: true });
      } catch (error) {
        // A falha em um contato não deve impedir a tentativa para o outro.
        console.error(`Erro ao enviar resumo ao contato ${contato} da prestação ${prestacao_id}:`, error.message);
        envios.push({ contato, telefone, aceito: false });
      }
    }
    const aceitos = envios.filter(envio => envio.aceito);
    const pendentes = envios.filter(envio => !envio.aceito).map(envio => envio.contato);
    const resultado = {
      fornecedor: previa.fornecedor,
      telefone: aceitos[0]?.telefone || previa.telefone,
      quantidade_pagamentos: previa.quantidade_pagamentos,
      quantidade_destinatarios: envios.length,
      quantidade_enviados: aceitos.length,
      envios,
      mensagem: previa.mensagem
    };

    await this._registrarLog(
      prestacao_id,
      'ENVIAR_WHATSAPP_RESUMO',
      `Resumo com ${previa.quantidade_pagamentos} pagamento(s): aceite confirmado para ${aceitos.length} de ${envios.length} contato(s).` +
        (pendentes.length ? ` Sem aceite confirmado: ${pendentes.join(', ')}.` : '')
    );

    if (pendentes.length) {
      const err = new Error(`Resumo aceito pelo provedor para ${aceitos.length} de ${envios.length} contato(s). Sem confirmação para: ${pendentes.join(', ')}.` +
        (aceitos.length ? ' Evite reenviar a ambos sem conferir o WhatsApp.' : ' Confira os telefones e a conexão do WhatsApp.'));
      err.statusCode = 502;
      err.dadosEnvio = resultado;
      throw err;
    }
    return resultado;
  }

  async enviarPdfWhatsapp(prestacao_id) {
    await this._ensureSchema();
    await this._recalcular(prestacao_id);

    const cabecalhoRes = await pool.query(`
      SELECT
        p.*,
        f.nome AS fornecedor_nome,
        f.telefone AS fornecedor_telefone
      FROM prestacoes p
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE p.id = $1
    `, [prestacao_id]);

    const cabecalho = cabecalhoRes.rows[0] || null;
    if (!cabecalho) {
      const err = new Error('Prestação não encontrada');
      err.statusCode = 404;
      throw err;
    }

    if (!String(cabecalho.fornecedor_telefone || '').trim()) {
      const err = new Error('O fornecedor desta prestação não possui telefone cadastrado.');
      err.statusCode = 400;
      throw err;
    }

    const resumo = await this.gerarResumoPrestacao(prestacao_id);
    resumo.cabecalho = {
      ...resumo.cabecalho,
      fornecedor_telefone: cabecalho.fornecedor_telefone
    };

    const pdfBuffer = prestacaoPdfService.gerarPdfPrestacao(resumo);
    const nomeArquivo = this._montarNomeArquivoPdf(cabecalho);
    const legenda = `Prestação ${cabecalho.titulo || `#${cabecalho.id}`} - ${cabecalho.fornecedor_nome || 'Fornecedor'}`;

    const envio = await envioWhatsappService.enviarDocumentoPdf({
      telefone: cabecalho.fornecedor_telefone,
      documentoBase64: pdfBuffer.toString('base64'),
      nomeArquivo,
      legenda
    });

    await this._registrarLog(
      prestacao_id,
      'ENVIAR_WHATSAPP_PDF',
      `PDF da prestação enviado ao fornecedor: ${nomeArquivo}`
    );

    return {
      fornecedor: cabecalho.fornecedor_nome,
      telefone: envio.telefone,
      nome_arquivo: nomeArquivo
    };
  }

  // ─── RESUMO ───────────────────────────────────────────────────

  async gerarResumoPrestacao(prestacao_id) {
    await this._ensureSchema();

    const cabecalhoRes = await pool.query(`
      SELECT p.*, f.nome AS fornecedor_nome
      FROM prestacoes p
      LEFT JOIN fornecedores f ON f.id = p.fornecedor_id
      WHERE p.id = $1
    `, [prestacao_id]);
    const cabecalho = cabecalhoRes.rows[0] || null;

    const materiaisRes = await pool.query(`
      SELECT * FROM prestacao_itens WHERE prestacao_id = $1 ORDER BY id ASC
    `, [prestacao_id]);

    const pagamentosRes = await pool.query(`
      SELECT * FROM prestacao_pagamentos WHERE prestacao_id = $1 ORDER BY data_pagamento ASC, id ASC
    `, [prestacao_id]);

    const creditosOrigemRes = await pool.query(`
      SELECT *
      FROM prestacao_creditos_fornecedor
      WHERE prestacao_origem_id = $1
      ORDER BY id ASC
    `, [prestacao_id]);

    const creditosDestinoRes = await pool.query(`
      SELECT *
      FROM prestacao_creditos_fornecedor
      WHERE prestacao_destino_id = $1
      ORDER BY id ASC
    `, [prestacao_id]);

    const total_material = parseFloat(cabecalho ? cabecalho.total_material : 0);
    const total_pago = parseFloat(cabecalho ? cabecalho.total_pago : 0);
    const saldo_restante = parseFloat(cabecalho ? cabecalho.saldo_restante : 0);
    const peso_total = materiaisRes.rows.reduce((acc, i) => acc + (i.unidade === 'UN' ? 0 : parseFloat(i.peso_kg || 0)), 0);

    return {
      cabecalho,
      materiais: materiaisRes.rows,
      pagamentos: pagamentosRes.rows,
      creditos_origem: creditosOrigemRes.rows,
      creditos_destino: creditosDestinoRes.rows,
      totais: {
        peso_total,
        total_material,
        total_pago,
        saldo_restante
      }
    };
  }

  // ─── HELPERS PRIVADOS ─────────────────────────────────────────

  async _ensureSchema() {
    if (!this._schemaReady) {
      this._schemaReady = this._runEnsureSchema().catch((error) => {
        this._schemaReady = null;
        throw error;
      });
    }
    return this._schemaReady;
  }

  async _runEnsureSchema() {
    await pool.query(`ALTER TABLE prestacoes ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ABERTA'`);
    await pool.query(`UPDATE prestacoes SET status = 'ABERTA' WHERE status IS NULL OR TRIM(status) = ''`);
    await pool.query(`ALTER TABLE prestacoes ALTER COLUMN status SET DEFAULT 'ABERTA'`);
    await pool.query(`ALTER TABLE prestacoes ADD COLUMN IF NOT EXISTS concluida_em TIMESTAMP NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS credito_origem_id INTEGER NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS origem_sistema VARCHAR(30) NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS origem_pagamento_codigo BIGINT NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS origem_empresa INTEGER NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS origem_saida BIGINT NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS origem_pdv INTEGER NULL`);
    await pool.query(`ALTER TABLE prestacao_pagamentos ADD COLUMN IF NOT EXISTS origem_atualizado_em TIMESTAMP NULL`);
    // Mantém colunas legadas peso_kg/preco_por_kg como quantidade/preço unitário
    // para compatibilidade; unidade distingue peças de quilogramas.
    await pool.query(`ALTER TABLE prestacao_itens ADD COLUMN IF NOT EXISTS unidade VARCHAR(2) NOT NULL DEFAULT 'KG'`);
    await pool.query(`ALTER TABLE prestacao_itens ADD COLUMN IF NOT EXISTS movimentado_em TIMESTAMP NULL`);
    await pool.query(`
      UPDATE prestacao_itens i
      SET movimentado_em = COALESCE(p.data_referencia::timestamp, NOW())
      FROM prestacoes p
      WHERE p.id = i.prestacao_id
        AND i.movimentado_em IS NULL
    `);
    await pool.query(`ALTER TABLE prestacao_itens ALTER COLUMN movimentado_em SET DEFAULT NOW()`);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS prestacao_pagamento_origens (
        id SERIAL PRIMARY KEY,
        prestacao_pagamento_id INTEGER NOT NULL REFERENCES prestacao_pagamentos(id) ON DELETE CASCADE,
        origem_pagamento_codigo BIGINT NOT NULL UNIQUE,
        origem_empresa INTEGER NULL,
        origem_saida BIGINT NULL,
        origem_pdv INTEGER NULL,
        criado_em TIMESTAMP NOT NULL DEFAULT NOW(),
        atualizado_em TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS prestacao_creditos_fornecedor (
        id SERIAL PRIMARY KEY,
        fornecedor_id INTEGER NOT NULL,
        prestacao_origem_id INTEGER NOT NULL UNIQUE,
        prestacao_destino_id INTEGER NULL,
        pagamento_destino_id INTEGER NULL,
        valor NUMERIC(12,2) NOT NULL CHECK (valor > 0),
        status VARCHAR(20) NOT NULL DEFAULT 'PENDENTE',
        criado_em TIMESTAMP NOT NULL DEFAULT NOW(),
        utilizado_em TIMESTAMP NULL,
        cancelado_em TIMESTAMP NULL,
        observacao TEXT NULL
      )
    `);

    await pool.query(`CREATE INDEX IF NOT EXISTS idx_prestacoes_status ON prestacoes(status)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_prestacao_creditos_fornecedor_status ON prestacao_creditos_fornecedor(fornecedor_id, status)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_prestacao_pagamentos_credito_origem ON prestacao_pagamentos(credito_origem_id)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_prestacao_pagamentos_origem_pedido ON prestacao_pagamentos(origem_sistema, origem_pagamento_codigo)`);
    await pool.query(`CREATE INDEX IF NOT EXISTS idx_prestacao_pagamento_origens_pagamento ON prestacao_pagamento_origens(prestacao_pagamento_id)`);
    await pool.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_prestacao_pagamentos_origem_pedido
      ON prestacao_pagamentos(origem_pagamento_codigo)
      WHERE origem_sistema = 'PEDIDO_LEGADO' AND origem_pagamento_codigo IS NOT NULL
    `);
  }

  async _aplicarCreditosPendentes(prestacao, client = pool) {
    const creditosRes = await client.query(`
      SELECT *
      FROM prestacao_creditos_fornecedor
      WHERE fornecedor_id = $1 AND status = 'PENDENTE'
      ORDER BY criado_em ASC, id ASC
      FOR UPDATE
    `, [prestacao.fornecedor_id]);

    const aplicados = [];
    for (const credito of creditosRes.rows) {
      const valor = this._toNumber(credito.valor);
      const obs = `Crédito transferido da prestação #${credito.prestacao_origem_id}`;
      const pagRes = await client.query(`
        INSERT INTO prestacao_pagamentos
          (prestacao_id, data_pagamento, valor, observacao, credito_origem_id)
        VALUES
          ($1, CURRENT_DATE, $2, $3, $4)
        RETURNING *
      `, [prestacao.id, valor, obs, credito.id]);
      const pagamento = pagRes.rows[0];

      await client.query(`
        UPDATE prestacao_creditos_fornecedor
        SET status = 'UTILIZADO',
            prestacao_destino_id = $1,
            pagamento_destino_id = $2,
            utilizado_em = NOW()
        WHERE id = $3
      `, [prestacao.id, pagamento.id, credito.id]);

      await this._registrarLog(prestacao.id, 'APLICAR_CREDITO', `${obs}: R$ ${valor.toFixed(2)}`, client);
      aplicados.push({ ...credito, pagamento_destino_id: pagamento.id });
    }

    return aplicados;
  }

  async _devolverCreditosConsumidosPelaPrestacao(prestacao_id, client = pool) {
    await client.query(`
      UPDATE prestacao_creditos_fornecedor c
      SET status = 'PENDENTE',
          prestacao_destino_id = NULL,
          pagamento_destino_id = NULL,
          utilizado_em = NULL
      FROM prestacao_pagamentos p
      WHERE p.prestacao_id = $1
        AND p.credito_origem_id = c.id
        AND c.status = 'UTILIZADO'
    `, [prestacao_id]);
  }

  async _calcularTotais(prestacao_id, client = pool) {
    const itensRes = await client.query(`
      SELECT COALESCE(SUM(total_item), 0) AS total_material
      FROM prestacao_itens
      WHERE prestacao_id = $1
    `, [prestacao_id]);
    const total_material = parseFloat(itensRes.rows[0].total_material);

    const pagRes = await client.query(`
      SELECT COALESCE(SUM(valor), 0) AS total_pago
      FROM prestacao_pagamentos
      WHERE prestacao_id = $1
    `, [prestacao_id]);
    const total_pago = parseFloat(pagRes.rows[0].total_pago);

    const saldo_restante = total_material - total_pago;
    return { total_material, total_pago, saldo_restante };
  }

  async _recalcular(prestacao_id, client = pool) {
    const { total_material, total_pago, saldo_restante } = await this._calcularTotais(prestacao_id, client);
    await client.query(`
      UPDATE prestacoes
      SET total_material = $1, total_pago = $2, saldo_restante = $3
      WHERE id = $4
    `, [total_material, total_pago, saldo_restante, prestacao_id]);
  }

  async _registrarLog(prestacao_id, tipo, descricao, client = pool) {
    await client.query(`
      INSERT INTO prestacao_logs (prestacao_id, tipo, descricao)
      VALUES ($1, $2, $3)
    `, [prestacao_id, tipo, descricao]);
  }

  async _buscarPrestacaoForUpdate(id, client = pool) {
    const result = await client.query(`
      SELECT *
      FROM prestacoes
      WHERE id = $1
      FOR UPDATE
    `, [id]);
    return result.rows[0] || null;
  }

  async _assertAberta(id, client = pool) {
    const prestacao = await this._buscarPrestacaoForUpdate(id, client);
    if (!prestacao) {
      const err = new Error('Prestação não encontrada');
      err.statusCode = 404;
      throw err;
    }
    if (this._statusPrestacao(prestacao) !== 'ABERTA') {
      throw new Error('Prestação concluída. Reabra antes de alterar.');
    }
    return prestacao;
  }

  _statusPrestacao(prestacao) {
    const s = String((prestacao && prestacao.status) || 'ABERTA').trim().toUpperCase();
    return ['CONCLUIDA', 'CONCLUÍDA'].includes(s) ? 'CONCLUIDA' : 'ABERTA';
  }

  _normalizarStatusFiltro(status) {
    const s = String(status || 'ABERTA').trim().toUpperCase();
    if (s === 'TODAS') return 'TODAS';
    if (['CONCLUIDA', 'CONCLUÍDA'].includes(s)) return 'CONCLUIDA';
    return 'ABERTA';
  }

  _statusSql(columnExpression) {
    return `CASE WHEN UPPER(TRIM(COALESCE(${columnExpression}::text, ''))) IN ('CONCLUIDA', 'CONCLUÍDA') THEN 'CONCLUIDA' ELSE 'ABERTA' END`;
  }

  _validarNumeroPositivo(value, campo) {
    const n = this._toNumber(value);
    if (!Number.isFinite(n) || n <= 0) {
      throw new Error(`${campo} deve ser maior que zero.`);
    }
    return n;
  }

  _validarNumeroNaoNegativo(value, campo) {
    const n = this._toNumber(value);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`${campo} não pode ser negativo.`);
    }
    return n;
  }

  _montarMensagemResumoWhatsapp(cabecalho, pagamentos) {
    const linhas = [
      '*RESUMO DA PRESTAÇÃO - ALUMÍNIO JR*',
      `Fornecedor: ${String(cabecalho.fornecedor_nome || 'Não informado').trim()}`,
      `Prestação: ${String(cabecalho.titulo || `#${cabecalho.id}`).trim()}`,
      `Data de referência: ${this._formatarDataBr(cabecalho.data_referencia)}`,
      '',
      `Valor da compra: *${this._formatarMoedaBr(cabecalho.total_material)}*`,
      '',
      '*Últimos pagamentos (até 5):*'
    ];

    if (!pagamentos.length) {
      linhas.push('Nenhum pagamento registrado.');
    } else {
      pagamentos.forEach((pagamento, index) => {
        const observacao = String(pagamento.observacao || '').trim();
        const detalheObservacao = observacao ? ` - ${observacao}` : '';

        if (index > 0) linhas.push('');
        linhas.push(
          `${index + 1}. ${this._formatarDataBr(pagamento.data_pagamento)} - *${this._formatarMoedaBr(pagamento.valor)}*${detalheObservacao}`
        );
      });
    }

    linhas.push(
      '',
      `Total já pago: *${this._formatarMoedaBr(cabecalho.total_pago)}*`,
      `Saldo restante: *${this._formatarMoedaBr(cabecalho.saldo_restante)}*`
    );
    return linhas.join('\n');
  }

  _montarNomeArquivoPdf(cabecalho) {
    const partes = [cabecalho.id, cabecalho.fornecedor_nome, cabecalho.titulo]
      .filter(Boolean)
      .map((valor) => String(valor)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, ''))
      .filter(Boolean);

    const base = partes.join('_').slice(0, 100) || String(cabecalho.id || 'prestacao');
    return `Prestacao_${base}.pdf`;
  }

  _formatarMoedaBr(value) {
    const numero = this._toNumber(value).toLocaleString('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    return `R$ ${numero}`;
  }

  _formatarDataBr(value) {
    if (!value) return 'Não informada';

    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      const dia = String(value.getUTCDate()).padStart(2, '0');
      const mes = String(value.getUTCMonth() + 1).padStart(2, '0');
      const ano = value.getUTCFullYear();
      return `${dia}/${mes}/${ano}`;
    }

    const texto = String(value).substring(0, 10);
    const match = texto.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}/${match[2]}/${match[1]}` : texto;
  }

  _toNumber(value) {
    if (typeof value === 'string') {
      return Number(value.replace(',', '.'));
    }
    return Number(value || 0);
  }

  _parseDate(value) {
    if (!value) return value;
    // Convert DD/MM/YYYY → YYYY-MM-DD
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
      const [d, m, y] = value.split('/');
      return `${y}-${m}-${d}`;
    }
    return value;
  }
}

module.exports = new PrestacaoContasService();

