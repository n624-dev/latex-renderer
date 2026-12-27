---
slug: ai-connections
category: Yapay zekâ ve MCP
title: Yapay zekâ bağlantıları (Kendi sunucunuz)
description: ChatGPT veya Claude’u kendi Renderer sunucunuza bağlayın ve erişimi yönetin.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "5e8d1910f1eb"
translatedFrom: "73262aaff6c1"
---

Bu kılavuz, ortak ağ geçidi üzerinden kendi sunucunuza bağlanmanız içindir. [Yapay zekâ bağlantıları (Bu site)](/tr/docs/mcp/)

Ortak ağ geçidi istekleri iletir. Belgeleri işlemek için kendi barındırdığınız LaTeX Renderer sunucusunda bir hesabınız olmalı ve yapay zekâ bağlantıları etkinleştirilmelidir. Belgeler, işler ve çıktı dosyaları bağlı Renderer sunucusunda saklanır.

## Uygulamayı ekleme {#アプリを追加する}

Yöneticinin HTTPS aktarım hizmetini veya aracıyı bir kez etkinleştirmesi gerekir. Her iki tablodaki URL **genel ağ geçidine** aittir.

**ChatGPT** — Web sürümünde uygulama ayarlarından geliştirici modunu açın ve bir uygulama oluşturun.

| Alan | Değer |
| --- | --- |
| Ad | Daha önce kullanmadığınız bir ad |
| MCP sunucusunun URL’si | `https://latex-mcp.n624.jp/mcp` |
| Kimlik doğrulama | OAuth |
| İstemci kimliği ve gizli anahtarı | İkisini de boş bırakın |

**Claude** — Eklentiler bölümünde ekleme menüsünü açın ve özel bir bağlayıcı seçin.

| Alan | Değer |
| --- | --- |
| Sunucu URL’si | `https://latex-mcp.n624.jp/mcp` |
| Ad | İstediğiniz bir ad |
| Oturum açma yöntemi | OAuth (otomatik algılanır) |
| OAuth istemcisi | `Claude's OAuth client (CIMD)` |
| Ek başlıklar | Yok |

Entegrasyon henüz iki dizinde de listelenmiyor. Planınızı ve çalışma alanı ayarlarını kontrol edin.

Her iki uygulamada da ağ geçidi sayfasına **kendi LaTeX Renderer adresinizi** girin, örneğin `latex.example.com`. LaTeX Renderer hesabınızla oturum açın. Özel bir sunucu için bağlantı kodu kullanın.

Kimin erişim istediğini ve tarayıcının hangi siteye döneceğini kontrol edin. Alan adları aynıysa yalnızca bir kez gösterilir. Yalnızca **Uygulamanın bildirdiği ad (doğrulanmadı)** bilgisine güvenmeyin. İsteği veya yerel bir uygulamaya dönüşü beklemiyorsanız **İptal** seçeneğini kullanın.

## Bağlantı yöntemini seçme {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Yönetici 443 numaralı bağlantı noktasında herkese açık HTTPS erişimini yapılandırdıysa **LaTeX Renderer adresiniz** alanına `latex.example.com` gibi bir ad girin veya tarayıcıdaki sayfa adresini yapıştırın. **Devam et** seçeneğiyle Renderer oturumunu açın ve erişimi onaylayın.

### Aracı {#エージェント}

Örneğin yerel ağ veya VPN üzerinden Renderer’a erişebildiğinizi doğrulayın.

1. Özel sunucuda yöneticinin ağ geçidine bağlanan bir aracı kaydetmesi ve başlatması gerekir. **Sunucuma internetten erişilemiyor** → **Bağlantı kodu al** seçeneğini kullanın.
2. Renderer oturumunu açın ve hesap menüsünden **Yapay zekâ bağlantıları** bölümünü açın. Menüde yoksa sunucu adresinin sonuna `/oauth/relay` ekleyip bu adresi açın. **Bağlantı kodu** alanına sekiz rakamı girin ve **Devam et** seçeneğini kullanın. Varsayılan olarak onay sayfasını açtığınız andan itibaren erişimi onaylamak için beş dakikanız vardır. Süre dolduğunda kod da geçerliliğini yitirir.
3. Uygulamayı ve izinleri kontrol edin. **Erişime izin ver** seçeneğini, ardından ilk tarayıcıda **Onayı kontrol et** seçeneğini kullanın.

### İzinler {#権限}

Varsayılan izinler `mcp:read` ve `mcp:render` seçenekleridir. Renderer’da görevleri iptal etme ve kayıtlı projelerle sonuçları silme izinlerini ayrı ayrı seçin. İkisi de başlangıçta kapalıdır. Silme için okuma veya işleme izni gerekir. Bu izni aynı anda verebilirsiniz. İzin eklemek için yeniden bağlanın. Yalnızca izin verilen araçlar listelenir. Liste eskiyse uygulamada yenileyin.

- **Belgeleri ve sonuçları görüntüleme** (`mcp:read`) — Uygulama günlükleri ve ayarları da okuyabilir, dosyaları indirebilir.
- **Belge oluşturma, düzenleme ve dönüştürme** (`mcp:render`) — Belgeye dosya da ekleyebilir ve belgeden dosya silebilir.
- **Dönüştürmeleri durdurmaya izin ver** (`mcp:cancel`) — Sırada bekleyen ve devam eden dönüştürmeleri durdurabilir.
- **Projelerin ve dönüştürme sonuçlarının silinmesine izin ver** (`mcp:delete`) — Revizyonları da silebilir, sonuçların saklama süresini ve son sürümü değiştirebilir.

Eski Renderer sürümlerine HTTPS ile bağlanırken ağ geçidi yalnızca uygulama isterse işaretlenmemiş iptal kutusunu gösterir. Silme için açık bir istek ve önceden verilmiş okuma veya işleme izni gerekir.

Bir izin seçmeniz istenirse geri dönüp birini seçin. Eski bir aracıyla kod üzerinden bağlandığınızda Renderer, iptal kutusunu yalnızca uygulama isterse gösterir. Kutu başlangıçta işaretli değildir. Bu yolla silme izni veremezsiniz.

Ağ geçidinde **Sunucu**, **Hesap** ve **İzinler** bilgilerini kontrol edip **Bağlantıyı onayla** seçeneğini kullanın.

**Bağlantıyı kontrol etmek için ilk mesaj**

> Bu sunucuda LuaLaTeX ve TikZ kullanabilir miyim? Lütfen herhangi bir şey derlemeden önce kontrol et.

## Ekler ve indirmeler {#添付とダウンロード}

ChatGPT’den içe aktarma etkinse bir TeX ZIP arşivi, 2–100 ayrı dosya veya inceleme için bir PDF (en fazla 20 MiB) ekleyin. PDF ve rapora kabulden itibaren bir saat erişebilirsiniz.

Renderer varsayılan olarak ZIP başına 20 MiB, açıldıktan sonra toplam 100 MiB ve en fazla 500 dosya kabul eder.

HTTPS bağlantısında ekleri Renderer, aracı bağlantısında ağ geçidi alır.

Claude’un yerleşik dosya aktarımı için dizin kaydı, sunucu onayı ve uygun bir hesap gerekir. Aktarım açıksa Claude tek seferde bir ZIP, 1–10 boş olmayan dosya veya inceleme için bir PDF kabul eder. Yanıt başına en fazla on dosya indirilebilir.

Örnek ayarlarda aracı üzerinden tek seferde toplam 20 MiB içe aktarılabilir ve dosya başına 200 MiB indirilebilir. İstemci ve sunucu sınırları da geçerlidir. Korumalı PDF ve ZIP bağlantılarını onay verdiğiniz tarayıcıda açın ve paylaşmayın. Süre dolunca (varsayılan on dakika) yeni bağlantı isteyin. Büyük dosyalar için Renderer web uygulamasını kullanın.

## Bağlantıları yönetme {#接続を管理する}

Onay verdiğiniz tarayıcıda [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) sayfasını açın. Süre dolunca (en fazla 30 gün) uygulamadan yeniden bağlanın.

- **Bağlantıyı kes** — Belgeleri koruyarak bu erişimi sonlandırır. Ardından **Bağlantıyı unut** ile kaydı kaldırın.
- **Bağlantı yöntemini değiştir** — Aynı kurulum ve hesapta diğer yöntemi onaylayın. İzinleri genişletemez veya süreyi uzatamazsınız.
- **Yeniden oturum aç** — HTTPS için istendiğinde ilk hesapla mevcut izinleri onaylayıp **Oturumu onayla** seçeneğini kullanın.

Ağ geçidi bağlantı bilgilerini, hesap kimliklerini, Renderer sağlarsa görünen adları, yetkileri ve şifreli HTTPS kimlik bilgilerini saklar. Aracının özel anahtarı sunucunuzda kalır. Ağ geçidi kaynakları, ekleri ve sonuçları kalıcı olarak kaydetmeden iletir. Yapay zekâ hizmetinin gizlilik politikasını da inceleyin.

## Sorun giderme {#接続できないとき}

- **Renderer bağlantısı doğrulanamadı** — Herkese açık HTTPS adresini, Renderer sürümünü ve aktarma ayarlarını kontrol edip yeniden deneyin.
- `agent_upgrade_required` / `renderer_upgrade_required` — Yöneticiden aracıyı ve Renderer’ı güncellemesini isteyin.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Yöneticiden içe aktarma ayarlarını kontrol etmesini isteyin. Bağlantı süresi dolarsa aynı dosyaları yeniden eklemeden önce içe aktarmanın tamamlanıp tamamlanmadığını kontrol edin.
- `invalid_client` hatasında adresi kontrol edip uygulamayı yeniden kaydedin.
- Kod geçersizse baştan başlayın. **Çevrimdışı** durumunda yöneticiden aracıyı kontrol etmesini isteyin.
- **Bakımda** veya `429` durumunda bekleyin. Kesintiden sonra yeniden göndermeden önce işi kontrol edin.

## Sunucu yönetimi {#管理者向けの操作}

Genel adresi kontrol etmek için sunucu ayarlarında **HTTPS aktarma** bölümünü açın. `/mcp` ve `/.well-known/oauth-protected-resource/mcp` yollarına 443 numaralı bağlantı noktasından HTTPS ile erişilebilmelidir.

Durumu `sudo n624-latex server ai https status --json` ile de kontrol edebilirsiniz. Değişikliği `sudo n624-latex server ai https enable` veya `sudo n624-latex server ai https disable` ile inceleyin ve onaylamak için komutu `--approval ID` ekleyerek tekrarlayın. Normalde Remote MCP yeniden başlar. Hizmet durdurulmuşsa veya hata nedeniyle durmuşsa kapatma ayarı hizmet başlatılmadan kaydedilir. Sonraki başlatmada aktarım kapalı kalır. Aktarımı kapattığınızda aracıyla paylaşılan anahtar korunur.

`server ai` için eski `server chatgpt` adı da geçerlidir. `--skip` ile kurulumu erteleyin. Aracıyı `sudo n624-latex server ai --connect https://latex-mcp.n624.jp` ile kaydedin. Hizmeti ayrıca yapılandırıp başlatın ve `sudo n624-latex server ai --status` ile kontrol edin.

`--stop` hizmeti durdurur ve devre dışı bırakır. `--retire-key` önce anahtarı iptal eder, ardından hizmeti durdurur ve devre dışı bırakır. Anahtarı yenilemek için kayıt komutuna `--rotate-agent-key` ekleyin. Anahtar başarıyla yenilendikten sonra aracı hizmetini yeniden başlatın. `--retire-key` sonrasında yeniden kaydolursanız bunun yerine `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` komutunu çalıştırın.
