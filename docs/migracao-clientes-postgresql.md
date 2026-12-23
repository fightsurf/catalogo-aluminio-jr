# Consulta de clientes pelo PostgreSQL

## Estado da migração em 23/12/2026

O primeiro lote foi aplicado no banco `jr_crm` do Render. A conferência posterior, em novas conexões somente leitura, encontrou 4.366 clientes em `public.clientes` (4.295 ativos e 71 inativos), 4.531 favorecidos preservados em `erp_legado.favorecidos_origem` e o arquivo original completo em `erp_legado.lotes`.

Os 38 campos mapeados foram comparados sem divergências. Os 240 IDs distintos usados pelos cadastros auxiliares continuam válidos. Há 4.015 clientes com `cidade_id` confirmado e 351 com geografia pendente; todos mantêm cidade, UF e código municipal originais.

Esta mudança troca a fonte das consultas do serviço compartilhado `src/services/legado/clientes/clientes.service.js`. Não executa DDL nem reaplica o lote.

## Contrato preservado

As rotas continuam sendo `GET /api/legado/clientes` e `GET /api/legado/clientes/:favorecido`. A lista mantém `{ sucesso, total, dados }`; o detalhe mantém `{ sucesso, dado }`. Cada cliente expõe somente estes campos:

| Campo da API | Origem ou regra |
|---|---|
| `favorecido` | `clientes.id`, numérico, igual ao ID Firebird dos clientes importados |
| `nome` | `nome`, removendo espaços apenas no retorno |
| `razao` | `razao` |
| `codigo` | `codigo`, texto com zeros iniciais preservados |
| `telefonePrincipal` | `telefone_principal` |
| `cidade` | Texto original do cliente, inclusive quando há pendência de conciliação |
| `uf` | Texto original do cliente |
| `ativo` | Derivado de `desativado`, conforme a API anterior |
| `desativado` | `S` ou `N`, conforme a API anterior |

Textos nulos retornam vazios, como antes. O serviço não faz JOIN com cidades e não retorna documentos, observações, dados fiscais ou a cópia bruta. `favorecido` sempre representa o ID; `codigo` não pode ser usado como substituto dele.

Filtros mantidos:

- `nome`: substring sem acentos em nome, razão ou código comercial.
- `cidade`: substring sem acentos no texto original.
- `uf`: igualdade, sem diferenciar maiúsculas de minúsculas.
- `telefone`: comparação exata somente no telefone principal, com a normalização e a regra de DDI 55 da API anterior.
- `status`: ativos por padrão; aceita inativo/inativos e todos/all. `incluirInativos` continua compatível.
- `limite`: opcional; valores positivos têm teto de 500. Sem limite válido, a lista não ganha um teto implícito.

O LIKE conserva `%` e `_` como curingas e barra invertida como literal. Os parâmetros não são interpolados no SQL. A ordenação usa nome ascendente, nulos primeiro, e desempate por ID. A consulta por ID inclui inativos.

## Alterações de comportamento deliberadas

As quatro funções de alteração — criar, atualizar, desativar e reativar — retornam 409 com `CLIENTES_SOMENTE_LEITURA`, antes de acessar pool ou rede. A origem já foi colocada em somente leitura; a nova implementação informa a pausa de forma explícita e não tenta escrever no Firebird.

Antes de liberar gravações no PostgreSQL, ainda é necessário definir IDs novos e traduzir as regras e dependências do cadastro. A tabela carregada não tem sequência/default de ID. O gerador antigo é compartilhado com outros cadastros.

ID inválido retorna 400. Cliente ausente retorna o 404 previsto pelo controller; antes, o erro 404 da ponte podia terminar como 400. IDs fora do intervalo positivo de INTEGER são rejeitados antes da consulta. Falha do PostgreSQL retorna 503 com mensagem controlada, sem nova tentativa na ponte. Mensagens do driver, SQL e valores cadastrais não são publicados no retorno ou no log do controller.

## Alcance

A troca atende às telas de clientes desktop/mobile e aos consumidores que chamam o mesmo serviço, incluindo a validação de existência usada no cadastro fiscal e as consultas MCP/WhatsApp correspondentes. Não altera o cadastro fiscal já existente.

Histórico, perfil de compras, pedidos, carradas, pagamentos, créditos e outros serviços que consultam suas próprias rotas continuam dependentes dos respectivos próximos lotes. Esta mudança não declara esses fluxos migrados.

## Validação

Executar com as dependências de desenvolvimento do projeto:

```sh
node --test tests/legado-clientes-*.test.js
```

São 16 testes com `node:test`, incluindo SQL real em PGlite 0.3.14 com dados inteiramente sintéticos. Cobrem os nove campos, zeros iniciais, acentos, curingas, telefone, atividade, limites, ID, ausência de cliente, bloqueio de alteração e sanitização dos erros. O fixture não usa conexão real, credenciais ou dados da empresa.

Após a publicação, conferir as duas rotas autenticadas e os filtros nas telas desktop/mobile. A aprovação dos testes locais não substitui essa confirmação em produção. O serviço Render acompanha `main` com deploy automático; um PR em rascunho não muda o serviço em execução.
