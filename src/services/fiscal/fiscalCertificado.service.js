'use strict';

const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { X509Certificate, createPrivateKey, randomBytes, sign, verify } = require('node:crypto');
const https = require('node:https');
const sax = require('sax');
const { cadeiaSefaz } = require('./fiscalSefazTrust');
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
    return !invalido && respostas === 1 && values.tpAmb === '2' && /^\d{3}$/.test(values.cStat || '') ? values.cStat : null;
  } catch { return null; }
}

// Mapeamento estrito: jamais repassar a mensagem de exceção, stack, corpo
// HTTP, conteúdo do PFX, segredo, IP ou informações da conexão.
const ERROS_CONEXAO = {
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: ['SEFAZ_TLS_CADEIA', 'Cadeia TLS da SEFAZ incompleta ou não confiável no servidor.'],
  UNABLE_TO_GET_ISSUER_CERT: ['SEFAZ_TLS_CADEIA', 'Certificado emissor da cadeia TLS da SEFAZ não encontrado.'],
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: ['SEFAZ_TLS_CADEIA', 'Certificado emissor da cadeia TLS da SEFAZ não encontrado na confiança local.'],
  SELF_SIGNED_CERT_IN_CHAIN: ['SEFAZ_TLS_CADEIA', 'Cadeia TLS da SEFAZ contém certificado não confiável.'],
  DEPTH_ZERO_SELF_SIGNED_CERT: ['SEFAZ_TLS_CADEIA', 'Certificado TLS da SEFAZ não é confiável.'],
  CERT_UNTRUSTED: ['SEFAZ_TLS_CADEIA', 'Cadeia TLS da SEFAZ não é confiável para este uso.'],
  CERT_SIGNATURE_FAILURE: ['SEFAZ_TLS_CADEIA', 'Falha na verificação da assinatura de um certificado da cadeia TLS.'],
  ERR_SSL_CERTIFICATE_VERIFY_FAILED: ['SEFAZ_TLS_CADEIA', 'Falhou a verificação de certificado durante a conexão TLS.'],
  ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE: ['SEFAZ_TLS_NEGOCIACAO', 'A negociação TLS não foi aceita pelo serviço remoto.'],
  ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR: ['SEFAZ_TLS_NEGOCIACAO', 'O serviço remoto informou erro interno na negociação TLS.'],
  ERR_SSL_WRONG_VERSION_NUMBER: ['SEFAZ_TLS_NEGOCIACAO', 'A negociação TLS retornou versão ou protocolo inválido.'],
  ERR_SSL_NO_SHARED_CIPHER: ['SEFAZ_TLS_NEGOCIACAO', 'Não houve conjunto criptográfico em comum na negociação TLS.'],
  CERT_HAS_EXPIRED: ['SEFAZ_TLS_VIGENCIA', 'Certificado na cadeia TLS da SEFAZ está vencido.'],
  CERT_NOT_YET_VALID: ['SEFAZ_TLS_VIGENCIA', 'Certificado na cadeia TLS da SEFAZ ainda não está válido.'],
  CERT_REVOKED: ['SEFAZ_TLS_REVOGADO', 'Certificado na cadeia TLS foi identificado como revogado.'],
  ERR_TLS_CERT_ALTNAME_INVALID: ['SEFAZ_TLS_NOME', 'Identidade TLS da SEFAZ não corresponde ao domínio esperado.'],
  ERR_SSL_TLSV1_ALERT_UNKNOWN_CA: ['SEFAZ_TLS_CLIENTE', 'A conexão TLS recebeu alerta de autoridade certificadora desconhecida.'],
  ERR_SSL_SSLV3_ALERT_BAD_CERTIFICATE: ['SEFAZ_TLS_CLIENTE', 'A conexão TLS recebeu alerta de certificado rejeitado.'],
  ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED: ['SEFAZ_TLS_CLIENTE', 'A conexão TLS recebeu alerta de certificado de cliente obrigatório.'],
  ERR_SSL_SSLV3_ALERT_CERTIFICATE_EXPIRED: ['SEFAZ_TLS_CLIENTE', 'A conexão TLS recebeu alerta de certificado vencido.'],
  ERR_SSL_TLSV1_ALERT_CERTIFICATE_EXPIRED: ['SEFAZ_TLS_CLIENTE', 'A conexão TLS recebeu alerta de certificado vencido.'],
  ERR_SSL_SSLV3_ALERT_CERTIFICATE_REVOKED: ['SEFAZ_TLS_CLIENTE', 'A conexão TLS recebeu alerta de certificado revogado.'],
  ERR_OSSL_EVP_UNSUPPORTED: ['SEFAZ_TLS_PFX', 'O runtime TLS não suporta um algoritmo do PFX ou da conexão.'],
  ERR_OSSL_PKCS12_MAC_VERIFY_FAILURE: ['SEFAZ_TLS_PFX', 'O runtime TLS não conseguiu verificar o PFX.'],
  ENOTFOUND: ['SEFAZ_DNS', 'O servidor não conseguiu localizar o domínio oficial da SEFAZ.'],
  EAI_AGAIN: ['SEFAZ_DNS', 'Falha temporária na resolução DNS da SEFAZ.'],
  ECONNREFUSED: ['SEFAZ_CONEXAO', 'A conexão com a SEFAZ foi recusada.'],
  ECONNRESET: ['SEFAZ_CONEXAO', 'A conexão com a SEFAZ foi encerrada inesperadamente.'],
  ETIMEDOUT: ['SEFAZ_TIMEOUT', 'Tempo limite de conexão com a SEFAZ.'],
  EHOSTUNREACH: ['SEFAZ_CONEXAO', 'Servidor SEFAZ inacessível pela rede.'],
  ENETUNREACH: ['SEFAZ_CONEXAO', 'Rede para a SEFAZ inacessível.'],
};
function erroConexao(e) {
  const code = typeof e?.code === 'string' ? e.code : '';
  const info = Object.hasOwn(ERROS_CONEXAO, code) ? ERROS_CONEXAO[code] : null;
  if (info) return erro(info[0], info[1] + ' (' + code + ')', 502);
  // Alguns erros OpenSSL em Node têm mensagem sem código estável. Somente
  // reconhecemos expressões conhecidas; nunca ecoamos o conteúdo recebido.
  const mensagem = typeof e?.message === 'string' ? e.message : '';
  if (/mac verify failure|unsupported.*(pkcs12|algorithm)|PKCS12 routines/i.test(mensagem)) {
    return erro('SEFAZ_TLS_PFX', 'O runtime TLS não conseguiu carregar o PFX para a conexão.', 502);
  }
  return erro('SEFAZ_CONEXAO_DESCONHECIDA', 'Falha não classificada na conexão segura com a SEFAZ. A emissão continua bloqueada.', 502);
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
    const fail = (diagnostico) => {
      if (fim) return;
      fim = true; clearTimeout(timer);
      reject(diagnostico || erro('SEFAZ_CONEXAO_DESCONHECIDA', 'Falha não classificada na conexão segura com a SEFAZ.', 502));
    };
    let ca;
    try { ca = cadeiaSefaz(); }
    catch { return fail(erro('SEFAZ_CA_CONFIGURACAO', 'Não foi possível confirmar a integridade dos certificados públicos da SVRS no servidor.', 502)); }
    let request;
    try {
      request = https.request(URL_HOMOLOGACAO, {
        method: 'POST', pfx: req.pfx, passphrase: req.password,
        ca, allowPartialTrustChain: false,
        rejectUnauthorized: true, minVersion: 'TLSv1.2', agent: false,
        headers: { 'Content-Type': 'application/soap+xml; charset=UTF-8; action="' + req.soapAction + '"',
          'SOAPAction': req.soapAction, 'Content-Length': body.length },
      }, res => {
        const partes = []; let total = 0;
        res.on('error', e => fail(erroConexao(e)));
        res.on('aborted', () => fail(erro('SEFAZ_RESPOSTA_INTERROMPIDA', 'A SEFAZ interrompeu a resposta.', 502)));
        res.on('data', c => {
          total += c.length;
          if (total > MAX_RESPOSTA) {
            fail(erro('SEFAZ_RESPOSTA_GRANDE', 'A resposta da SEFAZ excedeu o limite permitido.', 502));
            res.destroy(); request.destroy();
          } else if (!fim) partes.push(c);
        });
        res.on('end', () => {
          if (fim) return;
          const status = Number.isInteger(res.statusCode) && res.statusCode >= 100 && res.statusCode <= 599 ? res.statusCode : null;
          if (status !== 200) return fail(erro('SEFAZ_HTTP', status === null ? 'Resposta HTTP inválida da SEFAZ.' :
            'A SEFAZ respondeu HTTP ' + status + ' em homologação. O conteúdo da resposta não será exibido.', 502));
          const xml = Buffer.concat(partes).toString('utf8');
          // Impede confundir ambiente ou resposta de outro serviço.
          const cStat = validarResposta(xml);
          if (!cStat) return fail(erro('SEFAZ_RESPOSTA_INVALIDA', 'A SEFAZ respondeu HTTP 200, mas o XML de status em homologação não passou na validação.', 502));
          // Entrega à biblioteca somente o status efetivamente validado. Aceita
          // prefixos XML e não confunde outro cStat fora de retConsStatServ.
          const respostaValidada = '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body>' +
            '<retConsStatServ xmlns="http://www.portalfiscal.inf.br/nfe"><tpAmb>2</tpAmb><cStat>' + cStat +
            '</cStat></retConsStatServ></soap:Body></soap:Envelope>';
          fim = true; clearTimeout(timer); resolve({ xml: respostaValidada, statusCode: 200 });
        });
      });
      request.on('error', e => fail(erroConexao(e)));
      timer = setTimeout(() => {
        fail(erro('SEFAZ_TIMEOUT', 'Tempo limite de 12 segundos na consulta à SEFAZ.', 502));
        request.destroy();
      }, 12000);
      request.end(body);
    } catch (e) {
      fail(erroConexao(e));
      request?.destroy();
    }
  });
}

function criarServico({ obterEmitente, arquivo = ARQUIVO, obterSenha = () => process.env[SENHA],
  agora = () => new Date(), enviar = enviarStatus, enviarNfe = require('./fiscalSefazAutorizacao').enviarRequisicao } = {}) {
  async function configuracao() {
    let arquivoPresente = false;
    try { const st = await fs.stat(arquivo); arquivoPresente = st.isFile() && st.size > 0 && st.size <= MAX_ARQUIVO; } catch {}
    const senha = obterSenha();
    const senhaPresente = typeof senha === 'string' && senha.length > 0 && senha.length <= 1024 && !/[\r\n\0]/.test(senha);
    return { configurado: arquivoPresente && senhaPresente, arquivoPresente, senhaPresente,
      ambiente: 'homologacao', emissaoHabilitada: false };
  }
  async function executar(consultarSefaz = false, assinar = null, operacaoNfe = null) {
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
      if (assinar) {
        const ambiente=assinar.ambiente || '2';
        if (!['1','2'].includes(ambiente)) throw erro('XML_BLOQUEADO','Ambiente inválido.');
        // Entrada exclusivamente do gerador local. Nunca assina XML enviado pelo navegador.
        if (assinar.cnpj !== emitente.cnpj ||
            !/^<\?xml version="1\.0" encoding="UTF-8"\?><NFe xmlns="http:\/\/www\.portalfiscal\.inf\.br\/nfe"><infNFe versao="4\.00" Id="NFe\d{44}">/.test(assinar.xml) ||
            !new RegExp('<ide>[\\s\\S]*?<mod>55</mod>[\\s\\S]*?<tpAmb>'+ambiente+'</tpAmb>[\\s\\S]*?</ide>').test(assinar.xml) ||
            !assinar.xml.includes('<emit><CNPJ>' + cnpj + '</CNPJ>') ||
            /<Signature\b|<protNFe\b|<!DOCTYPE|<!ENTITY/.test(assinar.xml)) {
          throw erro('XML_BLOQUEADO', 'Somente XML local do emitente e do ambiente solicitado pode ser assinado.');
        }
        try {
          const assinatura = require('./fiscalXmlAssinatura');
          const xml = assinatura.assinar(assinar.xml, key, cert.toString());
          if (!assinatura.verificar(xml, cert.toString())) throw new Error('Assinatura inválida');
          return xml;
        } catch { throw erro('XML_ASSINATURA', 'Não foi possível assinar e verificar o XML localmente.'); }
      }
      if (operacaoNfe) {
        // Exclusivo ao serviço de autorização local, nunca recebe XML do navegador.
        const sefaz = require('./fiscalSefazAutorizacao');
        if (operacaoNfe.cnpj !== cnpj || !sefaz.chaveValida(operacaoNfe.chave,cnpj)) throw erro('XML_BLOQUEADO','Chave fiscal inválida.');
        const req = { ambiente:operacaoNfe.ambiente || '2',tipo:operacaoNfe.tipo,cnpj,chave:operacaoNfe.chave,lote:operacaoNfe.lote,xml:operacaoNfe.xml,certPem:cert.toString() };
        sefaz.montarRequisicao(req);
        return await enviarNfe({ ...req,pfx,password:senha });
      }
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
  return { configuracao, validar: () => executar(), consultarSefaz: () => executar(true), assinarXmlHomologacao: (xml, cnpj) => executar(false, { xml, cnpj }),
    enviarNfeHomologacao: operacao => executar(false,null,{...operacao,ambiente:'2'}),
    assinarXmlProducao: (xml,cnpj) => executar(false,{xml,cnpj,ambiente:'1'}),
    enviarNfeProducao: operacao => executar(false,null,{...operacao,ambiente:'1'}) };
}
module.exports = { criarServico, CertificadoError, cnpjDoCertificado, enviarStatus, ARQUIVO, SENHA, URL_HOMOLOGACAO };
