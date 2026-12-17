# Autorização experimental de NF-e — somente homologação PB/SVRS

## Limites
- Ambiente 2, modelo 55, CNPJ do emitente PB conferido pelo A1. Não há endpoint de produção nem fallback.
- Cenário técnico CRT 1/IBS-CBS no Simples, campos fiscais revisados para o ensaio; não equivale a regra tributária aprovada.
- Use destinatário conhecido, com dados fiscais conferidos. Não transmita CPF/CNPJ de teste inventado. Os testes automatizados usam certificado e destinatários artificiais e não acessam a SEFAZ real.
- O botão antigo continua gerando XML exclusivamente local, sem reserva. A preparação de autorização é uma ação separada, com outro texto no XML e número reservado apenas no banco de homologação.
- A reserva é monotônica por CNPJ/série dentro do módulo. A série e o número inicial devem ser exclusivos/compatíveis com outras ferramentas de homologação; não há sincronização de números externos.
- Um pedido não terá outra tentativa enquanto houver uma preparada, incerta, em envio ou autorizada. Rejeições conclusivas podem ser corrigidas com novos campos; número e registro anteriores não são reutilizados. Descartar só antes de transmitir.
- A tentativa é marcada como enviada/em andamento antes de iniciar a rede. Após timeout, reinício, HTTP inválido, duplicidade ou retorno inconclusivo, consulte a chave (intervalo mínimo de 35 s). Não existe reenvio automático. Sem resultado conclusivo, exige investigação manual.
- Autorização somente para cStat 100/150 com ambiente, lote, chave, número do protocolo e digest compatíveis. Não presume autorização de cStat 104, 107, ou HTTP 200. A verificação local do A1 não verifica cadeia/revogação do titular; TLS valida servidor e usa A1.
- O banco registra XML assinado, dados da tentativa, retorno SOAP válido, protocolo, usuário e horários. Disponibiliza download do XML assinado e último retorno SOAP separadamente, ainda não gera nfeProc/DANFE. Não atualiza pedidos, estoque, financeiro ou numeração de produção.

## Fontes
- https://dfe-portal.svrs.rs.gov.br/NFE/Servicos (SVRS homologação, NFeAutorizacao4/NFeConsultaProtocolo4).
- NT 2025.001 v1.02, regra GAP03a-3: lote de uma NF-e usa resposta síncrona.
- Leiaute oficial PL_010i_v1.02: integridade dos XSD descrita em fiscal-xml-homologacao.md. O invólucro enviNFe_v4.00.xsd é o do pacote @brasil-fiscal/nfe 2.0.9, com hash fixo e referência ao leiaute oficial verificado.
- MOC 7.0, leiaute/regras de validação e códigos de retorno.

## Testes
`npm run test:fiscal` — banco PostgreSQL em memória, certificado fictício, respostas SOAP simuladas, TLS obrigatório e URLs fixas, autorização, rejeição, timeout, bloqueio de duplicidade e divergência de digest/chave/ambiente. A primeira autorização real exige dados do destinatário e ação explícita na interface.
