---
slug: server-setup
category: 자체 호스팅
title: 서버 설정 마법사
description: 준비된 서버에서 브라우저나 터미널로 인증, HTTPS 및 실행 제한을 설정합니다.
navOrder: 64
updated: "2026-12-22"
since: "v1.4.0"
---

## 설정 방식 선택 {#どの手順を使うか}

새 서버는 [서버 준비](/ko/docs/self-hosting/#準備するもの)를 마친 뒤 **브라우저**에서 마법사를 여세요. 기존 서버에서도 같은 마법사로 로그인 방식 및 실행 제한을 바꿀 수 있습니다.

- 서버에서 `sudo /usr/bin/n624-latex server setup --plan`을 실행해 필요한 패키지와 여유 공간을 확인합니다. 부족한 항목을 준비한 뒤 다시 실행하세요.
- 기존 전용 HTTPS 또는 LAN HTTPS(Akebi)를 변경하려면 시작 명령에 `--ingress`를 추가합니다.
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

## 중단된 변경 확인 {#中断した変更を確認する}

- 적용 시작 후 브라우저 등의 연결이 끊기면 먼저 같은 작업의 결과를 확인합니다.
- 마법사 프로세스가 종료됐다면 같은 대상을 지정해 다시 시작하고 웹에서 **Recover** 또는 터미널에서 **`RECOVER`**를 선택합니다. 이미 등록된 소유자가 있다면 기존 등록을 사용하여 확인 단계까지 재개합니다. 설정 복구가 DB를 이전 백업으로 되돌리지는 않습니다.
- 복구 파일에는 TLS나 OIDC 비밀 설정이 들어 있을 수 있습니다. 수동으로 편집하지 말고 문의할 때는 화면의 오류 코드와 발생 단계만 전달하세요.

## 터미널에서 열기 {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

카테고리를 열고 변경할 항목을 선택합니다. Enter를 누르면 현재 값이 유지됩니다. 메뉴로 돌아가 변경 사항을 확인합니다. 자동 LAN HTTPS는 네트워크 및 HTTPS 카테고리에서 설정합니다.

### 비대화형 설정 {#non-interactive-server-settings}

이 명령으로 초기 사용자 지정 HTTPS 또는 Cloudflare를 설정하고 인증, 공개 범위, 실행 한도와 유휴 정책을 변경할 수 있습니다. 스키마를 확인한 뒤 미리보기에서 변경 사항과 영향을 검토하세요. 반환된 ID를 `approval`에 저장하고 같은 변경을 적용합니다.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --set runtime.maxQueueLength=70
sudo n624-latex server config apply --approval "$approval" --set runtime.maxQueueLength=70
```

출력은 JSON입니다. 종료 코드는 성공 0, 잘못된 입력 또는 승인 2, 인증 또는 권한 문제 3, 작업 실패 4, 복구 필요 5입니다. 중단된 경우 `server config status`를 확인하고 필요하면 `server config recover`를 실행하세요. 인증 방식을 바꾸기 전에 `server auth prepare-owner`로 소유자를 준비합니다. 비밀 값은 표준 입력 또는 비공개 파일로 전달하세요. [초기 설치, 비공개 입력 및 JSON 명세](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### 결과물과 소스 보관 {#render-retention-controls}

[관리자 화면의 시스템](/admin/system/)에서 현재 설정과 변경 영향을 확인하거나 `n624-latex admin system config preview <key> [value]`를 사용합니다. 일회성 결과물, 프로젝트 결과물, 일회성 소스의 보관 기간을 각각 설정할 수 있습니다. 새 작업은 접수 시 설정값을 기록합니다. 초안 미리보기도 접수 시 보관 설정을 기록합니다. 관리자 화면의 변경 미리보기에서 기존 초안 미리보기와 작업 기록을 포함해 변경되는 기존 항목은 0개로 표시됩니다. 보관 값이 기록되지 않은 이전 항목을 정리할 때는 호스트의 기본값을 사용합니다. [결과 보관 기한과 전송 중 보호](/ko/docs/api/#render-retention)를 참조하세요.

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
