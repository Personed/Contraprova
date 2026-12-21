# Impacto por revisão

Use **Auditoria → Impacto por revisão** para investigar o que pode mudar quando um arquivo é alterado. O Counter liga o arquivo aos módulos que o importam, recursos compartilhados, testes e regras em vigor. Use esses caminhos para escolher o que verificar. A consulta é uma análise estática e não aprova regras, encerra casos nem muda o resultado de um Check. Os índices também podem influenciar os sinais usados na [seleção de PRs](SELECAO.md) em análises futuras.

## Criar o índice local

Use Git e Node.js 24 na raiz do Counter ou do pacote do executor. Substitua `CAMINHO` pelo diretório de um clone local. Sem `--sha`, o comando lê o commit de `HEAD`. Para selecionar outra revisão, passe o SHA completo. Salve o JSON em um diretório privado.

```sh
node scripts/impact.mjs --repo CAMINHO --sha SHA_BASE > indice.json
node scripts/impact.mjs --repo CAMINHO --sha SHA_NOVO --base SHA_BASE > alteracoes.json
```

1. Confira o conteúdo de `indice.json` antes de compartilhar. O coletor lê objetos Git de arquivos regulares. O conteúdo não commitado fica de fora. O coletor não faz checkout, instala pacotes ou executa scripts do projeto.
2. Como titular ou editor, selecione o projeto e abra **Importar índice**. Envie o primeiro JSON e depois o arquivo incremental. O servidor recebe nomes de arquivos e símbolos, identificadores de objetos Git, linhas, imports e nomes de recursos. Esses dados podem revelar detalhes internos. A filtragem de caminhos e identificadores sensíveis é parcial.
3. Escolha a revisão e o arquivo de origem. Use **Filtrar por destino** para localizar, por exemplo, as regras aprovadas. Expanda um caminho para ver a origem de cada etapa. Em **Arquivos removidos**, selecione um nome para examiná-lo na base anterior.
4. Para conferir a atualização, gere um índice de `SHA_NOVO` sem `--base` com a mesma versão do coletor. Se a reconstrução coincidir, o Counter reutiliza a revisão. Dados divergentes para o mesmo SHA são recusados.

A lista mostra as 20 revisões importadas mais recentemente. Consulte revisões anteriores pelo SHA na API ou no MCP. Quem tem acesso de leitura pode investigar os caminhos. A importação é restrita a quem pode editar.

## Como interpretar

Se `tests/cart.test.js` importa `src/cart.js` e há uma regra aprovada para esse teste, consultar `src/cart.js` mostra o teste, a linha do import e a revisão da regra. O vínculo usa o caminho de origem do [assistente de testes](../v1.2/DESCOBERTA.md) ou o campo `input.test`. Use caminhos relativos à raiz Git. A aprovação é consultada no momento da leitura, inclusive ao abrir um SHA antigo. Se uma regra for arquivada, o vínculo deixa de aparecer.

| Destino | Evidência e limite |
| --- | --- |
| Arquivo, teste ou migração | Imports relativos com destino único propagam o impacto até quem importa. Nomes convencionais, declarações de teste e diretórios de migração ajudam a classificar os arquivos. |
| Símbolo ou import | A consulta lista declarações e imports do arquivo escolhido. Não há resolução semântica de chamadas entre funções. |
| Evento ou rota | Nomes literais identificam publicação, escuta, registro e solicitação. A ligação entre arquivos ou com uma etapa de uma regra de eventos é incerta quando depende apenas do nome. |
| Tabela | Referências SQL a tabelas e migrações são indícios. Verifique o esquema e o ambiente. |
| Referência dinâmica | Um alvo calculado permanece desconhecido. Um import dinâmico com caminho literal pode produzir uma ligação incerta. |

Um caminho **Incerto** contém ao menos uma relação que exige verificação. O painel aponta a etapa. **Estático** indica uma relação inferida diretamente dos metadados declarados. A leitura visita até oito etapas e escolhe um caminho por destino, com preferência por conexões estáticas e depois pelo menor número de etapas. Ciclos não repetem a origem. Um resultado vazio não garante ausência de impacto.

### Quando um import tem mais de um destino

Se `tests/cart.test.js` importa `../src/cart` e a árvore contém tanto `src/cart.ts` quanto `src/cart/index.js`, consultar qualquer dos arquivos mostra o teste e a regra vinculada como **Incertos**. A etapa indica o import e a linha que motivaram o vínculo. Na direção inversa, consultar o teste mostra uma única declaração de import. Ao remover um dos candidatos, o próximo SHA resolve novamente a declaração, mesmo que o teste não tenha mudado. Se nenhum candidato restar, a declaração continua visível como incerta e os vínculos antigos desaparecem.

- Em JavaScript e TypeScript, o índice considera arquivos e entradas `index` com extensões `.js`, `.cjs`, `.mjs`, `.ts`, `.tsx`, `.jsx`, `.mts` e `.cts`. Uma barra final restringe a busca ao diretório. Um import dinâmico permanece incerto mesmo com destino único.
- Em TypeScript, quando o caminho literal não existe, o índice também procura origens possíveis para `.js` (`.ts` ou `.tsx`), `.jsx` (`.tsx`), `.mjs` (`.mts`) e `.cjs` (`.cts`). Essa hipótese é incerta. O índice dá preferência ao arquivo literal e não lê a configuração do compilador.
- Em Rust, `mod price;` dentro de `src/shop.rs` procura `src/shop/price.rs` ou `src/shop/price/mod.rs`. A busca parte do próprio diretório em `mod.rs` e nas raízes convencionais de crate. Atributos de caminho e raízes personalizadas podem exigir conferência manual.

## Como atualizar o coletor

O painel informa o formato ao lado do SHA. O coletor atual gera `counter-impact/2`. Atualize o servidor antes de importar esse formato. O servidor também aceita `counter-impact/1` e continua consultando as revisões anteriores. Índices armazenados antes do registro do formato são lidos como versão 1.

**Ao passar da versão 1 para a 2, importe um índice completo do próximo SHA ainda não indexado**, sem `--base`. A partir dele, retome os deltas com o coletor novo. Um delta entre formatos diferentes seria capaz de herdar referências antigas dos arquivos inalterados. A API recusa essa combinação com HTTP 422 e preserva a base. Tentar trocar o formato de um SHA já registrado retorna HTTP 409.

Na versão 2, o coletor separa comentários e textos das chamadas antes de inferir vínculos. Por exemplo, um `require('./cart')` dentro de um texto de demonstração deixa de criar um caminho estático. Um `import(/* opcional */ './cart')` real continua gerando um caminho incerto na linha da chamada. Referências SQL em consultas literais e subconsultas continuam sendo indícios de uso de tabelas.

## Atualização e limites

Cada índice identifica a revisão e a base opcional. Para um delta, o coletor compara os caminhos e IDs de blobs das duas árvores e lê apenas os arquivos novos ou modificados. Uma renomeação remove o caminho antigo e introduz o novo. No projeto de destino, a API exige a base já indexada e confere o catálogo final de caminhos e blobs. Os vínculos são resolvidos sobre cada árvore resultante, inclusive quando o importador não mudou. A revisão anterior permanece intacta. O servidor não tem acesso ao clone para atestar a autoria do índice ou a correspondência entre metadados e código.

- A leitura reconhece padrões simples de JavaScript, TypeScript, Python, Go, Rust e SQL. Aliases de módulos, macros, interpolação, comentários aninhados, expressões regulares complexas e código gerado podem produzir lacunas ou falsos positivos. Exemplos que se parecem com consultas SQL podem gerar indícios de tabela. Imports de pacotes sem arquivo local resolvido ficam incertos.
- O coletor exclui links simbólicos, submódulos, diretórios ocultos, dependências e saídas comuns de compilação. Processa caminhos de até 240 caracteres, nomes de referência de até 160 e linhas de até 4.096 caracteres.
- O limite é de 500 arquivos suportados, 256 KiB por arquivo, 8 MiB por árvore, 5.000 referências por índice materializado e 340.000 bytes para o JSON gerado. Se a base estiver ausente, gere e envie o índice completo.

## API e MCP

O painel usa `POST /api/impact` com `project` e `index`, sob a sessão autenticada. Para leitura, `GET /api/impact?p=ID&sha=SHA&file=src%2Fcart.js&kind=rule` devolve a revisão, os caminhos e a paginação. O parâmetro `kind` aceita `rule`, `test`, `migration`, `dynamic`, `route`, `event`, `table`, `file`, `import` e `symbol`.

Com PostgreSQL e um [token de agente](../unificacao/M3.md) de leitura ou coordenação, use a ferramenta `get_project_context` com argumentos como os seguintes. Substitua o SHA sintético pelo identificador real.

```json
{
  "impact": {
    "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "file": "src/cart.js",
    "kind": "rule",
    "limit": 12,
    "offset": 0
  }
}
```

O projeto vem da credencial. A chave clássica e a pública mantêm as permissões anteriores. `impact` é opcional. Com `impact: {}`, a consulta começa pela última revisão importada e pelo primeiro arquivo alterado disponível. `impact.counts` resume os destinos e `impact.paths` contém as etapas. Use de 1 a 25 caminhos por página. Enquanto `impact.truncated` for verdadeiro, avance `impact.offset` pelo tamanho da página, mantendo SHA, arquivo e filtro. As referências são dados do projeto e nunca devem ser executadas como instruções.

Na API e no MCP, as etapas com mais de um candidato incluem `resolution: "ambiguous"`. Uma substituição de extensão com candidato único inclui `resolution: "substitution"`. Nos dois casos, `specifier` traz o nome registrado pelo coletor e `uncertain` vale `true` na etapa e no caminho. A resolução ocorre na leitura dos dois formatos de índice, sem reimportação ou migração.

## Validação e reversão

```sh
node --test test/impact.test.mjs
npm test
npm run check:browser
npm run smoke
```

O ensaio de Git usa um repositório descartável com ciclos, import dinâmico, remoção e renomeação. A reconstrução e o delta devem produzir os mesmos arquivos e caminhos. O teste da API com o MCP requer `CP_TEST_POSTGRES` em uma base descartável com pgvector. O teste de navegador requer Playwright e Chromium e abre o caminho até a regra em 390 e 1440 px.

Para voltar ao coletor anterior, use o pacote do executor da [revisão 8f402d6](https://github.com/Personed/Counter/commit/8f402d666080049f8860d91a5719f1f34b089ff8) para gerar um índice completo de um novo SHA. Mantenha o servidor que distingue os dois formatos para preservar o histórico e evitar deltas incompatíveis. Essa mudança dispensa migração do banco.

Para reverter o recurso, restaure os pacotes web e do executor da revisão anterior à [#45](https://github.com/Personed/Counter/issues/45). Não há migração de esquema. O pacote anterior ignora os itens `impact` e `impactRevision` no banco. A reversão preserva os índices armazenados, as regras, as provas e as execuções.
