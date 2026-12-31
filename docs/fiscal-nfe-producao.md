# NF-e real na consulta de pedidos — primeira versão

## Operação
Na consulta de pedidos, abra **Gerar NF-e**. O modal mantém o ensaio de homologação independente e adiciona a seção de produção. Não usa Claude, ChatGPT ou emissor externo.

1. Informe as condições reais da venda e transporte: pagamento, presença, frete, volumes, espécie e pesos.
2. Confirme que a operação não foi faturada no Sebrae ou outro emissor. A aplicação não consulta automaticamente todo o histórico de NF-e emitidas externamente.
3. Confira a prévia real (cadastro fiscal, endereço, itens, NCM, CFOP, impostos, total, frete, volumes). A nota usa o pedido integral, sem os ajustes da prévia de homologação.
4. Prepare a nota: a aplicação reserva número no PostgreSQL, assina com o A1, valida o XSD e registra o XML, sem transmitir.
5. Só a ação separada **Transmitir NF-e real** envia à SVRS. Sem retorno conclusivo, consulte pela chave após 35 s. O sistema não reenvia automaticamente.
6. Somente após protocolo 100/150 com ambiente 1, chave e digest correspondentes, aparecem XML processado e DANFE em PDF. Se o processamento do XML falhar depois da autorização, não reemita. Consulte os registros e recupere o protocolo.

## Pré-requisitos de implantação (sem produção ativada por padrão)

- Confirme credenciamento em produção, titularidade e validade do A1, regras vigentes da operação, classificação dos produtos e destino fiscal com a contabilidade. Não basta um retorno 107 nem o XSD válido.
- Compare com XML autorizado recente e confirme a última numeração em todos os outros emissores. Reserve uma série exclusiva para este sistema **ou encerre o uso da série no Sebrae antes de iniciar**. A sequência no banco é exclusiva para esta aplicação e não sincroniza outros emissores.
- Defina as variáveis do servidor `FISCAL_NFE_PRODUCAO_CONFIG` (JSON) e `FISCAL_NFE_PRODUCAO_HABILITADA=true` **somente após revisão e homologação operacional**. Nenhuma variável de ativação ou número real é incluída neste commit.
- A configuração precisa conter: `cnpj`, `serie` (inteiro), `numeroInicial` (próximo número livre, inteiro), `serieExclusiva:true`, `vigenciaInicio`, `vigenciaFim` (AAAA-MM-DD), `referenciaContabil` (identificador da aprovação) `informacoesComplementares` (texto aprovado, incluindo informações obrigatórias e fonte da estimativa de tributos, quando aplicável) e `perfis` (lista por código externo e UF de destino).
- Cada perfil precisa conter `codigoExterno`, `ufDestino`, `ncm`, `cfop`, `origem`, `unidade`, `csosn`, `cstIpi`, `cEnqIpi`, `cstPis`, `cstCofins`, `gtin`, `semST`, `semCredito`, `semIbsCbs`, `tributosPercentual` (decimal como texto). Informe os valores aprovados pelo contador, não os valores de teste. O sistema rejeita perfis faltantes, divergentes do NCM cadastrado ou fora do cenário suportado.
- Escopo técnico inicial: CRT 1, Simples sem opção regular IBS/CBS, venda de produção própria para revenda a contribuinte com CNPJ/IE, CFOP 5101/6101; suporta exclusivamente CSOSN 102, IPI 99/enq. 999, PIS/COFINS 49 zerados, sem ST, crédito ou IBS/CBS e SEM GTIN. **Isto não é uma recomendação tributária.** Qualquer outro enquadramento requer implementação e revisão adicionais. Pagamento integral à vista (dinheiro/Pix estático) e frete por conta do cliente sem valor cobrado, operação sem ajustes, sem entrega em endereço fiscal divergente de UF. Não contempla transportador identificado, descontos, faturamento parcial ou parcelado.
- Vigência da primeira versão termina no máximo em 28/02/2027 (a RTC exige nova revisão; fonte: comunicado conjunto RFB/CGIBS de dezembro/2026). A emissão é bloqueada fora da vigência.
- Antes de transmitir pela primeira vez, execute revisão fiscal do XML e DANFE e teste operacional em homologação com dado real conferido. Não use dados fictícios em ambientes oficiais. A emissão real deve corresponder à operação efetiva. Não se deve usar a produção como teste.

## Operação e limites
- PostgreSQL: tabela `fiscal_nfe_autorizacao_producao` separada; trava por série/emitente e por pedido, idempotência e registro antes de rede. Tentativas descartadas/rejeitadas não reaproveitam número: revise a inutilização quando aplicável e mantenha a sequência sob controle. Inutilização, cancelamento, CC-e e manifestação ainda não são implementados nesta entrega; execute pelo emissor fiscal autorizado e reconcilie antes de nova emissão.
- Não altera estoque, financeiro nem o pedido comercial. As regras de vinculação fiscal são versionadas na revisão da prévia e a configuração de produção é vinculada à tentativa. Não são permitidos XML, URLs, números ou certificados vindos da interface.
- Autorização e consulta fixas da SVRS/produção, TLS e A1; homologação continua separada. Fontes: https://dfe-portal.svrs.rs.gov.br/NFe/Servicos e https://sefaz.pb.gov.br/e-fisco/97-nf-e/1428-requisitos-basicos-para-emissao-de-nf-e-na-pb.
- O DANFE é gerado da NF-e processada por `@brasil-fiscal/nfe`; conferir visualmente com XML real antes de usar em circulação. O XSD procNFe é fixado por hash da versão instalada da biblioteca.
- `npm run test:fiscal`: dados, A1, banco e respostas SEFAZ fictícios, sem uso da conta real e sem emissão real.
