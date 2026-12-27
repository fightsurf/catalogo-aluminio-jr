# Validação operacional PostgreSQL — 27/12/2026

## Resultado e alcance

A suíte operacional selecionada terminou com **151 testes aprovados, zero falhas e zero testes ignorados**, em aproximadamente 26,9 segundos. Foram usados PostgreSQL embarcado em PGlite, servidores HTTP em `127.0.0.1`, DOM simulado e dependências externas substituídas por mocks. Nenhuma gravação de negócio foi feita em produção; nenhum WhatsApp foi enviado; o Firebird não foi consultado nem alterado por esta validação.

Este registro comprova o comportamento do código no ambiente isolado. A recuperação do backup, a publicação, os valores efetivos das variáveis no Render e a conferência após publicação pertencem ao aceite de produção e precisam de evidências próprias.

| Etapa de aceite | Situação no momento desta validação isolada |
| --- | --- |
| Testes operacionais isolados | Aprovados conforme o resultado deste registro. |
| Publicação destas correções | Pendente; não realizada por esta etapa. |
| Recuperação do backup | Pendente de comprovação independente. |
| Ativação dos gates de gravação no Render | Ainda não realizada; depende da recuperação e publicação aprovadas. |
| Validação posterior à publicação | Pendente; os testes locais não comprovam o estado do serviço publicado. |

## Fluxos exercitados

| Área | Validação executada |
| --- | --- |
| Clientes e vendedores | Criação alternada sem colisão de identificadores; IDs históricos preservados; criação antes da preparação de vendedores; edição e mudança de situação do cliente; geografia pendente; rollback após falha no INSERT. |
| Proteção dos cadastros | As sete operações de escrita rejeitam chamadas sem sessão e com origem indevida. Sessão e origem válidas permitem a operação. A reativação de cliente sem corpo continua funcionando; a consulta existente foi preservada. |
| Pedidos | Inserção, manutenção do número comercial e da saída técnica, edição, remoção de item, troca de cliente, valor embutido, cópia, cancelamento e partição. Requisição repetida conserva a identidade e não repete a criação. Histórico e dependências financeiras permanecem protegidos. |
| Rateio em lote | Preservação de IDs dos itens, versão e preços conferidos; bloqueio de snapshot desatualizado; bloqueio financeiro; rollback da alteração se o histórico falhar; preservação de pedidos já confirmados quando o lote para; exigência dos três gates globais de pedidos. |
| Carradas e semanas | Criação, códigos reservados, replay, transferência de pedido sem troca da identidade, proteção de vínculo e histórico, confirmação de intervalo na criação de semana. |
| Volumes e expedição | Volumes, vínculo e fase na mesma transação; identidade e versão obrigatórias; autenticação e origem; notificação somente após commit, simulada sem envio. |
| Pagamentos e crédito | Inclusão, edição, exclusão, baixa, excedente confirmado, distribuição e estorno; saldo e versões conferidos; IDs de requisição persistidos; proteção contra duplicação. |
| Cheques e prestação | Encaminhamento explícito, liquidação e estorno, vínculo com prestação, cabeçalho e itens na mesma transação, prestação encerrada protegida e rollback. |
| Funcionários | Criação, alteração, ativação e desativação, colisões de código, salários preservados, versão, replay, sessão, origem e rollback. |
| Itens e preços | Descrição, preços e associação ao produto no PostgreSQL, preferência da tabela de preço zero, filtros e rollback da transação conjunta. |
| Desktop, celular e pré-pedido | Requisição preservada após resposta perdida, recarga ou autenticação; versão mantida; autorização do pré-pedido; nenhuma repetição automática da notificação. |
| Auditoria da migração | Evidência financeira persistida no PostgreSQL, nulos preservados, divergência recusada e nenhuma consulta automática ao Firebird. |

## Correções de cadastro incluídas nesta validação

### Identificador compartilhado por clientes e vendedores

O teste reproduziu um vendedor e um cliente novos com o mesmo ID `1001`. A criação de cliente considerava somente clientes e origem, enquanto a criação de vendedor já considerava os três conjuntos. Como ambos participam da projeção FAVORECIDOS, a colisão podia substituir a identidade do cliente na consulta.

Os dois escritores agora usam a mesma reserva dentro de sua transação. A reserva considera clientes, vendedores e a origem preservada; usa o mesmo advisory lock da preparação dos vendedores e mantém uma ordem única de bloqueio das tabelas. O cadastro histórico permanece intacto. Se a tabela de vendedores ainda não existir, a criação de cliente continua disponível e a preparação de vendedores fica sincronizada pela mesma proteção.

### Escrita de cadastros autenticada

O teste HTTP local reproduziu `201` para criação de cliente sem sessão. As sete rotas de escrita de clientes e vendedores agora aplicam a autenticação administrativa existente e a validação de origem. POST e PUT exigem JSON. DELETE e o PATCH de reativação conservam o contrato atual, sem corpo. Os testes confirmaram que chamadas recusadas não chegam ao escritor.

### Erros de conexão na criação

O teste de falha PostgreSQL nas quatro mutações de clientes revelou que `pool.connect()` da criação estava fora do tratamento de erro. A abertura da conexão agora recebe o mesmo tratamento sanitizado do restante da operação, sem devolver SQL ou detalhes do driver. Falhas das quatro mutações devolvem `503` e não acionam a ponte ou a rede.

O mesmo problema foi reproduzido na criação de vendedor, tanto na conexão de preparação quanto na conexão da escrita. As duas etapas agora estão no tratamento de erro da criação; falha SQL também é sanitizada e reverte a transação. Erros conhecidos de validação mantêm a resposta `400`.

O tratamento público do controller de vendedores também foi unificado. Listagem, busca, criação, edição e desativação não expõem mensagens do driver nem as registram no log. O teste HTTP inclui uma sentinela fictícia de conexão e confirma sua ausência nas respostas e logs, conservando as mensagens conhecidas de validação.

## Variáveis necessárias para a operação completa

Ativar somente após o aceite de recuperação e publicação do código testado. Este teste não alterou variáveis no Render.

| Variável | Valor | Operação liberada e dependências |
| --- | --- | --- |
| `PEDIDOS_V2_PROJECAO` | `1` | Leitura da projeção nativa; requisito comum às escritas operacionais. |
| `PEDIDOS_V2_ESCRITA` | `1` | Inserção e núcleo de escrita de pedidos. |
| `PEDIDOS_V2_MUTACOES` | `1` | Mutações gerais, incluindo troca de cliente, remoção de item e rateio em lote; exige os dois gates anteriores. |
| `CARRADAS_V2_ESCRITA` | `1` | Carradas, criação de semanas, volumes e expedição; exige projeção e escrita de pedidos. |
| `PAGAMENTOS_V2_ESCRITA` | `1` | Pagamentos, crédito, distribuição, estornos e operações de cheques; exige projeção de pedidos. |
| `PEDIDOS_V2_HISTORICO_EDICAO` | `1` | Edição controlada de pedidos migrados, mantendo a origem preservada. |
| `PEDIDOS_V2_COPIA_LEITURA` | `1` | Leitura nativa da origem para cópia, com versão e identidade exatas. |
| `PEDIDOS_V2_PARTICAO_SEM_PAGAMENTO` | `1` | Partição de pedidos sem pagamentos; exige os três gates globais de pedidos. |
| `FUNCIONARIOS_POSTGRES_ESCRITA` | `1` | Cadastro de funcionários no PostgreSQL. |

`PEDIDOS_V2_EDICAO_POSTGRES` e `PEDIDOS_V2_OPERACOES_POSTGRES` são liberações parciais preexistentes. Podem permanecer como estão, mas não substituem os três gates globais. O rateio em lote exige explicitamente a liberação completa. As variáveis `PEDIDOS_V2_AUDITORIA` e `PEDIDOS_V2_LEITURA` não são necessárias para liberar estes escritores.

Os cadastros de clientes e vendedores e a manutenção de itens/preços já têm escritores nativos sem gate de migração separado. A autenticação administrativa precisa estar configurada para as operações protegidas. A ponte de compatibilidade está restrita ao PostgreSQL e recusa operações ainda não implementadas, sem fallback para a fábrica.

## Proteções que permanecem

- Partição com pagamentos continua bloqueada pela regra atual.
- Alterações conflitantes com pagamentos, prestação, expedição ou versão desatualizada são recusadas quando a operação exige isso.
- IDs técnicos, números comerciais e IDs de itens não são intercambiáveis.
- A confirmação de um pedido do lote não é desfeita se um pedido posterior falhar; o resultado informa o andamento parcial.
- Repetir uma requisição persistida de pedido ou pagamento usa seu recibo; trocar seus dados com a mesma chave é conflito.
- Nenhuma destas correções retoma gravações no Firebird.

## Execução reproduzível

Dependências do runtime isolado: `@electric-sql/pglite`, `jsdom`, `express` e `pg`. O workflow já instala essas dependências em diretório separado da aplicação. Não fornecer URL nem credenciais de produção a esta suíte.

```sh
NODE_PATH="$RUNNER_TEMP/migracao-runtime/node_modules" node --test --test-concurrency=2 \
  tests/pedidos-v2-vinculos.test.js \
  tests/pagamentos-v2-direto.test.js \
  tests/prestacao-v2-integracao.test.js \
  tests/funcionarios-postgres-escrita.test.js \
  tests/demais-postgres-itens-dispatcher.test.js \
  tests/carradas-v2-cabecalho.test.js \
  tests/carradas-v2-operacoes.test.js \
  tests/volumes-v2.test.js \
  tests/volumes-v2-http.test.js \
  tests/assistente-pedidos-confirmacao-postgres.test.js \
  tests/pedido-requisicao-mobile.test.js \
  tests/pagamentos-v2-ui-requisicao.test.js \
  tests/cheques-v2-movimentos-ui.test.js \
  tests/pedidos-insercao-v2-aviso-mcp.test.js \
  tests/auditoria-pagamentos-origem-postgres.test.js \
  tests/cadastros-postgres-identidade.test.js \
  tests/cadastros-postgres-http.test.js \
  tests/legado-clientes-postgres.test.js \
  tests/embutir-valor-lote-postgres.test.js \
  tests/pedido-valor-embutido*.test.js
```

Esta é uma seleção operacional de 23 arquivos, não a suíte completa de todos os módulos do repositório. Todos os casos de leitura de `tests/legado-clientes-postgres.test.js` foram preservados. Apenas o último caso, que exigia bloqueio total de escrita durante a migração, foi substituído pela garantia atual: falhas PostgreSQL sanitizadas nas quatro mutações e nenhuma tentativa de fallback. Esse teste detectou e verificou a correção de conexão descrita acima.

Os testes em PGlite não substituem um ensaio de múltiplas conexões reais sob carga, nem o teste de recuperação do backup. O teste de colisão cobre o defeito observado e a recuperação transacional; a proteção concorrente foi implementada por locks PostgreSQL compartilhados entre os escritores.
