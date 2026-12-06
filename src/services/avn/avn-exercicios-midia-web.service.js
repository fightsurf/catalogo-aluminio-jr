'use strict';
const pool=require('../../../db/connection');
const normalize=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const aliases={
 'flexao de bracos':'push up','flexao de braco':'push up','flexao de solo':'push up',
 'agachamento livre':'bodyweight squat','agachamento com peso corporal':'bodyweight squat',
 'prancha abdominal':'plank exercise','prancha frontal':'plank exercise','prancha lateral':'side plank',
 'supino reto com barra':'barbell bench press','supino reto com halteres':'dumbbell bench press',
 'levantamento terra':'deadlift','levantamento terra romeno':'romanian deadlift',
 'rosca direta com barra':'barbell biceps curl','rosca alternada com halteres':'alternating dumbbell curl',
 'elevacao lateral com halteres':'dumbbell lateral raise','ponte de gluteos':'glute bridge',
 'barra fixa pronada':'pull up','barra fixa supinada':'chin up','polichinelo':'jumping jack',
 'abdominal bicicleta':'bicycle crunch','abdominal reverso':'reverse crunch','escalador':'mountain climber exercise',
 'burpee':'burpee exercise','bom dia com barra':'barbell good morning exercise'
};
const inflight=new Map();
const ultimasTentativas=new Map();
function candidato(p,names){
 const title=normalize(String(p.title||'').replace(/^File:/i,'').replace(/\.(?:jpe?g|png|webp)$/i,''));
 const i=p.imageinfo?.[0], m=i?.extmetadata||{};
 if(!i||!['image/jpeg','image/png','image/webp'].includes(i.mime))return null;
 if(!names.includes(title.replace(/ (?:start|end|position [12]|[12])$/,'')))return null;
 const license=normalize(m.LicenseShortName?.value);
 if(!['cc0','cc0 1 0','public domain'].includes(license)||String(m.AttributionRequired?.value).toLowerCase()==='true'||String(m.NonFree?.value).toLowerCase()==='true')return null;
 const url=i.url;
 try{const u=new URL(url);if(u.protocol!=='https:'||u.hostname!=='upload.wikimedia.org'||u.username||u.password||url.length>2048)return null;}catch(_){return null;}
 return url;
}
async function pesquisar(nome,timeout,fetcher=globalThis.fetch){
 const n=normalize(nome);if(!n||n.length<4)return null;
 const names=[n,aliases[n]].filter(Boolean);
 const q=new URLSearchParams({action:'query',format:'json',formatversion:'2',generator:'search',gsrnamespace:'6',gsrlimit:'10',gsrsearch:'"'+(aliases[n]||n)+'"',prop:'imageinfo',iiprop:'url|mime|extmetadata',iiextmetadatafilter:'LicenseShortName|AttributionRequired|NonFree'});
 const r=await fetcher('https://commons.wikimedia.org/w/api.php?'+q,{headers:{'User-Agent':'AluminioJR-AVN/1.0 (https://catalogo-aluminio-jr.onrender.com/)','Accept':'application/json'},signal:AbortSignal.timeout(timeout),redirect:'error'});
 if(!r.ok)return null;
 const data=await r.json();
 for(const p of data.query?.pages||[]){const url=candidato(p,names);if(url)return url;}
 return null;
}
async function preencherUm(e,timeout){
 const k=String(e.id);
 if(inflight.has(k))return inflight.get(k);
 ultimasTentativas.set(k,Date.now());
 const tarefa=(async()=>{
  try{
   const url=await pesquisar(e.nome,timeout);if(!url)return null;
   // Never overwrite a manually supplied image or an exercise renamed during the lookup.
   const r=await pool.query("UPDATE public.avn_exercicios SET midia_url=$2,midia_tipo='imagem',atualizado_em=NOW() WHERE id=$1 AND ativo=TRUE AND nome=$3 AND NULLIF(BTRIM(midia_url),'') IS NULL RETURNING id,midia_url,midia_tipo",[e.id,url,e.nome]);
   return r.rows[0]||null;
  }catch(_){return null;}
 })();
 inflight.set(k,tarefa);
 try{return await tarefa;}finally{inflight.delete(k);}
}
async function preencher(ids){
 const unique=[...new Set(ids.map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))];
 if(!unique.length)return [];
 const r=await pool.query("SELECT id,nome,midia_url,midia_tipo FROM public.avn_exercicios WHERE id=ANY($1::bigint[]) AND ativo=TRUE ORDER BY id",[unique]);
 const result=r.rows.filter(e=>String(e.midia_url||'').trim()).map(({id,midia_url,midia_tipo})=>({id,midia_url,midia_tipo}));
 const deadline=Date.now()+9000;
 const faltantes=r.rows.filter(e=>!String(e.midia_url||'').trim()).sort((a,b)=>(ultimasTentativas.get(String(a.id))||0)-(ultimasTentativas.get(String(b.id))||0));
 for(const e of faltantes){
  const remaining=deadline-Date.now();if(remaining<500)break;
  const found=await preencherUm(e,Math.min(2500,remaining));
  if(found)result.push(found);
 }
 return result;
}
module.exports={preencher,pesquisar,candidato};
