---
slug: updates
category: Kendi sunucunuzda barındırma
title: Sunucuyu güncelleme veya önceki sürüme dönme
description: Kararlı sürümü uygulayın, sonucu doğrulayın ve hata durumunda uygun kurtarma yolunu seçin.
navOrder: 68
updated: "2026-12-23"
since: "v1.3.6"
---

## Güncellemeden önce {#更新する前に}

| Değiştirilecek öğe | Kullanılacak bölüm |
| --- | --- |
| Sunucu uygulaması | **Yönetim → Güncellemeler** |
| TeX Live sürümü veya dilleri | **Yönetim → TeX ortamı**. [TeX ortamını değiştirme](/tr/docs/self-hosting/#tex環境の初期設定) bölümüne bakın. |
| Yerel APT paketi `n624-latex` | [APT paketini güncelleme](/tr/docs/client/#apt-版の更新) |

[≤ v1.6.9](/tr/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合)
1. [Şifrelenmiş bir yedek oluşturun ve doğrulayın](/tr/docs/backups/#手動で作成する).
2. Az sayıda etkin dönüştürme işi olan bir zaman seçin.
3. Bakım modunu `normal` olarak bırakın. Güncelleyici gerekli hizmetleri durdurup başlatır ve bir deneme dönüştürmesi yapar.

## Yükseltmeden önce (v1.7.4–v1.7.8) {#update-preflight}

1. İmzalı APT deposundan [`n624-latex`](/tr/docs/client/#debian-ubuntu-の-apt-パッケージ) paketini kurun. Yalnızca paketi kurmak sunucuda değişiklik yapmaz. [Sunucuyu hazırlama](/tr/docs/self-hosting/#準備するもの)
2. Önce `sudo /usr/bin/n624-latex server update-preflight`, ardından `sudo /usr/bin/n624-latex server updater-bootstrap upgrade VERSION` komutunu çalıştırın. `VERSION` yerine yayımlanmış hedef sürümü yazın.
3. Updater etkinleşince uygulamaya da aynı [`VERSION`](#正式版を適用する) sürümünü uygulayın. Otomatik uygulamayı yeniden açana kadar **Yalnızca denetle ve bildir** seçili kalır.

Node.js çalıştırılabilir dosyası ve Corepack paketinin tamamı belirtilen resmî arşivlerle eşleşirse ön kontrol sırasında ayrı kurulan bu araçlar otomatik olarak kaydedilir. Desteklenen başka sürümleri kullanıyorsanız veya sunucu çevrimdışıysa [doğrulanmış araçları elle kaydedin](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) ve ön kontrolü yeniden çalıştırın. Ön kontrol, GitHub CLI’nin gerekli sürümünü yeniden kullanamıyorsa sunucunun bu sürümü indirmek için GitHub Releases’a erişebilmesi gerekir.

## Önceki sürümler

Her adımda etkin Updater sürümünü kontrol edin.

1. v1.3.3 → v1.3.4
2. v1.3.4–v1.7.2 → v1.7.3 ([Kopyasını kaydet · v1.7.2](/tr/docs/backups/#save-172))
3. v1.7.3 → v1.7.4 → [yukarıdaki adımlar](#update-preflight)

## Güncelleme durursa {#更新が失敗した場合}

Ayrıntılı günlükte işlem kimliğini ve hatanın oluştuğu aşamayı inceleyin.

- Eski sayfadaki `Release vX has no latex-renderer-server-X.tar.gz asset` iletisi ön denetim gerektiğini belirtir. Sürümü uygulamayı denediyseniz önce güncelleme denetiminin başarıyla tamamlandığından emin olun.
- `Update preflight paused.` Ön denetim duraklarsa süren işlemleri veya istenen kurtarmayı tamamlayıp denetimi tekrarlayın. Belirtilen aracı güvenilir bir paketten onarın veya yeniden kurup tekrar deneyin.
- `Run sudo /usr/bin/n624-latex server updater-bootstrap recover first`
- **`UPDATE_MAINTENANCE_ACTIVE`.** Bakım yapılıp yapılmadığını kontrol edin ve güncellemeye başlamadan önce `normal` moduna dönün.
- **`Complete application recovery first.` / `RECOVERY_REVIEW_REQUIRED`.** [Hata sonrasında kurtarma noktasını inceleme](/tr/docs/backups/#更新失敗後の復旧点を確認する) yönergelerini izleyin.

## Kararlı sürümü uygulama {#正式版を適用する}

1. Sahip olarak giriş yapıp **Yönetim → Güncellemeler** (`/admin/updates/`) bölümünü açın.
2. Her güncellemede hedef sürümü tam olarak girip **Güncellemeleri denetle** seçeneğini seçin. Uygulamadan hemen önce sürümü tekrar girin ve iletişim kutusunda doğrulayın.
3. **İndir, doğrula ve güncelle** seçeneğini kullanın, değişiklik nedenini girip **Güncellemeyi başlat** seçeneğine tıklayın.
4. **İşlem kimliğini** kaydedin ve durumun başarılı tamamlanmayı gösterdiğini doğrulayın.
   - Uygulama güncel olsa da güncelleyicinin değişmesi gerekiyorsa aynı işlemin sonucuna ve güncelleyici ayrıntılarına bakın.
   - Tarayıcıyı kapatsanız da işlem sürer. Yeniden başlatılırken `502` görürseniz arayüzün tekrar bağlanmasını bekleyin.
5. Başka bir tarayıcıda veya gizli pencerede giriş yapın. Temsili bir belgeyi dönüştürün, PDF indirmesini ve uygulamayla güncelleyicinin sürümlerini kontrol edin.

## Bildirimler ve otomatik güncellemeler {#通知と自動更新}

Güncelleme ilkesinde denetleyip bildirme (varsayılan) veya doğrulamadan sonra otomatik uygulama seçeneklerinden birini seçebilirsiniz.

- Otomatik uygulama yalnızca kararlı sürümleri kapsar.
- Bir sürüm adayını ayrı bir test ortamında denemek için yayımlanan etiketi `vX.Y.Z-rc.N` biçiminde belirtin.

## Önceki sürüme dönme {#前の版へ戻す}

Bu sürümde yalnızca uygulamayı geri alamazsınız. Güncelleme öncesinde doğrulanan kurtarma noktasından veritabanını ve depolama alanının tamamını kurtarma noktasının manifestinde belirtilen, kaynağı doğrulanmış sürümle birlikte geri yükleyin. [Verileri geri yükleme](/tr/docs/backups/#データを復旧する場合)

En yüksek `schema_migrations.version` değeri, o sürümün `deploy/migrations` dizinindeki son dosyanın numarasıyla eşleşmelidir (v1.7.8 → 49, v1.7.3–v1.7.7 → 48, v1.7.2 → 32).

**[v1.7.3–v1.7.8](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v173-through-v178)** Bu sürümler imzalı TeX güvenlik duyurularını destekler. Varsa v1.7.2 için kalan Runtime geçersiz kılma ayarlarını kaldırın. Koruma duraklatılmışsa Image Manager yeniden denetimden sonra duraklatmayı kaldırır. Duyuru kataloğu yayımlanana kadar duraklatma sürebilir. Bu durumda yayımdan sonra veya v1.8 ya da sonrasına güncellediğinizde sona erer.

Yalnızca **[v1.7.2](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md#recovering-v172)** sürümüne dönerken geçersiz kılma ayarlarıyla Runtime’ı koruyun ve `--record-recovery-pause` çıktısını kurtarma günlüğüne kaydedin.

[Eski sürümlerden geçiş ve kurtarma](/tr/docs/reference/#旧版からの移行と特殊復旧) ile [güncelleyici belirtimi ve saklama ilkesine](https://github.com/n624-dev/latex-renderer/blob/main/docs/update-recovery.md) bakın.
