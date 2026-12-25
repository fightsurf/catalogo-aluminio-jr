# Demais consultas do legado no PostgreSQL — 25/12/2026

Esta entrega completa os grupos de consultas de negócio que ainda usavam a ponte Firebird depois da migração de FAVORECIDOS. Mantém os endereços HTTP, filtros e formatos de resposta usados pelas telas. As consultas usam o pool PostgreSQL do Render e as cópias privadas identificadas pelo contrato do migrador.

| Consulta | Rotas da ponte substituídas | Tabelas |
| --- | --- | --- |
| Itens e preços | GET `/api/itens`, GET `/api/itens/:item` | ITENS, PRODUTOSPRECO |
| Funcionários | GET `/api/funcionarios`, GET `/api/funcionarios/:id` | FUNCIONARIOS |
| Custos de salários | GET `/api/custos/salarios` | FUNCIONARIOS, GEORGE_FUNC_SAL_REG |
| Fechamento mensal | GET `/api/fechamento-mensal/itens-vendidos` | GEORGE_CARRADA, GEORGE_CARRADA_PEDIDOS, SAIDAS, SAIDASITENS, ITENS |
| Termômetro de vendas | GET `/api/vendas/termometro-vendas/itens-mes`, GET `/historico-item`, POST `/painel-carradas` sob o mesmo prefixo | SAIDAS, SAIDASITENS, ITENS, GEORGE_CARRADA, GEORGE_CARRADA_PEDIDOS |

O POST do painel é somente consulta. O serviço de itens, que antes fazia `fetch` diretamente, também passa a usar o PostgreSQL. Erros no banco são propagados e não retornam silenciosamente listas vazias nem acionam a fábrica.

## Regras preservadas

- Itens mantêm a preferência pela tabela de preço 0; na ausência dela, usa-se a menor tabela disponível. Item sem preço continua com valores nulos. Busca por descrição preserva caracteres literais como `%` e `_`.
- Funcionários mantêm códigos, nomes, situação ativa e filtros. A consulta usa a cópia privada de FUNCIONARIOS; não mistura o cadastro com a tabela nativa de mesmo nome.
- Custos consideram os salários da última referência de cada funcionário, incluindo os inativos, como na rotina anterior.
- Fechamento usa a data da carrada e conserva suas regras próprias de cancelamento.
- Vendas mensais e histórico do termômetro usam a data da venda. O painel usa a data da carrada e o vínculo mais recente do pedido, inclusive quando houve transferência para outro mês.
- Limites mensais são parâmetros de calendário em formato ISO. A referência atual usa America/Fortaleza.

## Preservação da migração

Cada tabela consultada precisa ter contagem válida e cópia completa (`copied = total`). Isso representa disponibilidade da cópia, não encerramento da conferência integral que o migrador ainda realiza. Metadados com dispensa não liberam uma tabela para esses relatórios.

Não há mudança no contrato, nas páginas exportadas, nos dados copiados ou na regra específica de GEORGE_PROD_GRUPO. Essa tabela não participa das consultas acima. Sua dispensa de 1.170 registros continua restrita à autorização anterior; não existe dispensa automática para outras tabelas.

As novas projeções permitem apenas FUNCIONARIOS e GEORGE_FUNC_SAL_REG além das tabelas já usadas pela entrega anterior. Referências SQL internas a tabelas físicas qualificadas ou fora da lista são recusadas, preservando o isolamento dos schemas.

Gravações legadas continuam suspensas. As alterações de funcionários e as tentativas de sincronizar descrição/preço de itens são recusadas antes do HTTP e antes de alterar associações nativas. Esta entrega não redireciona gravações para a cópia de conferência: regras de negócio, geração de IDs e transações de escrita precisam de implementação própria.

O migrador e o terminal administrativo conservam o acesso somente leitura à origem para diagnóstico e conferência. Serviços locais de arquivos/vídeos e Cloudflare R2 são independentes dessas consultas e não são alterados.

## Validação

Os testes executam SQL PostgreSQL/PGlite com dados sintéticos e verificam preços, datas, cancelamentos, filtros, isolamento de funcionários, cópias incompletas, DTOs e ausência de transporte HTTP. A suíte anterior de clientes, pedidos, pagamentos, cheques, fornecedores, MCP e fiscal também foi conferida. Nenhum teste envia mensagens reais ou grava no Firebird.

Para executar com as dependências do projeto instaladas:

```sh
node --test tests/demais-postgres-*.test.js tests/favorecidos-postgres-*.test.js tests/postgres-leitura-pedidos.test.js tests/legado-clientes-*.test.js tests/fornecedores-migracao.test.js tests/pedidos-insercao-v2-aviso-mcp.test.js tests/mcp-consulta-clientes.test.js tests/fiscal-nfe-clientes-fiscais.test.js tests/clientes-creditos-whatsapp.test.js
```

Após a publicação, conferir o commit ativo no Render, as consultas afetadas e a continuidade do checkpoint do migrador. Não é necessário reinstalar a API no computador da fábrica para usar as novas leituras.
