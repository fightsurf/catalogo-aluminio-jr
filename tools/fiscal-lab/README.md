# Laboratório Brasil Fiscal — NF-e

Prova de conceito isolada para avaliar `@brasil-fiscal/nfe` 2.0.9 antes de integrar ao módulo `/fiscal/nfe`. Não é um emissor, não inclui rotas, não usa PostgreSQL, não altera o módulo existente e não comunica com a SEFAZ.

## Executar

Requisitos: Node.js >= 18, npm, OpenSSL e xmllint (ou Python 3 + lxml).

```sh
cd tools/fiscal-lab
npm ci --ignore-scripts --omit=optional
npm test
```

O lockfile fixa também as dependências transitivas. O certificado usado nos testes é criado com OpenSSL, é fictício e temporário. A chave privada, o certificado e o PFX são removidos após o teste. Não informe certificado real, senha ou XML real neste laboratório.

## Escopo

- Geração de XML modelo 55 com `tpAmb=2` usando uma operação fictícia PB–RO.
- Conferência de campos fiscais, valores, chave de acesso e DV.
- Teste de IBS/CBS como cenário técnico observado, não como regra aprovada para o Simples Nacional; teste também sem o grupo.
- Roteamento offline de PB para o endpoint de homologação da SVRS.
- Assinatura XML com um certificado de teste, verificação de integridade e rejeição de adulteração.
- Validação do XML assinado pelo XSD distribuído no pacote (com xmllint ou libxml2/lxml).

## Limites

O XSD e a assinatura verificada não provam conformidade fiscal nem autorização. O certificado artificial não tem cadeia ICP-Brasil e não pode ser usado para emitir notas. O teste do endpoint não realiza nenhuma chamada externa. A amostra real e seus dados não entram no repositório. A comparação com uma amostra histórica é apenas um diagnóstico: regras tributárias, intermediador, série, numeração, credenciamento e vigências devem ser revisados antes de emitir. Não executar envio com dados fictícios, nem em homologação.

## Próxima etapa

Projetar uma camada de adaptação do rascunho fiscal por pedido para a biblioteca, mantendo a emissão bloqueada; revisar precisão decimal, validação de entrada, regras por operação e versão do leiaute; depois, configurar certificado A1 em armazenamento protegido e testar conectividade e autorização em homologação com credenciais da empresa.
