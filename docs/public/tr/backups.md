---
slug: backups
category: Kendi sunucunuzda barındırma
title: Yedek oluşturma, doğrulama ve geri yükleme
description: Düzenli yedeklerle güncelleme kurtarma noktalarını karşılaştırın, arşivi doğrulayın ve verileri geri yükleyin.
navOrder: 69
updated: "2027-01-01"
since: "v1.3.6"
revision: "b44ff23d9bb9"
translatedFrom: "264d62cac203"
---

## Neler kaydedilir {#何が保存されるか}

Zamanlanmış yedekler uzun süre saklanan özgün PDF ve SVG dosyalarını içerir. Çalışma dosyaları silinse de mevcut yedeklerde süre dolana kadar kalır.

| Tür | İçerik | Amaç |
| --- | --- | --- |
| **Düzenli yedek** | SQLite veritabanı ve etkin revizyonların, taslakların veya oluşturulmakta olan önizlemelerin başvurduğu girdi ZIP’leri, projelerde süresiz saklanan PDF ve SVG dosyaları | Veritabanını, projeleri ve düzenlenen belgeleri koruma |
| **Güncelleme kurtarma noktası** | Güncellemeden hemen önceki SQLite, tüm uygulama depolaması ve önceki sürüm bilgileri | Hataları inceleme ve önceki durumu geri yükleme |
| **Ayrı ana makine yapılandırma yedeği** | `/etc/latex-renderer/` gibi dosyalar, özel anahtarlar, TLS sertifikaları ve Akebi durumu | Arıza sonrası ana makineyi yeniden kurma |

- Geri yükleme önizlemesinde `finalFiles` her dosyayı yalnızca bir kez sayar.
- Düzenli bir yedeği geri yükledikten sonra önizlemeyi yeniden oluşturmak için projeyi düzenleyicide açın. Geçici işlerin çıktıları ve çalışma önbellekleri yedeğe dahil edilmez.
- Yapılandırmayı, sertifikaları ve şifre çözme anahtarını (age kimliği) ayrıca koruyun. **Aynı olayda ikisini birden kaybetmemek için şifrelenmiş yedekleri ve anahtarı ayrı güvenli yerlerde saklayın.**

## Elle yedek oluşturma {#手動で作成する}

1. Sahip olarak giriş yapıp **[Yönetim → Yedeklemeler](/admin/backups/)** bölümünü açın.
2. **Yedekleme oluştur** seçeneğini kullanıp onaylayın. **Son yedek** satırında zamanı ve boyutu kontrol edin.
3. Sunucuda şifre çözme anahtarı varsa varsayılan olarak her yeni yedek otomatik doğrulanır. Yeniden doğrulamak için **Son yedeklemeyi doğrula** seçeneğini kullanın. Saati **Son başarılı doğrulama** satırında görebilirsiniz. **Kayıtlı yedekler** bölümünde **Doğrulandı** durumundaki yedeğin oluşturulma tarihini kontrol edin.
4. **Sonraki temizlik** bölümünde silinecek yedeklerin tarihlerini inceleyin. Sınırları kaydetmeden önce **Silinecek yedekler** ve **Saklanacak yedekler** bölümlerindeki tarihleri kontrol edin.

### Komut satırından oluşturma ve doğrulama {#コマンドで作成-検証する}

İstemcinizde bir sahibin Admin API anahtarını ayarlayın, ardından yedeği isteyin.

```sh
n624-latex admin backup create
n624-latex admin backup status
```

Yönetim sayfası ve terminal, systemd tarafından planlanan sonraki yedekleme, doğrulama ve sistem temizliği saatlerini gösterir. [v1.12.2 Stable sonrasındaki izin değişiklikleri](/tr/docs/updates/#permission-changes)

Sahipler nedeni yedekleme sayfasında ve açık bildirimlerde görür. Sonraki işlem beklerken ve çalışırken hata görünür kalır. Başarılı yedeklemeden sonra kaybolur. Sonraki otomatik başlangıç zamanı yalnızca biliniyorsa gösterilir.

| Alan | Anlamı |
| --- | --- |
| `insufficient_space` | Yeterli boş alan yoktu. |
| `timeout` | Yedekleme zaman aşımına uğradı. |
| `mismatch` | Karşılaştırmada bir uyuşmazlık bulundu. |
| `key` | Yedekleme anahtarında bir sorun oluştu. |
| `conflict` | Yedekleme başka bir işlemle çakıştı. |
| `data_growth` | Yedekleme sırasında veri miktarı arttı. |
| `other` | Yedekleme başka bir nedenle başarısız oldu. |

Yeniden doğrulamak için `n624-latex admin backup verify` komutunu çalıştırın. `n624-latex admin backup status` ile `latestVerification` içindeki dosya adını ve saati denetleyin. Sunucu yedeği `BACKUP_DIRECTORY` dizinine kaydeder. Varsayılan değer `/var/lib/latex-renderer/backups` dizinidir. `backup` komutu bulunmayan eski istemcilerde yukarıdaki yönetim sayfasını kullanın.

Sunucu kurulumunun **Kapasite ve zaman limitleri** bölümünde her gün 02:15 (varsayılan), 12 saatte bir 02:15 ve 14:15 ya da her pazar 02:15 seçeneklerinden birini seçin. Tüm saatler sunucunun saat dilimine göredir.

İlk kurulumda sihirbaz ilk yedeği oluşturabilir ve boyutuyla boş alana göre saklama sınırları önerebilir. Temizliği etkinleştirmek için sınırları ve silinecekler listesini gözden geçirip onaylayın. Kurulumu bitirip bu adıma daha sonra da dönebilirsiniz. Etkileşimsiz kurulumda [`sudo n624-latex server config backup-retention`](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#confirming-first-install-backup-retention) komutunu kullanın.

`n624-latex admin backup retention` ayarlı zamanlamayı, önerilen sınırları ve geçerli yerel saklama planını gösterir. Silinecekler listesini ve uyarıları önizlemek için `--max-age-days`, `--max-generations` ve `--max-total-bytes` seçeneklerini birlikte verin. İnceledikten sonra `backup retention set` komutunu aynı sınırlar, dönen `previewToken` değerini içeren `--preview-token`, `--reason` ve `--yes` ile çalıştırın. Yükseltmeden sonra mevcut ilkeler de bu onayı bekler. Onay, temizliği hemen ve sonrasında her başarılı yedeklemenin ardından yapar. En yeni arşiv ile geri yüklemesi doğrulanmış en yeni arşiv korunur. Yüklenen kopyalar kendi saklama ilkelerine uyar.

Diğer işler için boş alan bırakmak istiyorsanız sunucu kurulumunda **Kapasite ve zaman limitleri** → **Gelişmiş Ayarlar** bölümünü açın ve yedekleme çalışma alanı ile hedefi için ayrılacak alanı bayt olarak girin. İkisinin de varsayılanı `0` değeridir ve tahminî yedek alanına eklenir. İki konum aynı dosya sistemindeyse denetim iki tahmini toplar ve büyük olan ayrılmış alanı kullanır. Ayarlar bir sonraki yedeklemeden itibaren geçerlidir. Karşılık gelen `sudo n624-latex server config` ayarları için [sunucu yapılandırma başvurusuna](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings) bakın.

### Başka bir ana makinede doğrulama {#別のホストで検証する}

1. `.tar.age` dosyasını doğrulama için bir Linux makinesine kopyalayın. GNU `tar`, `age`, `node:sqlite` destekli bir Node.js sürümü (24 veya 26) ve şifre çözme anahtarını hazırlayın. Uzun süreli saklama için arşivi ve anahtarı ayrı yerlerde tutun.
2. Yedeği oluşturan sürüme karşılık gelen [sunucu dağıtımını indirin, doğrulayın ve çıkarın](/tr/docs/self-hosting/#v1-6-9をダウンロードして検証). `asset=` değerini `version=` ile eşleştirin. İlk `version=` içinde sürümü belirtin, `release_dir` değerini çıkarılan klasöre ayarlayıp dağıtımın betiğini çalıştırın.

```bash
release_dir=/path/to/verified-release
BACKUP_AGE_IDENTITY_FILE=/path/to/age-identity \
  node "$release_dir/deploy/scripts/restore-test.mjs" /path/to/backup.tar.age
```

`restore_test.completed` iletisi doğrulamanın bittiğini gösterir. Test, geçici alana çıkarılan SQLite ve girdi ZIP’lerinin tutarlılığını denetler. Yeni yedeklerde `application.version` ve `application.commit`, yedeği oluşturan sürümü gösterir. `application: null` içeren eski yedeklerde o sırada kullanılan sürümü kendi kayıtlarınızdan bulun. Harici bir yedeği de saklandığı yerden geri alarak doğrulayabilirsiniz.

- `projectFinalArtifactCount` — projelerde süresiz saklanan PDF ve SVG dosyaları

## v1.7.2 Kopyasını kaydet {#save-172}

İlk olarak v1.7.3 sürümüne güncelledikten sonra devam etmeden önce doğrulanmış v1.7.2 kurtarma noktasını otomatik temizleme kapsamı dışına kopyalayın. Varsayılan olarak iki nokta tutulur. `POINT_ID` yerine `release.version = 1.7.2` için gösterilen kimliği yazın.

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

## Hata sonrasında kurtarma noktasını inceleme {#更新失敗後の復旧点を確認する}

Başarısız bir güncelleme sonrası `RECOVERY_REVIEW_REQUIRED` görünürse yönetici ayrıcalıklarıyla kurtarma noktasının durumunu denetleyin.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery status
```

> [!DETAILS] 履歴資料　Önceki sürümlerde duruma bakma
>
> v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Ön kontrolden önce)
>
> `sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs status`

1. Nokta kimliğini (`POINT_ID`), uygulama ve güncelleyici sürümlerini, veritabanı şemasını ve çalışan hizmetleri karşılaştırın. Veriler geri yüklenecekse önce arşivi ve geçerli yapılandırmayı başka bir yerde koruyun.
2. `acknowledge` komutunu ancak inceleme sonucunda verilerin geri yüklenmesi gerekmediğini ve noktanın korumasının kaldırılabileceğini doğruladıktan sonra çalıştırın.

**APT**

```sh
sudo /usr/bin/n624-latex server recovery acknowledge POINT_ID
```

**v1.7.2–v1.7.3, v1.7.4–v1.7.8 (Ön kontrolden önce)**

`sudo /usr/local/bin/node /usr/local/libexec/latex-renderer-update-recovery.mjs acknowledge POINT_ID`

`acknowledge` incelemeyi tamamlar ve koşullar karşılanıyorsa hizmetleri sürdürür. Verileri geri yükleyecekseniz noktayı korumalı bırakıp aşağıdaki işleme geçin.

## Verileri geri yükleme {#データを復旧する場合}

**Yedeği geri yükle**

`sudo n624-latex server setup --cui`

Yalnızca güvenilir bir konumdan alınmış yerel bir arşiv kullanın. `age` ile şifreyi çözmek ve bütünlüğü doğrulamak, arşivi kimin oluşturduğunu kanıtlamaz.

Veritabanı, hesaplar, işler ve girdiler değiştirilir. Sonraki değişiklikler ve yedekte olmayan dosyalar kaybolur. Sunucuda aynı sürüme ait yerel yedeğin adını girin. `lostOrChanged` alanını kontrol edip `ID` yerine `approval` değerini yazın. Kesinti sonrası `recover` çalıştırın. Kilidi kaldırmadan önce erişimi kontrol edin.

`server restore`, `storage/fonts/` dizinini veritabanıyla aynı yedekteki doğrulanmış kayıtlı yazı tipleriyle değiştirir. Eski yedekte yazı tipi yoksa önizlemede `restoreFonts: false` görünür ve mevcut yazı tipleri korunur.

Sonuçta `fontsourcePaused: true` görünüyorsa ilk denetim kayıtlarından bazıları eksik olabilir. Yalnızca Fontsource indirmeleri ve güncellemeleri duraklatılır. Geri yüklenen yazı tiplerini ve belgeleri kullanmaya devam edebilirsiniz.

Yedeklemeden sonra oluşturulan kayıtlar eksik olabilir. Bir dosya sürümünün kaydı kalmadıysa denetimden geçen bir sonraki indirme ilk indirme sayılır. Kalan tüm özet değerleri yine eşleşmelidir.

Yönetimde [Yazı tipleri](/admin/fonts/) bölümünden kayıtlı dosyaları denetleyin veya `n624-latex admin system preview-fontsource` komutunu çalıştırın. Denetim başarılı olursa aynı arayüzde bir kez onaylayın. Komut satırında döndürülen belirteçle `n624-latex admin system confirm-fontsource --preview-token TOKEN --yes` komutunu kullanın. Uyuşmazlık varsa onay verilemez.

`BACKUP_INPUT_UNAVAILABLE` — Girdisi yedekte bulunmadığı için iş iptal edildi.

```sh
sudo n624-latex server restore preview ARCHIVE.tar.age
sudo n624-latex server restore apply ARCHIVE.tar.age --approval ID
sudo n624-latex server restore recover
```

---

Yedekten sonraki değişiklikler kaybolur. Bu sürümde yalnızca uygulamayı geri alamazsınız. Üretimden önce bir test makinesinde geri yüklemeyi deneyin.

1. **Hedefi belirleyip mevcut durumu koruyun.** Arşivi ve şemasıyla uyumlu uygulama sürümünü belirleyin. Üretime müdahale etmeden önce mevcut veritabanını, depolamayı ve yapılandırmayı ayrıca saklayın.
2. **Hizmetleri durdurun.** Güncelleme ve temizlikle çakışmayı önlemek için paylaşılan yönetim kilidi altında veritabanına veya depolamaya yazan tüm hizmet ve zamanlayıcıları durdurun.
3. **Çıkarıp doğrulayın.** Arşivin şifresini çözün, boş ve özel bir klasöre çıkarıp bütünlüğünü doğrulayın. Güncelleme noktası kullanıyorsanız root tarafından yönetilen `summary.json` ile iç bildirimi de karşılaştırın.
4. **Tek bir zamana geri dönün.** SQLite ile girdi ve çıktı depolaması **aynı kurtarma noktasından** olmalıdır. Düzenli yedekte her ZIP’i geri yüklenen veritabanının gösterdiği doğrulanmış `storage_key` konumuna yerleştirin. Uygun sürümleri, yapılandırma dosyalarını, sahipleri ve izinleri kullanın. `projectFinalArtifacts` içindeki her dosyayı depolama köküne göre doğrulanan `storagePath` yoluna geri yükleyin.
5. **Kayıtlı yazı tiplerini geri yükleyin.** `manifest.fonts` listesindeki her yazı tipini depolama köküne göre doğrulanmış `storagePath` yoluna geri yükleyin. Depolamadaki diğer dosyalarla aynı sahip ve izinleri ayarlayın. Yazı tipi içermeyen eski yedeklerde `storage/fonts/` dizinini değiştirmeyin.
6. **Başlatıp doğrulayın.** Girişi, kayıtlı proje dönüştürmeyi, çıktı indirmeyi ve yeni yedek almayı deneyin. Denetim dışa aktarımı konum uyuşmazlığıyla durursa [denetim günlüklerini kurtarma](/tr/docs/reference/#監査ログの復旧) adımlarını izleyin.

[İşletim yedeklerinin biçimi ve denetimleri](https://github.com/n624-dev/latex-renderer/blob/main/OPERATIONS.md#backup-and-restore-boundaries) ile [güncelleme kurtarma noktalarının tasarımına](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md) bakın.

## Bilet imzalama anahtarları {#ticket-keys}

Geri yükleme, hedef sunucunun anahtarlarını ve iki veritabanındaki daha geç iptal bitiş tarihini korur.
