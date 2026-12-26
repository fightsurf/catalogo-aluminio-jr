'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{PGlite}=require('@electric-sql/pglite');
test('pré-pedido exige autorização, vendedor e volumes e reenvia somente a solicitação persistida',async t=>{
 const db=new PGlite();t.after(()=>db.close());
 const query=async(sql,params)=>{
   if(!params&&sql.trim().startsWith('CREATE TABLE')){await db.exec(sql);return {rows:[],rowCount:0};}
   const r=await db.query(sql,params??[]);return {...r,rowCount:r.rows.length};
 };
 const pool={query,connect:async()=>({query,release(){}})};
 const source=fs.readFileSync(path.join(__dirname,'../src/services/assistente-pedidos/assistente-pedidos.service.js'),'utf8'),modulo={exports:{}};
 const env={PEDIDOS_V2_ESCRITA:'0'},solicitacoes=[],recibos=new Map();
 const insercao={
   inserirPedido:async payload=>{
     const p=JSON.parse(JSON.stringify(payload));solicitacoes.push(p);
     if(recibos.has(p.requisicaoId))return {...recibos.get(p.requisicaoId),reutilizada:true};
     const recibo={pedido:{numero:'0020216',idMestre:272001},carradaVinculada:{sucesso:true,codigo:p.carrada_codigo}};
     recibos.set(p.requisicaoId,recibo);
     throw Error('Resposta perdida após commit');
   }
 };
 new Function('require','process','module','exports',source)(n=>{
   if(n==='crypto')return crypto;
   if(n==='../../../db/connection')return pool;
   if(n.includes('pedidos-insercao-v2.service'))return insercao;
   return {};
 },{env},modulo,modulo.exports);
 const svc=modulo.exports;
 await svc.criarEstrutura();
 await db.exec(`
 CREATE TABLE public.vendedores(id integer PRIMARY KEY,ativo boolean);
 INSERT INTO public.vendedores VALUES (7,true),(8,false),(9,true);
 INSERT INTO assistente_pre_pedidos(favorecido,cliente_nome,modalidade,carrada_codigo,data_entrega,cidade,uf,coleta_fabrica,quantidade_itens,total)
 VALUES (42,'CLIENTE','orcamento',1717,'2026-12-25','Catolé','PB',true,2,70),
        (42,'CLIENTE','orcamento',1717,'2026-12-25','Catolé','PB',true,2,70);
 INSERT INTO assistente_pre_pedido_itens(pre_pedido_id,produto_id,nome,quantidade,preco,subtotal) VALUES(1,1,'TESTE',2,35,70);
 UPDATE assistente_pre_pedidos SET status='erro_confirmacao' WHERE id=2;
 `);
 await assert.rejects(()=>svc.confirmarPrePedido(1,{vendedor:7,volumes:1}),/ainda não está habilitada/);
 assert.equal((await svc.buscarPrePedido(1)).status,'aguardando_confirmacao');
 env.PEDIDOS_V2_ESCRITA='1';
 await assert.rejects(()=>svc.confirmarPrePedido(1,{volumes:1}),/vendedor/);
 await assert.rejects(()=>svc.confirmarPrePedido(1,{vendedor:8,volumes:1}),/inativo/);
 await assert.rejects(()=>svc.confirmarPrePedido(1,{vendedor:7,volumes:''}),/volumes/);
 await assert.rejects(()=>svc.confirmarPrePedido(2,{vendedor:7,volumes:1,reenviar:true}),/Revise manualmente/);
 assert.equal(solicitacoes.length,0);
 await assert.rejects(()=>svc.confirmarPrePedido(1,{vendedor:7,volumes:1}),/não confirmada/);
 const incerto=await svc.buscarPrePedido(1);
 assert.equal(incerto.status,'erro_confirmacao');
 assert.equal(incerto.confirmacao_payload.vendedor,7);
 assert.equal(incerto.confirmacao_payload.volumes,1);
 assert.equal(incerto.confirmacao_payload.aviso_whatsapp_carrada,false);
 await assert.rejects(()=>svc.confirmarPrePedido(1,{vendedor:7,volumes:1}),/reenvio/);
 await assert.rejects(()=>svc.confirmarPrePedido(1,{vendedor:9,volumes:1,reenviar:true}),/reenvio/);
 // Mudanças posteriores não recalculam preço, data, item ou observação da solicitação original.
 await query("UPDATE assistente_pre_pedido_itens SET preco=40 WHERE pre_pedido_id=1");
 const confirmado=await svc.confirmarPrePedido(1,{vendedor:7,volumes:1,reenviar:true});
 assert.equal(confirmado.pedido.status,'confirmado');
 assert.equal(confirmado.pedido.pedido_legado_numero,'0020216');
 assert.deepEqual(solicitacoes[0],solicitacoes[1]);
 assert.equal(recibos.size,1);
 assert.equal((await svc.confirmarPrePedido(1,{})).jaConfirmado,true);
 assert.equal(solicitacoes.length,2);
});
