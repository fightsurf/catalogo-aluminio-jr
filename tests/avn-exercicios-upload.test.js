'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {salvarMidia,MAX_BYTES}=require('../src/services/avn/avn-exercicios-upload.service');
const gif=Buffer.from('R0lGODlhBAAEAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAABAAEAAAICQABCBxIsCCAgAAh+QQBFAABACwAAAAABAAEAIEAAP8AAAAAAAAAAAAICQABCBxIsCCAgAA7','base64');

test('envia todos os quadros do GIF original ao armazenamento permanente',async()=>{
 const received=[];
 const result=await salvarMidia(gif,async (buffer,opts)=>{
  received.push(opts);
  assert.deepEqual(buffer,gif);
  const meta=await sharp(buffer,{animated:true}).metadata();
  assert.equal(meta.pages,2);
  assert.deepEqual(meta.delay,[100,200]);
  return {url:'https://cdn.example.org/avn-exercicios/exercicio.gif'};
 });
 assert.deepEqual(result,{midia_url:'https://cdn.example.org/avn-exercicios/exercicio.gif',midia_tipo:'gif'});
 assert.deepEqual(received,[{pasta:'avn-exercicios',nome:'exercicio.gif',contentType:'image/gif'}]);
});

test('aceita imagens comuns e determina o MIME pelo conteúdo',async()=>{
 for(const [format,mime,ext] of [['png','image/png','png'],['jpeg','image/jpeg','jpg'],['webp','image/webp','webp']]){
  const buffer=await sharp({create:{width:5,height:5,channels:3,background:'red'}}).toFormat(format).toBuffer();
  const result=await salvarMidia(buffer,async(bytes,options)=>{
   assert.deepEqual(bytes,buffer);
   assert.equal(options.contentType,mime);
   assert.equal(options.nome,'exercicio.'+ext);
   return {url:'https://cdn.example.org/exercicio.'+ext};
  });
  assert.equal(result.midia_tipo,'imagem');
 }
});

test('rejeita arquivos vazios, grandes, inválidos ou SVG sem executar upload',async()=>{
 let count=0;
 const upload=async()=>{count++;};
 for(const buf of [Buffer.alloc(0),Buffer.alloc(MAX_BYTES+1),Buffer.from('<html><script>alert(1)</script></html>'),Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>')]){
  await assert.rejects(salvarMidia(buf,upload),e=>[400,413,415].includes(e.status));
 }
 assert.equal(count,0);
});

test('falha de armazenamento retorna erro explícito, sem URL falsa',async()=>{
 await assert.rejects(salvarMidia(gif,async()=>{throw Error('indisponível');}),e=>e.status===502);
 await assert.rejects(salvarMidia(gif,async()=>({url:'http://inseguro.example.org/a.gif'})),e=>e.status===502);
});
