'use strict';

const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {gerar,sugerirExternas,salvar}=require('../src/services/avn/avn-dieta-gerada.service');

let db;
const pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
const consultar=async sql=>(await db.query(sql)).rows;
const cardapio=()=>['cafe','almoco','lanche_tarde','jantar'].map((refeicao,i)=>({
 refeicao,alimento_id:i===1?'2':'1',quantidade_g:150,alternativas:[]
}));
function simular(itens=cardapio()){
 const chamadas=[];
 const fetchImpl=async (url,req)=>{
  const payload=JSON.parse(req.body);
  chamadas.push({payload,input:JSON.parse(payload.input)});
  const text=JSON.stringify({itens});
  return {ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text}]}]})};
 };
 return {apiKey:'chave-de-teste',fetchImpl,chamadas};
}
const confirmar=r=>({versao:r.versao,itens:r.itens.map(({alimento_id,refeicao,quantidade_g})=>({alimento_id,refeicao,quantidade_g}))});

before(async()=>{
 db=new PGlite();
 for(const arquivo of ['20261022_avn_usuario','20261024_avn_nutricao','20261025_avn_receitas',
  '20261028_avn_dieta_refeicao_perfis','20261031_avn_dieta_fotografias','20261113_avn_suplementos',
  '20261115_avn_medicamentos','20261115_avn_dieta_medicamentos','20261210_avn_receitas_arquivamento']){
  await db.exec(readFileSync(join(__dirname,'../db/sql',arquivo+'.sql'),'utf8'));
 }
 await db.exec(`
 INSERT INTO avn_usuario(nome,data_nascimento,sexo_referencia_calculo,altura_cm) VALUES
 ('Privado','1981-01-01','masculino',175),('Outro','1980-02-01','feminino',165),('Sem metas','1980-02-01','feminino',165);
 INSERT INTO avn_metas_nutricionais(usuario_id,kcal,proteinas_g,carboidratos_g,gorduras_g,fibras_g,micros)
 VALUES (1,1740,120,180,60,24,'{"ferro_mg":12}'),(2,1500,110,145,60,20,'{}');
 INSERT INTO avn_alimentos(usuario_id,nome,tipo,fonte,ativo)
 VALUES (1,'Alimento','alimento','manual',TRUE),(1,'Prato pronto','receita','receita',TRUE),
 (1,'Arquivada','receita','receita',TRUE),(1,'Inativo','alimento','manual',FALSE),
 (2,'Privativo','alimento','manual',TRUE),(1,'Fixo','suplemento','manual',TRUE),
 (1,'Medicamento','medicamento','manual',TRUE),(NULL,'Compartilhado','alimento','manual',TRUE),
 (1,'Incompleto','alimento','manual',TRUE);
 UPDATE avn_alimentos SET kcal_100g=111,proteinas_g_100g=20,carboidratos_g_100g=30,
  gorduras_g_100g=10,fibras_g_100g=4,micronutrientes_100g='{"ferro_mg":2,"sodio_mg":10,"zinco_mg":3}' WHERE id<>9;
 INSERT INTO avn_receitas(usuario_id,alimento_id,nome,rendimento_g,arquivada)
 VALUES(1,2,'Prato pronto',600,FALSE),(1,3,'Arquivada',500,TRUE);
 INSERT INTO avn_receita_ingredientes(receita_id,alimento_id,quantidade_g,composicao_100g,nome_snapshot)
 VALUES(1,1,600,'{"micros":{"ferro_mg":2,"sodio_mg":10}}','Alimento');
 `);
});
after(async()=>db.close());

test('usa as metas do usuário, as referências da análise e o catálogo permitido, sem criar plano na prévia',async()=>{
 const ia=simular();
 const r=await gerar(db,'1','  Quero o prato pronto no almoço  ',ia);
 assert.equal(ia.chamadas.length,1);
 const {input,payload}=ia.chamadas[0];
 assert.equal(payload.store,false);
 assert.equal(input.preferencias,'Quero o prato pronto no almoço');
 assert.equal(input.metas_diarias.kcal,1740);
 assert.deepEqual(input.catalogo.map(x=>x.id).sort(),['1','2','8']);
 assert.doesNotMatch(payload.input,/Privado|data_nascimento|sexo_referencia|Medicamento|Fixo|usuario_id|Arquivada/);
 assert.equal(r.itens[1].tipo,'receita');
 assert.equal(r.itens[1].kcal,435);
 assert.equal(r.atual.kcal,1740);
 assert.equal(r.atual.proteinas_g,120);
 assert.equal(r.pode_salvar,true);
 const micro=k=>r.micros.find(m=>m.codigo===k);
 assert.equal(micro('ferro_mg').meta,12);
 assert.equal(micro('ferro_mg').referencia,8);
 assert.equal(micro('ferro_mg').atual,12);
 assert.equal(micro('zinco_mg').faltantes,1);
 assert.equal(micro('vitamina_c_mg').atual,null);
 assert.equal(micro('calcio_mg').origem,'referencia');
 assert.equal(micro('sodio_mg').limite,true);
 assert.equal(micro('retinol_ug').meta,null);
 assert.deepEqual(await consultar('SELECT * FROM avn_dieta_planos'),[]);
});
test('não consulta IA sem metas nem aceita alimento alheio, alternativas desconhecidas, porções ou refeições inválidas',async()=>{
 const ia=simular();
 await assert.rejects(gerar(db,'3','',ia),/Minhas metas/);
 await assert.rejects(gerar(db,'1','x'.repeat(2001),ia),/2.000/);
 assert.equal(ia.chamadas.length,0);
 for(const mudanca of [{alimento_id:'5'},{quantidade_g:0},{quantidade_g:801},{refeicao:'ceia'},{alternativas:[{alimento_id:'3',quantidade_g:10}]}]){
  const lista=cardapio();Object.assign(lista[0],mudanca);
  await assert.rejects(gerar(db,'1','',simular(lista)),/catálogo|porções válidas/);
 }
 await assert.rejects(gerar(db,'1','',simular(cardapio().slice(0,2))),/porções válidas/);
});
test('recusa manipulação, troca de metas ou receita arquivada depois da prévia',async()=>{
 const r=await gerar(db,'1','',simular());
 const dados=confirmar(r);
 dados.itens[0].quantidade_g++;
 await assert.rejects(salvar(pool,'1',dados),{status:409});
 await assert.rejects(salvar(pool,'2',confirmar(r)),{status:409});
 await db.exec('UPDATE avn_metas_nutricionais SET kcal=1800 WHERE usuario_id=1');
 await assert.rejects(salvar(pool,'1',confirmar(r)),{status:409});
 await db.exec('UPDATE avn_metas_nutricionais SET kcal=1740 WHERE usuario_id=1; UPDATE avn_receitas SET arquivada=TRUE WHERE alimento_id=2');
 await assert.rejects(salvar(pool,'1',confirmar(r)),{status:409});
 await db.exec('UPDATE avn_receitas SET arquivada=FALSE WHERE alimento_id=2');
 assert.deepEqual(await consultar('SELECT * FROM avn_dieta_planos'),[]);
});
test('recusa energia distante e excesso de sódio sem maquiar a cobertura',async()=>{
 await db.exec(`UPDATE avn_alimentos SET micronutrientes_100g='{"sodio_mg":2000}' WHERE id=1`);
 const r=await gerar(db,'1','',simular());
 assert.equal(r.pode_salvar,false);
 assert.ok(r.avisos.some(a=>a.includes('Sódio')));
 await assert.rejects(salvar(pool,'1',confirmar(r)),/fora dos limites/);
 await db.exec(`UPDATE avn_alimentos SET micronutrientes_100g='{"ferro_mg":2,"sodio_mg":10,"zinco_mg":3}' WHERE id=1`);
 const pequena=cardapio().map(i=>({...i,quantidade_g:10}));
 assert.equal((await gerar(db,'1','',simular(pequena))).pode_salvar,false);
});
test('confirma uma vez, cria perfis do dia, não muda ingredientes nem registra consumo',async()=>{
 const r=await gerar(db,'1','',simular());
 const antes=await consultar('SELECT * FROM avn_receita_ingredientes');
 assert.equal((await salvar(pool,'1',confirmar(r))).ok,true);
 await assert.rejects(salvar(pool,'1',confirmar(r)),{status:409});
 assert.equal((await consultar('SELECT * FROM avn_dieta_itens')).length,4);
 assert.equal((await consultar('SELECT * FROM avn_dieta_refeicao_perfis WHERE ativo')).length,4);
 assert.deepEqual(await consultar('SELECT * FROM avn_receita_ingredientes'),antes);
 assert.deepEqual(await consultar('SELECT * FROM avn_diario_alimentar'),[]);
});
test('preserva os perfis anteriores, dia, medicamento e porção fixa do suplemento',async()=>{
 await db.exec(`
  UPDATE avn_dieta_itens SET dia_semana=3;
  INSERT INTO avn_dieta_itens(plano_id,perfil_id,dia_semana,refeicao,alimento_id,quantidade_g)
   SELECT plano_id,id,3,refeicao,6,2.125 FROM avn_dieta_refeicao_perfis WHERE refeicao='cafe';
  INSERT INTO avn_dieta_medicamentos(plano_id,medicamento_id,refeicao) SELECT id,7,'cafe' FROM avn_dieta_planos;
 `);
 const antigos=await consultar('SELECT * FROM avn_dieta_itens ORDER BY id');
 const remedios=await consultar('SELECT * FROM avn_dieta_medicamentos');
 const r=await gerar(db,'1','',simular());
 assert.equal(r.itens.at(-1).quantidade_g,2.125);
 const indevido=confirmar(r);indevido.itens.at(-1).quantidade_g++;
 await assert.rejects(salvar(pool,'1',indevido),{status:409});
 await salvar(pool,'1',confirmar(r));
 const itens=ativo=>consultar('SELECT i.* FROM avn_dieta_itens i JOIN avn_dieta_refeicao_perfis p ON p.id=i.perfil_id WHERE p.ativo='+ativo+' ORDER BY i.id');
 assert.deepEqual(await itens(false),antigos);
 const novos=await itens(true);
 assert.equal(novos.length,5);
 assert.ok(novos.every(i=>Number(i.dia_semana)===3));
 assert.equal(Number(novos.find(i=>String(i.alimento_id)==='6').quantidade_g),2.125);
 assert.deepEqual(await consultar('SELECT * FROM avn_dieta_medicamentos'),remedios);
});
function modeloComRevisao(permitir=true){
 const ia=simular(),geracao=ia.fetchImpl;
 ia.fetchImpl=async(url,req)=>{
  const payload=JSON.parse(req.body);
  if(payload.text.format.name!=='avn_dieta_conferir_trocas')return geracao(url,req);
  const input=JSON.parse(payload.input);
  ia.chamadas.push({payload,input});
  const text=JSON.stringify({compativeis:permitir?input.trocas.map(t=>t.indice):[]});
  return {ok:true,json:async()=>({output:[{type:'message',content:[{type:'output_text',text}]}]})};
 };
 return ia;
}

test('aponta a receita incompleta e não aciona fontes por lacunas de cadastro',async()=>{
 const original=await gerar(db,'1','',simular());
 const zinco=original.micros.find(m=>m.codigo==='zinco_mg');
 assert.deepEqual(zinco.faltam_em,['Prato pronto']);
 assert.equal(original.buscar_externos,false);
 let chamadas=0;
 const res=await sugerirExternas(db,'1',confirmar(original),{buscarExternos:async()=>{chamadas++;}});
 assert.deepEqual(res.sugestoes,[]);
 assert.equal(chamadas,0);
});

test('segunda busca usa o cadastro inteiro, confere preferências e não grava na prévia',async()=>{
 const dietaAntes=await consultar('SELECT * FROM avn_dieta_itens ORDER BY id');
 await db.exec(`UPDATE avn_metas_nutricionais SET micros='{"ferro_mg":16}' WHERE usuario_id=1;
  UPDATE avn_alimentos SET micronutrientes_100g='{"ferro_mg":15,"sodio_mg":10,"zinco_mg":3}' WHERE id=8`);
 const ia=modeloComRevisao();
 const r=await gerar(db,'1','Preferir pratos simples',ia);
 assert.ok(r.ajustes_base.length>0);
 assert.equal(r.ajustes_base[0].entrada.alimento_id,'8');
 assert.ok(r.escore>r.ajustes_base[0].antes);
 assert.equal(ia.chamadas[1].input.preferencias,'Preferir pratos simples');
 assert.doesNotMatch(ia.chamadas[1].payload.input,/Privado|data_nascimento|usuario_id|Medicamento/);
 assert.deepEqual(await consultar('SELECT * FROM avn_dieta_itens ORDER BY id'),dietaAntes);
 const veto=await gerar(db,'1','Excluir o item compartilhado',modeloComRevisao(false));
 assert.equal(veto.ajustes_base.length,0);
 assert.ok(!veto.itens.some(i=>i.alimento_id==='8'));
 assert.equal(veto.buscar_externos,true);
 await db.exec(`UPDATE avn_alimentos SET micronutrientes_100g='{"ferro_mg":2,"sodio_mg":10,"zinco_mg":3}' WHERE id=8;
  UPDATE avn_metas_nutricionais SET micros='{"ferro_mg":12}' WHERE usuario_id=1`);
});
function novaFonte(id){
 return {alimento_id:'taco:'+id,tipo:'alimento',nome:'Exemplo '+id,preparo:'Pronto',fonte:'taco',
  fonte_referencia:'https://brolesi.github.io/taco/foods/'+id+'.json',kcal_fonte:297,
  composicao_100g:{kcal:290,proteinas_g:20,carboidratos_g:30,gorduras_g:10,fibras_g:4,
   micros:{ferro_mg:15,sodio_mg:10,zinco_mg:3}}};
}

test('opções externas assinadas, só com aceite, sem duplicar cadastros e com rollback integral',async()=>{
 const dietaAntes=await consultar('SELECT * FROM avn_dieta_itens ORDER BY id');
 await db.exec(`UPDATE avn_metas_nutricionais SET micros='{"ferro_mg":16}' WHERE usuario_id=1`);
 const r=await gerar(db,'1','',modeloComRevisao(false));
 const anterior=await consultar('SELECT * FROM avn_alimentos ORDER BY id');
 const ia=modeloComRevisao();
 let consultadas;
 ia.buscarExternos=async pendencias=>{
  consultadas=pendencias.map(p=>p.codigo);
  return {alimentos:[{...novaFonte(33),nome:'ALIMÉNTO'},...[20,21,22,23].map(novaFonte)],avisos:[]};
 };
 const chamada={...confirmar(r),instrucoes:'Preferir pratos simples'};
 const res=await sugerirExternas(db,'1',chamada,ia);
 assert.deepEqual(consultadas,['ferro_mg']);
 assert.equal(res.sugestoes.length,3);
 assert.ok(res.sugestoes.every(s=>s.depois>s.antes&&s.entrada.alimento_id!=='taco:33'));
 assert.deepEqual(await consultar('SELECT * FROM avn_alimentos ORDER BY id'),anterior);
 const s=res.sugestoes[0],dados={...confirmar(s.previa),externo:s.previa.externo};
 await assert.rejects(salvar(pool,'1',dados),{status:400});
 dados.aprovar_cadastro=true;
 const alterada=structuredClone(dados);
 alterada.externo.composicao_100g.micros.ferro_mg=999;
 await assert.rejects(salvar(pool,'1',alterada),{status:409});
 await assert.rejects(salvar(pool,'2',dados),{status:409});
 await assert.rejects(sugerirExternas(db,'1',{...chamada,versao:'invalida'},ia),{status:409});
 const falha={connect:async()=>({query:async(sql,args)=>{
  if(sql.includes('INSERT INTO public.avn_dieta_itens'))throw Error('Falha na gravação das refeições');
  return db.query(sql,args);
 },release(){}})};
 await assert.rejects(salvar(falha,'1',dados),/Falha na gravação/);
 assert.deepEqual(await consultar('SELECT * FROM avn_alimentos ORDER BY id'),anterior);
 assert.deepEqual(await consultar('SELECT * FROM avn_dieta_itens ORDER BY id'),dietaAntes);
 await db.exec(`INSERT INTO avn_alimentos(usuario_id,nome) VALUES(1,'${s.entrada.nome}')`);
 await assert.rejects(salvar(pool,'1',dados),{status:409});
 await db.query('DELETE FROM avn_alimentos WHERE nome=$1',[s.entrada.nome]);
 const resposta=await salvar(pool,'1',JSON.parse(JSON.stringify(dados)));
 assert.equal(resposta.ok,true);
 await assert.rejects(salvar(pool,'1',dados),{status:409});
 const novos=await consultar(`SELECT a.nome,a.fonte_referencia,a.kcal_100g,a.micronutrientes_100g,i.quantidade_g FROM avn_alimentos a
  JOIN avn_dieta_itens i ON a.id=i.alimento_id WHERE a.fonte='taco'`);
 assert.equal(novos.length,1);
 assert.equal(novos[0].fonte_referencia,s.fonte_url);
 assert.equal(Number(novos[0].kcal_100g),297);
 assert.equal(Number(novos[0].quantidade_g),s.entrada.quantidade_g);
 assert.equal(novos[0].micronutrientes_100g.ferro_mg,15);
 assert.deepEqual(await consultar('SELECT * FROM avn_diario_alimentar'),[]);
});
