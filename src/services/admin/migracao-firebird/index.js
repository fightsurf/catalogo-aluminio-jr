'use strict';

let singleton;
function getService() {
  if (singleton) return singleton;
  const pool = require('../../../../db/connection');
  const contract = require('./contrato.json');
  const { criarConsulta } = require('./http');
  const { criarFonte } = require('./source');
  const { createStore } = require('./storage');
  const { createService } = require('./service');
  const store = createStore({ pool, contract, limitBytes: 650000000 });
  const source = criarFonte({ consultar: criarConsulta(), contrato: contract });
  singleton = createService({ pool, store, source, contract });
  return singleton;
}
module.exports = { getService, startWorker: () => getService().startWorker() };
