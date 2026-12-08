# NF-e: primeira etapa do emissor próprio

## Entrega atual

A página autenticada `/fiscal/nfe` recebe uma NF-e modelo 55, leiaute 4.00,
em XML UTF-8 (`NFe` ou `nfeProc`). O endpoint é
`POST /api/fiscal/nfe/analisar-xml`, multipart, campo `arquivo`, limite de 5 MiB.
A leitura ocorre em memória e a resposta usa `Cache-Control: no-store`.

A prévia mostra emitente, destinatário, produtos, códigos fiscais, impostos,
pagamento, transporte e protocolo. Valores monetários, quantidades, códigos,
documentos e chaves permanecem como texto. Os cálculos usam frações decimais
com `BigInt`, arredondadas em centavos, sem ponto flutuante binário.
O SHA-256 identifica os bytes recebidos; o serviço não reserializa o XML original.

O leitor confere o dígito da chave numérica e seus componentes, a associação
entre protocolo e documento, multiplicações dos produtos, composição comum
de `vNF`, totais simples de IBS/CBS e pagamentos menos troco.
Operações especiais identificadas, como PIS/COFINS-ST, desoneração, ISSQN,
ICMS monofásico retido, redução ou crédito presumido, ficam explicitamente
pendentes na conferência que dependeria de uma regra específica.
`vItem` e `vNFTot` são preservados, sem aplicar a eles a fórmula histórica de `vNF`.

Essas conferências são diagnósticas. Uma diferença exata de centavos não
equivale, por si só, à rejeição do documento pela SEFAZ. Campos ausentes não
são apresentados como valores zero.

## Limites desta etapa

- A presença de `cStat=100` é informação do arquivo, sem consulta da situação
  atual, eventos ou cancelamentos.
- Presença de assinatura não significa assinatura validada. Não há validação
  criptográfica, cadeia ICP-Brasil, revogação ou validação XSD nesta etapa.
- O XML não determina automaticamente o regime atual, uma regra fiscal geral,
  a próxima numeração ou a ligação com um pedido interno.
- Os valores não são uma apuração de DAS nem autorização para repetir a
  classificação tributária em outras operações.
- Não há gravação de notas, produtos, impostos, estoque, financeiro ou pedidos;
  também não há transmissão, cancelamento, assinatura ou emissão.
- XMLs, chaves, certificados e dados de clientes reais não fazem parte dos
  testes nem devem ser adicionados ao repositório.

A entrada rejeita DTD/entidades, namespaces incompatíveis, estruturas ambíguas,
campos singulares duplicados, índices inválidos, profundidade acima de 64 e
mais de 50.000 elementos. O upload exige autenticação antes de ler o arquivo.
Conteúdo extraído é exibido com `textContent`, sem interpretação HTML.

## Pontos fiscais tratados como pendências

O aviso `SIMPLES_RTC_2026` identifica CRT 1 com valores de IBS/CBS em operações
datadas de 2026. Ele solicita revisão porque a LC 214/2025, art. 348, III, c,
exclui operações dos optantes pelo Simples das alíquotas de transição de 2026.
O aviso não altera o XML nem declara a nota inválida.

O indicador de intermediador e o responsável técnico são preservados como
dados do emissor de origem, sem assumir que devam ser usados no novo emissor.

Referências oficiais consultadas em 08/12/2026:

- [MOC: leiaute](https://moc.sped.fazenda.pr.gov.br/NFe_NFCe/Leiaute.html).
- [MOC: regras de validação](https://moc.sped.fazenda.pr.gov.br/NFe_NFCe/RegrasDeValida%C3%A7%C3%A3o.html).
- [LC 214/2025 atualizada](https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html).
- [Ajuste SINIEF 7/05](https://www.confaz.fazenda.gov.br/legislacao/ajustes/2005/AJ007_05), cláusula quarta, § 3º.
- [Notas técnicas e schemas na SVRS](https://dfe-portal.svrs.rs.gov.br/NFe/Documentos).

O portal SVRS informa NT 2025.002 v1.60, NT 2026.005 v1.01 e pacote de schemas
010i v1.02. As etapas seguintes devem fixar a versão e as datas de vigência
aplicáveis, inclusive o regime de IBS/CBS do Simples, antes de gerar XML.

## Continuação da adaptação

1. Vincular os códigos `cProd` do emissor aos produtos locais por associação
   explícita, usando a ponte `item_legado` quando aplicável. Não presumir que
   códigos externos sejam IDs do banco. Pedidos ainda têm dependências da
   ponte do legado e não devem ser alterados por esta prévia.
2. Criar cadastro fiscal versionado de emitente, produtos e operações,
   revisado pela contabilidade. Importar exemplos de outras operações sem
   substituir regras silenciosamente.
3. Implementar rascunho por pedido, cálculo, schema da data, certificado,
   assinatura e transmissão em homologação. Identificar o estado de cada
   tentativa para consultar uma transmissão incerta antes de tentar novamente.
4. Implementar armazenamento durável do XML original/protocolo/eventos,
   DANFE, numeração transacional e conciliação com o emissor anterior antes
   da entrada em produção. A numeração da amostra não define a próxima nota.

## Testes

Após instalar as dependências do projeto:

```sh
npm run test:fiscal
```

As fixtures são inteiramente fictícias, com CNPJs marcadores, sem valor fiscal.
Os testes cobrem precisão, campos ausentes, integridade estrutural, proteção de
upload, sessão administrativa real e a distinção entre análise e autorização.
