'use strict';

const {totais}=require('./avn-dieta-porcoes.service');
const {compute}=require('../../../public/js/avn-dieta-micros-referencias');

function medir(itens,micros){
 const parciais=new Map(itens.map(i=>[i.alimento_id,new Set(i.incompletos)]));
 const diagnostico={missingFor:(id,k)=>parciais.get(id)?.has(k)?[k]:[]};
 return micros.filter(m=>m.meta>0||m.limite&&m.meta===0).map(m=>{
  const {amount,miss}=compute(itens,m.codigo,diagnostico);
  return {...m,valor:amount,parcial:miss>0};
 });
}

// A média não compensa uma carência com o excesso de outro nutriente.
// Tetos e valores parciais não entram no denominador.
function cobertura(medidas){
 const metas=medidas.filter(m=>!m.limite&&!m.parcial);
 if(!metas.length)return null;
 return 100*metas.reduce((s,m)=>s+Math.min(1,m.valor/m.meta),0)/metas.length;
}
function escore(itens,micros){
 return itens.length?cobertura(medir(itens,micros)):null;
}

function faixa(item){
 const kcal=item.composicao_100g.kcal;
 // Usa a medida caseira quando existir. Sem medida, reduz o peso de porções
 // mais densas em energia. Uma troca não deve sugerir uma receita inteira.
 const porcao=item.porcao_g>0?item.porcao_g:Math.min(120,15000/kcal);
 const max=Math.max(1,Math.floor(Math.min(300,2*porcao,40000/kcal)));
 return [Math.min(max,Math.max(1,Math.ceil(porcao/5))),max];
}

function coordenadas(item,regras,exigirCompletas){
 const c=item.composicao_100g,vetor=[];
 for(const r of regras){
  const v=r.macro?c[r.codigo]:c.micros?.[r.codigo];
  const ausente=v==null||v===''||!Number.isFinite(Number(v))||Number(v)<0;
  if(exigirCompletas&&(ausente||(!r.macro&&item.incompletos?.includes(r.codigo))))return null;
  // Em um teto parcial, retirar um item sem dado não libera nenhuma margem.
  vetor.push(ausente?0:Number(v)/100);
 }
 return vetor;
}

function movimentos(itens,regras){
 const opcoes=[],refeicoes=new Set();
 const n=itens.filter(i=>i.tipo!=='suplemento').length;
 for(const [pos,i] of itens.entries()){
  if(i.tipo==='suplemento')continue;
  const v=coordenadas(i,regras,false);
  const g=i.quantidade_g;
  const pesos=new Set([g]);
  if(n<30){
   // Tenta adicionar sem retirar nada ou compensar parte de uma porção.
   if(!refeicoes.has(i.refeicao))pesos.add(0);
   refeicoes.add(i.refeicao);
   for(const f of [.1,.25,.5])if(Math.round(g*f)>0)pesos.add(Math.round(g*f));
  }
  for(const retirar of pesos){
   opcoes.push({pos,refeicao:i.refeicao,retirar,base:regras.map((r,j)=>r.valor-v[j]*retirar)});
  }
 }
 return opcoes;
}

// Para cada troca, as quantidades são lineares no peso do novo alimento.
// A interseção das faixas viáveis dispensa testar grama por grama.
function melhorPeso(regras,base,v,min,max){
 let numerador=0,denominador=0;
 for(let j=0;j<regras.length;j++){
  const r=regras[j],teor=v[j],atual=base[j];
  if(!teor){
   if(atual<r.min-1e-10||atual>r.max+1e-10)return null;
   continue;
  }
  min=Math.max(min,Math.ceil((r.min-atual)/teor-1e-8));
  max=Math.min(max,Math.floor((r.max-atual)/teor+1e-8));
  if(min>max)return null;
  if(r.macro){
   const fator=(r.codigo==='kcal'?4:1)*teor/(r.meta*r.meta);
   numerador+=(r.meta-atual)*fator;
   denominador+=teor*fator;
  }
 }
 // Só usa a margem dos macros para completar uma meta alcançável. Se nenhuma
 // alcançar 100%, compara o ganho com a porção que melhor preserva os macros.
 for(let j=0;j<regras.length;j++){
  const r=regras[j];
  if(r.macro||r.limite||r.valor>=r.meta||!v[j])continue;
  const fechar=Math.ceil((r.meta-base[j])/v[j]-1e-8);
  if(fechar<=max)min=Math.max(min,fechar);
 }
 const ideal=denominador?Math.round(numerador/denominador):min;
 return Math.min(max,Math.max(min,ideal));
}

function beneficio(regras,base,v,g){
 let ganho=0,resolvidas=0,desvio=0;
 const energia=regras[0].codigo==='kcal'?regras[0]:null;
 const fator=energia&&energia.valor>=energia.meta*.97?
  Math.max(1,(base[0]+v[0]*g)/energia.valor):1;
 let melhora=false;
 for(let j=0;j<regras.length;j++){
  const r=regras[j],novo=base[j]+v[j]*g;
  if(r.macro)desvio+=Math.abs(novo-r.meta)/r.meta;
  else if(!r.limite&&r.valor<r.meta){
   ganho+=(Math.min(novo,r.meta)-r.valor)/r.meta;
   if(novo>r.valor*fator+1e-10)melhora=true;
   if(novo>=r.meta)resolvidas++;
  }
 }
 // Não recomendar uma troca se o ganho se deve apenas a comer mais calorias.
 return melhora?{ganho,resolvidas,desvio}:null;
}

function comparar(a,b){
 return b.resolvidas-a.resolvidas||b.ganho-a.ganho||a.desvio-b.desvio||a.retirar-b.retirar;
}

function ranquear(itens,catalogo,metas,micros,{limite=12}={}){
 const medidas=medir(itens,micros);
 const antes=cobertura(medidas);
 if(!itens.length||antes==null||antes>=100||limite<=0)return [];
 const soma=totais(itens);
 const regras=[];
 for(const [codigo,valor] of Object.entries(soma)){
  const meta=metas[codigo];
  if(!(meta>0))continue;
  if(valor==null)return [];
  // Mantém a faixa de 3% do gerador. Se já estava fora, não aumenta o desvio.
  let margem=Math.max(meta*.03,Math.abs(valor-meta));
  if(codigo==='kcal')margem=Math.min(margem,meta*.1);
  regras.push({macro:true,codigo,meta,valor,min:meta-margem,max:meta+margem});
 }
 for(const m of medidas){
  if(m.limite)regras.push({...m,min:0,max:m.meta});
  else if(!m.parcial)regras.push({...m,min:Math.min(m.meta,m.valor),max:Infinity});
 }
 const opcoes=movimentos(itens,regras);
 const usados=new Set(itens.map(i=>i.refeicao+':'+i.alimento_id));
 const melhores=new Map();
 for(const a of catalogo){
  if(!['alimento','receita'].includes(a.tipo)||!(a.composicao_100g?.kcal>0))continue;
  const v=coordenadas(a,regras,true);
  if(!v||!regras.some((r,j)=>!r.macro&&!r.limite&&r.valor<r.meta&&v[j]>0))continue;
  const [min,max]=faixa(a);
  for(const op of opcoes){
   if(usados.has(op.refeicao+':'+a.alimento_id))continue;
   const g=melhorPeso(regras,op.base,v,min,max);
   if(!g)continue;
   const nota=beneficio(regras,op.base,v,g);
   if(!nota||nota.ganho<1e-8)continue;
   const candidato={...nota,...op,a,g};
   const anterior=melhores.get(a.alimento_id);
   if(!anterior||comparar(candidato,anterior)<0)melhores.set(a.alimento_id,candidato);
  }
 }

 const resultado=[];
 for(const {a,g,pos,retirar,refeicao} of [...melhores.values()].sort(comparar)){
  const origem=itens[pos],novo=itens.slice(),entrada={...a,refeicao,quantidade_g:g};
  const saida=retirar===origem.quantidade_g?origem:null;
  if(saida)novo[pos]=entrada;
  else{
   if(retirar)novo[pos]={...origem,quantidade_g:origem.quantidade_g-retirar};
   novo.splice(pos+1,0,entrada);
  }
  // Recalcula o resultado efetivo com a mesma rotina da análise nutricional.
  const medidasNovas=medir(novo,micros);
  const depois=cobertura(medidasNovas);
  if(!(depois>antes+1e-8))continue;
  if(medidasNovas.some((m,j)=>m.limite?m.valor>m.meta:
   !medidas[j].parcial&&(m.parcial||m.valor+1e-10<Math.min(m.meta,medidas[j].valor))))continue;
  const reducao=!saida&&retirar?{...origem,quantidade_g:retirar}:null;
  resultado.push({itens:novo,entrada,saida,reducao,antes,depois});
  if(resultado.length>=limite)break;
 }
 return resultado;
}

module.exports={ranquear,escore};
