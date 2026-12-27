'use strict';
const pool = require('../../../../db/connection');
const identidadeFavorecido = require('../favorecidos-identidade.service');
let ready;
function preparar() {
  if (!ready) ready = (async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(78219401)');
      const exists = await client.query("SELECT to_regclass('public.vendedores') AS tabela");
      if (!exists.rows[0].tabela) {
        await client.query("CREATE TABLE public.vendedores (id integer PRIMARY KEY, nome text NOT NULL, codigo text, comissao numeric NOT NULL DEFAULT 0, ativo boolean NOT NULL DEFAULT true)");
        await client.query(`INSERT INTO public.vendedores (id,nome,codigo,comissao,ativo)
          SELECT favorecido, COALESCE(convert_from(decode(dados->'NOME'->>'base64','base64'),'LATIN1'),''),
          convert_from(decode(dados->'CODIGO'->>'base64','base64'),'LATIN1'),
          COALESCE((dados->>'COMISSAO')::numeric,0),
          COALESCE(convert_from(decode(dados->'DESATIVADO'->>'base64','base64'),'LATIN1'),'N') <> 'S'
          FROM erp_legado.favorecidos_origem WHERE convert_from(decode(dados->'ISVENDEDOR'->>'base64','base64'),'LATIN1')='S'`);
      }
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(()=>{}); throw e; }
    finally { client.release(); }
  })().catch(e=>{ready=null; throw e;});
  return ready;
}
const marker = String.fromCharCode(36);
const dto = r => r ? {favorecido:r.id,nome:r.nome.trim(),codigo:(r.codigo||'').trim(),comissao:Number(r.comissao),ativo:r.ativo,desativado:r.ativo?'N':'S'} : null;
function erro(message) { return Object.assign(new Error(message),{status:400,code:'VENDEDOR_DADOS_INVALIDOS'}); }
function indisponivel() { return Object.assign(new Error('Não foi possível acessar os vendedores. Tente novamente.'),{status:503,code:'VENDEDORES_INDISPONIVEIS'}); }
function id(v) { const n=Number(v); if(!Number.isSafeInteger(n)||n<=0||n>2147483647) throw erro('Vendedor inválido.'); return n; }
function dados(p) {
  const d={};
  for(const k of ['nome','codigo']) if(Object.hasOwn(p,k)) d[k]=String(p[k]??'').trim();
  if(Object.hasOwn(d,'nome')&&!d.nome) throw erro('Nome obrigatório.');
  if(Object.hasOwn(p,'comissao')) { d.comissao=Number(p.comissao); if(!Number.isFinite(d.comissao)||d.comissao<0||d.comissao>100) throw erro('Comissão inválida.'); }
  if(Object.hasOwn(p,'ativo')) d.ativo=[true,1,'1','true','S','s','ativo'].includes(p.ativo);
  return d;
}
async function listarVendedores(f={}) {
  await preparar();
  const values=[]; const conditions=[];
  const status=String(f.status|| (['1','true','sim','s'].includes(String(f.incluirInativos).toLowerCase())?'todos':'ativos')).toLowerCase();
  if(!['todos','all'].includes(status)) {values.push(!['inativo','inativos'].includes(status));conditions.push('ativo = '+marker+values.length);}
  if(f.nome){values.push('%'+String(f.nome).trim()+'%');conditions.push('nome ILIKE '+marker+values.length);}
  let sql='SELECT * FROM public.vendedores'+(conditions.length?' WHERE '+conditions.join(' AND '):'')+' ORDER BY nome,id';
  if(Number.isInteger(Number(f.limite))&&Number(f.limite)>0){values.push(Math.min(500,Number(f.limite)));sql+=' LIMIT '+marker+values.length;}
  return (await pool.query(sql,values)).rows.map(dto);
}
async function buscarVendedor(v){await preparar();return dto((await pool.query('SELECT * FROM public.vendedores WHERE id = '+marker+'1',[id(v)])).rows[0]);}
async function criarVendedor(p={}){
  const d=dados(p);if(!d.nome)throw erro('Nome obrigatório.');
  let client;
  try{
    await preparar();client=await pool.connect();
    await client.query('BEGIN');
    const n=id(await identidadeFavorecido.reservarId(client));
    const result=await client.query('INSERT INTO public.vendedores(id,nome,codigo,comissao,ativo) VALUES ('+[1,2,3,4,5].map(i=>marker+i).join(',')+') RETURNING *',[n,d.nome,d.codigo??null,d.comissao??0,d.ativo??true]);
    await client.query('COMMIT');return dto(result.rows[0]);
  }catch(e){
    if(client)await client.query('ROLLBACK').catch(()=>{});
    throw e?.code==='VENDEDOR_DADOS_INVALIDOS'?e:indisponivel();
  }finally{if(client)client.release();}
}
async function atualizarVendedor(v,p={}){
  const n=id(v),d=dados(p);await preparar();const keys=Object.keys(d);
  if(!keys.length)return buscarVendedor(n);
  return dto((await pool.query('UPDATE public.vendedores SET '+keys.map((k,i)=>k+' = '+marker+(i+1)).join(',')+' WHERE id = '+marker+(keys.length+1)+' RETURNING *',[...Object.values(d),n])).rows[0]);
}
module.exports={preparar,listarVendedores,buscarVendedor,criarVendedor,atualizarVendedor,desativarVendedor:v=>atualizarVendedor(v,{ativo:false})};
