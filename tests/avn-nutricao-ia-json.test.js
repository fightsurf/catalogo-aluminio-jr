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
 micros:{vitamina_c_mg:0,iodo_ug:null,omega3_g:null},fontes:['F1'],observacoes:'A fonte contém valores parciais.'};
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
   const content=chamadas===3?{output:[{type:'web_search_call',action:{sources:[{title:'Outra tabela',url:'https://example.org/alternativa'}]}},{type:'message',content:[{type:'output_text',text:'Iodo 2 µg/100 g; ômega 3 não informado.'}]}]}:chamadas===4?{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({iodo_ug:{valor:2,fonte_id:'F1'},omega3_g:{valor:0,fonte_id:'F999'}})}]}]}:chamadas===1?{output:[{type:'web_search_call',action:{sources:evidence.map(f=>({title:f.titulo,url:f.url}))}},{type:'message',content:[{type:'output_text',text:'Fonte: https://example.org/alimento. Valores pesquisados por 100 g.'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(structured)}]}]};
   if(chamadas===1){assert.equal(req.tools[0].type,'web_search');assert.equal(req.tool_choice.type,'web_search');assert.match(req.instructions,/biotina/);assert.match(req.instructions,/FSANZ/);assert.match(req.instructions,/MEXT/);}
   if(chamadas===2){assert.equal(req.text.format.strict,true);assert.deepEqual(JSON.parse(req.input).fontesConsultadas,[{...evidence[0],id:'F1'}]);assert.deepEqual(req.text.format.schema.properties.fontes.items.enum,['F1']);assert.match(JSON.parse(req.input).notasPesquisa,/Valores pesquisados/);}
   if(chamadas===3){assert.equal(req.tool_choice.type,'web_search');assert.deepEqual(JSON.parse(req.input).nutrientesFaltantes.map(n=>n.codigo),['iodo_ug','omega3_g']);}
   if(chamadas===4){assert.deepEqual(req.text.format.schema.required,['iodo_ug','omega3_g']);assert.deepEqual(req.text.format.schema.properties.iodo_ug.properties.fonte_id.enum,['F1',null]);}
   return {ok:true,json:async()=>content};
  };
  const r=await service.gerar({nome:'Exemplo',preparo:'cozido'},catalog);
  assert.equal(chamadas,4);assert.equal(r.macros.kcal,115);assert.equal(r.micros.iodo_ug,2);assert.equal(r.micros.omega3_g,null);assert.equal(r.micros.vitamina_c_mg,0);assert.equal(r.fontes[0].url,'https://example.org/alternativa');
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});

test('descarta referências inventadas sem abortar composição e sinaliza ausência de vínculo',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';let chamadas=0;
 try{
  global.fetch=async()=>({ok:true,json:async()=>++chamadas===1?{output:[{type:'web_search_call',action:{sources:evidence.map(f=>({title:f.titulo,url:f.url}))}},{type:'message',content:[{type:'output_text',text:'Fonte consultada'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...structured,micros:{vitamina_c_mg:0,iodo_ug:0,omega3_g:0},fontes:['F999','https://example.net/inexistente']})}]}]}});
  const r=await service.gerar({nome:'Exemplo'},catalog);
  assert.equal(chamadas,2);assert.deepEqual(r.fontes,[]);assert.equal(r.vinculo_fontes,'nao_vinculado');
  assert.match(r.qualidade,/sem fonte específica/);assert.equal(r.macros.kcal,115);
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

test('prioriza citações das notas e mantém URL original sem reconstruir',()=>{
 const url='https://example.org/tabela?id=23&utm_source=pesquisa';
 const data={output:[{type:'web_search_call',action:{sources:Array.from({length:45},(_,i)=>({url:'https://example.org/'+i}))}},{type:'message',content:[{type:'output_text',text:'Notas',annotations:[{type:'url_citation',url,title:'Tabela'}]}]}]};
 const r=service.searchSources(data);
 assert.equal(r[0].url,url);assert.equal(r[0].titulo,'Tabela');
});
test('lista vazia de referências não impede complementação de biotina',async()=>{
 const orig=global.fetch;const key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';
 let chamadas=0;
 const cat=[{codigo:'vitamina_b7_ug',nome:'Biotina',unidade:'µg',categoria:'Vitaminas'}];
 try{
  global.fetch=async()=>{
   chamadas++;
   const content=chamadas===1||chamadas===3?{output:[{type:'web_search_call',action:{sources:[{title:'Tabela',url:'https://example.org/tabela'}]}},{type:'message',content:[{type:'output_text',text:'Notas nutricionais'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(chamadas===2?{...structured,micros:{vitamina_b7_ug:null},fontes:[]}:{vitamina_b7_ug:{valor:26,fonte_id:'F1'}})}]}]};
   return {ok:true,json:async()=>content};
  };
  const r=await service.gerar({nome:'Cacau em pó'},cat);
  assert.equal(chamadas,4);assert.equal(r.micros.vitamina_b7_ug,26);
  assert.equal(r.vinculo_fontes,'nao_vinculado');assert.equal(r.fontes[0].url,'https://example.org/tabela');
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});

test('referência AFCD recupera biotina faltante no peito de frango cozido, sem repetir busca',async()=>{
 const orig=global.fetch,key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';
 const cat=[{codigo:'vitamina_b7_ug',nome:'Biotina',unidade:'µg',categoria:'Vitaminas'}];
 let chamadas=0;
 try{
  global.fetch=async()=>{chamadas++;if(chamadas>2)throw Error('busca adicional desnecessária');return {ok:true,json:async()=>chamadas===1?{output:[{type:'web_search_call',action:{sources:[{title:'Tabela',url:'https://example.org/alimento'}]}},{type:'message',content:[{type:'output_text',text:'Notas nutricionais'}]}]}:{output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...structured,micros:{vitamina_b7_ug:null}})}]}]}};};
  const r=await service.gerar({nome:'Peito de frango cozido'},cat);
  assert.equal(chamadas,2);assert.equal(r.micros.vitamina_b7_ug,3.1);assert.equal(r.referencias_micronutrientes[0].codigo,'vitamina_b7_ug');assert.match(r.observacoes,/F002591/);
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});
test('referência não substitui valor existente nem extrapola preparo ou marca',()=>{
 const {aplicarReferencias}=require('../src/services/avn/avn-nutricao-referencias.service');
 const cat=[{codigo:'vitamina_b7_ug',unidade:'µg'}];
 const aplicar=(food,valor=null)=>aplicarReferencias({micros:{vitamina_b7_ug:valor},fontes:[],observacoes:''},food,cat).micros.vitamina_b7_ug;
 assert.equal(aplicar({nome:'Frango, peito, sem pele, cozido'}),3.1);
 assert.equal(aplicar({nome:'Peito de frango',preparo:'cozido em água'}),3.1);
 assert.equal(aplicar({nome:'Peito de frango cozido'},0),0);
 for(const food of [{nome:'Peito de frango cru'},{nome:'Peito de frango'},{nome:'Peito de frango assado'},{nome:'Peito de frango cozido com pele'},{nome:'Peito de frango cozido',preparo:'air fryer'},{nome:'Peito de frango cozido',marca:'Marca'}])assert.equal(aplicar(food),null);
});

test('rótulo: várias fotos chegam em uma única chamada de visão e uma única composição',async()=>{
 const sharp=require('sharp');
 const foto=await sharp({create:{width:20,height:20,channels:3,background:'white'}}).png().toBuffer();
 const orig=global.fetch,key=process.env.OPENAI_API_KEY;process.env.OPENAI_API_KEY='teste-local-nao-real';
 let chamadas=0;
 try{
  global.fetch=async(_url,options)=>{
   chamadas++;const req=JSON.parse(options.body);
   assert.equal(req.input[0].content.filter(c=>c.type==='input_image').length,2);
   assert.match(req.instructions,/não some nem duplique/);
   return {ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...structured,fontes:[]})}]}]})};
  };
  const r=await service.lerTabelaNutricional([foto,foto],catalog);
  assert.equal(chamadas,1);assert.equal(r.macros.kcal,115);assert.equal(r.origem,'rotulo_fotografado');
 }finally{global.fetch=orig;if(key===undefined)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key;}
});
test('rótulo: rejeita lote vazio, mais de cinco fotos e excesso de tamanho total',async()=>{
 await assert.rejects(service.lerTabelaNutricional([],catalog),e=>e.status===400);
 await assert.rejects(service.lerTabelaNutricional(Array(6).fill(Buffer.from('x')),catalog),e=>e.status===400);
 await assert.rejects(service.lerTabelaNutricional(Array(3).fill(Buffer.alloc(6*1024*1024)),catalog),e=>e.status===413);
});
