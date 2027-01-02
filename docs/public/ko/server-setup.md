---
slug: server-setup
category: 자체 호스팅
title: 서버 설정 마법사
description: 준비된 서버에서 브라우저나 터미널로 인증, HTTPS 및 실행 제한을 설정합니다.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "575c43010859"
translatedFrom: "8f4209d9a7de"
---

## 설정 방식 선택 {#どの手順を使うか}

새 서버는 [서버 준비](/ko/docs/self-hosting/#準備するもの)를 마친 뒤 **브라우저**에서 마법사를 여세요. 기존 서버에서도 같은 마법사로 로그인 방식 및 실행 제한을 바꿀 수 있습니다.

- 서버에서 `sudo /usr/bin/n624-latex server setup --plan`을 실행해 필요한 패키지와 여유 공간을 확인합니다. 부족한 항목을 준비한 뒤 다시 실행하세요.
- 처음 설치는 5단계입니다. 설치 후에는 개요에서 상태를 확인하고 설정을 한 그룹씩 적용하세요. `--ingress`로 네트워크 및 HTTPS를 바로 열 수 있습니다. 자동 확인은 세션을 연장하지 않습니다. 10분 동안 조작하지 않거나 시작 후 30분이 지나면 닫힙니다.
- 최소 구성 호스트에서 Docker가 커널 모듈 누락을 보고하면 안내를 따라 준비하고 다시 실행합니다. 예를 들어 `nf_tables`가 필요하다고 나오면 관리자가 `sudo modprobe nf_tables`를 실행합니다.

## 브라우저에서 열기 {#ブラウザで開く}

root가 아닌 배포용 계정으로 서버에 SSH 연결한 뒤 다음 명령을 실행합니다. **설정이 끝날 때까지 터미널을 열어 두세요.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. 처음 구축할 때는 준비할 항목을 확인하고 진행하려면 `PREPARE`를 입력합니다. 서명된 릴리스 다운로드, 서비스 준비, 첫 TeX 실행 환경 구축 및 검증이 끝날 때까지 기다립니다.
2. 터미널에 표시된 일회용 URL을 확인합니다. 유효 시간은 **5분**입니다.
3. 서버의 브라우저에서 열거나 로컬 PC로 같은 포트를 **SSH 포트 포워딩**한 뒤 엽니다. 표시된 포트가 `41234`라면 로컬 PC의 다른 터미널에서 다음 명령을 실행하고 마법사가 표시한 URL을 브라우저에서 엽니다.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> 설정 URL을 공유하거나 설정 포트를 인터넷이나 리버스 프록시에 노출하지 마세요.

## 미리 보기 및 설정 적용 {#プレビューから適用まで}

1. **공개 방식과 로그인 방식을 선택합니다.** 새 설치에서는 HTTPS와 첫 소유자를 설정합니다. 암호와 OIDC 클라이언트 시크릿은 입력을 숨기는 전용 필드에 입력하세요.
2. **미리 보기를 확인합니다.** 공개 URL과 로그인 방식을 검토합니다. 로그인 방식을 바꿀 때는 기존 방식으로 로그인할 수 있는 동안 전환 후 사용할 소유자 정보를 준비합니다.
3. **설정을 적용합니다.** 서비스 시작 또는 재시작이 끝날 때까지 기다립니다.
4. **로그인하고 PDF를 만듭니다.** 다른 브라우저 창에서 [설치 완료 확인](/ko/docs/self-hosting/#導入完了の確認)을 진행합니다.

새 서버에 암호와 OIDC를 함께 설정할 때는 우선 암호로 소유자를 등록하고 그 소유자에게 OIDC `issuer`와 `subject`를 등록합니다. 실행 제한의 메모리 시작 조건은 작업 시작 전 필요한 여유 RAM이며 실행 중 메모리 상한은 컨테이너가 사용할 수 있는 RAM입니다.

기본적으로 Access는 켜져 있고 OIDC는 꺼져 있습니다. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). 승인 시 검증된 신원만 연결됩니다. 신청은 동일 출처에서만 가능하며 세션이 생성되지 않습니다.

감사 로그를 기록하지 못했다는 경고가 표시되면 작업 결과를 확인하세요. 기록에 실패해도 이미 적용된 변경 사항은 취소되지 않습니다.

기존 독립 실행형 서버의 브라우저 개요나 터미널 메뉴에서 **설치 마법사가 관리하는 HTTPS 설정 업데이트** 항목을 엽니다. 관리 주체가 확인된 전용 Nginx 설정은 업데이트를 끄거나 다시 켤 수 있습니다. 관리 기록이 없는 이전 파일은 정확히 일치해야 하며 관리자가 한 번 확인해야 합니다. 직접 관리하는 파일은 승인하지 마세요. 향후 업데이트 정책만 저장합니다. 실행 중인 Nginx 설정은 그대로 유지됩니다.

[Admin Web](/admin/system/) — **HTTPS 설정 관리**

`n624-latex admin system status --json` 명령은 HTTPS 관리 상태를 표시합니다. 업데이트 도우미가 현재 상태를 확인할 수 없으면 `unavailable`이 표시됩니다. `managed` 상태만으로는 자동 업데이트 가능 여부를 알 수 없습니다. 직접 운영하는 프록시는 계속 별도로 관리하세요.

- 서버에서 정책 확인 — `sudo n624-latex server config ingress-policy status --format text`
- 설정 중단 후 확인 — `sudo n624-latex server config status`
- 설정 복구가 필요한 경우에만 실행 — `sudo n624-latex server config recover`

다시 불러오기가 끝나지 않았거나 기록이 충돌하면 작업을 멈추고 서버에서 검토할 수 있도록 기록을 보존하세요.

## 중단된 변경 확인 {#中断した変更を確認する}

- 적용 시작 후 브라우저 등의 연결이 끊기면 먼저 같은 작업의 결과를 확인합니다.
- 마법사 프로세스가 종료됐다면 같은 대상을 지정해 다시 시작하고 웹에서 **Recover** 또는 터미널에서 `RECOVER`를 선택합니다. 이미 등록된 소유자가 있다면 기존 등록을 사용하여 확인 단계까지 재개합니다. 설정 복구가 DB를 이전 백업으로 되돌리지는 않습니다.
- 복구 파일에는 TLS나 OIDC 비밀 설정이 들어 있을 수 있습니다. 수동으로 편집하지 말고 문의할 때는 화면의 오류 코드와 발생 단계만 전달하세요.

## 터미널에서 열기 {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

카테고리를 열고 변경할 항목을 선택합니다. Enter를 누르면 현재 값이 유지됩니다. 메뉴로 돌아가 변경 사항을 확인합니다. 자동 LAN HTTPS는 네트워크 및 HTTPS 카테고리에서 설정합니다.

첫 설정 시 필수 조건과 여유 공간을 표시합니다. 에이전트를 등록하거나 건너뛸 수 있습니다. 설치된 서버에서는 준비 상태와 업데이트 후 복구 상태를 확인하고 에이전트를 관리하거나 로컬 복구를 선택하세요. `APPLY` 입력 전에 대상을 확인하세요. 모든 외부 키를 폐기하면 렌더링 키도 비활성화됩니다. `n624-latex admin`에서 `tex` → `history`를 선택해 사유와 결과를 확인하세요.

터미널에서 `config apply`, HTTPS 릴레이 전환, 티켓 키 교체 및 제거 시 `--approval`을 생략할 수 있습니다. 내용을 확인하고 `y`를 입력하면 적용됩니다. `restore apply`에는 백업 이름을 정확히 입력하세요.

복원이 중단되면 목록을 불러올 수 없어도 복원 메뉴에서 `RECOVER`를 선택하고 `RECOVER`를 입력해 확인하세요.

### 비대화형 설정 {#non-interactive-server-settings}

이 명령으로 초기 사용자 지정 HTTPS 또는 Cloudflare를 설정하고 인증, 공개 범위, 실행 한도와 유휴 정책을 변경할 수 있습니다. 스키마를 확인한 뒤 미리보기에서 변경 사항과 영향을 검토하세요. 반환된 ID를 `approval`에 저장하고 같은 변경을 적용합니다.

[초기 설정](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress)(`--scope initial`)에서는 `--reason`을 생략하세요. 다음 예시는 기존 서버의 대기열 한도를 변경합니다.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

기본 출력은 JSON입니다. 표로 보려면 `--format text`를 사용하세요. 종료 코드는 성공 0, 잘못된 입력 또는 승인 2, 인증 또는 권한 문제 3, 작업 실패 4, 복구 필요 5입니다. 중단된 경우 `server config status`를 확인하고 필요하면 `server config recover`를 실행하세요. 인증 방식을 바꾸기 전에 `server auth prepare-owner`로 소유자를 준비합니다. 비밀 값은 표준 입력 또는 비공개 파일로 전달하세요. [초기 설치, 비공개 입력 및 JSON 명세](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### 터미널에서 로그인 설정 복구 {#interactive-auth-recovery}

`server auth oidc status` 로 OIDC 상태를 확인하세요. 터미널에서 `server auth oidc confirm --owner-id ID` 을 실행하고 소유자가 새로 로그인한 후 승인하세요. `server auth oidc discard` 는 이전 보안 비밀의 로컬 복사본을 삭제합니다. 보안 비밀이 유출되면 즉시 공급자에서 폐기하고 로컬에 보관된 복사본을 삭제하세요.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

기록되지 않는 비공개 root 터미널을 사용하세요. OIDC를 사용하기 전에 에지에서 본문, 쿼리, 헤더, 응답 기록을 끄세요. 이전 로그인 정책으로 돌아가려면 `POLICY`, 확인된 이전 OIDC 보안 비밀로 돌아가려면 `RETAINED`를 입력하세요. 입력은 표시되지 않습니다. 승인 전에는 `Ctrl+C`로 취소할 수 있습니다.

**OIDC**  비공개 창에서 신뢰할 수 있는 공개 사이트의 `/login/recovery/` 를 여세요. HTTPS 호스트와 포트를 확인한 후 일회용 코드를 입력하세요. 로그인 전에 공급자 주소를 확인하세요.

### 실행 중인 서버의 대기열 상한 변경 {#稼働中のキュー上限を変更する}

`system config`는 각 설정의 실제 값, 출처, 호스트 기본값, 단위, 허용 범위를 표시합니다. 예를 들어 대기 중인 작업과 실행 중인 작업을 포함해 끝나지 않은 모든 작업을 50개로 제한하려면 다음 명령을 실행하세요.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

다음 명령은 변경한 값을 해제하고 호스트 기본값으로 되돌립니다.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[설정](/admin/settings/) → **최대 대기열 길이** → **편집**. 변경을 해제하려면 **호스트 기본값으로 되돌리기**을 선택하고 이유를 입력한 뒤 확인하세요. 값을 설정하거나 해제하려면 Admin API 쓰기 권한이 필요합니다. 상한은 소유자만 높일 수 있습니다.

관리 화면의 사용자 메뉴에서 **사용량 및 한도**를 열면 저장 공간과 미완료 작업의 사용량, 한도, 설정 출처를 확인할 수 있습니다. 초기화로 한도가 높아지는 경우를 포함해 소유자만 한도를 높일 수 있습니다. 한도를 낮춰도 파일과 접수된 작업은 유지됩니다. 사용자는 저장 공간 화면이나 `n624-latex projects storage <project-id>`에서 한도를 확인할 수 있습니다.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### 렌더링 시작 조건 {#start-conditions}

Worker는 시작하기 전에 여유 RAM, 메모리 압박, 디스크 I/O 압박, 저장소 여유 공간을 확인합니다. 하나라도 조건을 충족하지 못하면 새 작업은 대기열에 남고, 모든 조건을 충족하면 자동으로 시작됩니다. 실행 중인 작업은 계속됩니다. 이 확인은 메모리를 예약하지 않으며 실행 중인 렌더링의 메모리 한도도 바꾸지 않습니다.

압박(Linux PSI)은 최근 10초 가운데 활성 작업이 모두 메모리나 디스크 I/O를 기다리며 멈춰 있던 시간의 비율입니다. 기본 한도는 메모리 10%, 디스크 I/O 50%입니다. 0보다 크고 100 이하인 비율을 입력하거나, 해당 확인을 생략하려면 `off`를 입력합니다. 여유 RAM 확인은 그대로 적용됩니다.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

메모리 압박의 키는 `renderer_memory_psi_limit_percent`입니다. 한도를 높이거나 `off`로 설정하면 호스트의 메모리가 부족하거나 저장소가 과부하인 동안에도 작업이 시작될 수 있습니다. 이때 렌더링으로 다른 서비스가 느려지거나 메모리가 부족해질 수 있습니다. 한도를 높이거나 확인을 끄려면 Owner 권한이 필요합니다. PSI를 지원하지 않는 호스트에서는 이 확인을 생략합니다.

예약 백업, 예약 TeX 업데이트, 이미지 자동 정리, 만료된 파일의 추가 정리도 시작하기 전에 이 부하를 확인합니다. 백업과 이미지 작업이 동시에 시작되는 것도 피합니다. 예약 백업은 최대 30분, TeX 업데이트와 이미지 정리는 최대 24시간 기다립니다. 그 뒤에는 부하가 높아도 시작합니다. 다만 저장 공간이 여전히 부족하면 TeX 업데이트는 시작하지 않고 오류를 표시합니다. 파일의 추가 정리는 항상 실행되는 매시간 정리에 맡깁니다. 보안 업데이트, 복구, 애플리케이션 업데이트, 직접 시작한 작업은 기다리지 않습니다. 대기 중인 작업과 이유는 [시스템 페이지](/admin/system/)에서 확인할 수 있습니다.

### 가동 상태와 메트릭 {#operating-states}

관리 웹 시스템 페이지의 **가동 상태** 패널과 `n624-latex admin system status --json`의 `health`에서 서비스, Worker, Docker, 새 작업 접수, 렌더링 시작을 각각 확인할 수 있습니다.

- 대기 중은 정상적인 정지 상태입니다. 다음 요청이나 작업이 들어오면 서비스가 시작됩니다.
- 호스트 자원이 부족한 동안 렌더링은 대기하고, 자원이 회복되면 자동으로 시작됩니다. 장애가 아니므로 서비스를 다시 시작할 필요가 없습니다.
- **확인되지 않음**은 현재 정보가 없다는 뜻입니다. Docker는 Worker가 사용할 때만 확인합니다.

모니터링 시스템을 위해 Prometheus 메트릭도 제공할 수 있습니다. 기본값은 꺼짐입니다. 켜더라도 이 호스트의 관리자만 로컬 소켓으로 읽을 수 있습니다. 웹사이트나 API에서는 제공하지 않습니다. 서버는 기록을 저장하지 않으며 외부로 아무것도 보내지 않습니다. 설정을 적용하면 Worker가 다시 시작됩니다.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

각 값의 의미, Prometheus node exporter 연결 예시, 제한은 [가동 상태와 메트릭(영어)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md)을 참조하세요.

### Image Manager로 빌드 {#runtime-builder}

기본값은 꺼짐입니다. 켜기 전에 빌더를 준비하세요. 현재 Runtime은 그대로 사용됩니다. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### 미리보기를 위해 이전 렌더링 이미지 보관 {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — 끄면 저장 공간을 절약할 수 있습니다. 원래 이미지가 없으면 현재 이미지로 새 미리보기를 만들기 때문에 모양이 달라질 수 있습니다. 저장된 PDF와 기존 미리보기는 바뀌지 않습니다.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### 자원 부족이 오래 계속될 때 새 작업 제한 {#shortage-limit}

기본적으로 서버는 자원이 부족해도 작업을 받아 대기시킵니다. 지정한 시간(분) 동안 계속 어떤 작업도 시작하지 못하면 새 작업을 받지 않도록 설정할 수도 있습니다. 5~1440분을 입력합니다. 기본값 `0`은 이 기능을 끕니다.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

제한 중에는 새 작업, 새 초안 미리보기, 재시도가 `503 RESOURCE_SHORTAGE`를 반환합니다. 접수된 작업은 계속 대기하며, 작업 확인과 취소, 결과 다운로드도 할 수 있습니다. 작업을 시작할 수 있다고 측정되거나, 자원을 읽을 수 없거나, 2분 동안 측정이 없으면 제한이 끝납니다. 지정한 시간이 다시 모두 지난 뒤에만 다시 제한합니다. 유지 관리 모드는 별개이며 이 제한이 바꾸지 않습니다.

제한 중인지는 [시스템 페이지](/admin/system/)에서 확인할 수 있습니다. 소유자만 시간을 늘리거나 제한을 끌 수 있습니다. 위의 30분은 예시이며 측정에 근거한 권장값이 아닙니다. 같은 페이지의 **대기 시간**을 관찰하고, 호스트에서 평소 발생하는 자원 부족보다 긴 시간을 선택하세요.

### 결과물과 소스 보관 {#render-retention-controls}

**기존 데이터에 보존 설정 적용** — `POST /system/retention`, `admin:jobs:write`

- **변경할 데이터** — 변환 결과 (`outputs`) / 입력 파일 (`sources`)
- **적용 범위** — 사용자 한 명 (`--user <user-id>`) / 모든 사용자

관리 화면에서 페이지를 건너뛰면 해당 페이지는 변경되지 않습니다. 적용하면 이 페이지에 표시된 변경 건수만큼만 기한이 단축됩니다. 데이터가 바뀌면 같은 페이지를 다시 검토하고 새 계획을 확인하세요.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

사용자 한도에서 보관 시간과 장기 보관 권한을 변경합니다. 초기화를 포함한 기록 보관 기간 연장은 소유자만 할 수 있습니다.

- 다음 정리 — 입력 기록 보관 기간 (`source_history_retention_days`), 감사 로그 보관 기간 (`audit_log_retention_days`).
- 새 프로젝트 (`project_output_mode`) — 기간 지정 `timed`, 최종본만 `final`, 선택한 변환 `individual`, 최근 성공한 변환 `latest`, 성공한 모든 변환 `all`
- 변환 결과 무기한 보관 허용 (`allow_project_artifact_pinning`) — 예 `allow`, 아니요 `deny`

서버나 사용자 설정에서 무기한 보관을 금지하면 기본 설정과 관계없이 새 프로젝트의 변환 결과에 만료일이 적용됩니다.

`--user`로 서버 한도 안에서 사용자 한도를 설정합니다. `allow_project_artifact_pinning`을 `deny`으로 설정하면 새 장기 보관을 막습니다. 기존 보관은 유지되며 소유자만 제한을 해제할 수 있습니다.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

[관리자 화면의 설정](/admin/settings/)에서 현재 설정과 변경 영향을 확인하거나 `n624-latex admin system config preview <key> [value]`를 사용합니다. 일회성 결과물, 프로젝트 결과물, 일회성 소스의 보관 기간을 각각 설정할 수 있습니다. 새 작업은 접수 시 설정값을 기록합니다. 초안 미리보기도 접수 시 보관 설정을 기록합니다. 새로 접수된 작업에 적용됩니다. 보관 값이 기록되지 않은 이전 항목을 정리할 때는 호스트의 기본값을 사용합니다. [결과 보관 기한과 전송 중 보호](/ko/docs/api/#render-retention)를 참조하세요.

### 이전 버전과 수동 배포 {#旧版-手動配置の場合}

> [!DETAILS] server-setup.mjs 직접 실행
>
> APT를 사용하지 않고 전용 사용자, Node.js 및 rootless Docker를 준비하여 `/opt/latex-renderer/current`에 검증된 릴리스를 수동으로 배치했다면 `server-setup.mjs`를 직접 실행합니다. 미구축 서버는 [수동 준비 절차](/ko/docs/self-hosting/#現在の提供状況)를 참고하세요.
>
> | 작업                          | 시작 인수    | 조건                                                                           |
> | ----------------------------- | ------------ | ------------------------------------------------------------------------------ |
> | 기존 인증 또는 실행 제한 변경 | `--existing` | 소유자가 등록되어 있고 서비스가 정상 실행 중                                   |
> | 최초 설정 및 소유자 등록      | `--initial`  | 릴리스와 런타임이 준비됐고 운영 설정이나 DB가 아직 없음                        |
> | 관리 중인 전용 HTTPS 변경     | `--ingress`  | 전용 standalone HTTPS를 사용 중. 기존 공유 Nginx에서의 전환은 별도 작업입니다. |
>
> - **터미널에서 열기**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **브라우저에서 열기**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

구현 세부 사항은 [마법사의 입력 형식과 복구 규격](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md)을 참고하세요.

## 티켓 서명 키 {#ticket-keys}

서버 설정에서 키를 교체하세요. `server setup --web` / `server setup --cui`. API 재시작에 몇 분이 걸립니다. 실행 중인 렌더링은 계속됩니다. 일반적으로 35분 후에 이전 키를 삭제하세요. 유출되었다면 소유자가 관리 → 시스템에서 즉시 폐기하세요. 이전 키로 서명한 티켓은 사용할 수 없게 됩니다.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

복구 대기 중 — `sudo n624-latex server config recover`

## 글꼴 설정과 실행 조건 {#font-status}

이미 설치한 서버에서는 터미널 메뉴의 **글꼴 설정과 실행 조건** 항목에서 확인 방법을 안내합니다.

**관리자로 로그인 → [글꼴](/admin/fonts/) → 외부 글꼴 다운로드**

기존 서버에서도 외부 다운로드와 일반 사용자 접근은 기본적으로 꺼져 있습니다. 처음에는 Google Fonts만 선택됩니다. 저장해도 다운로드나 자동 업데이트가 시작되지 않습니다. 다운로드가 꺼져 있어도 파일을 추가할 수 있습니다.

다운로드할 출처를 선택하고 다운로드를 허용한 뒤 저장하세요. 일반 사용자에게는 별도로 허용하세요.

관리자가 배포처에서 다운로드를 허용하고 소유자가 대상과 주간 일반 업데이트를 켭니다. 안전 검사는 자동으로 진행합니다. 고정 버전과 복원 후 일시 중지는 유지됩니다.

참조 중인 이전 버전은 보호됩니다. 참조가 없는 상태로 30일이 지나야 삭제할 수 있습니다. 서버는 백업 파일의 생성, 검사, 게시가 끝나고 백업 생성 작업이 글꼴을 모두 읽었는지 확인합니다. 현재 세대에서 같은 백업 파일의 검증에도 성공해야 합니다.

삭제할 때 외부 전송이 끝날 때까지 기다리지 않습니다. 전송 실패 알림은 계속 보냅니다.

본인의 업데이트 대상과 기록을 보려면 시스템 정보 읽기 권한이 있는 관리자 키로 다음 명령을 실행하세요. 필요한 읽기 권한은 `admin:system:read`입니다. 응답의 회수 설정은 고정값이므로 실제 회수 여부를 알 수 없습니다.

`n624-latex admin system font-updates --format text`

## 알림 전송 {#notification-delivery}

기본적으로 전송하지 않습니다. 설치 후 서버 소유자가 브라우저나 터미널에서 대상별 이벤트를 선택하고 저장한 다음 테스트를 보낼 수 있습니다. HTTPS와 32자 이상의 HMAC 키 또는 SMTP를 사용하세요. SMTP는 연결 시부터 TLS를 사용하거나(보통 포트 465) STARTTLS를 사용합니다(보통 포트 587).

글꼴 이벤트를 각각 선택하세요. 개인 글꼴, 파일, 문서, 프로젝트 이름은 전송하지 않습니다.

이벤트를 선택하세요. 전송 대상 입력란을 모두 비워 두면 기존 대상을 유지합니다. 변경하거나 끄면 대기 중인 메시지를 삭제합니다. 대상을 유지하면 선택을 해제한 이벤트의 대기 메시지만 삭제합니다.

테스트 알림은 저장한 대상으로 보냅니다. 먼저 해당 채널의 변경 사항을 적용하세요. 확정하기 전에 ID를 확인하세요. ID는 대상을 교체할 때 바뀌며 주소를 포함하지 않습니다.

전송 대기 중이면 서버가 테스트 요청을 접수한 것입니다. 수신 여부는 대상에서 확인하세요. 접수 여부가 불분명하면 다시 시도하기 전에 관리 웹의 알림에서 전송 상태를 확인하세요.

검토 중에 이 채널의 저장된 대상이나 선택한 이벤트가 바뀌면 저장, 비활성화 또는 테스트가 취소됩니다. 알림 전송 설정을 다시 열어 현재 설정을 확인하세요.

문제가 발생하거나 해결될 때 전송하며 최대 5회 시도합니다. 소유자는 실패와 대기 건수를 확인하고 설정을 수정한 뒤 테스트를 보낼 수 있습니다.

**Webhook (JSON)**

| 필드 | 의미 |
| --- | --- |
| `id` | 이벤트 ID |
| `kind` | 알림 유형 |
| `state` | 상태 |
| `severity` | 심각도 |
| `time` | 이벤트 시각 |
| `text` | 메시지 |
| `link` | 알림 링크 |
| `backupFailure` | [실패 사유(선택)](/ko/docs/backups/). 예 — `data_growth` (백업 중에 데이터가 늘어났습니다) |
| `nextBackupAt` | 다음 자동 백업 시각(UTC, 선택) |

마지막 두 필드는 `backup_failed` 이벤트가 `opened` 상태인 경우에만 포함될 수 있습니다.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
