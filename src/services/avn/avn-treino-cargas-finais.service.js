'use strict';

const erro=(message,status=400)=>Object.assign(new Error(message),{status});
const chave=item=>`${item.posicao_exercicio}:${item.numero_serie}`;
const temCarga=item=>item.carga_unidade==='placas'?item.carga_placas!=null:item.carga_kg!=null;
const cargaConfirmada=item=>temCarga(item)||item.carga_registrada_em!=null;

async function carregarExecucao(client,id,usuarioId,bloquear=false){
 const result=await client.query(`SELECT id,status,snapshot_exercicios,snapshot_itens,iniciada_em
  FROM public.avn_treino_execucoes WHERE id=$1 AND usuario_id=$2${bloquear?' FOR UPDATE':''}`,[id,usuarioId]);
 if(!result.rowCount)throw erro('Execução não encontrada.',404);
 const execucao=result.rows[0];
 if(execucao.status!=='finalizada')throw erro('Aguarde a confirmação do registro do treino antes de salvar as cargas.',409);
 return execucao;
}

async function carregarConcluidas(client,id,execucao){
 const result=await client.query(`SELECT e.id,e.posicao_exercicio,e.numero_serie,e.exercicio_id,
  e.carga_unidade,e.carga_kg,e.carga_placas,e.carga_registrada_em FROM public.avn_treino_execucao_eventos e
  WHERE e.execucao_id=$1 AND e.tipo='SERIE_CONCLUIDA'
   AND NOT EXISTS (SELECT 1 FROM public.avn_treino_execucao_eventos p
    WHERE p.execucao_id=e.execucao_id AND p.posicao_exercicio=e.posicao_exercicio AND p.tipo='EXERCICIO_PULADO')
  ORDER BY e.posicao_exercicio,e.numero_serie`,[id]);
 const snapshot=Array.isArray(execucao.snapshot_itens)?execucao.snapshot_itens:[];
 return result.rows.filter(evento=>{
  const item=snapshot[Number(evento.posicao_exercicio)-1];
  return item?.circuito_tempo_seg>0&&Number(item.exercicio_id)===Number(evento.exercicio_id)&&
   Number(execucao.snapshot_exercicios?.[Number(evento.posicao_exercicio)-1])===Number(evento.exercicio_id);
 });
}

async function consultarCargasFinais(client,id,usuarioId){
 const execucao=await carregarExecucao(client,id,usuarioId);
 const concluidas=await carregarConcluidas(client,id,execucao);
 const ids=[...new Set(concluidas.filter(item=>!cargaConfirmada(item)).map(item=>Number(item.exercicio_id)))];
 let anteriores=[];
 if(ids.length){
  const result=await client.query(`WITH cargas AS (
   SELECT e.exercicio_id,COALESCE(e.carga_unidade,'kg') AS carga_unidade,e.carga_kg,e.carga_placas,
    e.ocorrido_em AS data_carga,1 AS fonte,e.id::text AS registro_id,
    (x.snapshot_itens->(e.posicao_exercicio-1)->>'circuito_volta')::integer AS volta,e.carga_registrada_em
   FROM public.avn_treino_execucao_eventos e
   JOIN public.avn_treino_execucoes x ON x.id=e.execucao_id
   WHERE x.usuario_id=$1 AND x.id<>$2 AND e.tipo='SERIE_CONCLUIDA'
    AND e.ocorrido_em<$3 AND e.exercicio_id=ANY($4::bigint[])
   UNION ALL
   SELECT i.exercicio_id,COALESCE(i.carga_unidade,'kg'),i.carga_kg,i.carga_placas,
    s.realizado_em,0,i.id::text,NULL::integer,NULL::timestamptz
   FROM public.avn_treino_sessao_itens i JOIN public.avn_treino_sessoes s ON s.id=i.sessao_id
   WHERE s.usuario_id=$1 AND s.realizado_em<$3 AND i.series_realizadas>0 AND i.exercicio_id=ANY($4::bigint[])
  ), cargas_validas AS (
   SELECT *,((carga_unidade='kg' AND carga_kg IS NOT NULL)
    OR (carga_unidade='placas' AND carga_placas IS NOT NULL)) AS tem_carga
   FROM cargas WHERE carga_registrada_em IS NOT NULL
    OR (carga_unidade='kg' AND carga_kg IS NOT NULL)
    OR (carga_unidade='placas' AND carga_placas IS NOT NULL)
  ) SELECT DISTINCT ON (exercicio_id,carga_unidade,volta,tem_carga)
   exercicio_id,carga_unidade,carga_kg,carga_placas,data_carga,volta,carga_registrada_em,fonte,registro_id
   FROM cargas_validas
   ORDER BY exercicio_id,carga_unidade,volta,tem_carga,data_carga DESC,fonte DESC,registro_id DESC`,[usuarioId,id,execucao.iniciada_em,ids]);
  anteriores=result.rows;
 }
 const porExercicio=new Map();
 for(const item of anteriores){
  const key=String(item.exercicio_id);
  if(!porExercicio.has(key))porExercicio.set(key,[]);
  porExercicio.get(key).push(item);
 }
 for(const items of porExercicio.values())items.sort((a,b)=>new Date(b.data_carga)-new Date(a.data_carga)||
  Number(b.fonte||0)-Number(a.fonte||0)||String(b.registro_id||'').localeCompare(String(a.registro_id||'')));
 return {ok:true,cargas:concluidas.map(evento=>{
  const snapshot=execucao.snapshot_itens[Number(evento.posicao_exercicio)-1];
  const historico=porExercicio.get(String(evento.exercicio_id))||[];
  const atual=cargaConfirmada(evento);
  // A unidade mais recente governa todas as voltas. Não reinterpretar kg como placas.
  const unidade=atual?(evento.carga_unidade||'kg'):(historico[0]?.carga_unidade||evento.carga_unidade||'kg');
  const compativeis=historico.filter(item=>item.carga_unidade===unidade&&temCarga(item));
  const carga=atual?evento:compativeis.find(item=>Number(item.volta)===Number(snapshot.circuito_volta))||compativeis[0];
  return {posicao_exercicio:Number(evento.posicao_exercicio),numero_serie:Number(evento.numero_serie),
   exercicio_id:Number(evento.exercicio_id),carga_unidade:unidade,
   carga_kg:unidade==='kg'&&carga?.carga_kg!=null?Number(carga.carga_kg):null,
   carga_placas:unidade==='placas'&&carga?.carga_placas!=null?Number(carga.carga_placas):null,
   origem:atual?'atual':carga?'historico':null};
 })};
}

function validarCargas(cargas){
 if(!Array.isArray(cargas)||!cargas.length||cargas.length>5000)throw erro('Informe as cargas dos exercícios concluídos.');
 const vistos=new Set();
 return cargas.map(item=>{
  if(!item||typeof item!=='object'||Array.isArray(item)||
   !Number.isInteger(item.posicao_exercicio)||item.posicao_exercicio<1||item.posicao_exercicio>5000||
   !Number.isInteger(item.numero_serie)||item.numero_serie<1||item.numero_serie>30)throw erro('Posição ou série inválida.');
  if(vistos.has(chave(item)))throw erro('Exercício e volta repetidos no envio.');
  vistos.add(chave(item));
  const unidade=item.carga_unidade??'kg';
  if(!['kg','placas'].includes(unidade))throw erro('Unidade de carga inválida.');
  if(unidade==='kg'&&item.carga_placas!=null||unidade==='placas'&&item.carga_kg!=null)
   throw erro('Informe a carga somente na unidade selecionada.');
  const kg=unidade==='kg'?(item.carga_kg??null):null;
  const placas=unidade==='placas'?(item.carga_placas??null):null;
  if(kg!==null&&(typeof kg!=='number'||!Number.isFinite(kg)||kg<0||kg>2000))throw erro('Carga inválida. Informe de 0 a 2000 kg.');
  if(placas!==null&&(!Number.isInteger(placas)||placas<0||placas>200))throw erro('Quantidade de placas inválida.');
  return {...item,carga_unidade:unidade,carga_kg:kg,carga_placas:placas};
 });
}

async function salvarCargasFinais(pool,id,usuarioId,cargas){
 const items=validarCargas(cargas),client=await pool.connect();
 try{
  await client.query('BEGIN');
  const execucao=await carregarExecucao(client,id,usuarioId,true);
  const concluidas=await carregarConcluidas(client,id,execucao);
  const porChave=new Map(concluidas.map(item=>[chave(item),item]));
  // Validar todo o lote antes de alterar qualquer ocorrência.
  for(const item of items){
   const evento=porChave.get(chave(item));
   if(!evento||item.exercicio_id!=null&&Number(item.exercicio_id)!==Number(evento.exercicio_id))
    throw erro('A carga deve pertencer a um exercício de circuito concluído neste treino.',409);
  }
  for(const item of items){
   const evento=porChave.get(chave(item));
   const updated=await client.query(`UPDATE public.avn_treino_execucao_eventos
    SET carga_unidade=$3,carga_kg=$4,carga_placas=$5,carga_registrada_em=NOW()
    WHERE id=$1 AND execucao_id=$2 AND tipo='SERIE_CONCLUIDA' RETURNING id`,
   [evento.id,id,item.carga_unidade,item.carga_kg,item.carga_placas]);
   if(updated.rowCount!==1)throw erro('O registro do exercício mudou. Reabra as cargas e tente novamente.',409);
  }
  await client.query('COMMIT');
  return {ok:true,atualizados:items.length};
 }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}

module.exports={consultarCargasFinais,salvarCargasFinais};
