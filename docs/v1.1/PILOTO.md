# Piloto de compreensão da revisão

A [#71](https://github.com/Personed/Counter/issues/71) mantém a publicação pendente. O titular aprovou encaminhar o candidato para revisão e merge após as verificações técnicas. Até agora não há resultados humanos.

## Ambiente e amostra

1. Registre SHA, versão e origem isolada no relatório. Valide a origem com `npm run check:deployment -- https://origem-de-homologacao` no checkout limpo correspondente. Use somente o projeto sintético, sem vínculo com clientes, pagamentos ou repositórios reais.
2. No checkout verificado, extraia a terceira matriz com `node -e "console.log(JSON.stringify(require('./web/demo.json')[2]))" > /tmp/counter-piloto.json`. Importe o JSON pelo painel em um projeto descartável. Confirme o caso de cinco mudanças pelo gabarito abaixo. Copie o link permanente da revisão.
3. Use cinco revisores distintos que ainda não viram o caso nem o gabarito. Prepare acesso de leitura e uma sessão independente por tentativa. Confirme que o ambiente funciona antes de começar. Não inclua automações, desenvolvedores que conheçam o caso nem tentativas repetidas.
4. Leia a mesma instrução antes de abrir a revisão. Comece a contagem quando o diálogo estiver visível e registre a primeira resposta completa. Não dê dicas. Encerre em 30 segundos. Sem resposta conta como erro. Uma falha de infraestrutura exige repetir a coleta em condições válidas e registrar a ocorrência.

## Instrução para o participante

> Qual é o menor conjunto de mudanças que viola a regra? Quanto era esperado e quanto foi medido nesse conjunto? A versão com todas as mudanças passa?

## Gabarito reservado ao observador

A+B+C, 1.200 esperados, 2.500 medidos, estado final aprovado. Exija os quatro elementos. A ordem das três letras é livre. As 30 ordens divergentes entre 120 simuladas não são 30 execuções independentes.

## Resultado e privacidade

- Use um arquivo temporário fora do repositório com uma lista JSON de exatamente cinco objetos. Cada objeto contém somente `correct` (booleano) e `seconds` (segundos positivos sem arredondar para baixo). Se o tempo acabar, use `false` e 30. Não guarde nomes, contas ou gravações.
- Rode `node scripts/pilot.mjs < /caminho/privado/amostra.json`. O código de saída 0 indica ao menos quatro acertos em até 30 s, 1 indica meta não alcançada e 2 indica dados inválidos. O script só calcula contagens. A verificação de cinco pessoas distintas cabe ao observador.
- Registre na #71 somente o agregado, SHA, ambiente e eventuais limitações. Descarte os registros individuais depois da conferência. Em caso de reprovação, revise o painel e repita com cinco pessoas novas. A publicação requer a decisão posterior do titular e uma nova conferência de paridade.
