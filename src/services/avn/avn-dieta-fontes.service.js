'use strict';

const tacoPadrao=require('./avn-nutricao-taco.service');
const usdaPadrao=require('./avn-nutricao-usda.service');
const {fallback}=require('./avn-nutricao-traducao.service');

// Apenas composições públicas. Reaproveita requisições simultâneas e nunca
// guarda metas, refeições ou preferências no cache compartilhado.
const cache=new Map();
function consultar(chave,obter){
 const anterior=cache.get(chave);
 if(anterior&&Date.now()<anterior.expira)return anterior.promessa;
 const promessa=Promise.resolve().then(obter).catch(e=>{
  if(cache.get(chave)?.promessa===promessa)cache.delete(chave);
  throw e;
 });
 cache.set(chave,{expira:Date.now()+12*3600000,promessa});
 if(cache.size>128)cache.delete(cache.keys().next().value);
 return promessa;
}

const texto=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const unidade=s=>String(s||'').toLowerCase().replace(/[μµ]/g,'u');
const palavras=s=>texto(s).split(' ').filter(w=>w.length>2);
const cozimento=/\b(cozid[oa]s?|grelhad[oa]s?|assad[oa]s?|conserva|enlatad[oa]s?|cooked|roasted|baked|boiled|canned|grilled|steamed)\b/;
const requerCozimento=/\b(carne|porco|bovin[ao]|peixe|salmao|truta|atum|sardinha|ovo|gema|mariscos?|ostras?|frango|feijao|lentilha|bico|arroz|batata|mandioca|cogumelo|soja|beef|pork|fish|salmon|trout|tuna|sardines?|eggs?|clams?|oysters?|chicken|beans?|lentils?|chickpeas?|rice|potatoes|mushrooms?|soybeans?)\b/;
function apropriado(nome){
 const t=texto(nome);
 if(!t||/\b(suplementos?|supplements?|medicamento|formula|infant|babyfood|infantil|extrato|extract|figado|liver|oleo|oil|crude|unpasteurized|nao pasteurizado)\b/.test(t))return false;
 return !requerCozimento.test(t)||(cozimento.test(t)&&!(/\b(cru[as]*|raw|uncooked)\b/.test(t)));
}

function termosPara(metas){
 const fontes=metas.map(m=>usdaPadrao.FONTES_EXEMPLOS[m.codigo]).filter(Array.isArray);
 const termos=new Map();
 // Distribuir as consultas entre pendências em vez de gastar a cota na primeira.
 for(let i=0;i<8&&termos.size<12;i++){
  for(const lista of fontes){
   const par=lista[i];
   if(!par||termos.has(par[1])||/\b(liver|oil|dry)\b/.test(par[1]))continue;
   termos.set(par[1],par);
   if(termos.size===12)break;
  }
 }
 return [...termos.values()];
}

function normalizar(fonte,id,nome,preparo,dados,alvos){
 // Simular com a mesma precisão das colunas numéricas de avn_alimentos.
 const peso=v=>typeof v==='number'?Number(v.toFixed(4)):v;
 const {kcal,proteinas_g:p,carboidratos_g:c,gorduras_g:g,fibras_g:f}=Object.fromEntries(
  Object.entries(dados.macros).map(([k,v])=>[k,peso(v)]));
 if(![p,c,g].every(v=>Number.isFinite(v)&&v>=0&&v<=100))return null;
 if(f!=null&&(!Number.isFinite(f)||f<0||f>100))return null;
 const energia=4*p+4*c+9*g;
 if(!Number.isSafeInteger(id)||id<=0||energia<=0||energia>1000||!nome||nome.length>180)return null;
 if(!alvos.some(m=>dados.micros[m.codigo]>0))return null;
 const taco=fonte==='taco';
 return {
  alimento_id:(taco?'taco:':'usda:')+id,tipo:'alimento',nome,preparo:preparo?.slice(0,120)||null,fonte,
  fonte_referencia:taco?'https://brolesi.github.io/taco/foods/'+id+'.json':'https://fdc.nal.usda.gov/food-details/'+id+'/nutrients',
  kcal_fonte:Number.isFinite(kcal)&&kcal>=0&&kcal<=1000?kcal:null,
  composicao_100g:{kcal:energia,proteinas_g:p,carboidratos_g:c,gorduras_g:g,fibras_g:f??null,micros:dados.micros}
 };
}

async function buscarExternos(pendencias,micros,opcoes={}){
 const {taco=tacoPadrao,usda=usdaPadrao,tempoMs=6000}=opcoes;
 const alvos=pendencias.filter(m=>!m.limite&&!m.faltantes&&m.meta>0&&Number.isFinite(m.atual)&&m.atual<m.meta);
 const termos=termosPara(alvos);
 if(!termos.length)return {alimentos:[],avisos:alvos.length?['Não há fontes externas verificáveis para as metas pendentes.']:[]};

 const opcoesTaco=new Map(),opcoesUsda=new Map(),avisos=new Set();
 const microsTaco=micros.filter(m=>unidade(m.unidade)===m.codigo.split('_').pop());
 const codigosTaco=new Set(Object.values(tacoPadrao.FIELD_MAP));
 const alvosTaco=alvos.filter(m=>codigosTaco.has(m.codigo));
 let expirou=false,timer;
 async function consultarTaco(){
  // search() já compartilha o índice dos 597 alimentos. Buscar detalhes de até seis.
  const lista=await Promise.all(termosPara(alvosTaco).map(async([nome])=>{
   const termo=palavras(nome).filter(w=>!/^(cru[as]*|cozid[oa]|semente[s]?)$/.test(w)).join(' ');
   if(!termo)return [];
   const {opcoes}=await taco.search(termo);
   return opcoes.filter(a=>apropriado(a.descricao+' '+a.preparo));
  }));
  if(expirou)return;
  const ids=new Set();
  for(let i=0;i<3;i++)for(const itens of lista){
   const id=Number(itens[i]?.fdcId?.replace(/^taco-/,''));
   if(ids.size<6&&Number.isInteger(id)&&id>0&&id<=597)ids.add(id);
  }
  await Promise.all([...ids].map(async id=>{
   try{
    // O catálogo de unidades é aplicado novamente depois do cache de origem.
    const consultarDetalhe=()=>taco.detail(id,[...codigosTaco].map(codigo=>({codigo})));
    const d=taco===tacoPadrao?await consultar('taco:'+id,consultarDetalhe):await consultarDetalhe();
    if(d.tacoId!==id||!apropriado(d.descricao+' '+d.preparo))return;
    const filtrados=Object.fromEntries(microsTaco.filter(m=>d.micros[m.codigo]!=null).map(m=>[m.codigo,d.micros[m.codigo]]));
    const a=normalizar('taco',id,d.descricao,d.preparo,{macros:d.macros,micros:filtrados},alvosTaco);
    if(a)opcoesTaco.set(id,a);
   }catch{avisos.add('Alguns alimentos da TACO não puderam ser consultados.');}
  }));
 }
 async function consultarUsda([,termo]){
  try{
   const busca=()=>usda.genericos(termo);
   const resultados=usda===usdaPadrao?await consultar('usda:'+termo,busca):await busca();
   const termosBusca=palavras(termo);
   let aceitos=0;
   for(const food of resultados){
    const nome=String(food.description||'').trim();
    if(!['Foundation','SR Legacy'].includes(food.dataType)||!apropriado(nome))continue;
    const tokens=new Set(palavras(nome));
    if(!termosBusca.every(t=>tokens.has(t)))continue;
    // O índice de busca usa nutrientId/value. Não confundir o ID do nutriente
    // com o ID do registro de composição de um alimento.
    const nutrientes=(food.foodNutrients||[]).map(n=>n.nutrientId?{nutrientId:n.nutrientId,value:n.value??n.amount,unitName:n.unitName}:n);
    const dados=usdaPadrao.fromFood({foodNutrients:nutrientes},micros);
    // O rótulo de busca não é o nome da fonte. Preservar todos os qualificadores
    // da descrição quando a tradução local não conhecer algum termo.
    const a=normalizar('usda_fdc',food.fdcId,fallback(nome),null,dados,alvos);
    if(!a)continue;
    opcoesUsda.set(food.fdcId,a);
    if(++aceitos>=3)break;
   }
  }catch{avisos.add('A consulta à USDA foi parcial ou indisponível.');}
 }
 const tarefas=[consultarTaco().catch(()=>avisos.add('A TACO está indisponível.')),...termos.slice(0,4).map(consultarUsda)];
 try{
  await Promise.race([Promise.all(tarefas),new Promise(resolve=>{
   timer=setTimeout(()=>{expirou=true;avisos.add('Tempo de consulta esgotado. Apenas os resultados disponíveis foram avaliados.');resolve();},tempoMs);
  })]);
 }finally{clearTimeout(timer);}
 const alimentos=[...opcoesTaco.values(),...opcoesUsda.values()].sort((a,b)=>a.alimento_id.localeCompare(b.alimento_id));
 return {alimentos,avisos:[...avisos]};
}
module.exports={buscarExternos};
