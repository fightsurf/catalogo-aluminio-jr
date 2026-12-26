# Itens, preços e associação ao catálogo PostgreSQL

Auditoria de 25/12/2026: 1.157 itens importados, todos com 14 registros em 14 tabelas de preço distintas. 125 produtos no catálogo PostgreSQL, 120 com associação única a item importado, zero associações órfãs, 5 ativos sem associação. Não associar estes cinco automaticamente.

As alterações de descrição/preço já eram armazenadas no PostgreSQL, mas a associação/transferência de produto ocorria após o commit dessas alterações. Esta entrega faz as duas operações e o comprovante dentro da mesma transação, com lock de item e dos produtos envolvidos. Se a associação falhar, a descrição, os 14 preços e a associação anterior são revertidos. Mantém a regra existente das 14 tabelas e não altera o preço promocional ou os dados da cópia privada. As tabelas operacionais de edição já previstas continuam sendo criadas somente se necessárias; nenhuma tabela nova de negócio é introduzida por esta alteração.

As rotas de gravação e a página /legado/itens exigem sessão administrativa e origem válida. A consulta pública de itens mantém o contrato. O teste [itens-preco-associacao-postgres] executa uma transferência entre dois produtos reais dentro de transação revertida, comprovando a atualização das 14 tabelas e a identidade dos produtos. Conferir depois os 120 vínculos e a ausência de edições de teste.

O teste PGlite demonstra também a falha de associação após atualizar os preços e remover a associação anterior; verifica rollback das três alterações e as rotas HTTP autenticadas. Não envia notificações nem grava no Firebird.
