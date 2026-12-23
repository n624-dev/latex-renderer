---
slug: updates
category: 자체 호스팅
title: 서버 업데이트 및 이전 버전으로 롤백
description: 정식 버전을 적용하고 결과를 확인하며 실패 시 복구하거나 롤백합니다.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## 업데이트하기 전에 {#更新する前に}

| 변경할 대상 | 변경 위치 |
| --- | --- |
| 서버 애플리케이션 | **관리 → 업데이트** |
| TeX Live 버전 또는 언어 | **관리 → TeX 환경**. [TeX 환경 변경](/ko/docs/self-hosting/#tex環境の初期設定) 참고 |
| 로컬 APT 패키지 `n624-latex` | [APT 패키지 업데이트](/ko/docs/client/#apt-版の更新) |

[≤ v1.6.9](/ko/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [암호화된 백업을 수동으로 만들고 검증](/ko/docs/backups/#手動で作成する)합니다.
2. 변환 작업이 적을 때 진행하세요.
3. 유지보수 모드는 정상(`normal`)으로 둡니다. 업데이트 시 서비스를 재시작하고 변환을 테스트합니다.

## 업그레이드 전 확인 (v1.7.4–v1.7.8) {#update-preflight}

1. 서명된 APT 저장소에서 [`n624-latex`](/ko/docs/client/#debian-ubuntu-の-apt-パッケージ) 패키지를 설치하세요. 패키지만 설치하면 서버는 그대로 유지됩니다. [서버 준비](/ko/docs/self-hosting/#準備するもの)
2. `sudo /usr/bin/n624-latex server update-preflight` 실행 후 `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION`을 실행하세요. `VERSION` 자리에는 설치할 공개 버전을 입력하세요.
3. Updater가 활성화되면 애플리케이션에도 같은 [`VERSION`](#正式版を適用する)을 적용하세요. 자동 적용을 다시 켤 때까지 **확인 및 알림만** 설정이 유지됩니다.

별도로 설치한 Node.js 실행 파일과 Corepack 패키지 전체가 지정된 공식 배포 파일과 일치하면 사전 점검 시 자동으로 등록됩니다. 지원되는 다른 버전을 사용하거나 서버가 오프라인인 경우 [검증된 도구를 수동으로 등록](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools)한 후 사전 점검을 다시 실행하세요. 사전 점검에서 필요한 버전의 GitHub CLI를 재사용할 수 없으면 서버가 GitHub Releases에 접속해 해당 버전을 다운로드할 수 있어야 합니다.

## 이전 버전

각 단계 후 활성 Updater 버전을 확인하세요.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([복사본 저장 · v1.7.2](/ko/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [위 절차](#update-preflight)

## 업데이트가 중단된 경우 {#更新が失敗した場合}

로그에서 작업 ID와 실패 단계를 확인합니다.

- 이전 화면에 `Release vX has no latex-renderer-server-X.tar.gz asset` 표시 시 사전 점검이 필요합니다. 적용을 시도했다면 업데이트 확인에 성공한 후 진행하세요.
- `Update preflight paused.` 작업이나 복구를 마치고 같은 명령을 다시 실행하세요. 표시된 도구는 신뢰할 수 있는 패키지로 복구하거나 다시 설치한 뒤 재시도하세요.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** 진행 중인 유지보수가 있는지 확인하고 유지보수 모드를 `normal`로 돌린 뒤 업데이트를 시작합니다.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** [업데이트 실패 후 복구 지점 확인](/ko/docs/backups/#更新失敗後の復旧点を確認する) 절차를 따르세요.

## 정식 버전 적용 {#正式版を適用する}

1. 소유자 계정으로 로그인하고 **관리 → 업데이트**(`/admin/updates/`)를 엽니다.
2. 매번 대상 버전을 정확히 입력하고 **업데이트 확인**을 선택하세요. 적용 직전에 같은 버전을 다시 입력하고 대화 상자에서 확인하세요.
3. **다운로드·검증 후 업데이트**를 선택하고 변경 사유를 입력한 뒤 **업데이트 시작**을 누릅니다.
4. 표시된 **작업 ID**를 기록하고 상태가 정상 완료인지 확인합니다.
   - 애플리케이션은 업데이트됐지만 업데이터 전환 대기 중이라면 같은 작업의 결과와 업데이터 세부 정보를 확인합니다.
   - 브라우저를 닫아도 업데이트는 계속됩니다. 서비스 재시작 중 일시적으로 `502`가 표시되면 자동으로 재연결될 때까지 기다립니다.
5. 다른 브라우저나 비공개 창에서 로그인하여 대표 문서를 변환합니다. PDF 다운로드 및 애플리케이션과 업데이터의 버전을 각각 확인합니다.

## 알림과 자동 업데이트 {#通知と自動更新}

**업데이트 정책**에서 기본값인 **확인 및 알림만** 또는 **검증 후 자동 적용**을 선택할 수 있습니다.

- 자동 적용은 정식 버전(Stable)만 대상으로 합니다.
- 전용 검증 환경에서 릴리스 후보(RC)를 시험하려면 버전 입력란에 `vX.Y.Z-rc.N` 형식의 공개된 태그를 명시하여 적용합니다.

## 이전 버전으로 되돌리기 {#前の版へ戻す}

이 릴리스에서는 애플리케이션만 이전 버전으로 되돌릴 수 없습니다. 업데이트 전에 만든 검증된 복구 지점에서 데이터베이스와 전체 스토리지를 복구 지점의 매니페스트에 명시된 출처가 검증된 릴리스와 함께 복원하세요. [데이터 복구](/ko/docs/backups/#データを復旧する場合)

`schema_migrations.version`의 최댓값은 해당 릴리스의 `deploy/migrations`에 있는 마지막 파일 번호와 일치해야 합니다 (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** 서명된 TeX 보안 권고를 지원합니다. v1.7.2용 Runtime 재정의 설정이 남아 있으면 제거하세요. 보호가 일시 중지된 경우 Image Manager가 재확인 후 중지를 해제합니다. 보안 권고 카탈로그가 공개되기 전에는 중지 상태가 계속될 수 있습니다. 이 경우 카탈로그가 공개되거나 v1.8 이상으로 업데이트하면 해제됩니다.

**[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** 버전으로 돌아갈 때만 재정의 설정으로 Runtime을 유지하고 `--record-recovery-pause`의 출력을 복구 로그에 저장하세요.

[이전 버전 마이그레이션 및 특수 복구](/ko/docs/reference/#旧版からの移行と特殊復旧)와 [업데이터 구현 규격 및 보관 정책](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)도 참고하세요.
