---
slug: troubleshooting
category: 문제 해결 및 보안
title: 문제 해결
description: 로그인, 설치, 변환 또는 다운로드가 중단되었을 때 점검할 사항입니다.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "1c70c48ee731"
translatedFrom: "ff0af188ed88"
---

## 확인 순서 {#確認する順序}

1. **[서비스 상태](/status/) 확인.** 서비스 전체의 장애나 유지보수가 진행 중인지 확인합니다.
2. **기존 작업 확인.** 이미 변환을 시작했다면 웹 앱의 **기록**에서 같은 작업을 열거나 CLI에서 `n624-latex jobs get <jobId>`를 실행합니다.
3. **진단과 로그 확인.** 웹 결과 화면의 진단을 열거나, CLI에서 `.render/errors.json`과 상세 로그 `.render/compile.log`를 확인합니다. 자동 생성된 파일에서 오류가 발생하면 진단에 표시된 원본 파일을 수정하세요.

관리 메뉴의 [알림](/admin/notifications/)에서 미해결 문제와 기록을 확인하세요. 숫자는 미해결 알림 중 읽지 않은 개수입니다. 각 알림의 링크에서 문제를 조사할 수 있습니다. 모두에게 읽음으로 표시해도 문제는 해결 상태로 바뀌지 않습니다.

소유자만 글꼴 알림을 볼 수 있습니다. 지난 24시간의 일시적 오류는 확인된 손상과 별개입니다. 라이선스와 보안 문제는 검토를 마쳐야 하며 손상과 호환성 문제는 재검사를 통과해야 합니다. 자동 작업 실패 시 재시도에 성공하거나 직접 조치해야 합니다.

관리자는 `n624-latex admin notifications list` 를 실행하거나 `n624-latex admin` 메뉴에서 `notifications` 를 선택해 미해결 알림을 확인할 수 있습니다. 기록을 보려면 `--all` 을 추가하세요. `n624-latex admin notifications get ID` 으로 상세 정보를 보고 `n624-latex admin notifications seen ID --yes` 으로 모두에게 읽음으로 표시합니다. 복구되면 자동으로 닫힙니다. 백업 알림은 소유자만 볼 수 있습니다.

[알림 전송](/ko/docs/server-setup/#notification-delivery) — 문제가 발생하거나 해결될 때 전송하며 최대 5회 시도합니다. 소유자는 실패와 대기 건수를 확인하고 설정을 수정한 뒤 테스트를 보낼 수 있습니다.

## 자주 생기는 문제 {#代表的な問題}

### 설치와 로그인 {#インストール-ログイン}

- **`n624-latex`를 찾을 수 없음**
  새 터미널이나 PowerShell 창을 엽니다. 해결되지 않으면 Linux와 macOS에서는 [PATH 설정](/ko/docs/client/#linux-macos)을, Windows에서는 [설치 안내](/ko/docs/windows/#インストール)를 확인합니다.
- **웹 앱에 로그인할 수 없음**
  등록된 계정과 관리자가 안내한 로그인 방식(암호, OIDC 또는 Cloudflare Access)을 사용하고 있는지 확인합니다. ChatGPT나 Claude에서 연결이 중단되면 [Remote MCP 연결 확인](/ko/docs/mcp/#chatgptなどの接続を確認する)을 참고하세요.
- **CLI에서 `401` 또는 `403` 반환**
  `n624-latex auth status`로 키 등록 상태를 확인합니다. 키가 유효하고 `render:create` 및 `render:read:own` 권한이 있는지 관리자에게 확인하고, 필요하면 [키를 다시 등록](/ko/docs/cli/#認証)하세요. 자체 호스팅 환경에서는 [서버 URL(`LATEX_RENDER_BASE_URL`)](/ko/docs/cli/#接続先サーバー)도 확인합니다.

### 업로드와 변환 {#アップロード-変換}

- **ZIP에서 본문을 찾을 수 없음**
  기본 진입점은 루트의 `main.tex`입니다. 부모 폴더까지 압축했는지 확인하거나 본문의 상대 경로를 지정하세요. [ZIP 구성 방법](/ko/docs/projects/#構成)을 참고하세요.
- **파일 크기 또는 확장자 거부**
  불필요한 생성 파일과 지원하지 않는 파일을 빼거나 `.latexrenderignore`를 설정한 뒤 [지원 파일 및 제한](/ko/docs/projects/#制限)을 확인하세요.
- **변환이 대기 중이거나 도중에 연결이 끊김**
  서버에서는 여전히 처리 중일 수 있습니다. 새 작업을 만들기 전에 기존 결과 페이지나 작업 ID를 다시 열어 보세요.
- **패키지 또는 글꼴을 찾을 수 없거나 시간 초과**
  [렌더링 환경](/app/environment/)에서 사용 가능한 이름을 검색합니다. 시간 초과라면 로그가 멈춘 위치 근처에 복잡한 매크로, 큰 이미지, TikZ 그림이 있는지 확인합니다.

### 결과 파일 받기 {#成果物の取得}

- **PDF는 있지만 SVG가 없음**
  **부분 성공**이면 PDF를 먼저 저장한 뒤 **SVG만 재시도**를 선택합니다. [SVG 추출 실패 시 조치](/ko/docs/outputs/#pdf-はあるが-svg-が失敗した場合)를 참고하세요.
- **PNG 미리 보기가 계속 준비 중임**
  잠시 기다리거나 같은 페이지를 다시 엽니다. 확정된 PDF는 바로 받을 수 있습니다.
- **대상 경로가 사용 중이거나 `OUTPUT_BUSY` 발생**
  출력 PDF를 연 뷰어를 닫거나 같은 폴더에 쓰고 있는 다른 프로세스가 끝날 때까지 기다린 뒤 다시 내려받습니다.
- **기한 만료 또는 저장 공간 부족**
  만료된 결과는 저장된 버전이나 로컬 파일로 다시 변환합니다. 개인 용량이 가득 찼으면 불필요한 완료 작업을 삭제하고, 서버 디스크가 가득 찼으면 관리자에게 알립니다. 필요 없는 저장된 버전은 [계획을 확인한 뒤 정리](/ko/docs/cli/#revision-cleanup)할 수도 있습니다.

## 셀프 호스팅 서버의 렌더링 출력 스토리지 {#output-storage}

관리 웹에서 **시스템 → 상태**를 열거나 `n624-latex admin system status --json`을 실행합니다. **설정된 출력 모드**와 **실제 출력 모드**를 비교한 뒤 **출력 보호**, 두 가지 상한, **최근 출력 확인**을 확인하세요. 원인을 알 수 있으면 **대체 모드 또는 실패 사유**에 표시됩니다. 설정 검토 화면, `sudo n624-latex server config status`, `sudo /usr/bin/n624-latex server setup --plan`에서도 같은 내용을 볼 수 있습니다.

- **자동 모드에 모니터링이 표시됩니다.** 렌더링은 계속할 수 있습니다. Worker는 상한을 넘은 출력을 발견하면 작업을 중지하지만, 발견하기 전까지는 사용량이 상한을 넘을 수 있습니다. 호스트에 사용할 수 있는 loop 장치가 있는지, 기존 ext4 또는 XFS 파일 시스템에 프로젝트 할당량이 적용되는지 확인하세요. 일부 LXC 게스트에서는 둘 다 사용할 수 없습니다. Docker는 rootless로 유지하고 호스트에서 검증할 수 있는 모드를 사용하세요.
- **직접 선택한 모드가 사용 불가로 표시되거나 최근 확인에 실패했습니다.** 실패 사유와 출력 서비스 및 Worker 로그를 확인하세요. 미리 준비한 스토리지라면 마운트되어 있고 쓸 수 있는지, Worker와 컨테이너에 매핑된 UID가 작업 영역에 접근할 수 있는지 확인합니다. 선택한 모드를 복구하거나 서버 설정에서 다른 모드를 선택하세요. Worker가 직접 선택한 모드를 스스로 바꾸지는 않습니다.
- **ZFS, Btrfs 또는 외부 스토리지에 부분 또는 모니터링만이 표시됩니다.** 표시된 공유 상한과, 설정한 출력 허용량에 그 상한이 적용되는지 확인하세요. 할당 영역이 너무 크거나, ZFS가 프로젝트 사용량을 비동기로 집계하거나, 컨테이너 호스트가 할당량 정보를 숨기면 쓰는 동안의 확인 수단이 모니터링뿐일 수 있습니다.
- **tmpfs에서 메모리 경고가 나오거나 큰 문서가 실패합니다.** 사전 확인은 TeX 메모리 상한과 시작 기준에 각각 tmpfs 출력 허용량을 더해 호스트 메모리 상한과 비교합니다. **자동**(권장)을 사용하면 렌더링 출력이 tmpfs에 저장되지 않습니다.

호스트 조건을 갖춘 뒤 root로 다음 명령을 실행하세요. 보조 스크립트는 Worker보다 먼저 활성화 소켓을 중지한 다음, 설정된 모드에 따라 Worker 또는 소켓을 시작합니다.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

실제 모드와 확인 결과를 다시 확인하세요. 모드 변경과 사전 조건은 [렌더링 출력 스토리지](/ko/docs/self-hosting/#output-storage)를 참고하세요.

## 서비스가 메모리 상한 때문에 다시 시작되는 경우 {#service-memory-limits}

`systemctl show -p Result,NRestarts,MemoryCurrent UNIT`을 실행하고 `journalctl -u UNIT`으로 서비스 저널을 확인합니다. 공개 MCP 게이트웨이는 별도의 저널 네임스페이스에 기록하므로 `--namespace=latex-renderer-mcp-gateway`를 추가하세요.

- **`Result=oom-kill`.** 커널이 유닛의 프로세스를 종료했습니다. 유닛이 `MemoryMax`보다 적게 사용해도 호스트 전체의 메모리가 부족하면 발생할 수 있습니다.
- **저널에 `Reached heap limit` 또는 `JavaScript heap out of memory`가 있습니다.** Node.js의 JavaScript 힙이 부족해졌습니다. 힙 크기는 `MemoryHigh`로 제한됩니다. 프로세스가 스스로 중지하므로 `Result`에는 `oom-kill` 대신 `core-dump` 또는 `signal`이 표시됩니다.
- **서비스가 다시 시작되지 않고 느려집니다.** 메모리 사용량이 `MemoryHigh`를 계속 넘어 커널이 메모리를 회수하고 있습니다.

메모리 부족으로 종료되었다면 `/sys/fs/cgroup/system.slice/<unit>/memory.events`의 변화와 재시작 시점의 커널 로그(`journalctl -k`)를 비교하세요. `oom_kill` 카운터에는 두 종류의 메모리 부족으로 종료된 프로세스가 모두 포함됩니다. `max`가 증가하면 유닛의 강제 상한에 도달하고 있다는 뜻입니다. cgroup이 다시 만들어지면 카운터가 초기화될 수 있습니다.

- 로그에 `Memory cgroup out of memory`가 있으면 제한된 cgroup이 해당 유닛인지 확인하세요. 유닛이 자체 상한을 넘었고 호스트에 여유 RAM이 있을 때만 드롭인으로 `MemoryHigh`와 `MemoryMax`를 높이세요.
- 로그에 시스템 전체의 `Out of memory`가 있으면 부하를 줄이거나 RAM을 추가하세요. 유닛 상한을 높여도 해결되지 않습니다.

공개 MCP 게이트웨이와 에이전트에서는 `GATEWAY_MAX_*` 또는 `RENDERER_RELAY_MAX_*`를 높였는지도 확인하세요. [서비스 메모리 상한](/ko/docs/self-hosting/#service-memory-limits)을 참고하세요.

## 작업이 서버 리소스를 기다림 {#resource-wait}

서버 리소스를 기다리는 작업은 대기열에 남아 있다가 조건을 충족하면 자동으로 시작됩니다. 대기만으로 실패하지는 않습니다. 더 이상 필요하지 않으면 취소할 수 있습니다.

Worker가 대기 상태이고 기다리는 작업이 없다면 이전 측정 결과가 오래되어도 정상입니다. 다음 변환을 시작하기 전에 자원을 다시 측정합니다.

관리자는 [시스템 페이지](/admin/system/)의 **시작 조건** 또는 `n624-latex admin system status --json`의 `rendering.admission`에서 충족하지 못한 조건, 측정값과 필요한 값, 측정 시각을 확인할 수 있습니다. 호스트 상태는 다음 명령으로 확인합니다.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **여유 RAM이 부족합니다.** 필요 없는 서비스를 중지하거나 RAM을 늘리세요. 필요한 여유 RAM이 호스트의 RAM보다 크면 어떤 작업도 시작할 수 없습니다. 이 경우 경고가 표시되므로 설정을 다시 확인하세요.
- **압박이 높습니다.** `vmstat 5`로 백업, 대량 복사, swap 사용을 확인하세요. 한도를 높이기 전에 원인을 찾으세요.
- **측정에 실패합니다.** PSI를 읽을 수 없으면 작업은 최대 30초 동안 기다린 뒤 해당 확인 없이 시작됩니다. 페이지에는 **측정값 없음**으로 표시됩니다.

## 문의 {#問い合わせ}

- **서버 관리자에게 문의.** 발생 시각, 중단된 작업, 오류 코드 및 알고 있다면 작업 ID(`job_...`)를 전달합니다.
- **버그 신고와 개선 제안**은 [공개 이슈 트래커](https://github.com/n624-dev/latex-renderer/issues)에 남겨 주세요. 하던 작업, 문제를 재현하는 단계와 조건, 표시된 오류 코드를 적고 민감한 정보는 삭제하세요.
- **공식 ChatGPT 플러그인에 관한 비공개 지원**은 [contact@n624.jp](mailto:contact@n624.jp)로 문의하세요. 개인정보 관련 질문이나 연결 데이터 삭제 요청도 같은 주소로 보내면 됩니다. 첫 메일에는 하던 작업과, 있다면 오류 코드를 적어 주세요.

API 키, 쿠키, 원본 문서, PDF, 편집하지 않은 전체 로그는 공개 신고나 첫 메일에 포함하지 마세요.
