# Homologação isolada da #71

Somente para a janela de avaliação da v1.1 do Counter. A branch de homologação contém scripts operacionais que não integram os pacotes do candidato. A publicação depende de decisão posterior do titular.

- O código-fonte do produto permanece em [b582496](https://github.com/Personed/Counter/commit/b5824967d54134e5c806a67baa3e60702a338f51). O verificador confere os 50 arquivos do produto listados em `origem.json` antes de iniciar. A revisão informada em `/healthz` corresponde ao produto. O histórico do Render identifica o commit operacional.
- O [primeiro provisionamento](https://github.com/Personed/Counter/commit/12900ebf9e75fadd51c9e8bdfda8ac331a370331) criou os espaços separados de observação e de integração. O registro pelo manifesto foi concluído nessa etapa. O servidor atual usa somente o cadastro armazenado e não oferece rotas para registrar outro App ou refazer o vínculo.
- A implantação é manual em um único serviço web gratuito e um PostgreSQL temporário com pgvector. Credenciais do App ficam cifradas no banco. Não copie o banco ou as variáveis para outro ambiente. A homologação não recebe segredos comerciais, modelos externos, Docker ou executores.
- A fase de conferência abre um servidor temporário em loopback para verificar uma vez a sessão do observador, a matriz completa, o estado da cobrança e o encerramento da sessão. A verificação de instalação e base usa o App real. Não execute os testes com o banco remoto.

## Reproduzir a validação isolada

Com Node 24 e PostgreSQL 17 local com pgvector, confirme a árvore de origem e use um banco descartável **novo e vazio** chamado `counter_homologacao71_test` em 127.0.0.1. O teste usa o cliente PostgreSQL real, cria dados sintéticos, valida o fluxo de cinco convites de leitura e recusa um retorno de registro sem estado. Não faz chamadas à API do GitHub.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node homologacao/71/check.mjs
CP_TEST_POSTGRES=postgresql://127.0.0.1/counter_homologacao71_test node homologacao/71/test.mjs
```

Para verificar os 14 ativos por HTTPS, use um checkout limpo de **b582496** com `node scripts/check-deployment.mjs "$ORIGEM_HOMOLOGACAO"`. Confira que a revisão pública e a árvore do produto continuam iguais antes da coleta.

## Limites da integração e recuperação

O laboratório impede o uso do projeto dos revisores para o PR de ensaio. A política de auditoria estática é exclusiva do projeto GitHub. Um alerta forte bloqueia o Check. A ausência de alertas é neutra e não certifica a execução de código.

No ensaio, o avanço da branch padrão deixou a API do PR com a base anterior. O Counter retirou o Check desatualizado e rejeitou as leituras divergentes nas três tentativas. Se isso voltar a ocorrer, compare a referência da base e o SHA informado no PR. Sincronize apenas a branch sintética com a base e confirme uma nova entrega assinada e outro Check nos dois SHAs corretos. Reenviar um evento já aceito resulta em deduplicação.

A [issue #71](https://github.com/Personed/Counter/issues/71) contém o estado do ensaio. Use o [roteiro do observador](../../docs/v1.1/PILOTO.md) em privado. Convites de leitura são individuais e só devem ser gerados perto da sessão. Para encerrar a homologação, preserve o agregado, retire o acesso da instalação de teste e desative os recursos temporários com o titular. Não altere a produção.
