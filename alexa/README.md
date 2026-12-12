# Treino AVN na Alexa

Protótipo para desenvolvimento em pt-BR. Depois do vínculo inicial, o treino é comandado por voz no Echo. A instalação é opcional e fica desativada por padrão.

## Fluxo

1. Diga “Alexa, abrir Treino A V N”. A skill consulta `GET /api/avn/treinos-mobile/alexa/treino-dia` no servidor local e anuncia o primeiro exercício do plano ativo mais recente, pelo dia da semana em Fortaleza.
2. Diga “sim”. A skill confere o plano novamente. Se ele mudou, pede nova confirmação. Também é possível pedir “Alexa, peça ao Treino A V N para iniciar o treino”.
3. O áudio inclui preparação de 30 segundos, nomes, cargas disponíveis, voltas, execução e descansos. A passagem para o próximo exercício é automática. Há um bip por segundo nos três segundos finais de cada fase ou nos segundos disponíveis se ela for mais curta. O sino toca três vezes no início e duas no fim. Sem pausa, só toca o sinal de início na troca.
4. Use “Alexa, pausar”, “Alexa, continuar”, “Alexa, próximo”, “Alexa, anterior” ou “Alexa, parar”. Parar encerra a sessão do treino. Pausar conserva a posição.

O protótipo conduz circuitos cronometrados individuais. Se houver séries avulsas de término manual, informa a limitação antes de iniciar. Os avisos podem ser abreviados quando o intervalo é curto. Se nem o nome couber, o treino não inicia. A credencial do Echo só consulta o planejamento. A skill não registra sessões nem altera cargas.

## Música

O [AudioPlayer](https://developer.amazon.com/en-US/docs/alexa/custom-skills/audioplayer-interface-reference.html) inicia o guia substituindo a reprodução atual. Quando a Alexa informa que há outro áudio em execução ou pausado, a skill pede confirmação antes de substituí-lo. Recusar não envia comandos de reprodução. O estado informado pela Alexa pode variar.

A skill não acessa o catálogo do Amazon Music nem controla o volume independente do serviço. Com dois Echos independentes, pode-se direcionar por voz a playlist a um deles e abrir o treino no outro, sem agrupar os aparelhos. O volume da música fica separado. Para testar uma trilha própria em um único Echo, defina opcionalmente `AVN_ALEXA_TRILHA_LOCAL` com o caminho de um arquivo de áudio autorizado no servidor. O FFmpeg inclui a trilha no guia e diminui seu volume durante falas e sinais. Sem essa variável o guia contém apenas avisos e sinais.

## Configuração de desenvolvimento

1. Use uma instância de teste do AVN com o banco de desenvolvimento, Node.js 22 ou superior e as dependências habituais do servidor. Instale também as dependências da skill com `npm ci --prefix alexa`. A integração usa o FFmpeg do projeto.
2. Crie uma skill Custom, em português do Brasil, com a interface AudioPlayer no console de desenvolvimento da Amazon. Guarde o ID da skill no ambiente de teste.
3. Defina as variáveis abaixo no servidor. Mantenha as credenciais fora do repositório.
4. Execute `npm run pacote --prefix alexa` com a origem configurada. O pacote local em `alexa/build/skill-package` contém o manifesto com a URL preenchida e o modelo de interação. Configure o modelo pt-BR e o endpoint HTTPS `/avn-alexa/skill` no console. Use certificado público confiável na porta 443. Para um certificado curinga, defina `AVN_ALEXA_CERTIFICADO=Wildcard` antes de montar o pacote. Gerar o pacote não publica a skill.
5. Inicie o AVN de teste. Habilite a skill em desenvolvimento para a conta do Echo. Na primeira abertura, a Alexa informa um código de uso único, válido por cinco minutos. No AVN autenticado, entre em `/avn-alexa/vincular`, escolha o perfil e informe o código. A mesma página permite revogar o vínculo. Qualquer pessoa com acesso ao Echo vinculado poderá ouvir o planejamento.
6. Teste no aparelho a pronúncia do nome, o intervalo entre os bipes, a transição para o descanso, a retomada após pausa e o aviso de outro áudio. Confirme também o comportamento ao encerrar e iniciar de novo.

| Variável | Valor |
| --- | --- |
| `AVN_ALEXA_ATIVA` | `1` habilita as rotas extras no servidor. |
| `AVN_ALEXA_ORIGEM` | Origem HTTPS pública do servidor de teste, sem caminho. |
| `AVN_ALEXA_SKILL_ID` | ID completo da skill, iniciado por `amzn1.ask.skill.`. |
| `AVN_ALEXA_SEGREDO` | Segredo estável e aleatório exclusivo da integração. Pode ser gerado com `openssl rand -hex 32`. Uma troca exige novo vínculo. |
| `PORT` | Porta local do AVN. O padrão é 10000. |
| `AVN_ALEXA_VOZ` | Padrão `local`, eSpeak NG em português brasileiro. A opção `polly` usa a voz Camila via AWS e exige credenciais, permissão de síntese e região compatível. Pode gerar custos. |

O SDK valida assinatura, horário e ID da skill. Os códigos e as posições de execução ficam na memória de um processo. O MP3 temporário usa endereço aleatório e aceita solicitações de trechos. Proteja os registros de acesso para evitar gravar esses endereços. A revogação impede novos downloads, mas não apaga bytes já recebidos pelo aparelho. Reiniciar o serviço interrompe a retomada. Planos longos podem exigir nova confirmação enquanto o áudio é gerado.

## Verificação local

Na raiz, com FFmpeg e ffprobe disponíveis no PATH, execute `node --test alexa/tests/*.test.js tests/avn-treino-circuitos-api.test.js`. Os testes usam o SDK, HTTP local, voz local e MP3 real. As requisições da Alexa e o banco de dados são simulados. O teste em um Echo físico e a configuração no console da Amazon são etapas independentes.
