# Integrações e planos

O núcleo funciona sem credenciais externas. As variáveis ficam no ambiente privado do processo web. Reinicie o processo após alterá-las. Para validar o formato antes de publicar, rode `npm run check` com a configuração correspondente.

## GitHub App

1. Crie um [GitHub App](https://github.com/settings/apps/new) com a página inicial igual a `APP_URL`. A URL do webhook é `https://seu-dominio/api/hooks/github`. Selecione envio em JSON e defina um segredo aleatório exclusivo.
2. Autorize leitura de **Contents**, **Metadata** e **Pull requests** e leitura e escrita de **Checks**. Assine eventos de **Pull request** e **Push**. Em instalações existentes, ajuste também as assinaturas do aplicativo antes de reativar os Checks. O serviço também trata remoção de repositórios da instalação e desinstalação.
3. Configure `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY` com o PEM RSA completo e `GITHUB_WEBHOOK_SECRET`. Aceita quebras de linha ou `\n` literal no PEM. `GITHUB_APP_SLUG` é opcional e habilita o atalho de instalação no painel.
4. Instale o app apenas nos repositórios escolhidos. Em **Integrações**, copie o código exclusivo do projeto para `.counter/connect.txt` na branch padrão do repositório escolhido. Faça commit por seu fluxo normal. Informe `proprietário/repositório` e confirme. O arquivo pode ser removido após a verificação.
5. Cadastre uma regra, aprove-a e vincule o [executor](EXECUTOR.md). Abra um PR interno, em estado pronto para revisão, mirando a base configurada. Verifique **Auditoria**, **Executor** e o Check **Counter** no GitHub. Exigir o Check para merge é uma configuração à parte nas regras do repositório.

Para avaliar um grupo de merge, atualizar comentários no PR ou permitir novas execuções pelo GitHub, consulte as [permissões e os eventos por recurso](v1.4/FILA.md). O diagnóstico em **Integrações** indica quais recursos a instalação autoriza.

Para habilitar [propostas de correção](v1.6/PROPOSTAS.md), confira as permissões adicionais de escrita e as restrições de CI. A função começa desativada e exige autorização do titular para cada rascunho.

### Atualizar o vínculo

Repositórios já conectados mantêm o vínculo. Se uma conexão estiver em andamento, o serviço só consulta o arquivo anterior quando o GitHub retorna 404 para `.counter/connect.txt`. Um código incorreto no caminho novo interrompe a verificação.

Se a proteção de branch exige o Check anterior, confirme que o GitHub App publicou **Counter** para a revisão atual e substitua o nome exigido nas regras de proteção. As tentativas de recuperar um Check já enviado conferem o aplicativo, o commit e a geração antes de criar outro.

### O que é verificado

O webhook valida a assinatura HMAC sobre os bytes recebidos. O servidor consulta o PR com uma credencial temporária da instalação. Reentregas idênticas são deduplicadas. Quando a revisão paralela está ligada, o lote inclui o PR em questão e até quatro outros PRs internos abertos na mesma base entre os 100 primeiros consultados. O próprio PR aparece primeiro. O executor confere a autorização de todos os autores incluídos. PRs de forks e rascunhos ficam fora.

Quando faltam vagas, a [seleção por risco](v1.3/SELECAO.md) prioriza contratos, recursos, interações anteriores e arquivos compartilhados. Em **Integrações → IA e políticas**, o titular pode ajustar o orçamento e fixar ou excluir vizinhas com justificativa. Em **Auditoria**, confira as contagens e os motivos de cada decisão, inclusive para os PRs fora da matriz.

O painel aceita a saída de `git diff`. Para o GitHub, a auditoria examina até 300 arquivos do PR que gerou o evento. A mesma análise se aplica às duas entradas.

| Situação observada | Tratamento padrão |
| --- | --- |
| Exclusão isolada de teste, perda de verificações em um trecho, teste desativado ou erro suprimido | Alerta forte. Uma exclusão integral conta uma única vez. |
| Mocks novos, comparação relaxada, verificações reunidas em um laço que usa a variável de iteração | Revisão manual. Uma tabela pode conter menos casos do que a versão anterior. |
| Testes retirados com pelo menos dois módulos relacionados no mesmo pacote | Revisão em grupo quando os nomes ou as pastas coincidem e os arquivos alterados indicam a retirada do recurso. |
| Instalação com `npm ci --ignore-scripts` | A opção isolada não sinaliza falha. Supressões adicionais como `|| true` continuam fortes. |
| Arquivo sem patch ou além da página limite | Fica pendente e bloqueia. Recursos estáticos removidos na pasta de uma retirada identificada continuam registrados como sem diff e acompanham a revisão do grupo. |

O Check bloqueia por alertas fortes ou arquivos pendentes quando o bloqueio está ligado. A aplicação mostra até 40 achados e o GitHub recebe até oito no resumo inicial. Os totais incluem todos os achados. Revise as retiradas e os casos das tabelas antes de aprovar. A heurística vê somente o diff, pode confundir recursos com nomes parecidos e não mede cobertura. Um arquivo sem patch permanece sem inspeção textual.

Com executor e regras, o Check aguarda a matriz. Em **Integrações → IA e políticas**, somente o titular pode escolher como o Check avalia os participantes.

| Política | Estados obrigatórios | Exemplo com base e A aprovados, B divergente e A+B aprovado |
| --- | --- | --- |
| Lote obrigatório (padrão, inclusive nos projetos existentes) | Todos os estados da matriz selecionada | O Check de A bloqueia o lote e indica B como mínimo |
| PR individual | Base e PR alvo isolado em cada regra | O Check de A passa e relata B como mínimo exploratório |

Se apenas A+B divergir, a combinação aparece como interação envolvendo o alvo. Qualquer divergência ou medição inconclusiva em um estado obrigatório impede o sucesso. Uma auditoria bloqueante do diff do alvo impede o sucesso nos dois modos. A configuração individual mantém as medições exploratórias no histórico e a validação de correções continua exigindo a matriz inteira aprovada.

A [cobertura de estados](v1.3/COBERTURA.md) é exaustiva por padrão. Com quatro ou cinco participantes, o titular pode limitar a avaliação a pares ou trios de risco e seus vizinhos. Se a amostra deixar lacunas e não houver falha obrigatória, o Check pede nova execução nas duas políticas. Confira o plano e o limite de avaliações no resumo do Check.

O Check informa a base, o PR auditado, os participantes, as mudanças conhecidas fora da matriz e a cobertura observada. Com `APP_URL` configurada, o link de detalhes abre o ensaio no painel e exige acesso ao projeto. Confira o resultado individual e os demais mínimos em **Executor → Fila e resultados**.

Sem executor ou regras e com exigência ligada, o Check solicita ação. Com a exigência desligada, a revisão estática sem bloqueios termina como neutra. Um novo commit ou alteração de etiqueta provoca nova análise. O fechamento de PR cancela trabalhos pendentes associados.

### Vigência dos Checks

Cada análise guarda uma geração por projeto e PR alvo, a referência e o SHA da base, a instalação, o repositório, os PRs e commits ordenados, as versões das regras e a política. O servidor invalida o lote diante de um push na base, alteração de participantes, conversão em rascunho, fechamento, mudança de base, credencial do executor, regra aprovada ou política relevante. Webhooks fora da base configurada não iniciam trabalho. O evento de troca de base também alcança a referência anterior.

Antes de publicar, o servidor consulta os PRs e a referência Git e verifica se o trabalho ainda pertence à geração vigente. Toda publicação de sucesso é seguida de nova leitura. GitHub e PostgreSQL não têm confirmação atômica em conjunto. Se o estado mudar durante o envio, pode haver um sucesso transitório. O servidor enfileira a correção do Check antigo para `action_required` e solicita a análise atual se o PR continuar elegível. Uma resposta atrasada só pode alterar o ID da geração correspondente.

O publicador tenta até três vezes com intervalos de 30 e 60 segundos. Após falhas de leitura, tenta marcar o Check para intervenção. Se a instalação também impedir a escrita, verifique **Atividade**, restabeleça o acesso e solicite nova análise pelo PR. Confira o vínculo e a geração atual antes de liberar a mudança. Retentativas de publicação e reentregas não descontam outra cota. Uma análise de uma nova composição consome uma unidade.

## Incidentes de produção

Em **Integrações → Incidentes**, confira a prévia local antes de habilitar uma origem. O [guia de incidentes](v1.5/INCIDENTES.md) descreve a autenticação de OpenTelemetry, Sentry, Grafana e Datadog, o vínculo com o deploy, a retenção e a revogação. O recebimento é opcional e não dispara medições.

## IA e memória de decisões

Em **Integrações**, selecione OpenAI ou Anthropic, informe um modelo da sua conta com saída estruturada e descreva o JSON de entrada do adaptador. Para o exemplo, use `{"total":1200}` e explique que o valor observado corresponde aos tokens debitados uma vez por geração. Para estimar custos, informe tarifas em reais por milhão de tokens de entrada e de saída.

- **Chave própria por projeto**. Defina `ENCRYPTION_KEY` no servidor e cadastre a chave em **Integrações**. O valor é cifrado com AES-256-GCM e vinculado ao projeto. Trocar de provedor remove a chave anterior. Mantenha uma cópia da chave de cifragem junto da estratégia de recuperação.
- **Chave do servidor**. `OPENAI_API_KEY` ou `ANTHROPIC_API_KEY` atendem ao espaço inicial. Com `SHARE_AI_KEY=1` outros espaços também podem consumir seu saldo. Uma chave de projeto tem preferência.
- **Dados enviados**. A geração manual inclui o pedido, o contrato de entrada e um resumo de até 15 regras aprovadas. A geração automática é desativada por padrão. Se habilitada, envia também o título do PR e até 1.500 caracteres do patch de cada um dos 12 primeiros arquivos. A filtragem de segredos é parcial. Revise as regras de privacidade antes de ativar esta opção.
- **Decisões**. A IA propõe entrada sintética, resultado esperado, justificativa e possível correção. O titular revisa e aprova o rascunho. Aprovar uma nova versão arquiva a anterior. Cada projeto admite 500 versões no total, com 25 simultaneamente aprovadas. Nenhuma sugestão edita o código automaticamente.

O servidor usa [Responses](https://platform.openai.com/docs/api-reference/responses) e [Messages](https://platform.claude.com/docs/en/api/messages). As tarifas reais dependem dos contratos de cada provedor. O registro usa tokens informados pela API e tarifas configuradas, arredondadas em centavos por geração. Custos externos, descontos e cache podem gerar diferenças.

## MCP

Configure no cliente MCP a URL `https://seu-dominio/mcp` em Streamable HTTP com `Authorization: Bearer SEU_TOKEN`. As chamadas usam POST e JSON. Se houver cabeçalho Origin, defina `MCP_ORIGIN` com a origem exata permitida. Clientes que exigem OAuth ou CORS de terceiros precisam de integração adicional. Mantenha o token na área privada de segredos do cliente.

| Credencial | Recursos |
| --- | --- |
| `MCP_TOKEN` global, opcional | Prompt `provar_interacao` e ferramentas `analisar_matriz` e `exemplo_cobranca` |
| Chave clássica `cpr_` do projeto em **Integrações** | Recursos anteriores e `consultar_projeto` com regras aprovadas, entradas sintéticas e as 30 regressões abertas mais recentes desse projeto |
| Token `cpm_` de leitura | `get_project_context` com regras aprovadas, casos, execuções e memória do projeto |
| Token `cpm_` de coordenação | Consulta de contexto, registro de decisões e vínculos, tarefas, reservas e checkpoints |

Para [conferir uma entrega na CLI ou no VS Code](v1.4/INSPECAO.md), prefira um token de leitura com validade curta. A rota `GET /api/inspect` aceita tokens de agente do projeto e respeita a expiração e a revogação a cada consulta.

As duas consultas de projeto expõem `ruleRevision` e, nas [medições v2](v1.2/CONTRATOS.md), o campo `contract`. A calculadora `analisar_matriz` continua restrita aos inteiros do formato original.

No painel, abra **Integrações → MCP · Agentes**. O titular pode emitir, trocar e revogar tokens. Cada token de agente exige PostgreSQL com pgvector e tem uma validade própria. Copie o segredo ao emitir. A chave clássica continua limitada à leitura anterior e a credencial do executor é independente do MCP. Consulte o [contrato HTTP e os exemplos de retomada](unificacao/M3.md). As entradas e descrições retornadas podem ser compartilhadas com o assistente conforme as configurações do cliente. Use somente dados apropriados.

`analisar_matriz` aceita o resumo de `node resumo.mjs antes.json`. Com `{"expected":1,"values":[1,1,1,2]}` a base, A e B passam e A+B diverge. A máscara soma A=1, B=2, C=4, D=8 e E=16. Use `null` quando não houver medição confiável.

## Contas, uso e cobrança

A primeira conta cria o espaço inicial, controlado por `OWNER_PLAN` no cadastro e independente do Stripe. Outras contas ganham um espaço Free. O titular pode convidar colaboradores em **Equipe**. Convites são de uso único e valem por 24 horas. As sessões expiram em sete dias. Alterar a senha revoga as outras sessões. Guarde credenciais em um gerenciador. Esta versão não envia e-mails de recuperação.

| Perfil | Permissão |
| --- | --- |
| Leitor | Consulta o painel e os relatórios do espaço |
| Editor | Também propõe regras, solicita geração, importa medições, audita diffs e acompanha regressões |
| Titular | Também aprova regras, cria projetos, gerencia credenciais, agenda trabalhos, gerencia membros e assinatura |

As ofertas abaixo são configurações iniciais editáveis em `platform/common.mjs`. O período de uso é o mês civil UTC. Cada importação válida, auditoria manual, solicitação manual de geração, agendamento manual ou revisão automática de PR consome uma unidade. O lote automático conta uma vez. Uma solicitação de geração já enviada pode consumir cota mesmo se o provedor devolver erro.

| Plano | Preço mensal proposto | Projetos | Análises | Pessoas |
| --- | ---: | ---: | ---: | ---: |
| Free | R$ 0 | 1 | 30 | 1 |
| Developer | R$ 29,90 | 5 | 500 | 1 |
| Pro | R$ 79,90 | 20 | 2.000 | 1 |
| Team | R$ 199,90 | 50 | 5.000 | 10 |

Em downgrade, o histórico é preservado. O limite de projetos vale na criação e o plano individual suspende acessos de membros adicionais. Para separar métricas por agente, use a etiqueta `agent:nome` no PR ou preencha a lista na importação. Sem etiqueta, o GitHub fornece o nome do autor. Custos declarados são divididos entre os agentes distintos. Participação em uma combinação problemática é uma associação estatística.

### Stripe

1. Use um ambiente de teste com preços mensais ativos em BRL. Informe `STRIPE_SECRET_KEY` e os IDs das ofertas em `STRIPE_PRICE_DEVELOPER`, `STRIPE_PRICE_PRO` e `STRIPE_PRICE_TEAM`. O preço unitário precisa corresponder a 2.990, 7.990 ou 19.990 centavos, respectivamente. No portal, habilite gestão do pagamento, cancelamento e troca restrita a esses preços. Use `STRIPE_PORTAL_CONFIGURATION` para escolher uma configuração específica ou deixe em branco para usar a padrão.
2. Cadastre o destino HTTPS `/api/hooks/stripe` na origem de `APP_URL`. Guarde o segredo desse destino em `STRIPE_WEBHOOK_SECRET`. Inscreva os [eventos usados pelo servidor](../platform/stripe-catalog.mjs) e rode `npm run stripe:check`. Para encaminhamento local com a CLI, siga o [roteiro de teste](unificacao/STRIPE.md).
3. Em **Planos**, use o titular de um espaço secundário. Só a confirmação do webhook assinado com a assinatura vigente em estado `active` ou `trialing` e preço reconhecido libera o plano. Se o titular voltar do Checkout antes da confirmação, a tela mantém a cota atual, oculta novas compras e consulta o plano por até dois minutos. Depois disso, **Verificar novamente** repete a consulta sem abrir outro Checkout. O cancelamento e a saída do portal retornam a **Planos** sem iniciar a espera.
4. Para suspender novas sessões de Checkout, use `STRIPE_CHECKOUT_PAUSED=1` e reinicie as réplicas. Mantenha chaves, ofertas, portal e webhooks. Veja como tratar sessões abertas e conferir a configuração comercial separadamente no [guia de operação](unificacao/STRIPE.md#operação-comercial).

### Cupons no Checkout

Crie o cupom e o [código promocional](https://docs.stripe.com/billing/subscriptions/coupons) na Stripe. Restrinja a oferta aos produtos e clientes elegíveis e defina a duração do desconto, a data de expiração e o limite de resgates. Confira as promoções existentes na conta, pois códigos sem restrição de produto podem valer para outros planos.

Para consultar o código antes do redirecionamento, a chave restrita do servidor precisa de **Promotion Codes → Read**. O Counter não precisa criar ou alterar cupons. Ele envia o texto para a [consulta de códigos ativos](https://docs.stripe.com/api/promotion_codes/list) e guarda apenas o ID da promoção na reserva do pedido. Evite registrar o corpo das requisições de cobrança e as consultas à Stripe.

Em **Planos**, escolha uma oferta, preencha **Código promocional (opcional)** e clique em **Continuar para a Stripe**. O Counter abre uma única sessão com o desconto aplicado ao preço de catálogo em BRL. Um código recusado interrompe a compra antes do redirecionamento. Sem código, a sessão continua oferecendo o campo hospedado pela Stripe.

Confira o valor de hoje e o das renovações. Com total zero, o Checkout dispensa o meio de pagamento. Se o desconto for temporário, as faturas posteriores poderão ter saldo a pagar.

As sessões já abertas mantêm as opções originais até expirar. O retorno ao painel só mostra o plano pago depois que o webhook confirmar uma assinatura elegível. Veja o [roteiro de verificação](unificacao/STRIPE.md#cupons-e-total-zero).

Referências de [GitHub Apps](https://docs.github.com/en/apps/creating-github-apps), [GitHub Checks](https://docs.github.com/en/rest/checks/runs), [Stripe Checkout](https://docs.stripe.com/billing/subscriptions/checkout) e [webhooks Stripe](https://docs.stripe.com/webhooks).
