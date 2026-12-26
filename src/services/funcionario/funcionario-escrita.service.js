'use strict';
const crypto = require('node:crypto');
const { prepare, CONTRACT_HASH } = require('../legado/postgres-leitura/query');
const TABLE = 'erp_operacional.funcionarios_edicoes';
const SEQ = 'erp_operacional.funcionarios_codigo_seq';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const erro = (status, message, code) => Object.assign(new Error(message), { status, code });
const idValido = value => {
  const id = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(id) || id <= 0 || id > 999999)
    throw erro(400, 'Código de funcionário inválido.', 'FUNCIONARIO_INVALIDO');
  return id;
};
const nomeValido = value => {
  if (typeof value !== 'string' || !value.trim() || [...value.trim()].length > 250 || /[\x00-\x1f\x7f]/.test(value))
    throw erro(400, 'Nome obrigatório, com no máximo 250 caracteres e sem caracteres de controle.', 'NOME_INVALIDO');
  return value.trim();
};
function ativoValido(value) {
  if (typeof value !== 'boolean') throw erro(400, 'Status ativo inválido.', 'STATUS_INVALIDO');
  return value;
}
function dto(row) {
  return { funcionario: Number(row.funcionario), codigo: String(row.codigo).trim(), nome: String(row.nome ?? '').trim(),
    ativo: Number(row.ativo) !== 0, versao: row.versao_operacao ?? null };
}
function criarServico({ pool, habilitado = () => process.env.FUNCIONARIOS_POSTGRES_ESCRITA === '1' } = {}) {
  async function transacao(fn, { teste = false } = {}) {
    const client = await (pool || require('../../../db/connection')).connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query('SELECT pg_advisory_xact_lock(78219411)');
      const result = await client.query('SELECT target_schema,tables FROM migracao_web_firebird_v1.jobs WHERE contract_hash=$1', [CONTRACT_HASH]);
      const job = result.rows[0], table = job?.tables?.find(t => t.nome === 'FUNCIONARIOS');
      if (result.rows.length !== 1 || !/^fbw_[0-9a-f]{16}$/.test(job?.target_schema || '') ||
          !table || !/^\d+$/.test(String(table.total)) || !/^\d+$/.test(String(table.copied)) ||
          String(table.total) !== String(table.copied) || table.error || Object.hasOwn(table, 'waiver'))
        throw erro(503, 'Cópia PostgreSQL de funcionários incompleta.', 'COPIA_POSTGRES_INCOMPLETA');
      const value = await fn(client, job.target_schema, Number(table.total));
      await client.query(teste ? 'ROLLBACK' : 'COMMIT');
      return value;
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
  }
  async function consulta(client, schema, sql, params = [], overlay = true) {
    const q = prepare(sql, params, schema, { funcionarios: overlay });
    return (await client.query(q.text, q.values)).rows;
  }
  async function preparar() {
    return transacao(async (client, schema, total) => {
      const [origem] = await consulta(client, schema, 'SELECT count(*) AS total,count(DISTINCT FUNCIONARIO) AS ids,max(FUNCIONARIO) AS maximo FROM FUNCIONARIOS', [], false);
      if (Number(origem.total) !== total || Number(origem.ids) !== total || (total > 0 && (!Number.isInteger(Number(origem.maximo)) || Number(origem.maximo) >= 999999)))
        throw erro(503, 'Identificadores de funcionários exigem revisão.', 'FUNCIONARIOS_ORIGEM_DIVERGENTE');
      await client.query('CREATE SCHEMA IF NOT EXISTS erp_operacional');
      // Somente alterações e novos funcionários. A cópia e public.funcionarios permanecem intactas.
      await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        funcionario integer PRIMARY KEY CHECK(funcionario BETWEEN 1 AND 999999),
        nome text NOT NULL CHECK(length(nome) BETWEEN 1 AND 250),
        ativo smallint NOT NULL CHECK(ativo IN(0,1)),
        novo boolean NOT NULL,
        versao_operacao uuid NOT NULL,
        requisicao_id uuid UNIQUE,
        nome_criacao text,
        versao_criacao uuid,
        atualizado_em timestamptz NOT NULL DEFAULT now(),
        CHECK ((novo AND requisicao_id IS NOT NULL AND nome_criacao IS NOT NULL AND versao_criacao IS NOT NULL)
          OR (NOT novo AND requisicao_id IS NULL AND nome_criacao IS NULL AND versao_criacao IS NULL))
      )`);
      const exists = await client.query("SELECT to_regclass('"+SEQ+"') IS NOT NULL AS existe");
      if (!exists.rows[0].existe) await client.query('CREATE SEQUENCE '+SEQ+' AS integer START WITH '+(Number(origem.maximo || 0)+1)+' MAXVALUE 999999 NO CYCLE');
      return { historicos: total, maximo: Number(origem.maximo || 0), copiaPreservada: true };
    });
  }
  async function buscar(client, schema, id) {
    const rows = await consulta(client, schema,'SELECT FUNCIONARIO,CODIGO,NOME,ATIVO,VERSAO_OPERACAO FROM FUNCIONARIOS WHERE FUNCIONARIO=?',[id]);
    if (rows.length !== 1) throw erro(404, 'Funcionário não encontrado.', 'FUNCIONARIO_NAO_ENCONTRADO');
    return dto(rows[0]);
  }
  async function criarNaTransacao(client, schema, payload) {
    const nome = nomeValido(payload.nome), req = String(payload.requisicaoId || '').toLowerCase();
    if (!UUID.test(req)) throw erro(400, 'Identificador de requisição inválido.', 'REQUISICAO_INVALIDA');
    const old = await client.query('SELECT funcionario,nome_criacao,versao_criacao FROM '+TABLE+' WHERE requisicao_id=$1',[req]);
    if (old.rows.length) {
      const row = old.rows[0];
      if (row.nome_criacao !== nome) throw erro(409, 'Requisição já usada com outro nome.', 'REQUISICAO_CONFLITANTE');
      return { funcionario: Number(row.funcionario), codigo: String(row.funcionario), nome, ativo:true, versao:row.versao_criacao,requisicaoId:req,reutilizada:true };
    }
    const [origem] = await consulta(client,schema,'SELECT max(FUNCIONARIO) AS maximo FROM FUNCIONARIOS');
    const {rows:[seq]} = await client.query("SELECT nextval('"+SEQ+"') AS codigo");
    const id = idValido(seq.codigo);
    if (id <= Number(origem.maximo || 0)) throw erro(503,'Sequência de funcionários exige revisão.','SEQUENCIA_DIVERGENTE');
    const versao = crypto.randomUUID();
    await client.query('INSERT INTO '+TABLE+'(funcionario,nome,ativo,novo,versao_operacao,requisicao_id,nome_criacao,versao_criacao) VALUES($1,$2,1,true,$3,$4,$2,$3)',[id,nome,versao,req]);
    return {...await buscar(client,schema,id),requisicaoId:req,reutilizada:false};
  }
  async function alterarNaTransacao(client,schema,value,payload,{status=false}={}) {
    const id=idValido(value), atual=await buscar(client,schema,id);
    if (!Object.hasOwn(payload,'versao') || payload.versao !== atual.versao)
      throw erro(409,'Cadastro alterado. Recarregue e confira antes de salvar.','VERSAO_DIVERGENTE');
    const nome=status?atual.nome:nomeValido(payload.nome);
    const ativo=ativoValido(payload.ativo);
    if (nome===atual.nome && ativo===atual.ativo) return atual;
    // Não altere o código, cargo ou custo-hora original; só nome/status.
    const versao=crypto.randomUUID();
    await client.query(`INSERT INTO ${TABLE}(funcionario,nome,ativo,novo,versao_operacao)
      VALUES($1,$2,$3,false,$4)
      ON CONFLICT(funcionario) DO UPDATE SET nome=EXCLUDED.nome,ativo=EXCLUDED.ativo,
        versao_operacao=EXCLUDED.versao_operacao, atualizado_em=NOW()`,[id,nome,ativo?1:0,versao]);
    return buscar(client,schema,id);
  }
  function exigirHabilitado(){if(!habilitado())throw erro(409,'Gravação de funcionários ainda não habilitada no PostgreSQL.','FUNCIONARIOS_ESCRITA_DESABILITADA');}
  async function criar(payload){exigirHabilitado();return transacao((c,s)=>criarNaTransacao(c,s,payload));}
  async function atualizar(id,payload){exigirHabilitado();return transacao((c,s)=>alterarNaTransacao(c,s,id,payload));}
  async function alterarStatus(id,payload){exigirHabilitado();return transacao((c,s)=>alterarNaTransacao(c,s,id,payload,{status:true}));}
  async function remover(){throw erro(409,'Para preservar referências de salários, desative o funcionário em vez de excluí-lo.','EXCLUSAO_FUNCIONARIO_BLOQUEADA');}
  async function testarCiclo(){
    return transacao(async(c,s,total)=>{
      const [origem] = await consulta(c,s,'SELECT FUNCIONARIO FROM FUNCIONARIOS ORDER BY FUNCIONARIO LIMIT 1',[],false);
      if(!origem)throw new Error('Sem funcionário histórico para validação.');
      const original=await buscar(c,s,origem.funcionario);
      const req=crypto.randomUUID(),payload={nome:'Funcionário teste de reversão',requisicaoId:req};
      const novo=await criarNaTransacao(c,s,payload),replay=await criarNaTransacao(c,s,payload);
      const editado=await alterarNaTransacao(c,s,novo.funcionario,{nome:'Funcionário teste editado',ativo:true,versao:novo.versao});
      let stale=false;try{await alterarNaTransacao(c,s,novo.funcionario,{nome:'Não salvar',ativo:false,versao:novo.versao});}catch(e){stale=e.code==='VERSAO_DIVERGENTE';}
      const desativado=await alterarNaTransacao(c,s,novo.funcionario,{ativo:false,versao:editado.versao},{status:true});
      const historico=await alterarNaTransacao(c,s,original.funcionario,{nome:'Funcionário histórico teste reversão',ativo:original.ativo,versao:original.versao});
      const [bruto]=await consulta(c,s,'SELECT FUNCIONARIO,CODIGO,NOME,ATIVO FROM FUNCIONARIOS WHERE FUNCIONARIO=?',[original.funcionario],false);
      const [n]=await consulta(c,s,'SELECT count(*) AS total FROM FUNCIONARIOS',[],false);
      if(!replay.reutilizada||replay.funcionario!==novo.funcionario||!stale||desativado.ativo||
         historico.funcionario!==original.funcionario||historico.codigo!==original.codigo||
         String(bruto.nome).trim()===historico.nome||Number(n.total)!==total)throw new Error('Ciclo de funcionários divergente.');
      return {historicos:total,codigoTeste:novo.funcionario,criacao:true,reenvioIdempotente:true,edicao:true,versaoProtegida:true,desativacao:true,identidadeHistoricaPreservada:true,copiaPreservada:true,semPersistencia:true};
    },{teste:true});
  }
  return {preparar,criar,atualizar,alterarStatus,remover,testarCiclo,habilitado};
}
module.exports={...criarServico(),criarServico};
