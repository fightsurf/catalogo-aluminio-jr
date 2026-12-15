'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const servicePath = path.join(__dirname, '../src/services/legado/carradas-progresso/carradas-progresso.service.js');
const TABLE_PERFIS = 'clientes_etiquetas_volumes';
const TABLE_ETIQUETAS = 'carradas_pedidos_etiquetas_volumes';
const TABLE_LOCAIS = 'carradas_pedidos_local_entrega';
const TABLE_FASES = 'carradas_pedidos_fases';
const pedido = {
  numero: '001001', saida: 501, total: 250, qtdeVolume: 7,
  cliente: { favorecido: 9, nome: 'Cliente do cadastro', telefonePrincipal: '83999990000', cidade: 'Catolé do Rocha', uf: 'PB' }
};
const parametrosPedido = { codigoCarrada: 77, numeroPedido: pedido.numero };

function perfil(id, extra = {}) {
  return {
    id, favorecido: 9, apelido: `Destino ${id}`, texto_etiqueta: 'Receber no depósito',
    nome_impressao: `Loja ${id}`, telefone_impressao: '83988880000',
    cidade_impressao: 'Campina Grande', uf_impressao: 'PB', ativo: true,
    transportadora_id: 10, agencia_recebimento_codigo: 100, logistica_salva: true,
    ...extra
  };
}

function valoresSql(texto) {
  const itens = [];
  let inicio = 0;
  let parenteses = 0;
  for (let indice = 0; indice < texto.length; indice++) {
    if (texto[indice] === '(') parenteses++;
    if (texto[indice] === ')') parenteses--;
    if (texto[indice] === ',' && parenteses === 0) {
      itens.push(texto.slice(inicio, indice).trim());
      inicio = indice + 1;
    }
  }
  itens.push(texto.slice(inicio).trim());
  return itens;
}

function criarAmbiente({ perfis = [perfil(1), perfil(2)], semLocal = false, falharTabela, falharResumo = false } = {}) {
  const transportadoras = [
    { id: 10, nome: 'Excursão do perfil' },
    { id: 20, nome: 'Excursão anterior' },
    { id: 30, nome: 'Redespacho do pedido' }
  ];
  const agencias = [{ codigo: 100, nome: 'Agência do perfil' }, { codigo: 200, nome: 'Agência anterior' }];
  let salvos = {
    [TABLE_PERFIS]: structuredClone(perfis),
    [TABLE_ETIQUETAS]: [{
      codigo_carrada: 77, numero_pedido: pedido.numero, saida: pedido.saida, etiqueta_cliente_id: 2,
      nome_snapshot: 'Nome anterior', telefone_snapshot: '83977770000', cidade_snapshot: 'João Pessoa',
      uf_snapshot: 'PB', texto_snapshot: 'Texto anterior', confirmado_boolean: true,
      enviado_em: '2026-11-01T10:00:00Z', confirmado_em: '2026-11-01T10:01:00Z',
      updated_at: '2026-11-01T10:01:00Z'
    }],
    [TABLE_LOCAIS]: semLocal ? [] : [{
      codigo_carrada: 77, numero_pedido: pedido.numero, saida: pedido.saida,
      transportadora_id: 20, redespacho_transportadora_id: 30,
      agencia_recebimento_codigo: 200, agencia_cidade: 'Agência anterior',
      updated_at: '2026-11-01T10:00:00Z'
    }],
    [TABLE_FASES]: [
      { codigo_carrada: 77, numero_pedido: pedido.numero, saida: pedido.saida, fase_codigo: 'ETIQUETA_VOLUMES', valor_boolean: true },
      { codigo_carrada: 77, numero_pedido: pedido.numero, saida: pedido.saida, fase_codigo: 'LOCAL_ENTREGA', valor_boolean: true }
    ]
  };
  let transacao = null;
  let liberacoes = 0;
  let sequencia = 0;
  const consultas = [];
  const mensagens = [];
  const avisos = [];
  const recalculos = [];
  const resultado = rows => ({ rows: structuredClone(rows), rowCount: rows.length });
  const agora = () => new Date(Date.UTC(2026, 10, 30, 18, 0, ++sequencia)).toISOString();
  const campoSql = (expressao, parametros) => {
    const numero = expressao.match(/^\$(\d+)(?:::[\w\[\]]+)?$/);
    if (numero) return parametros[Number(numero[1]) - 1];
    if (/^TRUE$/i.test(expressao)) return true;
    if (/^FALSE$/i.test(expressao)) return false;
    if (/^NULL$/i.test(expressao)) return null;
    if (/^NOW\(\)$/i.test(expressao)) return agora();
    throw new Error(`Expressão SQL não simulada: ${expressao}`);
  };
  const mesmoPedido = (row, parametros) => {
    const saidas = Array.isArray(parametros[0]) ? parametros[0] : [parametros[0]];
    const numeros = Array.isArray(parametros[1]) ? parametros[1] : [parametros[1]];
    return row.saida != null ? saidas.includes(row.saida) : numeros.includes(row.numero_pedido);
  };
  const enriquecerPerfil = row => ({
    ...row,
    transportadora_nome: transportadoras.find(item => item.id === row.transportadora_id)?.nome || null,
    agencia_recebimento_nome: agencias.find(item => item.codigo === row.agencia_recebimento_codigo)?.nome || null
  });

  async function query(sql, parametros = [], conexao = false) {
    const texto = sql.replace(/\s+/g, ' ').trim();
    consultas.push({ texto, parametros: structuredClone(parametros), conexao, transacao: transacao !== null });
    if (texto === 'BEGIN') {
      assert.equal(transacao, null);
      transacao = structuredClone(salvos);
      return resultado([]);
    }
    if (texto === 'COMMIT') {
      assert.ok(transacao);
      salvos = transacao;
      transacao = null;
      return resultado([]);
    }
    if (texto === 'ROLLBACK') {
      transacao = null;
      return resultado([]);
    }
    if (/^(?:ALTER TABLE|CREATE INDEX)/i.test(texto)) return resultado([]);
    if (texto.includes('to_regclass(')) return resultado([{ fases: true, etiquetas_clientes: true, etiquetas_pedidos: true, local_entrega: true, notificacoes: true }]);
    if (/^SELECT pg_advisory/i.test(texto)) return resultado([]);
    const dados = conexao && transacao ? transacao : salvos;

    if (/^INSERT INTO /i.test(texto)) {
      const partes = texto.match(/^INSERT INTO (\w+)\s*\((.*?)\)\s*VALUES\s*\((.*?)\)\s*(?:ON CONFLICT|RETURNING|$)/i);
      assert.ok(partes, `INSERT não simulado: ${texto}`);
      const [, tabela, colunas, valores] = partes;
      assert.ok(dados[tabela], `Tabela desconhecida: ${tabela}`);
      assert.ok(conexao && transacao, 'gravações do perfil devem usar a transação');
      if (falharTabela === tabela) throw new Error(`Falha simulada em ${tabela}`);
      const row = {};
      const expressoes = valoresSql(valores);
      colunas.split(',').map(item => item.trim()).forEach((coluna, indice) => { row[coluna] = campoSql(expressoes[indice], parametros); });
      const existente = tabela === TABLE_PERFIS ? null : dados[tabela].find(item => item.codigo_carrada === row.codigo_carrada && item.numero_pedido === row.numero_pedido);
      if (existente) Object.assign(existente, row, { updated_at: agora() });
      else {
        if (tabela === TABLE_PERFIS) row.id = Math.max(0, ...dados[tabela].map(item => item.id)) + 1;
        row.updated_at = agora();
        row.created_at = row.updated_at;
        dados[tabela].push(row);
      }
      return resultado([existente || row]);
    }
    if (/^UPDATE clientes_etiquetas_volumes /i.test(texto)) {
      assert.ok(conexao && transacao, 'edições do perfil devem usar a transação');
      if (falharTabela === TABLE_PERFIS) throw new Error(`Falha simulada em ${TABLE_PERFIS}`);
      const row = dados[TABLE_PERFIS].find(item => item.id === parametros[0]);
      if (!row) return resultado([]);
      const trecho = texto.match(/ SET (.*?) WHERE /i)[1];
      for (const atribuicao of valoresSql(trecho)) {
        const partes = atribuicao.match(/^(\w+)\s*=\s*(.*?)$/);
        row[partes[1]] = campoSql(partes[2], parametros);
      }
      return resultado([row]);
    }
    if (/^DELETE FROM carradas_pedidos_fases /i.test(texto)) {
      assert.ok(conexao && transacao, 'fases devem acompanhar a transação da etiqueta');
      dados[TABLE_FASES] = dados[TABLE_FASES].filter(row => !(mesmoPedido(row, parametros) && row.fase_codigo === parametros[2]));
      return resultado([]);
    }
    if (/ FROM carradas_pedidos_etiquetas_volumes p /i.test(texto)) {
      const rows = dados[TABLE_ETIQUETAS].filter(row => mesmoPedido(row, parametros));
      return resultado(rows.map(row => ({ ...dados[TABLE_PERFIS].find(item => item.id === row.etiqueta_cliente_id), ...row })));
    }
    if (/ FROM carradas_pedidos_local_entrega le /i.test(texto)) {
      const rows = dados[TABLE_LOCAIS].filter(row => mesmoPedido(row, parametros));
      return resultado(rows.map(row => ({
        ...row,
        transportadora_nome: transportadoras.find(item => item.id === row.transportadora_id)?.nome || '',
        redespacho_transportadora_nome: transportadoras.find(item => item.id === row.redespacho_transportadora_id)?.nome || '',
        agencia_recebimento_nome: agencias.find(item => item.codigo === row.agencia_recebimento_codigo)?.nome || ''
      })));
    }
    if (/ FROM clientes_etiquetas_volumes(?:\s|$)/i.test(texto)) {
      let rows = dados[TABLE_PERFIS];
      if (/WHERE (?:\w+\.)?id\s*=\s*\$1/i.test(texto)) rows = rows.filter(row => row.id === parametros[0]);
      else if (/WHERE (?:\w+\.)?favorecido\s*=\s*\$1/i.test(texto)) rows = rows.filter(row => row.favorecido === parametros[0]);
      else throw new Error(`Filtro de perfis não simulado: ${texto}`);
      if (/(?:\w+\.)?ativo\s*=\s*TRUE/i.test(texto)) rows = rows.filter(row => row.ativo);
      return resultado(rows.map(enriquecerPerfil));
    }
    if (/ FROM transportadoras /i.test(texto)) {
      const ids = Array.isArray(parametros[0]) ? parametros[0] : [parametros[0]];
      return resultado(transportadoras.filter(row => ids.includes(row.id)));
    }
    if (/ FROM agencias_recebimento /i.test(texto)) return resultado(agencias.filter(row => row.codigo === parametros[0]));
    throw new Error(`SQL não simulado: ${texto}`);
  }

  const client = { query: (sql, params) => query(sql, params, true), release() { liberacoes++; } };
  const pool = { query: (sql, params) => query(sql, params, false), connect: async () => client };
  const proibido = origem => new Proxy({}, { get: (_, metodo) => async () => {
    mensagens.push(`${origem}.${String(metodo)}`);
    throw new Error('Selecionar ou salvar perfil não deve enviar mensagens nem consultar serviços de envio.');
  } });
  const deps = {
    '../../../../db/connection': pool,
    crypto,
    sharp: () => { throw new Error('Sem geração de imagem durante seleção/salvamento'); },
    '../carradas/carradas.service': { buscarResumoCarrada: async codigo => codigo === 77 ? { codigo: 77, pedidos: [structuredClone(pedido)] } : null },
    '../pagamentos/pagamentos.service': proibido('pagamentos'),
    '../../whatsapp/envio-whatsapp.service': proibido('whatsapp'),
    './progresso-notificacoes-config.service': proibido('notificacoes'),
    './carradas-status-resumo.service': { async recalcularStatusCarrada(codigo) { recalculos.push(codigo); if (falharResumo) throw new Error('Resumo indisponível'); } },
    '../legadoBridge.service': proibido('legado'),
    '../pedido/pedidosLegado.service': proibido('pedidosLegado'),
    '../pedidos-cliente/pedidos-cliente.service': proibido('pedidosCliente'),
    '../../logistica/agenciaRecebimentoService': { garantirEstruturaAgencias: async () => {} }
  };
  const modulo = { exports: {} };
  new Function('require', 'module', 'exports', 'console', fs.readFileSync(servicePath, 'utf8'))(
    nome => { assert.ok(nome in deps, `Dependência não simulada: ${nome}`); return deps[nome]; },
    modulo, modulo.exports, { warn: (...args) => avisos.push(args), error: (...args) => avisos.push(args), log() {}, info() {} }
  );
  return {
    service: modulo.exports, consultas, mensagens, avisos, recalculos,
    get dados() { return structuredClone(salvos); },
    get liberacoes() { return liberacoes; }
  };
}

const formulario = {
  ...parametrosPedido, apelido: 'Filial', nomeImpressao: 'Nome da filial',
  telefoneImpressao: '83999991111', cidadeImpressao: 'Campina Grande', ufImpressao: 'pb', textoEtiqueta: 'Conferir volumes'
};

test('salvar perfil captura excursão e agência do pedido junto dos dados da etiqueta', async () => {
  const a = criarAmbiente();
  const retorno = await a.service.salvarPerfilEtiquetaPedido({ ...formulario });
  const novo = a.dados[TABLE_PERFIS].find(row => row.apelido === 'Filial');
  assert.equal(novo.transportadora_id, 20);
  assert.equal(novo.agencia_recebimento_codigo, 200);
  assert.equal(novo.logistica_salva, true);
  assert.equal(novo.uf_impressao, 'PB');
  assert.equal(retorno.atual.etiquetaClienteId, novo.id);
  assert.equal(retorno.localEntrega.transportadoraId, 20);
  const listado = retorno.etiquetas.find(row => row.id === novo.id);
  assert.equal(listado.logisticaSalva, true);
  assert.equal(listado.transportadoraNome, 'Excursão anterior');
  assert.equal(listado.agenciaRecebimentoNome, 'Agência anterior');
  assert.deepEqual(a.mensagens, []);
  assert.equal(a.liberacoes, 1);
});

test('selecionar perfil aplica excursão e agência sem alterar o perfil nem o redespacho', async () => {
  const a = criarAmbiente();
  const perfisAntes = a.dados[TABLE_PERFIS];
  const retorno = await a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: '1' });
  assert.equal(retorno.atual.etiquetaClienteId, 1);
  assert.equal(retorno.atual.nomeImpressao, 'Loja 1');
  assert.equal(retorno.atual.confirmadoBoolean, false);
  assert.equal(retorno.localEntregaAplicado, true);
  assert.equal(retorno.localEntrega.transportadoraId, 10);
  assert.equal(retorno.localEntrega.agenciaRecebimentoCodigo, 100);
  assert.equal(retorno.localEntrega.redespachoTransportadoraId, 30);
  assert.deepEqual(a.dados[TABLE_PERFIS], perfisAntes);
  assert.deepEqual(a.mensagens, []);
  assert.equal(pedido.qtdeVolume, 7);
});

test('perfil antigo sem logística guardada preserva o local já definido no pedido', async () => {
  const a = criarAmbiente({ perfis: [perfil(1, { transportadora_id: null, agencia_recebimento_codigo: null, logistica_salva: false }), perfil(2)] });
  const antes = a.dados[TABLE_LOCAIS];
  const retorno = await a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: 1 });
  assert.equal(retorno.localEntregaAplicado, false);
  assert.equal(retorno.atual.etiquetaClienteId, 1);
  assert.deepEqual(a.dados[TABLE_LOCAIS], antes);
});

test('salvar novamente um perfil antigo passa a guardar o destino atual sem duplicá-lo', async () => {
  const a = criarAmbiente({ perfis: [perfil(1, { transportadora_id: null, agencia_recebimento_codigo: null, logistica_salva: false }), perfil(2)] });
  const retorno = await a.service.salvarPerfilEtiquetaPedido({ ...formulario, etiquetaClienteId: 1 });
  const atualizado = a.dados[TABLE_PERFIS].find(row => row.id === 1);
  assert.equal(a.dados[TABLE_PERFIS].length, 2);
  assert.equal(atualizado.logistica_salva, true);
  assert.equal(atualizado.transportadora_id, 20);
  assert.equal(atualizado.agencia_recebimento_codigo, 200);
  assert.equal(retorno.atual.etiquetaClienteId, 1);
  assert.equal(retorno.atual.nomeImpressao, 'Nome da filial');
});

test('perfil salvo sem agência remove a agência anterior e mantém o redespacho', async () => {
  const a = criarAmbiente({ perfis: [perfil(1, { agencia_recebimento_codigo: null }), perfil(2)] });
  const retorno = await a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: 1 });
  assert.equal(retorno.localEntrega.transportadoraId, 10);
  assert.equal(retorno.localEntrega.agenciaRecebimentoCodigo, null);
  assert.equal(retorno.localEntrega.agenciaRecebimentoNome, '');
  assert.equal(retorno.localEntrega.redespachoTransportadoraId, 30);
  assert.equal(a.dados[TABLE_LOCAIS][0].agencia_cidade, null);
});

test('salvar perfil sem Local de entrega não inventa padrão logístico', async () => {
  const a = criarAmbiente({ semLocal: true });
  await a.service.salvarPerfilEtiquetaPedido({ ...formulario });
  const novo = a.dados[TABLE_PERFIS].find(row => row.apelido === 'Filial');
  assert.equal(novo.logistica_salva, false);
  assert.equal(novo.transportadora_id, null);
  assert.equal(novo.agencia_recebimento_codigo, null);
});

test('perfil de outro cliente ou inativo é recusado sem modificar o pedido', async () => {
  for (const extra of [{ favorecido: 88 }, { ativo: false }]) {
    const a = criarAmbiente({ perfis: [perfil(1, extra), perfil(2)] });
    const antes = a.dados;
    await assert.rejects(a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: 1 }));
    assert.deepEqual(a.dados, antes);
    assert.deepEqual(a.mensagens, []);
  }
});

test('transportadora salva removida é recusada e não aplica metade do perfil', async () => {
  const a = criarAmbiente({ perfis: [perfil(1, { transportadora_id: null }), perfil(2)] });
  const antes = a.dados;
  await assert.rejects(a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: 1 }));
  assert.deepEqual(a.dados, antes);
});

test('falha ao gravar etiqueta desfaz a alteração do perfil e libera conexão', async () => {
  const a = criarAmbiente({ falharTabela: TABLE_ETIQUETAS });
  const antes = a.dados;
  await assert.rejects(a.service.salvarPerfilEtiquetaPedido({ ...formulario, etiquetaClienteId: 1 }), /Falha simulada/);
  assert.deepEqual(a.dados, antes);
  assert.ok(a.consultas.some(item => item.texto === 'ROLLBACK'));
  assert.equal(a.liberacoes, 1);
});

test('falha ao aplicar perfil desfaz destino, etiqueta e fases na mesma transação', async () => {
  for (const falharTabela of [TABLE_LOCAIS, TABLE_ETIQUETAS]) {
    const a = criarAmbiente({ falharTabela });
    const antes = a.dados;
    await assert.rejects(a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: 1 }), /Falha simulada/);
    assert.deepEqual(a.dados, antes);
    assert.ok(a.consultas.some(item => item.texto === 'ROLLBACK'));
    assert.equal(a.liberacoes, 1);
    assert.deepEqual(a.mensagens, []);
  }
});

test('falha no recálculo depois do commit não transforma seleção concluída em erro', async () => {
  const a = criarAmbiente({ falharResumo: true });
  const retorno = await a.service.selecionarPerfilEtiquetaPedido({ ...parametrosPedido, etiquetaClienteId: 1 });
  assert.equal(retorno.localEntregaAplicado, true);
  assert.equal(a.dados[TABLE_ETIQUETAS][0].etiqueta_cliente_id, 1);
  assert.equal(a.dados[TABLE_LOCAIS][0].transportadora_id, 10);
  assert.ok(a.avisos.length > 0);
  assert.ok(!a.consultas.some(item => item.texto === 'ROLLBACK'));
});
