'use strict';
const V=require('./avn-treinos-validacao');
const MAX_WEB_ITENS=5000;
const inteiro=(value,min,max,label)=>{
 if(!Number.isInteger(value)||value<min||value>max)throw V.erro(label+' inválido.');
 return value;
};
const texto=(value,max,label)=>{
 if(typeof value!=='string'||value.length>max)throw V.erro(label+' inválido.');
 return value;
};

// Um exercício repetido em outra volta é outra ocorrência, com posição própria.
// O snapshot mantém a programação original mesmo se o plano for alterado depois.
function validarSnapshot(body,web=false){
 const source=body.snapshot_exercicios;
 const limit=web?MAX_WEB_ITENS:50;
 if(!Array.isArray(source)||source.length>limit||source.some(id=>!V.id(id)))
  throw V.erro('Exercícios inválidos. Máximo de '+limit+' ocorrências por execução.');
 const ids=source.map(Number);
 if(body.snapshot_itens==null)return {ids,itens:null};
 if(!Array.isArray(body.snapshot_itens)||body.snapshot_itens.length!==ids.length)
  throw V.erro('A programação deve corresponder aos exercícios da execução.');
 const itens=body.snapshot_itens.map((item,index)=>{
  if(!item||typeof item!=='object'||Array.isArray(item)||!V.id(item.exercicio_id)||Number(item.exercicio_id)!==ids[index])
   throw V.erro('Exercício incompatível com a posição da programação.');
  const unidade=item.carga_unidade??'kg';
  if(!['kg','placas'].includes(unidade))throw V.erro('Unidade de carga inválida.');
  if(unidade==='placas'&&item.carga_kg!=null)throw V.erro('Informe placas sem kg.');
  if(unidade==='kg'&&item.carga_placas!=null)throw V.erro('Informe kg sem placas.');
  const out={
   exercicio_id:ids[index],
   exercicio_nome:texto(item.exercicio_nome,300,'Nome do exercício'),
   series:inteiro(item.series,1,30,'Séries'),
   repeticoes:texto(item.repeticoes,80,'Repetições'),
   descanso_seg:inteiro(item.descanso_seg,0,3600,'Descanso'),
   carga_unidade:unidade,
   carga_kg:unidade==='kg'?V.carga(item.carga_kg):null,
   carga_placas:unidade==='placas'&&item.carga_placas!=null?inteiro(item.carga_placas,0,200,'Placas'):null
  };
  for(const key of ['imagem_url','midia_url','video_url']){
   if(item[key]!=null)out[key]=V.midiaUrl(item[key]);
  }
  if(item.midia_tipo!=null){
   if(!['imagem','gif','video'].includes(item.midia_tipo))throw V.erro('Tipo de mídia inválido.');
   out.midia_tipo=item.midia_tipo;
  }
  if(Object.keys(item).some(key=>key.startsWith('circuito_'))){
   Object.assign(out,{
    circuito_nome:texto(item.circuito_nome,160,'Nome do circuito'),
    circuito_bloco:inteiro(item.circuito_bloco,0,49,'Bloco do circuito'),
    circuito_volta:inteiro(item.circuito_volta,1,999,'Volta'),
    circuito_voltas:inteiro(item.circuito_voltas,1,999,'Voltas'),
    circuito_exercicios:inteiro(item.circuito_exercicios,1,40,'Exercícios do circuito'),
    circuito_posicao:inteiro(item.circuito_posicao,0,39,'Posição no circuito'),
    circuito_tempo_seg:inteiro(item.circuito_tempo_seg,1,999,'Tempo do exercício'),
    circuito_descanso_tipo:item.circuito_descanso_tipo
   });
   if(out.circuito_volta>out.circuito_voltas||out.circuito_posicao>=out.circuito_exercicios||out.series!==1||
      !['exercicios','voltas','circuitos'].includes(out.circuito_descanso_tipo))
    throw V.erro('Programação do circuito inválida.');
  }
  return out;
 });
 return {ids,itens};
}

module.exports={MAX_WEB_ITENS,validarSnapshot};
