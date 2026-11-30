const express = require('express');
const pool = require('../../../db/connection');
const terminal = require('../../services/admin/sql-terminal.service');
const { criarEstrutura: schema } = require('../../services/fornecedor/migracaoSchema.service');
const router = express.Router();
const valid = n => Number.isInteger(n) && n > 0 && n <= 2147483647;
const tamanhoLote = 100;
const filtro = "f.tipofavorecido = 2 AND (f.desativado = 'N' OR EXISTS (SELECT 1 FROM george_cheques_encaminha gce WHERE gce.favorecido = f.favorecido))";
function registrarErro(operacao, erro) {
  console.error('[fornecedores-migracao]', {
    operacao,
    codigo: erro.code || null,
    coluna: erro.column || null,
    restricao: erro.constraint || null
  });
}
function mensagemErro(erro) {
  const campos = { contato_principal: 'contato principal', telefone: 'telefone', cidade_id: 'cidade', nome: 'nome', id: 'código' };
  if (erro.code === '23502' && Object.hasOwn(campos, erro.column)) {
    return 'O PostgreSQL ainda exige ' + campos[erro.column] + '. Atualize a estrutura da migração de fornecedores.';
  }
  const mensagens = {
    '23505': erro.constraint === 'fornecedores_pkey'
      ? 'O código automático do PostgreSQL está em conflito. Verifique a sequência de fornecedores.'
      : 'Referência Firebird já vinculada a outro fornecedor.',
    '23503': 'Um vínculo do fornecedor não foi encontrado no PostgreSQL.',
    '23502': 'O cadastro exige um campo que não é preenchido pela importação.',
    '23514': 'O cadastro não atende a uma regra de validação do PostgreSQL.',
    '22001': 'Nome do fornecedor excede o tamanho permitido no PostgreSQL.',
    '22021': 'Nome do fornecedor contém caractere inválido para o PostgreSQL.'
  };
  return mensagens[erro.code] || 'Não foi possível gravar o fornecedor. Consulte o registro de erro da migração.';
}
async function legacy(sql) {
  const r = await terminal.executarConsulta(sql);
  if (!Array.isArray(r?.linhas) || r.truncado || Number(r.quantidade_linhas || 0) > r.linhas.length) throw Error('Consulta legada incompleta');
  return r.linhas.map(row => { const x = Object.fromEntries(Object.entries(row).map(([k,v])=>[k.toLowerCase(),v])); return {codigo:Number(x.codigo),nome:String(x.nome ?? '').trim(), ativo:String(x.desativado ?? '').trim() === 'N'}; });
}
async function paginaLegada(cursor) {
  const dados = await legacy('SELECT FIRST 101 f.favorecido AS codigo, f.nome, f.desativado FROM favorecidos f WHERE ' + filtro + ' AND f.favorecido > ' + cursor + ' ORDER BY f.favorecido');
  if (dados.length > tamanhoLote + 1 || dados.some((x, i) => !valid(x.codigo) || x.codigo <= cursor || (i && x.codigo <= dados[i - 1].codigo))) {
    throw Error('Códigos inválidos na consulta legada');
  }
  return {
    legado: dados.slice(0, tamanhoLote),
    proximo: dados.length > tamanhoLote ? dados[tamanhoLote - 1].codigo : null
  };
}
router.get('/', async (req,res)=>{
  try {
    const cursor=Number(req.query.apos ?? 0);
    if (cursor!==0 && !valid(cursor)) return res.status(400).json({erro:'Cursor inválido'});
    await schema();
    const pagina = await paginaLegada(cursor);
    const {rows}=await pool.query('SELECT id,nome,referencia_firebird FROM public.fornecedores ORDER BY nome,id');
    res.json({...pagina,fornecedores:rows});
  } catch(e){registrarErro('consultar',e);res.status(502).json({erro:'Não foi possível consultar os bancos.'});}
});
router.post('/',async(req,res)=>{
  const codigo=Number(req.body?.codigo), id=req.body?.id==null?null:Number(req.body.id);
  if(!valid(codigo)||(id!==null&&!valid(id))) return res.status(400).json({erro:'Código inválido'});
  try {
    await schema();
    const dados=await legacy('SELECT f.favorecido AS codigo,f.nome,f.desativado FROM favorecidos f WHERE '+filtro+' AND f.favorecido = '+codigo);
    if(dados.length!==1||dados[0].codigo!==codigo||!dados[0].nome) return res.status(409).json({erro:'Fornecedor legado inválido'});
    const nome=dados[0].nome;
    const r=id===null?await pool.query('INSERT INTO public.fornecedores(nome,referencia_firebird) VALUES ($1,$2) ON CONFLICT (referencia_firebird) DO NOTHING RETURNING id',[nome,codigo]):await pool.query('UPDATE public.fornecedores SET referencia_firebird=$1 WHERE id=$2 AND (referencia_firebird IS NULL OR referencia_firebird=$1) RETURNING id',[codigo,id]);
    if (!r.rowCount && id === null) {
      const existente = await pool.query('SELECT id FROM public.fornecedores WHERE referencia_firebird=$1', [codigo]);
      if (existente.rowCount) return res.json({id:existente.rows[0].id});
    }
    if(!r.rowCount) return res.status(409).json({erro:'Já importado ou vínculo indisponível'});
    res.json({id:r.rows[0].id});
  } catch(e){registrarErro('gravar',e);res.status(e.code==='23505'?409:502).json({erro:mensagemErro(e)});}
});
router.post('/lote', async (req, res) => {
  const body = req.body ?? {};
  const numero = value => (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) ? Number(value) : NaN;
  const cursor = numero(body.apos ?? 0);
  if (typeof body !== 'object' || Array.isArray(body) || (cursor !== 0 && !valid(cursor))) {
    return res.status(400).json({erro: 'Cursor inválido'});
  }
  const escolhas = body.vinculos ?? [];
  const vinculos = new Map();
  const idsSelecionados = new Set();
  if (!Array.isArray(escolhas)) return res.status(400).json({erro: 'Vínculos inválidos'});
  for (const escolha of escolhas) {
    const codigo = numero(escolha?.codigo);
    const id = numero(escolha?.id);
    if (!valid(codigo) || !valid(id) || vinculos.has(codigo) || idsSelecionados.has(id)) {
      return res.status(400).json({erro: 'Vínculos inválidos ou repetidos'});
    }
    vinculos.set(codigo, id);
    idsSelecionados.add(id);
  }

  let client;
  let transacao = false;
  try {
    // Consultar e validar o lote completo antes de gravar qualquer fornecedor.
    const pagina = await paginaLegada(cursor);
    const resultado = {processados: pagina.legado.length, importados: 0, vinculados: 0, ignorados: 0, falhas: [], proximo: pagina.proximo};
    if (!pagina.legado.length) return res.json(resultado);
    await schema();
    client = await pool.connect();
    await client.query('BEGIN');
    transacao = true;
    for (const fornecedor of pagina.legado) {
      const {codigo, nome} = fornecedor;
      const id = vinculos.get(codigo);
      const falha = erro => resultado.falhas.push({codigo, nome, erro});
      if (!nome) {
        falha('Fornecedor sem nome no Firebird.');
        continue;
      }
      await client.query('SAVEPOINT fornecedor_lote');
      try {
        const existente = await client.query('SELECT id,referencia_firebird FROM public.fornecedores WHERE referencia_firebird=$1', [codigo]);
        if (existente.rows.length) {
          if (id !== undefined && Number(existente.rows[0].id) !== id) {
            falha('Referência Firebird já vinculada a outro fornecedor.');
          } else {
            resultado.ignorados++;
          }
        } else if (id !== undefined) {
          const r = await client.query('UPDATE public.fornecedores SET referencia_firebird=$1 WHERE id=$2 AND (referencia_firebird IS NULL OR referencia_firebird=$1) RETURNING id', [codigo, id]);
          if (r.rowCount) resultado.vinculados++;
          else falha('Cadastro PostgreSQL não encontrado ou já vinculado a outro código Firebird.');
        } else {
          const r = await client.query('INSERT INTO public.fornecedores(nome,referencia_firebird) VALUES ($1,$2) ON CONFLICT (referencia_firebird) DO NOTHING RETURNING id', [nome, codigo]);
          if (r.rowCount) resultado.importados++;
          else resultado.ignorados++;
        }
        await client.query('RELEASE SAVEPOINT fornecedor_lote');
      } catch (e) {
        // Restrições de um cadastro não impedem a importação dos demais.
        // Falhas de conexão/infraestrutura abortam o lote para uma repetição segura.
        const codigoErro = String(e.code ?? '');
        if (!/^23/.test(codigoErro) && !['22001', '22021'].includes(codigoErro)) throw e;
        await client.query('ROLLBACK TO SAVEPOINT fornecedor_lote');
        await client.query('RELEASE SAVEPOINT fornecedor_lote');
        registrarErro('gravar_lote', e);
        falha(mensagemErro(e));
      }
    }
    await client.query('COMMIT');
    transacao = false;
    res.json(resultado);
  } catch (e) {
    if (client && transacao) {
      try { await client.query('ROLLBACK'); } catch (rollbackError) { registrarErro('rollback_lote', rollbackError); }
    }
    registrarErro('lote', e);
    res.status(502).json({erro: 'Não foi possível concluir este lote. Tente novamente; os códigos já importados serão ignorados.'});
  } finally {
    if (client) client.release();
  }
});
module.exports=router;
