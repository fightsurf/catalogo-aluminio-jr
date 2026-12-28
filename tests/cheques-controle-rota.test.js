const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

test('controle de cheques tem rota própria, redireciona links antigos e preserva a consulta e a API', () => {
  const registers = [];
  const app = {
    get(route, ...handlers) { registers.push({ method: 'get', route, handler: handlers.at(-1), handlers }); },
    use(route, handler) { registers.push({ method: 'use', route, handler }); }
  };
  const api = {}, view = {}, requireAuth = () => {};
  const controller = require('../src/controllers/legado/cheques/cheques.view.controller');
  const start = server.indexOf("app.use('/api/legado/cheques',");
  const end = server.indexOf("app.use('/api/legado/clientes-creditos',", start);
  assert.ok(start >= 0 && end > start);
  vm.runInNewContext(server.slice(start, end), {
    app, requireAuth, chequesLegadoRoutes: api, chequesLegadoViewRoutes: view,
    require(modulePath) {
      assert.equal(modulePath, './src/controllers/legado/cheques/cheques.view.controller');
      return controller;
    }
  });
  assert.deepEqual(registers.map(r => `${r.method} ${r.route}`), [
    'use /api/legado/cheques', 'get /cheques/controle',
    'get /cheques/controle/preparar', 'get /cheques/controle/localizar', 'get /legado/cheques/controle',
    'get /legado/cheques/controle/preparar', 'use /legado/cheques'
  ]);
  assert.equal(registers[0].handler, api);
  assert.equal(registers[1].handler, controller.abrirControleCheques);
  assert.equal(registers[2].handler, controller.abrirControleCheques);
  assert.deepEqual(registers[3].handlers, [requireAuth, controller.abrirLocalizarCheques]);
  assert.equal(registers[6].handler, view);
  assert.equal(registers[3].handler({}, { sendFile(file) {
    assert.equal(file, path.join(root, 'views/legado/cheques/localizar-cheques.html'));
    assert.ok(fs.existsSync(file));
    return 'ok';
  } }), 'ok');
  const arquivoControle = path.join(root, 'views/legado/cheques/controle-cheques.html');
  for (const suffix of ['', '/preparar']) {
    const canonical = registers.find(r => r.route === '/cheques/controle' + suffix).handler;
    assert.equal(canonical({ path: '/cheques/controle' + suffix }, { sendFile(file) {
      assert.equal(file, arquivoControle);
      assert.ok(fs.existsSync(file));
      return 'ok';
    } }), 'ok');
  }
  for (const suffix of ['', '/preparar']) {
    const redirect = registers.find(r => r.route === '/legado/cheques/controle' + suffix).handler;
    for (const query of ['', '?dataIni=2026-12-01&origem=A%20B&x=%2F&x=2']) {
      const res = { redirect(status, url) {
        assert.equal(status, 308);
        assert.equal(url, '/cheques/controle' + suffix + query);
        return 'ok';
      } };
      assert.equal(redirect({ originalUrl: '/legado/cheques/controle' + suffix + query }, res), 'ok');
    }
  }
  const html = fs.readFileSync(path.join(root, 'views/legado/cheques/cheques.html'), 'utf8');
  assert.match(html, /href="\/cheques\/controle"/);
  assert.doesNotMatch(html, /href="\/legado\/cheques\/controle"/);
  const controle = fs.readFileSync(arquivoControle, 'utf8');
  assert.match(controle, /<a\b(?=[^>]*id="open-draft")(?=[^>]*href="\/cheques\/controle\/preparar")[^>]*>/);
  assert.match(controle, /<a\b(?=[^>]*id="back-to-control")(?=[^>]*href="\/cheques\/controle")[^>]*>/);
  assert.match(controle, /href="\/cheques\/controle\/localizar"/);
});

test('catálogo só exibe endereço canônico e preserva a personalização anterior', async () => {
  const file = path.join(root, 'src/services/sistema/sistemaAplicativos.service.js');
  const source = fs.readFileSync(file, 'utf8');
  const oldConfig = { rota: '/legado/cheques/controle', nome: 'Meus Cheques', categoria: 'Financeiro', visibilidade: 'secundario', favorito: true, ordem: 42 };
  const newConfig = { ...oldConfig, rota: '/cheques/controle', nome: 'Controle Novo', favorito: false };
  let configs = [oldConfig];
  const pool = { async query(sql) {
    return { rows: /SELECT rota,nome,categoria,visibilidade,favorito,ordem,atualizado_em/.test(sql) ? configs : [] };
  } };
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    require(name) { return name === '../../../db/connection' ? pool : require(name); },
    module: mod, __dirname: path.dirname(file), Buffer
  });
  let catalog = await mod.exports.getCatalog();
  assert.ok(catalog.find(app => app.rota === '/legado/cheques'));
  assert.ok(!catalog.find(app => app.rota === '/legado/cheques/controle'));
  assert.ok(!catalog.find(app => app.rota === '/cheques/controle/preparar'));
  assert.ok(!catalog.find(app => app.rota === '/cheques/controle/localizar'));
  assert.ok(!catalog.find(app => app.rota === '/legado/cheques/controle/preparar'));
  let entry = catalog.find(app => app.rota === '/cheques/controle');
  assert.ok(entry);
  assert.equal(entry.nome, oldConfig.nome);
  assert.equal(entry.favorito, true);
  assert.equal(entry.ordem, 42);
  assert.equal(entry.visibilidade, 'secundario');
  configs = [oldConfig, newConfig];
  catalog = await mod.exports.getCatalog();
  entry = catalog.find(app => app.rota === '/cheques/controle');
  assert.equal(entry.nome, newConfig.nome);
  assert.equal(entry.favorito, false);
});

