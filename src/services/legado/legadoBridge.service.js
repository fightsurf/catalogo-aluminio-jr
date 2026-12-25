'use strict';

// Compatibilidade com os consumidores antigos: somente PostgreSQL.
// Nunca recorrer à API da fábrica quando uma operação não estiver migrada.
async function request(method, path, { query = {}, body } = {}) {
  const local = await require('./postgres-leitura/dispatcher').dispatch(method, path, { query, body });
  if (local !== undefined) return local;
  throw Object.assign(new Error('Operação ainda não implementada no PostgreSQL.'), {
    status: 501, statusCode: 501, code: 'POSTGRES_OPERACAO_NAO_IMPLEMENTADA'
  });
}

async function get(path, query = {}) {
  return request('GET', path, { query });
}

async function post(path, body = {}, query = {}) {
  return request('POST', path, { query, body });
}

async function put(path, body = {}, query = {}) {
  return request('PUT', path, { query, body });
}

async function patch(path, body = {}, query = {}) {
  return request('PATCH', path, { query, body });
}

async function del(path, query = {}) {
  return request('DELETE', path, { query });
}

module.exports = {
  get,
  post,
  put,
  patch,
  delete: del
};
