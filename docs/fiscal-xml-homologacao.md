# Ensaio de XML assinado da NF-e 55 (homologação)

Esta etapa é local e administrativa. Não usa o autorizador, não grava NF-e, não reserva/incrementa a numeração, não calcula tributos definitivos nem converge automaticamente perfis históricos. Nenhum protocolo é produzido.

## Escopo inicial

Emitente PB, CRT 1 e IBS/CBS no Simples, vigência definida, série e número inicial de teste explícitos. Venda normal interna ou interestadual, até 100 itens com vínculo explícito, total reconciliado, destinatário brasileiro com documento, IE (quando aplicável), endereço e município identificado no pedido. O operador digita as classificações do ensaio; não são copiadas automaticamente de outra operação. O cenário usa CSOSN 102, IPI 99/cEnq 999, PIS/COFINS 49 zerados, SEM GTIN, unidade comercial igual à tributável e sem grupo IBS/CBS ou ST, descontos, acréscimos, frete cobrado ou intermediador. Pagamento simples. Esses dados são apenas uma simulação técnica, não regra fiscal aprovada; outras operações e regimes continuam fora do escopo.

A revisão SHA-256 vincula a prévia ao pedido e à configuração relidos no servidor (não é uma autorização fiscal). XML e assinatura são gerados apenas no servidor, usando A1 já armazenado como segredo. A assinatura XMLDSig usa xml-crypto 6.4.0 com C14N e RSA-SHA1 conforme o leiaute NF-e; o certificado e a assinatura são verificados localmente; cadeia de confiança do titular e revogação não são verificadas. O XML assinado não deve ser transmitido ou utilizado em escrituração/circulação.

## Schema

Pacote oficial SVRS PL_010i_v1.02, publicado em 07/12/2026 (NT 2025.002 v1.60 / NT 2026.011).
Fonte: https://dfe-portal.svrs.rs.gov.br/NFe/Documentos
Download: https://dfe-portal.svrs.rs.gov.br/NFE/DownloadArquivoEstatico/?sistema=NFE&tipoArquivo=2&nomeArquivo=PL_010i_v1.02.zip
SHA-256 do ZIP: 47816c411efac8b585e98d2f7526e9ccf30c96aa4824599f3684270adaf5f25b.
Os cinco arquivos da pasta NFe foram comparados byte a byte com @brasil-fiscal/nfe 2.0.9. Os hashes são verificados antes de validar via libxml2/WASM (xmllint-wasm 5.2.0), sem rede. Divergência de schema ou falha de validação bloqueia o download.

## Teste
`npm run test:fiscal` no repositório. Os testes usam certificado A1 local artificial e não realizam transmissão. Após deploy, selecione um pedido e gere o ensaio apenas se os campos estiverem conferidos. Exporte o XML para conferência; não autorize nem faça DANFE fiscal com ele.
