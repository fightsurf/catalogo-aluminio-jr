'use strict';

// Clientes e vendedores aparecem juntos na projeção FAVORECIDOS. Os dois
// escritores precisam reservar IDs no mesmo espaço e na mesma ordem de locks.
// 78219401 também protege a preparação inicial do cadastro de vendedores.
// O chamador mantém BEGIN/COMMIT/ROLLBACK na sua transação de criação.
async function reservarId(client) {
  await client.query('SELECT pg_advisory_xact_lock(78219401)');
  const existe = await client.query("SELECT to_regclass('public.vendedores') IS NOT NULL AS vendedores");
  const vendedores = existe.rows[0]?.vendedores === true;
  await client.query(vendedores
    ? 'LOCK TABLE public.clientes, public.vendedores IN SHARE ROW EXCLUSIVE MODE'
    : 'LOCK TABLE public.clientes IN SHARE ROW EXCLUSIVE MODE');
  const result = await client.query(`SELECT GREATEST(
    COALESCE((SELECT max(id) FROM public.clientes),0),
    ${vendedores ? 'COALESCE((SELECT max(id) FROM public.vendedores),0)' : '0'},
    COALESCE((SELECT max(favorecido) FROM erp_legado.favorecidos_origem),0)
  ) + 1 AS id`);
  return result.rows[0].id;
}

module.exports = { reservarId };
