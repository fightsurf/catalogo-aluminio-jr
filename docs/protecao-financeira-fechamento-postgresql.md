# Proteções para o fechamento operacional PostgreSQL

## Comportamento desta entrega

Valores financeiros ausentes, vínculos ambíguos e pagamentos em revisão não são convertidos em zero nem em quitação. Histórico do cliente, expedidos pendentes, resumo de carrada e mensagens preservam a indicação de revisão. A conferência operacional usa o mapa completo do pedido ou sua identidade nativa, incluindo números operacionais negativos válidos.

Total, pagamentos e saldo confirmados vêm de uma única consulta operacional. O histórico antigo serve somente para sinalizar pagamentos ainda sem vínculo ou com ambiguidade, sem atribuir seus valores a um pedido. Se o total mudar entre a listagem e a conferência, o saldo fica em revisão. O envio de imagem relê a sinalização no servidor e compara os valores selecionados com a fotografia operacional final; indicadores enviados pelo navegador não autorizam o envio por si só. A baixa para crédito só representa quitação quando identidade, cliente e valor integral conferem.

A baixa para crédito usa exclusivamente o escritor V2 quando `PAGAMENTOS_V2_ESCRITA=1` e `PEDIDOS_V2_PROJECAO=1`. Com a escrita desligada, payloads antigos e novos são recusados antes de consulta ou gravação. Créditos manuais conservam o fluxo existente.

## Cadastros e rateio

Clientes e vendedores compartilham a reserva transacional de identificadores. Os sete endpoints de escrita exigem sessão administrativa e validação de origem. Falhas internas retornam mensagem sanitizada; dados históricos e contratos de leitura permanecem preservados.

O rateio em lote conserva a versão e os identificadores de itens. O escritor PostgreSQL confere novamente versão e dependências sob bloqueio, gravando preços, total e histórico na mesma transação por pedido. Cada pedido é confirmado individualmente: falha em um pedido posterior não desfaz os anteriores. O lote exige `PEDIDOS_V2_ESCRITA`, `PEDIDOS_V2_PROJECAO` e `PEDIDOS_V2_MUTACOES` em `1`; a liberação parcial de edição não ativa o lote.

## Validação

Em 27/12/2026, todas as etapas de sintaxe e testes do workflow `migracao-ci-isolado.yml` foram executadas localmente: **254 testes aprovados, zero falhas e zero ignorados**. A execução usou PGlite 0.3.14, Express 4.18.2, JSDOM 26.1.0 e pg 8.23.1, em Node 24. O workflow remoto usa Node 22 e suas versões fixadas de dependências; seu resultado deve ser conferido no commit publicado.

Os testes incluem SQL PostgreSQL embarcado, HTTP local, interface simulada, conflitos de versão, reenvio, rollback, identidade e autenticação. Nenhum movimento comercial foi gravado em produção, nenhum WhatsApp foi enviado e o Firebird não foi alterado por esta validação. A cobertura operacional detalhada está em [validacao-operacional-postgresql-2026-12-27.md](validacao-operacional-postgresql-2026-12-27.md).

## Aceite de produção

Publicar este código não ativa novas variáveis de escrita. O fechamento ainda exige evidência própria de recuperação de backup em destino separado, confirmação do deploy, ativação das variáveis aprovadas e conferência do comportamento publicado. Os testes isolados não substituem restauração nem provam o estado da configuração do Render.

O AlumínioWeb.war permanece para a próxima missão. As exceções históricas aprovadas e o Firebird somente leitura permanecem preservados.
