---
slug: outputs
category: 웹 및 CLI
title: PDF, PNG, SVG 받기
description: PDF와 페이지 이미지를 저장하고 수식 및 TikZ 그림을 SVG로 추출하거나 다시 시도합니다.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "aee936e0713f"
translatedFrom: "f1ff3601a6e2"
---

## PDF 열기와 저장 {#pdf-を開く-保存する}

- **웹 앱.** [기록](/app/history/)에서 문서를 선택한 뒤 결과 화면의 파일 목록에서 `result.pdf`를 엽니다. PDF와 SVG를 함께 요청해도 PDF는 완성되는 즉시 받을 수 있습니다.
- **CLI.** 표시된 `<jobId>`를 지정하여 내려받습니다. `--pdf-only`를 추가하면 SVG가 끝나기 전에 PDF를 받을 수 있습니다. 다른 문서의 파일을 덮어쓰지 않도록 필요에 따라 별도의 `--output` 폴더를 지정하세요.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## 페이지 이미지 받기 {#ページ画像を取得する}

편집기에서 PDF를 표시할 수 없으면 현재 페이지만 PNG로 요청합니다.

페이지 전체를 이미지로 저장하려면 PNG 미리 보기를 사용합니다. 처음에는 첫 페이지만 생성하고 이후 페이지는 요청할 때 생성합니다. 준비 중이면 잠시 기다리거나 같은 페이지를 다시 여세요. 완성된 PDF는 기다리지 않고 받을 수 있습니다.

- **웹 앱.** 결과 화면에서 원하는 페이지의 미리 보기를 선택합니다.
- **CLI.** 다음 예제는 2페이지와 5페이지의 PNG를 받습니다. 파일은 `.render/previews/page-2.png`와 같은 이름으로 저장됩니다.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG의 기본 해상도는 150 DPI입니다. 다른 크기가 필요하면 해상도(DPI), 긴 변, 너비, 높이 중 하나만 지정합니다.

- **웹 앱.** 결과 화면에서 **다른 크기의 PNG로 저장**을 열고 값을 입력한 뒤 **PNG 저장**을 선택합니다.
- **CLI.** `--preview-page`와 함께 `--dpi` 또는 `--long-edge-px`, `--width-px`, `--height-px` 중 하나를 지정합니다. 다음 예제에서는 `.render/previews/dpi-300/page-2.png`와 같은 이름으로 저장됩니다.
- **HTTP API와 MCP.** 페이지 미리 보기를 요청할 때 `dpi`, `longEdgePx`, `widthPx`, `heightPx` 중 하나를 지정합니다.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

웹 앱과 관리 화면에는 PNG의 예상 너비와 높이가 표시됩니다. 확인된 한도를 넘으면 저장 버튼이 비활성화됩니다. 표시된 최댓값 이하로 값을 낮추세요. 페이지 크기 정보가 없어 예상 크기를 계산할 수 없어도 저장을 시도할 수 있습니다.

관리자는 해상도, 한 변의 길이, 화소 수, 페이지별 및 작업별 크기 종류의 상한을 낮출 수 있습니다. PNG 파일 하나의 용량 제한은 10 MiB로 고정됩니다. 현재 한도는 API 또는 CLI의 작업 세부 정보에서 `previewLimits`, MCP에서 `capabilities.connection.previewLimits` 항목을 확인하세요.

기본 상한은 1,200 DPI, 한 변 8,192 px, 이미지당 1,600만 화소입니다. 화소 수 제한은 A4 기준으로 약 400 DPI에 해당합니다. 한도를 넘으면 오류가 반환되며 더 작은 이미지로 바뀌지 않습니다. PDF는 다시 컴파일하지 않습니다. 사용자 지정 크기는 페이지당 8개, 작업당 총 200개까지입니다. 실패한 요청도 1시간 동안 포함됩니다. `PREVIEW_VARIANT_LIMIT`가 나오면 기존 크기를 선택하세요.

## 수식과 TikZ 그림을 SVG로 저장하기 {#数式と-tikz-を-svg-で保存する}

가장 바깥쪽 수식과 최상위 TikZ 그림을 각각 독립된 벡터 이미지(SVG)로 추출할 수 있습니다. 추출할 수식이나 그림이 없어도 변환은 성공하며 SVG 출력에는 `manifest.json` 파일만 생성됩니다.

- **웹 앱.** 변환 전 **저장 위치 및 출력 옵션**에서 **수식과 TikZ도 SVG로 출력**을 선택합니다. 완료 후 결과 화면의 **SVG 결과 파일**에서 내려받습니다.
- **CLI.** `--svg`를 지정하여 변환합니다. 각 SVG는 `.render/svg/objects/`에 저장됩니다. 원본 `.tex`의 줄 번호와 PDF 좌표에 대응하는 정보는 `.render/svg/manifest.json`에서 확인할 수 있습니다.

```sh
n624-latex render . --svg
```

## PDF는 있지만 SVG 추출에 실패한 경우 {#pdf-はあるが-svg-が失敗した場合}

**부분 성공**은 PDF는 완성됐지만 SVG 추출에 실패한 상태입니다. PDF를 먼저 저장한 뒤 PDF를 다시 컴파일하지 않고 SVG 추출만 재시도할 수 있습니다.

- **웹 앱.** 결과 화면에서 **SVG만 재시도**를 누릅니다.
- **CLI.** 다음 명령을 실행합니다.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**재시도 조건과 횟수**
- 원래 입력과 확정된 PDF가 남아 있고 서버의 TeX 실행 환경이 그대로라면 처음 시도를 포함해 **최대 8회**까지 실행할 수 있습니다. 재시도해도 보관 기한은 늘어나지 않습니다.
- 계속 실패하면 결과 페이지의 진단 정보나 `.render/svg/errors.json`을 확인하세요.
- TeX 환경이 바뀌면(`SVG_RUNTIME_CHANGED`) 웹에서 새 작업으로 PDF와 SVG를 생성할 수 있습니다. 이전 PDF도 계속 받을 수 있습니다. 이 옵션이 없으면 [원본 문서 또는 저장된 버전에서 새 변환을 시작](/ko/docs/web/#以前の文書や結果を開く)하세요.

[HTTP API에서 결과 받기와 재시도](/ko/docs/api/#pdfの先行公開とsvgの再試行) 및 [출력 처리 구현 규격](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md)을 참고하세요.
