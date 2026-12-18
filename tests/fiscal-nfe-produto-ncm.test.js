'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {normalizarNcm}=require('../src/services/produto/produtoNcm.service');

test('NCM do cadastro persiste no produto, preserva PUTs antigos e valida formatos',async()=>{
  const db=new PGlite();
  const pool={
    query:async(sql,params)=>params?.length ? db.query(sql,params) : (await db.exec(sql)).at(-1),
    connect:async()=>({query:(sql,params)=>pool.query(sql,params),release(){}})
  };
  const dbModule=require.resolve('../db/connection');
  const anterior=require.cache[dbModule];
  require.cache[dbModule]={id:dbModule,filename:dbModule,loaded:true,exports:pool};
  try {
    await db.exec(`CREATE TABLE produtos_categorias(id serial primary key,nome text);
      INSERT INTO produtos_categorias(nome) VALUES('Categoria fictícia');
      CREATE TABLE produtos(id serial primary key,nome text,preco numeric,categoria_id integer references produtos_categorias(id),
        foto text,capacidade_caixa integer,ativo boolean,item_legado integer,updated_at timestamptz);
      INSERT INTO produtos(nome,preco,categoria_id,ativo) VALUES('Antigo',12,1,true);`);
    const svc=require('../src/services/produto/produto.service');
    assert.equal((await svc.listar())[0].ncm,null);
    const dados={nome:'Panela teste',preco:30,categoria_ids:[1],ativo:true,item_legado:71,ncm:'76151000'};
    const p=await svc.criar(dados);
    assert.equal(p.ncm,'76151000');
    assert.equal((await svc.buscarPorItemLegado(71)).ncm,'76151000');
    const {ncm,...antigo}=dados;
    assert.equal((await svc.atualizar(p.id,{...antigo,preco:31})).ncm,'76151000');
    assert.equal((await svc.atualizar(p.id,{...antigo,ncm:'73239300'})).ncm,'73239300');
    for(const invalid of ['7615','00000000','A6151000','7615.10.00',76151000]){
      assert.throws(()=>normalizarNcm(invalid),/NCM inválido/);
      await assert.rejects(svc.atualizar(p.id,{...antigo,ncm:invalid}),/NCM inválido/);
    }
    assert.equal((await svc.buscar(p.id)).ncm,'73239300');
    assert.equal((await svc.atualizar(p.id,{...antigo,ncm:null})).ncm,null);
    await assert.rejects(db.query("UPDATE produtos SET ncm='1234' WHERE id=$1",[p.id]));
    assert.equal(normalizarNcm(' 01234567 '),'01234567');
  } finally {
    for(const modulePath of ['../src/services/produto/produto.service','../src/services/produto/produtoFotosSchema.service'])delete require.cache[require.resolve(modulePath)];
    if(anterior)require.cache[dbModule]=anterior;else delete require.cache[dbModule];
    await db.close();
  }
});

test('alterar NCM na API exige sessão e origem fiscal; edição antiga permanece compatível',async()=>{
  const express=require('express');
  const {authRoutes}=require('../src/middlewares/adminAuth.middleware');
  const names=['ADMIN_USER','ADMIN_PASSWORD','ADMIN_SESSION_SECRET'];
  const previous=Object.fromEntries(names.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{ADMIN_USER:'teste',ADMIN_PASSWORD:'senha-teste-local',ADMIN_SESSION_SECRET:'segredo-local'});
  const controller=require.resolve('../src/controllers/produto/produto.controller');
  const prev=require.cache[controller];let calls=0,server;
  const fake=(req,res)=>{calls++;res.json({success:true,ncm:req.body?.ncm});};
  require.cache[controller]={id:controller,filename:controller,loaded:true,exports:Object.fromEntries(['listar','buscar','criar','atualizar','atualizarPerfisComerciais','uploadFoto','uploadVideo','excluir'].map(k=>[k,fake]))};
  try {
    const app=express();app.use(express.json());app.use(authRoutes);app.use('/api/produtos',require('../src/routes/produto/produto.routes'));
    await new Promise(r=>{server=app.listen(0,'127.0.0.1',r)});
    const base='http://127.0.0.1:'+server.address().port;
    const send=(body,headers={})=>fetch(base+'/api/produtos/1',{method:'PUT',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
    assert.equal((await send({ncm:'76151000'})).status,401);assert.equal(calls,0);
    assert.equal((await send({nome:'Produto fictício'})).status,200);assert.equal(calls,1);
    const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({usuario:'teste',senha:'senha-teste-local'})});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal((await send({ncm:'76151000'},{Cookie:cookie})).status,403);
    assert.equal((await send({ncm:'76151000'},{Cookie:cookie,'X-Fiscal-Request':'1',Origin:'https://outro.exemplo'})).status,403);
    assert.equal(calls,1);
    assert.equal((await send({ncm:'76151000'},{Cookie:cookie,'X-Fiscal-Request':'1',Origin:base})).status,200);assert.equal(calls,2);
  }finally {
    if(server)await new Promise(r=>server.close(r));
    delete require.cache[require.resolve('../src/routes/produto/produto.routes')];
    if(prev)require.cache[controller]=prev;else delete require.cache[controller];
    for(const k of names)previous[k]===undefined?delete process.env[k]:process.env[k]=previous[k];
  }
});
