# Diagnóstico do A1 — NF-e, homologação PB

Etapa de preparação sem emissão. Não utiliza numeração fiscal, não gera ou assina
uma nota, não faz autorização, cancelamento ou outro evento. O teste local assina
um desafio aleatório, não um documento fiscal. A consulta externa é apenas
NFeStatusServico4, na SVRS de homologação para PB, via HTTPS com TLS validado.

## Configuração pelo administrador no Render

Use o serviço correto, catalogo-aluminio-jr. Não envie PFX/senha pelo chat,
WhatsApp, formulário do sistema, issue, pull request, terminal remoto ou GitHub.
Não use conversores online. O Base64 **não é criptografia**; é o conteúdo do PFX
e deve ser tratado como segredo.

1. No Windows, abra o PowerShell local. Execute (altere apenas o caminho para o
   seu PFX, sem inserir a senha no comando):

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes('C:\caminho\certificado.pfx')) | Set-Clipboard
   ```

2. No Dashboard do Render, abra o serviço, depois **Environment → Secret Files →
   Add file**. Nomeie `fiscal-a1.pfx.b64`. Cole o Base64 na área Contents.
   O arquivo ficará disponível ao processo em `/etc/secrets/fiscal-a1.pfx.b64`.
   Limite deste módulo: 256 KiB de texto Base64; arquivo único, sem cabeçalhos.
   Limpe a área de transferência após colar (inclusive o histórico, se ativado).
3. Em **Environment Variables**, adicione `FISCAL_A1_SENHA` com a senha exata
   do PFX. Não altere variáveis existentes. Restrinja o acesso administrativo
   ao workspace e ao serviço. O processo do servidor e pessoas com acesso a
   suas configurações são parte da fronteira de confiança.
4. Salve e aplique o deploy. Aguarde o estado live do Render; um Save only não
   altera a instância que já está servindo.
5. Abra `/fiscal/nfe#certificadoTitulo` na sessão administrativa; clique
   Atualizar configuração, Validar certificado e, se aprovado, Consultar
   status da SEFAZ. Aguarde ao menos 30 segundos entre consultas.

Um PFX com senha incorreta, CNPJ diferente do cadastro, certificado vencido,
sem CNPJ no atributo ICP-Brasil otherName (OID 2.16.76.1.3.3) ou chave inválida
é bloqueado. A conferência é de CNPJ completo, não apenas da raiz. O módulo
requer OpenSSL no host; formatos PKCS#12 antigos incompatíveis não têm bypass
automático. Não desative TLS para corrigir erros de cadeia do servidor.
Se necessário, diagnostique o certificado, a cadeia de confiança e o host.

O teste local não comprova confiança/validade da cadeia ICP-Brasil nem
revogação. A resposta 107 é status operacional do autorizador; não significa
autorização de NF-e, credenciamento confirmado ou tributação aprovada.

## Fontes

- https://render.com/docs/configure-environment-variables#secret-files
- https://dfe-portal.svrs.rs.gov.br/Nfe/Servicos
- https://hom.nfe.fazenda.gov.br/PORTAL/WebServices.aspx
- ITI, ADE ICP 04.01, esquema de OIDs, atributo 2.16.76.1.3.3.
