'use strict';

const path = require('node:path');
const { createHmac, createHash, randomInt } = require('node:crypto');
const { json } = require('express');

const sha = t => createHash('sha256').update(t).digest('hex');
const tabela = 'public.avn_treino_mobile_dispositivos';

// O segredo e o token ficam no servidor. A página recebe apenas o código de uso único.
function vinculos(pool, segredo) {
  if (typeof segredo !== 'string' || Buffer.byteLength(segredo) < 32) throw Error('Defina AVN_ALEXA_SEGREDO com pelo menos 32 bytes.');
  const pendentes = new Map();
  const chave = sistema => {
    const ids = [sistema?.application?.applicationId, sistema?.user?.userId, sistema?.device?.deviceId];
    if (ids.some(id => typeof id !== 'string' || !id)) throw Error('Identificação incompleta.');
    return createHmac('sha256', segredo).update(JSON.stringify(ids)).digest('base64url');
  };
  function codigo(token) {
    const hash = sha(token);
    for (const [pin, p] of pendentes) {
      if (p.ate <= Date.now()) pendentes.delete(pin);
      else if (p.hash === hash) return pin;
    }
    if (pendentes.size >= 50) throw Error('Muitas solicitações.');
    let pin;
    do { pin = String(randomInt(100000, 1000000)); } while (pendentes.has(pin));
    pendentes.set(pin, { hash, ate: Date.now() + 300000 });
    return pin;
  }
  async function vincular(pin, usuario) {
    const item = pendentes.get(pin);
    if (!item || item.ate <= Date.now() || !/^[1-9]\d*$/.test(String(usuario))
        || !Number.isSafeInteger(Number(usuario))) return false;
    pendentes.delete(pin);
    const { rowCount } = await pool.query(
      `INSERT INTO ${tabela} AS disp (usuario_id, token_hash, nome)
       SELECT id, $2, 'AVN-ALEXA:Treino AVN' FROM public.avn_usuario WHERE id=$1
       ON CONFLICT (token_hash) DO UPDATE SET usuario_id=EXCLUDED.usuario_id,
       revogado_em=NULL, criado_em=clock_timestamp(), ultimo_acesso=NULL
       WHERE disp.revogado_em IS NOT NULL AND disp.nome LIKE 'AVN-ALEXA:%'`,
      [usuario, item.hash]);
    return rowCount === 1;
  }
  async function verificar(token) {
    // A data de criação impede que um novo vínculo recupere o áudio do perfil anterior.
    const { rows } = await pool.query(
      `SELECT id,usuario_id,criado_em::text AS versao FROM ${tabela}
       WHERE token_hash=$1 AND revogado_em IS NULL AND nome LIKE 'AVN-ALEXA:%'`, [sha(token)]);
    const d = rows[0];
    return d ? sha([d.id,d.usuario_id,d.versao].join('|')) : null;
  }
  return { chave, codigo, vincular, verificar };
}

function pagina(app, { pool, requireAuth, origem, vinculo }) {
  const rota = '/avn-alexa/vincular';
  app.use(rota, requireAuth, (_req, res, next) => {
    res.set('Cache-Control','no-store').set('X-Frame-Options','DENY');
    next();
  });
  app.get(rota, (_req, res) => res.sendFile(path.join(__dirname, 'vincular.html')));
  app.get(rota + '/dados', async (_req, res) => {
    try {
      const [usuarios, aparelhos] = await Promise.all([
        pool.query('SELECT id,nome FROM public.avn_usuario ORDER BY nome,id'),
        pool.query(`SELECT id,usuario_id,criado_em FROM ${tabela}
                    WHERE revogado_em IS NULL AND nome LIKE 'AVN-ALEXA:%' ORDER BY id DESC`)
      ]);
      res.json({ usuarios: usuarios.rows, aparelhos: aparelhos.rows });
    } catch { res.sendStatus(503); }
  });
  app.post(rota, json({limit:'1kb'}), async (req, res) => {
    if (req.get('origin') !== origem || !req.is('application/json')) return res.sendStatus(403);
    const { codigo, usuario, revogar } = req.body || {};
    try {
      if (revogar !== undefined) {
        if (!/^[1-9]\d*$/.test(String(revogar))) return res.sendStatus(400);
        await pool.query(`UPDATE ${tabela} SET revogado_em=NOW()
                          WHERE id=$1 AND revogado_em IS NULL AND nome LIKE 'AVN-ALEXA:%'`, [revogar]);
      } else if (!await vinculo.vincular(codigo, usuario)) return res.sendStatus(400);
      res.sendStatus(204);
    } catch { res.sendStatus(503); }
  });
}
module.exports = { vinculos, pagina };
