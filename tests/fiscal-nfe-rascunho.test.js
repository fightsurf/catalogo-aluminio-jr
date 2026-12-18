'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { getMunicipiosDaUf } = require('@brasil-fiscal/nfe');
const { criarServico, criarRascunho, decimal, multiplicarCentavos, formatar } = require('../src/services/fiscal/fiscalRascunho.service');

const PEDIDO = () => ({
  idMestre: 1234, numero: '0012345', data: '2026-11-20', situacao: 'A', total: '123.45',
  cliente: { favorecido: 3, nome: 'Cliente fictício', cidade: 'Vale do Anari', uf: 'RO', telefonePrincipal: '000000' },
  itens: [{ item: 71, descricao: 'Panela fictícia', quantidade: '3', preco: '41.15', subtotal: '123.45' }],
});
const PREPARACAO = () => ({
  emitente: { versao: 1, dados: { razaoSocial: 'Empresa fictícia', crt: '1', endereco: { uf: 'PB' } }},
  vinculos: [{ versao: 2, itemLegado: '00071', codigoExterno: '009876', produtoId: 17, produtoDisponivel: true, produtoNome: 'Produto fictício', ncmCadastro: '76151000',
    perfil: { ncm: '76151000', cfopObservado: '6101', csosnObservado: '102', unidadeComercial: 'UN',
      ufOrigemObservada: 'PB', ufDestinoObservado: 'RO', crtObservado: '1' } }],
  pendencias: [{ codigo: 'VIGENCIA_PENDENTE', mensagem: 'Vigência pendente.' }],
});
const montar = (pedidoBruto = PEDIDO(), preparacao = PREPARACAO()) => criarRascunho({ pedidoBruto, preparacao, municipiosDaUf: getMunicipiosDaUf });

test('gera prévia exata PB–RO, sem documento fiscal, sem aplicar impostos observados', () => {
  const r = montar();
  assert.equal(r.status, 'rascunho_conferencia');
  assert.equal(r.ambiente, '2');
  assert.equal(r.modelo, '55');
  assert.equal(r.emissaoHabilitada, false);
  assert.equal(r.xmlDisponivel, false);
  assert.equal(r.persistido, false);
  assert.equal(r.operacao, 'interestadual');
  assert.equal(r.pedido.cliente.codigoMunicipio, '1101757');
  assert.equal(r.totais.totalPedido, '123.45');
  assert.equal(r.totais.somaItens, '123.45');
  assert.equal(r.totais.conciliado, true);
  assert.equal(r.totais.valorNfe, null);
  assert.equal(r.itens[0].preco, '41.1500000000');
  assert.equal(r.itens[0].subtotalCalculado, '123.45');
  assert.equal(r.itens[0].perfil.codigoExterno, '009876');
  assert.equal(r.itens[0].perfil.ncm, '76151000');
  assert.equal(r.itens[0].perfil.ncmCadastro, '76151000');
  assert.equal(r.itens[0].status, 'pendente_revisao');
  assert.equal(r.itens[0].perfil.status, 'pendente_revisao');
  assert.ok(r.pendencias.some(p => p.codigo === 'CLIENTE_FISCAL'));
  assert.ok(!('telefonePrincipal' in r.pedido.cliente));
  assert.ok(!('xml' in r));
});
test('não vincula por nome, ID interno ou código do emissor anterior', () => {
  for (const item of ['009876', '17', 'Panela fictícia']) {
    const p = PEDIDO(); p.itens[0].item = item;
    p.itens[0].descricao = 'Produto fictício';
    const r = montar(p);
    assert.equal(r.itens[0].status, 'sem_vinculo');
    assert.equal(r.itens[0].perfil, null);
  }
});
test('recusa vínculo duplicado e mostra vínculo indisponível', () => {
  const v = PREPARACAO();
  v.vinculos.push({ ...v.vinculos[0], codigoExterno: '000999' });
  assert.equal(montar(PEDIDO(), v).itens[0].status, 'ambiguo');
  v.vinculos.forEach(i => i.produtoDisponivel = false);
  assert.equal(montar(PEDIDO(), v).itens[0].status, 'indisponivel');
});
test('confere contexto distinto sem converter CFOP ou aprovar perfil', () => {
  const p = PEDIDO(); p.cliente.uf = 'PB'; p.cliente.cidade = 'Catolé do Rocha';
  const r = montar(p);
  assert.equal(r.operacao, 'interna');
  assert.equal(r.pedido.cliente.codigoMunicipio, '2504306');
  assert.equal(r.itens[0].perfil.cfop, '6101');
  assert.ok(r.itens[0].alertas.some(a => /Contexto fiscal/.test(a)));
});
test('município não é escolhido por correspondência parcial', () => {
  const p = PEDIDO(); p.cliente.cidade = 'Vale';
  const r = montar(p);
  assert.equal(r.pedido.cliente.codigoMunicipio, null);
  assert.ok(r.pendencias.some(p => p.codigo === 'MUNICIPIO_PENDENTE'));
});
test('mantém ausências como nulas e divergências explícitas', () => {
  const p = PEDIDO(); p.itens[0].subtotal = '120.00';
  let r = montar(p);
  assert.equal(r.totais.conciliado, false);
  assert.equal(r.itens[0].subtotalCalculado, '123.45');
  assert.ok(r.itens[0].alertas.some(a => /diverge/.test(a)));
  delete p.itens[0].subtotal;
  delete p.itens[0].preco;
  r = montar(p);
  assert.equal(r.itens[0].subtotal, null);
  assert.equal(r.itens[0].preco, null);
  assert.equal(r.totais.somaItens, null);
  assert.equal(r.totais.conciliado, false);
});
test('multiplicação decimal de quatro e dez casas arredonda em centavos sem float', () => {
  assert.equal(formatar(multiplicarCentavos(decimal('3', 4), decimal('0.10', 10)), 2), '0.30');
  assert.equal(formatar(multiplicarCentavos(decimal('1', 4), decimal('0.005', 10)), 2), '0.01');
  assert.equal(decimal('1.001', 2), null);
  assert.equal(decimal('1.00000', 2), 100n);
  assert.equal(decimal('NaN', 2), null);
  assert.equal(decimal(-1, 2), null);
  assert.equal(decimal(null, 2), null);
});
test('sem emitente e sem cadastros permite apenas conferência, não emissão', () => {
  const r = montar(PEDIDO(), { emitente: null, vinculos: [], pendencias: [] });
  assert.equal(r.emitente, null);
  assert.equal(r.operacao, null);
  assert.equal(r.itens[0].status, 'sem_vinculo');
  assert.equal(r.emissaoHabilitada, false);
});
test('recusa pedidos cancelados e sem itens', () => {
  const p = PEDIDO(); p.situacao = 'C';
  assert.throws(() => montar(p), /cancelado/);
  p.situacao = 'A'; p.itens = [];
  assert.throws(() => montar(p), /não possui itens/);
});

function fake({ registros = [PEDIDO()], detalhe = PEDIDO(), falha = false } = {}) {
  const chamadas = [];
  const service = criarServico({
    bridge: { async get(path, query) {
      chamadas.push([path, query]);
      if (falha) throw new Error('http://segredo.interno');
      return { data: path.endsWith('/detalhe') ? detalhe : registros };
    }},
    obterPreparacao: async () => { chamadas.push(['preparacao']); return PREPARACAO(); },
    municipiosDaUf: getMunicipiosDaUf,
  });
  return { service, chamadas };
}
test('pesquisa filtra por número exato e busca detalhes pelo ID selecionado sem gravação', async () => {
  const outro = { ...PEDIDO(), idMestre: 1235, numero: '0012346' };
  const { service, chamadas } = fake({ registros: [PEDIDO(), outro] });
  const list = await service.pesquisar('12345');
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '1234');
  assert.equal(chamadas[0][0], '/api/legado/pedidos');
  const r = await service.gerar('1234', '0012345');
  assert.equal(r.pedido.id, '1234');
  assert.deepEqual(chamadas.slice(1), [['/api/legado/pedidos/1234/detalhe', undefined], ['preparacao']]);
});
test('números inválidos não tocam o bridge', async () => {
  const { service, chamadas } = fake();
  for (const v of ['', '///', '000', '1e3', ['1'], undefined]) await assert.rejects(service.pesquisar(v), /válido/);
  await assert.rejects(service.gerar('12/34', '12345'), /válido/);
  assert.deepEqual(chamadas, []);
});
test('números repetidos exigem seleção e IDs duplicados são rejeitados', async () => {
  const { service } = fake({ registros: [PEDIDO(), { ...PEDIDO(), idMestre: 2222 }] });
  assert.equal((await service.pesquisar('12345')).length, 2);
  await assert.rejects(fake({ registros: [PEDIDO(), PEDIDO()] }).service.pesquisar('12345'), /duplicados/);
});
test('bloqueia detalhe divergente antes de ler cadastros', async () => {
  const { service, chamadas } = fake({ detalhe: { ...PEDIDO(), numero: '9999999' } });
  await assert.rejects(service.gerar('1234', '12345'), /não coincide/);
  assert.equal(chamadas.length, 1);
});
test('erro de bridge não expõe detalhes internos', async () => {
  await assert.rejects(fake({ falha: true }).service.pesquisar('12345'), e => e.status === 502 && !e.message.includes('segredo'));
});

