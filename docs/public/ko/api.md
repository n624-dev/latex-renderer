---
slug: api
category: API
title: 공개 API
description: HTTP로 ZIP을 업로드하고 변환 상태를 확인한 뒤 PDF를 받습니다.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "78818b3d3349"
translatedFrom: "ce91cc588729"
---

## 사용 흐름 {#利用の流れ}

렌더링 API 키(`lrk_...`)와 [지원 형식의 ZIP](/ko/docs/projects/#構成)을 준비합니다. 바로 시험하려면 아래 [curl 예제](#curlの例)를 참고하세요.

1. **소스 예약.** 로컬에서 ZIP의 바이트 크기와 SHA-256을 구한 뒤 `POST /api/v1/source-tickets`로 입력 묶음인 소스(Source)를 예약합니다.
2. **ZIP 업로드.** 응답의 `uploadRequired`가 `true`일 때만 반환된 URL과 단기 `uploadTicket`으로 `PUT` 요청을 보냅니다. 같은 사용자가 이미 같은 유효한 ZIP을 보유하고 있다면 재사용합니다.
3. **작업 생성.** 준비된 `sourceId`와 본문 상대 경로(`entrypoint`)를 지정하여 `POST /api/v1/render-tickets`로 작업을 만듭니다. 일회성 변환에는 1~3단계를 합친 [기존 흐름](#ジョブ作成)도 사용할 수 있습니다.
4. **상태 조회 및 결과 다운로드.** 반환된 단기 `jobTicket`으로 `GET /api/v1/jobs/{jobId}`를 주기적으로 조회하고 완료되면 PDF 등의 결과를 받습니다.

OpenAPI 정의는 [예약과 작업 생성(gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) 및 [업로드와 결과 조회(renderer.openapi.yaml)](/openapi/renderer.openapi.yaml)를 참고하세요.

## 인증과 권한 범위 {#認証とスコープ}

모든 인증 정보는 HTTP 헤더 `Authorization: Bearer <TOKEN>`로 보냅니다.

- **API 키(`lrk_...`) 사용.** 소스 예약, 작업 생성, 저장 프로젝트 관리, 작업 토큰 재발행(`job-tickets`), SVG 재시도에 사용합니다.
  - `render:create`는 작업 생성, 프로젝트 생성, 이름 변경, 삭제, 버전 저장 및 버전 보호 설정을 허용합니다.
  - `render:read:own`는 자신의 작업을 위한 단기 토큰 갱신 및 프로젝트와 기록 조회를 허용합니다.
  - `render:project:read` — 저장된 버전의 파일, 차이, Source ZIP을 읽고 프로젝트 저장 용량을 확인하며 버전 정리를 계획합니다. 키를 발급할 때 명시적으로 선택하세요.
  - `render:project:state:read` — 문서 조건, 채택한 버전, PDF 검토 기록을 읽습니다.
  - `render:project:state:write` — 문서 조건을 변경하고 버전을 채택하며 PDF 검토를 기록합니다.
  - `render:project:delete` — 저장된 버전 정리를 실행합니다.
  - `render:draft:read` — 공유 초안의 메타데이터와 파일을 읽습니다.
  - `render:draft:write` — 공유 초안을 열고 편집하고 저장합니다.
  - `render:pdf:inspect` — 해당 키가 소유한 작업의 PDF 검사를 요청하고 읽습니다.
  - `render:fonts:prepare` — Local MCP에서 키 소유자의 개인용 글꼴만 가져와 등록합니다. 선택하지 않으면 도구 목록에 표시되지 않습니다. 이 도구에는 `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` 권한도 필요합니다. 키 교체, 업데이트 또는 재연결로 기존 키에 이 권한이 추가되지 않습니다. [v1.12.2 Stable 이후 권한 변경](/ko/docs/updates/#permission-changes)
- **단기 토큰(`uploadTicket`, `jobTicket`) 사용.** ZIP 업로드, 작업 상태 조회, 취소, 결과 다운로드 및 삭제에 사용합니다. 갱신한 티켓으로 작업을 취소하거나 삭제하려면 키에 `render:create` 권한도 필요합니다.

문서 상태를 읽거나 변경하는 권한과 버전 정리를 실행하는 권한은 키를 발급할 때 명시적으로 선택하세요.

> [!WARNING]
> API 키, `uploadTicket` 및 `jobTicket`을 로그, URL 쿼리 또는 업로드할 소스 ZIP에 포함하지 마세요.

관리 화면에서 API 키를 교체하면 새 키로 기존 작업의 토큰을 갱신하고, 같은 `Idempotency-Key`로 생성 응답을 다시 받고, SVG 추출을 재시도할 수 있습니다. 이전 키와 그 토큰은 즉시 만료됩니다. 새 키에 렌더링 권한이 있으면 대기 중인 작업은 계속될 수 있습니다. 이는 업그레이드 후 수행한 키 교체에 적용됩니다.

별도로 발급한 키는 같은 서비스 계정에 속해도 이러한 작업에서 `404`를 받습니다. 키가 유출되었다면 폐기하세요. 사용자는 자신의 키 사이에서 소스와 저장된 프로젝트를 공유하며, 공유 소스로 새 작업을 만들 수 있습니다. 기록 항목에 `detailAccess: "different_connection"`이 있으면 작업을 소유한 연결로 세부 정보를 여세요.

## API 엔드포인트 {#apiエンドポイント}

| 메서드 | 경로 | 용도 |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | 작업 기록 (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | 게이트웨이가 응답하는지 확인. 인증 불필요. HEAD는 본문을 반환하지 않음 |
| `GET` | `/api/v1/source-tickets` | 렌더링 API 키로 현재 ZIP 제한 조회 |
| `POST` | `/api/v1/source-tickets` | 소스 예약 또는 같은 사용자의 기존 ZIP 재사용 |
| `PUT` | `/api/v1/sources/{sourceId}/content` | 소스 ZIP 업로드 및 검증 |
| `GET` | `/api/v1/sources/downloads/list` | 일회성 렌더링용 소스를 최신순으로 나열(`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | 일회성 렌더링용 소스의 상태, 만료 시각, 파일 목록 조회 |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | 일회성 렌더링용 소스의 원본 ZIP 다운로드 |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | `path`로 지정한 파일을 원본 바이트 그대로 다운로드 |
| `POST` | `/api/v1/render-tickets` | 기존 소스에서 작업 생성, SVG 재시도 또는 기존 단일 작업 흐름 예약 |
| `POST` | `/api/v1/job-tickets/{jobId}` | 소유 작업의 `jobTicket` 재발행 |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | 완료된 작업의 출력을 하나의 ZIP으로 받기(`includeSource=true`로 소스 추가) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | 기존 단일 작업 흐름에서 ZIP 직접 업로드 |
| `GET` | `/api/v1/jobs/{jobId}` | 작업 상태 및 오류 정보 조회 |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | 대기 또는 처리 중인 작업 취소 |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | PDF, 로그, 구조화된 오류 및 SVG 조회 |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | `page-N.png` 페이지 미리 보기 조회 (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | 종료된 작업을 삭제 대상으로 전환 |
| `GET` / `POST` | `/api/v1/projects` | 저장 프로젝트 목록 조회 또는 생성 |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | 프로젝트 상세 및 버전 기록 조회, 이름 변경 또는 삭제(기록 숨김) |
| `GET` | `/api/v1/projects/{projectId}/draft` | 공유 초안의 메타데이터와 파일 목록 조회 |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | 지정한 초안 버전의 텍스트 읽기 |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | 공유 초안 열기 |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | 정확히 지정한 초안 버전에 변경 사항을 일괄 적용 |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | 지정한 버전의 PDF 미리보기 생성 또는 재사용 |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | 초안을 변경 불가능한 버전으로 저장 |

### 환경, 글꼴 및 진단 {#api-environment}

`not_checked`로 표시된 검색 결과는 확인되지 않았습니다. 패키지 검색에는 배포판 이름과 보조 파일도 포함될 수 있습니다.

| 메서드 | 경로 | 용도 |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | 렌더링 환경과 제한 조회 |
| `GET` | `/api/v1/environment/profiles` | 작성 프로필과 검증 상태 조회 |
| `POST` | `/api/v1/environment/packages/check` | 지정한 패키지의 설치 여부 확인 |
| `GET` | `/api/v1/environment/packages/search` | 패키지 이름 검색 |
| `GET` | `/api/v1/fonts` | 글꼴 목록 (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | 글꼴 의존성 확인 (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | 글꼴 팩 가져오기 (관리자 전용, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | 글꼴 팩 내보내기 (관리자 전용, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | 글꼴 저장소 확인 (관리자 전용, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | 글꼴 업로드 (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | 글꼴 상세 정보 보기 (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | 모두와 공유(관리자 전용) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | 글꼴 비활성화 (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | 글꼴 삭제 (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | 지정한 글꼴의 설치 여부 확인 |
| `GET` | `/api/v1/environment/fonts/search` | 글꼴 이름 검색 |
| `POST` | `/api/v1/environment/requirements/check` | 문서 요구 사항과 Runtime 비교 |
| `POST` | `/api/v1/environment/requirements/probe` | 작은 시험 문서를 대기열에 추가하거나 결과 읽기 |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | 종료된 작업의 보관된 소스와 설정으로 새 작업을 대기열에 추가 |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | 진단의 일부 범위 읽기 |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | 바이트 위치나 줄 번호로 로그 읽기 |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | 작업의 입력, Runtime, 결과물 식별자 읽기 |
| `POST` | `/api/v1/pdf-inspections/compare` | 두 PDF의 검사 결과 비교 |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | 지정한 PDF의 검사 결과 읽기 또는 검사 요청 |

실행 정보만 필요하면 `Prefer: render-production-v1`을, 글꼴 정보도 필요하면 `Prefer: render-production-v2`를 사용하세요. 이전 서버는 지원하지 않는 설정을 무시하고 HTTP 200을 반환할 수 있습니다. v2로 요청한 매니페스트에 `production`이 없거나 PDF 비교 결과에 `executionComparison`이 없으면 해당 요청을 v1으로 다시 보내세요.

`fontEvidence` / `fontDiff` — PDF 글꼴 이름, 포함 여부, 하위 집합 여부와 작업마다 고정한 등록 글꼴 버전을 따로 비교합니다. 새 검사는 시작하지 않습니다. 기록이 없거나 일부만 있으면 해당 항목을 건너뜁니다.

- `GET /api/v1/job-tickets/{jobId}/manifest` — 입력, 조건, 단계별 측정값을 확인합니다. `limit`로 개수를 지정하고 다음 페이지에서는 `page.nextOffset`을 `offset`에 전달하세요. (`Prefer: render-production-v5`) `render:pdf:inspect` 권한이 있으면 저장된 qpdf 메시지도 볼 수 있습니다. 구조 검사에 실패해도 PDF가 열릴 수 있습니다.
  - **PDF 구조 검사**
    - `passed` — 통과
    - `failed` — 실패
    - `requires_review` — 검토 필요
    - `not_checked` — PDF 구조를 검사할 수 없습니다. 검사 도구 8판 이전에는 읽기 오류도 검사 실패로 표시될 수 있었습니다. 보고서를 다시 요청하세요.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — qpdf 메시지는 최대 여섯 줄이며 생략 여부가 표시됩니다. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — 먼저 두 PDF의 검사를 요청하고 보고서가 모두 나올 때까지 기다리세요. 작업 ID와 PDF SHA-256으로 두 검사 결과를 지정하고 메타데이터, 본문, 페이지 이미지를 따로 비교합니다. 해시만으로는 재현을 보장할 수 없습니다. PDF와 SVG는 다를 수 있습니다.

### 버전 및 저장 공간 {#api-revisions}

| 메서드 | 경로 | 용도 |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | 준비된 소스를 변경 불가능한 버전으로 저장 |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | 특정 버전의 작업 기록 조회 |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | 저장된 버전의 파일 목록 조회 또는 `path`를 지정해 텍스트 읽기 |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | 같은 프로젝트의 저장된 두 버전에서 파일 하나를 비교. `nextOffset`으로 계속 조회 |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | 특정 버전 다시 렌더링 |
| `GET` | `/api/v1/projects/{projectId}/document-state` | 조건, 채택 상태, 선택적으로 버전 변경 기록 읽기 |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | 예상한 버전에서 조건 교체 |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | 채택한 버전 설정 또는 해제 |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [프로젝트 결과 보관 설정 보기](/ko/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — 보호되지 않은 결과 삭제 (`plan.cleanup`). 먼저 영향을 설명하고 확인을 받은 뒤 `planHash`를 넣어 다시 보내세요. 보관을 해제하면 즉시 만료될 수 있습니다. `release-all`은 별도 보관을 모두 해제합니다. 최종본은 계속 보호됩니다. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [프로젝트 최종 버전](/ko/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [프로젝트 최종 버전](/ko/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | 프로젝트의 PDF 검토 목록 조회 또는 기록 |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | 프로젝트 저장 용량, 소유자가 볼 수 있는 Source 참조, 계정 할당량 조회 |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | 저장된 버전의 명시적 보호 설정 또는 해제 |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | 선택한 저장 버전의 정리 계획 |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | 현재 계획 해시로 정리 실행. 24시간 안에 같은 선택과 해시를 다시 보내면 원래 결과를 반환 |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | 쿼리 매개변수 `planHash`로 정리 후 24시간 동안 삭제된 버전을 조회. 결과가 없거나 만료되면 `{"cleanup":null}` 반환 |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | 저장된 Source ZIP을 그대로 다운로드 |

> [!DETAILS] 저장 프로젝트 API와 유지보수 모드
>
> - **공유 초안 미리보기.** `render:create`와 `render:draft:write`가 있는 API 키로 `version`을 보냅니다. 반환된 `jobId`의 토큰을 받으면 같은 사용자가 미리보기의 상태와 결과물을 읽을 수 있습니다. 공유 미리보기 토큰에는 취소, 삭제 권한이 없습니다.
> - 목록은 `cursor`와 `pageSize`로 나눕니다. 버전 저장(`POST .../revisions`)에는 `sourceId`, `entrypoint`, `displayName`, `originalFilename`이 필요합니다. 이 작업은 같은 프로젝트에서 작성 프로필이 없고 `sourceId`, `entrypoint`, `engine`, `outputs`, `fontIds`가 일치하는 버전을 재사용합니다. 버전 렌더링(`POST .../render`)에는 16~200자의 `Idempotency-Key`가 필수이며 `outputs`을 생략하면 해당 버전의 초기 설정을 사용합니다.
> - **유지보수 제한**
>   - `reject-new-jobs`에서는 프로젝트 조회, 이름 변경, 삭제, 버전 저장 및 소스 준비가 가능하며 새 작업은 거부합니다.
>   - `read-only` — 조회는 가능합니다. 예약된 업로드를 포함한 소스 쓰기와 프로젝트 변경은 차단됩니다.
>   - `lockdown` (`503 LOCKDOWN`) — 새 요청, 조회, 다운로드를 차단하고 전송을 중단합니다. 실행 중인 렌더링은 대기열로 돌아가 관리자가 중지를 해제할 때까지 기다립니다. 잠시만 중지해도 미리보기 생성, PDF 검사, 문서 테스트가 대기열로 돌아갑니다.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — 초안 파일 목록을 페이지별로 보려면 `pageSize`(1~50)를 지정하세요. `nextCursor`가 `null`이 될 때까지 `nextCursor`를 `cursor`에 넣으세요. `DRAFT_VERSION_CONFLICT`가 발생하면 이전 페이지를 버리고 `cursor` 없이 처음부터 다시 읽으세요.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — 일회성 렌더링을 포함한 계정 작업을 상태별로 볼 수 있습니다. 초안 미리보기는 제외됩니다. 다음 페이지 — `status=failed&cursor=<nextCursor>`.

결과물이 자동으로 삭제돼도 기록 보관 기간까지 작업이 목록에 남습니다. `status`와 `detailAccess`가 모두 `expired`이면 세부 정보를 열 수 없습니다.

**`POST /api/v1/projects`** `Idempotency-Key` 헤더는 선택 사항입니다. 24시간 이내에 같은 이름과 키로 다시 요청하면 기존 프로젝트 ID를 받습니다. `displayName`을 변경하면 `409 IDEMPOTENCY_CONFLICT`가 반환됩니다. 프로젝트가 삭제된 경우 `410 IDEMPOTENT_RESOURCE_GONE`이 반환됩니다.

## 일회성 렌더링용 소스 다운로드 {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — 파일 경로 일부, 프로젝트 이름 또는 ID, 생성일(UTC)을 조합해 검색할 수 있습니다. 빈 페이지라도 `nextCursor`가 있으면 같은 조건으로 계속 조회하세요. `nextCursor` → `cursor`.

`date` 대신 두 UTC 시각을 지정할 수 있습니다. 시작 시각 `createdFrom`은 포함하고 종료 시각 `createdBefore`는 제외합니다.

`skippedFileNameCount` — 파일 이름으로 검색할 때 파일 목록이 없어 건너뛴 입력 수가 페이지마다 표시됩니다.

`retentionReason=project` — 프로젝트에서 사용하는 동안 보관합니다. `retentionReason=job` — 작업에서 사용하는 동안 보관합니다.

`retention.state=none`, `retention.reasons=["revision"]` — 프로젝트에서 사용하는 동안 보관합니다. `retention.reasons=["job"]` — 작업에서 사용하는 동안 보관합니다.

`render:read:own` 권한이 있는 렌더링 API 키와 소스 ID를 사용하세요. ID는 소스 예약, 작업 상태 또는 직접 연결한 Remote MCP의 `create_source` 결과(`source.id`)에서 얻을 수 있습니다. 본인 소유의 준비된 일회성 렌더링용 소스는 보관되는 동안 작업 없이도, 또는 작업이 실패한 후에도 다운로드할 수 있습니다. 다운로드 자격은 소스 생성 시 기록됩니다. 프로젝트를 편집하거나 저장하면서 생성된 소스는 프로젝트 API를 사용하세요.

`create_source`는 다운로드 가능한 일치 소스를 우선 재사용합니다. 출처가 불분명한 이전 소스만 일치하면 저장 용량 한도가 허용하는 경우 다운로드 가능한 사본을 저장합니다. 사본을 저장하면 소유자의 할당량이 초과되는 경우 이전 소스를 반환하고 선택 필드 `source.downloadUnavailableReason`에 `"legacy_origin"`을 설정합니다. 이 ID는 렌더링에 계속 사용할 수 있지만 두 다운로드 경로 모두 `404 SOURCE_NOT_FOUND`를 반환합니다.

파일 하나를 받으려면 ZIP 안의 전체 상대 경로를 대소문자와 표기를 그대로 유지하여 URL 인코딩한 뒤 `path` 쿼리 값으로 전달하세요. 두 경로 모두 첨부 파일과 함께 SHA-256 `Content-Digest`, 따옴표로 감싼 16진수 SHA-256 `ETag`, 바이트 단위의 `X-Source-Download-Size`를 반환합니다. ZIP은 다시 업로드할 수 있습니다.

소스를 찾을 수 없거나 접근할 수 없거나 파일이 없으면 `404`를 반환합니다. `409 SOURCE_NOT_READY`는 업로드가 끝나지 않았다는 뜻입니다. `410`은 `SOURCE_EXPIRED`, `SOURCE_DELETED`, `SOURCE_ARCHIVE_UNAVAILABLE`(압축 파일이 없거나 무결성 검증 실패)을 구분합니다. `429 SOURCE_DOWNLOAD_LIMIT`는 소유자 또는 서비스의 동시 다운로드 한도에 도달했다는 뜻입니다. 전송이 하나 끝나면 다시 시도하세요.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`는 완료된 작업의 출력과 원본 소스(`source.zip`)를 하나의 ZIP으로 반환합니다. 작업을 소유하고 `render:read:own` 권한이 있는 렌더링 API 키가 필요하며 `jobTicket`은 필요하지 않습니다. `includeSource`를 생략하면 출력만 포함됩니다. 보관 중인 출력이 대상이며 미리보기와 로그는 PDF보다 먼저 만료될 수 있습니다. 전송을 시작하기 전에 모든 파일을 확인하고, 하나라도 받을 수 없으면 요청 전체가 실패합니다. 실행 중인 작업은 `409 JOB_NOT_FINISHED`, 출력을 받을 수 없으면 `410 ARTIFACT_NOT_AVAILABLE`을 반환합니다. 연결이 도중에 끊긴 ZIP은 불완전하므로 버리고 다시 시도하세요.

`manifest.json`에 작업, 엔진, 시간, 생성 정보, 파일 크기, SHA-256, 파일이 빠진 이유를 기록합니다. `source.zip`은 원본 그대로입니다.

저장된 프로젝트의 ZIP에는 작업에 사용한 리비전의 `source.zip` 이 들어 있습니다. 이 리비전을 받으려면 `render:project:read` 권한도 필요합니다. 초안은 `omitted` 에 `unsaved_draft` 와 받는 방법이 표시됩니다. 같은 버전이 남아 있으면 리비전으로 저장한 후 다운로드하세요.

## 작업 만들기 {#ジョブ作成}

### 방법 1. 재사용할 소스를 먼저 준비하고 작업 생성(권장) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. 소스를 예약합니다.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**같은 작업에 아직 유효한 동일한 `Idempotency-Key`로 `POST` 요청을 다시 보낼 때**

크기 또는 SHA-256 변경 → `409 IDEMPOTENCY_CONFLICT`. 요청 내용이 같으면 Source 상태에 따라 응답이 달라집니다.

- 예약이 유효하고 nonce 사용 가능 → `200` (`uploadRequired: true`, `uploadTicket`)
- 업로드 진행 중 → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — 저장된 ZIP이 있고 크기가 기록과 일치 → `200` (`uploadRequired: false`)
- `ready` — 저장된 ZIP이 없거나 크기가 기록과 다름 → `409 SOURCE_NOT_READY`. 새 키로 다시 예약하세요.

2. `uploadRequired: true`일 때만 ZIP을 업로드합니다. 예약한 크기 및 SHA-256과 정확히 일치해야 합니다. `PUT` 요청이 성공하면 HTTP `204`를 반환합니다.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. 준비된 `sourceId`에서 작업을 생성합니다. `entrypoint`의 기본값은 `main.tex`, `outputs`의 기본값은 `["pdf"]`이며 `["svg"]`만 단독으로 요청할 수 없습니다. 여유 공간이 설정된 하한보다 적으면 새 작업 요청은 `503 STORAGE_PRESSURE`를 반환합니다. 저장된 버전의 렌더링, 새 초안 미리보기, SVG만 재시도하는 경우도 마찬가지입니다. 기존 단일 작업 흐름의 예약은 업로드할 때 여유 공간을 확인합니다. 관리자가 자동 접수 제한을 켠 경우, 자원 부족이 오래 계속되는 동안 새 작업 요청은 `503 RESOURCE_SHORTAGE`를 반환합니다. 접수된 작업과 같은 `Idempotency-Key`로 반복한 요청에는 영향이 없습니다.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

ZIP이 이미 업로드되어 있으므로 응답에 `uploadTicket`이나 `uploadUrl`이 포함되지 않습니다.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### 방법 2. 단일 작업용 기존 흐름으로 예약 후 업로드 {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

반환된 `uploadUrl`(`/api/v1/jobs/{jobId}/source`)에 `uploadTicket`을 사용해 ZIP을 `PUT`로 보냅니다. 성공 시 HTTP `204`를 반환합니다.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] 소스 보관 기한과 Idempotency-Key
>
> - **고립 소스와 참조 보호.** 원래 만료 시각(기본 1시간, `source_orphan_retention_minutes`로 5분~24시간 설정 가능)과 렌더링으로 정해진 보관 기한 중 더 늦은 시각을 적용합니다. 일회성 작업을 접수할 때 소스 보관 기간(기본 7일)을 기록합니다. 이후 같은 소스를 사용하는 일회성 작업이 보관 기한을 연장할 수 있습니다. 저장된 프로젝트 버전, 초안 입력, 소스 보관 정책이 기록되지 않은 이전 작업이 참조하면 기한이 지나도 소스를 다시 사용할 수 있습니다. 마지막 참조가 사라질 때 이미 기한이 지났다면 소스를 사용할 수 없으며 정리 대상이 됩니다. 참조를 만들어도 업로드 중이거나 삭제 중인 소스가 준비 상태로 돌아가지는 않습니다.
> - **`expiresAt`의 의미.** `uploadRequired`가 `true`이면 소스 티켓은 업로드 예약 만료 시각(10분)을 반환합니다. 소스가 준비되면 위에서 설명한 유효 기한을 반환합니다. [웹 소스 페이지](/ko/docs/web/#source-downloads)의 다운로드 메타데이터에도 같은 기한이 적용됩니다. 참조가 있어 소스를 계속 재사용할 수 있거나 다운로드할 수 없으면 다운로드 메타데이터의 `expiresAt`은 `null`입니다. MCP의 `sourceRef`는 최대 15분간 유효하며 소스의 보관 기간을 연장하지 않습니다.
> - 소스의 다운로드 가능 여부는 생성 방식에 따라 결정됩니다. 일회성으로 생성된 사실이 확인된 이전 소스도 다운로드할 수 있습니다. 생성 경로를 알 수 없는 이전 소스도 렌더링에는 사용할 수 있습니다. 프로젝트 버전의 입력은 프로젝트 다운로드 API에서 가져옵니다.
> - **`Idempotency-Key`의 처리.** 같은 ZIP을 재사용할 때 키는 접수 후 24시간 기록되며 재전송해도 늘어나지 않습니다. 유효 기간에 다른 내용으로 같은 키를 사용하면 `409`, 원본 소스가 만료됐으면 `410`, 삭제됐으면 `404`, 업로드 중이면 `409`를 반환합니다. 24시간 후에는 정기 정리를 기다리지 않고 키를 재사용할 수 있지만 원본 소스는 복원되지 않습니다.

### PDF 조기 제공과 SVG 재시도 {#pdfの先行公開とsvgの再試行}

웹과 CLI 사용 절차는 [PDF, PNG, SVG 받기](/ko/docs/outputs/)를 참고하세요.

- **PDF 먼저 받기 및 `stages`.** PDF와 SVG를 요청한 작업은 SVG 완료 전 검증된 PDF와 미리 보기를 받을 수 있습니다. 전체 `status`는 요청한 모든 출력의 결과이며 `stages.pdf`(`sha256` 포함)와 `stages.svg`(`attempt` 포함)에 단계별 상태, 완료 시각, 오류가 담깁니다. 이전 작업의 정보를 추정하여 추가하지 않습니다.
- **SVG만 재시도.** `POST /api/v1/render-tickets`에 API 키로 인증하여(`jobTicket` 인증 불가) `{"retrySvgJobId":"job_..."}`와 `Idempotency-Key`를 보냅니다. 원래 `jobTicket`이 반환되며 PDF를 재컴파일하거나 보관 기한을 늘리지 않고 SVG만 다시 추출합니다. 원본 소스, PDF, 런타임이 일치하면 최초 시도를 포함해 최대 8회입니다. SVG 전용 진단은 `svg/compile.log`, `svg/errors.json`, `svg/dependencies.json`에 있습니다.

> [!DETAILS] svg/manifest.json 좌표 및 스키마(schemaVersion 2)
>
> 추출된 SVG는 `svg/objects/math-NNNNNN.svg` 또는 `tikz-NNNNNN.svg`로 저장하며 응답은 `Content-Type: image/svg+xml`와 `Content-Disposition: attachment`을 사용합니다. 개수가 일치하지 않거나 외부 참조, 스크립트, 이벤트 속성 등 능동 콘텐츠가 있으면 작업 전체가 실패합니다. 대응 정보는 `svg/manifest.json`에 있습니다. 신규 출력은 항상 `schemaVersion: 2`이며 기존 `1` 읽기도 지원합니다. 추출할 항목이 없으면 `objects` 값은 빈 배열입니다.
>
> - **좌표계(`coordinateSystem`).** `id`와 `page`는 1부터 시작합니다. 단위는 PDF 포인트(1/72인치)이며 원점은 페이지 왼쪽 위, x축은 오른쪽, y축은 아래쪽입니다.
> - **위치를 확인한 경우(`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **위치를 확정할 수 없는 경우(`placementStatus: "unknown"`).** 같은 줄의 여러 수식을 SyncTeX로 구별할 수 없는 경우 등에는 위치를 추측하지 않고 `page`, `x`, `y`를 생략합니다. 이때 `width`와 `height`는 추출한 SVG 자체의 크기입니다. PDF에 겹쳐 표시하기 전에 항상 `schemaVersion`과 `placementStatus`를 확인하세요.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## ZIP 업로드 {#zipアップロード}

기존 단일 작업 흐름에서 예약한 작업에 ZIP을 보내는 엔드포인트입니다. 소스를 먼저 준비하는 흐름에서는 `PUT /api/v1/sources/{sourceId}/content`를 사용합니다.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## 작업 상태 {#ジョブ状態}

| 상태 | 의미 | 클라이언트 처리 |
| --- | --- | --- |
| `reserved` / `uploading` | 예약됨 또는 업로드 중 | 기한 내 ZIP 전송 |
| `queued` / `validating` / `running` | 대기, 검증, 변환 중 | 간격을 두고 상태 조회 |
| `succeeded` | 성공 | PDF 및 필요한 결과 파일 받기 |
| `failed` / `timeout` / `rejected` | 실패, 시간 초과 또는 거부 | 오류 정보 확인 |
| `canceled` | 취소됨 | 필요하면 새 작업 생성 |
| `deleting` / `deleted` / `expired` | 삭제 중, 삭제됨 또는 만료됨 | 필요하면 새로 생성 |

### 결과 보관 기한과 전송 중 보호 {#render-retention}

`retention.deadline`, `retention.reasons` — 입력 또는 결과의 보관 기한과 이유입니다. 링크 만료는 별도입니다. `none` = 기한 없음, `unknown` = 알 수 없음.

일회성 작업의 결과물이 자동 삭제된 후에도 Source와 작업 기록이 남아 있으면 다시 실행할 수 있습니다.

새 작업의 결과물은 PDF 공개 시각부터 단발 렌더링은 기본 7일, 프로젝트 버전 렌더링은 기본 30일간 유지됩니다. PDF 공개 기록이 없으면 작업 완료 시각 또는 마지막 업데이트 시각을 기준으로 합니다. 기한이 지나면 정리 전이라 파일이 남아 있어도 새로 받을 수 없습니다. 웹, API, 렌더러, Remote MCP 모두에 적용됩니다. 기한 안에 시작한 다운로드, ZIP 조회, MCP 읽기는 전송 중에만 삭제 방지 예약을 자동 갱신하고 완료, 연결 해제 시 해제합니다. 비정상 종료 시 마지막 갱신 후 5분에 만료됩니다. 예약 갱신에 실패하면 전송을 중단하며 만료된 결과를 되살리지 않습니다.

새 작업은 접수 시 보관 설정을 기록합니다. 설정 변경은 새 작업에 적용됩니다. [프로젝트 최종 버전](/ko/docs/projects/#project-final-version)으로 지정하면 선택한 PDF와 게시된 SVG가 기한 없이 보관됩니다. [관리자 보관 설정](/ko/docs/server-setup/#render-retention-controls)을 참조하세요. 최종본을 변경해도 별도 보관은 유지됩니다. 작업이나 프로젝트를 삭제하거나 SVG를 다시 시도하려면 두 보호를 모두 해제하세요.

## 공통 오류 {#共通エラー}

오류를 신고할 때 응답 헤더 `X-Request-Id`의 값을 함께 알려 주세요. 표준 JSON 오류에서는 `error.requestId`에도 같은 값이 들어 있습니다. MCP와 OAuth에서는 응답 헤더를 확인하세요.

HTTP API는 요청의 성공 여부와 관계없이 이 헤더를 반환합니다. ID에는 ASCII 문자(영문자, 숫자, `_`, `-`, `=`)를 1~128자까지 사용할 수 있습니다. ID가 없거나 유효하지 않거나 알려진 인증 정보 형식과 일치하면 UUID를 생성합니다. 이 헤더는 로그에 기록되므로 인증 정보나 문서 내용을 절대 넣지 마세요. 공개 MCP 게이트웨이는 항상 새 UUID를 할당하고 인증된 HTTPS 호출 시 Renderer에 전달합니다.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP 상태 | 의미 | 재시도 기준 |
| --- | --- | --- |
| `400` | 잘못된 입력값, 헤더 또는 ZIP 내용 | 입력 수정 후 실행 |
| `401` / `403` | 토큰이 잘못됐거나 만료됨, 또는 범위 부족 | 자격 증명과 권한 확인 |
| `404` / `410` | 작업이나 결과 없음(다른 키가 소유한 경우 포함), 또는 원본 데이터 만료 | 필요하면 새 작업 생성 |
| `408` | `UPLOAD_TIMEOUT` | 업로드 재시도 |
| `409` | 작업 상태 불일치 또는 `Idempotency-Key` 충돌 | 현재 상태를 확인한 뒤 결정 |
| `429` / `503` | 속도 제한, 용량 부족, 큐 포화 또는 유지보수 | 잠시 뒤 재시도 |

## curl 예제 {#curlの例}

다음 Linux Bash 예제는 `source.zip`가 있는 폴더에서 예약, 업로드, 2초 간격 상태 확인(최대 60회), PDF 저장까지 수행합니다. `curl`, `jq`, `sha256sum`, `uuidgen`가 필요합니다. 자체 호스팅이면 `base`를 변경하세요.

> [!DETAILS] ZIP을 업로드하고 PDF 내려받기
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

60번 확인한 뒤에도 대기 중이면 표시된 `jobId`로 나중에 같은 작업을 조회합니다. `jobTicket`이 만료됐다면 원래 API 키로 `POST /api/v1/job-tickets/{jobId}`를 호출해 새로 받습니다. 아래 언어별 예제는 작업 예약과 ZIP 업로드까지 보여 줍니다.

## PowerShell {#powershell}

> [!DETAILS] PowerShell 예제
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] JavaScript / TypeScript 예제
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Python 예제
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## 추가 글꼴 {#追加フォント}

처음에는 본인만 사용할 수 있습니다. 관리자만 자신의 글꼴을 공유할 수 있습니다. 다른 사용자가 TeX로 원본을 읽을 수 있으므로 재배포가 허용된 글꼴만 공유하세요.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

32 MiB 이하의 TTF, OTF, TTC 또는 OTC 파일을 `application/octet-stream` 형식으로 `POST /api/v1/fonts`에 보냅니다. `licenseText`의 한도는 64 KiB입니다. 서버는 원래 `.otc` 이름을 기록하고 파일을 `.ttc`로 저장합니다. 이름이 겹치면 전체 가져오기를 중단합니다. 모든 형식에서 저장할 파일 이름은 대소문자를 구분하지 않습니다.

파일 이름은 확장자를 포함해 ASCII로 최대 128바이트입니다.
UTF-8 JSON 한 줄, LF, 글꼴 바이트 순서로 보내세요. Content-Length에 전체 바이트 수를 적으세요.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Source 렌더링과 버전 저장 시 `fontIds`를 지정하세요. 편집과 초안 미리보기는 저장된 선택을 따릅니다. MCP로 글꼴을 업로드할 수 없습니다. 추가 글꼴에는 LuaLaTeX 또는 XeLaTeX가 필요합니다. 글꼴을 최대 16개까지 선택하세요 (64 MiB). `"fontIds": ["font_…"]`

초안 저장을 다시 시도할 때 `fontIds` 순서는 상관없습니다. 필드를 생략하면 글꼴을 이어받고 `[]`를 보내면 선택을 해제합니다.

같은 글꼴 모음의 Regular와 Bold를 별도 파일로 쓸 수 있습니다. 파일 이름과 스타일 이름이 달라야 하며 굵기, 기울기 또는 너비도 달라야 합니다. 가변 글꼴은 같은 글꼴 모음에서 단독으로 선택하세요.

글꼴을 확인하려면 `POST /api/v1/fonts/check`에 `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` 또는 `{"projectId":"project_…","revisionId":"revision_…"}`를 보냅니다. 응답에는 `items`, `candidates`, `unavailable`, `truncated`가 포함됩니다.

`"diagnosis":{"characters":"A字"}`를 추가하면 `diagnosis.items`에 같은 순서로 로컬 진단 결과가 표시됩니다. 예시 문자열은 UTF-16 코드 단위 32개까지 가능합니다. `not_checked`는 미확인을 뜻합니다. 글꼴을 다운로드하거나 선택하지 않습니다.

`GET /api/v1/job-tickets/{jobId}/diagnostics`에 `Prefer: diagnostics-fonts`를 추가하면 `diagnostics.missingFonts`을 받을 수 있습니다.

관리자는 `/fonts/export`에 `{"fontIds":["font_…"]}`을 보내고 받은 `application/octet-stream` 파일을 `/fonts/import` (≤ 글꼴 16개, 32 MiB)에 보낼 수 있습니다. 만료된 업로드를 정리하려면 `/fonts/diagnose`에 `{}`을 보내고 반환된 `plan`을 `{"repair":"…"}`에 사용합니다.

저장할 때 상속한 글꼴도 선택한 엔진과 호환되는지 확인합니다. 프로세스당 한 번에 팩 두 개까지 내보낼 수 있습니다. `503 FONT_EXPORT_BUSY` 응답을 받으면 `Retry-After`에 표시된 초만큼 기다린 뒤 다시 시도하세요.

서버 사용, 임베딩, 공유가 허용되는지 확인하세요. 압축하지 않고 한 파일씩 올리세요.

가변 글꼴에는 LuaLaTeX를 사용하세요. 컬러 글꼴은 지원하지 않습니다. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

`faces[]`의 `version`은 파일에 기록된 버전이며 알 수 없으면 빈 문자열입니다. `licenseName`과 `licenseText`는 읽을 수 있는 경우에만 반환됩니다. `fsType`이 0이 아니어도 등록할 수 있습니다. 변환 중 글꼴 포함이 거부되면 진단에 `font-embedding-restricted`가 표시될 수 있습니다.
