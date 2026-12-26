# Funcionários: cadastro operacional PostgreSQL

As 86 identidades históricas (27 ativas, códigos 1 a 108) continuam na cópia privada de FUNCIONARIOS. O cadastro public.funcionarios tem identidade independente, inclusive um ID 1 distinto; não é unido por código ou nome.

A tabela erp_operacional.funcionarios_edicoes guarda apenas novos registros e mudanças explícitas de nome/ativo. A projeção lógica FUNCIONARIOS preserva código, cargo e custo-hora importados; GEORGE_FUNC_SAL_REG continua na cópia original e o relatório de salários mantém o vínculo pelo código de funcionário. Novos funcionários aparecem sem cálculo salarial. A sequência persistente reserva códigos novos acima do máximo histórico, mesmo em rollback. A criação exige UUID de requisição e devolve comprovante original em reenvios. A edição exige versão conferida; não se permite exclusão física.

GET e mutações da API de cadastro exigem sessão administrativa; JSON de escrita valida a origem quando informada. A interface mantém a requisição de criação pendente na sessão da aba até confirmação do comprovante. A escrita de produção depende de FUNCIONARIOS_POSTGRES_ESCRITA=1, **não ativada nesta entrega**. Não há alteração do Firebird, de public.funcionarios, dos dados históricos brutos ou das demais flags de migração.

No deploy, [funcionarios-postgres-preparo] informa quantidade e máximo histórico. [funcionarios-postgres-ciclo] testa inclusão, reenvio, edição, conflito de versão, desativação, identidade histórica e cópia, em transação revertida. Verificar que o novo código de teste não existe após o rollback e que a contagem da cópia permanece 86. Não liberar a escrita antes de validar o deploy.

Teste local: node --test tests/funcionarios-postgres-escrita.test.js. A suíte inclui PGlite, API HTTP autenticada, integração com leitura de salários e reenvio da interface após perda de resposta.
