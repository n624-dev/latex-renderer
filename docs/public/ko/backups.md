---
slug: backups
category: 자체 호스팅
title: 백업 생성, 검증 및 복구
description: 정기 백업과 업데이트 복구 지점을 구분하고 백업을 검증한 뒤 데이터를 복구합니다.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "eba301994261"
translatedFrom: "264d62cac203"
---

## 백업에 포함되는 내용 {#何が保存されるか}

정기 백업에는 장기 보관된 PDF와 SVG 원본도 포함됩니다. 운영 중인 파일을 삭제해도 기존 백업에는 만료될 때까지 남습니다.

| 종류 | 포함 항목 | 용도 |
| --- | --- | --- |
| **정기 백업** | SQLite 데이터베이스와 유효한 버전, 초안, 처리 중인 미리 보기가 참조하는 입력 ZIP, 프로젝트에서 장기 보관하는 PDF와 SVG | DB, 저장된 프로젝트, 편집 중인 문서 보호 |
| **업데이트 복구 지점** | 업데이트 직전의 SQLite, 애플리케이션 저장소 전체, 업데이트 전 버전 정보 | 업데이트 실패 조사 및 이전 상태 복구 |
| **별도의 호스트 설정 백업** | `/etc/latex-renderer/` 등의 구성 파일, 개인 키, TLS 인증서, Akebi 상태 등 | 서버 장애 후 호스트 재구축 |

- 복원 미리보기의 `finalFiles`는 각 파일을 한 번만 집계합니다.
- 정기 백업에서 복구한 뒤 프로젝트를 편집기에서 열어 미리 보기를 다시 생성합니다. 임시 작업의 결과 파일과 작업 캐시는 정기 백업 대상에서 제외됩니다.
- 호스트 설정, 인증서, 백업 복호화 키(age identity)는 별도로 보관합니다. **암호화 백업과 복호화 키를 다른 안전한 장소에 보관하여 한 번의 장애로 둘 다 잃지 않도록 하세요.**

## 수동 백업 만들기 {#手動で作成する}

1. 소유자로 로그인하여 **[관리 → 백업](/admin/backups/)**을 엽니다.
2. **백업 생성**을 선택하고 확인합니다. **최신 백업**에서 시각과 크기를 확인합니다.
3. 서버에 복호화 키가 있으면 기본적으로 새 백업을 자동으로 검증합니다. 다시 검증하려면 **최신 백업 검증**을 선택합니다. **마지막 검증 성공 시각**에서 검증 시각을 확인합니다. **저장된 백업**에서 **검증 완료**로 표시된 백업의 생성 시각을 확인합니다.
4. **다음 정리**에서 삭제할 백업의 날짜를 확인합니다. 한도를 저장하기 전에 **삭제할 백업**과 **보관할 백업**의 날짜를 확인합니다.

### 명령줄에서 생성 및 검증 {#コマンドで作成-検証する}

클라이언트에 소유자의 Admin API 키를 설정한 뒤 백업을 요청합니다.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

관리 페이지와 터미널에서 systemd가 예약한 다음 백업, 검증 및 시스템 정리 시간을 확인할 수 있습니다. [v1.12.2 Stable 이후 권한 변경](/ko/docs/updates/#permission-changes)

소유자는 백업 화면과 미해결 알림에서 실패 사유를 확인할 수 있습니다. 다음 백업이 대기 중이거나 실행 중이어도 이전 실패가 표시되며 성공하면 사라집니다. 다음 자동 실행 시각은 확인된 경우에만 표시됩니다.

| 필드 | 의미 |
| --- | --- |
| `insufficient_space` | 여유 공간이 부족했습니다. |
| `timeout` | 백업 시간이 초과되었습니다. |
| `mismatch` | 비교한 내용이 일치하지 않았습니다. |
| `key` | 백업 키에 문제가 있었습니다. |
| `conflict` | 다른 작업과 충돌했습니다. |
| `data_growth` | 백업 중에 데이터가 늘어났습니다. |
| `other` | 다른 이유로 백업에 실패했습니다. |

다시 검증하려면 `n624-latex admin backup verify`를 실행합니다. `n624-latex admin backup status`의 `latestVerification`에서 파일 이름과 시각을 확인하세요. 서버는 백업을 `BACKUP_DIRECTORY`에 저장하며 기본값은 `/var/lib/latex-renderer/backups`입니다. `backup` 명령이 없는 이전 클라이언트에서는 위의 관리 페이지를 사용하세요.

서버 설정의 **용량 및 시간 제한** 항목에서 매일 02:15(기본값), 12시간마다 02:15와 14:15, 매주 일요일 02:15 중에서 선택합니다. 모든 시각은 서버의 시간대를 따릅니다.

처음 설치할 때 설정 마법사에서 첫 백업을 만들 수 있으며, 백업 크기와 여유 공간에 따라 보관 한도가 제안됩니다. 한도와 삭제 목록을 검토하고 확정하면 정리가 활성화됩니다. 설정을 먼저 마치고 나중에 이 단계로 돌아올 수도 있습니다. 비대화형 설치에서는 [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention)을 사용하세요.

`n624-latex admin backup retention`은 설정된 일정, 제안 한도, 현재 로컬 보관 계획을 표시합니다. `--max-age-days`, `--max-generations`, `--max-total-bytes`를 함께 지정하면 삭제 목록과 경고를 미리 볼 수 있습니다. 검토한 뒤 `backup retention set`에 같은 한도, 반환된 `previewToken`을 지정한 `--preview-token`, `--reason`, `--yes`를 전달합니다. 업그레이드 후에는 기존 보관 정책도 이 확정을 기다립니다. 확정하면 즉시 정리하고, 이후 백업에 성공할 때마다 정리합니다. 최신 아카이브와 복원 검증에 성공한 최신 아카이브는 보호됩니다. 업로드한 사본에는 저장 위치의 보관 정책이 적용됩니다.

다른 작업을 위해 여유 공간을 남기려면 서버 설정에서 **용량 및 시간 제한** → **고급 설정**을 열고 백업 작업 영역과 저장 위치에 남길 공간을 바이트로 지정합니다. 둘 다 기본값은 `0`이며 백업에 필요한 예상 공간에 더해집니다. 두 위치가 같은 파일 시스템에 있으면 두 예상 공간을 합하고 더 큰 예약값을 사용합니다. 설정은 다음 백업부터 적용됩니다. 해당하는 `sudo n624-latex server config` 설정은 [서버 설정 참조](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings)를 확인하세요.

### 다른 호스트에서 검증 {#別のホストで検証する}

1. 생성한 `.tar.age` 아카이브를 검증용 Linux 호스트로 복사합니다. GNU `tar`, `age`, `node:sqlite`를 사용할 수 있는 Node.js 24 또는 26, 복호화 키를 준비합니다. 장기 보관 시 아카이브와 키를 따로 보관합니다.
2. [수동 다운로드 및 검증 절차](/ko/docs/self-hosting/#v1-6-9をダウンロードして検証)로 백업을 만든 애플리케이션 버전에 맞는 서버 배포본을 받아 압축을 풉니다. 해당 버전에 맞게 `version=`과 `asset=`을 설정합니다. `release_dir`에 압축을 푼 디렉터리를 지정하고 배포본의 스크립트를 실행합니다.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

`restore_test.completed`가 표시되면 검증이 끝난 것입니다. 테스트는 임시 공간에 푼 SQLite와 입력 ZIP의 무결성을 검사합니다. 최근 백업에서는 `application.version`과 `application.commit`으로 백업을 만든 버전을 확인할 수 있습니다. `application: null`인 이전 백업은 생성 당시 사용한 버전을 자체 기록에서 확인하세요. 외부 저장소에 보관한 백업도 그 위치에서 꺼내 검증할 수 있습니다.

- `projectFinalArtifactCount` — 프로젝트에서 장기 보관하는 PDF와 SVG

## v1.7.2 복사본 저장 {#save-172}

처음 v1.7.3으로 업데이트한 후 다음 단계로 넘어가기 전에 검증된 v1.7.2 복구 지점을 자동 삭제 대상이 아닌 위치에 복사하세요. 기본 보존 개수는 두 개입니다. `POINT_ID` 대신 `release.version = 1.7.2`의 ID를 입력하세요.

```sh
sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status
id=POINT_ID
src=/var/lib/latex-renderer-update-recovery/points/$id
sudo jq -e '.release.version == "1.7.2" and .storageIncluded' "$src/summary.json" &&
  dst=$(sudo mktemp -d /root/recovery-1.7.2.XXXXXX) &&
  sudo cp "$src/recovery.tar.age" "$src/summary.json" "$dst/" &&
  sudo cmp "$src/recovery.tar.age" "$dst/recovery.tar.age" &&
  sudo cmp "$src/summary.json" "$dst/summary.json" &&
  echo "$dst"
```

## 업데이트 실패 후 복구 지점 확인 {#更新失敗後の復旧点を確認する}

애플리케이션 업데이트에 실패한 뒤 `RECOVERY_REVIEW_REQUIRED`가 표시되면 관리자 권한으로 복구 지점 상태를 확인합니다.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　이전 버전에서 상태 확인
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (사전 점검 전)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. 복구 지점 ID(`POINT_ID`), 애플리케이션과 업데이터 버전, DB 스키마, 실행 중인 서비스를 대조합니다. 데이터 복구가 필요하다면 먼저 아카이브와 현재 설정을 별도 위치에 보존합니다.
2. 조사를 마치고 데이터 복원이 필요 없으며 이 복구 지점의 보호를 해제해도 된다고 판단한 경우에만 `acknowledge`를 실행합니다.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (사전 점검 전)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge`는 복구 검토를 종료하고 조건이 맞으면 서비스를 재개합니다. 데이터를 되돌려야 한다면 복구 지점을 보호한 채 다음 절차를 따릅니다.

## 데이터 복구 {#データを復旧する場合}

**백업 복원**

`sudo n624-latex server setup --cui`

신뢰할 수 있는 위치에서 가져온 로컬 아카이브만 사용하세요. `age`로 복호화하고 무결성을 확인해도 누가 만들었는지는 알 수 없습니다.

데이터베이스, 계정, 작업 및 입력을 교체합니다. 이후 변경 사항과 백업에 없는 파일이 사라집니다. 서버에서 같은 버전의 로컬 백업 이름을 지정하세요. `lostOrChanged` 를 확인한 뒤 ID를 `approval` 값으로 바꾸세요. 중단 후에는 `recover` 를 실행하세요. 잠금을 해제하기 전에 접근 권한을 확인하세요.

`server restore`는 데이터베이스와 같은 백업에서 검증한 등록 글꼴로 `storage/fonts/`를 교체합니다. 글꼴이 없는 이전 백업은 미리 보기에 `restoreFonts: false`가 표시되며 현재 글꼴이 유지됩니다.

복원 결과에 `fontsourcePaused: true`가 표시되면 최초 검사 기록이 일부 누락되었을 수 있습니다. Fontsource 다운로드와 업데이트만 일시 중지됩니다. 복원한 글꼴과 문서는 계속 사용할 수 있습니다.

백업 이후 생성된 기록이 누락되었을 수 있습니다. 특정 버전의 파일에 남은 기록이 없으면 다음에 검사를 통과한 다운로드가 첫 다운로드로 처리됩니다. 남은 해시값은 모두 계속 일치해야 합니다.

관리 화면의 [글꼴](/admin/fonts/)에서 저장된 파일을 검사하거나 `n624-latex admin system preview-fontsource` 명령을 실행하세요. 검사를 통과하면 같은 인터페이스에서 한 번만 확인하세요. CLI에서는 반환된 토큰을 `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` 명령에 넣으세요. 불일치하면 확인할 수 없습니다.

`BACKUP_INPUT_UNAVAILABLE` — 백업에 입력 파일이 없어 작업이 취소되었습니다.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

백업 이후의 변경 사항은 사라집니다. 이 릴리스에서는 애플리케이션만 이전 버전으로 되돌릴 수 없습니다. 데이터를 되돌리려면 먼저 검증용 호스트에서 연습하세요.

1. **대상 확인과 현 상태 보존.** 복구할 백업과 해당 DB 스키마에 맞는 애플리케이션 버전을 확인합니다. 운영 작업 전에 현재 DB, 저장소, 설정도 별도 위치에 보관합니다.
2. **서비스 중지.** 업데이트와 정기 정리를 피하기 위해 공유 관리 잠금을 확보한 상태에서 DB나 저장소에 쓰는 모든 서비스 및 타이머를 중지합니다.
3. **압축 해제와 검증.** 비어 있는 비공개 작업 디렉터리에 아카이브를 복호화하고 풀어 무결성을 검사합니다. 업데이트 복구 지점을 쓰는 경우 root가 관리하는 `summary.json`과 내부 매니페스트도 대조합니다.
4. **동일 시점으로 복구.** SQLite와 입력, 결과 저장소를 반드시 **같은 복구 시점**에 맞춰 배치합니다. 정기 백업에서는 복구한 DB가 지정하는 검증된 `storage_key`에 해당 입력 ZIP을 둡니다. 애플리케이션 버전, 설정 파일, 소유권, 권한도 맞춥니다. `projectFinalArtifacts`의 각 파일은 저장소 루트 아래의 검증된 `storagePath`에 복원합니다.
5. **등록 글꼴 복원.** `manifest.fonts`의 각 글꼴을 저장소 루트 기준으로 검증된 `storagePath`에 복원합니다. 소유자와 권한은 저장소의 다른 파일과 동일하게 설정합니다. 글꼴이 없는 이전 백업을 복원할 때는 `storage/fonts/`를 그대로 둡니다.
6. **시작과 확인.** 서비스를 시작해 로그인, 저장 프로젝트 재변환, 결과 다운로드, 새 백업 실행을 점검합니다. 감사 로그 출력 위치가 맞지 않아 내보내기가 중단됐다면 [감사 로그 복구](/ko/docs/reference/#監査ログの復旧)를 따르세요.

자세한 내용은 [운영 백업 형식과 검사 조건](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries), [업데이트 복구 지점 설계](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md)를 참고하세요.

## 티켓 서명 키 {#ticket-keys}

복원 시 대상 서버의 키를 유지하고 두 데이터베이스 중 더 늦은 폐기 만료일을 적용합니다.
