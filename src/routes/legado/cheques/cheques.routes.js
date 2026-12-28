const express = require('express');
const controller = require('../../../controllers/legado/cheques/cheques.controller');
const postgres = require('../../../services/legado/postgres-leitura/query');
const cadastros = require('../../../services/legado/postgres-leitura/cadastros.service');
const financeiro = require('../../../services/pedidos/pagamentos-v2-escrita.service');
const { requireAuth } = require('../../../middlewares/adminAuth.middleware');

const router = express.Router();
const PAGE_SIZE = 50;
const DETAIL_SIZE = 200;
const MAX_CODE = 2147483647;

function integer(value, { min = 0, max = MAX_CODE } = {}) {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function normalized(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase().replace(/_/g, ''), value]));
}

async function select(sql) {
  return (await postgres.query(sql)).map(normalized);
}

function numeric(value, name) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) {
    throw new Error('Campo inválido na consulta de encaminhamentos: ' + name);
  }
  return Number(value);
}

const escritaHabilitada=()=>process.env.PEDIDOS_V2_PROJECAO==='1'&&process.env.PAGAMENTOS_V2_ESCRITA==='1';
function failure(res, error) {
  console.error('Erro na consulta de encaminhamentos no PostgreSQL:', error);
  return res.status(502).json({ success: false, message: 'Não foi possível consultar os encaminhamentos no PostgreSQL. Tente atualizar os dados.' });
}

router.get('/', controller.listarCheques);

// Localização individual: consulta autenticada, paginada e somente leitura.
router.get('/localizar', requireAuth, async (req, res) => {
  try {
    const cheques = require('../../../services/legado/postgres-leitura/cheques.service');
    return res.json({ success: true, ...await cheques.localizarCheques(req.query || {}) });
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
    console.error('[cheques] Localização indisponível:', error.code || 'CONSULTA_FALHOU');
    return res.status(502).json({ success: false, message: 'Não foi possível localizar os cheques no PostgreSQL.' });
  }
});

// Busca incremental usa o cadastro PostgreSQL, incluindo clientes históricos.
router.get('/localizar/clientes', requireAuth, async (req, res) => {
  const nome = req.query?.nome;
  if (typeof nome !== 'string' || nome.trim().length > 200 || nome.includes('\x00')) {
    return res.status(400).json({ success: false, message: 'Informe um nome de cliente válido.' });
  }
  try {
    const dados = await cadastros.listarClientesPorNome(nome.trim());
    return res.json({ success: true, dados });
  } catch (error) {
    console.error('[cheques] Busca de clientes indisponível:', error.code || 'CONSULTA_FALHOU');
    return res.status(502).json({ success: false, message: 'Não foi possível consultar os clientes no PostgreSQL.' });
  }
});

// Mesmo filtro e mesma leitura PostgreSQL; exporta todos os resultados.
router.get('/localizar/pdf', requireAuth, async (req, res) => {
  try {
    const cheques = require('../../../services/legado/postgres-leitura/cheques.service');
    const { gerarPdfCheques } = require('../../../services/legado/cheques/chequesPdf.service');
    const filtros = req.query || {};
    const { dados, total, valorTotal } = await cheques.exportarCheques(filtros);
    const pdf = gerarPdfCheques({
      dados, filtros: { ...filtros, ...(filtros.clienteId && dados.length ? { clienteNome: dados[0].cliente } : {}) },
      quantidade: total, valorTotal
    });
    res.set('Cache-Control', 'no-store');
    return res.type('application/pdf').attachment('cheques-localizados.pdf').send(pdf);
  } catch (error) {
    if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
    console.error('[cheques] PDF de localização indisponível:', error.code || 'CONSULTA_FALHOU');
    return res.status(502).json({ success: false, message: 'Não foi possível gerar o PDF dos cheques.' });
  }
});

// Estoque de cheques: leitura PostgreSQL, sem recorrer ao Firebird ou à ponte.
router.get('/disponiveis', requireAuth, async (req, res) => {
  try {
    const cheques = require('../../../services/legado/postgres-leitura/cheques.service');
    return res.json({ success:true, ...await cheques.listarChequesDisponiveis() });
  } catch (error) {
    console.error('[cheques] Consulta de estoque indisponível:', error.code || 'CONSULTA_FALHOU');
    return res.status(502).json({success:false,message:'Não foi possível consultar os cheques disponíveis no PostgreSQL.'});
  }
});

// Consultas fixas, somente leitura, com a mesma autenticação do terminal SQL.
// O navegador nunca fornece SQL. O cursor é apenas um código inteiro validado.
router.get('/encaminhamentos', requireAuth, async (req, res) => {
  const limite = req.query.limite === undefined ? PAGE_SIZE : integer(req.query.limite, { min: 1, max: PAGE_SIZE });
  if (limite === null) return res.status(400).json({ success:false, message:'Limite de encaminhamentos inválido.' });
  const cursor = req.query.antes === undefined ? null : integer(req.query.antes, { min: 1 });
  if (req.query.antes !== undefined && cursor === null) {
    return res.status(400).json({ success: false, message: 'Cursor de encaminhamento inválido.' });
  }
  try {
    // Limitar os cabeçalhos ANTES das junções evita agrupar todo o histórico
    // de cheques para devolver apenas a quantidade pedida à página.
    const where = cursor === null ? '' : 'WHERE codigo < ' + cursor;
    const startedAt = Date.now();
    const rows = await select(`
      SELECT gce.codigo AS codigo, COALESCE(gce.fornecedor_nome_nativo,f.nome) AS fornecedor,
        gce.descricao AS descricao, gce.data AS data_encaminhamento,
        gce.requisicao_encaminhamento,gce.estornado_em,gce.motivo_estorno,gce.prestacao_vinculada,
        COALESCE(gce.quantidade_original,COUNT(gvp.codigo)) AS quantidade,
        COUNT(CASE WHEN gvp.pago='C' AND gvp.data_pgto IS NULL THEN gvp.codigo END) AS quantidade_ativa,
        COUNT(CASE WHEN gvp.pago='C' AND gvp.data_pgto IS NULL AND gvp.versao_operacao IS NOT NULL THEN gvp.codigo END) AS quantidade_versionada,
        COALESCE(gce.valor_original,SUM(ROUND(gvp.valor::numeric,2)),0) AS valor_total
      FROM (
        SELECT codigo, favorecido, descricao, data, requisicao_encaminhamento,estornado_em,motivo_estorno,quantidade_original,valor_original,prestacao_vinculada,fornecedor_nome_nativo
        FROM george_cheques_encaminha
        ${where}
        ORDER BY codigo DESC LIMIT ${limite + 1}
      ) gce
      LEFT JOIN george_cheques_escolha gces ON gce.codigo = gces.cheque_encaminha_cod
      LEFT JOIN george_vendas_pgto gvp ON gces.carrada_pedidos_pgto_cod = gvp.codigo
      LEFT JOIN favorecidos f ON gce.favorecido = f.favorecido
      GROUP BY gce.codigo, f.nome, gce.descricao, gce.data,gce.requisicao_encaminhamento,gce.estornado_em,gce.motivo_estorno,gce.quantidade_original,gce.valor_original,gce.prestacao_vinculada,gce.fornecedor_nome_nativo
      ORDER BY gce.codigo DESC
    `);
    console.info('[cheques] Encaminhamentos: SQL do PostgreSQL respondeu em ' + (Date.now() - startedAt) + ' ms; grupos=' + rows.length);
    const dados = rows.slice(0, limite).map(r => {
      const quantidade=numeric(r.quantidade,'quantidade'),nativo=Boolean(r.requisicaoencaminhamento);
      // Apenas candidato; a confirmação relê os itens e o estorno valida
      // novamente todos os vínculos financeiros dentro da transação.
      const quantidadeAtiva=Number(nativo?r.quantidadeversionada:r.quantidadeativa);
      const podeEstornar=escritaHabilitada()&&!r.estornadoem&&quantidade>0&&quantidadeAtiva===quantidade;
      return {
      id: String(numeric(r.codigo, 'codigo')),
      date: r.dataencaminhamento ?? '',
      supplier: r.fornecedor ?? '',
      description: r.descricao ?? '',
      count: quantidade,
      total: numeric(r.valortotal, 'valor_total'),
      nativo,encaminhamentoId:r.requisicaoencaminhamento??null,
      estornadoEm:r.estornadoem??null,motivoEstorno:r.motivoestorno??null,prestacaoVinculada:r.prestacaovinculada??null,
      podeEstornar,motivoBloqueio:podeEstornar?null:!escritaHabilitada()?'Gravações indisponíveis.':r.estornadoem?'Encaminhamento já excluído.':'Há cheques liquidados, devolvidos ou sem vínculo reversível.'
      };
    });
    if (dados.some((g, i) => !integer(g.id, {min:1}) || (i > 0 && Number(g.id) >= Number(dados[i - 1].id)) || (cursor !== null && Number(g.id) >= cursor))) {
      throw new Error('Ordenação ou código inválido na lista de encaminhamentos.');
    }
    return res.json({ success: true, dados, nextCursor: rows.length > limite ? dados[dados.length - 1].id : null, escritaHabilitada:escritaHabilitada() });
  } catch (error) {
    return failure(res, error);
  }
});

// Cadastro de fornecedores lido diretamente da cópia PostgreSQL.
router.get('/encaminhamentos/fornecedores', requireAuth, async (req, res) => {
  try {
    const fornecedores = await cadastros.listarFornecedoresEncaminhamento();
    const dados = fornecedores.map(f => ({id: integer(String(f.id), {min:1}), nome: String(f.nome || '').trim()})).filter(f => f.id !== null && f.nome);
    return res.json({success:true, dados, escritaHabilitada:escritaHabilitada()});
  } catch (error) {
    console.error('[cheques] Cadastro PostgreSQL de fornecedores indisponível:', error.message);
    return res.status(503).json({success:false,message:'Não foi possível consultar os fornecedores no PostgreSQL.'});
  }
});

router.get('/encaminhamentos/fornecedores/:codigo/prestacoes',requireAuth,async(req,res)=>{
 const codigo=integer(req.params.codigo,{min:1});
 if(codigo===null)return res.status(400).json({success:false,message:'Fornecedor inválido.'});
 try{return res.json({success:true,...await financeiro.listarPrestacoesEncaminhamento(codigo)});}
 catch(e){console.error('[cheques] Consulta de prestações:',e.code||'ERRO');return res.status(503).json({success:false,message:'Não foi possível consultar as prestações.'});}
});
router.get('/encaminhamentos/fornecedores-postgres',requireAuth,async(req,res)=>{
 try{return res.json({success:true,dados:await financeiro.listarFornecedoresPostgresCheque(),escritaHabilitada:escritaHabilitada()});}
 catch(e){console.error('[cheques] Fornecedores PostgreSQL:',e.code||'ERRO');return res.status(503).json({success:false,message:'Não foi possível consultar fornecedores PostgreSQL.'});}
});
router.get('/encaminhamentos/fornecedores-postgres/:codigo/prestacoes',requireAuth,async(req,res)=>{
 const codigo=integer(req.params.codigo,{min:1});
 if(codigo===null)return res.status(400).json({success:false,message:'Fornecedor inválido.'});
 try{return res.json({success:true,...await financeiro.listarPrestacoesEncaminhamento(codigo,true)});}
 catch(e){console.error('[cheques] Prestações PostgreSQL:',e.code||'ERRO');return res.status(503).json({success:false,message:'Não foi possível consultar as prestações.'});}
});
function mutacao(operar,comCodigo=false){
 return async(req,res)=>{
  if(!req.is('application/json'))return res.status(415).json({success:false,message:'Envie JSON.'});
  const origin=req.get('origin');
  if(origin){try{if(new URL(origin).host!==req.get('host'))return res.status(403).json({success:false,message:'Origem não autorizada.'});}
    catch(_){return res.status(403).json({success:false,message:'Origem inválida.'});}}
  if(!escritaHabilitada())return res.status(409).json({success:false,codigoErro:'CHEQUES_V2_DESABILITADO',message:'Gravações suspensas durante a migração para PostgreSQL.'});
  const codigo=comCodigo?integer(req.params.codigo,{min:1}):null;
  if(comCodigo&&codigo===null)return res.status(400).json({success:false,message:'Código inválido.',gravacaoNaoEfetuada:true});
  try{
   const dados=await operar(codigo,req.body);
   return res.status(dados.reutilizada?200:201).json({success:true,dados});
  }catch(error){
   if(error.status===400||error.status===409)return res.status(error.status).json({success:false,codigoErro:error.code,message:error.message,gravacaoNaoEfetuada:error.pagamentoNaoGravado===true});
   console.error('[cheques] gravação não confirmada:',error.code||'ERRO');
   return res.status(502).json({success:false,message:'Gravação não confirmada. Reenvie a mesma requisição para conferir o resultado.'});
  }
 };
}
router.post('/encaminhamentos',requireAuth,mutacao((_,p)=>financeiro.encaminharCheques(p)));
router.post('/encaminhamentos/:codigo/estornar',requireAuth,mutacao((codigo,p)=>financeiro.estornarEncaminhamento(codigo,p),true));
router.post('/:codigo/liquidar',requireAuth,mutacao((codigo,p)=>financeiro.liquidarCheque(codigo,p),true));

router.get('/encaminhamentos/:codigo', requireAuth, async (req, res) => {
  const codigo = integer(req.params.codigo, { min: 1 });
  const offset = req.query.offset === undefined ? 0 : integer(req.query.offset);
  if (codigo === null || offset === null) {
    return res.status(400).json({ success: false, message: 'Código ou página de encaminhamento inválido.' });
  }
  try {
    const cab=await select('SELECT codigo,requisicao_encaminhamento,estornado_em,quantidade_original,valor_original FROM george_cheques_encaminha WHERE codigo='+codigo);
    if(cab.length>1)throw Error('Encaminhamento ambíguo.');
    if(cab[0]?.estornadoem){
      const originais=await financeiro.consultarItensEstornados(codigo);
      if(originais.length!==Number(cab[0].quantidadeoriginal))throw Error('Histórico de estorno incompleto.');
      return res.json({success:true,dados:originais.slice(offset,offset+DETAIL_SIZE),nextOffset:originais.length>offset+DETAIL_SIZE?offset+DETAIL_SIZE:null,estornado:true,escritaHabilitada:false});
    }
    let validacaoEstorno;
    if(req.query.validarEstorno==='1'&&offset===0){
      if(!escritaHabilitada()||!cab[0])validacaoEstorno={podeEstornar:false,motivoBloqueio:'Encaminhamento indisponível para exclusão.'};
      else if(cab[0].requisicaoencaminhamento)validacaoEstorno={podeEstornar:true,encaminhamentoId:cab[0].requisicaoencaminhamento,quantidade:numeric(cab[0].quantidadeoriginal,'quantidade'),valorTotal:numeric(cab[0].valororiginal,'valor_total')};
      else validacaoEstorno=await financeiro.consultarEncaminhamentoHistoricoEstornavel(codigo);
    }
    const rows = await select(`
      SELECT
        gc.codigo AS codigo_escolha, gvp.codigo AS codigo,
        gvp.numero_cheque AS numero_cheque, gvp.titular_cheque AS titular_cheque,
        gvp.data_vencimento AS data_vencimento, f.nome AS cliente, gvp.valor AS valor,gvp.pago,gvp.data_pgto,gvp.versao_operacao
      FROM george_cheques_escolha gc
      JOIN george_vendas_pgto gvp ON gc.carrada_pedidos_pgto_cod = gvp.codigo
      LEFT JOIN george_vendas gv ON gvp.cod_venda = gv.codigo
      LEFT JOIN saidas s ON gvp.cod_venda IS NULL AND gvp.versao_operacao IS NOT NULL AND s.empresa=gvp.empresa AND s.saida=gvp.saida AND s.pdv=gvp.pdv
      LEFT JOIN favorecidos f ON COALESCE(gvp.cliente_id_credito,gv.favorecido,s.favorecido) = f.favorecido
      WHERE gc.cheque_encaminha_cod = ${codigo}
      ORDER BY gvp.data_vencimento ASC NULLS FIRST, gc.codigo LIMIT ${DETAIL_SIZE + 1} OFFSET ${offset}
    `);
    const dados = rows.slice(0, DETAIL_SIZE).map(r => ({
      codigo: r.codigo,
      numeroCheque: r.numerocheque ?? '',
      titularCheque: r.titularcheque ?? '',
      dataVencimento: r.datavencimento ?? '',
      cliente: r.cliente ?? '',
      valor: numeric(r.valor, 'valor'),pago:String(r.pago??'').trim(),dataPgto:r.datapgto??null,versaoOperacao:r.versaooperacao??null
    }));
    return res.json({ success: true, dados, nextOffset: rows.length > DETAIL_SIZE ? offset + DETAIL_SIZE : null,estornado:false,escritaHabilitada:escritaHabilitada()&&Boolean(cab[0]?.requisicaoencaminhamento),...(validacaoEstorno?{validacaoEstorno}:{}) });
  } catch (error) {
    return failure(res, error);
  }
});

module.exports = router;




