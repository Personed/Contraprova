# Publicar o Counter na Vertra Cloud

O serviço web pode ser instalado a partir da branch `main` ou do pacote ZIP. A raiz deve conter `vertracloud.config`, `server.js`, `package.json` e `package-lock.json`. A Vertra hospeda o app Node 24. O Counter e o Brain usam uma única base PostgreSQL no Neon. O servidor inicializa as tabelas na primeira conexão.

A [Vertra exclui pgvector das extensões disponíveis](https://docs.vertracloud.app/databases). O [Neon oferece pgvector](https://neon.com/docs/extensions/pgvector). Para evitar custos novos, use apenas a capacidade já contratada na Vertra e uma organização com [plano Free no Neon](https://neon.com/pricing). Interrompa o provisionamento se faltar capacidade, se houver pedido de upgrade ou se o plano estiver sujeito a cobrança por uso. Não redimensione apps existentes para liberar espaço.

## 1. Preparar os segredos

Em uma cópia local de confiança com Node.js 24, rode `npm run setup`. Ele cria um arquivo `.env` com chaves aleatórias e se recusa a sobrescrevê-lo. Use valores exclusivos para produção. Transfira o código de configuração e a chave de criptografia para as variáveis privadas da plataforma. Transfira o token global apenas se for usá-lo. Mantenha uma cópia segura fora do servidor. A URL e a porta locais ficam no computador de desenvolvimento.

| Variável do app web | Valor |
| --- | --- |
| `NODE_ENV` | A Vertra reserva e injeta a variável. Omita a linha na importação do painel. Fora da Vertra, use `production` para validar o ambiente de produção |
| `APP_URL` | URL HTTPS pública exata, por exemplo `https://meu-counter.vertraweb.app`, sem barra final |
| `SETUP_CODE` | Código privado aleatório para o cadastro inicial. O processo exige essa variável em toda inicialização |
| `ENCRYPTION_KEY` | 64 caracteres hexadecimais para cifrar as chaves de IA dos projetos. Opcional se nenhuma chave por projeto for usada |
| `MCP_TOKEN` | Opcional. Segredo global de cálculo com no mínimo 32 caracteres. Emita os [tokens por agente](unificacao/M3.md) no painel |
| `MCP_ORIGIN` | Origem exata aceita quando o cliente MCP envia o cabeçalho `Origin` |
| `OWNER_PLAN` | `team` por padrão. Aplicado na criação da primeira conta |
| `OPEN_SIGNUP` | `0` para entrada por convite. `1` libera cadastro de outros espaços |
| `DATABASE_URL` | URI direta do Neon com o nome DNS completo, usuário e senha da aplicação |
| `STRIPE_CHECKOUT_PAUSED` | `1` durante toda a preparação, inclusive após ativar o webhook |

Não coloque segredos em `vertracloud.config`, commits, imagens ou no pacote. As variáveis de integrações estão em [Integrações](INTEGRACOES.md). Configure cada grupo somente quando for habilitá-lo.

## 2. Banco de produção

1. Crie um projeto exclusivo do Counter com PostgreSQL 17 em uma região próxima ao app. Prefira São Paulo quando disponível. Confira a organização, o plano e a base de destino antes de alterar o banco.
2. Conecte o `psql` à branch e à base de produção usando TLS. Como proprietário, habilite a extensão uma vez. A aplicação não usa a conta administrativa para instalar extensões.

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

3. Em um projeto novo e exclusivo, crie o [papel de aplicação pelo SQL](https://neon.com/docs/manage/roles), sem associação a `neon_superuser`. Execute o bloco a seguir uma vez no `psql`. O comando `\password` pede a senha sem gravá-la no histórico de comandos. Guarde a senha no cofre. Em uma implantação existente, preserve o papel que é dono das tabelas e as credenciais em uso.

```sql
CREATE ROLE counter_app LOGIN;
GRANT USAGE, CREATE ON SCHEMA public TO counter_app;
\password counter_app
```

4. Na [tela de conexão do Neon](https://neon.com/docs/connect/choose-connection), selecione a mesma branch e base. Use a conexão direta, sem o pooler do provedor. Na URI, substitua o usuário e a senha pelos do papel da aplicação, com os caracteres especiais codificados para URL. O servidor mantém seu próprio pool de até cinco conexões. Cadastre a URI apenas em `DATABASE_URL`. Omita `PG_LOCAL`, `PG_CA`, `PG_CLIENT_CERT` e `PG_CLIENT_KEY`. A aplicação usa a cadeia pública de confiança e valida o certificado TLS e o host.
5. Execute com a identidade da aplicação e o mesmo `search_path`. Confira a versão da extensão, dimensão 2, distância 1 e os dois indicadores verdadeiros. A busca por texto deve reconhecer acentos em maiúsculas.

```sql
SELECT extversion, vector_dims('[1,2]'::vector) AS dimensao,
       '[1]'::vector <-> '[0]'::vector AS distancia,
       to_tsvector('simple', 'INTEGRAÇÃO') @@ plainto_tsquery('simple', 'integração') AS busca,
       has_schema_privilege(current_user, current_schema(), 'USAGE')
         AND has_schema_privilege(current_user, current_schema(), 'CREATE') AS acesso
FROM pg_extension WHERE extname = 'vector';
```

Faça backup e teste a restauração em uma base descartável com a extensão habilitada. Suspenda escritores antigos, inicie uma instância e confira `SELECT version FROM cp_version WHERE id=1`. A versão esperada é **4**. A etapa 3 cria o Brain e a etapa 4 acrescenta os vínculos de prova. As duas rodam conforme necessário na transação de atualização. As chaves clássicas conservam o escopo original. Em caso de falha, corrija o pré-requisito e tente novamente. Em uma base da versão 1, cumpra também o [roteiro de atualização do M0](unificacao/P0.md#atualização-de-uma-instalação). Só retome as réplicas após verificar os dados e a saúde do serviço. Para voltar, interrompa as escritas e preserve uma cópia das alterações novas antes de usar o backup compatível em outro destino.

## 3. Criar o app

**Instalação existente.** O valor `NAME=counter` identifica novas instalações. Para atualizar um app em uso, selecione a aplicação existente e preserve o domínio, as variáveis privadas e o destino do webhook. Confira se `APP_URL` e `MCP_ORIGIN` continuam apontando para a origem configurada.

Para gerar os dois ZIPs de uma revisão, confirme o commit revisado com `git rev-parse HEAD` e rode `npm run dist` na raiz do checkout com Node 24 e Git com suporte a `--add-virtual-file`. O comando imprime os SHA-256 e grava os arquivos em `dist/`. O manifesto de cada ZIP inclui a versão, a função e o SHA de origem. Somente o ZIP `counter-web` vai para o host web. O ZIP `counter-worker` vai para o executor Docker isolado.

O pacote web recusa uma variável `CP_REVISION` conflitante. Ao usar uma branch sem manifesto, configure essa variável com o SHA completo realmente entregue. Compare os hashes dos pacotes com os da origem confiável. Valide antes de promover seguindo [o guia da v1.1](v1.1/README.md).

No painel da [Vertra Cloud](https://vertracloud.app/), crie uma aplicação e importe a branch `main` de `Personed/Counter`, ou envie o ZIP. Confira os valores sugeridos.

| Campo | Valor |
| --- | --- |
| Linguagem e runtime | JavaScript e Node.js 24 |
| Arquivo principal | `server.js` |
| Memória do app | 512 MB iniciais, dimensionar conforme uso |
| Build | `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` |
| Início | `npm start` |
| Reinicialização | Automática |
| Rede | Publicação web ativada. Escolha um subdomínio disponível e ajuste `APP_URL` para corresponder a ele |

O app escuta em `0.0.0.0` com `PORT` da plataforma ou 80. Deixe a porta sob controle da hospedagem. Cadastre as variáveis antes de iniciar. Se preferir validar os formatos previamente, execute `npm ci --omit=dev --ignore-scripts` e `npm run check` em uma cópia protegida com as variáveis de produção. O verificador não chama serviços externos.

Em **Região**, escolha o datacenter próximo ao banco. A região inicial sugerida pode ser outra. Em **Rede e publicação**, ative a publicação web e escolha o subdomínio. A Vertra define a terminação regional ao criar o projeto. Compare o endereço exibido na visão geral com `APP_URL` e `MCP_ORIGIN`. Se houver diferença, corrija as origens e reinicie antes do primeiro acesso ou do cadastro do webhook. Confira nos logs a mensagem `Counter na porta 80 · postgres`.

## 4. Conferir o primeiro acesso

- Acesse `/healthz` no domínio escolhido. HTTP 200 e `ok: true` confirmam resposta do serviço e do banco. O campo `mcp` indica a disponibilidade do token global.
- Acesse `/` em HTTPS, informe um nome, uma senha de ao menos 12 caracteres e o código privado. Depois da primeira conta o código deixa de autorizar cadastros. Crie o primeiro projeto.
- Abra `/lab` para testar o exemplo. Confira o histórico após reiniciar o app. A [medição real](EXECUTOR.md) usa um executor Docker separado.
- Se o navegador perder a sessão ou acusar origem inválida, confira `APP_URL`. Em caso de erro de conexão, verifique se a URI usa o host direto do banco, a porta, o papel e a senha corretos. Não desligue a validação TLS.

## 5. Vincular a Stripe com as compras suspensas

1. Suba o app com `OPEN_SIGNUP=0` e `STRIPE_CHECKOUT_PAUSED=1`. Na primeira publicação, deixe as duas credenciais da Stripe ausentes. Confirme que a URL foi atribuída ao seu app pela Vertra, que o TLS é válido e que `/healthz`, `/` e `/console.mjs` correspondem ao serviço publicado, sem redirecionamento. Confirme o schema 4 no banco.
2. Cadastre os três IDs de preço mensais em BRL e o ID do Portal exclusivo em `STRIPE_PRICE_DEVELOPER`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM` e `STRIPE_PORTAL_CONFIGURATION`. A ausência do último seleciona o Portal padrão da conta.
3. Prepare primeiro a [chave restrita da Stripe](https://docs.stripe.com/keys) e conclua a verificação de identidade. Para receber eventos, consultar assinaturas e rodar o verificador com as compras suspensas, selecione somente leitura de assinaturas, preços, produtos, Portal do cliente e destinos de webhook. A chave de conferência não abre sessões de Checkout ou Portal. Avalie separadamente as permissões de criação de clientes e sessões de Checkout e Portal para a operação comercial.
4. No ambiente de produção da Stripe, procure o destino exato `APP_URL` seguido de `/api/hooks/stripe`. Evite duplicatas. Para o Counter, configure os dez [eventos da conta](../platform/stripe-catalog.mjs) com os objetos completos. Preserve o corpo original e o cabeçalho `Stripe-Signature`. Nunca use uma URL de exemplo ou de prévia. Salve `STRIPE_WEBHOOK_SECRET` e `STRIPE_SECRET_KEY` juntas nas variáveis privadas da Vertra e reinicie. Com apenas uma delas o processo falha na inicialização. Sem as duas o receptor responde 409. Confira as entregas do período de configuração.
5. Execute `npm run check` e `npm run stripe:check -- --live` com as variáveis da implantação. Verifique o retorno a `/#planos`. Confira o recebimento de um evento assinado no destino correto, sem efetuar cobrança. Reenvie apenas um evento autorizado do próprio Counter. Se não houver um evento adequado, mantenha essa evidência pendente. A listagem do destino e o ensaio local não comprovam a entrega.
6. Mantenha as compras suspensas até a decisão da [#26](https://github.com/Personed/Counter/issues/26). Veja o [procedimento de pausa e retomada](unificacao/STRIPE.md#operação-comercial).

## Operação

Mantenha backups do PostgreSQL e guarde `ENCRYPTION_KEY` separadamente. Ao restaurar, use a mesma chave para recuperar as credenciais dos projetos. Trocar a chave sem migrar os dados exige cadastrar novamente as credenciais de IA. Valide a restauração em uma instância separada antes de substituir o banco ativo. Para atualizar, preserve essas variáveis, publique a nova versão e confira `/healthz` e uma execução de referência. Para voltar, reimplante o pacote da revisão anterior e, se necessário, restaure a cópia compatível em uma base separada.

O histórico de medições fica no PostgreSQL. Revise o armazenamento periodicamente. O limite de espaço depende do plano da hospedagem. Não há expurgo automático do histórico de evidências. Os custos de hospedagem, banco, uso de modelos e eventuais tarifas da operadora de pagamentos são independentes dos planos internos do Counter.

Consulte a documentação oficial de [publicação](https://docs.vertracloud.app/how-to-host), [configuração](https://docs.vertracloud.app/configuration), [Node.js](https://docs.vertracloud.app/tutorials/nodejs) e [bancos e certificados](https://docs.vertracloud.app/databases).
