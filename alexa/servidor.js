'use strict';

const { ExpressAdapter } = require('ask-sdk-express-adapter');
const { criarSkill } = require('./skill');
const { criarVoz } = require('./voz');
const { criarFaixas } = require('./faixas');
const { pagina, vinculos } = require('./vinculo');

function cliente(porta) {
  if (!/^\d+$/.test(String(porta)) || porta < 1 || porta > 65535) throw Error('Porta inválida.');
  const endereco = 'http://127.0.0.1:' + porta + '/api/avn/treinos-mobile/alexa/treino-dia';
  return async token => {
    const r = await fetch(endereco, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3500)
    });
    if (!r.ok) throw Error('Não foi possível consultar o AVN.');
    return r.json();
  };
}

function instalar(app, { requireAuth, pool, ffmpeg, env = process.env }) {
  const url = new URL(env.AVN_ALEXA_ORIGEM);
  const id = env.AVN_ALEXA_SKILL_ID;
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || !id?.startsWith('amzn1.ask.skill.'))
    throw Error('Confira a origem HTTPS e o ID da skill do AVN.');
  const origem = url.origin;
  const vinculo = vinculos(pool, env.AVN_ALEXA_SEGREDO);
  const voz = criarVoz(env.AVN_ALEXA_VOZ);
  const faixas = criarFaixas({ vinculo, voz, ffmpeg: ffmpeg || 'ffmpeg',
    musica: env.AVN_ALEXA_TRILHA_LOCAL || null });
  const skill = criarSkill({ id, origem, vinculo, faixas, consultar: cliente(env.PORT || 10000) });
  // O SDK valida a assinatura sobre o corpo original e o horário de cada requisição.
  const adapter = new ExpressAdapter(skill, true, true);
  app.post('/avn-alexa/skill', adapter.getRequestHandlers());
  app.get('/avn-alexa/audio/:id.mp3', faixas.servir);
  pagina(app, { pool, requireAuth, origem, vinculo });
  return { skill, faixas };
}
module.exports = { instalar, cliente };
