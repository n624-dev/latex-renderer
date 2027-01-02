---
slug: updates
category: Kendi sunucunuzda barındırma
title: Sunucuyu güncelleme veya önceki sürüme dönme
description: Kararlı sürümü uygulayın, sonucu doğrulayın ve hata durumunda uygun kurtarma yolunu seçin.
navOrder: 68
updated: "2027-01-02"
since: "v1.3.6"
revision: "f05075082392"
translatedFrom: "5a02f5715f50"
---

## v1.12.2 Stable sonrasındaki izin değişiklikleri {#permission-changes}

İsteğe bağlı iki izin yalnızca kendi özel yazı tiplerinizi indirmek ve kaydetmek içindir. Paylaşılan veya başkalarına ait yazı tipleri kapsam dışıdır. İkisi de varsayılan olarak kapalıdır. Güncelleme, yeniden bağlanma ve anahtar değişimi bu izinleri mevcut onaylara, eski `mcp` izinlerine veya anahtarlara otomatik olarak eklemez.

- Remote MCP ve herkese açık MCP için yeniden bağlanın, Renderer onay sayfasında **Kişisel yazı tiplerini indirmeye ve kaydetmeye izin ver** (`mcp:fonts:prepare`) seçeneğini işaretleyin, onaylayın ve araç listesini yenileyin.
- `render:fonts:prepare` — Local MCP yalnızca anahtar sahibinin özel yazı tiplerini alıp kaydedebilir. Seçilmezse araç listede görünmez. Araç kullanıma sunulana kadar bu izin web yönetim panelindeki anahtar verme formunda görünmez. Araç için `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` izinleri de gerekir. Anahtar değişimi, güncelleme veya yeniden bağlanma mevcut anahtarlara bu izni eklemez.

İzni seçmezseniz araç yayımlandıktan sonra da listede görünmez. Yalnızca seçiminiz kaydedilir.

Yöneticiler, yönetim API’sine tek bir istek göndererek tüm harici yazı tipi ayarlarını kaydedebilir. Mevcut sunucularda da indirme ve normal kullanıcı erişimi varsayılan olarak kapalıdır. Başlangıçta yalnızca Google Fonts seçilidir. Kaydetmek indirmeleri veya otomatik güncellemeleri başlatmaz.

Sunucu yöneticilerinin bir sonraki otomatik yedekleme saatini görebilmesi için yalnızca `backup request` işlemine `latex-renderer-backup.timer` zamanlayıcısının dört özelliğini (`LoadState`, `UnitFileState`, `ActiveState`, `NextElapseUSecRealtime`) okuma izni eklendi. Zamanlayıcıları değiştiremez, diğer zamanlayıcıları sorgulayamaz veya işleri listeleyemez. Eski ilkelerde saat görünmeyebilir.

Açılıştan sonra HTTPS kurtarmasını denetleyen `latex-renderer-ingress-completion.service` için tek yazma istisnası `/etc/latex-renderer/installation-transaction` dizinidir. Kullanıcılar ek izin almaz.

## Güncellemeden önce {#更新する前に}

[Yönetim](/admin/fonts/) bölümünde kaynakları seçin, paylaşılan yazı tiplerini ve son güncelleme sonucunu inceleyin. Depolama kullanımınız için [Yazı tipleri](/app/fonts/) sayfasına bakın.

Paylaşılan bir yazı tipini devre dışı bırakmak veya silmek için satır sonundaki menüyü açın. Otomatik güncellemelerin neden kapalı olduğunu görmek için yazı tipinin adını genişletin. Elle eklenen yazı tipleri otomatik olarak güncellenmez.

İndirmeler kapalıyken de dosya ekleyebilirsiniz. Hesap kullanımına ayrılmış alan da dahildir. Kalan kota diskte boş alan olduğunu garanti etmez.

Yönetici kaynaktan indirmeye izin verir. Sahibi hedefi ve haftalık normal güncellemeleri etkinleştirir. Güvenlik denetimleri otomatik yapılır. Sabitlenen sürümler ve geri yükleme sonrası duraklatmalar korunur.

Depolama konumu değiştiği için bir güncelleme iptal edildiyse işlem geçmişinde bu neden gösterilir.

Başarılı güncelleme geçmişte kalır. Sürüm kaldırıldıysa geçmişte bu sürüme geri dönemeyeceğiniz belirtilir.

Eski sürümler, 30 gün boyunca hiçbir başvuru kalmayana kadar korunur. Sunucu arşivin oluşturulduğunu, denetlendiğini ve yayımlandığını, ayrıca yedekleme işleminin yazı tiplerini okumayı bitirdiğini kontrol eder. Aynı arşiv geçerli nesilde başarıyla doğrulanmış olmalıdır.

Kaldırma işlemi yüklemenin bitmesini beklemez. Yükleme hataları için bildirim gönderilmeye devam eder.

Geçmiş kısaltılsa bile her hedef için son kayıtlı erteleme nedeni ve kontrol zamanı gösterilebilir. Güncel yedekleme durumu bilinmez. Kayıt olmaması kaldırmanın ertelendiğini veya güvenli olduğunu göstermez.

Komut en fazla 10 hedefi ve her hedefin son 10 işlemini gösterir. Eski sürümleri kaldırma ayarının sabit değeri, kaldırma işleminin etkin olup olmadığını göstermez.

`n624-latex admin system font-updates --format text`

Size ait mevcut bir hedef seçin. Örnek, hedefi ve haftalık normal güncellemeleri açar, güvenlik güncellemelerini kapatır. Varsayılan olarak üçü de kapalıdır. Kimliği, revizyonu ve nedeni değiştirin. Çakışma olursa yeniden kontrol edin. Kaydetmek güncelleme başlatmaz. Yalnızca haftalık normal güncellemeler otomatik olarak çalışabilir. Kaydetmek için `admin:system:write` gerekir.

`n624-latex admin system set-font-updates <id> --expected-revision <revision> --enabled on --normal-updates on --security-updates off --reason Review --yes`

| Değiştirilecek öğe | Kullanılacak bölüm |
| --- | --- |
| Sunucu uygulaması | **Yönetim → Yazılım güncellemeleri** |
| TeX Live sürümü veya dilleri | **Yönetim → TeX ortamı**. [TeX ortamını değiştirme](/tr/docs/self-hosting/#tex環境の初期設定) bölümüne bakın. |
| Yerel APT paketi `n624-latex` | [APT paketini güncelleme](/tr/docs/client/#apt-版の更新) |

[≤ v1.6.9](/tr/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Şifrelenmiş bir yedek oluşturun ve doğrulayın](/tr/docs/backups/#手動で作成する).
2. Az sayıda etkin dönüştürme işi olan bir zaman seçin.
3. Bakım modunu `normal` olarak bırakın. Güncelleyici gerekli hizmetleri durdurup başlatır ve bir deneme dönüştürmesi yapar.

## Yükseltmeden önce (v1.7.4–v1.7.8) {#update-preflight}

1. İmzalı APT deposundan [`n624-latex`](/tr/docs/client/#debian-ubuntu-の-apt-パッケージ) paketini kurun. Yalnızca paketi kurmak sunucuda değişiklik yapmaz. [Sunucuyu hazırlama](/tr/docs/self-hosting/#準備するもの)
2. Önce `sudo /usr/bin/n624-latex server update-preflight`, ardından `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` komutunu çalıştırın. `VERSION` yerine yayımlanmış hedef sürümü yazın.
3. Updater etkinleşince uygulamaya da aynı [`VERSION`](#正式版を適用する) sürümünü uygulayın. Otomatik güncellemeler açıksa ön kontrol, uygulama ve Updater başarıyla güncellenene kadar bunları duraklatır. İlkeyi kaydetmek veya elle geri almak otomatik devamı iptal eder.

Node.js çalıştırılabilir dosyası ve Corepack paketinin tamamı belirtilen resmî arşivlerle eşleşirse ön kontrol sırasında ayrı kurulan bu araçlar otomatik olarak kaydedilir. Desteklenen başka sürümleri kullanıyorsanız veya sunucu çevrimdışıysa [doğrulanmış araçları elle kaydedin](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) ve ön kontrolü yeniden çalıştırın. Ön kontrol, GitHub CLI’nin gerekli sürümünü yeniden kullanamıyorsa sunucunun bu sürümü indirmek için GitHub Releases’a erişebilmesi gerekir.

## Önceki sürümler {#旧版からの更新}

Her adımda etkin Updater sürümünü kontrol edin.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Kopyasını kaydet, v1.7.2](/tr/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [yukarıdaki adımlar](#update-preflight)

## Güncelleme durursa {#更新が失敗した場合}

Sayfada **Başarısız adım** veya **Son doğrulanan adım**, neden, geçerli sürüm ve sonraki seçenekler gösterilir. İşlem kimliğini, teknik hatayı ve günlüğü **Ayrıntılı günlük** bölümünde görebilir ve kopyalayabilirsiniz.

- Eski sayfadaki `Release vX has no latex-renderer-server-X.tar.gz asset` iletisi ön denetim gerektiğini belirtir. Sürümü uygulamayı denediyseniz önce güncelleme denetiminin başarıyla tamamlandığından emin olun.
- `Update preflight paused.` Ön denetim duraklarsa süren işlemleri veya istenen kurtarmayı tamamlayıp denetimi tekrarlayın. Belirtilen aracı güvenilir bir paketten onarın veya yeniden kurup tekrar deneyin.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Bakım yapılıp yapılmadığını kontrol edin ve güncellemeye başlamadan önce `normal` moduna dönün.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** [Hata sonrasında kurtarma noktasını inceleme](/tr/docs/backups/#更新失敗後の復旧点を確認する) yönergelerini izleyin.

## Kararlı sürümü uygulama {#正式版を適用する}

1. Sahip olarak giriş yapıp **Yönetim → Yazılım güncellemeleri** (`/admin/updates/`) bölümünü açın.
2. **Güncellemeleri denetle** seçeneğini kullanın. Denetim yalnızca yeni sürüm arar. Listeyi yenilemek otomatik güncellemeyi başlatabilir.
3. Önerilen sürümü seçin veya **Sürüm belirt** ile tam sürümü girip kontrol edin. Hedefi doğrulayın, gerekçeyi yazın ve **İndir, doğrula ve güncelle** seçeneğini kullanın.
4. Durum **Başarıyla tamamlandı** olana kadar adımları ve geçen süreyi izleyin. İşlem kimliği geçen sürenin yanında görünür.
   - Uygulama güncel olsa da güncelleyicinin değişmesi gerekiyorsa aynı işlemin sonucuna ve güncelleyici ayrıntılarına bakın.
   - Tarayıcıyı kapatsanız da işlem sürer. Yeniden başlatılırken `502` görürseniz arayüzün tekrar bağlanmasını bekleyin. O zamana kadar sayfa son doğrulanan ilerlemeyi gösterir.
   - İşlemi yürüten güncelleyici adımları henüz kaydetmiyorsa yalnızca durum ve günlük görünür. Yönetimdeki TeX ortamı güncellemeleri ve geri almaları da ilerlemeyi aynı şekilde gösterir.
   - Yanıt kaybolduysa görünen işlemi başka bir sahip veya otomatik güncelleyici başlatmış olabilir. Yeniden denemeden önce geçerli sürümü ve işlem günlüğünü kontrol edin.
5. Başka bir tarayıcıda veya gizli pencerede giriş yapın. Temsili bir belgeyi dönüştürün, PDF indirmesini ve uygulamayla güncelleyicinin sürümlerini kontrol edin.

`n624-latex admin update status --json` komutu, `toolchain.node` alanında çalışan Updater’ın kullandığı Node.js sürümünü ve desteklenen ana sürümleri gösterir. `toolchain.corepack` yüklü Corepack sürümünü, belirlenemiyorsa `null` değerini gösterir.

### v1.7.2–v1.10.x’den güncellerken bağımsız ters proxy’ler {#v1-7-2-から更新する場合の-standalone-リバースプロキシ}

Uygulamanın Updater’ı yüklü proxy kurallarını değiştirmez. Güncellenen Renderer API, v1.7.2 proxy’lerinin hâlâ 3100 numaralı bağlantı noktasına gönderdiği ortam, PDF karşılaştırma ve tek seferlik Source indirme isteklerini bağımsız Gateway’e iletir. Bu yol istemci adresi başına dakikada 120 isteğe ve 20 isteklik ani artışa izin verir, ardından HTTP `429` döndürür.

v1.10.x ve önceki sürümlerin vekil sunucu kurallarıyla Renderer API yazı tipi isteklerini de iletir. Yüklemelerde `Content-Length` başlığını koruyun.

Web yönetimindeki gösterge paneli veya sistem ekranı, `n624-latex admin system status` ya da Admin API sistem durumu **ters proxy yapılandırması güncel değil** bildirirse kuralları yenileyin. Erişimi kurulum yönetiyorsa, Akebi LAN HTTPS dahil, `sudo /usr/bin/n624-latex server setup --web --ingress` komutunu yeniden çalıştırın ve gözden geçirilen ayarları uygulayın.

Nginx, Caddy veya Apache’yi kendiniz yönetiyorsanız yeni sürümün `deploy/reverse-proxy/` örneğindeki ilgili kuralları ekleyin, yapılandırmayı doğrulayın ve proxy’yi yeniden yükleyin. Yeni kurallar `/api/v1/fonts`, `/api/v1/fonts/*`, `/api/v1/environment`, `/api/v1/environment/*`, `/api/v1/pdf-inspections/compare` ve `/api/v1/sources/downloads/*` isteklerini doğrudan `127.0.0.1:3105` adresine gönderir. Ana makine adını, TLS ayarlarını ve erişim denetimlerini koruyun.

## Bildirimler ve otomatik güncellemeler {#通知と自動更新}

Güncelleme ilkesinde denetleyip bildirme (varsayılan) veya doğrulamadan sonra otomatik uygulama seçeneklerinden birini seçebilirsiniz.

- Otomatik uygulama yalnızca kararlı sürümleri kapsar.
- Otomatik güncelleme başladığında ilgili systemd hizmeti güncellemenin bitmesini bekler. Hem uygulama hem Updater geçiş yaptığında başarıyla tamamlanır, güncelleme durur veya başarısız olursa hata kaydeder.
- Bir sürüm adayını ayrı bir test ortamında denemek için yayımlanan etiketi `vX.Y.Z-rc.N` biçiminde belirtin.

## Önceki sürüme dönme {#前の版へ戻す}

Bu sürümde yalnızca uygulamayı geri alamazsınız. Güncelleme öncesinde doğrulanan kurtarma noktasından veritabanını ve depolama alanının tamamını kurtarma noktasının manifestinde belirtilen, kaynağı doğrulanmış sürümle birlikte geri yükleyin. [Verileri geri yükleme](/tr/docs/backups/#データを復旧する場合)

En yüksek `schema_migrations.version` değeri, o sürümün `deploy/migrations` dizinindeki son dosyanın numarasıyla eşleşmelidir (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Bu sürümler imzalı TeX güvenlik duyurularını destekler. Varsa v1.7.2 için kalan Runtime geçersiz kılma ayarlarını kaldırın. Koruma duraklatılmışsa Image Manager yeniden denetimden sonra duraklatmayı kaldırır. Duyuru kataloğu yayımlanana kadar duraklatma sürebilir. Bu durumda yayımdan sonra veya v1.8 ya da sonrasına güncellediğinizde sona erer.

Yalnızca **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** sürümüne dönerken geçersiz kılma ayarlarıyla Runtime’ı koruyun ve `--record-recovery-pause` çıktısını kurtarma günlüğüne kaydedin.

v1.7.2 etkinken imzalı TeX güvenlik bildirimlerinin denetimi, etkinleştirme koruması, otomatik düzeltmeler ve yeniden denemeler ile imajların otomatik denetimi duraklatılır. **En son sürümü denetle**, **Değişiklikleri uygula** ve TeX ortamını geri alma işlemlerinden kaçının. Bu elle yapılan işlemler Runtime’ı imzalı denetim olmadan değiştirebilir.

Korumayı yeniden başlatmak için v1.8 veya sonraki bir sürüme güncelleyin. v1.7.3–v1.7.8 sürümlerinde duraklatma, bir bildirim kataloğu yayımlanana kadar sürebilir. Yeni denetimin sonucunu **Yönetim → TeX ortamı** altında görebilirsiniz. Image Manager etkin Runtime’ı geçerli imzalı denetim noktasıyla karşılaştırır. Etkilenen Runtime güvenle değiştirilemiyorsa dönüştürme sürer ve bir uyarı görünür. Otomatik güvenlik güncellemeleri açıksa yeniden dener.

TeX Runtime’larını oluştururken ve çalıştırırken worker hesabına ve onun rootless Docker daemon’ına güvenilir. Dönüştürme de aynı daemon’ı kullanır. Hesap veya daemon ele geçirilirse Image Manager’ın ondan alıp kaydettiği imzalı düzeltme kanıtları da güvenilir olmaz. Image Manager’a ait bir oluşturucu [issue #553](https://github.com/n624-dev/latex-renderer/issues/553) kapsamında planlanmaktadır.

[Eski sürümlerden geçiş ve kurtarma](/tr/docs/reference/#旧版からの移行と特殊復旧) ile [güncelleyici belirtimi ve saklama ilkesine](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md) bakın.
