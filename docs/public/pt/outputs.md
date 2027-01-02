---
slug: outputs
category: Web e CLI
title: Obter PDF, PNG e SVG
description: Salve o PDF, baixe imagens de páginas e extraia fórmulas e diagramas TikZ como SVG.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "1c0363e41c5a"
translatedFrom: "f1ff3601a6e2"
---

## Abrir e salvar um PDF {#pdf-を開く-保存する}

- **Aplicativo web.** Selecione o documento no [Histórico](/app/history/) e abra `result.pdf` na lista de arquivos dos resultados. Mesmo com saída PDF e SVG, o PDF pode ser baixado assim que estiver pronto.
- **CLI.** Baixe usando o `<jobId>` exibido. Acrescente `--pdf-only` para obter o PDF antes do fim da extração de SVG. Se precisar preservar os arquivos de outro documento, use uma pasta `--output` exclusiva.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Obter imagens das páginas {#ページ画像を取得する}

Se o editor não conseguir mostrar o PDF, solicita apenas o PNG da página atual.

Para obter imagens de páginas inteiras, use as prévias PNG. A primeira página é gerada inicialmente e as demais, sob demanda. Se a prévia estiver em preparação, aguarde ou reabra a mesma página. É possível baixar o PDF final enquanto isso.

- **Aplicativo web.** Selecione na página de resultados a prévia da página desejada.
- **CLI.** O exemplo baixa os PNGs das páginas 2 e 5. Os arquivos têm nomes como `.render/previews/page-2.png`.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

Os PNGs têm 150 DPI por padrão. Para outro tamanho, informe apenas um valor: resolução (DPI), lado maior, largura ou altura.

- **Aplicativo web.** Na página de resultados, abra **Salvar como PNG em outro tamanho**, informe o valor e clique em **Salvar PNG**.
- **CLI.** Acrescente a `--preview-page` a opção `--dpi` ou uma destas: `--long-edge-px`, `--width-px`, `--height-px`. O exemplo salva arquivos como `.render/previews/dpi-300/page-2.png`.
- **API HTTP e MCP.** Informe um dos parâmetros `dpi`, `longEdgePx`, `widthPx`, `heightPx` ao solicitar a prévia de uma página.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

O aplicativo web e o painel de administração mostram a largura e a altura estimadas do PNG. Se o tamanho exceder um limite conhecido, o botão de salvar fica desativado. Reduza o valor para o máximo indicado ou menos. Se faltarem as dimensões da página, você pode tentar salvar sem a estimativa.

O administrador pode reduzir os limites de resolução, comprimento de cada lado, número de pixels e quantidade de tamanhos por página e por tarefa. O limite de 10 MiB por arquivo PNG é fixo. Veja os limites atuais em `previewLimits` nos detalhes da tarefa na API ou CLI, ou em `capabilities.connection.previewLimits` no MCP.

Os limites padrão são 1.200 DPI, 8.192 px por lado e 16 milhões de pixels por imagem. O limite de pixels equivale a cerca de 400 DPI para A4. Uma solicitação maior retorna um erro, nunca uma imagem menor. O PDF não é recompilado. Cada página aceita 8 tamanhos personalizados, até 200 por tarefa. As falhas contam por uma hora. Se aparecer `PREVIEW_VARIANT_LIMIT`, escolha um tamanho existente.

## Salvar fórmulas e TikZ como SVG {#数式と-tikz-を-svg-で保存する}

As expressões matemáticas mais externas e os diagramas TikZ de nível superior podem ser extraídos individualmente como imagens vetoriais (SVG). Se não houver fórmulas ou diagramas para extrair, a conversão será concluída com sucesso e a saída SVG conterá apenas `manifest.json`.

- **Aplicativo web.** Antes de converter, abra **Destino e opções de saída** e marque **Exportar também equações e TikZ como SVG**. Quando terminar, baixe os arquivos na seção de resultados SVG.
- **CLI.** Converta usando `--svg`. Os SVGs são salvos em `.render/svg/objects/`. As correspondências com as linhas do `.tex` original e as coordenadas no PDF estão em `.render/svg/manifest.json`.

```sh
n624-latex render . --svg
```

## Quando há um PDF, mas a extração de SVG falha {#pdf-はあるが-svg-が失敗した場合}

**Sucesso parcial** indica que apenas a etapa SVG falhou. Salve o PDF concluído. Depois, você pode repetir a extração sem recompilar o PDF.

- **Aplicativo web.** Nos resultados, clique em **Tentar novamente apenas SVG**.
- **CLI.** Execute o seguinte comando.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Condições e limite de tentativas**
- São permitidas **até 8 tentativas**, incluindo a primeira, enquanto a entrada original e o PDF final estiverem disponíveis e o ambiente TeX do servidor não tiver mudado. Repetir não estende o prazo de retenção.
- Se as falhas persistirem, consulte o diagnóstico na página de resultados ou em `.render/svg/errors.json`.
- Se o ambiente TeX mudar (`SVG_RUNTIME_CHANGED`), gere o PDF e o SVG num novo trabalho na Web. O PDF anterior continua disponível. Se a opção não aparecer, [inicie outra conversão usando o documento original ou uma revisão salva](/pt/docs/web/#以前の文書や結果を開く).

Consulte [Download e novas tentativas pela API HTTP](/pt/docs/api/#pdfの先行公開とsvgの再試行) e a [especificação do processamento das saídas](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md).
