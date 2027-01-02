---
slug: cli
category: CLI
title: CLI로 변환하고 결과 받기
description: 터미널에서 TeX를 컴파일하고 PDF, 로그 및 미리 보기를 받습니다.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "3c52f67bb594"
translatedFrom: "97c9b3fde5e1"
---

`main.tex`가 있는 폴더에서 `n624-latex main.tex`을 실행하면 같은 폴더에 PDF가 저장됩니다. 처음이라면 [CLI 설치](/ko/docs/client/)에 따라 연결을 설정하세요.

터미널 언어로 도움말을 보려면 `n624-latex render --help` 또는 `n624-latex admin --help` 을 실행하세요. 서버에서는 `sudo n624-latex server config --help --format text` 을 사용하세요. 서버 설정은 기본적으로 JSON을 출력합니다. 스크립트에서는 문서 및 관리 명령에 `--json` 을 추가하세요.

터미널에서 `n624-latex` 명령을 인수 없이 실행하거나 `n624-latex menu` (`latex-render menu`) 명령을 실행하세요. 번호를 입력해 선택하고 Esc로 이전 메뉴로 돌아갑니다. Ctrl+C를 누르거나 입력이 끝나면 종료됩니다. 연결 변경은 이번 세션에만 적용됩니다. 삭제나 교체를 확인할 때 Enter를 누르면 취소됩니다. `--json` 옵션을 사용하거나 입력 또는 출력을 리디렉션하면 메뉴가 열리지 않습니다.

터미널에서 `n624-latex jobs download` 또는 `n624-latex admin api-keys rotate`의 ID를 생략할 수 있습니다. 위아래 키로 `>`를 옮기고 Enter를 누르거나 번호를 입력하세요. 삭제나 교체 전에 이름을 확인하세요.

관리 CLI에서 `api-keys get`은 모든 키를, `revoke`는 만료된 키를 포함해 아직 폐기되지 않은 키를, `rotate`는 유효한 키만 표시합니다. 목록과 상세 조회가 모두 403을 반환하면 입력한 ID를 확인한 후 변경을 승인하세요. 로그인 신청을 승인하기 전에 이름, 이메일, 인증 제공자를 확인하세요. 신청자를 식별할 수 없으면 승인할 수 없습니다. 기존 계정에 연결할 때는 해당 계정의 이름과 이메일도 확인하세요.

승인하거나 거절하기 전에 CLI가 선택한 신청의 상세 정보를 목록과 대조합니다. 로그인 제공자와 해당 제공자의 ID를 확인하세요. 승인하려면 계정을 새로 만들지 기존 계정에 연결할지와 권한을 확인한 뒤 소문자 y를 입력하세요.

목록에서 Project, 저장본, Job 또는 Source를 고르세요. **더 보기**로 다음 페이지를 엽니다. 일회성 렌더링을 포함한 계정 작업을 상태별로 볼 수 있습니다. 초안 미리보기는 제외됩니다. Source를 고르면 파일을 볼 수 있습니다. 최근 선택하거나 새로 만든 항목이 먼저 나오며 연결을 바꾸면 선택 기록이 지워집니다.

메뉴에서 누락된 파일을 추가하거나 그대로 진행합니다. `--check-files`는 파일이 누락되면 업로드 전에 중지합니다. 표시된 경로마다 `--add-file`을 지정하세요. 업로드할 사본만 변경됩니다.

설치 메뉴에서 제거 또는 연동 설정을 미리 확인하세요. 제거 시 기본적으로 연결, 키 및 스킬이 유지됩니다.

초안이나 문서 요구 사항을 변경할 때 메뉴에 표시된 현재 버전을 사용합니다. 충돌하면 두 사본을 비교하고 병합한 후 다시 시도하세요. 렌더링이나 시험 렌더링 후에는 상태를 확인하고 결과를 다운로드하거나 오류를 볼 수 있습니다. 정리할 때는 저장본을 고르고 삭제할 항목과 유지할 항목을 확인하세요.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## 인증 {#認証}

일반적으로 브라우저에서 설정 화면을 열어 API 키를 저장합니다.

```sh
n624-latex setup --gui
```

SSH 접속 등 브라우저를 열 수 없는 환경에서는 키가 명령줄 인수에 남지 않도록 **표준 입력**으로 등록합니다. 아래 Bash/Zsh 예제에서는 첫 줄을 실행한 뒤 키를 붙여 넣고 Enter를 누른 다음 나머지 줄을 실행합니다.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Windows에서는 [설치 프로그램의 숨김 입력](/ko/docs/windows/#インストール)으로도 등록할 수 있습니다.

다음 명령으로 저장 상태를 확인하거나 키를 삭제합니다.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status`는 실제 연결 오리진과 자격 증명의 출처를 표시합니다. 출처는 저장된 프로필 이름, 환경 변수 `LATEX_RENDER_API_KEY` 또는 없음입니다. `--json`에서는 `origin`과 `credentialSource` 필드를 확인하세요.

- 연결을 직접 선택하지 않은 경우 `LATEX_RENDER_API_KEY`가 저장된 키보다 우선합니다.
- `logout`은 선택한 프로필을 삭제하고 이전 인증 정보 파일이 남아 있으면 경로를 표시합니다 (JSON: `legacyCredentialPath`). 성공하면 `removed`는 항상 true입니다. 실제 삭제 여부는 `profileRemoved`와 `legacyRemoved`로 확인하세요.
- `n624-latex auth logout --remove-legacy`는 프로필이 없어도 해당 파일을 삭제합니다. 다른 프로필의 사본은 유지됩니다. 로컬 MCP는 호출할 때마다 인증 정보를 확인합니다. 진행 중인 작업은 완료될 수 있습니다. 환경 변수를 해제하거나 서버의 키를 폐기하는 작업은 별도로 수행합니다.

### 대상 서버 {#接続先サーバー}

**`n624-latex connection`** 명령으로 터미널 메뉴에서 연결을 관리합니다.

1. 이름, 서버의 HTTPS URL, 해당 서버에서 발급한 API 키를 입력해 연결을 추가합니다. 입력하는 키는 화면에 표시되지 않습니다.
2. 연결이 여러 개라면 가장 자주 쓰는 연결을 기본값으로 설정합니다.

`n624-latex main.tex`는 기본 연결을 사용합니다. `n624-latex --profile work main.tex`를 실행하면 해당 명령에서만 다른 연결을 사용합니다. Local MCP에서는 실행 환경에 `LATEX_RENDER_PROFILE=work`를 설정하세요.

이전 버전에서 저장한 키를 계속 사용하려면 **Import saved key**를 선택하고 키가 속한 서버를 확인합니다. 자동화할 때는 `n624-latex connection migrate work https://latex.example.com --confirm-origin`을 실행합니다. 저장된 키는 확인한 서버에만 사용됩니다.

대화형 입력 없이 서버를 등록하려면 키를 표준 입력으로 전달합니다.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

CI에서는 `LATEX_RENDER_BASE_URL`과 `LATEX_RENDER_API_KEY`를 함께 설정할 수 있습니다. 연결을 직접 선택하면 그 연결에 저장된 키를 사용합니다.

## 설정 및 진단 {#セットアップと診断}

연결 및 연동 설정은 `n624-latex setup`으로 엽니다. 접속이 안 되면 먼저 다음 명령으로 상태를 확인합니다. `n624-latex`를 찾을 수 없으면 [설치 및 PATH 확인](/ko/docs/troubleshooting/#インストール-ログイン)을 참고하세요.

```sh
n624-latex setup status
n624-latex doctor
```

`doctor`는 설치와 자격 증명을 읽기 전용으로 점검하며 API 키 값을 출력하지 않습니다. 문제가 발견되면 종료 코드 `2`를 반환합니다.

| 설치 방식 | 업데이트와 복구 |
| --- | --- |
| APT | [APT로 업데이트](/ko/docs/client/#apt-版の更新)하고 손상된 패키지는 [다시 설치](/ko/docs/client/#状態確認と修復)합니다. Local MCP는 [수동 등록](/ko/docs/mcp/#local-mcpの登録)합니다. |
| Homebrew | [Homebrew로 업데이트](/ko/docs/client/#homebrew-版の更新)하고 손상된 패키지는 [다시 설치](/ko/docs/client/#状態確認と修復)합니다. AI 연동은 `n624-latex setup`에서 설정합니다. |
| 배포 설치 프로그램 | [설정 화면에서 업데이트](/ko/docs/client/#配布インストーラー版の更新)합니다. 관리 대상 연동과 실행기는 `n624-latex setup repair`로 복구합니다. |

제거할 때는 [설치 방식별 절차](/ko/docs/client/#アンインストール)를 따르세요. 설정 화면은 로컬 기기에서만 열리며 CLI를 종료하면 함께 닫힙니다.

## 렌더링 {#レンダリング}

### TeX 파일 직접 변환 {#tex-ファイルを直接変換する}

프로젝트 폴더 내의 `.tex` 파일을 지정해 PDF를 만듭니다. 이미지, 참고문헌, 로컬 `.sty` 등은 폴더 내 상대 경로로 참조할 수 있습니다.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- `-o`를 생략하면 실행한 폴더에 입력 파일과 이름이 같은 PDF(예: `main.pdf`)를 생성합니다.
- LaTeX 오류가 발생하면 식별 가능한 파일명, 줄 번호, 작업 ID가 표시됩니다. 변환이나 다운로드에 실패해도 이전에 정상 저장된 PDF는 유지합니다.

#### LaTeX 엔진 선택 {#latex-のエンジンを選ぶ}

XeLaTeX를 사용하려면 파일명 앞에 엔진 이름을 씁니다.

```sh
n624-latex xelatex main.tex
```

엔진을 생략하면 문서 시작 부분의 `% !TeX program = xelatex` 또는
`% !TEX TS-program = xelatex` 지시문을 확인합니다. 문서에 지시문이 없으면
프로젝트 루트의 `.n624-latex.json`을 확인합니다. 이를
Git에 공유하면 다른 기기에서도 같은 엔진을 선택합니다.

```json
{"engine":"xelatex"}
```

별도 지정이 없으면 LuaLaTeX를 사용합니다. pLaTeX와 upLaTeX는 서버의
런타임에 일본어 컬렉션이 있을 때 사용할 수 있습니다.

| 엔진 | 문서 이전 시 점검 사항 |
| --- | --- |
| LuaLaTeX | `fontspec`나 LuaTeX-ja를 사용하는 문서의 설정을 확인합니다. |
| pdfLaTeX | `fontspec`를 사용할 수 없습니다. pdfLaTeX용 글꼴 설정을 사용합니다. |
| XeLaTeX | `fontspec`를 지원합니다. LuaTeX 전용 패키지가 있는지 확인합니다. |
| pLaTeX / upLaTeX | 엔진에 맞는 일본어 문서 클래스를 사용합니다. upLaTeX에서 `jsarticle`을 사용할 때는 클래스 옵션 `uplatex`을 지정합니다. |

참고문헌 처리는 문서의 패키지와 설정을 따릅니다. `.bib`와 사용자 정의 `.bst`도 함께 업로드하세요. pLaTeX와 upLaTeX로 BibTeX 문서를 처리할 때는 각각 pBibTeX와 upBibTeX를 사용합니다. 서버의 [렌더링 환경](/app/environment/)에서 PDF 및 SVG 검증 여부를 확인할 수 있습니다.

### ZIP 또는 여러 출력 지정 {#zip-複数の出力を指定する}

로그, 미리 보기, SVG 등 결과 전체를 받거나 ZIP을 지정하려면 `render` 하위 명령을 사용합니다.

`render` 또는 `projects save`에 `--engine xelatex`를 지정하세요. 기본값은 LuaLaTeX입니다. `projects render`는 현재 환경에서 저장된 엔진을 사용합니다. `jobs get`은 `runtimeDigest`를 표시하며 환경이 바뀌면 `previousRuntimeDigest`도 표시합니다.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**실행 예**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- 경로를 생략하면 현재 폴더, `--entrypoint`를 생략하면 `main.tex`를 사용합니다. 최대 500개 파일의 입력 소스를 준비하고 완료까지 기다립니다. 상대 `.tex` 경로를 지정할 수 있으며 서버도 파일 존재 여부와 경로 안전성을 확인합니다.
- `--svg`를 추가하면 PDF와 함께 가장 바깥쪽 수식과 최상위 TikZ 그림을 각각 독립된 SVG로 추출합니다. 추출할 수식이나 그림이 없어도 변환은 성공하며 SVG 출력에는 `manifest.json` 파일만 생성됩니다.

### 같은 소스로 여러 문서 만들기 {#同じ入力から複数の文書を作る-source-の再利用}

한 폴더나 ZIP의 여러 본문을 변환할 때는 `source upload`로 한 번만 올리고 반환된 소스 ID를 재사용하세요. 각 작업에는 별도의 출력 경로(`--output`)를 지정합니다.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

업로드한 소스의 만료 시각과 파일 목록을 확인하고 원본 ZIP이나 파일 하나를 저장할 수도 있습니다. 같은 이름의 파일이 있으면 덮어쓰지 않고 종료합니다. 저장된 프로젝트의 버전은 `projects source`로 저장하세요.

파일 경로 일부, 프로젝트 이름 또는 ID, 생성일(UTC)을 조합해 검색할 수 있습니다. 빈 페이지라도 `nextCursor`가 있으면 같은 조건으로 계속 조회하세요.

`--date` 대신 두 UTC 시각을 지정할 수 있습니다. 시작 시각 `--created-from`은 포함하고 종료 시각 `--created-before`는 제외합니다.

`skippedFileNameCount` — 파일 이름으로 검색할 때 파일 목록이 없어 건너뛴 입력 수가 페이지마다 표시됩니다.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] 출력 정리, 제외 및 중복 업로드 생략
>
> - 출력 전용 디렉터리를 사용하세요. 클라이언트는 업로드 또는 작업 제출 전과 저장 시에 출력 위치를 확인합니다. 다른 파일의 내용을 복사하고 디렉터리 전체를 교체합니다. inode가 바뀌므로 파일 감시를 다시 시작하세요. 하드 링크가 여러 개인 파일은 허용되지 않습니다. POSIX에서는 교체 후 디렉터리 권한이 0700으로 설정됩니다. 파일 시스템이 지원하면 파일 타임스탬프를 복원하지만 정밀도가 낮아질 수 있습니다.
> - **이전 출력 정리.** 같은 작업의 결과를 다시 다운로드하면 서버 목록에서 사라진 파일도 로컬에 남습니다. 성공한 작업의 모든 결과가 보관 기간 만료 상태이면 파일을 변경하지 않고 종료 코드 `1`을 반환합니다. 다른 작업의 결과를 다운로드할 때는 이전 `job.json`에 기록된 생성 파일 중 새 결과에 없는 파일만 삭제합니다.
> - **대상 경로 검증.** 심볼릭 링크가 있는 출력 경로는 거부합니다. POSIX에서는 소유권과 그룹, 기타 사용자의 쓰기 권한도 확인합니다. Windows에는 POSIX 모드 비트 검사를 적용하지 않습니다.
> - **출력 자동 제외.** `--output`로 프로젝트의 하위 폴더를 지정하면 다음 입력 ZIP에서 그 폴더만 제외합니다. 이름이 비슷한 다른 폴더는 포함하며 프로젝트 루트 자체는 출력 경로로 지정할 수 없습니다.
> - **중복 전송 생략.** 동일 소유자의 유효한 ZIP과 SHA-256이 같으면 `uploadRequired: false`를 반환하고 재전송을 생략합니다. 반환된 소스 ID는 같은 소유자의 후속 작업에만 사용할 수 있습니다.

## 저장된 프로젝트와 버전 {#保存projectと改訂}

CLI에서 저장된 프로젝트와 버전을 관리하고 다시 변환할 수 있습니다. 같은 사용자의 웹, API, MCP 및 다른 API 키에서도 공유합니다. 임시 `render`이나 `source upload`에는 저장 프로젝트가 필요하지 않습니다.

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

- **`create`** 응답이 없으면 24시간 이내에 같은 이름과 `--idempotency-key`로 `projects create`를 다시 실행하세요. 키를 생략하면 CLI가 키를 생성하고 연결 오류 시 표시합니다.
- `save`는 로컬 폴더나 ZIP을 소스로 준비해 지정한 프로젝트에 변경 불가능한 버전으로 저장합니다. `--svg`를 추가하면 처음 출력이 PDF와 SVG로 설정됩니다.
- `render`는 저장된 버전에서 작업을 생성합니다. `--svg`를 지정한 경우에만 저장된 출력 설정을 재정의합니다. 제출 응답을 받지 못했다면 24시간 안에 같은 옵션과 오류에 표시된 `--idempotency-key`로 명령을 반복하세요. 새 작업을 요청할 때는 새 키를 사용합니다.
- `list`, `get`, `jobs`는 `--cursor`로 다음 페이지를 가져올 수 있습니다.
- `delete`는 목록에서 프로젝트를 숨깁니다. 기존 작업이 즉시 완전히 삭제되지는 않습니다. 삭제 후에는 버전별 원본 ZIP을 받을 수 없습니다. 필요한 버전은 먼저 저장하세요.

### 공유 초안 {#cli-draft}

`show`의 버전을 사용하세요. UTF-8 본문을 새 파일에 내려받아 편집하고 초안 경로와 로컬 파일을 쌍으로 보냅니다. 반환된 버전으로 미리 보거나 저장하세요. 충돌 시 별도 사본을 받아 먼저 병합하세요.

`draft show` — 초안 파일 목록을 페이지별로 보려면 `--page-size`(1~50)를 지정하세요. `nextCursor`가 `null`이 될 때까지 `nextCursor`를 `--cursor`에 넣으세요. `DRAFT_VERSION_CONFLICT`가 발생하면 이전 페이지를 버리고 `--cursor` 없이 처음부터 다시 읽으세요.

`draft put` — 한 번에 최대 100개 파일, 파일당 1 MiB, 합계 4 MiB입니다.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### 문서 요구 사항 {#cli-requirements}

`edit`에는 전체 `conditions.entries` 배열과 버전(미설정 시 0)을, `check`에는 실행 환경 확인 요청을 전달하세요.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### 렌더러 기능, 패키지 및 글꼴 {#cli-renderer}

`not_checked`로 표시된 검색 결과는 확인되지 않았습니다. 패키지 검색에는 배포판 이름과 보조 파일도 포함될 수 있습니다.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### 결과 보관 설정 변경 {#project-output-retention}

`cleanup` — 보호되지 않은 결과 삭제. 각 페이지를 15분 안에 확인하세요. 보호된 결과는 유지되며 나머지는 즉시 사용할 수 없게 됩니다. 공간은 나중에 정리할 때 확보됩니다.

`hours`로 새 작업의 보관 시간을 설정하고 `inherit`로 현재 기본값을 복원합니다. `target`으로 작업 하나를 변경하기 전에 `plan.job`을 확인하세요. 시간을 줄이면 즉시 만료될 수 있습니다.

[프로젝트 결과 보관 설정 보기](/ko/docs/projects/#project-output-retention). 먼저 영향을 설명하고 확인을 받은 뒤 `--plan-hash`를 넣어 다시 보내세요. 보관을 해제하면 즉시 만료될 수 있습니다. `release-all`은 별도 보관을 모두 해제합니다. 최종본은 계속 보호됩니다. `pin` 전에 `individual`을 적용하세요. `release`는 모든 모드에서 사용할 수 있습니다.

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

### 프로젝트 최종 버전 {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[프로젝트 최종 버전](/ko/docs/projects/#project-final-version)

### 저장 용량 확인 및 버전 정리 {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

터미널에서 `cleanup` 및 `set-retention`의 `--plan-hash`를 생략할 수 있습니다. 새 계획을 확인하고 y를 입력해 적용하세요. `--plan-hash` 사용 시 프로젝트와 모든 대상의 ID를 지정하세요. 메뉴에서 이번 세션에 요청한 정리를 선택하세요. 그 외에는 원래 `planHash`가 필요합니다.

- **`storage`** 는 소스, 결과물, 예약 용량과 각 소스를 사용하는 버전, 초안, 작업 및 계정 한도를 표시합니다. 실제 디스크 사용량은 측정하지 않습니다.
- **`plan-cleanup`** 은 선택한 버전을 확인만 하고 아무것도 삭제하지 않습니다. `reasons` 가 비어 있으면 삭제할 수 있습니다. `estimatedSourceBytes` 는 나중에 확보할 수 있는 용량입니다. `sharedSourceBytes` 는 다른 버전, 초안 또는 작업이 같은 소스를 사용하므로 남는 용량입니다.
- **유지되는 버전.** 최신 버전, 채택한 버전, `protect` 로 보호한 버전, PDF 확인 기록이 있는 버전, 초안의 시작 버전, 작업 기록에 아직 연결된 버전은 삭제할 수 없습니다.
- **`cleanup`** 에는 계획과 같은 버전과 `planHash` 가 필요합니다. 그 사이 참조나 보호 상태가 바뀌었으면 아무것도 삭제하지 않고 이유를 표시합니다. 파일 용량은 보관 기간과 백업 보호가 끝난 뒤 확보됩니다. `cleanup-status` 로 24시간 동안 결과를 확인할 수 있습니다.
- **권한.** 확인과 계획에는 `render:project:read`, `cleanup` 에는 `render:project:delete`, 보호 변경에는 `render:create` 가 필요합니다.

## 작업 관리 {#ジョブ操作}

Jobs 메뉴에서 제작 정보를 볼 수 있습니다. PDF를 비교할 때 SHA-256을 비워 두면 제작 정보에서 값을 읽습니다. 명령에는 두 해시가 모두 필요합니다.

`jobs list`에는 `render:read:own` 권한이 필요합니다. 다음 페이지에는 `--cursor <nextCursor>`을 사용합니다. `--page-size`는 1~100으로 설정합니다(기본값 50).

결과물이 자동으로 삭제돼도 기록 보관 기간까지 작업이 목록에 남습니다. `status`와 `detailAccess`가 모두 `expired`이면 세부 정보를 열 수 없습니다.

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

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — 입력, 조건, 단계별 측정값을 확인합니다. `--limit`로 개수를 지정하고 다음 페이지에서는 `page.nextOffset`을 `--offset`에 전달하세요. `render:pdf:inspect` 권한이 있으면 저장된 qpdf 메시지도 볼 수 있습니다. 구조 검사에 실패해도 PDF가 열릴 수 있습니다. `projects render` 또는 `jobs retry` 실행 후 같은 연결에서 반환된 작업 ID로 `jobs manifest <jobId>` 명령을 실행하세요. `fontEvidence.pinned` 항목에 고정된 버전과 ID가 표시됩니다. 서버가 접수할 때 이 정보를 반환하면 추가 요청 없이 터미널의 표준 오류 출력이나 메뉴 결과에 자동으로 표시합니다. 고정된 글꼴이 PDF에서 실제로 사용되었다는 뜻은 아닙니다.
  - **PDF 구조 검사**
    - `passed` — 통과
    - `failed` — 실패
    - `requires_review` — 검토 필요
    - `not_checked` — PDF 구조를 검사할 수 없습니다. 검사 도구 8판 이전에는 읽기 오류도 검사 실패로 표시될 수 있었습니다. 보고서를 다시 요청하세요.
- `jobs compare` (`render:pdf:inspect`) — 먼저 두 PDF의 검사를 요청하고 보고서가 모두 나올 때까지 기다리세요. 작업 ID와 PDF SHA-256으로 두 검사 결과를 지정하고 메타데이터, 본문, 페이지 이미지를 따로 비교합니다. 해시만으로는 재현을 보장할 수 없습니다. PDF와 SVG는 다를 수 있습니다.
  PDF 글꼴 이름, 포함 여부, 하위 집합 여부와 작업마다 고정한 등록 글꼴 버전을 따로 비교합니다. 새 검사는 시작하지 않습니다. 기록이 없거나 일부만 있으면 해당 항목을 건너뜁니다.

- **다운로드와 대기.** 작업 명령은 API 키로 단기 토큰을 갱신합니다. `jobs download`는 완료까지 기다렸다가 결과 파일을 교체합니다. 대기 중 중단되거나 실패하면 기존 파일을 보존합니다. `delete`는 종료된 작업에만 적용됩니다.
- **소스도 함께 저장.** `jobs download --include-source`는 출력 파일과 함께 원본 소스 ZIP을 `<sourceId>.zip`으로 저장합니다. 소스를 가져올 수 없으면 이유를 표시하고 아무것도 저장하지 않습니다.
- **`--bundle`** — 원본과 결과를 ZIP 하나로 저장. `manifest.json`에 작업, 엔진, 시간, 생성 정보, 파일 크기, SHA-256, 파일이 빠진 이유를 기록합니다. `source.zip`은 원본 그대로입니다.
  저장된 프로젝트의 ZIP에는 작업에 사용한 리비전의 `source.zip` 이 들어 있습니다. 이 리비전을 받으려면 `render:project:read` 권한도 필요합니다. 초안은 `omitted` 에 `unsaved_draft` 와 받는 방법이 표시됩니다. 같은 버전이 남아 있으면 리비전으로 저장한 후 다운로드하세요.
- **전체 작업 재시도.** `jobs retry`는 종료된 작업의 소스, 기본 파일, 엔진, 출력 형식으로 새 작업을 대기열에 추가합니다. 소스가 남아 있어야 하며, 해당 작업의 유효한 렌더링 키(교체 후 이어진 키 포함)에 `render:create` 권한이 있어야 합니다. 24시간 안에 같은 작업 ID와 `--idempotency-key`를 반복하면 같은 새 작업을 다시 받습니다. 키는 ASCII 문자, 숫자, `.`, `_`, `:`, `-`로 된 16~200자이며 문자나 숫자로 시작합니다. 키를 생략하면 CLI가 생성하고, 제출을 확인할 수 없을 때 오류에 표시합니다. `--json` 결과에는 `jobId`, `retryOfJobId`와 현재 `status`가 포함됩니다. 종료 코드 `0`은 접수 또는 재전송 성공, `1`은 CLI 또는 API 오류, `130`은 제출 중 Ctrl+C를 뜻합니다. 완료 여부는 새 ID로 `jobs get`을 실행해 확인합니다.
- **작업 제한 시간.** 업로드, 렌더링, 다운로드를 합쳐 30분의 제한 시간이 적용됩니다. 서버는 접수한 작업을 그 이후에도 계속 처리할 수 있습니다. 같은 작업 ID로 `jobs get` 또는 `jobs download`를 실행해 이어서 진행하세요.
- **PNG 추가 다운로드.** 처음에는 1페이지만 생성합니다. 일반 다운로드는 이미 생성된 PNG만 받습니다. `--preview-page 2 5`처럼 지정하면 해당 페이지를 생성하고 크기와 SHA-256을 검증한 뒤 저장합니다. PDF를 다시 컴파일하거나 보관 기한을 늘리지 않습니다.
- **PDF 먼저 받기 및 SVG 재시도.** PDF와 SVG를 요청한 경우 `--pdf-only`로 SVG 완료 전 PDF를 받습니다. SVG만 실패하면 PDF가 유지되고 부분 성공으로 표시됩니다. `retry-svg`는 확정된 PDF를 유지하고 SVG만 다시 시도합니다. 최초 시도를 포함해 최대 8회이며 보관 기한은 늘어나지 않습니다. 런타임이 변경됐다면 새 작업을 만드세요. [PDF 조기 제공과 SVG 재시도](/ko/docs/api/#pdfの先行公開とsvgの再試行)를 참고하세요.
- **통신 오류 재시도.** 상태 확인 중 일시적 통신 장애는 자동 재시도합니다. 인증, 권한 오류는 즉시 반환합니다. CLI가 대기를 중단해도 서버에서 처리가 계속될 수 있으므로 새로 만들기 전에 같은 `<jobId>`를 조회하세요. [CLI 대기 및 재시도](/ko/docs/reference/#cliの待機と再試行)를 참고하세요.

## 결과 파일 {#成果物}

PDF를 먼저 받거나 특정 페이지의 PNG를 받고 SVG 추출을 재시도하는 절차는 [PDF, PNG, SVG 받기](/ko/docs/outputs/)를 참고하세요.

| 경로 | 내용 |
| --- | --- |
| `.render/result.pdf` | 성공한 컴파일의 PDF |
| `.render/compile.log` | LaTeX 컴파일 로그 |
| `.render/errors.json` | 모든 실행의 오류와 경고. 이전 실행의 경고는 따로 집계합니다. |
| `.render/job.json` | 최종 작업 상태 |
| `.render/previews/page-N.png` | 페이지 미리 보기 이미지(최대 100페이지) |
| `.render/svg/manifest.json` | SVG와 소스 위치, PDF 좌표의 대응 관계 |
| `.render/svg/objects/*.svg` | 수식 또는 TikZ 그림별 독립 SVG |

## JSON 출력 {#json出力}

모든 CLI 명령에 `--json`을 추가하면 진행 메시지 없이 표준 출력에 JSON 객체 하나만 씁니다. 일반 표시와 같은 `client-core` 결과를 사용하며 API 키와 단기 토큰은 제외합니다.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

성공, 실패 시의 스키마와 종료 코드는 [CLI JSON 형식](/ko/docs/reference/#cliのjson形式)을 참고하세요.

## 추가 글꼴 {#追加フォント}

처음에는 본인만 사용할 수 있습니다. 관리자만 자신의 글꼴을 공유할 수 있습니다. 다른 사용자가 TeX로 원본을 읽을 수 있으므로 재배포가 허용된 글꼴만 공유하세요.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — ID로 글꼴을 선택합니다. 여러 번 지정할 수 있습니다. 추가 글꼴에는 LuaLaTeX 또는 XeLaTeX가 필요합니다. 글꼴을 최대 16개까지 선택하세요 (64 MiB).

같은 글꼴 모음의 Regular와 Bold를 별도 파일로 쓸 수 있습니다. 파일 이름과 스타일 이름이 달라야 하며 굵기, 기울기 또는 너비도 달라야 합니다. 가변 글꼴은 같은 글꼴 모음에서 단독으로 선택하세요.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — 글꼴 목록과 세부 정보 보기
- `render:fonts:write` — 글꼴 업로드, 비활성화 및 삭제
- `render:fonts:share` — 모두와 공유(관리자 전용)

- 글꼴 의존성 확인 (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - 소스 또는 저장 버전 읽기 전용 진단 — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — `--diagnosis`와 함께 UTF-16 코드 단위 1~32개의 표본 하나를 지정하세요. 런타임에서 글꼴을 하나로 특정할 때만 단독 문자를 확인합니다. 미확인 문자도 지원될 수 있습니다.
  - `tex_environment` — 관리자에게 TeX 패키지와 언어 지원 확인을 요청한 뒤 다시 시도하세요.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- 관리자 전용 (`render:fonts:write` + `render:fonts:share`)
  - 글꼴 팩 내보내기 — `fonts export pack.bin <id> [ids...]`
  - 글꼴 팩 가져오기 — `fonts import pack.bin`
  - 글꼴 저장소 확인 — `fonts diagnose` → `plan`
  - 만료된 업로드 정리 — `fonts diagnose --repair <plan>`

서버 사용, 임베딩, 공유가 허용되는지 확인하세요. 압축하지 않고 한 파일씩 올리세요.

가변 글꼴에는 LuaLaTeX를 사용하세요. 컬러 글꼴은 지원하지 않습니다. `fonts show <id>` → `engines`.

## 감사 로그 {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` 로 거부와 시간 초과를 포함한 실패를 조회합니다. JSON은 각 기록에 `outcome` 필드를 추가합니다.

감사 로그와 시스템 상태를 모두 읽을 수 있는 소유자 키를 사용하면 텍스트 출력에서 백업 생성 실패 옆에 “백업 중에 데이터가 늘어났습니다”가 표시될 수 있습니다.
