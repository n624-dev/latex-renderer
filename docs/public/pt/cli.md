---
slug: cli
category: CLI
title: Converter documentos e baixar resultados com a CLI
description: Compile TeX no terminal e baixe o PDF, o registro e as prévias.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "6db9f5fd3220"
translatedFrom: "97c9b3fde5e1"
---

No diretório que contém `main.tex`, execute `n624-latex main.tex` para salvar o PDF nesse mesmo diretório. No primeiro uso, [instale a CLI](/pt/docs/client/) e configure a conexão.

Para ver a ajuda no idioma do terminal, execute `n624-latex render --help` ou `n624-latex admin --help`. No servidor, use `sudo n624-latex server config --help --format text`. A configuração do servidor retorna JSON por padrão. Em scripts, adicione `--json` aos comandos de documentos e administração.

No terminal, execute `n624-latex` sem argumentos ou use `n624-latex menu` (`latex-render menu`). Digite um número para escolher. Esc volta ao menu anterior. Ctrl+C ou o fim da entrada encerra o menu. A troca de conexão só vale nesta sessão. Pressione Enter para recusar a exclusão ou substituição. O menu não abre com `--json` nem com a entrada ou saída redirecionada.

No terminal, omita o ID em `n624-latex jobs download` ou `n624-latex admin api-keys rotate`. Mova `>` com as setas e pressione Enter ou digite um número. Confira o nome antes de excluir ou trocar.

Na CLI de administração, `api-keys get` mostra todas as chaves, `revoke` inclui as expiradas ainda não revogadas e `rotate` mostra apenas as ativas. Se a lista e os detalhes retornarem 403, confira o ID digitado antes de confirmar a alteração. Antes de aprovar o acesso, confira o nome, o e-mail e o provedor. Sem identificar o solicitante, a aprovação é bloqueada. Ao vincular uma conta existente, confira também seu nome e e-mail.

Antes de aprovar ou recusar, a CLI compara os detalhes do pedido selecionado com a lista. Confira o provedor de login e o ID nesse provedor. Para aprovar, verifique se a conta será criada ou vinculada, confira a função e digite y minúsculo.

Escolha um Project, uma revisão, um Job ou um Source na lista. Use **Ver mais** para avançar. Filtre por estado as tarefas da conta, incluindo as avulsas. As prévias de rascunhos ficam de fora. Selecione um Source para ver os arquivos. O último item selecionado ou criado aparece primeiro até você mudar de conexão.

O menu permite adicionar arquivos ou continuar. Se faltar um arquivo, `--check-files` interrompe a conversão antes do envio. Repita `--add-file` para cada caminho indicado. Só a cópia enviada muda.

Confira a remoção ou as integrações no menu de instalação antes de confirmar. Por padrão, conexões, chaves e habilidades são mantidas.

Ao alterar o rascunho ou os requisitos, o menu mostra e usa a versão atual. Se houver conflito, compare e mescle as duas cópias antes de tentar de novo. Depois de renderizar ou fazer um teste, confira o estado e baixe os resultados ou veja o erro. Na limpeza, escolha revisões e confira o que será excluído e mantido.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Autenticação {#認証}

Abra a tela de configuração em um navegador para salvar a chave de API.

```sh
n624-latex setup --gui
```

Se não puder abrir o navegador, por exemplo em uma sessão SSH, registre a chave pela **entrada padrão** para que ela não apareça nos argumentos do comando. No Bash ou Zsh, execute a primeira linha, cole a chave, pressione Enter e execute as linhas seguintes.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

No Windows, você também pode usar a [entrada oculta do instalador](/pt/docs/windows/#インストール).

Os comandos abaixo verificam se há uma chave salva e removem a chave, respectivamente.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` mostra a origem efetiva da conexão e a fonte da credencial: o nome de um perfil salvo, a variável de ambiente `LATEX_RENDER_API_KEY` ou nenhuma fonte. Com `--json`, consulte os campos `origin` e `credentialSource`.

- Se você não escolheu explicitamente uma conexão, `LATEX_RENDER_API_KEY` tem prioridade sobre a chave salva.
- `logout` remove o perfil selecionado e mostra o caminho do arquivo de credenciais antigo, se ainda existir (JSON: `legacyCredentialPath`). Em caso de sucesso, `removed` é sempre true. `profileRemoved` e `legacyRemoved` indicam o que foi excluído.
- `n624-latex auth logout --remove-legacy` também exclui esse arquivo, mesmo sem perfil. Os outros perfis mantêm suas cópias. O MCP local verifica as credenciais a cada chamada. As operações em andamento podem ser concluídas. Quando necessário, desative a variável de ambiente ou revogue a chave no servidor separadamente.

### Escolher o servidor {#接続先サーバー}

Execute **`n624-latex connection`** para gerenciar as conexões em um menu no terminal.

1. Adicione uma conexão informando um nome, a URL HTTPS do seu servidor e uma chave de API emitida por esse servidor. A chave não aparece enquanto você digita.
2. Se tiver várias conexões, defina a mais usada como padrão.

`n624-latex main.tex` usa a conexão padrão. Com `n624-latex --profile work main.tex`, você escolhe outra para um único comando. No Local MCP, defina `LATEX_RENDER_PROFILE=work` no ambiente de inicialização.

Para reutilizar uma chave salva por uma versão anterior, escolha **Import saved key** e confirme o servidor ao qual ela pertence. Para automatizar, execute `n624-latex connection migrate work https://latex.example.com --confirm-origin`. Uma chave salva só é usada com o servidor confirmado.

Para registrar um servidor sem interação, passe a chave pela entrada padrão.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

Em CI, você pode definir juntas `LATEX_RENDER_BASE_URL` e `LATEX_RENDER_API_KEY`. Se escolher explicitamente uma conexão, será usada a chave salva dela.

## Configuração e diagnóstico {#セットアップと診断}

Abra a configuração da conexão e das integrações com `n624-latex setup`. Se a conexão falhar, verifique primeiro o estado com os comandos abaixo. Se `n624-latex` não for encontrado, consulte [Instalação e PATH](/pt/docs/troubleshooting/#インストール-ログイン).

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` inspeciona a instalação e as credenciais em modo somente leitura e omite o valor da chave de API. Se encontrar problemas, retorna o código de saída `2`.

| Instalação | Atualização e reparo |
| --- | --- |
| APT | [Atualize com APT](/pt/docs/client/#apt-版の更新) ou [reinstale](/pt/docs/client/#状態確認と修復) os pacotes danificados. [Registre o Local MCP manualmente](/pt/docs/mcp/#local-mcpの登録). |
| Homebrew | [Atualize com Homebrew](/pt/docs/client/#homebrew-版の更新) ou [reinstale](/pt/docs/client/#状態確認と修復) os pacotes danificados. Configure as integrações de IA com `n624-latex setup`. |
| Instalador para download | [Atualize pela configuração](/pt/docs/client/#配布インストーラー版の更新). Repare as integrações e os inicializadores gerenciados com `n624-latex setup repair`. |

Para desinstalar, siga as [instruções do método usado](/pt/docs/client/#アンインストール). A interface de configuração é local e fecha quando a CLI termina.

## Renderização {#レンダリング}

### Converter um arquivo TeX diretamente {#tex-ファイルを直接変換する}

Informe o arquivo `.tex` no diretório do projeto para gerar o PDF. Use caminhos relativos para referenciar imagens, bibliografia e arquivos `.sty` locais.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- Se omitir `-o`, o PDF será salvo no diretório de execução do comando com o mesmo nome-base, por exemplo `main.pdf`.
- Se o LaTeX falhar, serão exibidos o arquivo, a linha e o ID do trabalho que puderem ser identificados. Uma falha de compilação ou download preserva o último PDF salvo com sucesso.

#### Escolher o motor LaTeX {#latex-のエンジンを選ぶ}

Para usar XeLaTeX, escreva o nome do motor antes do arquivo.

```sh
n624-latex xelatex main.tex
```

Se você omitir o motor, a CLI procura no início do documento `% !TeX program = xelatex` ou
`% !TEX TS-program = xelatex`. Na ausência dessas diretivas, consulta
`.n624-latex.json` na raiz do projeto. Você pode compartilhar esse arquivo
no Git para usar o mesmo motor em outros computadores.

```json
{"engine":"xelatex"}
```

Se nenhum motor for especificado, o padrão é LuaLaTeX. pLaTeX e upLaTeX exigem
que o ambiente de execução do servidor inclua a coleção de japonês.

| Motor | O que verificar ao migrar um documento |
| --- | --- |
| LuaLaTeX | Confira a configuração dos documentos que usam `fontspec` ou LuaTeX-ja. |
| pdfLaTeX | Sem suporte a `fontspec`. Use a configuração de fontes do pdfLaTeX. |
| XeLaTeX | Aceita `fontspec`. Verifique se existem pacotes exclusivos do LuaTeX. |
| pLaTeX / upLaTeX | Use uma classe de documento japonesa compatível com o motor. Para `jsarticle` no upLaTeX, especifique a opção de classe `uplatex`. |

O processamento da bibliografia depende dos pacotes e da configuração do documento. Inclua os arquivos `.bib` e os arquivos `.bst` personalizados. Documentos BibTeX com pLaTeX usam pBibTeX, e aqueles com upLaTeX usam upBibTeX. Consulte no [ambiente de renderização](/app/environment/) as verificações de PDF e SVG.

### Converter um ZIP ou solicitar vários formatos {#zip-複数の出力を指定する}

Use o subcomando `render` para converter um ZIP ou baixar todas as saídas, incluindo registros, prévias e SVGs.

Use `--engine xelatex` com `render` ou `projects save`. O motor padrão é LuaLaTeX. `projects render` usa o motor salvo no ambiente atual. `jobs get` mostra `runtimeDigest` e, se houver alteração, `previousRuntimeDigest`.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Exemplos**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- O caminho padrão é o diretório atual e o valor padrão de `--entrypoint` é `main.tex`. A CLI prepara uma entrada de até 500 arquivos e aguarda o término. O ponto de entrada pode ser um caminho relativo até um arquivo `.tex`. O servidor verifica se o caminho é seguro e se o arquivo existe.
- Com `--svg`, as expressões matemáticas mais externas e os diagramas TikZ de nível superior também são extraídos como SVGs separados. Se não houver fórmulas ou diagramas para extrair, a conversão será concluída com sucesso e a saída SVG conterá apenas `manifest.json`.

### Reutilizar a entrada em vários documentos {#同じ入力から複数の文書を作る-source-の再利用}

Se um diretório ou ZIP tiver vários documentos principais, envie a entrada uma vez com `source upload` e reutilize o ID. Use um diretório de saída (`--output`) diferente para cada trabalho.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Também é possível ver quando uma entrada enviada expira, listar seus arquivos e salvar o ZIP original ou um único arquivo. Se já existir um arquivo com o mesmo nome, o comando para sem substituí-lo. Para uma revisão de um projeto salvo, use `projects source`.

Pesquise por parte do caminho, nome ou ID do projeto ou data de criação (UTC). Pode combinar filtros. Mantenha os filtros e use `nextCursor` mesmo numa página vazia.

Em vez de `--date`, indique dois instantes em UTC. Inclui-se o início `--created-from` e exclui-se o fim `--created-before`.

`skippedFileNameCount` — Cada página indica quantas fontes ficaram fora da pesquisa por nome por falta de uma lista de ficheiros.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Limpeza do destino, exclusões e envios duplicados
>
> - Use uma pasta exclusiva para os resultados. O cliente verifica o destino antes de carregar os arquivos ou enviar o trabalho e novamente ao salvar. Ele copia o conteúdo dos outros arquivos e substitui a pasta inteira. Os inodes mudam, portanto reinicie o monitoramento dos arquivos. Arquivos com vários links físicos são recusados. Em sistemas POSIX, as novas pastas têm permissões 0700. O cliente restaura os registros de data e hora dos arquivos quando o sistema permite, mas eles podem perder precisão.
> - **Limpeza de saídas anteriores.** Ao baixar de novo os resultados do mesmo trabalho, a CLI mantém os arquivos locais que o servidor já não lista. Se todos os resultados de um trabalho bem-sucedido tiverem expirado, o comando retorna o código `1` sem alterar os arquivos. Para outro trabalho, a CLI remove apenas os arquivos gerados que constam no `job.json` anterior e estão ausentes do novo resultado.
> - **Verificação do destino.** Caminhos com links simbólicos são rejeitados. Em sistemas POSIX, também são verificados o proprietário e as permissões de gravação do grupo e de outros usuários. No Windows, a verificação dos bits de modo POSIX é ignorada.
> - **Exclusão do diretório de saída.** Se `--output` apontar para um subdiretório do projeto, somente esse diretório será excluído do ZIP seguinte. Diretórios com nomes parecidos continuam incluídos. A raiz do projeto não pode ser o destino.
> - **Envios duplicados.** Se o servidor mantiver um ZIP válido com o mesmo proprietário e SHA-256, retornará `uploadRequired: false` e dispensará a transferência. Somente esse proprietário poderá usar o ID da entrada em outros trabalhos.

## Projetos e revisões salvos {#保存projectと改訂}

Use a CLI para gerenciar e recompilar projetos e revisões do servidor. A web, a API, o MCP e outras chaves do mesmo usuário compartilham os projetos. As operações temporárias `render` e `source upload` dispensam salvar o projeto.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Se perder a resposta, repita `projects create` em até 24 horas com o mesmo nome e a mesma chave `--idempotency-key`. Se a omitir, a CLI a gera e a exibe em caso de erro de conexão.
- **`save`** prepara um diretório ou ZIP como entrada e salva uma revisão imutável no projeto. Com `--svg`, a saída inicial da revisão é PDF e SVG.
- **`render`** cria um trabalho a partir de uma revisão salva. Somente `--svg` substitui a configuração de saída. Se a resposta do envio se perder, repita o comando em até 24 horas com as mesmas opções e o valor de `--idempotency-key` mostrado no erro. Use uma chave nova para solicitar outro trabalho.
- **`list`, `get` e `jobs`** aceitam `--cursor` para obter a página seguinte.
- **`delete`** oculta o projeto na lista. Os trabalhos existentes não são removidos imediatamente. Após a exclusão, não será possível baixar os arquivos ZIP de origem das versões. Salve antes os que precisar.

### Rascunho compartilhado {#cli-draft}

Use a versão de `show`. Baixe o texto UTF-8 em um novo arquivo, edite e envie pares de caminhos do rascunho e arquivos locais. Use a versão retornada para visualizar ou salvar. Em caso de conflito, baixe outra cópia e mescle as duas primeiro.

`draft show` — Para listar os arquivos do rascunho por página, defina `--page-size` (1–50). Passe `nextCursor` como `--cursor` até que `nextCursor` seja `null`. Em caso de `DRAFT_VERSION_CONFLICT`, descarte as páginas anteriores e recomece sem `--cursor`.

`draft put` — Até 100 arquivos por edição, 1 MiB por arquivo e 4 MiB no total.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Requisitos do documento {#cli-requirements}

Para `edit`, forneça todo o array `conditions.entries` e a versão (0 se não definida). Para `check`, envie uma solicitação de verificação do ambiente.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### Funções, pacotes e fontes do renderizador {#cli-renderer}

Os resultados com `not_checked` não foram verificados. A pesquisa de pacotes também pode incluir nomes de distribuições e ficheiros auxiliares.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Alterar a retenção de resultados {#project-output-retention}

`cleanup` — Excluir resultados sem proteção. Confirme cada página em até 15 minutos. Os resultados protegidos ficam guardados. Os demais ficam indisponíveis imediatamente. O espaço será liberado na limpeza.

`hours` define o prazo para novos trabalhos. `inherit` restaura o padrão atual. Com `target`, confira `plan.job` antes de alterar um trabalho. Reduzir o prazo pode causar expiração imediata.

[Ver a retenção de resultados do projeto](/pt/docs/projects/#project-output-retention). Veja a prévia e explique o efeito. Repita com `--plan-hash` só após confirmação. Ao retirar a proteção, o resultado pode expirar de imediato. `release-all` remove todas as proteções adicionais. A versão final continua protegida. Ative `individual` antes de usar `pin`. Use `release` em qualquer modo.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Versão final de um projeto {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Versão final de um projeto](/pt/docs/projects/#project-final-version)

### Consultar o armazenamento e limpar revisões {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

No terminal, omita `--plan-hash` em `cleanup` ou `set-retention`. Confira o novo plano e digite y para aplicá-lo. Com `--plan-hash`, informe o ID do projeto e de cada destino. No menu, escolha uma limpeza solicitada nesta sessão. Caso contrário, informe o `planHash` original.

- **`storage`** mostra os bytes de fontes, resultados e reservas, as revisões, rascunhos e trabalhos que usam cada fonte e o limite da sua conta. O uso real do disco não é medido.
- **`plan-cleanup`** apenas verifica as revisões selecionadas e não remove nada. Uma revisão com `reasons` vazio pode ser removida. `estimatedSourceBytes` é o espaço que poderá ser liberado depois. `sharedSourceBytes` permanece ocupado porque outras revisões, rascunhos ou trabalhos usam as mesmas fontes.
- **Revisões mantidas.** Não é possível remover a revisão mais recente, a adotada, as protegidas com `protect`, as que têm uma verificação de PDF registrada, a revisão inicial de um rascunho nem as ainda ligadas ao histórico de trabalhos.
- **`cleanup`** exige as mesmas revisões do plano e o respectivo `planHash`. Se as referências ou a proteção mudaram desde então, nada é removido e os motivos são exibidos. O espaço é liberado após o prazo de retenção e a proteção dos backups. `cleanup-status` mostra o resultado por 24 horas.
- **Permissões.** Consultar e planejar exigem `render:project:read`, `cleanup` exige `render:project:delete` e alterar a proteção exige `render:create`.

## Operações com trabalhos {#ジョブ操作}

No menu Jobs, pode consultar os detalhes de produção. Ao comparar PDFs, deixe um campo SHA-256 em branco para ler o valor do manifesto. O comando exige os dois valores.

`jobs list` requer `render:read:own`. Use `--cursor <nextCursor>` para a página seguinte. Defina `--page-size` entre 1 e 100 (50 por predefinição).

Após a limpeza automática, os trabalhos ficam no histórico até o registro expirar. Se `status` e `detailAccess` forem `expired`, os detalhes ficam indisponíveis.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Veja as entradas, as condições e as medições de cada etapa. Use `--limit` e passe `page.nextOffset` como `--offset` na página seguinte. Com `render:pdf:inspect`, você também pode ler as mensagens salvas do qpdf. O PDF pode abrir mesmo se a verificação da estrutura falhar. Após `projects render` ou `jobs retry`, use `jobs manifest <jobId>` na mesma conexão com o ID da tarefa retornado. `fontEvidence.pinned` mostra as versões e os IDs fixados. Se o servidor devolver esses dados ao aceitar o trabalho, a CLI os mostra automaticamente na saída de erro do terminal ou no resultado do menu, sem outra consulta. A seleção não comprova o uso no PDF.
  - **Verificação da estrutura do PDF**
    - `passed` — Aprovada
    - `failed` — Falhou
    - `requires_review` — Requer revisão
    - `not_checked` — Não foi possível verificar a estrutura do PDF. Antes da versão 8, um erro de leitura podia aparecer como uma falha na verificação. Solicite um novo relatório.
- `jobs compare` (`render:pdf:inspect`) — Solicite primeiro uma inspeção de cada PDF e aguarde os dois relatórios. Compare os dois relatórios pelo ID do trabalho e SHA-256 do PDF. Confira separadamente os metadados, o texto e as imagens das páginas. O hash sozinho não garante a reprodução. O PDF e o SVG podem diferir.
  Os nomes, a incorporação e os subconjuntos das fontes do PDF são comparados separadamente das versões registradas fixadas para cada tarefa. Nenhuma nova inspeção é iniciada. Registros ausentes ou incompletos são ignorados.

- **Baixar e aguardar.** Estes comandos usam a chave de API para renovar um token de curta duração. `jobs download` aguarda a conclusão do trabalho antes de substituir o conjunto salvo. Se a espera falhar ou for interrompida, o conjunto anterior é preservado. `delete` aplica-se apenas a trabalhos concluídos.
- **Salvar também a entrada.** `jobs download --include-source` salva o ZIP original da entrada como `<sourceId>.zip` junto aos resultados. Se a entrada não estiver disponível, o comando informa o motivo e não salva nada.
- **`--bundle`** — Guardar o original e os resultados num único ZIP. `manifest.json` indica a tarefa, o motor, os horários, os dados de produção, os tamanhos, os valores SHA-256 e os motivos das omissões. `source.zip` mantém-se intacto.
  Nos projetos guardados, o ZIP inclui o `source.zip` da revisão usada na tarefa. Para descarregar essa revisão também é necessário `render:project:read`. Nos rascunhos, `omitted` indica `unsaved_draft` e como obter os ficheiros. Se a versão ainda for a atual, guarde-a como revisão e descarregue-a.
- **Repetir o trabalho inteiro.** `jobs retry` coloca na fila um novo trabalho com a entrada, o arquivo principal, o motor e as saídas do trabalho concluído. É preciso que a entrada ainda esteja armazenada e que a chave de renderização ativa do trabalho (inclusive a sucessora após uma rotação) tenha a permissão `render:create`. Ao repetir em até 24 horas o mesmo ID de trabalho e `--idempotency-key`, você recupera o mesmo novo trabalho. As chaves têm de 16 a 200 letras ASCII, dígitos, `.`, `_`, `:` ou `-` e começam com uma letra ou um dígito. Se você omitir a chave, a CLI gera uma e a mostra no erro quando não consegue confirmar o envio. Com `--json`, o resultado contém `jobId`, `retryOfJobId` e o `status` atual. O código de saída `0` indica aceitação ou repetição bem-sucedida, `1` um erro da CLI ou da API e `130` Ctrl+C durante o envio. Verifique a conclusão com `jobs get` e o novo ID.
- **Limite de tempo.** Envio, renderização e download têm um limite total de 30 minutos. O servidor pode continuar processando um trabalho aceito depois disso. Continue com o mesmo ID usando `jobs get` ou `jobs download`.
- **Obter mais prévias PNG.** Inicialmente, só a primeira página é gerada. O download normal busca os PNGs já gerados. Use, por exemplo, `--preview-page 2 5` para gerar essas páginas, verificar o tamanho e o SHA-256 e salvá-las. Isso não recompila o PDF nem prolonga a retenção.
- **Baixar o PDF antecipadamente e repetir o SVG.** Em trabalhos PDF e SVG, use `--pdf-only` para obter o PDF sem aguardar o SVG. Se apenas a etapa SVG falhar, o PDF é preservado e o resultado é parcial. `retry-svg` repete somente a extração. São permitidas 8 tentativas incluindo a inicial, sem prolongar a retenção. Se o ambiente de execução mudou, crie outro trabalho. Consulte [Disponibilidade do PDF e nova tentativa de SVG](/pt/docs/api/#pdfの先行公開とsvgの再試行).
- **Novas tentativas por problemas de rede.** Falhas transitórias na consulta do estado são repetidas automaticamente. Erros de autenticação e permissão são retornados de imediato. Se a CLI parar de aguardar, o servidor poderá continuar processando. Consulte o mesmo `<jobId>` antes de criar outro trabalho. Veja [Espera e novas tentativas na CLI](/pt/docs/reference/#cliの待機と再試行).

## Arquivos de saída {#成果物}

Para baixar o PDF antecipadamente, escolher páginas PNG ou repetir a extração de SVG, consulte [Obter PDF, PNG e SVG](/pt/docs/outputs/).

| Caminho | Conteúdo |
| --- | --- |
| `.render/result.pdf` | PDF gerado com sucesso |
| `.render/compile.log` | Registro de compilação do LaTeX |
| `.render/errors.json` | Erros e avisos de todas as execuções. Os avisos anteriores são contados à parte. |
| `.render/job.json` | Estado final do trabalho |
| `.render/previews/page-N.png` | Prévias de até 100 páginas |
| `.render/svg/manifest.json` | Correspondência entre SVGs, posições no arquivo-fonte e coordenadas do PDF |
| `.render/svg/objects/*.svg` | SVG individual por expressão matemática ou diagrama TikZ |

## Saída JSON {#json出力}

Adicione `--json` a qualquer comando para gravar um único objeto JSON na saída padrão, sem mensagens de progresso. A apresentação normal e o JSON usam o mesmo resultado de `client-core` e omitem chaves de API e tokens de curta duração.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Consulte o [formato JSON da CLI](/pt/docs/reference/#cliのjson形式) para os esquemas de sucesso e erro e os códigos de saída.

## Fontes adicionais {#追加フォント}

As fontes enviadas são privadas. Só administradores podem compartilhar as próprias fontes. Outros usuários podem ler o original pelo TeX. Compartilhe apenas se a redistribuição for permitida.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Selecione pelo ID. Repita para adicionar mais. Fontes adicionais exigem LuaLaTeX ou XeLaTeX. Selecione até 16 fontes (64 MiB).

Você pode usar arquivos Regular e Bold da mesma família. Use nomes de arquivo e de estilo distintos. O peso, a inclinação ou a largura deve variar. Use uma fonte variável sem outras da mesma família.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Listar e consultar fontes
- `render:fonts:write` — Enviar, desativar e excluir fontes
- `render:fonts:share` — Compartilhar com todos (só administradores)

- Verificar fontes necessárias (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Diagnóstico somente leitura de uma origem ou revisão — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — Com `--diagnosis`, informe uma única amostra de 1 a 32 unidades de código UTF-16. Só são verificados caracteres isolados quando há uma única variante identificada no Runtime. Caracteres não verificados podem estar disponíveis.
  - `tex_environment` — Peça ao administrador para verificar os pacotes TeX e o suporte a idiomas e tente novamente.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Só administradores (`render:fonts:write` + `render:fonts:share`)
  - Exportar pacote de fontes — `fonts export pack.bin <id> [ids...]`
  - Importar pacote de fontes — `fonts import pack.bin`
  - Verificar armazenamento de fontes — `fonts diagnose` → `plan`
  - Limpar envios expirados — `fonts diagnose --repair <plan>`

Confira se a licença permite o uso no servidor, a incorporação e o compartilhamento. Envie um arquivo por vez, sem compactar.

Use LuaLaTeX para fontes variáveis. Fontes coloridas não são aceitas. `fonts show <id>` → `engines`.

## Registro de auditoria {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` lista as falhas, incluindo recusas e tempos esgotados. O JSON mantém cada evento e adiciona `outcome`.

Com uma chave de proprietário que permita ler o registro de auditoria e o estado do sistema, a saída de texto pode indicar que o volume de dados aumentou durante um backup com falha.
