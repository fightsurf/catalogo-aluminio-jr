# Cálculo de salários

Acesse **Financeiro → Cálculo de salários** em `/sistema` ou abra `/salarios` com sessão administrativa. A interface segue `funcionarios/calculoSalario.jsp` e `SalarioServlet` do AluminioWeb.

1. Selecione um funcionário ativo e clique em **INICIAR**. A lista usa o filtro **Ativos** do cadastro de funcionários.
2. Escolha uma data existente ou **Abrir nova data para salário**. A referência é o dia corrente na Paraíba. O salário bruto entra mesmo quando é zero. Gratificação, salário família, insalubridade e INSS do cadastro entram como créditos se positivos. Um funcionário sem registro em `GEORGE_FUNC_SAL` pode consultar históricos, mas a abertura informa que falta o cadastro. O formulário permite incluir e excluir lançamentos.
3. Localize o pedido por número e confira o cliente antes de adicioná-lo. O valor integral entra negativo. O pedido não é baixado nem alterado.
4. Informe o valor do INSS a descontar. Não há cálculo de alíquota. A etapa manual tem sinal oposto ao INSS do cadastro, como no WAR.
5. Informe o intervalo inclusivo, horas e minutos trabalhados, até três blocos extras, valor da hora extra e multiplicador. A jornada é de 9 h de segunda a quinta e 8 h na sexta. Sábado e domingo contam zero. O calendário não aplica feriados. O saldo positivo exibe o valor extra sem gerar lançamento. O déficit lança um desconto igual às horas faltantes multiplicadas por R$ 3,67 e pelo fator informado, inicialmente 2.
6. **Finalizar** mostra o resumo. Cada operação anterior já foi salva. O resumo não executa pagamento.

**Ao recalcular**, o link de exclusão de horas remove só o registro de horas. Exclua também o lançamento anterior de desconto por falta ou atraso se ele precisar ser substituído. O WAR trata essas ações separadamente.

## Persistência

A API `/api/salarios` exige sessão administrativa. As consultas leem somente o PostgreSQL. O cadastro segue a projeção de `FUNCIONARIOS` usada em `/admin-funcionarios`. A compra consulta `erp_operacional.pedidos_v2` e confere novamente o preço na inclusão. Pedidos ambíguos ou cancelados são recusados.

As tabelas originais de salários e horas permanecem intactas. Até a primeira alteração, cada data exibe os lançamentos e as horas importados, sem recalcular o passado. Se houver mais de um registro de horas para a mesma pessoa e data, é exibido o de maior código. A mesma seleção vale para o cadastro de salário.

A primeira escrita inicializa `erp_operacional.salarios_revisoes` na própria transação. Cada alteração acrescenta uma revisão por funcionário e data, com usuário, horário e operação. A revisão mais recente substitui apenas essa data na consulta de custos. Excluir o último lançamento retira a data da lista e mantém o histórico auditável.

Abrir uma data já existente não duplica os créditos. O servidor valida a versão recebida a cada operação e ignora totais calculados no navegador. Recarregar uma tela não gera lançamentos.

## Teste isolado

Execute `node --test tests/salarios-*.test.js tests/funcionarios-postgres-escrita.test.js tests/demais-postgres-query.test.js tests/demais-postgres-cadastros-custos-fechamento.test.js` com as dependências de desenvolvimento. Os testes usam dados fictícios, PGlite, Express e JSDOM.
