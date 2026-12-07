'use strict';
// Referências de composição genéricas, revisadas manualmente, por 100 g comestíveis.
// Não são medições da marca ou do alimento individual do usuário.
const referencias=[{
 codigo:'vitamina_b7_ug',unidade:'µg',valor:3.1,
 titulo:'AFCD Release 3 — F002591 (reprodução dos dados FSANZ)',
 url:'https://www.weightloss.com.au/food-nutrition-tables/food/chicken-breast-lean-flesh-casseroled-no-added-fat-f002591/',
 descricao:'Biotina: 3,1 µg/100 g, estimativa de referência para peito de frango sem pele cozido em água, escorrido e sem gordura adicionada (AFCD F002591).',
 corresponde(food){
  if(String(food.marca||'').trim())return false;
  const limpar=x=>String(x||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const nome=limpar(food.nome),preparo=limpar(food.preparo);
  // Só peito genérico; não extrapolar para produtos processados ou outro preparo.
  if(!/^(?:peito (?:de )?frango|frango peito)(?: |$)/.test(nome))return false;
  const texto=(nome+' '+preparo).trim();
  if(!/\bcozid[oa]\b/.test(texto))return false;
  const resto=texto.replace(/\b(?:peito|frango|de|cozido|cozida|em|agua|sem|pele|osso|ossos|gordura|adicionada|adicao|desfiado|desfiada|escorrido|escorrida)\b/g,'').trim();
  if(resto)return false;
  // Pele e gordura não qualificadas podem indicar um alimento diferente.
  if(/\bpele\b/.test(texto)&&!/\bsem pele\b/.test(texto))return false;
  if(/\bgordura\b/.test(texto)&&!/\bsem (?:adicao de )?gordura(?: adicionada)?\b/.test(texto))return false;
  return true;
 }
}];
function aplicarReferencias(result,food,catalogue){
 const usadas=[];
 for(const r of referencias){
  const n=catalogue.find(x=>x.codigo===r.codigo);
  if(!n||!['µg','μg','ug','mcg'].includes(n.unidade)||result.micros[r.codigo]!==null||!r.corresponde(food))continue;
  result.micros[r.codigo]=r.valor;
  usadas.push({codigo:r.codigo,valor:r.valor,unidade:n.unidade,titulo:r.titulo,url:r.url,descricao:r.descricao});
 }
 if(usadas.length){
  result.referencias_micronutrientes=usadas;
  result.fontes=[...new Map([...usadas.map(({titulo,url})=>({titulo,url})),...result.fontes].map(f=>[f.url,f])).values()];
  result.observacoes=(usadas.map(r=>r.descricao).join(' ')+' '+result.observacoes).slice(0,1500);
 }
 return result;
}
module.exports={aplicarReferencias};
