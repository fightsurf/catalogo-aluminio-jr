'use strict';
const sharp = require('sharp');
const V = require('./avn-treinos-validacao');
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PIXELS = 30_000_000;
const formats = {
  gif: {ext:'gif', mime:'image/gif', tipo:'gif'},
  png: {ext:'png', mime:'image/png', tipo:'imagem'},
  jpeg: {ext:'jpg', mime:'image/jpeg', tipo:'imagem'},
  webp: {ext:'webp', mime:'image/webp', tipo:'imagem'}
};

// O arquivo original é armazenado sem conversão: não perde os quadros do GIF.
async function salvarMidia(buffer, upload = (...args) => require('../cloudflare/cloudflareR2.service').uploadBuffer(...args)) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw V.erro('Selecione ou cole uma imagem.');
  if (buffer.length > MAX_BYTES) throw V.erro('Arquivo maior que 10 MB.', 413);
  let meta;
  try {
    meta = await sharp(buffer, {animated:true, limitInputPixels:MAX_PIXELS, failOn:'error'}).metadata();
  } catch (_) {
    throw V.erro('Imagem inválida, danificada ou muito grande.');
  }
  const format = formats[meta.format];
  if (!format) throw V.erro('Use uma imagem PNG, JPEG, WebP ou GIF.', 415);
  const pixels = meta.width * (meta.pageHeight || meta.height) * (meta.pages || 1);
  if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > MAX_PIXELS) {
    throw V.erro('Imagem muito grande (incluindo os quadros da animação).', 413);
  }
  // A leitura dos pixels verifica que a imagem é decodificável. O resultado é descartado.
  try {
    await sharp(buffer, {animated:true, limitInputPixels:MAX_PIXELS, failOn:'error'}).raw().toBuffer();
  } catch (_) {
    throw V.erro('A imagem está danificada ou não pode ser lida.');
  }
  let url;
  try {
    const result = await upload(buffer, {pasta:'avn-exercicios', nome:'exercicio.'+format.ext, contentType:format.mime});
    url = V.midiaUrl(result?.url);
    if (!url) throw new Error('O armazenamento não retornou uma URL.');
  } catch (_) {
    throw V.erro('Não foi possível salvar a imagem no armazenamento permanente. Tente novamente.', 502);
  }
  return {midia_url:url, midia_tipo:format.tipo};
}

module.exports = {salvarMidia, MAX_BYTES};
