---
slug: projects
category: Projetos
title: Preparar arquivos TeX e ZIP
description: Selecione os arquivos para envio, confira os limites e configure modelos e bibliografias para cada motor.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "5c083bfa6d00"
translatedFrom: "e33ba17897df"
---

## Estrutura do projeto {#構成}

- **Documento com um arquivo.** Envie o `.tex` diretamente pelo aplicativo web ou execute `n624-latex main.tex` pela CLI.
- **Documento com imagens, bibliografia ou fontes divididas.** Preserve os caminhos relativos. No aplicativo web, selecione os arquivos juntos ou uma pasta inteira. Também é possível reunir tudo em **um ZIP**. A CLI aceita a pasta diretamente.
- **Como criar o ZIP.** Selecione o conteúdo da pasta, como `main.tex` e `images/`, ao compactar. Se incluir a pasta superior, informe um ponto de entrada como `project/main.tex` na conversão.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Ponto de entrada e caminhos relativos**
O ponto de entrada padrão é `main.tex` na raiz do projeto. Mesmo quando você escolhe um `.tex` em uma subpasta, por exemplo `docs/main.tex`, **o diretório de trabalho da compilação é sempre a raiz do projeto**. Para incluir em `docs/main.tex` o arquivo `body.tex` da mesma pasta, escreva `\input{docs/body.tex}`. Se escrever `\input{body.tex}`, o compilador procurará `body.tex` na raiz.

## Exemplo mínimo em japonês {#日本語の最小例}

O mecanismo padrão é **LuaLaTeX**. Para testar um documento com japonês, salve o exemplo abaixo como `main.tex` em UTF-8.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Pesquise os pacotes e fontes disponíveis no [ambiente de renderização](/app/environment/). A lista é obtida do contêiner real durante o deploy e também é usada pelas pesquisas do Remote MCP. Se faltar algum pacote, envie ao administrador a mensagem correspondente de `compile.log`.

- **Pacotes e classes** — `\documentclass{article}`, `\usepackage{tikz}`
- **Tipos de letra** — `Harano Aji`

## Modelos e bibliografias por motor {#エンジン別のテンプレートと書誌}

Comece com `main.tex` em UTF-8. Para um documento vazio, o editor oferece os modelos `article` e `report`. Ao selecionar pLaTeX ou upLaTeX, ele também oferece o modelo japonês `jsarticle`. A classe `ltjsarticle` do LuaLaTeX mostrada acima precisa de um ambiente com a coleção japonesa.

| Motor | Exemplo de classe de documento | Exemplo de configuração de fontes | Bibliografia BibTeX tradicional | Bibliografia Biber com `biblatex` |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` ou `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Mapas de fontes do ambiente de execução japonês | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Mapas de fontes do ambiente de execução japonês | pBibTeX, `jplain` | Biber |

pLaTeX e upLaTeX precisam da coleção japonesa. `fontspec` funciona com LuaLaTeX e XeLaTeX. Os exemplos da tabela são testados em UTF-8. Para editar arquivos em Shift_JIS ou EUC-JP no editor, veja [como preparar uma cópia em UTF-8](/pt/docs/web/#ブラウザーで文書を編集する).

O documento define como a bibliografia é processada. Uma bibliografia tradicional usa `\bibliographystyle{plain}` (`jplain` nos exemplos japoneses) e `\bibliography{references}`. Para o Biber, coloque `\usepackage[backend=biber]{biblatex}` e `\addbibresource{references.bib}` no preâmbulo e `\printbibliography` no corpo do texto. Nos dois casos são necessários `\cite{sample}` e um arquivo `.bib` com a entrada correspondente. As combinações da tabela são os exemplos representativos em que a CI da imagem do renderizador verifica se as citações e a bibliografia foram resolvidas.

## Projetos e revisões salvos {#保存projectと改訂}

Antes de converter novamente, confira no menu da revisão os nomes dos arquivos, as versões e os IDs das fontes salvas. Expanda as fontes adicionais no histórico de conversões ou na verificação de fontes. Se o mesmo registro estiver acessível, você verá também a família e o estilo. As versões atuais não substituem as versões não verificadas.

Os documentos convertidos na aplicação web (`/app/`) são salvos em projetos.

- **Registro automático.** Uma combinação nova de conteúdo, documento principal, mecanismo e formatos de saída gera uma revisão. As anteriores ficam no histórico. Alterar as fontes selecionadas ou o perfil de autoria também cria uma revisão.
- **Converter uma revisão anterior.** Selecione **Converter novamente** para usar o documento e o mecanismo salvos. Alterar a saída nessa etapa adiciona um resultado ao histórico da mesma revisão.
- **Compartilhar e excluir.** O aplicativo web, a CLI, a API HTTP e o MCP compartilham os projetos e revisões do mesmo usuário. Excluir um projeto oculta o registro. Entradas e resultados existentes são removidos conforme seus prazos de retenção. Se precisar de exclusão completa imediata, contate o administrador. Entradas referenciadas por revisões ativas contam para a cota de armazenamento. Consulte [Compartilhamento e retenção](/pt/docs/reference/#保存プロジェクトの共有-保持). Após a exclusão, não será possível baixar os arquivos ZIP de origem das versões. Salve antes os que precisar.

No menu da revisão (…), veja as conversões e escolha a versão final. Excluir o projeto apaga o rascunho. O ZIP da última revisão exclui alterações não salvas.

**[Espaço e limpeza de revisões](/app/storage/)**

Se faltar espaço, escolha um projeto e remova revisões antigas. As revisões somem de imediato e para sempre. O espaço é liberado após o prazo e a proteção dos backups.

### Alterar a retenção de resultados {#project-output-retention}

**Excluir resultados sem proteção** — Confirme em até 15 minutos. Apenas os resultados marcados para exclusão nesta página ficam indisponíveis imediatamente. A limpeza pode liberar espaço mais tarde. Cada página mostra até quando você pode aplicar as alterações. O prazo de retenção de cada resultado aparece separadamente.

**Próxima página sem excluir** mantém esta página sem alterações. O botão de exclusão mostra quantos resultados serão excluídos apenas desta página. Após confirmar, confira a quantidade excluída. Se houver outra página, escolha **Revisar os candidatos restantes**.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` define o prazo para novos trabalhos. `inherit` restaura o padrão atual. Com `target`, confira `plan.job` antes de alterar um trabalho. Reduzir o prazo pode causar expiração imediata.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

O modo aplica-se a novos trabalhos. Os resultados guardados ficam até serem libertados. A versão final mantém-se em todos os modos. Uma falha ou êxito parcial não substitui o último êxito. Só os resultados guardados entram na cópia de segurança. Registos e pré-visualizações expiram em separado.

- `timed` — Por prazo
- `final` — Só a versão final (predefinição)
- `latest` — Entre as tarefas bem-sucedidas sob a mesma política, fica a última aceita. Uma tarefa anterior que termina depois mantém o prazo original. `immediate=true` — Quando um trabalho mais recente é concluído com sucesso, o anterior entra na fila de exclusão, exceto se for a versão final ou tiver uma revisão de PDF.
- `all` — Todos os êxitos
- `individual` — Ative `individual` antes de usar `pin`. Use `release` em qualquer modo.

Se o administrador bloquear novas retenções de longo prazo, o modo atual continuará visível. Você pode mudar para `timed` ou `final` e remover as retenções existentes.

Se o servidor ou a conta não permitir guardar sem prazo, os resultados de novos projetos expiram independentemente da opção predefinida. Os já guardados sem prazo mantêm-se.

Veja a prévia e explique o efeito. Repita com `planHash` só após confirmação. Ao retirar a proteção, o resultado pode expirar de imediato. `release-all` remove todas as proteções adicionais. A versão final continua protegida.

`{"change":"release-all"}` — Antes de excluir o projeto, confira em `plan.releaseAll` os totais de todas as páginas. Veja as tarefas (`count`), os bytes (`bytes`) e as tarefas que expiram na hora (`expireNow`). O modo continua igual. Se a seleção mudar, repita a prévia.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Versão final de um projeto {#project-final-version}

O proprietário pode marcar como versão final um trabalho concluído de uma revisão salva específica cujo PDF publicado ainda esteja dentro do prazo. Enquanto o trabalho estiver selecionado, o PDF e as saídas SVG publicadas são preservados sem expiração. As proteções separadas continuam ao mudar a versão final. Remova ambas antes de excluir uma tarefa ou projeto ou tentar gerar o SVG de novo.

Na página do projeto no aplicativo web, escolha **Definir como versão final** no histórico de conversões ou **Limpar versão final** para remover a seleção. Sem outra proteção, volta a valer o prazo original. Arquivos vencidos podem ser excluídos imediatamente. No MCP, consulte a seleção com `get_project_final_version` e altere-a com `update_project_final_version`. Alterações pelo Remote MCP direto e pelo MCP público exigem `mcp:delete`. Um cliente de IA deve explicar o efeito e obter sua confirmação antes de substituir ou limpar a seleção.

Use [`projects final`](/pt/docs/cli/#project-final-version) para consultar `selectionRevision`. Passe esse valor a `projects mark-final` para trocar a seleção ou a [`projects unmark-final`](/pt/docs/cli/#project-final-version) para limpá-la. Você só pode omitir o token ao marcar se a seleção nunca tiver mudado.

O proprietário também pode usar `GET` e `PATCH` em `/api/v1/projects/{projectId}/final-version` com uma chave de API ou em `/app/api/v1/projects/{id}/final-version` com uma sessão no navegador. A chave de API precisa de `render:project:state:read` para leitura e de `render:project:state:write` para alterações. Ao enviar PATCH com uma sessão de navegador, o aplicativo web exige a sua própria origem no cabeçalho `Origin` e o token CSRF no cabeçalho `X-CSRF-Token`. No PATCH, envie o valor lido como `expectedSelectionRevision` (`null` se a seleção nunca mudou) e um `target` com `revisionId` e `jobId`. Para limpar a seleção, use `target: null`. Se receber `409 FINAL_VERSION_CHANGED`, consulte a seleção novamente.

### Acesso a trabalhos em projetos compartilhados {#共有-project-の-job-アクセス}

A tabela se aplica aos trabalhos comuns associados a uma revisão salva. O proprietário do projeto vê no histórico os trabalhos criados por qualquer uma das quatro vias. No histórico do MCP e do HTTP, `detailAccess: "different_connection"` indica que os detalhes de um trabalho não podem ser abertos pela conexão atual. Trabalhos e projetos de outros usuários ficam indisponíveis. Uma entrada marcada como `available` ainda exige a permissão da operação e um trabalho em estado compatível.

| Via de acesso | Histórico da revisão                        | Estado do trabalho                                                                                | Arquivos de saída             | Operações em trabalhos existentes                                                                                                                                                          |
| ------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web           | Proprietário do projeto com sessão iniciada | Todos os trabalhos do usuário                                                                     | Todos os trabalhos do usuário | O usuário pode cancelar ou excluir seus trabalhos. Uma nova tentativa exige a credencial de renderização ativa do trabalho, incluindo a identidade interna do Remote MCP quando aplicável. |
| Remote MCP    | `mcp:read`                                  | `mcp:read` e a conta de serviço do Remote MCP dedicada ao usuário                                 | Mesmos requisitos do estado   | A mesma conta de serviço com `mcp:cancel` para cancelar, `mcp:delete` para excluir ou `mcp:render` para tentar novamente.                                                                  |
| Local MCP     | `render:read:own`                           | Token do trabalho renovado com uma chave da mesma cadeia de rotação da chave original do trabalho | Mesmos requisitos do estado   | A mesma cadeia de rotação. Cancelar e excluir exigem um token renovado do trabalho. Uma nova tentativa exige `render:create`.                                                              |
| API HTTP      | `render:read:own`                           | Token válido para o trabalho em questão                                                           | Mesmos requisitos do estado   | Cancelar e excluir exigem um token válido do trabalho. Uma nova tentativa exige `render:create` e uma chave da mesma cadeia de rotação da chave original do trabalho.                      |

Para cancelar ou excluir com um ticket renovado, a chave também precisa de `render:create`.

Renovar um token via HTTP exige `render:read:own` e uma chave da mesma cadeia de rotação da chave original do trabalho. Durante a criação de um trabalho, é possível emitir um token com `render:create`. Em uma rotação normal de chave de API após a introdução do registro de rotações, a chave sucessora ativa herda o acesso dentro dos limites das suas permissões. A chave antiga e seus tokens deixam de funcionar. Chaves emitidas de forma independente para a mesma conta de serviço podem consultar o histórico compartilhado com permissão de leitura e criar trabalhos a partir de revisões compartilhadas com permissão de criação. As operações em trabalhos existentes ficam restritas à cadeia de rotação original. Revogar uma chave por si só não transfere o acesso. Rotações feitas antes da introdução do registro também não transferem permissões.

O estado do trabalho e o prazo de retenção dos arquivos de saída continuam valendo. As prévias de rascunho seguem regras próprias de leitura.

### Editar no navegador {#ブラウザーで編集する}

Abra um projeto salvo e escolha **Editar TeX**. As alterações são salvas automaticamente no rascunho. Quando você para de digitar, o editor inicia a compilação e atualiza o PDF em caso de sucesso. Se a prévia falhar, é possível consultar o último PDF exibido e a versão correspondente.

Novos projetos começam com um `main.tex` vazio. Enquanto o documento estiver vazio, você pode escolher um modelo. Para retomar uma versão salva, selecione **Editar a partir desta revisão**. Se já houver um rascunho, confirme antes de substituí-lo.

Para compilar sob demanda, desative **Compilação automática** e clique em **Compilar**. Selecione **⋯** → **Salvar uma versão** → **Saídas da versão salva** e clique em **Salvar uma versão** para guardar o rascunho atual e as opções de saída. Para obter SVG, abra a revisão salva e clique em **Converter novamente**.
Acompanhe a compilação e as prévias no próprio editor.

## Arquivos excluídos do envio {#送信から除外されるもの}

- **Exclusões automáticas.** A CLI exclui `.git`, `node_modules`, `.n624-latex.json`, `.render` e arquivos auxiliares do LaTeX como `.aux`. Links simbólicos são rejeitados.
- **Arquivos incompatíveis.** Ao enviar uma pasta, a CLI mostra o caminho e para se encontrar uma extensão não aceita. Para manter um arquivo como `README.md` no projeto sem enviá-lo, adicione ao `.latexrenderignore` da raiz uma linha com `README.md`. O servidor verifica as mesmas extensões no ZIP recebido.
- **Extensões aceitas** (sem distinção entre maiúsculas e minúsculas)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  Um arquivo `.bst` é um estilo de bibliografia BibTeX e pode ficar em uma subpasta. Se um estilo próprio usar uma extensão fora da lista, consulte o administrador antes de alterar a extensão.

## Limites {#制限}

- **Quantidade.** No máximo 500 arquivos.
- Use até 10 componentes por caminho, incluindo o arquivo. Cada nome aceita até 200 caracteres e 255 bytes UTF-8. Renomeie caminhos que só diferem em maiúsculas ou normalização Unicode.
- **Tamanhos padrão.** 20 MiB por ZIP enviado, 100 MiB no total após a extração e 20 MiB por arquivo.
- **Ponto de entrada.** Caminho relativo de um `.tex` na entrada. O padrão é `main.tex` na raiz.
- **Segurança.** O acesso ao shell a partir do TeX (incluindo `\write18`), a execução de comandos externos e as conexões externas estão desativados. As funções que executam programas externos estão indisponíveis.
- **Recursos.** Aplicam-se os limites de tempo, armazenamento por usuário e retenção definidos pelo administrador.
