# Confiança TLS da SVRS — homologação PB

A validação do A1 do emitente funcionou no Render. A consulta retornou
`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`. Este erro indica que a cadeia de
certificação do servidor remoto não pôde ser construída com a confiança
local. Não desabilitar `rejectUnauthorized`, nem alterar a confiança
global do Node.

A consulta de status (somente URL fixa oficial da SVRS, em homologação)
usa a lista de CAs padrão do Node e o arquivo público
`src/services/fiscal/certificados/svrs-icp-brasil.pem`, com cinco
certificados das duas cadeias SERPRO. O arquivo não contém chave privada,
certificado A1 do cliente ou senha. Os fingerprints SHA-256 dos cinco
certificados são fixados em `fiscalSefazTrust.js`; as assinaturas e a
hierarquia das CAs são conferidas antes de criar o contexto TLS.

## Procedência pública

- ITI: cadeia vigente, atualizada em 08/12/2026, publicada em
  https://www.gov.br/iti/pt-br/assuntos/repositorio/certificados-das-acs-da-icp-brasil-arquivo-unico-compactado
- ZIP: https://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/ACcompactado.zip
- Hash: https://acraiz.icpbrasil.gov.br/credenciadas/CertificadosAC-ICP-Brasil/hashsha512.txt
- SHA-512 validado (arquivo ZIP):
  `a0700fbd40b36ae4c0c564559038918025bd7ebe06d31c6de5aae691fe28d92dc84bfb2c42ac3dfe9b57efcf396fe0b00c43cc0203ac8d09eaf0af10d12f7e88`
- Cadeia v5: divulgada pela SVRS em
  https://dfe-portal.svrs.rs.gov.br/DFE/Avisos/2722 (aviso de 2017).
- Cadeia v10: SSL/TLS restrito conforme Resolução CG ICP-Brasil 209/2024
  https://repositorio.iti.gov.br/resolucoes/Resolucao209_descontinuidade_SSL.htm
  e DPC AC SERPRO SSL https://repositorio.serpro.gov.br/docs/dpcserprossl.pdf.

Arquivos do ZIP, na ordem do PEM:

1. ICP-Brasilv5.crt
2. Autoridade_Certificadora_Serpro_v4.crt
3. Autoridade_Certificadora_do_Serpro_Final_SSL.crt
4. ICP-Brasilv10.crt
5. AC-SERPRO-SSLv1-v10.crt

Os certificados e sua cadeia foram verificados localmente com OpenSSL.
A cadeia atualmente apresentada pelo endpoint de homologação não foi
observada diretamente no ambiente de desenvolvimento; precisa ser
confirmada pela consulta real, sem enviar os segredos para terceiros.

A verificação do hostname, validade do servidor, cadeias completas e
TLS >= 1.2 permanece obrigatória. Não se aceita cadeia parcial.
A consulta não é uma autorização fiscal e não comprova a verificação de
revogação da credencial A1. A emissão permanece bloqueada. Se a SVRS trocar
de CA, obter a cadeia atual de fonte oficial e verificar antes de atualizar.
