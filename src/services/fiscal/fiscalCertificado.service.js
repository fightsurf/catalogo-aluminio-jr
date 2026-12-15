'use strict';

const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { X509Certificate, createPrivateKey, randomBytes, sign, verify } = require('node:crypto');
const https = require('node:https');
const sax = require('sax');
const { getSefazUrl, StatusServicoUseCase } = require('@brasil-fiscal/nfe');

const ARQUIVO = '/etc/secrets/fiscal-a1.pfx.b64';
const SENHA = 'FISCAL_A1_SENHA';
const URL_HOMOLOGACAO = 'https://nfe-homologacao.svrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx';
const ACAO_STATUS = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4/nfeStatusServicoNF';
const XML_STATUS = '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">' +
  '<soap:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4">' +
  '<consStatServ versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>2</tpAmb><cUF>25</cUF><xServ>STATUS</xServ></consStatServ>' +
  '</nfeDadosMsg></soap:Body></soap:Envelope>';
const MAX_ARQUIVO = 256 * 1024;
const MAX_RESPOSTA = 128 * 1024;
const DIA = 86400000;
class CertificadoError extends Error {
  constructor(codigo, message, status = 422) { super(message); this.codigo = codigo; this.status = status; }
}
const erro = (codigo, mensagem, status) => new CertificadoError(codigo, mensagem, status);

// Leitura DER restrita à extensão subjectAltName e ao otherName de CNPJ (ICP-Brasil).
// Não usa CN, CPF do responsável ou busca por sequência de dígitos no certificado.
function tlv(buf, pos, fim) {
  if (pos + 2 > fim) throw new Error('DER inválido');
  const tag = buf[pos++]; let len = buf[pos++];
  if ((tag & 31) === 31) throw new Error('DER não suportado');
  if (len & 128) {
    const n = len & 127;
    if (!n || n > 4 || pos + n > fim || buf[pos] === 0) throw new Error('DER inválido');
    len = 0; for (let i = 0; i < n; i++) len = len * 256 + buf[pos++];
    if (len < 128) throw new Error('DER inválido');
  }
  if (pos + len > fim) throw new Error('DER inválido');
  return { tag, start: pos, end: pos + len, value: buf.subarray(pos, pos + len) };
}
function filhos(buf, parent) {
  const list = []; let p = parent.start;
  while (p < parent.end) { const item = tlv(buf, p, parent.end); list.push(item); p = item.end; }
  return list;
}
function raiz(buf, tag) {
  const node = tlv(buf, 0, buf.length);
  if (node.tag !== tag || node.end !== buf.length) throw new Error('DER inválido');
  return node;
}
function cnpjDoCertificado(cert) {
  try {
    const der = cert.raw, tbs = filhos(der, raiz(der, 0x30))[0];
    if (tbs?.tag !== 0x30) return null;
    const ext = filhos(der, tbs).filter(n => n.tag === 0xa3);
    if (ext.length !== 1) return null;
    const [seq] = filhos(der, ext[0]);
    if (seq?.tag !== 0x30) return null;
    const san = filhos(der, seq).filter(n => {
      const [oid] = filhos(der, n); return oid?.tag === 6 && oid.value.toString('hex') === '551d11';
    });
    if (san.length !== 1) return null;
    const oct = filhos(der, san[0]).at(-1);
    if (oct?.tag !== 4) return null;
    const names = oct.value;
    const found = [];
    for (const gn of filhos(names, raiz(names, 0x30))) {
      if (gn.tag !== 0xa0) continue;
      const [oid, explicit, ...rest] = filhos(names, gn);
      if (oid?.tag !== 6 || oid.value.toString('hex') !== '604c010303') continue;
      if (rest.length || explicit?.tag !== 0xa0) return null;
      const [value, ...extra] = filhos(names, explicit);
      if (extra.length || !value || ![4, 12, 19, 22].includes(value.tag) || value.value.length !== 14) return null;
      const cnpj = value.value.toString('latin1');
      if (!/^\d{14}$/.test(cnpj)) return null;
      found.push(cnpj);
    }
    return found.length === 1 ? found[0] : null;
  } catch { return null; }
}

function extrairPfx(pfx, senha) {
  return new Promise((resolve, reject) => {
    // Senha por descritor de arquivo; nunca em argv, shell ou logs.
    const child = spawn('openssl', ['pkcs12', '-clcerts', '-nodes', '-passin', 'fd:3'], {
      stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
    });
    const chunks = []; let total = 0, encerrou = false;
    function falhar() {
      if (encerrou) return;
      encerrou = true; clearTimeout(timer); child.kill('SIGKILL');
      for (const c of chunks) c.fill(0);
      reject(erro('PFX_INVALIDO', 'Não foi possível abrir o A1. Confira o arquivo, a senha e a compatibilidade PKCS#12.'));
    }
    const timer = setTimeout(falhar, 6000);
    child.on('error', falhar);
    child.stdin.on('error', falhar);
    child.stdio[3].on('error', falhar);
    child.stdout.on('error', falhar);
    child.stdout.on('data', c => {
      if (encerrou) { c.fill(0); return; }
      total += c.length; chunks.push(c);
      if (total > MAX_ARQUIVO) falhar();
    });
    child.on('close', code => {
      if (encerrou) return;
      if (code !== 0) return falhar();
      clearTimeout(timer); encerrou = true;
      const output = Buffer.concat(chunks);
      chunks.forEach(c => c.fill(0));
      try {
        const str = output.toString('utf8');
        const keys = str.match(/-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA )?PRIVATE KEY-----/g) || [];
        const certs = str.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || [];
        if (keys.length !== 1 || certs.length !== 1) throw new Error('PFX ambíguo');
        resolve({ cert: new X509Certificate(certs[0]), key: createPrivateKey(keys[0]) });
      } catch { reject(erro('PFX_INVALIDO', 'O arquivo deve conter um certificado de titular e uma única chave privada.')); }
      finally { output.fill(0); }
    });
    child.stdin.end(pfx);
    child.stdio[3].end(senha + '\n');
  });
}

function validarResposta(xml) {
  const nsNfe = 'http://www.portalfiscal.inf.br/nfe';
  const nsSoap = 'http://www.w3.org/2003/05/soap-envelope';
  const parser = sax.parser(true, { xmlns: true, trim: true });
  const stack = [], values = {};
  let respostas = 0, invalido = false, campo = null;
  parser.ondoctype = () => { invalido = true; };
  parser.onerror = () => { invalido = true; };
  parser.onopentag = node => {
    const pai = stack.at(-1);
    if (campo) invalido = true;
    stack.push(node);
    if (node.local === 'retConsStatServ' && node.uri === nsNfe) {
      if (!stack.some(n => n.local === 'Body' && n.uri === nsSoap)) invalido = true;
      respostas++;
    }
    if (pai?.local === 'retConsStatServ' && pai.uri === nsNfe &&
        ['tpAmb', 'cStat'].includes(node.local) && node.uri === nsNfe) {
      if (Object.hasOwn(values, node.local)) invalido = true;
      campo = node.local; values[campo] = '';
    }
    if (stack.length > 64) throw Error('Resposta profunda');
  };
  parser.ontext = texto => { if (campo) values[campo] += texto; };
  parser.oncdata = () => { invalido = true; };
  parser.onclosetag = () => {
    const node = stack.pop();
    if (node.local === campo) campo = null;
  };
  try {
    parser.write(xml).close();
    return !invalido && respostas === 1 && values.tpAmb === '2' && /^\d{3}$/.test(values.cStat || '');
  } catch { return false; }
}

// Transporte exclusivo para consulta de status. Sem URL fornecida pelo usuário,
// sem redirecionamentos, sem bypass TLS e com limite de tempo/tamanho.
function enviarStatus(req) {
  if (req.url !== URL_HOMOLOGACAO || req.soapAction !== ACAO_STATUS || req.xml !== XML_STATUS) {
    return Promise.reject(erro('CONSULTA_BLOQUEADA', 'Somente o status da NF-e em homologação da Paraíba é permitido.'));
  }
  return new Promise((resolve, reject) => {
    const body = Buffer.from(req.xml, 'utf8');
    let fim = false, timer;
    const fail = () => {
      if (fim) return;
      fim = true; clearTimeout(timer);
      reject(erro('SEFAZ_INDISPONIVEL', 'Não foi possível consultar a SEFAZ de homologação com TLS válido. Confira a conexão e tente novamente.', 502));
    };
    const request = https.request(URL_HOMOLOGACAO, {
      method: 'POST', pfx: req.pfx, passphrase: req.password,
      rejectUnauthorized: true, minVersion: 'TLSv1.2', agent: false,
      headers: { 'Content-Type': 'application/soap+xml; charset=UTF-8; action="' + req.soapAction + '"',
        'SOAPAction': req.soapAction, 'Content-Length': body.length },
    }, res => {
      const partes = []; let total = 0;
      res.on('error', fail); res.on('aborted', fail);
      res.on('data', c => {
        total += c.length;
        if (total > MAX_RESPOSTA) { fail(); res.destroy(); request.destroy(); }
        else if (!fim) partes.push(c);
      });
      res.on('end', () => {
        if (fim) return;
        const xml = Buffer.concat(partes).toString('utf8');
        // Impede confundir ambiente ou resposta de outro serviço.
        if (res.statusCode !== 200 || !validarResposta(xml)) return fail();
        fim = true; clearTimeout(timer); resolve({ xml, statusCode: 200 });
      });
    });
    request.on('error', fail);
    timer = setTimeout(() => { fail(); request.destroy(); }, 12000);
    request.end(body);
  });
}

function criarServico({ obterEmitente, arquivo = ARQUIVO, obterSenha = () => process.env[SENHA],
  agora = () => new Date(), enviar = enviarStatus } = {}) {
  async function configuracao() {
    let arquivoPresente = false;
    try { const st = await fs.stat(arquivo); arquivoPresente = st.isFile() && st.size > 0 && st.size <= MAX_ARQUIVO; } catch {}
    const senha = obterSenha();
    const senhaPresente = typeof senha === 'string' && senha.length > 0 && senha.length <= 1024 && !/[\r\n\0]/.test(senha);
    return { configurado: arquivoPresente && senhaPresente, arquivoPresente, senhaPresente,
      ambiente: 'homologacao', emissaoHabilitada: false };
  }
  async function executar(consultarSefaz = false) {
    const config = await configuracao();
    if (!config.configurado) throw erro('CERTIFICADO_AUSENTE', 'Configure o arquivo secreto e a senha do A1 no Render.', 409);
    const emitente = await obterEmitente();
    if (!/^\d{14}$/.test(emitente?.cnpj || '') || emitente?.endereco?.uf !== 'PB') throw erro('EMITENTE_PENDENTE', 'Cadastre o CNPJ e a UF PB do emitente antes de testar.', 409);
    let pfx;
    try {
      const src = await fs.readFile(arquivo);
      let b64;
      try {
        if (src.length > MAX_ARQUIVO) throw erro('PFX_INVALIDO', 'Arquivo secreto maior que o limite.');
        b64 = src.toString('ascii').trim();
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) throw erro('PFX_INVALIDO', 'O arquivo secreto deve conter o PFX em Base64.');
        pfx = Buffer.from(b64, 'base64');
        if (pfx.toString('base64') !== b64) throw erro('PFX_INVALIDO', 'O Base64 do arquivo secreto é inválido.');
      } finally { src.fill(0); }
      const senha = obterSenha();
      const { cert, key } = await extrairPfx(pfx, senha);
      const cnpj = cnpjDoCertificado(cert);
      if (!cnpj) throw erro('CNPJ_NAO_IDENTIFICADO', 'CNPJ do titular não encontrado no atributo ICP-Brasil do certificado.');
      if (cnpj !== emitente.cnpj) throw erro('CNPJ_DIVERGENTE', 'O CNPJ do titular não coincide com o cadastro fiscal do emitente.');
      const instante = agora(), inicio = new Date(cert.validFrom), vencimento = new Date(cert.validTo);
      if (!Number.isFinite(+inicio) || !Number.isFinite(+vencimento) || +instante < +inicio || +instante >= +vencimento) {
        throw erro('FORA_DA_VALIDADE', 'O certificado ainda não está válido ou está vencido.');
      }
      if (cert.ca || key.asymmetricKeyType !== 'rsa' || key.asymmetricKeyDetails.modulusLength < 2048 || !cert.checkPrivateKey(key)) throw erro('CHAVE_INVALIDA', 'A chave RSA não corresponde ao certificado do titular.');
      const desafio = randomBytes(32);
      const assinatura = sign('sha256', desafio, key);
      if (!verify('sha256', desafio, cert.publicKey, assinatura)) throw erro('ASSINATURA_INVALIDA', 'O teste de assinatura local falhou.');
      const resultado = { ...config, cnpjConfere: true, senhaValida: true, assinaturaLocal: true,
        validoDe: inicio.toISOString(), validoAte: vencimento.toISOString(), diasParaVencer: Math.floor((vencimento - instante) / DIA),
        validadoEm: instante.toISOString(), cadeiaRevogacaoVerificada: false, sefaz: null };
      if (!consultarSefaz) return resultado;
      if (getSefazUrl('PB', 'homologacao', 'NFeStatusServico') !== URL_HOMOLOGACAO) throw erro('CONSULTA_BLOQUEADA', 'Endereço de homologação não coincide com o autorizado.');
      try {
        const status = await new StatusServicoUseCase({
          certificate: { load: async () => ({ pfx, password: senha }) },
          transport: { send: enviar }, environment: 'homologation',
        }).execute({ uf: 'PB', modelo: '55' });
        if (!/^\d{3}$/.test(status.cStat)) throw new Error('Status inválido');
        resultado.sefaz = { cStat: status.cStat, emOperacao: status.cStat === '107', consultadoEm: agora().toISOString() };
      } catch (e) {
        if (e instanceof CertificadoError) throw e;
        throw erro('SEFAZ_INDISPONIVEL', 'Não foi possível obter o status da SEFAZ em homologação. A emissão permanece bloqueada.', 502);
      }
      return resultado;
    } finally { pfx?.fill(0); }
  }
  return { configuracao, validar: () => executar(), consultarSefaz: () => executar(true) };
}
module.exports = { criarServico, CertificadoError, cnpjDoCertificado, enviarStatus, ARQUIVO, SENHA, URL_HOMOLOGACAO };
