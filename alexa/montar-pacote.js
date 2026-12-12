'use strict';
const fs = require('node:fs');
const path = require('node:path');
const url = new URL(process.env.AVN_ALEXA_ORIGEM);
if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash || url.hostname === 'example.com')
  throw Error('Defina AVN_ALEXA_ORIGEM com a origem HTTPS pública do AVN.');
const pasta = path.join(__dirname, 'build', 'skill-package');
fs.cpSync(path.join(__dirname, 'skill-package'), pasta, {recursive:true});
const pacote = require('./skill-package/skill.json');
const endpoint = pacote.manifest.apis.custom.endpoint;
endpoint.uri = url.origin + '/avn-alexa/skill';
if (process.env.AVN_ALEXA_CERTIFICADO === 'Wildcard') endpoint.sslCertificateType = 'Wildcard';
fs.writeFileSync(path.join(pasta, 'skill.json'), JSON.stringify(pacote, null, 2) + '\n');
console.log('Pacote local para desenvolvimento em', pasta);
