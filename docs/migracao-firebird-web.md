# Migração Firebird → PostgreSQL pela web

## Uso

Abra `/admin/migracao-firebird`, entre com o login administrativo do Catálogo e clique em **Iniciar migração**. A aplicação confere a origem, consulta as contagens, prepara o destino, copia os dados e faz uma segunda leitura de todos os registros previstos para cópia para comparar o resultado. A dispensa específica autorizada em 25/12/2026 está documentada abaixo.

O computador da fábrica, a API local e o túnel Cloudflare precisam continuar ligados. Não é preciso instalar outro exportador no Windows para este escopo. A página pode ser fechada depois de iniciar: o trabalho continua no servidor, com progresso persistido no PostgreSQL. **Pausar** conclui ou abandona com segurança o lote em andamento; **Retomar** usa o progresso salvo. Uma reinicialização do servidor continua somente uma execução já em andamento; execuções pausadas ou em erro permanecem paradas.

Com a página aberta e a sessão administrativa válida, a interface também recupera uma execução interrompida por indisponibilidade ou timeout da conexão com a fábrica. A primeira tentativa automática ocorre após 30 segundos; novas falhas sem avanço aumentam o intervalo para 60 segundos. O progresso já confirmado continua sendo usado. **Pausar** interrompe essa recuperação; uma pausa manual só termina ao clicar em **Retomar**. Depois de uma atualização do sistema, recarregue a página para carregar essa versão da interface.

**Verificar novamente** relê a origem e a cópia sem importar os registros outra vez.

## Escopo aprovado em 23/12/2026

- União das tabelas utilizadas pelo Render por meio da API local/Cloudflare e pelo `AlumínioWeb.war`.
- 47 tabelas aprovadas: 3 preservadas no primeiro lote e 44 restantes neste trabalho.
- As 44 tabelas têm 719 colunas. São 36 tabelas com chave primária e 8 sem chave primária.
- UFS, MUNICIPIOS e FAVORECIDOS permanecem preservadas pelo primeiro lote. O arquivo daquele lote é conferido por tamanho e SHA-256 antes da nova cópia e antes da conclusão.
- Não são incluídas COMISSOES, TITULOSARECEBER, PLANOSPAGAMENTO, TIPOSMOVIMENTO, MATERIASPRIMAS ou CARGOS. Dependências não ampliam automaticamente a lista.
- `GEORGE_FUNC` é uma referência do Java que não foi encontrada no banco; esta migração não inventa essa tabela.

A relação aprovada está em `docs/tabelas-migracao-firebird-web.csv`. O contrato executável está em `src/services/admin/migracao-firebird/contrato.json`. O pacote anterior de cópia das 435 tabelas não corresponde ao escopo vigente e não deve ser executado.

## Acesso e transporte

A tela e a API `/api/admin/migracao-firebird` usam o middleware administrativo existente. As quatro ações manuais POST exigem origem permitida, JSON vazio e token CSRF vinculado à sessão. A ação `POST /retomar-automaticamente` exige as mesmas proteções e aceita somente `{jobId, version}`, com o identificador e a versão obtidos do status. Abrir a tela ou consultar o progresso não cria estruturas nem inicia uma migração nova.

As configurações já existentes no servidor são utilizadas: `DATABASE_URL`, `LEGADO_BRIDGE_URL`, `LEGADO_BRIDGE_API_KEY`, `ADMIN_SESSION_SECRET` e `APP_PUBLIC_URL`. Nenhuma URL de banco, senha ou chave passa pelo navegador. O destino HTTPS da bridge é definido exclusivamente no servidor. Redirecionamentos HTTP não são seguidos.

O transporte utiliza apenas o endpoint existente `/api/sql-terminal/query`. As instruções são SELECTs construídos a partir da lista fixa, com até 11.800 caracteres e páginas de 50 linhas. Não há SQL fornecido pelo usuário, criação de função na origem, alteração de permissões do Firebird ou incremento de generator.

O adapter confere o Firebird 2.5, dialect 3, `MON$READ_ONLY=1` e a identidade da origem. Os metadados das 719 colunas precisam coincidir com o contrato. O modo somente leitura é conferido antes e depois de cada página.

### Extração por chave física

Cada consulta seleciona primeiro as chaves físicas das 50 linhas da página, em uma tabela derivada com `FIRST`, `SKIP` e a mesma ordenação por `RDB$DB_KEY`. Um `JOIN` por essa chave permite ao Firebird buscar as linhas selecionadas antes das expressões de conversão. A seleção das colunas continua dividida para respeitar o limite de 11.800 caracteres por consulta.

Essa otimização vale tanto para a cópia quanto para a conferência. Mantém o tamanho das páginas, a sequência dos registros, os codecs, o contrato e os arquivos de checkpoint existentes; uma execução pausada pode continuar do ponto salvo. Ela não muda as verificações de somente leitura, identidade, contagens ou conteúdo. O ganho observado em banco sintético Firebird 2.5.9 não é uma estimativa do tempo total pela conexão da fábrica.

## Fidelidade dos dados

Os 239 campos de texto têm charset NONE. O Firebird produz uma representação ASCII dos bytes por SELECT; o adapter recompõe Base64 e o PostgreSQL armazena os bytes em `bytea`. NULL, vazio, espaços, caracteres especiais e bytes NUL continuam distintos. A conversão para texto de uso nas telas pertence à adaptação posterior, quando a codificação estiver definida.

Inteiros, decimais, datas e horários passam como strings exatas. Os 21 campos FLOAT e 8 DOUBLE são preservados pelo valor IEEE; um indicador separado mantém o sinal de zero negativo. Valores numéricos não finitos interrompem a execução. Não há BLOB, array, view ou coluna calculada neste escopo.

DBKEY é usado somente para ordenar e conferir páginas da origem congelada. Não é adotado como identidade permanente de negócio. Mudanças detectadas na origem interrompem a execução. A conferência final relê todos os registros previstos para cópia, inclusive nas tabelas sem chave e nas linhas com valores repetidos. Registros dispensados por autorização são contabilizados separadamente, sem recebê-los como copiados ou conferidos.

A conversão de bytes aceita também a UDF legada `ASCII_VAL`, que pode retornar valores negativos para bytes acima de 127. A máscara `BIN_AND(...,255)` preserva os oito bits antes de converter textos e DBKEY para hexadecimal. Essa correção evita o erro `Invalid offset parameter -2 to SUBSTRING` sem alterar o formato dos dados, o contrato ou os checkpoints; uma execução interrompida por esse erro pode usar **Retomar** após a atualização do servidor.

## Persistência e retomada

O controle fica no schema privado `migracao_web_firebird_v1`. Cada execução usa um schema privado `fbw_...`, com uma tabela tipada para cada tabela aprovada. Duas colunas técnicas preservam a ordem e a chave física daquela cópia. As tabelas atuais de `public` e `erp_legado` não são sobrescritas.

Cada página grava, na mesma transação, os registros tipados, uma cópia comprimida dos valores canônicos, hashes e o checkpoint. A conferência lê os valores realmente persistidos, verifica o arquivo comprimido e compara o conteúdo com uma nova leitura do Firebird. Contagem isolada não permite concluir.

A conferência da sequência ordena os offsets pela coluna numérica original. A conversão para texto na resposta não pode determinar essa ordem: em três páginas, a ordem textual seria 0, 100, 50, gerando um falso `CHECKPOINT_DIVERGENTE`. A correção mantém as verificações de lacunas e sobreposições e permite retomar uma tabela já copiada sem repetir as inserções. Esse código indica um problema na sequência dos lotes; não demonstra, por si só, diferença entre os valores da origem e do destino.

O controle usa lease com prazo, token e versão para impedir dois trabalhadores de gravarem a mesma execução. A confirmação incerta de uma transação exige reencontrar o estado persistido; a rotina não presume que a gravação falhou e não apaga a cópia para recomeçar. O trabalhador faz três novas tentativas para indisponibilidade e timeout da bridge. Se elas se esgotarem, a execução passa a erro; a interface aberta pode solicitar a retomada protegida descrita abaixo. Os códigos exibidos não contêm dados pessoais ou credenciais.

### Recuperação na interface

O status informa `versao` e `retomada_automatica`. A recuperação automática aceita exclusivamente `PONTE_INDISPONIVEL` e `PONTE_TEMPO_ESGOTADO`, quando a execução está em erro e não existe pedido de pausa. Antes de enviar a solicitação, a interface consulta novamente o estado. Dentro de uma transação com bloqueio da execução, o servidor confirma o identificador, a versão, o código, a ausência de pausa e a ausência de um trabalhador ativo. Uma solicitação obsoleta retorna o estado atual sem retomar nada. Isso também protege a pausa feita em outra aba e pedidos duplicados.

No transporte, HTTP 408, 504, 522 e 524 representam timeout; 502, 503, 520, 521 e 523 são tratados como indisponibilidade da conexão. Essa classificação acontece antes de exigir JSON, porque um gateway pode responder com HTML durante uma queda. HTTP 401/403 e 525/526, erros de aplicação e respostas sem o contrato de somente leitura continuam bloqueando a execução para revisão.

Na retomada comum, o servidor reinicia apenas os contadores de tentativas de conexão e confere novamente a identidade da origem. O checkpoint, as páginas salvas e os contadores da cópia são preservados. A dispensa específica abaixo também pode avançar para a próxima tabela no clique manual autorizado. Divergências de conteúdo, estrutura, contagens, capacidade e confirmação incerta continuam exigindo revisão. A interface não repete automaticamente ações manuais cujo resultado ficou incerto.

`PAUSA_SOLICITADA` durante a leitura de um lote é uma parada normal: o lote sem confirmação será relido depois de **Retomar**, e a tela mostra a pausa sem o antigo alerta genérico de erro. Execuções pausadas antes desta correção também recebem essa apresentação, sem exigir alteração dos registros já copiados.

### Dispensa autorizada de parte de GEORGE_PROD_GRUPO — 25/12/2026

O usuário autorizou preservar os **2.100 registros já copiados**, dispensar definitivamente os **1.170 restantes** de `GEORGE_PROD_GRUPO` e continuar com `GEORGE_PROD_SERIE`. Os registros dispensados não ficam pendentes para revisão. Esta decisão não transforma nem substitui o valor que provocou `SOURCE_FLOAT_NONFINITE_UNSUPPORTED` e não permite dispensar outras tabelas ou execuções.

A regra se aplica somente à execução `9d6c6c74-0c58-4d28-a478-fb6bbea35575`, contrato `7e46a653b91083e42d395b6c8f182f6ba402a598e0d14d3234798a821eae1571`, no ponto aprovado: fase de cópia, índice 36, offset 2.100, total original 3.270 e erro `SOURCE_FLOAT_NONFINITE_UNSUPPORTED`. Antes de registrar a dispensa, o armazenamento confere a ausência de um trabalhador ativo, as 42 páginas salvas e os 2.100 registros no destino. O registro auditável, o avanço para a próxima tabela e a retomada pertencem à mesma transação. Divergência impede a aplicação.

**Para aplicar: atualize a página e clique em Retomar.** A publicação do código, a abertura da página, as consultas de status e a recuperação automática de conexão não aplicam a dispensa. O administrador autenticado fica associado ao registro da decisão. Os dados, arquivos comprimidos, hashes e checkpoints já salvos permanecem preservados. A origem Firebird continua somente leitura.

O total original da tabela continua **3.270**. A conferência posterior compara todos os **2.100 registros preservados** com a origem e confere que a contagem original permanece 3.270; não lê o restante dispensado. **Verificar novamente** respeita a mesma dispensa. Para o lote atual, a tela distingue **301.337 registros na origem**, **300.167 previstos para cópia** e **1.170 dispensados**. A dispensa não conta como cópia nem como conferência; a conclusão aparece como **conferida com dispensa autorizada**.

Há um teto de 650.000.000 bytes para o tamanho total do banco PostgreSQL, com margem verificada antes e depois de cada lote. Esse limite é uma proteção conservadora para o plano atual, não uma medição do espaço livre físico do serviço. Caso ele seja atingido, a carga para para revisão da capacidade; o código não contrata recursos automaticamente.

## Significado da conclusão

`concluido` significa que todos os registros previstos para a cópia privada das 44 tabelas foram conferidos. Se houver a dispensa específica acima, os 1.170 registros dispensados permanecem identificados separadamente e não são apresentados como copiados ou conferidos. **Não significa que todas as telas já passaram a ler e gravar PostgreSQL.** O estado registra `applicationAdapted: false`.

A ativação funcional precisa tratar as colisões com `public.funcionarios` e `public.saidas`, as referências a CARGOS e MATERIASPRIMAS, os fluxos que ainda usam as quatro tabelas excluídas e as regras de negócio implementadas em triggers/procedures. Defaults, generators, triggers e FKs de negócio não são ativados automaticamente por esta etapa. Os clientes já importados não são recarregados.

## Verificação técnica

Os testes locais incluem transporte HTTP e autenticação real com credenciais fictícias, interface no jsdom, codecs e consultas no Firebird 2.5.9 com banco sintético somente leitura, e persistência PostgreSQL via PGlite. A integração do coordenador com o armazenamento foi executada usando o contrato real de 44 tabelas e 719 colunas, incluindo conferência repetida sem novas inserções.

Com as dependências de desenvolvimento instaladas:

```sh
node --test tests/migracao-firebird-*.test.js
```

Os testes não substituem o diagnóstico do endpoint da fábrica. A conexão real pelo Cloudflare e as contagens reais são verificadas no início da execução administrativa. A instalação da tela, por si só, não inicia a cópia.
