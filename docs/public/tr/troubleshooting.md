---
slug: troubleshooting
category: Sorun giderme ve güvenlik
title: Sorun giderme
description: Giriş, kurulum, dönüştürme ve indirme sorunlarının nedenlerini belirleyin.
navOrder: 60
updated: "2027-01-02"
since: "v1.0.0"
revision: "42fab0a6667e"
translatedFrom: "ff0af188ed88"
---

## Nereden başlamalı {#確認する順序}

1. Genel bir olay veya bakım olup olmadığını görmek için **[hizmet durumunu](/status/) kontrol edin**.
2. **Mevcut işi kontrol edin.** Dönüştürmeyi başlattıysanız **Geçmiş** bölümünde aynı işi açın veya CLI’de `n624-latex jobs get <jobId>` çalıştırın.
3. **Tanılamayı ve günlüğü inceleyin.** Web’de sonuç sayfasındaki tanılamayı açın. CLI’de `.render/errors.json` ile ayrıntılı `.render/compile.log` günlüğüne bakın. Oluşturulan dosyalardaki hatalar için tanılama iletisinde belirtilen kaynak dosyayı düzeltin.

Açık sorunları ve geçmişi görmek için yönetim menüsünden [Bildirimler](/admin/notifications/) sayfasını açın. Sayı, okunmamış açık bildirimleri gösterir. Sorunu incelemek için bildirimdeki bağlantıyı izleyin. Herkes için okundu olarak işaretlemek sorunu kapatmaz.

Yazı tipi bildirimlerini yalnızca sahipler görür. Son 24 saatteki geçici hatalar doğrulanmış hasardan ayrı gösterilir. Lisans ve güvenlik uyarıları inceleme gerektirir. Hasar ve uyumluluk değişiklikleri için yeniden denetim başarılı olmalıdır. Otomatik işlem hatalarında başarılı bir yeniden deneme veya açık müdahale gerekir.

Yöneticiler `n624-latex admin notifications list` komutunu çalıştırabilir veya `n624-latex admin` menüsünden `notifications` seçebilir. Geçmiş için `--all` ekleyin. `n624-latex admin notifications get ID` ayrıntıları gösterir. `n624-latex admin notifications seen ID --yes` bildirimi herkes için okundu olarak işaretler. Sorun giderildiğinde bildirim kapanır. Yedek uyarılarını yalnızca sahipler görebilir.

[Bildirim gönderimi](/tr/docs/server-setup/#notification-delivery) — Sunucu sorun başladığında ve çözüldüğünde bildirim gönderir ve en fazla beş kez dener. Sahipler hataları ve kuyruk sayısını kontrol edip ayarları düzeltebilir ve test gönderebilir.

## Sık karşılaşılan sorunlar {#代表的な問題}

### Kurulum ve giriş {#インストール-ログイン}

- **`n624-latex` bulunamıyor.**
  Yeni bir terminal veya PowerShell penceresi açın. Sorun sürerse [Linux veya macOS’ta PATH](/tr/docs/client/#linux-macos) ya da [Windows kurulum yönergeleri](/tr/docs/windows/#インストール) bölümünü inceleyin.
- **Web uygulamasına giriş yapılamıyor.**
  Kayıtlı hesabı ve yöneticinin belirttiği yöntemi (parola, OIDC veya Cloudflare Access) kullanın. ChatGPT veya Claude’dan bağlantı takılıyorsa [Remote MCP bağlantısını denetleme](/tr/docs/mcp/#chatgptなどの接続を確認する) bölümüne bakın.
- **CLI `401` veya `403` döndürüyor.**
  Kayıtlı anahtarı denetlemek için `n624-latex auth status` çalıştırın. Yöneticiden anahtarın etkin olduğunu ve `render:create` ile `render:read:own` izinlerine sahip olduğunu doğrulamasını isteyin. Gerekirse [anahtarı yeniden kaydedin](/tr/docs/cli/#認証). Kendi sunucunuz varsa [sunucu URL’sini (`LATEX_RENDER_BASE_URL`)](/tr/docs/cli/#接続先サーバー) de kontrol edin.

### Yükleme ve dönüştürme {#アップロード-変換}

- **ZIP’te ana belge bulunamıyor.**
  Varsayılan giriş kökteki `main.tex` dosyasıdır. Üst klasörü de arşive ekleyip eklemediğinizi denetleyin veya belgenin göreli yolunu belirtin. [ZIP hazırlama](/tr/docs/projects/#構成) bölümüne bakın.
- **Dosya boyutu veya uzantısı reddediliyor.**
  Gereksiz üretilmiş dosyaları ve desteklenmeyen dosyaları kaldırın ya da `.latexrenderignore` yapılandırın. [Kabul edilen dosyaları ve sınırları](/tr/docs/projects/#制限) inceleyin.
- **Dönüştürme kuyrukta kalıyor veya bağlantı kesiliyor.**
  Sunucu çalışmaya devam ediyor olabilir. Yeni iş oluşturmadan önce aynı sonuç sayfasını açın veya aynı iş kimliğini sorgulayın.
- **Paket veya yazı tipi eksik ya da süre doluyor.**
  Kullanılabilir adları [işleme ortamında](/app/environment/) arayın. Süre doluyorsa günlüğün durduğu noktanın yakınında karmaşık makroları, büyük görselleri ve TikZ çizimlerini denetleyin.

### Dosya indirme {#成果物の取得}

- **PDF var ancak SVG yok.**
  **Kısmi başarı** görünüyorsa önce PDF’yi kaydedip **Yalnızca SVG'yi yeniden dene** seçeneğini kullanın. [SVG çıkarmayı yeniden deneme](/tr/docs/outputs/#pdf-はあるが-svg-が失敗した場合) bölümüne bakın.
- **PNG önizlemesi hâlâ hazırlanıyor.**
  Kısa bir süre bekleyin veya aynı sayfayı yeniden açın. Nihai PDF’yi beklemeden indirebilirsiniz.
- **Hedef kullanımda veya `OUTPUT_BUSY` görünüyor.**
  Çıktı PDF’sini açık tutan görüntüleyiciyi kapatın ya da klasöre yazan işlemin bitmesini bekleyip yeniden indirin.
- **Sonucun süresi dolmuş veya depolama alanı yetersiz.**
  Süresi dolan sonuç için kayıtlı revizyonu ya da yerel dosyaları yeniden dönüştürün. Kotanıza ulaştıysanız gereksiz tamamlanmış işleri silin. Sunucu diski doluysa yöneticiye bildirin. Artık gerekmeyen kayıtlı revizyonları da [planlayıp silebilirsiniz](/tr/docs/cli/#revision-cleanup).

## Kendi sunucunuzda işleme çıktısı depolaması {#output-storage}

Web yönetiminde **Sistem → Durum** bölümünü açın veya `n624-latex admin system status --json` komutunu çalıştırın. **Yapılandırılmış çıktı modu** ile **Etkin çıktı modu** değerlerini karşılaştırın, ardından **Çıktı koruması**, iki sınır ve **Son çıktı denetimi** alanlarını denetleyin. Neden biliniyorsa **Alternatif modun veya hatanın nedeni** altında görünür. Aynı bilgiler kurulum özetinde, `sudo n624-latex server config status` ve `sudo /usr/bin/n624-latex server setup --plan` çıktısında da yer alır.

- **Otomatik mod İzleme gösteriyor.** İşleme sürebilir. Worker sınırı aşan çıktıyı algılayınca işi durdurur, ancak kullanım algılamadan önce sınırı aşabilir. Ana makinede kullanılabilir loop aygıtları veya proje kotaları uygulanan bir ext4 ya da XFS dosya sistemi bulunup bulunmadığını denetleyin. Bazı LXC konuklarında ikisi de yoktur. Docker’ı rootless tutun ve ana makinenin doğrulayabildiği modu kullanın.
- **Açıkça seçilen mod Kullanılamıyor gösteriyor veya son denetim başarısız oldu.** Nedeni ve çıktı hizmeti ile worker günlüklerini okuyun. Hazırlanmış depolama kullanıyorsanız bağlı ve yazılabilir olduğunu, worker ile kapsayıcının eşlenen UID’sinin çalışma alanına erişebildiğini denetleyin. Seçilen modu onarın veya sunucu kurulumunda başka bir mod seçin. Worker açıkça seçilen moddan kendiliğinden çıkmaz.
- **ZFS, Btrfs veya harici depolama Kısmi ya da Yalnızca izleme gösteriyor.** Bildirilen ortak sınırları ve ayarlanan çıktı miktarı için uygulanıp uygulanmadıklarını denetleyin. Fazla büyük ayrılan alan, ZFS’nin eşzamansız proje hesabı veya kapsayıcı ana makinesinin gizlediği kota bilgileri yüzünden yazma sırasında tek denetim canlı izleme olabilir.
- **tmpfs bellek uyarısı veriyor veya büyük bir belge başarısız oluyor.** Ön denetim, tmpfs çıktı payını hem TeX bellek sınırına hem de başlatma eşiğine ekler ve ikisini ana makinenin bellek sınırıyla karşılaştırır. **Otomatik (önerilen)** seçildiğinde çıktılar tmpfs’ye yazılmaz.

Ana makine gereksinimlerini karşıladıktan sonra bu komutları root olarak çalıştırın. Yardımcı betik worker’dan önce etkinleştirme soketini durdurur, ardından ayarlı moda göre worker’ı veya soketini başlatır.

```sh
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-worker.service
systemctl restart latex-renderer-output.service
/usr/local/bin/node /opt/latex-renderer/current/deploy/scripts/http-services.mjs start latex-renderer-worker.service
```

Etkin modu ve sonucu yeniden denetleyin. Mod değişikliği ve gereksinimler için [İşleme çıktısı depolaması](/tr/docs/self-hosting/#output-storage) bölümüne bakın.

## Bir hizmet bellek sınırı nedeniyle yeniden başlıyor {#service-memory-limits}

`systemctl show -p Result,NRestarts,MemoryCurrent UNIT` komutunu çalıştırın ve hizmet günlüğünü `journalctl -u UNIT` ile okuyun. Herkese açık MCP ağ geçidi kendi günlük ad alanına yazar. Onun için `--namespace=latex-renderer-mcp-gateway` ekleyin.

- **`Result=oom-kill`.** Çekirdek birimin bir işlemini sonlandırdı. Birim `MemoryMax` altında olsa bile ana makinenin tamamında bellek tükenmesi buna yol açabilir.
- **Günlükte `Reached heap limit` veya `JavaScript heap out of memory` görünüyor.** Node.js’in `MemoryHigh` ile sınırlanan JavaScript yığını tükendi. İşlem kendini durdurduğundan `Result`, `oom-kill` yerine `core-dump` veya `signal` gösterir.
- **Hizmet yeniden başlamadan yavaşlıyor.** Bellek kullanımı `MemoryHigh` üzerinde kalıyor ve çekirdek belleği geri alıyor.

Bellek tükenmesiyle sonlandırmada `/sys/fs/cgroup/system.slice/<unit>/memory.events` değişikliklerini yeniden başlatma anındaki çekirdek günlüğüyle (`journalctl -k`) karşılaştırın. `oom_kill` sayacı iki tür bellek tükenmesini de sayar. `max` artışı birimin kesin sınırına baskı olduğunu gösterir. cgroup yeniden oluşturulduğunda sayaçlar sıfırlanabilir.

- Günlükte `Memory cgroup out of memory` varsa sınırlanan cgroup’un birimin kendisi olduğunu doğrulayın. Yalnızca kendi sınırını aştıysa ve ana makinede boş RAM varsa `MemoryHigh` ile `MemoryMax` değerlerini bir drop-in ile artırın.
- Günlükte genel bir `Out of memory` varsa yükü azaltın veya RAM ekleyin. Birim sınırını artırmak işe yaramaz.

Herkese açık MCP ağ geçidi ve aracıda `GATEWAY_MAX_*` veya `RENDERER_RELAY_MAX_*` değerlerinin artırılıp artırılmadığını da denetleyin. [Hizmet bellek sınırları](/tr/docs/self-hosting/#service-memory-limits) bölümüne bakın.

## İşler sunucu kaynaklarını bekliyor {#resource-wait}

Sunucu kaynaklarını bekleyen bir iş kuyrukta kalır ve koşullar karşılanınca otomatik olarak başlar. Yalnızca beklemek işin başarısız olmasına yol açmaz. Artık gerekmiyorsa iptal edebilirsiniz.

Worker boştaysa ve bekleyen iş yoksa son ölçümün eski olması normaldir. Kaynaklar bir sonraki dönüştürmeden önce yeniden ölçülecek.

Yöneticiler karşılanmayan koşulları, ölçülen ve gereken değerleri ve ölçüm zamanını [Sistem sayfasındaki](/admin/system/) **Başlama koşulu** satırında veya `n624-latex admin system status --json` çıktısındaki `rendering.admission` alanında görebilir. Sunucuyu incelemek için şu komutları çalıştırın.

```sh
free -m
cat /proc/pressure/memory /proc/pressure/io
df -h
df -i
```

- **Boş RAM az.** Gerekmeyen hizmetleri durdurun veya RAM ekleyin. Gereken boş RAM sunucunun RAM’inden büyükse hiçbir iş başlayamaz. Bu durumda bir uyarı görünür; ayarı gözden geçirin.
- **Baskı yüksek.** `vmstat 5` ile yedeklemeleri, büyük kopyalama işlemlerini ve swap kullanımını araştırın. Bir sınırı yükseltmeden önce nedeni bulun.
- **Ölçüm başarısız oluyor.** PSI okunamazsa işler en fazla 30 saniye bekler, ardından bu denetim olmadan başlar. Sayfada **Ölçüm yok** görünür.

## Yardım isteme {#問い合わせ}

- **Sunucu yöneticisi.** Sorunun saatini, hangi işlemin durduğunu, hata kodunu ve varsa iş kimliğini (`job_...`) iletin.
- **Hata bildirmek veya iyileştirme önermek** için [herkese açık sorun listesini](https://github.com/n624-dev/latex-renderer/issues) kullanın. Ne yaptığınızı, sorunu yeniden oluşturma adımlarını ve koşullarını, varsa hata kodunu yazın. Hassas bilgileri çıkarın.
- **Resmî ChatGPT eklentisi hakkında özel destek** için [contact@n624.jp](mailto:contact@n624.jp) adresine yazın. Gizlilik soruları ve bağlantı verilerinin silinmesi istekleri için de bu adresi kullanın. İlk iletide işlemi açıklayın ve varsa hata kodunu ekleyin.

API anahtarlarını, çerezleri, özgün belgeleri, PDF’leri ve düzenlenmemiş tam günlükleri herkese açık bildirimlere veya ilk e-postaya eklemeyin.
