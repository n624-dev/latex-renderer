---
slug: updates
category: 자체 호스팅
title: 서버 업데이트 및 이전 버전으로 롤백
description: 정식 버전을 적용하고 결과를 확인하며 실패 시 복구하거나 롤백합니다.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "170dd3d78ae6"
translatedFrom: "ca25b516d907"
---

## v1.12.2 Stable 이후 권한 변경 {#permission-changes}

본인의 비공개 글꼴만 내려받아 등록하는 선택 권한 두 가지가 추가되었습니다. 공유 글꼴과 다른 사람의 글꼴은 제외됩니다. 둘 다 기본으로 꺼져 있으며 업데이트, 재연결, 키 교체만으로 기존 동의, 이전 `mcp` 권한이나 키에 자동 추가되지 않습니다.

- Remote MCP와 공개 MCP는 다시 연결할 때 Renderer 동의 화면에서 **개인용 글꼴 가져오기 및 등록 허용** (`mcp:fonts:prepare`) 항목을 선택하고 승인한 뒤 도구 목록을 새로 고치세요.
- `render:fonts:prepare` — Local MCP에서 키 소유자의 개인용 글꼴만 가져와 등록합니다. 선택하지 않으면 도구 목록에 표시되지 않습니다. 도구가 제공되기 전까지 관리 웹 화면에서 키를 발급할 때 이 권한은 표시되지 않습니다. 이 도구에는 `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` 권한도 필요합니다. 키 교체, 업데이트 또는 재연결로 기존 키에 이 권한이 추가되지 않습니다.

선택하지 않으면 도구가 출시된 후에도 목록에 표시되지 않습니다. 지금은 선택만 저장합니다.

관리 API에서 외부 글꼴 설정을 한 번에 저장할 수 있습니다. 기존 서버에서도 외부 다운로드와 일반 사용자 접근은 기본적으로 꺼져 있습니다. 처음에는 Google Fonts만 선택됩니다. 저장해도 다운로드나 자동 업데이트가 시작되지 않습니다.

서버 관리자가 다음 자동 백업 시간을 확인할 수 있도록 `backup request` 에만 `latex-renderer-backup.timer` 의 네 항목(`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`)을 읽을 권한이 추가되었습니다. 타이머 변경, 다른 타이머 조회, 작업 목록 조회는 불가능합니다. 이전 정책에서는 시간이 표시되지 않을 수 있습니다.

부팅 후 HTTPS 복구를 확인하는 `latex-renderer-ingress-completion.service` 의 쓰기 예외는 `/etc/latex-renderer/installation-transaction` 뿐입니다. 사용자 권한은 늘어나지 않습니다.

## 업데이트하기 전에 {#更新する前に}

[관리 화면](/admin/fonts/)에서 배포처를 선택하고 공유 글꼴과 마지막 업데이트 결과를 확인하세요. 저장 공간 사용량은 앱의 [글꼴](/app/fonts/)에서 확인하세요.

공유 글꼴을 비활성화하거나 삭제하려면 행 끝의 메뉴를 여세요. 글꼴 이름을 펼치면 자동 업데이트가 꺼진 이유를 확인할 수 있습니다. 수동으로 추가한 글꼴은 자동 업데이트 대상에서 제외됩니다.

다운로드가 꺼져 있어도 파일을 추가할 수 있습니다. 계정 사용량에는 예약된 공간이 포함됩니다. 남은 할당량이 디스크의 여유 공간을 보장하지는 않습니다.

관리자가 배포처에서 다운로드를 허용하고 소유자가 대상과 주간 일반 업데이트를 켭니다. 안전 검사는 자동으로 진행합니다. 고정 버전과 복원 후 일시 중지는 유지됩니다.

저장 위치가 변경되어 업데이트가 취소된 경우 작업 기록에 해당 사유가 표시됩니다.

업데이트 성공 기록은 그대로 남습니다. 회수된 버전은 해당 버전으로 되돌릴 수 없다고 기록에 표시됩니다.

참조 중인 이전 버전은 보호됩니다. 참조가 없는 상태로 30일이 지나야 삭제할 수 있습니다. 서버는 백업 파일의 생성, 검사, 게시가 끝나고 백업 생성 작업이 글꼴을 모두 읽었는지 확인합니다. 현재 세대에서 같은 백업 파일의 검증에도 성공해야 합니다.

삭제할 때 외부 전송이 끝날 때까지 기다리지 않습니다. 전송 실패 알림은 계속 보냅니다.

이력이 일부만 표시되어도 기록이 있으면 대상별로 최근 보류 사유와 확인 시각이 표시됩니다. 현재 백업 상태는 알 수 없습니다. 기록이 없으면 회수 보류 여부나 회수의 안전성을 판단할 수 없습니다.

다음 명령은 업데이트 대상을 최대 10개까지, 각 대상의 작업을 최근 10건까지 표시합니다. 응답의 회수 설정은 고정값이므로 실제 회수 여부를 알 수 없습니다.

`n624-latex admin system font-updates --format text`

본인 소유의 기존 대상만 선택하세요. 예시는 대상과 주간 일반 업데이트를 켜고 보안 업데이트를 끕니다. 세 항목 모두 기본값은 꺼짐입니다. ID, 리비전, 사유를 바꾸세요. 충돌이 발생하면 다시 확인하세요. 저장해도 업데이트는 실행되지 않습니다. 주간 일반 업데이트만 자동으로 실행할 수 있습니다. 저장하려면 `admin:system:write` 권한이 필요합니다.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| 변경할 대상 | 변경 위치 |
| --- | --- |
| 서버 애플리케이션 | **관리 → 소프트웨어 업데이트** |
| TeX Live 버전 또는 언어 | **관리 → TeX 환경**. [TeX 환경 변경](/ko/docs/self-hosting/#tex環境の初期設定) 참고 |
| 로컬 APT 패키지 `n624-latex` | [APT 패키지 업데이트](/ko/docs/client/#apt-版の更新) |

[≤ v1.6.9](/ko/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [암호화된 백업을 수동으로 만들고 검증](/ko/docs/backups/#手動で作成する)합니다.
2. 변환 작업이 적을 때 진행하세요.
3. 유지보수 모드는 정상(`normal`)으로 둡니다. 업데이트 시 서비스를 재시작하고 변환을 테스트합니다.

## 업그레이드 전 확인 (v1.7.4–v1.7.8) {#update-preflight}

1. 서명된 APT 저장소에서 [`n624-latex`](/ko/docs/client/#debian-ubuntu-の-apt-パッケージ) 패키지를 설치하세요. 패키지만 설치하면 서버는 그대로 유지됩니다. [서버 준비](/ko/docs/self-hosting/#準備するもの)
2. `sudo /usr/bin/n624-latex server update-preflight` 실행 후 `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`을 실행하세요. `VERSION` 자리에는 설치할 공개 버전을 입력하세요.
3. Updater가 활성화되면 애플리케이션에도 같은 [`VERSION`](#正式版を適用する)을 적용하세요. 자동 업데이트가 켜져 있었다면 사전 점검에서 알림 전용으로 전환하고 앱과 Updater 업데이트가 모두 성공하면 자동 업데이트를 재개합니다. 정책을 저장하거나 수동으로 롤백하면 자동 복귀가 취소됩니다.

별도로 설치한 Node.js 실행 파일과 Corepack 패키지 전체가 지정된 공식 배포 파일과 일치하면 사전 점검 시 자동으로 등록됩니다. 지원되는 다른 버전을 사용하거나 서버가 오프라인인 경우 [검증된 도구를 수동으로 등록](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools)한 후 사전 점검을 다시 실행하세요. 사전 점검에서 필요한 버전의 GitHub CLI를 재사용할 수 없으면 서버가 GitHub Releases에 접속해 해당 버전을 다운로드할 수 있어야 합니다.

## 이전 버전 {#旧版からの更新}

각 단계 후 활성 Updater 버전을 확인하세요.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([복사본 저장, v1.7.2](/ko/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [위 절차](#update-preflight)

## 업데이트가 중단된 경우 {#更新が失敗した場合}

화면에 **실패한 단계** 또는 **마지막으로 확인된 단계**, 원인, 현재 버전, 다음에 할 수 있는 작업이 표시됩니다. 작업 ID, 기술 오류, 로그는 **상세 로그**에서 확인하고 복사할 수 있습니다.

- 이전 화면에 `Release vX has no latex-renderer-server-X.tar.gz asset` 표시 시 사전 점검이 필요합니다. 적용을 시도했다면 업데이트 확인에 성공한 후 진행하세요.
- `Update preflight paused.` 작업이나 복구를 마치고 같은 명령을 다시 실행하세요. 표시된 도구는 신뢰할 수 있는 패키지로 복구하거나 다시 설치한 뒤 재시도하세요.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** 진행 중인 유지보수가 있는지 확인하고 유지보수 모드를 `normal`로 돌린 뒤 업데이트를 시작합니다.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** [업데이트 실패 후 복구 지점 확인](/ko/docs/backups/#更新失敗後の復旧点を確認する) 절차를 따르세요.

## 정식 버전 적용 {#正式版を適用する}

1. 소유자 계정으로 로그인하고 **관리 → 소프트웨어 업데이트**(`/admin/updates/`)를 엽니다.
2. **업데이트 확인** 을 선택합니다. 업데이트 확인은 새 버전이 있는지만 확인합니다. 목록을 새로 고치면 자동 업데이트가 시작될 수 있습니다.
3. 제안된 버전을 선택하거나 **버전 지정** 에서 정확한 버전을 입력하고 확인합니다. 대상 버전을 확인하고 사유를 입력한 뒤 **다운로드, 검증 후 업데이트** 를 선택합니다.
4. 단계와 경과 시간을 보면서 상태가 **완료됨**이 될 때까지 기다립니다. 작업 ID는 경과 시간 옆에 표시됩니다.
   - 애플리케이션은 업데이트됐지만 업데이터 전환 대기 중이라면 같은 작업의 결과와 업데이터 세부 정보를 확인합니다.
   - 브라우저를 닫아도 업데이트는 계속됩니다. 서비스 재시작 중 일시적으로 `502`가 표시되면 자동으로 재연결될 때까지 기다립니다. 그동안에는 마지막으로 확인된 진행 상황을 표시합니다.
   - 작업을 실행하는 업데이터가 아직 단계를 기록하지 않으면 상태와 로그만 표시됩니다. 관리 화면의 TeX 환경 업데이트와 롤백도 같은 방식으로 진행 상황을 표시합니다.
   - 응답을 받지 못한 경우 화면에 표시된 작업은 다른 소유자나 자동 업데이트가 시작했을 수 있습니다. 다시 시도하기 전에 현재 버전과 작업 로그를 확인하세요.
5. 다른 브라우저나 비공개 창에서 로그인하여 대표 문서를 변환합니다. PDF 다운로드 및 애플리케이션과 업데이터의 버전을 각각 확인합니다.

`n624-latex admin update status --json`을 실행하면 `toolchain.node`에서 실행 중인 Updater가 사용하는 Node.js 버전과 지원되는 주 버전을 확인할 수 있습니다. `toolchain.corepack`에는 설치된 Corepack 버전이 표시되며, 확인할 수 없으면 `null`이 표시됩니다.

### v1.7.2–v1.10.x에서 업데이트할 때의 독립형 리버스 프록시 {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

애플리케이션 Updater는 이미 설치된 프록시 규칙을 변경하지 않습니다. 업데이트된 Renderer API는 v1.7.2 프록시가 여전히 3100번 포트로 보내는 환경 정보, PDF 비교, 단발 Source 다운로드 요청을 독립형 Gateway로 전달합니다. 이 경로는 클라이언트 주소마다 분당 120건, 버스트 20건까지 허용하며, 이를 넘으면 HTTP `429`를 반환합니다.

v1.10.x까지의 프록시 규칙에서는 Renderer API가 글꼴 요청도 전달합니다. 업로드할 때 `Content-Length`를 유지하세요.

관리 웹의 대시보드나 시스템 화면, `n624-latex admin system status` 또는 Admin API의 시스템 상태에 **리버스 프록시 구성이 오래되었습니다**라고 표시되면 규칙을 갱신하세요. Akebi LAN HTTPS를 포함해 설정 마법사가 관리하는 구성에서는 `sudo /usr/bin/n624-latex server setup --web --ingress`를 다시 실행하고 검토한 설정을 적용하세요.

Nginx, Caddy 또는 Apache를 직접 관리한다면 업데이트된 릴리스의 `deploy/reverse-proxy/` 예에서 해당 규칙을 반영하고, 설정을 검증한 뒤 프록시를 다시 불러오세요. 새 규칙은 `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare`, `/api/v1/sources/downloads/*`를 `127.0.0.1:3105`로 직접 보냅니다. 호스트 이름, TLS 설정, 접근 제어는 그대로 유지하세요.

## 알림과 자동 업데이트 {#通知と自動更新}

**업데이트 정책**에서 기본값인 **확인 및 알림만** 또는 **검증 후 자동 적용**을 선택할 수 있습니다.

- 자동 적용은 정식 버전(Stable)만 대상으로 합니다.
- 자동 업데이트가 시작되면 해당 systemd 서비스는 업데이트가 끝날 때까지 기다립니다. 애플리케이션과 Updater가 모두 전환되면 성공으로 끝나고, 업데이트가 중단되거나 실패하면 오류를 기록합니다.
- 전용 검증 환경에서 릴리스 후보(RC)를 시험하려면 버전 입력란에 `vX.Y.Z-rc.N` 형식의 공개된 태그를 명시하여 적용합니다.

## 이전 버전으로 되돌리기 {#前の版へ戻す}

이 릴리스에서는 애플리케이션만 이전 버전으로 되돌릴 수 없습니다. 업데이트 전에 만든 검증된 복구 지점에서 데이터베이스와 전체 스토리지를 복구 지점의 매니페스트에 명시된 출처가 검증된 릴리스와 함께 복원하세요. [데이터 복구](/ko/docs/backups/#データを復旧する場合)

`schema_migrations.version`의 최댓값은 해당 릴리스의 `deploy/migrations`에 있는 마지막 파일 번호와 일치해야 합니다 (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** 서명된 TeX 보안 권고를 지원합니다. v1.7.2용 Runtime 재정의 설정이 남아 있으면 제거하세요. 보호가 일시 중지된 경우 Image Manager가 재확인 후 중지를 해제합니다. 보안 권고 카탈로그가 공개되기 전에는 중지 상태가 계속될 수 있습니다. 이 경우 카탈로그가 공개되거나 v1.8 이상으로 업데이트하면 해제됩니다.

**[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** 버전으로 돌아갈 때만 재정의 설정으로 Runtime을 유지하고 `--record-recovery-pause`의 출력을 복구 로그에 저장하세요.

v1.7.2가 실행되는 동안에는 서명된 TeX 보안 권고 확인, 활성화 시 보호, 자동 수정과 재시도, 이미지 자동 확인이 중지됩니다. **최신 버전 확인**, **변경 사항 적용**, TeX 환경 롤백은 피하세요. 이러한 수동 작업은 서명된 권고를 확인하지 않고 Runtime을 교체할 수 있습니다.

보호를 다시 시작하려면 v1.8 이상으로 업데이트하세요. v1.7.3–v1.7.8에서는 권고 카탈로그가 공개될 때까지 중지 상태가 이어질 수 있습니다. 재확인 결과는 **관리 → TeX 환경**에서 볼 수 있습니다. Image Manager는 현재 서명된 체크포인트를 기준으로 사용 중인 Runtime을 확인합니다. 권고 대상 Runtime을 안전하게 교체할 수 없으면 변환은 계속되고 경고가 표시됩니다. 자동 보안 업데이트가 켜져 있으면 다시 시도합니다.

TeX Runtime의 빌드와 실행에서는 워커 계정과 그 계정의 rootless Docker 데몬을 신뢰합니다. 변환도 같은 데몬을 사용하므로 계정이나 데몬이 침해되면 Image Manager가 그 데몬에서 얻어 기록한 서명된 수정의 증거도 신뢰할 수 없게 됩니다. Image Manager가 소유하는 빌더는 [issue #553](https://github.com/n624-dev/latex-renderer/issues/553)에서 계획하고 있습니다.

[이전 버전 마이그레이션 및 특수 복구](/ko/docs/reference/#旧版からの移行と特殊復旧)와 [업데이터 구현 규격 및 보관 정책](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)도 참고하세요.
