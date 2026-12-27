---
slug: projects
category: 프로젝트
title: TeX 파일과 ZIP 준비하기
description: 업로드할 파일과 제한을 확인하고 엔진별 템플릿과 참고문헌을 설정합니다.
navOrder: 50
updated: "2026-12-27"
since: "v1.0.0"
revision: "3910454ea342"
translatedFrom: "ebdc8d8e2e27"
---

## 프로젝트 구성 {#構成}

- **파일 하나로 된 문서.** 웹 앱에 `.tex` 파일을 그대로 올리거나 CLI에서 `n624-latex main.tex`을 실행합니다.
- **이미지, 참고문헌 또는 여러 소스 파일이 있는 문서.** 상대 경로를 유지합니다. 웹 앱에서는 파일을 한꺼번에 선택하거나 폴더 전체를 선택합니다. **하나의 ZIP**으로 묶을 수도 있습니다. CLI에서는 폴더를 직접 지정할 수 있습니다.
- **ZIP 만들기.** 부모 폴더 대신 그 안의 `main.tex`, `images/` 등을 선택해 압축합니다. 부모 폴더를 포함했다면 변환할 때 `project/main.tex`과 같은 상대 경로를 진입점으로 지정합니다.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**진입점과 상대 경로의 기준**
기본 진입점은 프로젝트 루트의 `main.tex`입니다. 하위 폴더의 `.tex` 파일(예: `docs/main.tex`)을 지정해도 **컴파일 작업 디렉터리는 항상 프로젝트 루트**입니다. 예를 들어 `docs/main.tex`에서 같은 폴더의 `body.tex`을 읽으려면 `\input{docs/body.tex}`이라고 작성합니다. `\input{body.tex}`이라고 쓰면 루트 바로 아래의 `body.tex`을 찾습니다.

## 최소 일본어 문서 예제 {#日本語の最小例}

기본 엔진은 **LuaLaTeX**입니다. 다음 내용을 UTF-8 인코딩의 `main.tex`로 저장하여 일본어 문서를 시험할 수 있습니다.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

[렌더링 환경](/app/environment/)에서 제공되는 패키지와 글꼴을 검색할 수 있습니다. 배포 시 실제 렌더러 컨테이너에서 생성한 목록이며 Remote MCP도 같은 목록을 검색합니다. 필요한 패키지가 없다면 `compile.log`의 관련 메시지를 서버 관리자에게 전달하세요.

- **패키지와 클래스** — `\documentclass{article}`, `\usepackage{tikz}`
- **글꼴** — `Harano Aji`

## 엔진별 템플릿과 참고문헌 {#エンジン別のテンプレートと書誌}

UTF-8로 저장한 `main.tex`로 시작하세요. 문서가 비어 있으면 편집기에서 `article`과 `report` 템플릿을 사용할 수 있습니다. pLaTeX 또는 upLaTeX를 선택하면 일본어 `jsarticle` 템플릿도 사용할 수 있습니다. 위에 나온 LuaLaTeX용 `ltjsarticle` 클래스에는 일본어 컬렉션이 있는 환경이 필요합니다.

| 엔진 | 문서 클래스 예 | 글꼴 설정 예 | 기존 BibTeX 참고문헌 | `biblatex`을 사용하는 Biber 참고문헌 |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` 또는 `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | 일본어 런타임의 글꼴 맵 | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | 일본어 런타임의 글꼴 맵 | pBibTeX, `jplain` | Biber |

pLaTeX와 upLaTeX에는 일본어 컬렉션이 필요합니다. `fontspec`은 LuaLaTeX와 XeLaTeX에서 사용할 수 있습니다. 표의 예는 UTF-8로 검증합니다. Shift_JIS나 EUC-JP 파일을 편집기에서 편집하려면 [UTF-8 사본 준비](/ko/docs/web/#ブラウザーで文書を編集する)를 참고하세요.

참고문헌 처리 방식은 문서에서 지정합니다. 기존 방식에서는 `\bibliographystyle{plain}`(일본어 예에서는 `jplain`)과 `\bibliography{references}`를 사용합니다. Biber를 사용할 때는 프리앰블에 `\usepackage[backend=biber]{biblatex}`과 `\addbibresource{references.bib}`를 넣고 본문에 `\printbibliography`를 넣습니다. 두 방식 모두 `\cite{sample}`과 해당 항목이 들어 있는 `.bib` 파일이 필요합니다. 표의 조합은 Renderer 이미지 CI에서 인용과 참고문헌이 올바르게 처리되는지 확인하는 대표적인 예입니다.

## 저장된 프로젝트와 버전 {#保存projectと改訂}

웹 앱(`/app/`)에서 변환한 문서는 프로젝트에 저장됩니다.

- **자동 버전 기록.** 같은 프로젝트에서 내용, 메인 문서, 엔진, 출력 형식의 조합이 달라지면 새 버전이 저장됩니다. 이전 버전은 프로젝트 기록에 남습니다. 선택한 글꼴이나 작성 프로필이 바뀌어도 새 버전이 생성됩니다.
- **이전 버전 변환.** **다시 변환**을 누르면 해당 버전의 문서와 엔진으로 실행합니다. 여기서 출력 형식을 변경하면 같은 버전의 변환 기록에 결과를 추가합니다.
- **도구 간 공유와 삭제.** 같은 사용자의 웹 앱, CLI, HTTP API 및 MCP가 저장된 프로젝트와 버전을 공유합니다. 프로젝트 삭제는 목록에서 기록을 숨기는 작업입니다. 기존 입력과 결과는 각각의 보관 기한에 따라 정리합니다. 즉시 완전 삭제해야 하면 관리자에게 문의하세요. 유효한 버전이 참조하는 입력도 사용자 저장 용량에 포함됩니다. [공유 및 보관 규칙](/ko/docs/reference/#保存プロジェクトの共有-保持)을 참고하세요.

버전 메뉴(…)에서 변환 기록을 보고 최종본을 선택할 수 있습니다. 프로젝트를 삭제하면 초안도 사라집니다. 최신 버전 ZIP에는 저장하지 않은 변경 사항이 포함되지 않습니다.

**[저장 공간 및 버전 정리](/app/storage/)**

공간이 부족하면 프로젝트별로 불필요한 버전을 삭제하세요. 버전은 즉시 삭제되며 복구할 수 없습니다. 보관 기한과 백업 보호가 끝나면 공간이 확보됩니다.

### 결과 보관 설정 변경 {#project-output-retention}

**보호되지 않은 결과 삭제** — 각 페이지를 15분 안에 확인하세요. 보호된 결과는 유지되며 나머지는 즉시 사용할 수 없게 됩니다. 공간은 나중에 정리할 때 확보됩니다. 검토한 변경 사항을 적용할 기한은 페이지마다 표시됩니다. 각 결과의 보관 기한은 따로 표시됩니다.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours`로 새 작업의 보관 시간을 설정하고 `inherit`로 현재 기본값을 복원합니다. `target`으로 작업 하나를 변경하기 전에 `plan.job`을 확인하세요. 시간을 줄이면 즉시 만료될 수 있습니다.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

새 작업부터 적용됩니다. 기존 보관은 해제할 때까지 유지되며 모든 모드에서 최종본을 보관합니다. 실패나 부분 성공은 최근 성공 결과를 대체하지 않습니다. 장기 보관 결과만 백업합니다. 로그와 미리보기는 별도로 만료됩니다.

- `timed` — 기간 지정
- `final` — 최종본만(기본값)
- `latest` — 같은 정책에서 성공한 작업 중 마지막으로 접수된 작업을 보관합니다. 먼저 접수된 작업이 나중에 끝나도 원래 만료일이 적용됩니다. `immediate=true` — 나중에 접수된 작업이 성공하면 이전 결과를 삭제 대기열에 넣습니다. 최종 버전이거나 PDF 검토 기록이 있으면 제외됩니다.
- `all` — 모든 성공 결과
- `individual` — `pin` 전에 `individual`을 적용하세요. `release`는 모든 모드에서 사용할 수 있습니다.

관리자가 새 장기 보관을 차단해도 현재 모드는 표시됩니다. `timed` 또는 `final`로 바꾸거나 기존 보관을 해제할 수 있습니다.

먼저 영향을 설명하고 확인을 받은 뒤 `planHash`를 넣어 다시 보내세요. 보관을 해제하면 즉시 만료될 수 있습니다. `release-all`은 별도 보관을 모두 해제합니다. 최종본은 계속 보호됩니다.

`{"change":"release-all"}` — 프로젝트를 삭제하기 전에 `plan.releaseAll`에서 전체 페이지의 작업 수(`count`), 바이트 수(`bytes`), 즉시 만료되는 작업 수(`expireNow`)를 확인하세요. 보관 방식은 유지됩니다. 대상이 바뀌면 다시 미리 보세요.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### 프로젝트 최종 버전 {#project-final-version}

프로젝트 소유자는 특정 저장된 버전에서 실행을 마친 작업을 최종 버전으로 지정할 수 있습니다. 게시된 PDF의 보관 기한이 지나지 않아야 합니다. 작업이 선택된 동안 PDF와 게시된 SVG가 기한 없이 보관됩니다. 최종본을 변경해도 별도 보관은 유지됩니다. 작업이나 프로젝트를 삭제하거나 SVG를 다시 시도하려면 두 보호를 모두 해제하세요.

웹의 프로젝트 화면에서는 변환 기록의 **최종 버전으로 지정**으로 지정하고 **최종 버전 해제**로 해제합니다. 다른 보관 설정이 없으면 원래 기한이 적용되며 만료된 파일은 바로 삭제될 수 있습니다. MCP에서는 `get_project_final_version`로 현재 선택을 확인하고 `update_project_final_version`로 변경합니다. 직접 Remote MCP와 공개 MCP에서 변경하려면 `mcp:delete`가 필요합니다. AI 클라이언트는 선택을 바꾸거나 해제하기 전에 영향을 설명하고 사용자의 확인을 받아야 합니다.

[`projects final`](/ko/docs/cli/#project-final-version)로 현재 `selectionRevision`을 확인합니다. 선택을 바꿀 때는 `projects mark-final`에, 해제할 때는 [`projects unmark-final`](/ko/docs/cli/#project-final-version)에 이 값을 전달합니다. 최종 버전을 지정할 때 이 토큰을 생략할 수 있는 경우는 선택을 한 번도 변경하지 않았을 때뿐입니다.

소유자는 API 키로 `/api/v1/projects/{projectId}/final-version`에, 또는 브라우저 세션으로 `/app/api/v1/projects/{id}/final-version`에 `GET` 및 `PATCH` 요청을 보낼 수도 있습니다. API 키로 읽으려면 `render:project:state:read` 권한이, 변경하려면 `render:project:state:write` 권한이 필요합니다. 브라우저 세션으로 PATCH를 보내면 웹 앱은 같은 출처를 나타내는 `Origin` 헤더와 CSRF 토큰이 담긴 `X-CSRF-Token` 헤더를 요구합니다. PATCH에는 읽은 값을 `expectedSelectionRevision`으로 보내고(선택이 바뀐 적이 없으면 `null`), `revisionId`와 `jobId`가 포함된 `target`을 지정합니다. 해제하려면 `target: null`을 사용합니다. `409 FINAL_VERSION_CHANGED`가 반환되면 현재 선택을 다시 읽습니다.

### 공유 프로젝트의 작업 접근 권한 {#共有-project-の-job-アクセス}

이 표는 저장된 버전에 연결된 일반 작업에 적용됩니다. 프로젝트 소유자는 네 가지 방식으로 생성한 작업을 모두 기록에서 볼 수 있습니다. MCP 및 HTTP 기록의 `detailAccess: "different_connection"`은 현재 연결에서 세부 정보를 열 수 없는 작업을 나타냅니다. 다른 사용자가 소유한 작업과 프로젝트에는 접근할 수 없습니다. `available`로 표시되어도 해당 조작에 필요한 권한 범위가 있어야 하며 작업이 조작 가능한 상태여야 합니다.

| 접근 방식  | 버전 기록                | 작업 상태                                               | 결과 파일                      | 기존 작업 조작                                                                                                                                    |
| ---------- | ------------------------ | ------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 웹         | 로그인한 프로젝트 소유자 | 해당 사용자가 소유한 모든 작업                          | 해당 사용자가 소유한 모든 작업 | 자신의 작업을 취소하거나 삭제할 수 있습니다. 재시도에는 작업의 활성 렌더링 자격 증명이 필요하며, 해당하는 경우 Remote MCP 내부 주체가 사용됩니다. |
| Remote MCP | `mcp:read`               | `mcp:read`와 사용자 전용 Remote MCP 서비스 계정         | 상태 조회와 동일               | 같은 서비스 계정에서 취소는 `mcp:cancel`, 삭제는 `mcp:delete`, 재시도는 `mcp:render`가 필요합니다.                                                |
| Local MCP  | `render:read:own`        | 작업의 원래 키와 같은 교체 계보의 키로 갱신한 작업 토큰 | 상태 조회와 동일               | 같은 키 교체 계보에 속해야 합니다. 취소와 삭제에는 갱신한 작업 토큰이, 재시도에는 `render:create`가 필요합니다.                                   |
| HTTP API   | `render:read:own`        | 해당 작업의 유효한 작업 토큰                            | 상태 조회와 동일               | 취소와 삭제에는 유효한 작업 토큰이 필요합니다. 재시도에는 `render:create`와 작업의 원래 키와 같은 교체 계보의 키가 필요합니다.                    |

갱신한 티켓으로 작업을 취소하거나 삭제하려면 키에 `render:create` 권한도 필요합니다.

HTTP 토큰을 갱신하려면 `render:read:own`과 작업의 원래 키와 같은 교체 계보의 키가 필요합니다. 작업을 생성할 때는 `render:create`로 토큰을 발급할 수 있습니다. 키 교체 추적이 도입된 뒤 API 키를 정상적으로 교체하면 활성 후속 키가 자신의 권한 범위 내에서 접근 권한을 승계합니다. 이전 키와 이전 키로 발급받은 토큰은 사용할 수 없게 됩니다. 같은 서비스 계정에 독립적으로 발급된 키도 읽기 권한으로 공유 기록을 조회하고, 생성 권한으로 공유 버전에서 새 작업을 생성할 수 있습니다. 기존 작업을 조작할 권한은 원래 키의 교체 계보에만 남습니다. 키를 폐기하는 것만으로는 접근 권한이 이전되지 않습니다. 추적 도입 전에 교체한 키에도 권한이 승계되지 않습니다.

작업 상태와 결과 파일 보관 기한에 따른 제한은 계속 적용됩니다. 초안 미리보기에는 별도의 읽기 규칙이 적용됩니다.

### 브라우저에서 편집 {#ブラウザーで編集する}

저장한 프로젝트를 열고 **TeX 편집**을 선택합니다. 변경 사항은 초안에 자동 저장됩니다. 입력을 멈추면 컴파일이 시작되고 성공 시 PDF가 갱신됩니다. 미리 보기 컴파일이 실패하면 마지막으로 표시한 PDF와 그 초안 버전을 확인할 수 있습니다.

새 프로젝트는 비어 있는 `main.tex`로 시작합니다. 본문이 비어 있으면 템플릿을 선택할 수 있습니다. 이전 버전으로 편집하려면 **이 버전에서 편집**을 선택합니다. 작업 중인 초안이 있으면 확인한 뒤 교체합니다.

필요할 때만 컴파일하려면 **자동 컴파일**을 끄고 **컴파일**을 누릅니다. **⋯** → **버전 저장** → **저장할 버전의 출력 설정**을 선택한 뒤 **버전 저장**을 누르면 현재 초안과 출력 설정을 함께 저장합니다. SVG가 필요할 때는 저장한 버전에서 **다시 변환**을 누르세요.
편집 중인 컴파일의 진행 상태와 미리 보기는 편집기에서 확인합니다.

## 업로드에서 제외되는 파일 {#送信から除外されるもの}

- **자동 제외.** CLI는 `.git`, `node_modules`, `.n624-latex.json`, `.render` 및 LaTeX가 생성한 보조 파일(예: `.aux`)을 제외합니다. 심볼릭 링크는 허용하지 않습니다.
- **지원하지 않는 파일.** 폴더 업로드 중 지원하지 않는 확장자가 발견되면 CLI는 경로를 표시하고 중지합니다. `README.md` 같은 파일을 프로젝트 안에 유지하면서 제외하려면 루트의 `.latexrenderignore`에 `README.md`를 적습니다. 서버도 같은 확장자 규칙으로 ZIP을 검증합니다.
- **지원 확장자**(대소문자 구분 없음)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst`는 BibTeX 참고문헌 스타일 파일이며 하위 폴더에도 둘 수 있습니다. 사용자 정의 스타일 등의 확장자가 목록에 없다면 확장자를 임의로 바꾸지 말고 관리자에게 문의하세요.

## 제한 {#制限}

- **파일 수.** 최대 500개.
- 파일명을 포함해 최대 10단계입니다. 각 이름은 200자 이내, UTF-8로 255바이트 이내여야 합니다. 대소문자나 유니코드 정규화 방식만 다른 경로는 이름을 바꾸세요.
- **기본 크기 제한.** 업로드 ZIP 20 MiB, 압축 해제 후 합계 100 MiB, 파일당 20 MiB.
- **진입점.** 입력 소스 내의 상대 `.tex` 경로이며 기본값은 루트의 `main.tex`입니다.
- **보안.** 셸 이스케이프(`\write18` 등), 외부 명령 실행, 외부 네트워크 통신을 모두 차단합니다. 외부 프로그램을 실행하는 기능은 사용할 수 없습니다.
- **리소스.** 처리 시간, 사용자별 저장 용량 및 결과 보관 기간에는 관리자가 설정한 한도가 적용됩니다.
