'use strict';

function mesmaOrigemCadastro(req, res, next) {
  const origin = req.get('origin');
  if (origin) {
    try {
      if (new URL(origin).host !== req.get('host')) return res.status(403).json({ erro: 'Origem não autorizada.' });
    } catch (_) {
      return res.status(403).json({ erro: 'Origem inválida.' });
    }
  }
  if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ erro: 'Origem não autorizada.' });
  // Desativação e reativação não recebem corpo nas telas existentes.
  if (['POST', 'PUT'].includes(req.method) && !req.is('application/json')) return res.status(415).json({ erro: 'Envie JSON.' });
  return next();
}

module.exports = { mesmaOrigemCadastro };
