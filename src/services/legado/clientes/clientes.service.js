'use strict';

// A rota e o DTO permanecem compatíveis com os consumidores do cadastro.
// A única fonte de leitura deste serviço é public.clientes, no PostgreSQL.
const ERROS = Object.freeze({
  CLIENTES_SOMENTE_LEITURA: Object.freeze({
    status: 409,
    mensagem: 'Alterações de clientes estão temporariamente indisponíveis durante a migração. A consulta continua disponível.'
  }),
  CLIENTES_INDISPONIVEIS: Object.freeze({
    status: 503,
    mensagem: 'Não foi possível consultar os clientes. Tente novamente.'
  }),
  CLIENTE_DADOS_INVALIDOS: Object.freeze({ status: 400, mensagem: 'Nome do cliente é obrigatório.' }),
  CLIENTE_ID_INVALIDO: Object.freeze({ status: 400, mensagem: 'Favorecido inválido.' })
});

class ClientesError extends Error {
  constructor(code) {
    const definicao = ERROS[code];
    if (!definicao) throw new TypeError('Código de erro de clientes inválido.');
    super(definicao.mensagem);
    this.name = 'ClientesError';
    this.status = definicao.status;
    this.code = code;
  }
}

const ACENTOS_PESQUISA = [
  ['á', 'a'], ['à', 'a'], ['â', 'a'], ['ã', 'a'], ['ä', 'a'],
  ['Á', 'A'], ['À', 'A'], ['Â', 'A'], ['Ã', 'A'], ['Ä', 'A'],
  ['é', 'e'], ['è', 'e'], ['ê', 'e'], ['ë', 'e'],
  ['É', 'E'], ['È', 'E'], ['Ê', 'E'], ['Ë', 'E'],
  ['í', 'i'], ['ì', 'i'], ['î', 'i'], ['ï', 'i'],
  ['Í', 'I'], ['Ì', 'I'], ['Î', 'I'], ['Ï', 'I'],
  ['ó', 'o'], ['ò', 'o'], ['ô', 'o'], ['õ', 'o'], ['ö', 'o'],
  ['Ó', 'O'], ['Ò', 'O'], ['Ô', 'O'], ['Õ', 'O'], ['Ö', 'O'],
  ['ú', 'u'], ['ù', 'u'], ['û', 'u'], ['ü', 'u'],
  ['Ú', 'U'], ['Ù', 'U'], ['Û', 'U'], ['Ü', 'U'],
  ['ç', 'c'], ['Ç', 'C'], ['ñ', 'n'], ['Ñ', 'N'],
  ['ý', 'y'], ['ÿ', 'y'], ['Ý', 'Y']
];
const ACENTUADOS = ACENTOS_PESQUISA.map(([letra]) => letra).join('');
const SEM_ACENTOS = ACENTOS_PESQUISA.map(([, letra]) => letra).join('');
const COLUNAS = `c.id AS favorecido, c.nome, c.razao, c.codigo,
  c.telefone_principal, c.cidade, c.uf, c.desativado`;

function limparTexto(valor) {
  return typeof valor === 'string' ? valor.trim() : '';
}

function textoPesquisaSemAcentos(valor) {
  return limparTexto(valor).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
}

// Os identificadores usados aqui são constantes internas, nunca dados da URL.
// translate reproduz a lista de substituições da API local, sem extensão SQL.
function expressaoSqlSemAcentos(campo) {
  return `UPPER(translate(COALESCE(${campo}, ''), '${ACENTUADOS}', '${SEM_ACENTOS}'))`;
}

function normalizarInteiro(valor) {
  const numero = Number(valor);
  return Number.isInteger(numero) && numero > 0 ? numero : null;
}

function normalizarLimite(valor) {
  const numero = normalizarInteiro(valor);
  return numero ? Math.min(numero, 500) : null;
}

function normalizarStatusLista(valor) {
  const status = limparTexto(valor).toLowerCase();
  if (status === 'inativos' || status === 'inativo') return 'inativos';
  if (status === 'todos' || status === 'all') return 'todos';
  return 'ativos';
}

function normalizarAtivo(valor, padrao = true) {
  if (valor === undefined || valor === null || valor === '') return padrao;
  if (typeof valor === 'boolean') return valor;
  if (typeof valor === 'number') return valor !== 0;
  return ['1', 'true', 's', 'sim', 'ativo', 'ativos'].includes(limparTexto(String(valor)).toLowerCase());
}

function mapearCliente(row) {
  const desativado = limparTexto(row.desativado).toUpperCase() === 'S' ? 'S' : 'N';
  return {
    favorecido: row.favorecido ?? null,
    nome: limparTexto(row.nome),
    razao: limparTexto(row.razao),
    codigo: limparTexto(row.codigo),
    telefonePrincipal: limparTexto(row.telefone_principal),
    cidade: limparTexto(row.cidade),
    uf: limparTexto(row.uf),
    ativo: desativado !== 'S',
    desativado
  };
}

async function alteracaoIndisponivel() {
  // Não acessar pool, gerador de IDs, rede ou serviço externo nesta etapa.
  throw new ClientesError('CLIENTES_SOMENTE_LEITURA');
}

function criarServico({ pool } = {}) {
  async function consultar(sql, params) {
    try {
      // Carregamento sob demanda: inclusive as mutações bloqueadas funcionam
      // sem iniciar o pool. A aplicação inteira reutiliza o mesmo singleton.
      const executor = pool || require('../../../../db/connection');
      const resultado = await executor.query(sql, params);
      if (!resultado || !Array.isArray(resultado.rows)) throw new Error('Resultado inválido.');
      return resultado.rows;
    } catch {
      // Mensagens do driver podem conter SQL, detalhes da conexão ou valores.
      throw new ClientesError('CLIENTES_INDISPONIVEIS');
    }
  }

  async function listarClientes(filtros = {}) {
    const nome = limparTexto(filtros.nome);
    const cidade = limparTexto(filtros.cidade);
    const uf = limparTexto(filtros.uf).toUpperCase();
    const telefone = limparTexto(filtros.telefone).replace(/\D+/g, '');
    const telefoneLocal = telefone.startsWith('55') && (telefone.length === 12 || telefone.length === 13)
      ? telefone.slice(2) : telefone;
    const status = normalizarStatusLista(filtros.status || (normalizarAtivo(filtros.incluirInativos, false) ? 'todos' : 'ativos'));
    const limite = normalizarLimite(filtros.limite);
    const params = [1];
    const parametro = valor => { params.push(valor); return `$${params.length}`; };
    let sql = `SELECT ${COLUNAS} FROM public.clientes c WHERE c.tipofavorecido = $1`;

    // DESATIVADO conserva a semântica exata da API anterior, inclusive NULL.
    if (status === 'ativos') sql += ` AND COALESCE(c.desativado, 'N') = 'N'`;
    else if (status === 'inativos') sql += ` AND COALESCE(c.desativado, 'N') = 'S'`;

    if (nome) {
      const p = parametro(`%${textoPesquisaSemAcentos(nome)}%`);
      // Sem ESCAPE implícito: '%' e '_' continuam curingas e '\\' é literal,
      // como no LIKE sem cláusula ESCAPE usado no Firebird.
      sql += ` AND (${expressaoSqlSemAcentos('c.nome')} LIKE ${p} ESCAPE ''
        OR ${expressaoSqlSemAcentos('c.razao')} LIKE ${p} ESCAPE ''
        OR ${expressaoSqlSemAcentos('c.codigo')} LIKE ${p} ESCAPE '')`;
    }
    if (cidade) {
      sql += ` AND ${expressaoSqlSemAcentos('c.cidade')} LIKE ${parametro(`%${textoPesquisaSemAcentos(cidade)}%`)} ESCAPE ''`;
    }
    if (uf) sql += ` AND UPPER(COALESCE(c.uf, '')) = ${parametro(uf)}`;
    if (telefoneLocal) {
      const candidatos = [...new Set([telefone, telefoneLocal].filter(Boolean))];
      const marcadores = candidatos.map(parametro).join(', ');
      // Preserva os seis caracteres removidos na API local; não consulta FONE2/celular.
      sql += ` AND translate(COALESCE(c.telefone_principal, ''), '()- +.', '') IN (${marcadores})`;
    }

    // Nulos primeiro preserva a ordenação ascendente do Firebird. O ID apenas
    // torna determinística a ordem de nomes iguais, que antes era indefinida.
    sql += ' ORDER BY c.nome ASC NULLS FIRST, c.id ASC';
    if (limite) sql += ` LIMIT ${parametro(limite)}`;
    const rows = await consultar(sql, params);
    return rows.map(mapearCliente);
  }

  async function buscarCliente(favorecido) {
    const id = normalizarInteiro(favorecido);
    if (!id || id > 2147483647) throw new ClientesError('CLIENTE_ID_INVALIDO');
    const rows = await consultar(
      `SELECT ${COLUNAS} FROM public.clientes c WHERE c.id = $1 AND c.tipofavorecido = $2`,
      [id, 1]
    );
    return rows.length ? mapearCliente(rows[0]) : null;
  }

  const campos = { nome: 'nome', razao: 'razao', codigo: 'codigo', telefonePrincipal: 'telefone_principal', cidade: 'cidade', uf: 'uf' };
  function dados(payload) {
    const out = {};
    for (const [key, col] of Object.entries(campos)) {
      if (Object.hasOwn(payload, key)) out[col] = limparTexto(payload[key]);
    }
    if (Object.hasOwn(out, 'uf')) out.uf = out.uf.toUpperCase().slice(0, 2);
    if (Object.hasOwn(payload, 'ativo')) {
      out.ativo = normalizarAtivo(payload.ativo);
      out.desativado = out.ativo ? 'N' : 'S';
    }
    return out;
  }
  function validarId(value) {
    const id = normalizarInteiro(value);
    if (!id || id > 2147483647) throw new ClientesError('CLIENTE_ID_INVALIDO');
    return id;
  }
  async function criarCliente(payload = {}) {
    const d = dados(payload);
    if (!d.nome) throw new ClientesError('CLIENTE_DADOS_INVALIDOS');
    const executor = pool || require('../../../../db/connection');
    const client = await executor.connect();
    try {
      await client.query('BEGIN');
      await client.query('LOCK TABLE public.clientes IN SHARE ROW EXCLUSIVE MODE');
      const result = await client.query(`SELECT GREATEST(COALESCE((SELECT max(id) FROM public.clientes),0), COALESCE((SELECT max(favorecido) FROM erp_legado.favorecidos_origem),0)) + 1 AS id`);
      const id = validarId(result.rows[0].id);
      const row = { id, ...d, ativo: d.ativo ?? true, desativado: d.desativado ?? 'N', tipofavorecido: 1, geografia_status: 'pendente', geografia_motivo: 'cadastro_nativo' };
      const cols = Object.keys(row);
      const saved = await client.query(`INSERT INTO public.clientes AS c (${cols.join(', ')}, datacadastro) VALUES (${cols.map((_,i)=>'
}

module.exports = { ...criarServico(), criarServico, ClientesError };
+(i+1)).join(', ')}, CURRENT_DATE) RETURNING ${COLUNAS}`, Object.values(row));
      await client.query('COMMIT');
      return mapearCliente(saved.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK').catch(()=>{});
      throw err instanceof ClientesError ? err : new ClientesError('CLIENTES_INDISPONIVEIS');
    } finally { client.release(); }
  }
  async function atualizarCliente(value, payload = {}) {
    const id = validarId(value);
    const d = dados(payload);
    if (Object.hasOwn(d,'nome') && !d.nome) throw new ClientesError('CLIENTE_DADOS_INVALIDOS');
    if (Object.hasOwn(d,'cidade') || Object.hasOwn(d,'uf')) {
      d.cidade_id = null; d.geografia_status = 'pendente'; d.geografia_motivo = 'cadastro_alterado';
    }
    const cols = Object.keys(d);
    if (!cols.length) return buscarCliente(id);
    const rows = await consultar(`UPDATE public.clientes c SET ${cols.map((col,i)=>col+' = 
}

module.exports = { ...criarServico(), criarServico, ClientesError };
+(i+1)).join(', ')} WHERE c.id = ${cols.length+1} AND c.tipofavorecido = 1 RETURNING ${COLUNAS}`, [...Object.values(d),id]);
    return rows.length ? mapearCliente(rows[0]) : null;
  }
  return { listarClientes, buscarCliente, criarCliente, atualizarCliente, desativarCliente: id => atualizarCliente(id,{ativo:false}), reativarCliente: id => atualizarCliente(id,{ativo:true}) };
}

module.exports = { ...criarServico(), criarServico, ClientesError };
