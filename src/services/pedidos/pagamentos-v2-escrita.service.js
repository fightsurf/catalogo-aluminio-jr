'use strict';
const pool=require('../../../db/connection');
function validar(p){
 const numero=Number(p.numero_pedido),valor=Number(p.valor),condicao=String(p.condicao||'').trim().toUpperCase();
 if(!Number.isSafeInteger(numero)||numero===0||numero<-2147483648||numero>2147483647||!Number.isFinite(valor)||valor<=0||!Number.isSafeInteger(Math.round(valor*100))||Math.abs(valor*100-Math.round(valor*100))>0.000001||!['C','V'].includes(condicao))throw new Error('Dados de pagamento inválidos.');
 const data=condicao==='C'?p.dataVencimento:p.dataPgto;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(data||'')))throw new Error('Data de pagamento ou vencimento inválida.');
 if(p.prestacaoId!=null||p.prestacao_id!=null||p.adicionarPrestacao||p.adicionar_prestacao)throw new Error('Vínculo com prestação ainda não integrado.');
 return {numero,valor:valor.toFixed(2),condicao,data,observacao:String(p.observacao||''),titular:String(p.titularCheque||''),cheque:String(p.numeroCheque||'')};
}
// A sequência é persistente: não reinicializar após exclusão, rollback ou restart.
// 26698 foi reservado no teste anterior à implantação da sequência.
async function prepararSequencia(){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  const existe=await c.query("SELECT to_regclass('erp_operacional.pagamentos_v2_codigo_seq') IS NOT NULL AS existe");
  if(!existe.rows[0].existe){
   const limite=Number((await c.query(`SELECT GREATEST(26698::bigint,
 (SELECT max(codigo) FROM erp_operacional.pagamentos_v2),
 (SELECT max("CODIGO") FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO"),
 (SELECT max(origem_pagamento_codigo) FROM public.prestacao_pagamentos),
 (SELECT max(origem_pagamento_codigo) FROM public.prestacao_pagamento_origens),
 (SELECT max(CASE WHEN origem_id ~ '^[0-9]{1,10}(c,payload){
 const d=validar(payload);
 const pedido=await c.query("SELECT favorecido FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1 AND trim(coalesce(situacao,''))<>'C' FOR UPDATE",[d.numero]);
 if(pedido.rowCount!==1)throw new Error('Pedido inexistente ou cancelado.');
 await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const codigo=Number((await c.query("SELECT nextval('erp_operacional.pagamentos_v2_codigo_seq') AS codigo")).rows[0].codigo);
 const limite=Number((await c.query(`SELECT GREATEST(26698::bigint,
 (SELECT max(codigo) FROM erp_operacional.pagamentos_v2),
 (SELECT max("CODIGO") FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO"),
 (SELECT max(origem_pagamento_codigo) FROM public.prestacao_pagamentos),
 (SELECT max(origem_pagamento_codigo) FROM public.prestacao_pagamento_origens),
 (SELECT max(CASE WHEN origem_id ~ '^[0-9]{1,10}
 const resultado=await c.query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[codigo,d.numero,pedido.rows[0].favorecido,d.condicao,d.condicao==='C'?d.data:null,d.condicao==='C'?'N':'S',d.condicao==='V'?d.data:null,d.valor,d.titular,d.observacao,d.cheque,'direto']);
 return resultado.rows[0];
}
async function alterarNaTransacao(c,codigo,payload,{excluir=false}={}){
 const id=Number(codigo),numero=Number(payload.numero_pedido);
 if(!Number.isInteger(id)||id<=0||!Number.isInteger(numero)||numero===0)throw new Error('Identificação inválida.');
 const d=excluir?null:validar(payload);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const anterior=await c.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 AND numero_pedido=$2 FOR UPDATE',[id,numero]);
 if(anterior.rowCount!==1)throw new Error('Pagamento não encontrado no pedido.');
 // Por enquanto somente registros novos, sem dependências históricas ou cheques.
 const p=anterior.rows[0];
 if(p.condicao!=='V'||(!excluir&&d.condicao!=='V'))throw new Error('Alteração de cheque ainda não integrada.');
 if(p.pago!=='S'||p.classificacao!=='direto')throw new Error('Pagamento fora do fluxo direto à vista.');
 const bloqueio=await c.query(`SELECT EXISTS(SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id::text=($1::bigint)::text UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=$1::bigint) AS bloqueado`,[id]);
 if(bloqueio.rows[0].bloqueado)throw new Error('Pagamento histórico ou vinculado: alteração bloqueada até integração completa.');
 const resultado=excluir?await c.query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 RETURNING *',[id]):await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_pgto=$3,observacao=$4 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao]);
 return resultado.rows[0];
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  const pagamento=await operacao(c);
  await c.query(testeReversao?'ROLLBACK':'COMMIT');
  return {testeReversao,pagamento};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserir(payload,opcoes={}){
 return transacao(c=>inserirNaTransacao(c,payload),opcoes);
}
async function alterar(codigo,payload,{excluir=false,testeReversao=false}={}){
 return transacao(c=>alterarNaTransacao(c,codigo,payload,{excluir}),{testeReversao});
}
async function testarCiclo(numeroPedido){
 const assert=require('node:assert/strict');
 const payload={numero_pedido:numeroPedido,valor:10,condicao:'V',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PG_V2'};
 const resultado=await transacao(async c=>{
  // Limita o tempo de espera por locks para não interromper a operação.
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const historico=await c.query(`SELECT p.codigo,p.numero_pedido FROM erp_operacional.pagamentos_v2 p JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" h ON h."CODIGO"=p.codigo WHERE p.condicao='V' AND p.pago='S' AND p.classificacao='direto' AND p.numero_pedido IS NOT NULL AND p.numero_pedido<>0 AND p.codigo>0 LIMIT 1`);
  assert.equal(historico.rowCount,1);
  await assert.rejects(()=>alterarNaTransacao(c,historico.rows[0].codigo,{...payload,numero_pedido:historico.rows[0].numero_pedido},{excluir:true}),/Pagamento histórico ou vinculado/);
  const novo=await inserirNaTransacao(c,payload);
  assert.equal(Number(novo.valor),10);
  assert.equal(novo.pago,'S');
  const editado=await alterarNaTransacao(c,novo.codigo,{...payload,valor:12.35,observacao:'TESTE_EDITADO'});
  assert.equal(Number(editado.valor),12.35);
  assert.equal(editado.observacao,'TESTE_EDITADO');
  assert.equal(editado.codigo,novo.codigo);
  assert.equal(editado.cliente_id,novo.cliente_id);
  const excluido=await alterarNaTransacao(c,novo.codigo,payload,{excluir:true});
  assert.equal(excluido.codigo,novo.codigo);
  assert.equal((await c.query('SELECT 1 FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[novo.codigo])).rowCount,0);
  const cheque=await inserirNaTransacao(c,{...payload,condicao:'C',dataVencimento:payload.dataPgto,titularCheque:'TESTE',numeroCheque:'TESTE'});
  assert.equal(cheque.pago,'N');
  assert.ok(cheque.codigo>novo.codigo,'Código excluído reutilizado');
  await assert.rejects(()=>alterarNaTransacao(c,cheque.codigo,payload,{excluir:true}),/Alteração de cheque/);
  // Este cheque fica dentro da transação para comprovar que o ROLLBACK remove uma inserção real.
  return {codigo:cheque.codigo,codigoExcluido:novo.codigo,inclusao:true,edicao:true,exclusao:true,chequeProtegido:true,historicoProtegido:true};
 },{testeReversao:true});
 const ausente=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[resultado.pagamento.codigo]);
 assert.equal(Number(ausente.rows[0].quantidade),0);
 const proximo=await inserir(payload,{testeReversao:true});
 assert.ok(proximo.pagamento.codigo>resultado.pagamento.codigo,'Código revertido reutilizado');
 const ausentes=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=ANY($1::integer[])',[[resultado.pagamento.codigoExcluido,resultado.pagamento.codigo,proximo.pagamento.codigo]]);
 assert.equal(Number(ausentes.rows[0].quantidade),0);
 return {...resultado.pagamento,codigoAposRollback:proximo.pagamento.codigo,reversao:true,sequenciaSemReuso:true};
}
module.exports={inserir,alterar,testarCiclo,prepararSequencia};
 THEN origem_id::bigint END) FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO')) AS limite`)).rows[0].limite);
   if(!Number.isSafeInteger(limite)||limite>=2147483647)throw new Error('Limite de códigos de pagamentos inválido ou esgotado.');
   await c.query('CREATE SEQUENCE erp_operacional.pagamentos_v2_codigo_seq AS integer START WITH '+(limite+1)+' NO CYCLE');
  }
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserirNaTransacao(c,payload){
 const d=validar(payload);
 const pedido=await c.query("SELECT favorecido FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1 AND trim(coalesce(situacao,''))<>'C' FOR UPDATE",[d.numero]);
 if(pedido.rowCount!==1)throw new Error('Pedido inexistente ou cancelado.');
 await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const codigo=(await c.query('SELECT COALESCE(max(codigo),0)+1 AS codigo FROM erp_operacional.pagamentos_v2')).rows[0].codigo;
 const resultado=await c.query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[codigo,d.numero,pedido.rows[0].favorecido,d.condicao,d.condicao==='C'?d.data:null,d.condicao==='C'?'N':'S',d.condicao==='V'?d.data:null,d.valor,d.titular,d.observacao,d.cheque,'direto']);
 return resultado.rows[0];
}
async function alterarNaTransacao(c,codigo,payload,{excluir=false}={}){
 const id=Number(codigo),numero=Number(payload.numero_pedido);
 if(!Number.isInteger(id)||id<=0||!Number.isInteger(numero)||numero===0)throw new Error('Identificação inválida.');
 const d=excluir?null:validar(payload);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const anterior=await c.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 AND numero_pedido=$2 FOR UPDATE',[id,numero]);
 if(anterior.rowCount!==1)throw new Error('Pagamento não encontrado no pedido.');
 // Por enquanto somente registros novos, sem dependências históricas ou cheques.
 const p=anterior.rows[0];
 if(p.condicao!=='V'||(!excluir&&d.condicao!=='V'))throw new Error('Alteração de cheque ainda não integrada.');
 if(p.pago!=='S'||p.classificacao!=='direto')throw new Error('Pagamento fora do fluxo direto à vista.');
 const bloqueio=await c.query(`SELECT EXISTS(SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id::text=($1::bigint)::text UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=$1::bigint) AS bloqueado`,[id]);
 if(bloqueio.rows[0].bloqueado)throw new Error('Pagamento histórico ou vinculado: alteração bloqueada até integração completa.');
 const resultado=excluir?await c.query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 RETURNING *',[id]):await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_pgto=$3,observacao=$4 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao]);
 return resultado.rows[0];
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  const pagamento=await operacao(c);
  await c.query(testeReversao?'ROLLBACK':'COMMIT');
  return {testeReversao,pagamento};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserir(payload,opcoes={}){
 return transacao(c=>inserirNaTransacao(c,payload),opcoes);
}
async function alterar(codigo,payload,{excluir=false,testeReversao=false}={}){
 return transacao(c=>alterarNaTransacao(c,codigo,payload,{excluir}),{testeReversao});
}
async function testarCiclo(numeroPedido){
 const assert=require('node:assert/strict');
 const payload={numero_pedido:numeroPedido,valor:10,condicao:'V',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PG_V2'};
 const resultado=await transacao(async c=>{
  // Limita o tempo de espera por locks para não interromper a operação.
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const historico=await c.query(`SELECT p.codigo,p.numero_pedido FROM erp_operacional.pagamentos_v2 p JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" h ON h."CODIGO"=p.codigo WHERE p.condicao='V' AND p.pago='S' AND p.classificacao='direto' AND p.numero_pedido IS NOT NULL AND p.numero_pedido<>0 AND p.codigo>0 LIMIT 1`);
  assert.equal(historico.rowCount,1);
  await assert.rejects(()=>alterarNaTransacao(c,historico.rows[0].codigo,{...payload,numero_pedido:historico.rows[0].numero_pedido},{excluir:true}),/Pagamento histórico ou vinculado/);
  const novo=await inserirNaTransacao(c,payload);
  assert.equal(Number(novo.valor),10);
  assert.equal(novo.pago,'S');
  const editado=await alterarNaTransacao(c,novo.codigo,{...payload,valor:12.35,observacao:'TESTE_EDITADO'});
  assert.equal(Number(editado.valor),12.35);
  assert.equal(editado.observacao,'TESTE_EDITADO');
  assert.equal(editado.codigo,novo.codigo);
  assert.equal(editado.cliente_id,novo.cliente_id);
  const excluido=await alterarNaTransacao(c,novo.codigo,payload,{excluir:true});
  assert.equal(excluido.codigo,novo.codigo);
  assert.equal((await c.query('SELECT 1 FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[novo.codigo])).rowCount,0);
  const cheque=await inserirNaTransacao(c,{...payload,condicao:'C',dataVencimento:payload.dataPgto,titularCheque:'TESTE',numeroCheque:'TESTE'});
  assert.equal(cheque.pago,'N');
  await assert.rejects(()=>alterarNaTransacao(c,cheque.codigo,payload,{excluir:true}),/Alteração de cheque/);
  // Este cheque fica dentro da transação para comprovar que o ROLLBACK remove uma inserção real.
  return {codigo:cheque.codigo,inclusao:true,edicao:true,exclusao:true,chequeProtegido:true,historicoProtegido:true};
 },{testeReversao:true});
 const ausente=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[resultado.pagamento.codigo]);
 assert.equal(Number(ausente.rows[0].quantidade),0);
 return {...resultado.pagamento,reversao:true};
}
module.exports={inserir,alterar,testarCiclo};
 THEN origem_id::bigint END) FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO')) AS limite`)).rows[0].limite);
 if(!Number.isSafeInteger(codigo)||codigo<=limite)throw new Error('Sequência de pagamentos atrás dos códigos existentes; revisão necessária.');
 const resultado=await c.query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[codigo,d.numero,pedido.rows[0].favorecido,d.condicao,d.condicao==='C'?d.data:null,d.condicao==='C'?'N':'S',d.condicao==='V'?d.data:null,d.valor,d.titular,d.observacao,d.cheque,'direto']);
 return resultado.rows[0];
}
async function alterarNaTransacao(c,codigo,payload,{excluir=false}={}){
 const id=Number(codigo),numero=Number(payload.numero_pedido);
 if(!Number.isInteger(id)||id<=0||!Number.isInteger(numero)||numero===0)throw new Error('Identificação inválida.');
 const d=excluir?null:validar(payload);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const anterior=await c.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 AND numero_pedido=$2 FOR UPDATE',[id,numero]);
 if(anterior.rowCount!==1)throw new Error('Pagamento não encontrado no pedido.');
 // Por enquanto somente registros novos, sem dependências históricas ou cheques.
 const p=anterior.rows[0];
 if(p.condicao!=='V'||(!excluir&&d.condicao!=='V'))throw new Error('Alteração de cheque ainda não integrada.');
 if(p.pago!=='S'||p.classificacao!=='direto')throw new Error('Pagamento fora do fluxo direto à vista.');
 const bloqueio=await c.query(`SELECT EXISTS(SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id::text=($1::bigint)::text UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=$1::bigint) AS bloqueado`,[id]);
 if(bloqueio.rows[0].bloqueado)throw new Error('Pagamento histórico ou vinculado: alteração bloqueada até integração completa.');
 const resultado=excluir?await c.query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 RETURNING *',[id]):await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_pgto=$3,observacao=$4 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao]);
 return resultado.rows[0];
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  const pagamento=await operacao(c);
  await c.query(testeReversao?'ROLLBACK':'COMMIT');
  return {testeReversao,pagamento};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserir(payload,opcoes={}){
 return transacao(c=>inserirNaTransacao(c,payload),opcoes);
}
async function alterar(codigo,payload,{excluir=false,testeReversao=false}={}){
 return transacao(c=>alterarNaTransacao(c,codigo,payload,{excluir}),{testeReversao});
}
async function testarCiclo(numeroPedido){
 const assert=require('node:assert/strict');
 const payload={numero_pedido:numeroPedido,valor:10,condicao:'V',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PG_V2'};
 const resultado=await transacao(async c=>{
  // Limita o tempo de espera por locks para não interromper a operação.
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const historico=await c.query(`SELECT p.codigo,p.numero_pedido FROM erp_operacional.pagamentos_v2 p JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" h ON h."CODIGO"=p.codigo WHERE p.condicao='V' AND p.pago='S' AND p.classificacao='direto' AND p.numero_pedido IS NOT NULL AND p.numero_pedido<>0 AND p.codigo>0 LIMIT 1`);
  assert.equal(historico.rowCount,1);
  await assert.rejects(()=>alterarNaTransacao(c,historico.rows[0].codigo,{...payload,numero_pedido:historico.rows[0].numero_pedido},{excluir:true}),/Pagamento histórico ou vinculado/);
  const novo=await inserirNaTransacao(c,payload);
  assert.equal(Number(novo.valor),10);
  assert.equal(novo.pago,'S');
  const editado=await alterarNaTransacao(c,novo.codigo,{...payload,valor:12.35,observacao:'TESTE_EDITADO'});
  assert.equal(Number(editado.valor),12.35);
  assert.equal(editado.observacao,'TESTE_EDITADO');
  assert.equal(editado.codigo,novo.codigo);
  assert.equal(editado.cliente_id,novo.cliente_id);
  const excluido=await alterarNaTransacao(c,novo.codigo,payload,{excluir:true});
  assert.equal(excluido.codigo,novo.codigo);
  assert.equal((await c.query('SELECT 1 FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[novo.codigo])).rowCount,0);
  const cheque=await inserirNaTransacao(c,{...payload,condicao:'C',dataVencimento:payload.dataPgto,titularCheque:'TESTE',numeroCheque:'TESTE'});
  assert.equal(cheque.pago,'N');
  await assert.rejects(()=>alterarNaTransacao(c,cheque.codigo,payload,{excluir:true}),/Alteração de cheque/);
  // Este cheque fica dentro da transação para comprovar que o ROLLBACK remove uma inserção real.
  return {codigo:cheque.codigo,inclusao:true,edicao:true,exclusao:true,chequeProtegido:true,historicoProtegido:true};
 },{testeReversao:true});
 const ausente=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[resultado.pagamento.codigo]);
 assert.equal(Number(ausente.rows[0].quantidade),0);
 return {...resultado.pagamento,reversao:true};
}
module.exports={inserir,alterar,testarCiclo};
 THEN origem_id::bigint END) FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO')) AS limite`)).rows[0].limite);
   if(!Number.isSafeInteger(limite)||limite>=2147483647)throw new Error('Limite de códigos de pagamentos inválido ou esgotado.');
   await c.query('CREATE SEQUENCE erp_operacional.pagamentos_v2_codigo_seq AS integer START WITH '+(limite+1)+' NO CYCLE');
  }
  await c.query('COMMIT');
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserirNaTransacao(c,payload){
 const d=validar(payload);
 const pedido=await c.query("SELECT favorecido FROM erp_operacional.pedidos_v2 WHERE numero_pedido=$1 AND trim(coalesce(situacao,''))<>'C' FOR UPDATE",[d.numero]);
 if(pedido.rowCount!==1)throw new Error('Pedido inexistente ou cancelado.');
 await c.query('LOCK TABLE erp_operacional.pagamentos_v2 IN SHARE ROW EXCLUSIVE MODE');
 const codigo=(await c.query('SELECT COALESCE(max(codigo),0)+1 AS codigo FROM erp_operacional.pagamentos_v2')).rows[0].codigo;
 const resultado=await c.query('INSERT INTO erp_operacional.pagamentos_v2(codigo,numero_pedido,cliente_id,condicao,data_vencimento,pago,data_pgto,valor,titular_cheque,observacao,numero_cheque,classificacao) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *',[codigo,d.numero,pedido.rows[0].favorecido,d.condicao,d.condicao==='C'?d.data:null,d.condicao==='C'?'N':'S',d.condicao==='V'?d.data:null,d.valor,d.titular,d.observacao,d.cheque,'direto']);
 return resultado.rows[0];
}
async function alterarNaTransacao(c,codigo,payload,{excluir=false}={}){
 const id=Number(codigo),numero=Number(payload.numero_pedido);
 if(!Number.isInteger(id)||id<=0||!Number.isInteger(numero)||numero===0)throw new Error('Identificação inválida.');
 const d=excluir?null:validar(payload);
 await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
 const anterior=await c.query('SELECT * FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 AND numero_pedido=$2 FOR UPDATE',[id,numero]);
 if(anterior.rowCount!==1)throw new Error('Pagamento não encontrado no pedido.');
 // Por enquanto somente registros novos, sem dependências históricas ou cheques.
 const p=anterior.rows[0];
 if(p.condicao!=='V'||(!excluir&&d.condicao!=='V'))throw new Error('Alteração de cheque ainda não integrada.');
 if(p.pago!=='S'||p.classificacao!=='direto')throw new Error('Pagamento fora do fluxo direto à vista.');
 const bloqueio=await c.query(`SELECT EXISTS(SELECT 1 FROM public.prestacao_pagamentos WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.prestacao_pagamento_origens WHERE origem_pagamento_codigo=$1 UNION ALL SELECT 1 FROM public.cliente_credito_lancamentos WHERE origem_tipo='GEORGE_VENDAS_PGTO' AND origem_id::text=($1::bigint)::text UNION ALL SELECT 1 FROM fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" WHERE "CODIGO"=$1::bigint) AS bloqueado`,[id]);
 if(bloqueio.rows[0].bloqueado)throw new Error('Pagamento histórico ou vinculado: alteração bloqueada até integração completa.');
 const resultado=excluir?await c.query('DELETE FROM erp_operacional.pagamentos_v2 WHERE codigo=$1 RETURNING *',[id]):await c.query('UPDATE erp_operacional.pagamentos_v2 SET valor=$2,data_pgto=$3,observacao=$4 WHERE codigo=$1 RETURNING *',[id,d.valor,d.data,d.observacao]);
 return resultado.rows[0];
}
async function transacao(operacao,{testeReversao=false}={}){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  await c.query("SET LOCAL lock_timeout = '5s'");
  await c.query('SELECT pg_advisory_xact_lock(78219406)');
  const pagamento=await operacao(c);
  await c.query(testeReversao?'ROLLBACK':'COMMIT');
  return {testeReversao,pagamento};
 }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
}
async function inserir(payload,opcoes={}){
 return transacao(c=>inserirNaTransacao(c,payload),opcoes);
}
async function alterar(codigo,payload,{excluir=false,testeReversao=false}={}){
 return transacao(c=>alterarNaTransacao(c,codigo,payload,{excluir}),{testeReversao});
}
async function testarCiclo(numeroPedido){
 const assert=require('node:assert/strict');
 const payload={numero_pedido:numeroPedido,valor:10,condicao:'V',dataPgto:'2026-12-25',observacao:'TESTE_REVERSAO_PG_V2'};
 const resultado=await transacao(async c=>{
  // Limita o tempo de espera por locks para não interromper a operação.
  await c.query('LOCK TABLE public.prestacao_pagamentos,public.prestacao_pagamento_origens,public.cliente_credito_lancamentos IN SHARE ROW EXCLUSIVE MODE');
  const historico=await c.query(`SELECT p.codigo,p.numero_pedido FROM erp_operacional.pagamentos_v2 p JOIN fbw_9d6c6c740c584d28."GEORGE_VENDAS_PGTO" h ON h."CODIGO"=p.codigo WHERE p.condicao='V' AND p.pago='S' AND p.classificacao='direto' AND p.numero_pedido IS NOT NULL AND p.numero_pedido<>0 AND p.codigo>0 LIMIT 1`);
  assert.equal(historico.rowCount,1);
  await assert.rejects(()=>alterarNaTransacao(c,historico.rows[0].codigo,{...payload,numero_pedido:historico.rows[0].numero_pedido},{excluir:true}),/Pagamento histórico ou vinculado/);
  const novo=await inserirNaTransacao(c,payload);
  assert.equal(Number(novo.valor),10);
  assert.equal(novo.pago,'S');
  const editado=await alterarNaTransacao(c,novo.codigo,{...payload,valor:12.35,observacao:'TESTE_EDITADO'});
  assert.equal(Number(editado.valor),12.35);
  assert.equal(editado.observacao,'TESTE_EDITADO');
  assert.equal(editado.codigo,novo.codigo);
  assert.equal(editado.cliente_id,novo.cliente_id);
  const excluido=await alterarNaTransacao(c,novo.codigo,payload,{excluir:true});
  assert.equal(excluido.codigo,novo.codigo);
  assert.equal((await c.query('SELECT 1 FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[novo.codigo])).rowCount,0);
  const cheque=await inserirNaTransacao(c,{...payload,condicao:'C',dataVencimento:payload.dataPgto,titularCheque:'TESTE',numeroCheque:'TESTE'});
  assert.equal(cheque.pago,'N');
  await assert.rejects(()=>alterarNaTransacao(c,cheque.codigo,payload,{excluir:true}),/Alteração de cheque/);
  // Este cheque fica dentro da transação para comprovar que o ROLLBACK remove uma inserção real.
  return {codigo:cheque.codigo,inclusao:true,edicao:true,exclusao:true,chequeProtegido:true,historicoProtegido:true};
 },{testeReversao:true});
 const ausente=await pool.query('SELECT count(*) AS quantidade FROM erp_operacional.pagamentos_v2 WHERE codigo=$1',[resultado.pagamento.codigo]);
 assert.equal(Number(ausente.rows[0].quantidade),0);
 return {...resultado.pagamento,reversao:true};
}
module.exports={inserir,alterar,testarCiclo};
