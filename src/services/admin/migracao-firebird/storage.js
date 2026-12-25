'use strict';

const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { isDeepStrictEqual } = require('node:util');
const { AUTHORISED_WAIVER, waiverFor, copyTarget, pendingWaiver } = require('./waiver');

const CONTROL = 'migracao_web_firebird_v1';
const MARKER = 'aluminio-jr/migracao-web-control/v1';
const LEASE_SECONDS = 120;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const HASH = /^[0-9a-f]{64}$/;
const KEY = /^[0-9a-f]{16}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SQL_TYPES = new Set(['smallint', 'integer', 'bigint', 'bytea', 'date', 'real', 'double precision', 'time(4) without time zone', 'timestamp(4) without time zone']);
const q = name => '"' + name.replace(/"/g, '""') + '"';
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

class StorageError extends Error {
  constructor(code) {
    super(code === 'COMMIT_INDETERMINADO' ? 'Confirme o resultado persistido antes de retomar.' : 'A migração foi interrompida para preservar os dados.');
    this.name = 'MigrationStorageError';
    this.code = code;
  }
}
function fail(code) { throw new StorageError(code); }
function integer(value, code = 'ESTADO_INVALIDO') {
  const n = typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0) fail(code);
  return n;
}
function safeError(value) {
  if (!value) return null;
  const code = value.code || value.codigo;
  return { code: typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? code : 'FALHA_MIGRACAO' };
}
function clone(value) { return JSON.parse(JSON.stringify(value)); }

function createStore({ pool, contract, limitBytes = 650000000 }) {
  if (!pool || !contract || !Array.isArray(contract.tabelas) || !contract.tabelas.length) fail('CONTRATO_INVALIDO');
  limitBytes = integer(limitBytes, 'LIMITE_INVALIDO');
  const contractHash = sha(Buffer.from(JSON.stringify(contract)));
  const tables = [...contract.tabelas].sort((a,b)=>a.prioridade-b.prioridade||a.nome.localeCompare(b.nome));
  const byName = new Map(tables.map(t => [t.nome, t]));
  if (byName.size !== tables.length) fail('CONTRATO_INVALIDO');
  for (const t of tables) {
    if (!/^[A-Z][A-Z0-9_$]{0,62}$/.test(t.nome) || !Array.isArray(t.colunas) || !t.colunas.length) fail('CONTRATO_INVALIDO');
    const names = new Set();
    for (const c of t.colunas) {
      if (!/^[A-Z][A-Z0-9_$-]{0,62}$/.test(c.nome) || names.has(c.nome) || c.calculada || c.dimensoes || !['bytes', 'inteiro', 'decimal', 'float32', 'float64', 'date', 'time', 'timestamp'].includes(c.codec)) fail('CONTRATO_INVALIDO');
      if (!SQL_TYPES.has(c.tipo_pg) && !/^numeric\((5|10|19),[0-9]\)$/.test(c.tipo_pg)) fail('CONTRATO_INVALIDO');
      names.add(c.nome);
    }
  }

  function tableOf(table) {
    const name = typeof table === 'string' ? table : table && table.nome;
    const found = byName.get(name);
    if (!found) fail('TABELA_FORA_DO_ESCOPO');
    return found;
  }
  function normalize(row) {
    if (!row) return null;
    return {
      id: row.id, status: row.status, state: row.state, tables: row.tables,
      schema: row.target_schema, contractHash: row.contract_hash,
      version: Number(row.version), owner: row.owner, leaseToken: row.lease_token,
      leaseUntil: row.lease_until, pauseRequested: row.pause_requested,
      error: row.error, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  async function database(client) {
    const r = await client.query('SELECT current_database() AS name');
    if (r.rows[0]?.name !== 'jr_crm') fail('BANCO_DESTINO_INCORRETO');
  }
  async function size(client, allowance = 0) {
    const r = await client.query('SELECT pg_database_size(current_database())::text AS bytes');
    const bytes = BigInt(r.rows[0].bytes);
    if (bytes + BigInt(integer(allowance)) > BigInt(limitBytes)) fail('CAPACIDADE_INSUFICIENTE');
    return bytes.toString();
  }
  async function transaction(fn, readOnly = false) {
    let client;
    let began = false, committing = false;
    try {
      client = await pool.connect();
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      began = true;
      await client.query("SET LOCAL search_path = pg_catalog");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '60s'");
      await client.query("SET LOCAL idle_in_transaction_session_timeout = '120s'");
      await client.query("SET LOCAL DateStyle = 'ISO, YMD'");
      await client.query('SET LOCAL extra_float_digits = 3');
      await database(client);
      const result = await fn(client);
      committing = true;
      await client.query('COMMIT');
      began = false;
      return result;
    } catch (error) {
      if (committing && !readOnly) {
        try { await client.query('ROLLBACK'); } catch (_) {}
        fail('COMMIT_INDETERMINADO');
      }
      if (began) { try { await client.query('ROLLBACK'); } catch (_) {} }
      if (error instanceof StorageError) throw error;
      if (error?.code === 'DISPENSA_INVALIDA') fail(error.code);
      fail('FALHA_PERSISTENCIA');
    } finally { client?.release?.(committing && began ? true : undefined); }
  }
  async function namespace(client, name) {
    return (await client.query(`SELECT n.oid, n.nspowner = (SELECT oid FROM pg_roles WHERE rolname=current_user) AS owned,
      obj_description(n.oid, 'pg_namespace') AS marker,
      NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(n.nspacl, acldefault('n',n.nspowner))) a WHERE a.grantee <> n.nspowner) AS private
      FROM pg_namespace n WHERE n.nspname=$1`, [name])).rows[0];
  }
  async function assertRelations(client, schema, expected) {
    const r = await client.query(`SELECT c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity,
      c.relowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS owned,
      NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner) AS private,
      EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS trigger,
      EXISTS(SELECT 1 FROM pg_rewrite r WHERE r.ev_class=c.oid) AS rule,
      EXISTS(SELECT 1 FROM pg_inherits i WHERE i.inhrelid=c.oid OR i.inhparent=c.oid) AS inheritance
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relkind NOT IN ('i','I','t') ORDER BY c.relname`, [schema]);
    if (r.rows.length !== expected.length || r.rows.some((r, i) => r.relname !== [...expected].sort()[i] || r.relkind !== 'r' || !r.owned || !r.private || r.relrowsecurity || r.relforcerowsecurity || r.trigger || r.rule || r.inheritance)) fail('ESTRUTURA_DESTINO_DIVERGENTE');
  }
  const controlColumns = {
    jobs: ['id:uuid','contract_hash:text','target_schema:text','created_by:text','status:text','state:jsonb','tables:jsonb','version:integer','owner:text','lease_token:uuid','lease_until:timestamp with time zone','pause_requested:boolean','error:jsonb','created_at:timestamp with time zone','updated_at:timestamp with time zone'],
    pages: ['job_id:uuid','table_name:text','page_offset:bigint','row_count:integer','raw_bytes:integer','raw_sha256:text','gzip_sha256:text','gzip:bytea'],
  };
  async function control(client, create = false) {
    let ns = await namespace(client, CONTROL);
    if (!ns) {
      if (!create) return false;
      await size(client, 1024 * 1024);
      await client.query(`CREATE SCHEMA ${q(CONTROL)}`);
      await client.query(`REVOKE ALL ON SCHEMA ${q(CONTROL)} FROM PUBLIC`);
      await client.query(`COMMENT ON SCHEMA ${q(CONTROL)} IS '${MARKER}'`);
      await client.query(`CREATE TABLE ${q(CONTROL)}.jobs (
        id uuid PRIMARY KEY, contract_hash text NOT NULL UNIQUE, target_schema text NOT NULL UNIQUE,
        created_by text NOT NULL, status text NOT NULL, state jsonb NOT NULL, tables jsonb NOT NULL,
        version integer NOT NULL DEFAULT 0, owner text, lease_token uuid, lease_until timestamptz,
        pause_requested boolean NOT NULL DEFAULT false, error jsonb,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
      await client.query(`CREATE TABLE ${q(CONTROL)}.pages (
        job_id uuid NOT NULL REFERENCES ${q(CONTROL)}.jobs(id), table_name text NOT NULL,
        page_offset bigint NOT NULL, row_count integer NOT NULL, raw_bytes integer NOT NULL,
        raw_sha256 text NOT NULL, gzip_sha256 text NOT NULL, gzip bytea NOT NULL,
        PRIMARY KEY(job_id,table_name,page_offset))`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${q(CONTROL)} FROM PUBLIC`);
      ns = await namespace(client, CONTROL);
    }
    if (!ns.owned || !ns.private || ns.marker !== MARKER) fail('SCHEMA_CONTROLE_DESCONHECIDO');
    await assertRelations(client, CONTROL, ['jobs', 'pages']);
    const fields = await client.query(`SELECT c.relname, a.attname, format_type(a.atttypid,a.atttypmod) AS type
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relname IN ('jobs','pages') AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`, [CONTROL]);
    for (const name of ['jobs', 'pages']) {
      if (JSON.stringify(fields.rows.filter(x => x.relname === name).map(x => x.attname + ':' + x.type)) !== JSON.stringify(controlColumns[name])) fail('ESTRUTURA_CONTROLE_DIVERGENTE');
    }
    return true;
  }
  async function current(client, lock = false) {
    return normalize((await client.query(`SELECT * FROM ${q(CONTROL)}.jobs WHERE contract_hash=$1 ${lock ? 'FOR UPDATE' : ''}`, [contractHash])).rows[0]);
  }
  function validateJob(job) {
    if (!job || !UUID.test(job.id) || job.contractHash !== contractHash || !/^fbw_[0-9a-f]{16}$/.test(job.schema)) fail('EXECUCAO_INVALIDA');
  }
  async function leased(client, job) {
    validateJob(job);
    if (!UUID.test(job.leaseToken || '')) fail('LEASE_PERDIDO');
    const r = await client.query(`SELECT *, lease_until>clock_timestamp() AS lease_valid FROM ${q(CONTROL)}.jobs WHERE id=$1 AND contract_hash=$2 FOR UPDATE`, [job.id, contractHash]);
    const raw = r.rows[0];
    if (!raw || raw.target_schema !== job.schema || raw.lease_token !== job.leaseToken || Number(raw.version) !== Number(job.version) || !raw.lease_valid) fail('LEASE_PERDIDO');
    return normalize(raw);
  }
  function nextPatch(existing, patch, authorizingWaiver = false) {
    const state = patch.state === undefined ? existing.state : clone(patch.state);
    const counters = patch.tables === undefined ? existing.tables : clone(patch.tables);
    const status = patch.status === undefined ? existing.status : patch.status;
    if (!state || typeof state !== 'object' || !['preflight','preflight_snapshot','preflight_counts','prepare','copy','verify','final','complete'].includes(state.phase) || !Array.isArray(counters) || counters.length !== tables.length || counters.some((t,i) => t.nome !== tables[i].nome) || !['verificando','executando','pausado','erro','concluido'].includes(status)) fail('ESTADO_INVALIDO');
    for (const [i, c] of counters.entries()) {
      const previous = waiverFor(existing, existing.tables[i]);
      const waived = waiverFor(existing, c);
      if (!isDeepStrictEqual(previous, waived) && !(authorizingWaiver && !previous && waived)) fail('DISPENSA_IMUTAVEL');
      integer(c.copied); integer(c.verified);
      if (integer(c.verified)>integer(c.copied) || (c.total!==null&&integer(c.copied)>integer(copyTarget(existing,c)))) fail('ESTADO_INVALIDO');
    }
    if (status==='concluido' && (state.phase!=='complete' || counters.some(c=>c.total===null||integer(c.copied)!==integer(copyTarget(existing,c))||integer(c.verified)!==integer(copyTarget(existing,c))))) fail('VERIFICACAO_INCOMPLETA');
    if (Buffer.byteLength(JSON.stringify({ state, counters })) > 256 * 1024) fail('ESTADO_INVALIDO');
    return { state, tables: counters, status, error: patch.error === undefined ? existing.error : safeError(patch.error) };
  }
  async function update(client, existing, patch, release = false) {
    const next = nextPatch(existing, patch);
    if (existing.pauseRequested) next.status = 'pausado';
    const result = await client.query(`UPDATE ${q(CONTROL)}.jobs SET state=$1::jsonb,tables=$2::jsonb,status=$3,error=$4::jsonb,
      version=version+1,updated_at=clock_timestamp(),
      owner=CASE WHEN $5 THEN NULL ELSE owner END,
      lease_token=CASE WHEN $5 THEN NULL ELSE lease_token END,
      lease_until=CASE WHEN $5 THEN NULL ELSE clock_timestamp()+interval '${LEASE_SECONDS} seconds' END
      WHERE id=$6 AND contract_hash=$7 AND version=$8 AND lease_token=$9 AND lease_until>clock_timestamp() RETURNING *`,
      [JSON.stringify(next.state), JSON.stringify(next.tables), next.status, next.error ? JSON.stringify(next.error) : null, release, existing.id, contractHash, existing.version, existing.leaseToken]);
    if (result.rows.length !== 1) fail('LEASE_PERDIDO');
    return normalize(result.rows[0]);
  }
  async function status() {
    return transaction(async c => await control(c) ? current(c) : null, true);
  }
  async function start(user) {
    if (typeof user !== 'string' || !user || user.length > 200) fail('USUARIO_INVALIDO');
    return transaction(async c => {
      await c.query('SELECT pg_advisory_xact_lock(9042323, 1)');
      await control(c, true);
      const existing = await current(c, true);
      if (existing) return existing;
      const id = crypto.randomUUID(), schema = 'fbw_' + id.replace(/-/g, '').slice(0,16);
      const state = {phase:'preflight',sourceSnapshot:null,preflightIndex:0,tableIndex:0,offset:0,verifyTableIndex:0,verifyOffset:0,targetReady:false};
      const counters = tables.map(t => ({nome:t.nome,status:'pendente',total:null,copied:0,verified:0}));
      const r = await c.query(`INSERT INTO ${q(CONTROL)}.jobs(id,contract_hash,target_schema,created_by,status,state,tables)
        VALUES($1,$2,$3,$4,'verificando',$5::jsonb,$6::jsonb) RETURNING *`, [id,contractHash,schema,user,JSON.stringify(state),JSON.stringify(counters)]);
      await size(c);
      return normalize(r.rows[0]);
    });
  }
  async function claim(owner) {
    if (typeof owner !== 'string' || !owner || owner.length > 200) fail('OWNER_INVALIDO');
    return transaction(async c => {
      if (!await control(c)) return null;
      const job = await current(c, true);
      if (!job || ['pausado','erro','concluido'].includes(job.status)) return null;
      const r = await c.query(`UPDATE ${q(CONTROL)}.jobs SET owner=$1,lease_token=$2,lease_until=clock_timestamp()+interval '${LEASE_SECONDS} seconds',
        version=version+1,updated_at=clock_timestamp() WHERE id=$3 AND (lease_until IS NULL OR lease_until<=clock_timestamp()) AND NOT pause_requested RETURNING *`, [owner,crypto.randomUUID(),job.id]);
      if (r.rows.length) return normalize(r.rows[0]);
      if (job.pauseRequested) await c.query(`UPDATE ${q(CONTROL)}.jobs SET status='pausado' WHERE id=$1 AND (lease_until IS NULL OR lease_until<=clock_timestamp())`, [job.id]);
      return null;
    });
  }
  async function renew(job) {
    validateJob(job);
    return transaction(async c => {
      const r = await c.query(`UPDATE ${q(CONTROL)}.jobs SET lease_until=clock_timestamp()+interval '${LEASE_SECONDS} seconds'
        WHERE id=$1 AND contract_hash=$2 AND lease_token=$3 AND lease_until>clock_timestamp() RETURNING *`, [job.id,contractHash,job.leaseToken]);
      if (r.rows.length !== 1) fail('LEASE_PERDIDO');
      return normalize(r.rows[0]);
    });
  }
  async function save(job, patch = {}, tablePatch) {
    return transaction(async c => {
      const now = await leased(c, job);
      if (tablePatch) {
        const name = tablePatch.nome;
        tableOf(name);
        patch = {...patch,tables:now.tables.map(t => t.nome === name ? {...t,...tablePatch} : t)};
      }
      return update(c,now,patch);
    });
  }
  async function release(job, patch = {}) { return transaction(async c => update(c,await leased(c,job),patch,true)); }
  async function pause() {
    return transaction(async c => {
      if (!await control(c)) return null;
      const job = await current(c,true);
      if (!job || job.status==='concluido') return job;
      return normalize((await c.query(`UPDATE ${q(CONTROL)}.jobs SET pause_requested=true,
        status=CASE WHEN lease_until IS NULL OR lease_until<=clock_timestamp() THEN 'pausado' ELSE status END,
        updated_at=clock_timestamp() WHERE id=$1 RETURNING *`, [job.id])).rows[0]);
    });
  }
  async function resume(user) {
    return transaction(async c => {
      if (!await control(c)) fail('EXECUCAO_INEXISTENTE');
      const job = await current(c,true);
      if (!job) fail('RETOMADA_INDISPONIVEL');
      const approved = job.tables.find(t => t.nome === AUTHORISED_WAIVER.tableName);
      // Repeating the request after its response was lost must not move another table.
      if (!['erro','pausado'].includes(job.status)) {
        if (approved && waiverFor(job,approved)) return job;
        fail('RETOMADA_INDISPONIVEL');
      }
      const lease = await c.query(`SELECT lease_until>clock_timestamp() AS active FROM ${q(CONTROL)}.jobs WHERE id=$1`,[job.id]);
      if (lease.rows[0]?.active) fail('EXECUCAO_AINDA_ATIVA');
      let patch = {state:{...job.state,retryCount:0,retryAfter:0},status:job.state.phase==='copy'?'executando':'verificando',error:null};
      const rule = AUTHORISED_WAIVER;
      const applying = job.id === rule.jobId && job.state.phase === 'copy' &&
        job.tables[job.state.tableIndex]?.nome === rule.tableName && job.error?.code === rule.errorCode &&
        !Object.hasOwn(approved,'waiver');
      if (applying) {
        if (typeof user !== 'string' || !user.trim() || user.length > 200) fail('USUARIO_INVALIDO');
        if (!pendingWaiver(job)) fail('DISPENSA_CHECKPOINT_DIVERGENTE');
        const checkpointSha256 = await verifyWaiverPrefix(c,job,tableOf(rule.tableName));
        const waiver = {ruleId:rule.ruleId,sourceTotal:rule.sourceTotal,retainedRows:rule.retainedRows,
          skippedRows:rule.skippedRows,sourceError:rule.errorCode,appliedBy:user,
          appliedAt:new Date().toISOString(),previousVersion:job.version,checkpointSha256};
        patch = {...patch,state:{...patch.state,tableIndex:rule.tableIndex+1,offset:0},
          tables:job.tables.map(t => t.nome===rule.tableName?{...t,status:'copiado',waiver}:t)};
      }
      const next = nextPatch(job,patch,applying);
      const r = await c.query(`UPDATE ${q(CONTROL)}.jobs SET status=$1,pause_requested=false,error=NULL,owner=NULL,lease_token=NULL,lease_until=NULL,
        state=$3::jsonb,tables=$4::jsonb,version=version+1,updated_at=clock_timestamp()
        WHERE id=$2 AND contract_hash=$5 AND version=$6 AND (lease_until IS NULL OR lease_until<=clock_timestamp()) RETURNING *`,
        [next.status,job.id,JSON.stringify(next.state),JSON.stringify(next.tables),contractHash,job.version]);
      if (!r.rows.length) fail('EXECUCAO_AINDA_ATIVA');
      return normalize(r.rows[0]);
    });
  }
  async function resumeAutomatic(request) {
    if (!request || typeof request.jobId !== 'string' || !UUID.test(request.jobId) ||
        !Number.isSafeInteger(request.version) || request.version < 0) fail('RETOMADA_INVALIDA');
    return transaction(async c => {
      if (!await control(c)) return null;
      const job = await current(c,true);
      const allowedCodes = ['PONTE_INDISPONIVEL', 'PONTE_TEMPO_ESGOTADO'];
      if (!job || job.id !== request.jobId || job.version !== request.version || job.status !== 'erro' ||
          job.pauseRequested !== false || !allowedCodes.includes(job.error?.code)) return null;
      // The row lock and predicates make stale requests and concurrent pauses a no-op.
      const r = await c.query(`UPDATE ${q(CONTROL)}.jobs SET status=$1,error=NULL,owner=NULL,lease_token=NULL,lease_until=NULL,
        state=$2::jsonb,version=version+1,updated_at=clock_timestamp()
        WHERE id=$3 AND contract_hash=$4 AND version=$5 AND status='erro' AND NOT pause_requested
          AND error->>'code'=ANY($6::text[]) AND (lease_until IS NULL OR lease_until<=clock_timestamp()) RETURNING *`,
        [job.state.phase==='copy'?'executando':'verificando',JSON.stringify({...job.state,retryCount:0,retryAfter:0}),
          job.id,contractHash,request.version,allowedCodes]);
      return normalize(r.rows[0]);
    });
  }
  async function requestVerify() {
    return transaction(async c => {
      if (!await control(c)) fail('EXECUCAO_INEXISTENTE');
      const job = await current(c,true);
      if (!job || job.status!=='concluido' || job.tables.some(t => t.total===null || integer(t.copied)!==integer(copyTarget(job,t)))) fail('VERIFICACAO_INDISPONIVEL');
      const state = {...job.state,phase:'verify',verifyTableIndex:0,verifyOffset:0};
      const counters = job.tables.map(t => ({...t,verified:0,status:'copiado'}));
      return normalize((await c.query(`UPDATE ${q(CONTROL)}.jobs SET state=$1::jsonb,tables=$2::jsonb,status='verificando',pause_requested=false,error=NULL,
        owner=NULL,lease_token=NULL,lease_until=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=$3 RETURNING *`, [JSON.stringify(state),JSON.stringify(counters),job.id])).rows[0]);
    });
  }
  function targetMarker(job) { return 'aluminio-jr/migracao-web-target/v1:' + job.id + ':' + contractHash; }
  async function target(client, job, selected) {
    validateJob(job);
    const ns = await namespace(client,job.schema);
    if (!ns || !ns.owned || !ns.private || ns.marker!==targetMarker(job)) fail('SCHEMA_DESTINO_DESCONHECIDO');
    await assertRelations(client,job.schema,tables.map(t=>t.nome));
    const wanted = selected ? [tableOf(selected)] : tables;
    const fields = await client.query(`SELECT c.relname,a.attname,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,
      a.atthasdef,a.attidentity,a.attgenerated FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`, [job.schema,wanted.map(t=>t.nome)]);
    for (const t of wanted) {
      const expected = [{nome:'__fb_linha',tipo_pg:'bigint',nullable:false},{nome:'__fb_chave',tipo_pg:'bytea',nullable:false},...t.colunas];
      const actual = fields.rows.filter(r=>r.relname===t.nome);
      if (actual.length!==expected.length || actual.some((r,i)=>r.attname!==expected[i].nome || r.type!==expected[i].tipo_pg || r.attnotnull!==!expected[i].nullable || r.atthasdef || r.attidentity || r.attgenerated)) fail('ESTRUTURA_DESTINO_DIVERGENTE');
    }
    const indexes = await client.query(`SELECT c.relname,count(i.indexrelid)::integer AS total,
      bool_and(i.indisvalid AND i.indisready AND i.indisunique AND ((co.contype='p' AND co.conkey=ARRAY[1]::smallint[]) OR (co.contype='u' AND co.conkey=ARRAY[2]::smallint[]))) AS valid,
      count(*) FILTER(WHERE co.contype='p')::integer AS pks,count(*) FILTER(WHERE co.contype='u')::integer AS uniques
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_index i ON i.indrelid=c.oid
      LEFT JOIN pg_constraint co ON co.conindid=i.indexrelid AND co.conrelid=c.oid
      WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) GROUP BY c.relname`, [job.schema,wanted.map(t=>t.nome)]);
    if (indexes.rows.length!==wanted.length || indexes.rows.some(r=>r.total!==2||!r.valid||r.pks!==1||r.uniques!==1)) fail('ESTRUTURA_DESTINO_DIVERGENTE');
    const extra = await client.query(`SELECT 1 FROM pg_constraint co JOIN pg_class c ON c.oid=co.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND co.contype NOT IN ('p','u','n') LIMIT 1`, [job.schema,wanted.map(t=>t.nome)]);
    if (extra.rows.length) fail('ESTRUTURA_DESTINO_DIVERGENTE');
  }
  async function ensureTarget(job) {
    return transaction(async c => {
      const now = await leased(c,job);
      if (!now.state.sourceSnapshot || integer(now.state.preflightIndex)!==tables.length || now.tables.some(t=>t.total===null)) fail('PREFLIGHT_INCOMPLETO');
      await size(c, 4 * 1024 * 1024);
      const ns = await namespace(c,now.schema);
      if (!ns) {
        if (now.state.targetReady) fail('SCHEMA_DESTINO_AUSENTE');
        await c.query(`CREATE SCHEMA ${q(now.schema)}`);
        await c.query(`REVOKE ALL ON SCHEMA ${q(now.schema)} FROM PUBLIC`);
        await c.query(`COMMENT ON SCHEMA ${q(now.schema)} IS '${targetMarker(now)}'`);
        for (const t of tables) await c.query(`CREATE TABLE ${q(now.schema)}.${q(t.nome)} (
          __fb_linha bigint PRIMARY KEY,__fb_chave bytea NOT NULL UNIQUE,
          ${t.colunas.map(col=>q(col.nome)+' '+col.tipo_pg+(col.nullable?'':' NOT NULL')).join(',')})`);
        await c.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${q(now.schema)} FROM PUBLIC`);
      }
      await target(c,now);
      await size(c);
      return update(c,now,{state:{...now.state,targetReady:true}});
    });
  }
  function validateRows(t, rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length>500) fail('PAGINA_INVALIDA');
    const keys = new Set();
    const normalized = rows.map(row=>{
      if (!row || !KEY.test(row.key) || keys.has(row.key) || !Array.isArray(row.values) || row.values.length!==t.colunas.length) fail('PAGINA_INVALIDA');
      keys.add(row.key);
      const values = row.values.map((value,i)=>{
        const col = t.colunas[i];
        if (value===null) { if (!col.nullable) fail('NULO_INESPERADO'); return null; }
        if (typeof value!=='string') fail('VALOR_NAO_CANONICO');
        if (col.codec==='bytes') {
          if (Buffer.from(value,'base64').toString('base64')!==value || Buffer.from(value,'base64').length>col.comprimento_bytes) fail('BYTES_INVALIDOS');
        } else if (col.codec==='inteiro') {
          if (!/^-?(0|[1-9]\d*)$/.test(value) || value==='-0') fail('NUMERO_INVALIDO');
        } else if (col.codec==='decimal') {
          const scale = -col.escala;
          if (!new RegExp('^-?(0|[1-9]\\d*)'+(scale?'\\.\\d{'+scale+'}':'')+'$').test(value) || /^-0(?:\.0+)?$/.test(value)) fail('DECIMAL_INVALIDO');
        } else if (col.codec==='float32'||col.codec==='float64') {
          if (!(col.codec==='float32'?/^[0-9a-f]{8}$/:/^[0-9a-f]{16}$/).test(value)) fail('FLOAT_INVALIDO');
          const bytes = Buffer.from(value,'hex');
          const n = col.codec==='float32'?bytes.readFloatBE():bytes.readDoubleBE();
          if (!Number.isFinite(n)) fail('FLOAT_NAO_SUPORTADO');
        } else if (col.codec==='date') { if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('DATA_INVALIDA'); }
        else if (col.codec==='time') { if (!/^\d{2}:\d{2}:\d{2}\.\d{4}$/.test(value)) fail('HORA_INVALIDA'); }
        else if (col.codec==='timestamp') { if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{4}$/.test(value)) fail('DATA_INVALIDA'); }
        return value;
      });
      return {key:row.key,values};
    });
    const raw = Buffer.from(JSON.stringify(normalized));
    if (raw.length>MAX_PAGE_BYTES) fail('PAGINA_MUITO_GRANDE');
    return {normalized,raw};
  }
  function insertValue(col,i) {
    const text = `(r->'values'->>${i})`;
    return col.codec==='bytes'?`decode(${text},'base64')`:`${text}::${col.tipo_pg}`;
  }
  function readValue(col) {
    const name = q(col.nome);
    if (col.codec==='bytes') return `replace(encode(${name},'base64'),E'\\n','')`;
    if (col.codec==='float32') return `encode(float4send(${name}),'hex')`;
    if (col.codec==='float64') return `encode(float8send(${name}),'hex')`;
    if (col.codec==='time') return `CASE WHEN ${name} IS NULL THEN NULL ELSE to_char(date '2000-01-01'+${name},'HH24:MI:SS')||'.'||substr(to_char(date '2000-01-01'+${name},'US'),1,4) END`;
    if (col.codec==='timestamp') return `CASE WHEN ${name} IS NULL THEN NULL ELSE to_char(${name},'YYYY-MM-DD HH24:MI:SS')||'.'||substr(to_char(${name},'US'),1,4) END`;
    return `${name}::text`;
  }
  function valuesExpression(t) {
    const chunks=[];
    for(let i=0;i<t.colunas.length;i+=40) chunks.push('jsonb_build_array('+t.colunas.slice(i,i+40).map(readValue).join(',')+')');
    return chunks.join('||');
  }
  async function actualRows(client,job,t,offset,count) {
    const r=await client.query(`SELECT encode(__fb_chave,'hex') AS key,${valuesExpression(t)} AS values
      FROM ${q(job.schema)}.${q(t.nome)} WHERE __fb_linha>$1 AND __fb_linha<=$2 ORDER BY __fb_linha`,[offset,offset+count]);
    return r.rows;
  }
  async function verifyPage(client,job,t,page) {
    if (!HASH.test(page.raw_sha256)||!HASH.test(page.gzip_sha256)||page.row_count<1||page.row_count>500||page.raw_bytes<1||page.raw_bytes>MAX_PAGE_BYTES) fail('CHECKPOINT_DIVERGENTE');
    const gzip=Buffer.from(page.gzip);
    if (sha(gzip)!==page.gzip_sha256) fail('ARQUIVO_PERSISTIDO_DIVERGENTE');
    let raw,rows;
    try {raw=zlib.gunzipSync(gzip,{maxOutputLength:MAX_PAGE_BYTES});rows=JSON.parse(raw.toString('utf8'));} catch(_){fail('ARQUIVO_PERSISTIDO_DIVERGENTE');}
    if(raw.length!==page.raw_bytes||sha(raw)!==page.raw_sha256||!Array.isArray(rows)||rows.length!==page.row_count)fail('ARQUIVO_PERSISTIDO_DIVERGENTE');
    const checked=validateRows(t,rows);
    if(!checked.raw.equals(raw))fail('ARQUIVO_PERSISTIDO_DIVERGENTE');
    const actual=await actualRows(client,job,t,integer(page.page_offset),page.row_count);
    if(JSON.stringify(actual)!==JSON.stringify(rows))fail('CONTEUDO_DESTINO_DIVERGENTE');
    return rows;
  }
  function checkpointDigest(pages) {
    return sha(Buffer.from(JSON.stringify(pages.map(p=>[String(p.page_offset),p.row_count,p.raw_sha256,p.gzip_sha256]))));
  }
  async function verifyWaiverPrefix(client,job,t) {
    await target(client,job,t);
    const rule=AUTHORISED_WAIVER;
    const rows=(await client.query(`SELECT count(*)::text AS count,min(__fb_linha)::text AS first,max(__fb_linha)::text AS last
      FROM ${q(job.schema)}.${q(t.nome)}`)).rows[0];
    if(integer(rows.count)!==rule.retainedRows||rows.first!=='1'||integer(rows.last)!==rule.retainedRows)fail('DISPENSA_CHECKPOINT_DIVERGENTE');
    const pages=(await client.query(`SELECT p.* FROM ${q(CONTROL)}.pages p WHERE p.job_id=$1 AND p.table_name=$2 ORDER BY p.page_offset`,[job.id,t.nome])).rows;
    if(pages.length!==42||pages.some((page,i)=>integer(page.page_offset)!==i*50||page.row_count!==50))fail('DISPENSA_CHECKPOINT_DIVERGENTE');
    for(const page of pages)await verifyPage(client,job,t,page);
    return checkpointDigest(pages);
  }
  async function writePage(job,table,offset,rows) {
    const t=tableOf(table);offset=integer(offset);
    const {normalized,raw}=validateRows(t,rows);
    const gzip=zlib.gzipSync(raw),rawHash=sha(raw),gzipHash=sha(gzip);
    return transaction(async c=>{
      const now=await leased(c,job);
      if(now.pauseRequested)fail('PAUSA_SOLICITADA');
      if(now.state.phase!=='copy'||!now.state.targetReady)fail('FASE_INVALIDA');
      await target(c,now,t);
      const tableCounter=now.tables.find(v=>v.nome===t.nome);
      if(waiverFor(now,tableCounter)&&offset+normalized.length>integer(copyTarget(now,tableCounter)))fail('DISPENSA_INTERVALO_ENCERRADO');
      const existing=(await c.query(`SELECT * FROM ${q(CONTROL)}.pages WHERE job_id=$1 AND table_name=$2 AND page_offset=$3`,[now.id,t.nome,offset])).rows[0];
      if(existing){
        if(existing.raw_sha256!==rawHash||existing.row_count!==normalized.length)fail('PAGINA_JA_EXISTENTE_DIVERGENTE');
        await verifyPage(c,now,t,existing);
        return now;
      }
      const index=integer(now.state.tableIndex),counter=now.tables[index];
      if(!counter||counter.nome!==t.nome||integer(now.state.offset)!==offset||integer(counter.copied)!==offset||counter.total===null||offset+normalized.length>integer(copyTarget(now,counter)))fail('CHECKPOINT_DIVERGENTE');
      await size(c,raw.length*4+gzip.length+131072);
      const pgRows=normalized.map(row=>({key:row.key,values:row.values.map((v,i)=>{
        const codec=t.colunas[i].codec;if(v===null||!codec.startsWith('float'))return v;
        const buf=Buffer.from(v,'hex'),n=codec==='float32'?buf.readFloatBE():buf.readDoubleBE();return Object.is(n,-0)?'-0':String(n);
      })}));
      await c.query(`INSERT INTO ${q(now.schema)}.${q(t.nome)}(__fb_linha,__fb_chave,${t.colunas.map(col=>q(col.nome)).join(',')})
        SELECT $2::bigint+ord,decode(r->>'key','hex'),${t.colunas.map(insertValue).join(',')}
        FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS src(r,ord)`,[JSON.stringify(pgRows),offset]);
      const actual=await actualRows(c,now,t,offset,normalized.length);
      if(JSON.stringify(actual)!==JSON.stringify(normalized))fail('CONVERSAO_DESTINO_DIVERGENTE');
      await c.query(`INSERT INTO ${q(CONTROL)}.pages(job_id,table_name,page_offset,row_count,raw_bytes,raw_sha256,gzip_sha256,gzip)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[now.id,t.nome,offset,normalized.length,raw.length,rawHash,gzipHash,gzip]);
      const counters=now.tables.map((v,i)=>i===index?{...v,copied:offset+normalized.length,status:offset+normalized.length===integer(v.total)?'copiado':'copiando'}:v);
      await size(c);
      return update(c,now,{state:{...now.state,offset:offset+normalized.length},tables:counters});
    });
  }
  async function readPage(job,table,offset,limit=500) {
    const t=tableOf(table);offset=integer(offset);limit=integer(limit);if(limit<1||limit>500)fail('LIMITE_INVALIDO');validateJob(job);
    return transaction(async c=>{
      await control(c);
      const persisted=await current(c);
      if(!persisted||persisted.id!==job.id||persisted.schema!==job.schema)fail('EXECUCAO_INVALIDA');
      await target(c,persisted,t);
      const page=(await c.query(`SELECT * FROM ${q(CONTROL)}.pages WHERE job_id=$1 AND table_name=$2 AND page_offset<=$3 AND page_offset+row_count>$3 ORDER BY page_offset DESC LIMIT 1`,[job.id,t.nome,offset])).rows[0];
      if(!page){
        const counter=persisted.tables.find(x=>x.nome===t.nome);
        if(offset===integer(counter.copied))return [];
        fail('CHECKPOINT_AUSENTE');
      }
      const rows=await verifyPage(c,persisted,t,page),start=offset-integer(page.page_offset);
      return rows.slice(start,start+limit);
    },true);
  }
  async function verifyTable(job,table) {
    const t=tableOf(table);validateJob(job);
    return transaction(async c=>{
      await control(c);const now=await current(c);
      if(!now||now.id!==job.id||now.schema!==job.schema)fail('EXECUCAO_INVALIDA');
      await target(c,now,t);
      const counter=now.tables.find(x=>x.nome===t.nome),waiver=waiverFor(now,counter),expected=integer(copyTarget(now,counter));
      if(integer(counter.copied)!==expected)fail('TABELA_INCOMPLETA');
      const row=(await c.query(`SELECT count(*)::text AS count,min(__fb_linha)::text AS first,max(__fb_linha)::text AS last FROM ${q(now.schema)}.${q(t.nome)}`)).rows[0];
      if(integer(row.count)!==expected||(expected&&(row.first!=='1'||integer(row.last)!==expected)))fail('CONTAGEM_DESTINO_DIVERGENTE');
      // Qualify the numeric column: the text output alias sorts 0,100,50.
      const pages=(await c.query(`SELECT p.page_offset::text AS page_offset,p.row_count,p.raw_sha256,p.gzip_sha256 FROM ${q(CONTROL)}.pages p WHERE p.job_id=$1 AND p.table_name=$2 ORDER BY p.page_offset`,[now.id,t.nome])).rows;
      let next=0;for(const p of pages){if(integer(p.page_offset)!==next||!Number.isInteger(p.row_count)||p.row_count<1||p.row_count>500)fail('CHECKPOINT_DIVERGENTE');next+=p.row_count;}
      if(next!==expected)fail('CHECKPOINT_DIVERGENTE');
      if(waiver&&checkpointDigest(pages)!==waiver.checkpointSha256)fail('DISPENSA_CHECKPOINT_DIVERGENTE');
      if(waiver)return {nome:t.nome,total:integer(counter.total),copied:expected,waived:waiver.skippedRows,pages:pages.length,complete:true};
      return {nome:t.nome,total:expected,copied:expected,pages:pages.length,complete:true};
    },true);
  }
  return {status,start,claim,renew,save,release,pause,resume,resumeAutomatic,requestVerify,ensureTarget,writePage,readPage,verifyTable,contractHash};
}

module.exports={createStore,StorageError};
