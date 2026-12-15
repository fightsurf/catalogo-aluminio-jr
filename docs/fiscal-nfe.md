# NF-e: análise de XML e preparação do emissor próprio

## Entrega atual

A página permite analisar uma NF-e de referência, salvar o cadastro fiscal
da empresa e vincular explicitamente os itens do XML aos produtos do catálogo.
A preparação é persistente e autenticada. A emissão continua indisponível.

### Análise do XML em memória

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

### Cadastro do emitente e vínculos dos produtos

O emitente pode ser preenchido manualmente ou pelo botão que copia os dados
da referência. Analisar o XML ou preencher o formulário não salva o cadastro;
a gravação exige a ação de salvar. O CNPJ é obrigatório e deve ter formato e
DV válidos, numérico ou alfanumérico. Essa validação não consulta a situação
cadastral ou o credenciamento da empresa. Os demais campos podem permanecer
incompletos no rascunho, com as pendências visíveis.

O servidor fixa `ambiente = '2'` e `status = 'rascunho'`. Série, número inicial
de homologação, regime de IBS/CBS e início de vigência são informações
explícitas do cadastro. O preenchimento a partir do XML preserva esses campos
e não infere seus valores pela nota de referência.

Cada `cProd` é associado por seleção explícita a um produto existente e ativo.
A pesquisa aceita nome ou ID e mostra `item_legado` quando disponível. O código
externo preserva zeros e maiúsculas/minúsculas; não é interpretado como ID do
banco nem convertido automaticamente em código do legado. A gravação revalida
o produto, o CNPJ e a versão do emitente. Na tela, o CNPJ do XML deve coincidir
com o cadastro salvo, e a empresa não pode ter edição pendente no formulário.

O vínculo guarda apenas um perfil **observado**: descrição, NCM, CEST, origem,
unidades, GTIN, CFOP, CSOSN/CST, enquadramento do IPI, classificação e percentuais
de IBS/CBS, contexto de CRT, UFs, data e SHA-256 da fonte. O estado permanece
`pendente_revisao`; guardar esses dados não aprova sua aplicação em outra venda.
Preços, quantidades, destinatários, pagamentos e o XML completo não são gravados
no vínculo. Limpar ou trocar o XML preserva os cadastros já salvos.

## Persistência e controle de edição

O SQL `db/sql/20261208_fiscal_preparacao.sql` cria três tabelas próprias:

| Tabela | Conteúdo |
| --- | --- |
| `fiscal_preparacao_emitente` | Um emitente (`id = 1`), seus dados, ambiente, estado, versão e autoria. |
| `fiscal_preparacao_vinculos` | Associação única por emitente e código externo, CNPJ, produto e perfil observado. |
| `fiscal_preparacao_historico` | Cópia de cada versão salva, com tipo, entidade, autor da sessão e data. |

A estrutura é criada sob demanda no primeiro acesso à preparação ou gravação,
com DDL em transação e bloqueio consultivo. Importar o router não abre conexão
nem executa a migração. A busca de produtos consulta diretamente o catálogo,
sem executar migrações de outro módulo.

Cadastro e histórico são gravados na mesma transação: uma falha no histórico
desfaz a alteração. A autoria vem da sessão administrativa. Cada gravação exige
`versao`: `0` para criar e a versão lida para atualizar. O servidor incrementa
a versão salva; versões antigas retornam HTTP `409`, sem sobrescrever o registro.
O vínculo também exige `emitenteVersao` e `emitenteCnpj` atuais. A troca de CNPJ
é bloqueada enquanto houver vínculos. Em conflito, a tela preserva a edição e
mostra as mudanças salvas ao recarregar, para comparação antes de salvar novamente.

A referência ao produto usa `ON DELETE SET NULL`. Excluir um produto preserva
o vínculo e seu perfil, com `produtoId = null` e `produtoDisponivel = false`.
Produtos inativos também ficam indisponíveis e geram pendência de nova seleção.
As cópias históricas conservam o ID existente no momento de cada gravação.
A preparação não modifica produtos, pedidos, estoque, financeiro ou a ponte
do legado, nem impede a exclusão de um produto no catálogo.

## Contrato resumido da API

Base: `/api/fiscal/nfe/preparacao`. Todas as rotas exigem sessão administrativa.
As respostas do módulo usam `Cache-Control: no-store`.

| Método e caminho | Entrada | Resposta de sucesso |
| --- | --- | --- |
| `GET /` | Sem corpo. | `{ ok, emitente, vinculos, limites, pendencias }`; o emitente pode ser `null`. |
| `PUT /emitente` | `{ versao, dados }`, com `dados.cnpj` obrigatório. | `{ ok: true, emitente }`, com nova versão, ambiente `2` e estado `rascunho`. |
| `GET /produtos?busca=...` | Nome com ao menos dois caracteres ou ID; máximo de 80 caracteres. | `{ ok: true, produtos }`, até 30 produtos ativos com `id`, `nome` e `itemLegado`. |
| `PUT /vinculos/:codigoExterno` | `{ versao, emitenteVersao, emitenteCnpj, produtoId, perfil }`; codificar o código da URL com `encodeURIComponent`. | `{ ok: true, vinculo }`, com nova versão, perfil observado, disponibilidade do produto e estado `pendente_revisao`. |

As gravações exigem JSON e `X-Fiscal-Request: 1`. Quando `Origin` está presente,
deve corresponder à origem do aplicativo; `Sec-Fetch-Site: cross-site` é
rejeitado. Clientes API autenticados podem omitir `Origin`, mantendo JSON e
o cabeçalho próprio. Campos desconhecidos são rejeitados, inclusive em objetos
aninhados: certificado, senha, token, ambiente, status e autor não são aceitos.
Códigos e percentuais são texto; versões e `produtoId` são inteiros.

Validação retorna `400`; ausência de sessão, `401`; origem/cabeçalho incorreto,
`403`; formato diferente de JSON, `415`. Conflitos de versão ou emitente retornam
`409`, com código e orientação. Erros internos retornam `500` com mensagem
genérica, sem SQL ou stack. O erro controlado do módulo tem o formato
`{ ok: false, erro, codigo }`; a autenticação usa o middleware compartilhado.

## Limites desta etapa

- A presença de `cStat=100` é informação do arquivo, sem consulta da situação
  atual, eventos ou cancelamentos.
- Presença de assinatura não significa assinatura validada. Não há validação
  criptográfica, cadeia ICP-Brasil, revogação ou validação XSD nesta etapa.
- O XML não determina automaticamente o regime atual, uma regra fiscal geral,
  a próxima numeração ou a ligação com um pedido interno.
- Os valores não são uma apuração de DAS nem autorização para repetir a
  classificação tributária em outras operações.
- A persistência abrange a preparação e seu histórico. O XML original não é
  armazenado. Não há nota gerada, upload de certificado, assinatura, transmissão,
  consulta à SEFAZ, cancelamento, DANFE ou emissão.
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

O indicador de intermediador e o responsável técnico são preservados na análise
como dados do emissor de origem. Eles não são copiados automaticamente para
o cadastro da empresa ou o perfil dos produtos.

Referências oficiais consultadas em 08/12/2026:

- [MOC: leiaute](https://moc.sped.fazenda.pr.gov.br/NFe_NFCe/Leiaute.html).
- [MOC: regras de validação](https://moc.sped.fazenda.pr.gov.br/NFe_NFCe/RegrasDeValida%C3%A7%C3%A3o.html).
- [LC 214/2025 atualizada](https://www2.camara.leg.br/legin/fed/leicom/2025/leicomplementar-214-16-janeiro-2025-796905-normaatualizada-pl.html).
- [Ajuste SINIEF 7/05](https://www.confaz.fazenda.gov.br/legislacao/ajustes/2005/AJ007_05), cláusula quarta, § 3º.
- [Notas técnicas e schemas na SVRS](https://dfe-portal.svrs.rs.gov.br/NFe/Documentos).
- [Requisitos de emissão na Paraíba](https://sefaz.pb.gov.br/e-fisco/97-nf-e/1428-requisitos-basicos-para-emissao-de-nf-e-na-pb).
- [Serviços oficiais da SVRS](https://dfe-portal.svrs.rs.gov.br/NFE/Servicos).

O portal SVRS informa NT 2025.002 v1.60, NT 2026.005 v1.01 e pacote de schemas
010i v1.02. As etapas seguintes devem fixar a versão e as datas de vigência
aplicáveis, inclusive o regime de IBS/CBS do Simples, antes de gerar XML.

## Próximos passos

1. Montar a prévia fiscal por pedido, com destinatário, itens, unidades, valores,
   descontos, frete e pagamento, usando os vínculos explícitos do catálogo.
2. Definir e revisar com a contabilidade regras por operação, regime, origem,
   destino e data de emissão. Os perfis observados são referências para essa
   revisão. Uma venda não aprova automaticamente devoluções, remessas ou outras
   operações. Salvar o campo de regime não implementa as regras de IBS/CBS.
3. Implementar geração do XML, cálculo e validação pelo schema vigente; integrar
   armazenamento protegido do certificado, assinatura e comunicação com a
   SEFAZ em homologação (`tpAmb = 2`), com configuração e credenciamento verificados.
4. Implementar controle de tentativas e consulta do resultado incerto antes
   de repetir o envio, numeração transacional, armazenamento durável de XML,
   protocolo e eventos, DANFE e operações necessárias ao ciclo da nota.
5. Entrar em produção após os testes em homologação, revisão contábil e
   conciliação de série e numeração com o emissor anterior. Esta entrega
   mantém emissão e certificado indisponíveis.

## Testes

Com as dependências de desenvolvimento do projeto instaladas:

```sh
npm run test:fiscal
```

As fixtures são inteiramente fictícias. Testes de cadastro usam CNPJs com DV
válido, gerados para teste ou exemplos técnicos. Os testes de leitura e de
interface também podem usar marcadores para exercitar dados não aprovados.

| Testes | Cobertura |
| --- | --- |
| `fiscal-nfe-xml` e `fiscal-nfe-routes` | Precisão, estrutura XML, upload autenticado e distinção entre análise e autorização. |
| `fiscal-nfe-preparacao-validator` e `fiscal-nfe-preparacao-routes` | CNPJ, rascunho parcial, versões, códigos/decimais, campos proibidos, autenticação, origem, limites da busca e erros HTTP. |
| `fiscal-nfe-preparacao-db` | SQL e serviço em PGlite: tabelas, persistência, histórico, disputa de versão, rollback, produto ativo, limite da busca e exclusão com `SET NULL`. |
| `fiscal-nfe-preparacao-ui` | DOM em jsdom: ações explícitas, seleção de produto, conflito, troca de XML, respostas antigas e conteúdo tratado como texto. |

`@electric-sql/pglite` e `jsdom` são `devDependencies`. O PGlite executa
PostgreSQL em memória com catálogo fictício e pool serializado para os testes,
sem `DATABASE_URL` e sem conexão ao banco do aplicativo. O jsdom usa respostas
HTTP simuladas. Não há XML real, certificado ou transmissão externa nos testes;
essa suíte não substitui a validação futura na homologação da SEFAZ.


## Prévia por pedido (branch de desenvolvimento)

A seção **Prévia fiscal por pedido** em `/fiscal/nfe` consulta somente os endpoints de leitura da ponte do legado. A pesquisa aceita o número comercial, filtra correspondências exatas (preservando o número mostrado pela origem) e exige seleção explícita se houver mais de um registro. Antes de preparar a prévia, o ID e o número retornados pelo detalhe devem corresponder à seleção. Pedidos cancelados ou sem itens são recusados.

API autenticada e sem cache:

- `GET /api/fiscal/nfe/rascunho/pedidos?numero=...`: lista resumida para selecionar um pedido.
- `GET /api/fiscal/nfe/rascunho/pedidos/:id?numero=...`: consulta detalhe e preparação fiscal atual e monta o rascunho de conferência.

O vínculo é resolvido exclusivamente pelo `item_legado` do produto vinculado, não pela descrição, ID do catálogo ou código externo do XML. Códigos numéricos são comparados sem zeros à esquerda. Perfis duplicados, produtos indisponíveis e ausência de vínculo são pendências; a prévia não escolhe silenciosamente entre perfis. Um CFOP ou CSOSN observado nunca é aplicado automaticamente a outra operação. A biblioteca `@brasil-fiscal/nfe` (2.0.9) é utilizada nesta etapa para identificação exata do município na tabela IBGE; não é invocada para construir, assinar ou transmitir XML comercial. Dependências transitivas diretas da biblioteca são fixadas nos valores testados.

Quantidades, preço e subtotal são interpretados como decimais com escala de 4, 10 e 2 casas, respectivamente; campos ausentes ou inválidos permanecem nulos. A multiplicação usa BigInt e arredondamento de metade para cima em centavos; divergências não são corrigidas nem escondidas. O valor comercial, a soma dos subtotais e a conciliação são separados do valor fiscal da NF-e, que permanece indefinido. O rascunho não incorpora frete, descontos, pagamentos, valor embutido ou impostos por inferência. O documento e endereço fiscal do destinatário, regime, vigências, perfis, tributação e condições da operação precisam ser tratados em etapas posteriores.

A prévia não grava documento, não reserva numeração, não acessa certificado, não gera XML e não comunica com a SEFAZ. O módulo mantém a emissão indisponível independentemente da presença de vínculos. Dados pessoais desnecessários, como telefones, não entram na resposta. Os testes HTTP usam autenticação real com serviço simulado; testes do adaptador usam ponte simulada e tabela IBGE real da biblioteca; testes da interface usam jsdom. Não são consultados pedidos reais nesses testes. `npm run test:fiscal` inclui a nova cobertura.
