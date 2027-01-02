---
slug: outputs
category: WebとCLI
title: PDF、PNG、SVG を取得する
description: PDF の保存、ページ画像の取得、数式や TikZ の SVG 出力と再試行の手順です。
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "f1ff3601a6e2"
---

## PDF を開く、保存する

- **Web アプリ**：[履歴](/app/history/)から対象の文書を選び、結果画面の成果物一覧から `result.pdf` を開きます（PDF＋SVG を指定した場合も、PDF は完成した時点で先に取得できます）。
- **CLI**：表示された `<jobId>` を指定してダウンロードします（`--pdf-only` を付けると SVG の完了を待たずに PDF を取得します）。別の文書の成果物を上書きしないよう、必要に応じて専用の `--output` フォルダーを指定してください。

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## ページ画像を取得する

エディターでPDFを表示できないときは、開いているページだけをPNGで取得します。

ページ全体の画像が必要なときは PNG プレビューを使います。最初に 1 ページ目だけが生成され、2 ページ目以降は要求されたページだけがオンデマンドで生成されます（生成中と表示された場合は少し待つか開き直してください。待機中も確定済み PDF は取得できます）。

- **Web アプリ**：結果画面で PDF の見たいページプレビューを選択します。
- **CLI**：たとえば 2 ページ目と 5 ページ目の PNG を取得するには次を実行します。`.render/previews/page-2.png` のような名前で保存されます。

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG は初期状態で 150 DPI です。別のサイズが必要なときは、解像度（DPI）、長辺、幅、高さのうち 1 つだけを指定します。

- **Web アプリ**：結果画面の**サイズを指定してPNGを保存**を開き、指定方法と値を入力して**PNGを保存**を押します。
- **CLI**：`--preview-page` と一緒に `--dpi` または `--long-edge-px`、`--width-px`、`--height-px` を指定します。次の例では `.render/previews/dpi-300/page-2.png` のような名前で保存されます。
- **HTTP API、MCP**：ページプレビューの取得に `dpi`、`longEdgePx`、`widthPx`、`heightPx` のいずれかを指定します。

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Web アプリと管理画面には、保存前に PNG の予定寸法が表示されます。上限を超えると保存ボタンが無効になります。最大値が表示されたら、その値以下に下げてください。ページの寸法情報がなくて予定寸法を計算できない場合も、指定したサイズで保存を試せます。

管理者は解像度、1 辺の長さ、画素数の上限を引き下げられます。保存できるサイズの数も、ページ単位とジョブ単位で制限できます。PNG ファイルの容量上限は 1 ファイルあたり 10 MiB で固定です。現在の上限は API、CLI の Job 詳細の `previewLimits`、MCP の `capabilities.connection.previewLimits` で確認できます。

既定の上限は 1,200 DPI、1 辺 8,192 px、画像 1 枚あたり 1,600 万画素です。画素数の上限は A4 で約 400 DPI に相当します。上限を超えた場合はエラーになり、小さい画像に置き換えられることはありません。PDF の再コンパイルは行われません。標準以外のサイズは既定で 1 ページに 8 種類、1 ジョブで計 200 件までです。失敗した分も 1 時間は数えます。`PREVIEW_VARIANT_LIMIT` の場合は生成済みのサイズを選びます。

## 数式と TikZ を SVG で保存する

文書内の外側の数式や最上位の TikZ 図を、個別のベクター画像（SVG）として抽出できます。対象の数式や図がなくても変換は成功し、SVG 出力には `manifest.json` だけが作成されます。

- **Web アプリ**：変換前に**保存先と出力オプション**を開き、**数式とTikZをSVGでも出力**を選んで変換します。完了後、結果画面の **SVG成果物** から取得できます。
- **CLI**：`--svg` を付けて変換します。SVG 本体はおのおの `.render/svg/objects/` に保存され、元の `.tex` の行番号や PDF 上の座標との対応は `.render/svg/manifest.json` で確認できます。

```sh
n624-latex render . --svg
```

## PDF はあるが SVG が失敗した場合

結果が**部分成功**（PDF は成功、SVG のみ失敗）になった場合は、まず完成している PDF を保存してください。その後、PDF を再コンパイルせずに SVG 抽出だけを再試行できます。

- **Web アプリ**：結果画面の**SVGだけ再試行**を押します。
- **CLI**：次のコマンドを実行します。

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**再試行の条件と上限**：
- 元の入力データと確定 PDF が残っており、サーバーの TeX 実行環境（Runtime）が変わっていない場合に、初回を含めて**最大 8 回**まで実行できます（再試行しても成果物の保存期限は延長されません）。
- 失敗が続く場合は、結果画面の診断表示または `.render/svg/errors.json` を確認してください。
- TeX環境が変わった場合（`SVG_RUNTIME_CHANGED`）、Webで操作が表示されれば、新しいジョブでPDFとSVGを生成できます。前のPDFは引き続き取得できます。操作が表示されない場合は、[元の文書や改訂から新しく変換](/docs/web/#以前の文書や結果を開く)してください。

関連資料：[HTTP API からの成果物取得と再試行](/docs/api/#pdfの先行公開とsvgの再試行)、[出力処理の実装仕様](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md)
