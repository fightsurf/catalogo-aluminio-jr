# Consultas da FAVORECIDOS no PostgreSQL

As consultas de cadastro e os relatórios que dependem de FAVORECIDOS usam o pool PostgreSQL existente. A ponte HTTP deixa de ser a fonte dessas leituras. As rotas públicas, os códigos originais, os filtros e os formatos de resposta permanecem compatíveis.

## Fontes

- Clientes: `public.clientes`, projeção normalizada do primeiro lote.
- Demais favorecidos e campos auxiliares: projeção explícita de `erp_legado.favorecidos_origem`. O envelope JSON bruto e campos opacos nunca são retornados.
- Consultas conjuntas: tabelas privadas identificadas pelo contrato atual do migrador. A leitura exige que cada tabela envolvida tenha `copied = total`; tabela ausente ou incompleta resulta em indisponibilidade explícita. Isso confirma disponibilidade da cópia, não conclusão da conferência integral da migração.

Os textos `NONE` são interpretados como Latin-1, como na API substituída e no primeiro lote. Cidade e UF textuais são preservadas nos cadastros cuja conciliação geográfica ainda está pendente. Não há `INNER JOIN` obrigatório à cidade normalizada.

## Alcance

O serviço compartilhado de clientes atende também MCP, fiscal, contatos e os outros consumidores já existentes. O dispatcher resolve localmente vendedores, seletores de clientes, pedidos, histórico/perfil do cliente, carradas, pagamentos, cheques, dashboard, mala direta e performance de vendas/expedição. A rota de importação de fornecedores e os dois SELECTs de encaminhamentos consultam diretamente o PostgreSQL.

Falhas PostgreSQL não fazem fallback à fábrica e não são transformadas em lista vazia. As leituras de tabelas privadas usam transações `READ ONLY`, parâmetros vinculados e timeout. Não é necessário criar tabela, view, índice ou alterar as credenciais do serviço. Os schemas privados do migrador permanecem intactos.

As gravações de cadastros e operações legadas que dependem de FAVORECIDOS são recusadas com uma mensagem de migração antes do envio ao Firebird, preservando a decisão de manter a origem somente leitura. A importação/vinculação já existente em `public.fornecedores` continua disponível; não altera a cópia original.

O migrador e o terminal administrativo continuam podendo consultar a origem para conferência. Os serviços de imagens e arquivos do Cloudflare, assim como módulos alheios a este cadastro, conservam seu funcionamento.

## Verificação

Os testes executam SQL PostgreSQL com dados sintéticos, incluindo cliente, vendedor de outro tipo principal, fornecedor inativo com histórico, códigos com zeros, IDs negativos, nomes acentuados, NULLs, buscas, cancelamentos, vínculos de carrada e pagamentos diretos/históricos. Há testes de paginação/importação sem duplicação e de falha fechada sem acesso HTTP.

O PGlite 0.3.14 usado nos testes possui uma limitação no módulo de conversão LATIN1. A fixture substitui apenas essa função por uma conversão SQL byte a byte; a conversão nativa é verificada separadamente no Render. Os planos financeiros foram revisados para evitar agregações correlacionadas quadráticas sem alterar o schema da migração.

Executar com as dependências do projeto instaladas:

```sh
node --test tests/favorecidos-postgres-*.test.js tests/postgres-leitura-pedidos.test.js tests/legado-clientes-*.test.js tests/fornecedores-migracao.test.js tests/pedidos-insercao-v2-aviso-mcp.test.js tests/mcp-consulta-clientes.test.js tests/fiscal-nfe-clientes-fiscais.test.js tests/clientes-creditos-whatsapp.test.js
```

Após publicação, confirmar o commit em execução no Render e exercitar as consultas autenticadas de clientes, vendedores e pedidos. Essa entrega altera o caminho de leitura da aplicação; não declara encerrada a migração completa do banco.
