'use strict';

// Erros relativos colocam kcal, gramas, mg e µg na mesma escala.
const pesos={kcal:4,proteinas_g:1.5,carboidratos_g:1.2,gorduras_g:1.2,fibras_g:0.8};
const conhecido=v=>v!=null&&v!==''&&Number.isFinite(Number(v));

function totais(itens){
 const soma={};
 for(const chave of Object.keys(pesos)){
  soma[chave]=0;
  for(const item of itens){
   const valor=item.composicao_100g[chave];
   if(!conhecido(valor)){
    soma[chave]=null;
    break;
   }
   soma[chave]+=Number(valor)*item.quantidade_g/100;
  }
 }
 return soma;
}

function otimizarPorcoes(itens,metas,alternativas=[],micros=[]){
 const soma=totais(itens);
 const macros=Object.keys(pesos).filter(k=>metas[k]>0&&soma[k]!=null);
 const alvos=micros.filter(m=>m.meta>0||m.limite&&m.meta===0);
 const completo=(item,m)=>conhecido(item.composicao_100g.micros?.[m.codigo])&&!item.incompletos?.includes(m.codigo);

 // Pré-calcula as frações da meta por grama. Para cobertura, só damos crédito
 // ao que está completo. Para tetos, até um subtotal pode indicar excesso.
 function preparar(item){
  const fixo=item.tipo==='suplemento';
  const q=fixo?item.quantidade_g:Math.max(1,Math.min(800,Math.round(item.quantidade_g)));
  const vetor=macros.map(k=>item.composicao_100g[k]/(100*metas[k]));
  for(const m of alvos){
   const v=item.composicao_100g.micros?.[m.codigo];
   vetor.push((m.limite?conhecido(v):completo(item,m))?v/(100*(m.meta||1)):0);
  }
  return {item,q,vetor,min:fixo?q:Math.ceil(q*0.5),max:fixo?q:Math.min(800,Math.floor(q*1.6))};
 }

 // Aumenta o custo de sair da faixa de 3% dos macros. Micros só pontuam
 // até atingir a referência. Tetos, como sódio, nunca incentivam aumentos.
 const pesoMicro=0.12/Math.sqrt(Math.max(1,alvos.length));
 function erro(v){
  let custo=0;
  for(let j=0;j<macros.length;j++){
   const d=Math.abs(v[j]-1);
   custo+=pesos[macros[j]]*(d*d+30*Math.max(0,d-0.03)**2);
  }
  for(let j=0;j<alvos.length;j++){
   const m=alvos[j],fracao=v[macros.length+j];
   if(!m.limite)custo+=pesoMicro*Math.min(0,fracao-1)**2;
   else{
    const excesso=m.meta===0?Number(fracao>1e-10):Math.max(0,fracao-1);
    // Até um pequeno excesso impede aplicar a prévia.
    if(excesso>1e-10)custo+=0.05+Math.log1p(excesso);
   }
  }
  return custo;
 }

 function ajustar(lista,pares,inicio){
  // Um teto com dados ausentes não pode favorecer uma troca de gramas
  // para o alimento desconhecido como se fosse isento daquele nutriente.
  const maximos=lista.map(a=>a.max);
  let lacunas=0;
  for(const [j,m] of alvos.entries()){
   const excesso=m.limite&&lista.reduce((s,a)=>s+a.q*a.vetor[macros.length+j],0)>(m.meta===0?0:1);
   lista.forEach((a,i)=>{
    if(completo(a.item,m))return;
    lacunas++;
    if(excesso)maximos[i]=a.q;
   });
  }
  const q=lista.map((a,i)=>Math.min(maximos[i],inicio?.[i]??a.q));
  const variaveis=lista.map((a,i)=>i).filter(i=>lista[i].min!==maximos[i]);
  const vetor=Array(macros.length+alvos.length).fill(0);
  function somar(i,d){
   const a=lista[i].vetor;
   for(let k=0;k<vetor.length;k++)vetor[k]+=d*a[k];
  }
  q.forEach((g,i)=>somar(i,g));
  let custo=erro(vetor);
  const limitar=(i,g)=>Math.max(lista[i].min,Math.min(maximos[i],Math.round(g)));

  // Primeiro, divide o ajuste de energia entre as porções variáveis.
  if(macros[0]==='kcal'){
   const energia=variaveis.reduce((s,i)=>s+q[i]*lista[i].vetor[0],0);
   if(energia>0){
    const escala=1+(1-vetor[0])/energia;
    const delta=variaveis.map(i=>lista[i].vetor[0]?limitar(i,q[i]*escala)-q[i]:0);
    variaveis.forEach((i,j)=>somar(i,delta[j]));
    const novo=erro(vetor);
    if(novo<custo){
     custo=novo;
     variaveis.forEach((i,j)=>{q[i]+=delta[j];});
    }else variaveis.forEach((i,j)=>somar(i,-delta[j]));
   }
  }

  // Busca em passos decrescentes até 1 g. Na revisão final pode compensar
  // a energia de uma porção em outra, evitando ficar preso a uma meta já boa.
  function tentar(i,d,j=i,e=0){
   somar(i,d);
   if(e)somar(j,e);
   const novo=erro(vetor);
   if(novo<custo-1e-12){
    custo=novo;
    q[i]+=d;
    q[j]+=e;
   }else{
    somar(i,-d);
    if(e)somar(j,-e);
   }
  }
  for(let passo=128;passo>=1;passo/=2){
   for(const i of variaveis){
    for(const sinal of [-1,1]){
     const d=limitar(i,q[i]+sinal*passo)-q[i];
     if(!d)continue;
     if(pares&&macros[0]==='kcal'&&lista[i].vetor[0]){
      for(const j of variaveis){
       if(i===j||!lista[j].vetor[0])continue;
       const e=limitar(j,q[j]-d*lista[i].vetor[0]/lista[j].vetor[0])-q[j];
       if(e)tentar(i,d,j,e);
       if(limitar(i,q[i]+d)!==q[i]+d)break;
      }
     }
     tentar(i,limitar(i,q[i]+d)-q[i]);
    }
   }
  }
  const desvio=Math.max(0,...macros.map((_,j)=>Math.abs(vetor[j]-1)));
  const pendente=desvio>0.03000001||lacunas>0||alvos.some((m,j)=>m.limite?
   vetor[j+macros.length]>(m.meta===0?0:1)+1e-9:vetor[j+macros.length]<1-1e-9);
  return {lista,q,custo:custo+lacunas*0.0001,pendente,desvio};
 }

 // Somente trocas da IA para a mesma posição. Cada combinação parte das
 // porções originais, sem acumular os limites de ajustes de rodadas anteriores.
 let melhor=ajustar(itens.map(preparar),true);
 for(let rodada=0;melhor.pendente&&rodada<3;rodada++){
  const base=melhor;
  for(const [i,{item}] of base.lista.entries()){
   if(item.tipo==='suplemento')continue;
   for(const alt of (alternativas[i]||[]).slice(0,2)){
    if(!alt||!['alimento','receita'].includes(alt.tipo)||alt.refeicao!==item.refeicao)continue;
    if(base.lista.some(a=>a.item.refeicao===alt.refeicao&&a.item.alimento_id===alt.alimento_id))continue;
    if(macros.some(k=>!conhecido(alt.composicao_100g[k])))continue;
    // Uma troca não pode esconder um teto conhecido em um cadastro incompleto.
    if(alvos.some(m=>m.limite&&conhecido(item.composicao_100g.micros?.[m.codigo])&&!completo(alt,m)))continue;
    const lista=base.lista.slice();
    lista[i]=preparar(alt);
    const inicio=base.q.slice();
    inicio[i]=lista[i].q;
    const proposta=ajustar(lista,false,inicio);
    if(proposta.custo<melhor.custo-1e-10&&proposta.desvio<=Math.max(0.03000001,base.desvio))melhor=proposta;
   }
  }
  if(melhor===base)break;
  const refinada=ajustar(melhor.lista,true,melhor.q);
  if(refinada.custo<melhor.custo&&refinada.desvio<=Math.max(0.03000001,melhor.desvio))melhor=refinada;
 }
 return melhor.lista.map(({item},i)=>({...item,quantidade_g:melhor.q[i]}));
}

module.exports={otimizarPorcoes,totais};
