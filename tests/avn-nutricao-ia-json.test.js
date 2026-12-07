'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const service=require('../src/services/avn/avn-nutricao-ia-json.service');
const catalog=[{codigo:'vitamina_c_mg',nome:'Vitamina C',unidade:'mg',categoria:'Vitaminas'},
 {codigo:'iodo_ug',nome:'Iodo',unidade:'µg',categoria:'Minerais'},
 {codigo:'omega3_g',nome:'Ômega-3',unidade:'g',categoria:'Outros'}];
const evidence=[{titulo:'Publicação pública',url:'https://example.org/alimento'}];
const structured={nome:'Exemplo',preparo:'cozido',marca:null,referencia_100g:'100 g da parte comestível',base_valores:'100g',peso_porcao_comestivel_g:null,
 macros:{kcal:115,proteinas_g:2.5,carboidratos_g:24,gorduras_g:0.3,fibras_g:null},
 micros:{vitamina_c_mg:0,iodo_ug:null,omega3_g:null},fontes:evidence,observacoes:'A fonte contém valores parciais.'};
test('esquema dinâmico inclui todo o catálogo por categoria e cinco macros',()=>{
 const sc=service.schema(catalog);
 assert.deepEqual(sc.properties.micros.required,catalog.map(n=>n.codigo));
 assert.equal(sc.properties.macros.required.length,5);
 assert.deepEqual(sc.properties.micros.properties.iodo_ug.type,['number','null']);
 assert.equal(sc.additionalProperties,false);
});
test('não transforma desconhecido em zero nem altera micronutrientes do catálogo',()=>{
 const d=service.normalize(structured,{nome:'Arroz cozido',preparo:'cozido',marca:''},catalog,evidence);
 assert.equal(d.micros.iodo_ug,null);assert.equal(d.micros.vitamina_c_mg,0);
 assert.equal(d.macros.fibras_g,null);assert.equal(d.nome,'Arroz cozido');
 assert.deepEqual(Object.keys(d.micros),catalog.map(n=>n.codigo));
});
test('rejeita resultado incompleto ou inconsistente',()=>{
 assert.throws(()=>service.normalize({...structured,micros:{iodo_ug:2}},{nome:'Exemplo'},catalog,evidence),/todos os campos/);
 assert.throws(()=>service.normalize({...structured,macros:{...structured.macros,kcal:1200}},{nome:'Exemplo'},catalog,evidence),/inconsistente/);
});
test('busca fontes devolvidas pelo próprio motor de pesquisa, sem URLs HTTP',()=>{
 const d={output:[{type:'web_search_call',action:{sources:[{title:'Publicação pública',url:'https://example.org/alimento'},{titulo:'Inseguro',url:'http://example.org/data'}]}}]};
 assert.deepEqual(service.searchSources(d),evidence);
});
test('não envia dados pessoais na validação da consulta',()=>{
 const food=service.validateInput({nome:'Arroz branco',preparo:'cozido',marca:'Marca',usuarioId:123,sexo:'masculino'},catalog);
 assert.deepEqual(food,{nome:'Arroz branco',preparo:'cozido',marca:'Marca'});
});
test('fluxo IA com pesquisa complementar obrigatória e preservação de zero',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';
 let chamadas=0;
 try{
  global.fetch=async(_url,options)=>{
   chamadas++;
   const req=JSON.parse(options.body);
   const content=chamadas===3?{output:[{type:'web_search_call',action:{sources:[{title:'Outra tabela',url:'https://example.org/alternativa'}]}},{type:'message',content:[{type:'output_text',text:'Iodo 2 µg/100 g; ômega 3 não informado.'}]}]}:chamadas===4?{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({iodo_ug:{valor:2,url:'https://example.org/alternativa'},omega3_g:{valor:0,url:'https://inventada.example.org/dado'}})}]}]}:chamadas===1?{output:[{type:'web_search_call',action:{sources:evidence.map(f=>({title:f.titulo,url:f.url}))}},{type:'message',content:[{type:'output_text',text:'Fonte: https://example.org/alimento. Valores pesquisados por 100 g.'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(structured)}]}]};
   if(chamadas===1){assert.equal(req.tools[0].type,'web_search');assert.equal(req.tool_choice.type,'web_search');assert.match(req.instructions,/biotina/);assert.match(req.instructions,/FSANZ/);assert.match(req.instructions,/MEXT/);}
   if(chamadas===2){assert.equal(req.text.format.strict,true);assert.deepEqual(JSON.parse(req.input).fontesConsultadas,evidence);assert.match(JSON.parse(req.input).notasPesquisa,/Valores pesquisados/);}
   if(chamadas===3){assert.equal(req.tool_choice.type,'web_search');assert.deepEqual(JSON.parse(req.input).nutrientesFaltantes.map(n=>n.codigo),['iodo_ug','omega3_g']);}
   if(chamadas===4){assert.deepEqual(req.text.format.schema.required,['iodo_ug','omega3_g']);}
   return {ok:true,json:async()=>content};
  };
  const r=await service.gerar({nome:'Exemplo',preparo:'cozido'},catalog);
  assert.equal(chamadas,4);assert.equal(r.macros.kcal,115);assert.equal(r.micros.iodo_ug,2);assert.equal(r.micros.omega3_g,null);assert.equal(r.micros.vitamina_c_mg,0);assert.equal(r.fontes[0].url,'https://example.org/alternativa');
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});

test('rejeita fontes inventadas pela etapa de estruturação',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';let chamadas=0;
 try{
  global.fetch=async()=>({ok:true,json:async()=>++chamadas===1?{output:[{type:'web_search_call',action:{sources:evidence.map(f=>({title:f.titulo,url:f.url}))}},{type:'message',content:[{type:'output_text',text:'Fonte consultada'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...structured,fontes:[{titulo:'Inventada',url:'https://example.net/inexistente'}]})}]}]}});
  await assert.rejects(service.gerar({nome:'Exemplo'},catalog),/fonte consultada/);
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});

test('não faz pesquisa adicional quando todos os micronutrientes já têm dados, inclusive zeros',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';let chamadas=0;
 try{
  global.fetch=async()=>({ok:true,json:async()=>++chamadas===1?{output:[{type:'web_search_call',action:{sources:evidence.map(f=>({title:f.titulo,url:f.url}))}},{type:'message',content:[{type:'output_text',text:'Fonte consultada'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...structured,micros:{vitamina_c_mg:0,iodo_ug:0,omega3_g:0}})}]}]}});
  const r=await service.gerar({nome:'Exemplo'},catalog);
  assert.equal(chamadas,2);assert.equal(r.micros.iodo_ug,0);
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});

test('timeout na busca complementar conserva os valores iniciais e informa a falha',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';let chamadas=0;
 try{
  global.fetch=async(_url,options)=>{
   chamadas++;
   if(chamadas===3)throw Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});
   const content=chamadas===1?{output:[{type:'web_search_call',action:{sources:evidence.map(f=>({title:f.titulo,url:f.url}))}},{type:'message',content:[{type:'output_text',text:'Fonte consultada'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(structured)}]}]};
   return {ok:true,json:async()=>content};
  };
  const r=await service.gerar({nome:'Exemplo'},catalog);
  assert.equal(chamadas,3);assert.equal(r.macros.kcal,115);
  assert.equal(r.micros.vitamina_c_mg,0);assert.equal(r.micros.iodo_ug,null);
  assert.equal(r.pesquisa_complementar.status,'falhou');
  assert.match(r.observacoes,/não concluída/);
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});
test('timeout inicial informa a etapa em português sem fabricar dados',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';
 try{
  global.fetch=async()=>{throw Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});};
  await assert.rejects(service.gerar({nome:'Exemplo'},catalog),e=>e.status===504&&/pesquisa nutricional inicial/.test(e.message));
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});
