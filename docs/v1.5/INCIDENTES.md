# Receber incidentes e investigar um deploy

Em **Integrações → Incidentes → Abrir incidentes**, selecione uma origem e cole um exemplo sintético. A prévia usa o mesmo filtro do servidor e apaga o campo depois da análise. O exemplo fica no navegador. O resultado mostra os campos permitidos antes de autenticação, deduplicação e cota. Use horários recentes e atualize a página de incidentes depois de importar um índice ou aprovar uma regra.

Quando um sinal sugerir uma falha dependente do esquema, o titular pode [autorizar uma reprodução com estado](REPRODUCAO.md). Essa etapa exige um plano sintético ou previamente anonimizado e um executor habilitado.

## Preparar o projeto

1. Importe o [índice de impacto](../v1.3/IMPACTO.md) do commit publicado e configure a origem para informar o SHA completo. O Counter procura essa revisão entre os 100 índices mais recentes do projeto. O link **Deploy** abre o índice correspondente. Uma versão textual, um SHA abreviado ou uma revisão desconhecida deixam o vínculo vazio.
2. Para sugerir uma hipótese, declare no emissor o nome exato de uma etapa de uma regra de eventos aprovada no projeto. O Counter registra até cinco pares de ID e revisão de regra. Se a regra sair de vigor, o painel identifica a revisão histórica. Coincidência de nomes não comprova causa. A entrega não cria regras, não executa código, não altera Checks nem consome análises.
3. Como titular, abra **Configurar origens** e conecte uma origem por provedor no projeto. Envie somente sinais necessários. Para Grafana e Sentry, configure previamente `ENCRYPTION_KEY` no servidor com 64 dígitos hexadecimais. O servidor cifra os segredos HMAC vinculados ao espaço, projeto, canal e provedor. Para as chaves Bearer, guarda somente o resumo SHA-256.
4. Copie a URL HTTPS do painel. Guarde a chave exibida uma vez no gerenciador de segredos do emissor. Configure `POST` com `Content-Type: application/json`, UTF-8 e sem compressão. Desative a captura de corpos e cabeçalhos no proxy e filtre dados privados já na origem. Uma entrega real passa pela memória do processo web para autenticação e filtragem.

A URL base é `/api/hooks/incidents/<origem>/<canal>`. O servidor resolve o espaço e o projeto a partir do canal e autentica a origem a cada entrega. Não envie parâmetros de URL, `X-Workspace`, `X-Project` nem `X-Agent`. Cookies, tokens MCP e chaves do executor não autenticam o emissor.

## Configurar o emissor

### OpenTelemetry

Use [OTLP/HTTP em JSON](https://opentelemetry.io/docs/specs/otlp/) com `Authorization: Bearer <chave>`. Configure o exportador para enviar traces a `<URL>/v1/traces` e logs a `<URL>/v1/logs`. Desative gzip e limite o lote no exportador. gRPC, Protobuf binário e métricas ficam fora deste receptor.

- Para spans, envie `resourceSpans[].scopeSpans[].spans[]`. Só entram erros com `status.code = 2`, `startTimeUnixNano`, `traceId` e `spanId`.
- Para logs, envie `resourceLogs[].scopeLogs[].logRecords[]`. Só entram registros com `severityNumber` de 17 a 24. Use `timeUnixNano` ou `observedTimeUnixNano` e o atributo `log.record.uid` de até 128 caracteres. Sem esse atributo, o receptor usa trace, span e instante em nanossegundos. Dois logs com a mesma combinação contam uma vez.
- Represente o tempo como texto decimal em nanossegundos e os IDs como 32 e 16 dígitos hexadecimais. Use `deployment.environment.name` e `vcs.ref.head.revision` no recurso. No registro, use `counter.event`, `http.response.status_code` inteiro e, opcionalmente, `vcs.ref.head.revision` para especificar o deploy.

### Sentry

Use uma integração interna dedicada com o [webhook de erros](https://docs.sentry.io/integrations/integration-platform/webhooks/errors/). Cadastre no Counter o ID numérico do projeto no Sentry e o **Client Secret** da integração. Configure a URL gerada na integração. O mesmo par de segredo e projeto só pode estar ativo em um projeto do Counter.

O receptor exige `Sentry-Hook-Resource: error`, `action = created` e a [assinatura em Sentry-Hook-Signature](https://docs.sentry.io/integrations/integration-platform/webhooks/). O HMAC-SHA256 hexadecimal usa os bytes exatos do corpo. Em `data.error`, use `event_id`, `project`, `timestamp` em segundos Unix, `environment`, `release` com o SHA e a tag `counter.event`. Notificações de issues ou fluxos OAuth ficam fora desse canal.

### Grafana

Em [Webhook do Grafana Alerting](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/webhook-notifier/), ative HMAC-SHA256 com a chave exibida. Escolha `X-Grafana-Alerting-Signature` como cabeçalho da assinatura hexadecimal e `X-Counter-Timestamp` para o horário Unix em segundos. O valor assinado concatena o horário, o caractere `:` e o corpo original. A tolerância do relógio é de cinco minutos.

Use a estrutura padrão `alerts[]` com `fingerprint`, `startsAt` e `status` igual a `firing` ou `resolved`. Para recuperação, envie também `endsAt`. Use datas RFC 3339 e os rótulos `git_sha`, `environment` e `counter_event`. O Counter mantém abertura e recuperação separadas.

### Datadog

Na [integração Webhooks](https://docs.datadoghq.com/integrations/webhooks/), configure o cabeçalho secreto `Authorization` com `Bearer <chave>` e use o modelo JSON de monitor abaixo. A variável `$DATE` representa milissegundos Unix.

```json
{
  "id": "$ID",
  "transition": "$ALERT_TRANSITION",
  "timestamp": "$DATE",
  "git_sha": "$TAGS[git.commit.sha]",
  "environment": "$TAGS[env]",
  "event": "$TAGS[counter.event]"
}
```

Use `Triggered`, `Re-Triggered`, `Warn`, `Re-Warn`, `No Data`, `Re-No Data`, `Recovered` ou `Renotify`. Para a prévia, substitua as variáveis por valores sintéticos, como um ID decimal e o resultado atual de `Date.now()` em texto.

## Dados guardados e limites

O envelope `counter/incident/1` contém origem, sinal, instante de observação, ambiente, status HTTP, deploy e hipóteses. O servidor acrescenta ID, recebimento e expiração. Os sinais possíveis são `error`, `warning`, `no_data`, `recovered` e `reminder`. Só entram ambientes `production`, `staging`, `development` ou `test` e códigos HTTP de 100 a 599. Valores opcionais desconhecidos ficam nulos. Mensagens, pilhas, SQL, corpos, usuários, URLs, cabeçalhos, nomes enviados de eventos e identificadores brutos ficam fora da persistência e dos logs da aplicação.

O ID é um resumo SHA-256 do espaço, projeto, provedor e identidade do sinal. Para o Sentry, a identidade inclui projeto e evento. No Grafana entram impressão digital, início e estado. No Datadog entram evento e transição. No OpenTelemetry, spans usam trace e span e logs usam uma das identidades descritas acima. O primeiro registro é preservado até a expiração, inclusive após uma troca de chave.

| Limite | Comportamento |
| --- | --- |
| 128 KiB e 25 registros por pedido | HTTP 413. A contagem ocorre antes de filtrar sinais saudáveis. |
| 180 tentativas por canal, por processo, em 60 segundos | HTTP 429. Inclui tentativas inválidas e reenvios. |
| 60 novos sinais em uma janela de 60 segundos iniciada na primeira inserção e 1.000 registros retidos por projeto | HTTP 429. Cotas compartilhadas entre origens e réplicas. Repetições não gastam essas cotas. |
| Sete dias desde a observação | Eventos vencidos ou mais de cinco minutos no futuro recebem HTTP 400. A remoção ocorre na leitura, na inserção, ao iniciar e a cada hora. |

O servidor rejeita o lote inteiro em caso de formato inválido, autenticação incorreta ou falta de cota. Revise o JSON em HTTP 400, a credencial e a origem em 401 e o formato de transporte em 415. Sucesso retorna HTTP 200 com `{}` em OTLP ou com as contagens `accepted` e `duplicates` nos demais conectores. A consulta autenticada `GET /api/incidents?p=<projeto>` retorna 25 itens por página. Use `next` como `cursor`. Apenas o titular recebe os dados de configuração das origens.

## Verificar e reverter

Execute no Node.js 24 com as dependências do projeto. Use `CP_TEST_POSTGRES` exclusivamente com um PostgreSQL descartável com pgvector para incluir o teste concorrente com duas instâncias.

```sh
node --test --test-concurrency=1 test/incidents.test.mjs
npm test
npm run smoke
```

Os testes usam cargas sintéticas e credenciais locais. Conferem sentinelas nos registros, nas respostas e nos logs, isolamento por projeto, assinatura, reenvio, limites, expiração, prévia sem rede e navegação até o commit. A entrega por contas externas requer configuração no provedor.

Para trocar a chave, use **Trocar chave** e ajuste em seguida o emissor. A chave anterior perde acesso imediatamente. Para parar, suspenda as entregas no provedor e escolha **Revogar** no Counter. O canal perde acesso e o histórico continua até expirar. Antes de voltar a uma versão sem o coletor, aguarde a limpeza ou remova os registros das origens revogadas conforme a política de retenção. Os registros usam `cp_items` e dispensam migração de esquema. Cópias de segurança e logs do proxy seguem os prazos da sua infraestrutura.
