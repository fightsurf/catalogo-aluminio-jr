'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'..','public/js/avn-treino-config.js'),'utf8');
const init="(async()=>{try{await users();await load();}catch(e){msg(e.message,true);$('config-content').textContent='Não foi possível abrir a configuração.';}})();";
const exposed="return {selectedEquipExport,formatEquipExport,bindEquipExport,setData:(eq,ids,dirty=false,u='1')=>{equipamentos=eq;selecionados=new Set(ids);formDirty=dirty;usuario=u;}};";
function harness(){
 assert.ok(src.includes(init));
 const nodes={};
 const doc={body:{dataset:{config:'academia'}},getElementById(id){return nodes[id]??={value:'',textContent:'',hidden:id==='exportEquipPanel',setAttribute(k,v){this[k]=v;},focus(){},select(){}};}};
 const api=new Function('document','return (\n'+src.replace(init,exposed).trim().replace(/;$/,'')+'\n)')(doc);
 return {api,nodes,doc};
}
const eq=[{id:1,slug:'maquina-supino',nome:'Supino máquina',categoria:'Peito'},{id:2,slug:'puxada-alta',nome:'Puxada alta',categoria:'Costas'},{id:3,slug:'halteres',nome:'Halteres',categoria:'Pesos livres'}];
test('exporta somente as seleções, em todos os grupos, ordenadas',()=>{
 const {api}=harness();api.setData(eq,[1,2]);
 const rows=api.selectedEquipExport();
 assert.deepEqual(rows.map(e=>e.id),[2,1]);
 assert.deepEqual(rows.map(e=>e.grupo_muscular),['Costas','Peito']);
 const json=JSON.parse(api.formatEquipExport(rows,'json'));
 assert.equal(json.total,2);assert.deepEqual(json.equipamentos,rows);
 for(const f of ['txt','csv','css','md']){
  const content=api.formatEquipExport(rows,f);
  assert.match(content,/Supino máquina/);assert.match(content,/Puxada alta/);assert.doesNotMatch(content,/Halteres/);
 }
 assert.match(api.formatEquipExport(rows,'css'),/--avn-equipamentos-total: 2;/);
 assert.match(api.formatEquipExport(rows,'csv'),/^id;slug;nome;grupo_muscular\r\n/);
 assert.match(api.formatEquipExport(rows,'md'),/## Costas/);
});
test('protege CSV de fórmulas e CSS de quebra de string',()=>{
 const {api}=harness();api.setData([{id:4,slug:'teste',nome:'=1+2; "x"\n\\',categoria:'Outros'}],[4]);
 const rows=api.selectedEquipExport();
 const csv=api.formatEquipExport(rows,'csv');
 assert.ok(csv.includes('"\'=1+2; ""x""\n\\"'));
 const css=api.formatEquipExport(rows,'css');
 assert.ok(css.includes('\\22 '));assert.ok(css.includes('\\a '));assert.ok(css.includes('\\5c '));
 assert.equal(JSON.parse(api.formatEquipExport(rows,'json')).equipamentos[0].nome,rows[0].nome);
});
test('painel abre sob demanda, atualiza seleção e desativa ações sem itens',()=>{
 const {api,nodes,doc}=harness();api.setData(eq,[1],true);
 const update=api.bindEquipExport('1');
 doc.getElementById('exportEquipFormato').value='txt';
 assert.equal(nodes.exportEquipPanel.hidden,true);
 nodes.abrirExportEquip.onclick();
 assert.equal(nodes.exportEquipPanel.hidden,false);
 assert.match(nodes.exportEquipPreview.value,/Supino máquina/);
 assert.match(nodes.exportEquipResumo.textContent,/não salvas/);
 api.setData(eq,[2,3]);update();
 assert.doesNotMatch(nodes.exportEquipPreview.value,/Supino/);
 assert.match(nodes.exportEquipPreview.value,/Halteres/);
 nodes.exportEquipFormato.value='json';nodes.exportEquipFormato.onchange();
 assert.equal(JSON.parse(nodes.exportEquipPreview.value).total,2);
 api.setData(eq,[]);update();
 assert.equal(nodes.exportEquipPreview.value,'');
 assert.equal(nodes.copiarExportEquip.disabled,true);
 assert.equal(nodes.baixarExportEquip.disabled,true);
 nodes.fecharExportEquip.onclick();assert.equal(nodes.exportEquipPanel.hidden,true);
 api.setData(eq,[1],false,'2');nodes.abrirExportEquip.onclick();assert.equal(nodes.exportEquipPanel.hidden,true);
});
