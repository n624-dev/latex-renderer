---
slug: server-setup
category: Kendi sunucunuzda barındırma
title: Sunucu kurulum sihirbazı
description: Hazırlanmış sunucuda kimlik doğrulamayı, HTTPS’yi ve çalıştırma sınırlarını tarayıcıdan veya terminalden ayarlayın.
navOrder: 64
updated: "2027-01-02"
since: "v1.4.0"
revision: "f2aff267c55a"
translatedFrom: "8f4209d9a7de"
---

## Yöntem seçimi {#どの手順を使うか}

Yeni bir kurulum için [sunucuyu hazırlayın](/tr/docs/self-hosting/#準備するもの) ve sihirbazı bir **tarayıcıda** açın. Mevcut kurulumda aynı sihirbazla oturum açma yöntemini ve çalıştırma sınırlarını değiştirebilirsiniz.

- Gerekli paketleri ve boş alanı denetlemek için sunucuda `sudo /usr/bin/n624-latex server setup --plan` çalıştırın. Bildirilen eksikleri giderip denetimi tekrarlayın.
- İlk kurulum beş adımdan oluşur. Kurulumdan sonra genel bakışta durumu kontrol edin ve ayarları birer grup halinde uygulayın. Ağ ve HTTPS ayarlarını doğrudan açmak için `--ingress` kullanın. Otomatik kontroller oturumu uzatmaz. 10 dakika işlem yapılmazsa veya toplam 30 dakika geçerse oturum kapanır.
- Asgari kurulumlu bir makinede Docker eksik çekirdek modülleri bildirirse yönergeleri izleyip yeniden deneyin. Örneğin `nf_tables` gerekiyorsa bir yönetici `sudo modprobe nf_tables` çalıştırmalıdır.

## Tarayıcıda açma {#ブラウザで開く}

Root olmayan dağıtım hesabıyla SSH üzerinden bağlanıp aşağıdaki komutu çalıştırın. **Kurulum bitene kadar terminali açık tutun.**

```sh
sudo /usr/bin/n624-latex server setup --web
```

1. İlk kurulumda hazırlık işlemlerini inceleyip devam etmek için `PREPARE` yazın. İmzalı sürümün indirilmesini, hizmetlerin hazırlanmasını ve ilk TeX ortamının oluşturulup doğrulanmasını bekleyin.
2. Terminalde tek kullanımlık URL’yi bulun. **5 dakika** geçerlidir.
3. Sunucuda açın veya bilgisayarınızdan aynı bağlantı noktasına ulaşmak için **SSH port yönlendirmesi** kullanın. Gösterilen port `41234` ise şu komutu ayrı bir yerel terminalde çalıştırın ve sihirbazın verdiği URL’yi tarayıcıda açın.

```bash
ssh -N -L 127.0.0.1:41234:127.0.0.1:41234 admin@latex.example.com
```

> [!WARNING]
> Kurulum URL’sini paylaşmayın, portunu internete veya bir ters vekile açmayın.

## Ayarları inceleme ve uygulama {#プレビューから適用まで}

1. **Erişim ve oturum açma yöntemini seçin.** Yeni kurulumda HTTPS’yi ve ilk sahibi ayarlayın. Parolaları ve OIDC istemci sırlarını bunlara ayrılmış gizli alanlara girin.
2. **Önizlemeyi inceleyin.** Herkese açık URL’yi ve giriş yöntemini doğrulayın. Yöntemi değiştirirken hâlâ giriş yapabiliyorken yeni yöntem için sahip kimliğini hazırlayın.
3. **Değişiklikleri uygulayın.** Hizmetlerin başlamasını veya yeniden başlatılmasını bekleyin.
4. **Giriş yapıp PDF oluşturun.** [Kurulumu doğrulamak](/tr/docs/self-hosting/#導入完了の確認) için başka bir tarayıcı penceresi kullanın.

Yeni kurulumda hem parola hem OIDC etkinse önce sahibi parolayla kaydedin ve OIDC’nin `issuer` ile `subject` değerlerini o hesaba ekleyin. Çalıştırma sınırlarında başlatma eşiği iş başlamadan önce gereken boş RAM’i, çalışma sırasındaki sınır ise kapsayıcının kullanabileceği RAM’i gösterir.

Varsayılan olarak Access için açık, OIDC için kapalıdır. `authentication.accessRequestsEnabled` (Cloudflare Access), `authentication.oidc.requestsEnabled` (OIDC). Onay yalnızca doğrulanmış kimliği bağlar. İstek aynı kaynaktan gelmelidir ve oturum oluşturmaz.

Sihirbaz denetim günlüğüne yazılamadığı uyarısını verirse işlemin sonucunu kontrol edin. Kayıt hatası uygulanmış değişiklikleri geri almaz.

Kurulu bağımsız sunucuda tarayıcının genel bakış sayfasından veya terminal menüsünden **Kurulum sihirbazının yönettiği HTTPS yapılandırmasını güncelle** seçeneğini açın. Özel Nginx yapılandırmasının yönetimi doğrulanırsa güncellemeleri kapatıp yeniden açabilirsiniz. Kaydı olmayan eski dosyalar için tam eşleşme ve bir defalık yönetici onayı gerekir. Dosyayı kendiniz yönetiyorsanız onaylamayın. Seçiminiz gelecek güncellemeler için kaydedilir. Çalışan Nginx yapılandırması değişmez.

[Admin Web](/admin/system/) — **HTTPS yapılandırma yönetimi**

`n624-latex admin system status --json` HTTPS yönetim durumunu gösterir. Güncelleme yardımcısı geçerli durumu doğrulayamazsa `unavailable` görünür. `managed` tek başına otomatik güncellemelere izin vermez. Kendi proxy sunucunuzu ayrı yönetmeye devam edin.

- Sunucuda ilkeyi kontrol edin — `sudo n624-latex server config ingress-policy status --format text`
- Kurulum kesildiyse kontrol edin — `sudo n624-latex server config status`
- Yalnızca kurulum kurtarma gerektiriyorsa — `sudo n624-latex server config recover`

Yeniden yükleme bekliyorsa veya kayıtlar çakışıyorsa durun ve kayıtları yerel inceleme için saklayın.

## Kesilen bir değişikliği inceleme {#中断した変更を確認する}

- Değişiklikler uygulanmaya başladıktan sonra bağlantı kesilirse önce aynı işlemin sonucunu kontrol edin.
- Sihirbaz süreci sona erdiyse aynı hedef için yeniden başlatıp web’de **Recover**, terminalde **`RECOVER`** seçin. Bir sahip zaten kayıtlıysa sihirbaz bu kaydı kullanıp onaya kadar ilerler. Bu yapılandırma kurtarma işlemi eski bir veritabanı yedeğini geri yüklemez.
- Kurtarma dosyaları TLS veya OIDC sırları içerebilir. Bunları elle düzenlemeyin. Yardım isterken yalnızca gösterilen hata kodunu ve aşamayı paylaşın.

## Terminalde açma {#端末で開く}

```sh
sudo /usr/bin/n624-latex server setup --cui
```

Bir kategori açın ve değiştirmek istediğiniz ayarları seçin. Değeri korumak için Enter’a basın. Değişiklikleri incelemek için menüye dönün. Otomatik LAN HTTPS’yi ağ ve HTTPS kategorisinden seçin.

İlk kurulumda gereksinimler ve boş alan gösterilir. Aracıyı kaydedebilir veya bu adımı atlayabilirsiniz. Kurulu sunucuda durumu ve güncelleme sonrası kurtarmayı kontrol edin, aracıyı yönetin veya yerel kurtarmayı seçin. `APPLY` yazmadan önce hedefi kontrol edin. Tüm harici anahtarları iptal etmek işleme anahtarlarını da devre dışı bırakır. Nedenleri ve sonuçları görmek için `n624-latex admin` içinde `tex` → `history` seçin.

Terminalde `config apply`, HTTPS aktarıcısı değişiklikleri ve bilet anahtarlarını yenileme veya kaldırma için `--approval` seçeneğini atlayabilirsiniz. Planı kontrol edip uygulamak için `y` yazın. `restore apply` için yedeğin tam adını girin.

Geri yükleme kesilirse liste yüklenemese bile geri yükleme menüsünde `RECOVER` seçeneğini seçin ve onaylamak için `RECOVER` yazın.

### Etkileşimsiz kurulum {#non-interactive-server-settings}

İlk kurulumda özel HTTPS veya Cloudflare seçmek ve kimlik doğrulama, yayın, sınırlar ya da boşta kalma ayarlarını değiştirmek için bu komutları kullanın. Şemayı, değişiklikleri ve etkilerini inceleyin. Dönen kimliği `approval` değişkenine kaydedip aynı değişikliği uygulayın.

[İlk kurulumda](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#initial-installation-and-ingress) (`--scope initial`) `--reason` seçeneğini kullanmayın. Bu örnek, mevcut bir sunucudaki kuyruk sınırını değiştirir.

```sh
sudo n624-latex server config schema
sudo n624-latex server config preview --scope existing --set runtime.maxQueueLength=70
sudo n624-latex server config apply --scope existing --approval "$approval" --set runtime.maxQueueLength=70 --reason "Queue capacity review"
```

Varsayılan biçim JSON’dur. Tablolar için `--format text` kullanın. Çıkış kodları başarı için 0, hatalı girdi veya onay için 2, kimlik doğrulama veya izin sorunlarında 3, işlem hatasında 4, kurtarma gerektiğinde 5’tir. Kesintiden sonra `server config status` ile kontrol edin ve gerekirse `server config recover` kullanın. Yöntemi değiştirmeden önce sahibi `server auth prepare-owner` ile hazırlayın. Gizli değerleri standart girdi ya da özel dosyalarla aktarın. [İlk kurulum, gizli girdiler ve JSON sözleşmesi](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md#non-interactive-server-settings).

### Etkileşimli oturum açma kurtarma {#interactive-auth-recovery}

OIDC durumunu `server auth oidc status` ile kontrol edin. Terminalde, sahibin yeni oturumunu onaylamak için `server auth oidc confirm --owner-id ID` veya önceki yerel kopyayı silmek için `server auth oidc discard` kullanın. Gizli anahtar sızarsa sağlayıcıda hemen iptal edin. Saklanan yerel kopyayı silin.

[`sudo n624-latex server auth return`](https://github.com/n624-dev/latex-renderer/blob/main/docs/authentication-cutover.md#return-to-a-previous-sign-in-method)

Kaydedilmeyen özel bir root terminali kullanın. OIDC için önce uç sunucularda gövde, sorgu, başlık ve yanıt kaydını kapatın. Önceki giriş ilkesi için `POLICY`, onaylanmış önceki OIDC gizli anahtarı için `RETAINED` yazın. Giriş gizlidir. Onaydan önce `Ctrl+C` ile iptal edebilirsiniz.

**OIDC**  Özel pencerede güvenilir genel sitenin `/login/recovery/` yolunu açın. Tek kullanımlık kodu girmeden önce HTTPS ana bilgisayarını ve bağlantı noktasını doğrulayın. Oturum açmadan önce sağlayıcının adresini kontrol edin.

### Çalışan sunucuda kuyruk sınırını değiştirme {#稼働中のキュー上限を変更する}

`system config` her ayarın geçerli değerini, kaynağını, ana makine varsayılanını, birimini ve izin verilen aralığını gösterir. Örneğin kuyruktaki ve çalışan işler dahil tüm bitmemiş işleri 50 ile sınırlamak için bu komutları çalıştırın.

```sh
n624-latex admin system config
n624-latex admin system config set max_queue_length 50 --reason "Queue capacity review" --yes
```

Bu komut geçersiz kılmayı kaldırır ve ana makine varsayılanını geri yükler.

```sh
n624-latex admin system config reset max_queue_length --reason "Restore host queue limit" --yes
```

[Ayarlar](/admin/settings/) → **En uzun kuyruk** → **Düzenle**. Geçersiz kılmayı kaldırmak için **Sunucu varsayılanına dön** seçeneğini seçin, bir neden girin ve onaylayın. Ayarlamak veya kaldırmak için Admin API yazma erişimi gerekir. Bir sınırı yalnızca sahip artırabilir.

Yönetim → Kullanıcılar bölümünde **Kullanım ve sınırlar** seçeneğini açın. Depolama kullanımını, tamamlanmamış işleri, sınırları ve kaynaklarını görebilirsiniz. Sıfırlama yoluyla da olsa sınırları yalnızca sahipler artırabilir. Sınırı düşürmek dosyaları ve kabul edilen işleri korur. Kullanıcılar kendi sınırlarını Depolama bölümünde veya `n624-latex projects storage <project-id>` ile görebilir.

```sh
n624-latex admin users get user_example --format text
n624-latex admin system config set max_user_active_jobs 3 --user user_example --reason "Queue capacity" --yes
n624-latex admin system config reset max_user_storage_bytes --user user_example --reason "Host policy" --yes
```

### İşlemeyi başlatma koşulları {#start-conditions}

Worker, başlamadan önce boş RAM’i, bellek baskısını, disk G/Ç baskısını ve boş depolama alanını denetler. Koşullardan biri karşılanmadığı sürece yeni işler kuyrukta kalır. Tüm koşullar karşılanınca otomatik olarak başlar. Çalışan işler devam eder. Bu denetimler bellek ayırmaz ve çalışan bir işlemenin bellek sınırını değiştirmez.

Baskı (Linux PSI), son 10 saniye içinde tüm etkin görevlerin bellek veya disk G/Ç beklerken durduğu sürenin oranıdır. Varsayılan sınırlar bellek için %10, disk G/Ç için %50’dir. 0’dan büyük ve en fazla 100 olan bir yüzde girin veya ilgili denetimi atlamak için `off` yazın. Boş RAM denetimi geçerli kalır.

```sh
n624-latex admin system config set renderer_io_psi_limit_percent 60 --reason "Storage review" --yes
n624-latex admin system config reset renderer_io_psi_limit_percent --reason "Restore host default" --yes
```

Bellek baskısının anahtarı `renderer_memory_psi_limit_percent` şeklindedir. Yüksek bir sınırla veya `off` ile, sunucunun belleği yetersizken ya da depolaması aşırı yüklüyken iş başlayabilir. İşleme bu durumda diğer hizmetleri yavaşlatabilir veya belleği tüketebilir. Bir sınırı yalnızca Owner yükseltebilir veya bir denetimi kapatabilir. PSI desteği olmayan sunucularda bu denetimler atlanır.

Zamanlanmış yedeklemeler, zamanlanmış TeX güncellemeleri, otomatik imaj temizliği ve süresi dolan dosyalar için ek temizlik de başlamadan önce bu yükü denetler. Bir yedekleme ile imaj işlemlerinin aynı anda başlaması da önlenir. Zamanlanmış yedekleme en fazla 30 dakika bekler. TeX güncellemeleri ve imaj temizliği en fazla 24 saat bekler. Ardından yük altında da başlarlar; ancak boş depolama alanı hâlâ yetersizse TeX güncellemesi hata bildirir. Dosyaların ek temizliği, her zaman çalışan saatlik temizliğe bırakılır. Güvenlik güncellemeleri, kurtarma, uygulama güncellemeleri ve elle başlattığınız işler beklemez. [Sistem sayfası](/admin/system/) bekleyen görevleri ve nedenlerini gösterir.

### Çalışma durumları ve metrikler {#operating-states}

Yönetim web arayüzündeki Sistem sayfasının **Çalışma durumları** paneli ve `n624-latex admin system status --json` çıktısındaki `health`; hizmetleri, Worker'ı, Docker'ı, yeni işlerin kabulünü ve işlemelerin başlamasını ayrı ayrı gösterir.

- Bekleme normal bir duruştur. Sonraki istek veya iş hizmeti başlatır.
- Sunucunun kaynakları yetersizken işlemeler bekler ve kaynaklar yeterli olduğunda kendiliğinden başlar. Bu bir arıza değildir ve hiçbir hizmetin yeniden başlatılması gerekmez.
- **Denetlenmedi**, güncel bilgi olmadığı anlamına gelir. Docker yalnızca Worker onu kullandığında denetlenir.

Sunucu, bir izleme sistemi için Prometheus metrikleri de sunabilir. Varsayılan olarak kapalıdır. Açıldığında yalnızca bu sunucunun yöneticileri yerel bir soket üzerinden okuyabilir. Web sitesinde veya API üzerinden sunulmaz. Sunucu geçmiş tutmaz ve dışarıya hiçbir şey göndermez. Ayarın uygulanması Worker'ı yeniden başlatır.

```sh
sudo n624-latex server config preview --set operator.metricsEnabled=true
sudo n624-latex server config apply --approval "$approval" --set operator.metricsEnabled=true
sudo curl --unix-socket /run/latex-renderer-status/status.sock http://localhost/metrics
```

Her değerin anlamı, Prometheus node exporter için bir örnek ve sınırlar için [çalışma durumları ve metrikler (İngilizce)](https://github.com/n624-dev/latex-renderer/blob/main/docs/health-and-metrics.md) sayfasına bakın.

### Image Manager ile derle {#runtime-builder}

Varsayılan olarak kapalıdır. Açmadan önce derleme ortamını hazırlayın. Etkin Runtime kullanılmaya devam eder. [`operator.managerBuilder`](https://github.com/n624-dev/latex-renderer/blob/main/docs/runtime-builder.md), `renderer.env`, `RENDERER_MANAGER_BUILDER`

```bash
sudo n624-latex server config get operator.managerBuilder
sudo n624-latex server config get activeRuntimeBuilder
sudo n624-latex server config preview --set operator.managerBuilder=true
sudo n624-latex server config apply --approval "$approval" --set operator.managerBuilder=true
```

### Önizlemeler için eski işleme imajlarını sakla {#preview-runtimes}

[`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true`](/docs/self-hosting/#自動容量整理) — Yer kazanmak için kapatın. İlk imaj yoksa yeni önizlemeler güncel imajla oluşturulur ve farklı görünebilir. Kayıtlı PDF’ler ve mevcut önizlemeler değişmez.

```bash
sudo n624-latex server config preview --scope existing --set operator.keepPreviewRuntimes=false
```

### Uzun süren kaynak yetersizliğinde yeni işleri sınırlama {#shortage-limit}

Varsayılan olarak sunucu, kaynaklar yetersizken de iş kabul eder ve bu işleri bekletir. Belirlediğiniz dakika boyunca art arda hiçbir iş başlayamadığında yeni iş kabulünü durdurmasını da sağlayabilirsiniz. 5 ile 1440 dakika arasında bir değer girin. Varsayılan `0` değeri bunu kapatır.

```sh
n624-latex admin system config set resource_shortage_limit_minutes 30 --reason "Long shortages" --yes
n624-latex admin system config reset resource_shortage_limit_minutes --reason "Restore host default" --yes
```

Sınırlama etkinken yeni işler, yeni taslak önizlemeleri ve yeniden denemeler `503 RESOURCE_SHORTAGE` döndürür. Kabul edilen işler beklemeye devam eder. İşleri denetleyebilir, iptal edebilir ve sonuçları indirebilirsiniz. Bir ölçüm işin başlayabileceğini gösterdiğinde, kaynaklar okunamadığında veya iki dakika boyunca ölçüm yapılmadığında sınırlama sona erer. Ancak sürenin tamamı yeniden geçtikten sonra tekrar etkinleşir. Bakım modları bundan bağımsızdır ve sınırlama onları hiçbir zaman değiştirmez.

[Sistem sayfası](/admin/system/) sınırlamanın etkin olup olmadığını gösterir. Yalnızca bir sahip süreyi uzatabilir veya sınırlamayı kapatabilir. Yukarıdaki 30 dakika bir örnektir, ölçüme dayalı bir öneri değildir. Bu sayfadaki **Bekleme süresi** değerini izleyin ve sunucunuzda olağan kaynak yetersizliklerinden daha uzun bir süre seçin.

### Çıktıların ve kaynakların saklanması {#render-retention-controls}

**Saklama ayarlarını mevcut verilere uygula** — `POST /system/retention`, `admin:jobs:write`

- **Değiştirilecek veriler** — Sonuçlar (`outputs`) / Girdi dosyaları (`sources`)
- **Kapsam** — Bir kullanıcı (`--user <user-id>`) / Tüm kullanıcılar

Yönetim ekranında bir sayfayı değiştirmeden atlayabilirsiniz. Yalnızca bu sayfada sayıma dahil edilen süreler kısaltılır. Veriler değişirse aynı sayfayı yeniden inceleyin ve yeni planı onaylayın.

```sh
n624-latex admin system plan-retention outputs --user <user-id> --json
n624-latex admin system apply-retention outputs --user <user-id> --plan-hash <planHash> --reason <reason> --yes
```

Saatleri ve uzun süre saklama iznini kullanıcı sınırlarında ayarlayın. Sıfırlamada bile geçmiş süresini yalnızca sahip uzatabilir.

- Sonraki temizlik — Girdi geçmişini saklama süresi (`source_history_retention_days`), Denetim kaydını saklama süresi (`audit_log_retention_days`).
- Yeni projeler (`project_output_mode`) — Süreli `timed`, Yalnızca son sürüm `final`, Seçilen dönüştürmeler `individual`, En son başarılı dönüştürme `latest`, Tüm başarılı dönüştürmeler `all`
- Dönüştürme sonuçlarının süresiz saklanmasına izin ver (`allow_project_artifact_pinning`) — Evet `allow`, Hayır `deny`

Sunucu veya kullanıcı ayarları süresiz saklamayı engelliyorsa varsayılan seçenek ne olursa olsun yeni projelerin sonuçları süreli saklanır.

Sunucu sınırını aşmadan kullanıcı sınırı koymak için `--user` kullanın. `allow_project_artifact_pinning` değerini `deny` yapmak yeni uzun süreli saklamaları engeller. Mevcut kayıtlar korunur. Engeli yalnızca sahip kaldırabilir.

```sh
n624-latex admin system config preview project_artifact_retention_hours 96 --user <user-id> --json
n624-latex admin system config preview allow_project_artifact_pinning deny
n624-latex admin system config preview project_output_mode final
n624-latex server config preview --set operator.allowProjectArtifactPinning=allow --set operator.projectOutputMode=final --format text
```

API / JSON / `.env` — `deny=0`, `allow=1`, `timed=1`, `final=2`, `individual=3`, `latest=4`, `all=5`.

Geçerli ayarları ve değişikliklerin etkisini [yönetimdeki Ayarlar sayfasında](/admin/settings/) veya `n624-latex admin system config preview <key> [value]` komutuyla inceleyin. Tek seferlik çıktılar, proje çıktıları ve tek seferlik kaynaklar için ayrı saklama süreleri belirleyin. Yeni işler bu değerleri kabul sırasında kaydeder. Taslak önizlemelerinde de saklama ayarları kabul sırasında kaydedilir. Yeni kabul edilen işler için geçerlidir. Saklama değeri kaydedilmemiş eski kayıtlar temizlenirken sunucunun varsayılan değeri kullanılır. [saklama ve devam eden indirmelerin korunması](/tr/docs/api/#render-retention).

### Eski sürümler ve elle kurulum {#旧版-手動配置の場合}

> [!DETAILS] server-setup.mjs dosyasını doğrudan çalıştırma
>
> Sunucuyu APT olmadan ayrı kullanıcı, Node.js ve rootless Docker ile hazırlayıp doğrulanmış bir sürümü `/opt/latex-renderer/current` altına yerleştirdiyseniz doğrudan `server-setup.mjs` çağırın. Yeni bir makineyi hazırlamak için [elle kurulum yönergelerine](/tr/docs/self-hosting/#現在の提供状況) bakın.
>
> | Görev                                               | Başlatma argümanı | Koşullar                                                                  |
> | --------------------------------------------------- | ----------------- | ------------------------------------------------------------------------- |
> | Mevcut kimlik doğrulamayı veya sınırları değiştirme | `--existing`      | Sahip kayıtlı ve hizmetler çalışıyor                                      |
> | Yapılandırma ve ilk sahibi kaydetme                 | `--initial`       | Dağıtım ve ortam hazır, önceki işletim yapılandırması veya veritabanı yok |
> | Yönetilen ayrılmış HTTPS’yi değiştirme              | `--ingress`       | Ayrılmış standalone HTTPS. Paylaşılan Nginx’ten geçiş ayrı bir işlemdir.  |
>
> - **Terminal arayüzü**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --cui --existing
>   ```
> - **Tarayıcı arayüzü**
>   ```bash
>   sudo /usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/server-setup.mjs --web --existing
>   ```

[Sihirbazın girdi ve kurtarma belirtimine](https://github.com/n624-dev/latex-renderer/blob/main/docs/server-settings-wizard.md) bakın.

## Bilet imzalama anahtarları {#ticket-keys}

Anahtarı sunucu kurulumunda yenileyin. `server setup --web` / `server setup --cui`. API’lerin yeniden başlaması birkaç dakika sürebilir. Devam eden işleme görevleri sürer. Normalde eski anahtarı 35 dakika sonra silin. Sızıntı varsa sahip, Yönetim → Sistem bölümünden anahtarı hemen iptal etmelidir. Bu anahtarla imzalanmış açık biletler geçersiz olur.

```sh
sudo n624-latex server ticket-keys status
sudo n624-latex server ticket-keys rotate --reason TEXT
sudo n624-latex server ticket-keys rotate --reason TEXT --approval ID
sudo n624-latex server ticket-keys remove KID --reason TEXT
sudo n624-latex server ticket-keys remove KID --reason TEXT --approval ID
```

Kurtarma bekliyor — `sudo n624-latex server config recover`

## Yazı tipi ayarları ve gereksinimleri {#font-status}

Kurulu bir sunucuda terminal menüsündeki **Yazı tipi ayarları ve gereksinimleri** seçeneği güncellemeleri nasıl kontrol edeceğinizi açıklar.

**Yönetici olarak oturum açın → [Yazı tipleri](/admin/fonts/) → Harici yazı tipi indirme**

Mevcut sunucularda da indirme ve normal kullanıcı erişimi varsayılan olarak kapalıdır. Başlangıçta yalnızca Google Fonts seçilidir. Kaydetmek indirmeleri veya otomatik güncellemeleri başlatmaz. İndirmeler kapalıyken de dosya ekleyebilirsiniz.

Kaynakları seçin, indirmeye izin verin ve kaydedin. Normal kullanıcılara ayrıca izin verin.

Yönetici kaynaktan indirmeye izin verir. Sahibi hedefi ve haftalık normal güncellemeleri etkinleştirir. Güvenlik denetimleri otomatik yapılır. Sabitlenen sürümler ve geri yükleme sonrası duraklatmalar korunur.

Eski sürümler, 30 gün boyunca hiçbir başvuru kalmayana kadar korunur. Sunucu arşivin oluşturulduğunu, denetlendiğini ve yayımlandığını, ayrıca yedekleme işleminin yazı tiplerini okumayı bitirdiğini kontrol eder. Aynı arşiv geçerli nesilde başarıyla doğrulanmış olmalıdır.

Kaldırma işlemi yüklemenin bitmesini beklemez. Yükleme hataları için bildirim gönderilmeye devam eder.

Kendi güncelleme hedeflerinizi ve geçmişinizi görmek için bu komutu kendi yönetici anahtarınızla çalıştırın. Anahtarda sistem bilgilerini okuma izni `admin:system:read` olmalıdır. Eski sürümleri kaldırma ayarının sabit değeri, kaldırma işleminin etkin olup olmadığını göstermez.

`n624-latex admin system font-updates --format text`

## Bildirim gönderimi {#notification-delivery}

Gönderim varsayılan olarak kapalıdır. Kurulumdan sonra sunucu sahibi tarayıcıda veya terminalde her hedef için olayları seçip kaydedebilir ve test gönderebilir. En az 32 karakterlik HMAC anahtarıyla HTTPS veya SMTP kullanın. SMTP için başlangıçtan itibaren TLS (genellikle 465 numaralı bağlantı noktası) veya STARTTLS (genellikle 587 numaralı bağlantı noktası) seçin.

Her yazı tipi olayını ayrı seçin. Kişisel yazı tipi, dosya, belge ve proje adları gönderilmez.

Olayları seçin. Hedefi korumak için tüm hedef alanlarını boş bırakın. Hedefi değiştirmek veya kapatmak bekleyen iletileri siler. Hedefi korursanız yalnızca seçimini kaldırdığınız olayların bekleyen iletileri silinir.

Test kayıtlı hedefe gönderilir. Önce kanalın değişikliklerini uygulayın. Onaylamadan önce kimliği kontrol edin. Hedef değiştirildiğinde kimlik değişir ve adresi göstermez.

Testin sıraya alınması, sunucunun isteği kabul ettiği anlamına gelir. Teslimatı hedefte kontrol edin. İsteğin kabul edilip edilmediği belirsizse yeniden denemeden önce Admin Web bildirimlerinde teslimat durumunu kontrol edin.

İnceleme sırasında bu kanalın kayıtlı hedefi veya seçili olayları değişirse kaydetme, devre dışı bırakma veya test işlemi iptal edilir. Bildirim gönderme ayarlarını yeniden açıp güncel değerleri kontrol edin.

Sunucu sorun başladığında ve çözüldüğünde bildirim gönderir ve en fazla beş kez dener. Sahipler hataları ve kuyruk sayısını kontrol edip ayarları düzeltebilir ve test gönderebilir.

**Webhook (JSON)**

| Alan | Anlamı |
| --- | --- |
| `id` | Olay kimliği |
| `kind` | Bildirim türü |
| `state` | Durum |
| `severity` | Önem derecesi |
| `time` | Olay zamanı |
| `text` | İleti |
| `link` | Bildirim bağlantısı |
| `backupFailure` | [Hata nedeni (isteğe bağlı)](/tr/docs/backups/). Örnek — `data_growth` (Yedekleme sırasında veri miktarı arttı) |
| `nextBackupAt` | Sonraki otomatik yedekleme (UTC, isteğe bağlı) |

Son iki alan yalnızca `opened` durumundaki `backup_failed` olaylarında bulunabilir.

```sh
sudo n624-latex server notifications status
sudo n624-latex server notifications test webhook
sudo n624-latex server notifications test smtp
sudo n624-latex server notifications --help
```
