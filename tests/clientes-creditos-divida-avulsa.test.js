'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function preparar() {
  const consultas = [];
  const alteracoes = [];
  const registro = {
    id: 17,
    favorecido: 123,
    cliente_nome_snapshot: 'Cliente de teste',
    data_lancamento: '2026-11-25',
    tipo: 'DIVIDA_AVULSA',
    descricao: 'Compra feita no balcão',
    origem_tipo: 'DIVIDA_MANUAL',
    numero_pedido: null,
    valor_debito: 125.50,
    valor_credito: 0,
    observacao: null
  };
  const dbClient = {
    async query(sql, params = []) {
      alteracoes.push({ sql, params });
      if (/SELECT \*/.test(sql)) return { rows: [{ ...registro }] };
      if (/UPDATE cliente_credito_lancamentos/.test(sql)) {
        return { rows: [{ ...registro, data_lancamento: params[0], descricao: params[1], valor_debito: params[2], valor_credito: params[3], observacao: params[4] }] };
      }
      return { rows: [] };
    },
    release() {}
  };
  const pool = {
    async query(sql, params = []) {
      consultas.push({ sql, params });
      if (/INSERT INTO cliente_credito_lancamentos/.test(sql)) {
        return { rows: [{
          ...registro,
          favorecido: params[0],
          cliente_nome_snapshot: params[1],
          data_lancamento: params[2],
          descricao: params[3],
          valor_debito: params[4],
          observacao: params[5]
        }] };
      }
      return { rows: [] };
    },
    async connect() { return dbClient; }
  };
  const arquivo = fs.readFileSync(path.resolve(__dirname, '../src/services/legado/clientes-creditos/clientes-creditos.service.js'), 'utf8');
  const modulo = { exports: {} };
  new Function('require', 'module', 'exports', arquivo)(nome => {
    if (nome === '../../../../db/connection') return pool;
    if (nome === '../legadoBridge.service') return { put: async () => { throw new Error('Não deve acessar o financeiro legado ao editar dívida manual.'); } };
    throw new Error('Dependência inesperada: ' + nome);
  }, modulo, modulo.exports);
  const service = modulo.exports;
  service._ensureSchema = async () => {};
  service._buscarNomeClienteSnapshot = async () => 'Cliente de teste';
  return { service, consultas, alteracoes, registro, pool };
}

test('registra dívida avulsa como débito, sem pedido nem pagamento legado', async () => {
  const { service, consultas } = preparar();
  const salvo = await service.registrarDividaAvulsa(123, {
    valor: '125,50', dataLancamento: '2026-11-25',
    descricao: '  Compra feita no balcão ', observacao: '  Sem pedido  '
  });
  assert.equal(salvo.tipo, 'DIVIDA_AVULSA');
  assert.equal(salvo.origem_tipo, 'DIVIDA_MANUAL');
  assert.equal(salvo.numero_pedido, null);
  assert.equal(salvo.valorDebito, 125.5);
  assert.equal(salvo.valorCredito, 0);
  assert.equal(consultas.length, 1);
  assert.match(consultas[0].sql, /'DIVIDA_AVULSA'.*'DIVIDA_MANUAL'/s);
  assert.deepEqual(consultas[0].params, [123, 'Cliente de teste', '2026-11-25', 'Compra feita no balcão', 125.5, 'Sem pedido']);
});

test('recusa dívida sem valor positivo, sem descrição ou com data inválida', async () => {
  const { service, consultas } = preparar();
  const base = { valor: '12,50', dataLancamento: '2026-11-25', descricao: 'Compra avulsa' };
  await assert.rejects(service.registrarDividaAvulsa(123, { ...base, valor: '0' }), /valor válido/);
  await assert.rejects(service.registrarDividaAvulsa(123, { ...base, valor: '-10' }), /valor válido/);
  await assert.rejects(service.registrarDividaAvulsa(123, { ...base, descricao: '   ' }), /descrição da dívida/);
  await assert.rejects(service.registrarDividaAvulsa(123, { ...base, dataLancamento: '2026-02-30' }), /data válida/);
  assert.equal(consultas.length, 0);
});

test('permite alterar dívida avulsa sem criar crédito', async () => {
  const { service, alteracoes } = preparar();
  const atualizado = await service.atualizarLancamento(123, 17, {
    dataLancamento: '2026-11-26', descricao: 'Compra balcão revisada', valor: '150,00'
  });
  assert.equal(atualizado.valorDebito, 150);
  assert.equal(atualizado.valorCredito, 0);
  assert.equal(atualizado.tipo, 'DIVIDA_AVULSA');
  assert.ok(alteracoes.some(x => /UPDATE cliente_credito_lancamentos/.test(x.sql)));
});

test('extrato contém três abas, dívida avulsa inline e nenhum texto explicativo redundante', t => {
  const { JSDOM } = require('jsdom');
  const html = fs.readFileSync(path.resolve(__dirname, '../views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
  const dom = new JSDOM(html);
  t.after(() => dom.window.close());
  const d = dom.window.document;
  assert.doesNotMatch(html, /Extrato permanente:/i);
  assert.doesNotMatch(html, /PIX\/à vista ou cheque\. O pagamento entra na tabela atual do sistema e no extrato\./i);
  const tabs = d.querySelector('.pagamento-cabecalho .tabs');
  assert.ok(tabs);
  assert.deepEqual([...tabs.querySelectorAll('button')].map(b => b.id), ['btnVista', 'btnCheque', 'btnRegistrarDivida']);
  const pagamento = d.querySelector('#formPagamento');
  const divida = d.querySelector('#formDivida');
  assert.ok(pagamento && divida, 'as duas operações devem manter formulários distintos');
  assert.ok(divida.hidden, 'a dívida é mostrada apenas após selecionar a terceira aba');
  assert.equal(divida.closest('.modal-backdrop'), null);
  assert.equal(d.querySelector('#modalDivida'), null);
  assert.equal(d.querySelector('#descricaoDivida'), null);
  assert.deepEqual([...divida.querySelectorAll('label')].map(l => l.textContent.trim()), ['Valor', 'Data da dívida', 'Observação']);
  assert.equal(d.querySelector('#valorDivida').required, true);
  assert.equal(d.querySelector('#dataDivida').required, true);
  assert.equal(d.querySelector('#observacaoDivida').required, false);
  assert.equal(divida.querySelector('[data-atalho-observacao]'), null);
  assert.equal(divida.querySelector('button[type="submit"]').id, 'btnSalvarDivida');
  assert.equal(divida.querySelector('button[type="submit"]').textContent.trim(), 'Registrar dívida');
  assert.equal(pagamento.querySelector('button[type="submit"]').textContent.trim(), 'Registrar pagamento');
  const script = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(script, 'Script da página ausente');
  assert.doesNotThrow(() => new vm.Script(script[1]));
});


test('extrato exibe movimentações recentes primeiro sem alterar o saldo histórico', async () => {
  const { service, pool } = preparar();
  const movimentos = [
    { id: 1, favorecido: 123, cliente_nome_snapshot: 'Cliente de teste', data_lancamento: '2026-11-20', tipo: 'AJUSTE_DEBITO', valor_debito: 100, valor_credito: 0 },
    { id: 2, favorecido: 123, cliente_nome_snapshot: 'Cliente de teste', data_lancamento: '2026-11-24', tipo: 'PAGAMENTO_CLIENTE', valor_debito: 0, valor_credito: 30 },
    { id: 3, favorecido: 123, cliente_nome_snapshot: 'Cliente de teste', data_lancamento: '2026-11-24', tipo: 'DIVIDA_AVULSA', valor_debito: 50, valor_credito: 0 }
  ];
  pool.query = async sql => {
    assert.match(sql, /ORDER BY data_lancamento ASC, id ASC/);
    return { rows: movimentos };
  };

  const extrato = await service.buscarExtrato(123);
  assert.deepEqual(extrato.lancamentos.map(movimento => movimento.id), [3, 2, 1]);
  assert.deepEqual(extrato.lancamentos.map(movimento => movimento.saldo), [120, 70, 100]);
  assert.equal(extrato.resumo.saldo, 120);
  assert.equal(extrato.resumo.totalDebito, 150);
  assert.equal(extrato.resumo.totalCredito, 30);
});

test('pagamento no extrato confirma excedente e reenvia exatamente a requisição pendente',async t=>{
  const {JSDOM}=require('jsdom'),crypto=require('node:crypto');
  const html=fs.readFileSync(path.resolve(__dirname,'../views/legado/clientes-creditos/clientes-creditos-extrato.html'),'utf8');
  const dom=new JSDOM(html,{url:'https://teste.local/clientes-creditos/extrato?favorecido=123',runScripts:'outside-only'}),w=dom.window,d=w.document;
  t.after(()=>w.close());Object.defineProperty(w.crypto,'randomUUID',{value:crypto.randomUUID});
  const version=crypto.randomUUID(),writes=[];let confirms=0,saldo=5,failed=false;
  w.confirm=()=>{confirms++;return true;};
  const reply=data=>({ok:true,json:async()=>({success:true,data})});
  w.fetch=async(url,opt={})=>{
    if(opt.method==='POST'||opt.method==='PUT'){
      const p=JSON.parse(opt.body);writes.push({url,body:p,method:opt.method});
      if(!failed){failed=true;throw Error('timeout simulado');}
      saldo=5-Number(p.valor);
      return reply({requisicaoId:p.requisicaoId,codigo:27000,lancamento:{id:91,favorecido:123,valor_credito:Number(p.valor)}});
    }
    return reply({clienteNome:'Cliente Teste',escritaHabilitada:true,resumo:{saldo,totalDebito:5,totalCredito:5-saldo},lancamentos:[{id:17,tipo:'PAGAMENTO_CLIENTE',valor_credito:4,editavel:false,data_lancamento:'2026-12-25'},...(saldo<5?[{id:91,tipo:'PAGAMENTO_CLIENTE',valor_credito:5-saldo,editavel:true,versao_operacao:version,data_lancamento:'2026-12-25'}]:[])]});
  };
  w.eval(fs.readFileSync(path.resolve(__dirname,'../public/js/pedido-requisicao.js'),'utf8'));
  w.eval([...d.querySelectorAll('script')].find(x=>!x.src).textContent);
  const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,10));}throw Error('Estado da tela não confirmado');};
  await wait(()=>!d.querySelector('#formPagamento button[type=submit]').disabled);
  assert.equal(d.querySelector('[data-id="17"]'),null);
  d.querySelector('#valor').value='6,00';d.querySelector('#formPagamento').dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  await wait(()=>writes.length===1&&!d.querySelector('#btnConferirCredito').disabled&&!d.querySelector('#btnConferirCredito').hidden);
  assert.equal(confirms,1);assert.equal(writes[0].body.saldoEsperado,'5.00');assert.equal(writes[0].body.autorizarExcedente,true);
  d.querySelector('#btnConferirCredito').click();await wait(()=>writes.length===2&&d.querySelector('#btnConferirCredito').hidden);
  assert.deepEqual(writes[0],writes[1]);assert.equal(w.sessionStorage.getItem('ajr.credito.cliente.pendente'),null);
  await wait(()=>d.querySelector('[data-id="91"]'));d.querySelector('[data-id="91"]').click();
  d.querySelector('#valorEdicao').value='7,00';d.querySelector('#formEdicao').dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
  await wait(()=>writes.length===3&&d.querySelector('#btnConferirCredito').hidden);
  assert.equal(writes[2].method,'PUT');assert.equal(writes[2].body.versaoOperacao,version);assert.equal(writes[2].body.saldoEsperado,'-1.00');
});


test('troca entre as três abas limpa observações, preserva valores e datas e grava dívida inline sem gerar pagamento', async t => {
  const { JSDOM } = require('jsdom');
  const crypto = require('node:crypto');
  const html = fs.readFileSync(path.resolve(__dirname, '../views/legado/clientes-creditos/clientes-creditos-extrato.html'), 'utf8');
  const dom = new JSDOM(html, { url: 'https://teste.local/clientes-creditos/extrato?favorecido=123', runScripts: 'outside-only' });
  const w = dom.window, d = w.document;
  t.after(() => w.close());
  Object.defineProperty(w.crypto, 'randomUUID', { value: crypto.randomUUID });
  const writes = [];
  let saldo = 100;
  const reply = data => ({ ok: true, json: async () => ({ success: true, data }) });
  w.fetch = async (url, opt = {}) => {
    if (opt.method === 'POST') {
      const body = JSON.parse(opt.body);
      writes.push({ url, body });
      saldo += Number(String(body.valor).replace(',', '.'));
      return reply({ id: 18, tipo: 'DIVIDA_AVULSA' });
    }
    return reply({ clienteNome: 'Cliente Teste', escritaHabilitada: true,
      resumo: { saldo, totalDebito: saldo, totalCredito: 0 }, lancamentos: [] });
  };
  w.eval(fs.readFileSync(path.resolve(__dirname, '../public/js/pedido-requisicao.js'), 'utf8'));
  w.eval([...d.querySelectorAll('script')].find(x => !x.src).textContent);
  const wait = async fn => { for (let i = 0; i < 100; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw Error('Estado da tela não confirmado'); };
  const pagamento = d.querySelector('#formPagamento'), divida = d.querySelector('#formDivida');
  const campo = id => d.getElementById(id);
  const mostra = el => { for (let e = el; e; e = e.parentElement) if (e.hidden || w.getComputedStyle(e).display === 'none') return false; return true; };
  const hoje = () => { const data = new w.Date(); return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}-${String(data.getDate()).padStart(2, '0')}`; };
  await wait(() => campo('titulo').textContent.includes('Cliente Teste'));
  assert.ok(mostra(pagamento));
  assert.ok(!mostra(divida));
  assert.ok(campo('btnVista').classList.contains('active'));
  assert.equal(campo('tituloRegistro').textContent.trim(), 'Registrar pagamento');
  campo('valor').value = '20,00';
  campo('dataPgto').value = '2026-12-24';
  campo('dataVencimento').value = '2027-01-04';
  campo('observacao').value = 'rascunho do pagamento';
  campo('observacaoDivida').value = 'observação oculta';
  campo('btnVista').click();
  assert.equal(campo('observacao').value, 'rascunho do pagamento', 'clicar na aba ativa não apaga o texto');
  campo('btnRegistrarDivida').click();
  assert.equal(campo('observacao').value, '');
  assert.equal(campo('observacaoDivida').value, '');
  assert.ok(!mostra(pagamento));
  assert.ok(mostra(divida));
  assert.ok(campo('btnRegistrarDivida').classList.contains('active'));
  assert.equal(campo('tituloRegistro').textContent.trim(), 'Registrar dívida');
  assert.equal(campo('dataDivida').value, hoje());
  assert.ok([...d.querySelectorAll('[data-atalho-observacao]')].every(b => !mostra(b)));
  campo('valorDivida').value = '25,50';
  campo('dataDivida').value = '2026-12-26';
  campo('observacaoDivida').value = 'Mercadoria extra';
  campo('btnCheque').click();
  assert.ok(mostra(pagamento));
  assert.ok(!mostra(divida));
  assert.ok(mostra(campo('campoDataVencimento')));
  assert.equal(campo('tituloRegistro').textContent.trim(), 'Registrar pagamento');
  assert.equal(campo('valor').value, '20,00');
  assert.equal(campo('dataPgto').value, '2026-12-24');
  assert.equal(campo('dataVencimento').value, '2027-01-04');
  assert.equal(campo('observacao').value, '');
  assert.equal(campo('observacaoDivida').value, '');
  campo('observacao').value = 'observação do cheque';
  campo('observacaoDivida').value = 'observação oculta novamente';
  campo('btnCheque').click();
  assert.equal(campo('observacao').value, 'observação do cheque');
  campo('btnVista').click();
  assert.equal(campo('observacao').value, '');
  assert.equal(campo('observacaoDivida').value, '');
  assert.equal(campo('valor').value, '20,00');
  assert.equal(campo('dataPgto').value, '2026-12-24');
  assert.equal(campo('dataVencimento').value, '2027-01-04');
  assert.ok(mostra(pagamento));
  assert.ok(mostra(campo('campoDataPgto')));
  assert.ok(!mostra(campo('campoDataVencimento')));
  campo('btnRegistrarDivida').click();
  assert.equal(campo('valorDivida').value, '25,50');
  assert.equal(campo('dataDivida').value, '2026-12-26');
  assert.equal(campo('observacao').value, '');
  assert.equal(campo('observacaoDivida').value, '');
  campo('observacaoDivida').value = 'Mercadoria extra';
  campo('btnRegistrarDivida').click();
  assert.equal(campo('observacaoDivida').value, 'Mercadoria extra');
  // Mesmo que um submit do formulário oculto seja disparado, não grava pagamento no modo dívida.
  pagamento.dispatchEvent(new w.Event('submit', {cancelable: true, bubbles: true}));
  assert.equal(writes.length, 0);
  divida.dispatchEvent(new w.Event('submit', {cancelable: true, bubbles: true}));
  await wait(() => writes.length === 1 && campo('status').classList.contains('success'));
  assert.equal(writes[0].url, '/api/legado/clientes-creditos/123/dividas');
  assert.equal(writes[0].body.descricao, 'Dívida avulsa');
  assert.equal(Number(String(writes[0].body.valor).replace(',', '.')), 25.5);
  assert.equal(writes[0].body.dataLancamento, '2026-12-26');
  assert.equal(writes[0].body.observacao, 'Mercadoria extra');
  assert.ok(mostra(divida));
  assert.ok(!mostra(pagamento));
  assert.ok(campo('btnRegistrarDivida').classList.contains('active'));
  assert.equal(campo('valorDivida').value, '');
  assert.equal(campo('observacaoDivida').value, '');
  assert.equal(campo('dataDivida').value, hoje());
  campo('btnVista').click();
  assert.equal(campo('valor').value, '20,00');
  assert.equal(campo('dataPgto').value, '2026-12-24');
  assert.equal(campo('dataVencimento').value, '2027-01-04');
  assert.equal(campo('observacao').value, '');
});
