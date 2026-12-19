# Publicar o Contraprova na Vertra Cloud

O serviço web pode ser instalado a partir da branch `main` ou do pacote ZIP. A raiz deve conter `vertracloud.config`, `server.js`, `package.json` e `package-lock.json`. O banco é um serviço separado. O servidor inicializa as tabelas na primeira conexão.

## 1. Preparar os segredos

Em uma cópia local de confiança com Node.js 24, rode `npm run setup`. Ele cria um arquivo `.env` com chaves aleatórias e se recusa a sobrescrevê-lo. Use valores exclusivos para produção. Transfira apenas as três chaves geradas para as variáveis privadas da plataforma. Mantenha uma cópia segura fora do servidor. A URL e a porta locais ficam no computador de desenvolvimento.

| Variável do app web | Valor |
| --- | --- |
| `NODE_ENV` | `production` |
| `APP_URL` | URL HTTPS pública exata, por exemplo `https://meu-contraprova.vertraweb.app`, sem barra final |
| `SETUP_CODE` | Código privado aleatório para o cadastro inicial. O processo exige essa variável em toda inicialização |
| `ENCRYPTION_KEY` | 64 caracteres hexadecimais para cifrar as chaves de IA dos projetos. Opcional se nenhuma chave por projeto for usada |
| `MCP_TOKEN` | Opcional. Segredo global de cálculo com no mínimo 32 caracteres |
| `OWNER_PLAN` | `team` por padrão. Aplicado na criação da primeira conta |
| `OPEN_SIGNUP` | `0` para entrada por convite. `1` libera cadastro de outros espaços |
| `DATABASE_URL` | URI completa do PostgreSQL. Use o host e a porta informados pelo provedor |
| `PG_CA` | Conteúdo PEM da CA, arquivo `.ca.pem` |
| `PG_CLIENT_CERT` | Conteúdo PEM do certificado de cliente, arquivo `.crt` |
| `PG_CLIENT_KEY` | Conteúdo PEM da chave de cliente, arquivo `.key` |

Não coloque segredos em `vertracloud.config`, commits, imagens ou no pacote. As variáveis de integrações estão em [Integrações](INTEGRACOES.md). Configure cada grupo somente quando for habilitá-lo.

## 2. Banco de produção

1. Crie ou escolha um PostgreSQL. No banco gerenciado da Vertra Cloud, abra a aba de conexão e baixe os certificados. Use uma base exclusiva e um usuário com permissão de criação e acesso às tabelas e índices.
2. Copie a URI. Codifique caracteres especiais do usuário e da senha na URL. Use o nome DNS do banco mostrado na plataforma para validar o certificado. Uma URI típica é `postgresql://usuario:senha@host:porta/base`.
3. Cole o conteúdo dos três arquivos nas variáveis indicadas acima, incluindo cabeçalhos e rodapés. Você pode escrever as quebras como `\n` literal. A aplicação passa os certificados ao driver e valida a identidade do servidor. Os parâmetros `ssl*` da URI são removidos para preservar essa verificação.
4. Com outro provedor PostgreSQL, use a CA correspondente ou a cadeia pública padrão. Se ele não exigir certificado de cliente, omita as duas variáveis de cliente. `PG_LOCAL=1` só desativa TLS para endereços de loopback. Não use `ALLOW_SQLITE=1` na Vertra Cloud. O disco da aplicação não é o armazenamento de produção.

## 3. Criar o app

No painel da [Vertra Cloud](https://vertracloud.app/), crie uma aplicação e importe o repositório privado `Personed/Contraprova` na `main` com acesso restrito a ele, ou envie o ZIP. Confira os valores sugeridos.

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

## 4. Conferir o primeiro acesso

- Acesse `/healthz` no domínio escolhido. HTTP 200 e `ok: true` confirmam resposta do serviço e do banco. O campo `mcp` indica a disponibilidade do token global.
- Acesse `/` em HTTPS, informe um nome, uma senha de ao menos 12 caracteres e o código privado. Depois da primeira conta o código deixa de autorizar cadastros. Crie o primeiro projeto.
- Abra `/lab` para testar o exemplo. Faça uma [medição real](EXECUTOR.md), confira o histórico e reinicie o app para verificar a persistência.
- Se o navegador perder a sessão ou acusar origem inválida, confira `APP_URL`. Em caso de erro de conexão, verifique a porta própria do banco, os PEM, a senha e o nome DNS. Não desligue a validação TLS.

## Operação

Faça snapshots do banco e guarde `ENCRYPTION_KEY` separadamente. Ao restaurar, use a mesma chave para recuperar as credenciais dos projetos. Trocar a chave sem migrar os dados exige cadastrar novamente as credenciais de IA. Valide a restauração em uma instância separada antes de substituir o banco ativo. Para atualizar, preserve essas variáveis, publique a nova versão e confira `/healthz` e uma execução de referência. Para voltar, use o snapshot do app e, se necessário, o banco compatível.

O histórico de medições fica no PostgreSQL. Revise o armazenamento periodicamente. O limite de espaço depende do plano da hospedagem. Não há expurgo automático do histórico de evidências. Os custos de hospedagem, banco, uso de modelos e eventuais tarifas da operadora de pagamentos são independentes dos planos internos do Contraprova.

Consulte a documentação oficial de [publicação](https://docs.vertracloud.app/how-to-host), [configuração](https://docs.vertracloud.app/configuration), [Node.js](https://docs.vertracloud.app/tutorials/nodejs) e [bancos e certificados](https://docs.vertracloud.app/databases).
