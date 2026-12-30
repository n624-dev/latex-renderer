---
slug: ai-connections
category: Yapay zekâ ve MCP
title: Yapay zekâ bağlantıları (Kendi sunucunuz)
description: ChatGPT veya Claude’u kendi Renderer sunucunuza bağlayın ve erişimi yönetin.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "a9402f87b70a"
translatedFrom: "c8b74e2519c7"
---

Bu kılavuz, ortak ağ geçidi üzerinden kendi sunucunuza bağlanmanız içindir. [Yapay zekâ bağlantıları (Bu site)](/tr/docs/mcp/)

Ortak ağ geçidi istekleri iletir. Belgeleri işlemek için kendi barındırdığınız LaTeX Renderer sunucusunda bir hesabınız olmalı ve yapay zekâ bağlantıları etkinleştirilmelidir. Belgeler, işler ve çıktı dosyaları bağlı Renderer sunucusunda saklanır.

## Uygulamayı ekleme {#アプリを追加する}

Yöneticinin HTTPS aktarım hizmetini veya aracıyı bir kez etkinleştirmesi gerekir. HTTPS bağlantısı için kendi sunucunuzun adresini sonraki ağ geçidi sayfasında girin.

**Claude’un herkese açık dizini**

`Connectors` → `Discover` yolunu izleyip `LaTeX Renderer` seçeneğini bulun ve seçin. Bağlanmak için `Connect` veya `Install` düğmesine basın.

**Claude için alternatif yöntem**

1. Özel bir bağlayıcı eklemek için bağlayıcılar sayfasında `Add` → `Custom` → `Web` yolunu izleyin.
2. Bir ad ve genel ağ geçidinin URL’sini (`https://latex-mcp.n624.jp/mcp`) girip `Continue` düğmesine basın.
3. Otomatik algılanan OAuth ayarlarını koruyun. `OAuth client` alanında `Use Claude’s published identity (Recommended)` seçeneğini belirleyin. Ek başlık girmeden `Add` düğmesine basın.

LaTeX Renderer henüz ChatGPT dizininde yer almıyor. ChatGPT’yi veya Claude’da özel bir bağlayıcıyı elle yapılandırmak için aşağıdaki tabloyu kullanın.

| Alan | ChatGPT | Claude |
| --- | --- | --- |
| İlk adım | Web sürümünde uygulama ayarlarından geliştirici modunu açın ve bir uygulama oluşturun. | Özel bir bağlayıcı eklemek için bağlayıcılar sayfasında `Add` → `Custom` → `Web` yolunu izleyin. |
| Ad | Daha önce kullanmadığınız bir ad | İstediğiniz bir ad |
| MCP sunucusunun URL’si | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Kimlik doğrulama | OAuth | OAuth (otomatik algılanır) |
| İstemci kimliği ve gizli anahtarı | İkisini de boş bırakın | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Ek başlıklar | — | Yok |

Planınızı ve çalışma alanı ayarlarını kontrol edin.

## Bağlantı yöntemini seçme {#renderer-への接続方式を選ぶ}

Kimin erişim istediğini ve tarayıcının hangi siteye döneceğini kontrol edin. Alan adları aynıysa yalnızca bir kez gösterilir. Yalnızca **Uygulamanın bildirdiği ad (doğrulanmadı)** bilgisine güvenmeyin. İsteği veya yerel bir uygulamaya dönüşü beklemiyorsanız **İptal** seçeneğini kullanın.

### HTTPS {#https}

Yönetici 443 numaralı bağlantı noktasında herkese açık HTTPS erişimini yapılandırdıysa **LaTeX Renderer adresiniz** alanına `latex.example.com` gibi bir ad girin veya tarayıcıdaki sayfa adresini yapıştırın. **Devam et** seçeneğiyle Renderer oturumunu açın. Onaylamadan önce sağ üstteki hesabı kontrol edin.

### Aracı {#エージェント}

Örneğin yerel ağ veya VPN üzerinden Renderer’a erişebildiğinizi doğrulayın.

1. Özel sunucuda yöneticinin ağ geçidine bağlanan bir aracı kaydetmesi ve başlatması gerekir. **Bağlantı kodu al** seçeneğini kullanın.
2. Renderer oturumunu açın ve hesap menüsünden **Yapay zekâ bağlantıları** bölümünü açın. Menüde yoksa sunucu adresinin sonuna `/oauth/relay` ekleyip bu adresi açın. **Bağlantı kodu** alanına sekiz rakamı girin ve **Devam et** seçeneğini kullanın. Varsayılan olarak onay sayfasını açtığınız andan itibaren erişimi onaylamak için beş dakikanız vardır. Süre dolduğunda kod da geçerliliğini yitirir.
3. Uygulamayı ve izinleri kontrol edin. **Erişime izin ver** seçeneğini, ardından ilk tarayıcıda **Onayı kontrol et** seçeneğini kullanın.

### İzinler {#権限}

Varsayılan izinler `mcp:read` ve `mcp:render` seçenekleridir.

- **Belgeleri ve sonuçları görüntüleme** (`mcp:read`) — Uygulama günlükleri ve ayarları da okuyabilir, dosyaları indirebilir.
- **Belge oluşturma, düzenleme ve dönüştürme** (`mcp:render`) — Belgeye dosya da ekleyebilir ve belgeden dosya silebilir.
- **Dönüştürmeleri durdurmaya izin ver** (`mcp:cancel`) — Sırada bekleyen ve devam eden dönüştürmeleri durdurabilir.
- **Projelerin ve dönüştürme sonuçlarının silinmesine izin ver** (`mcp:delete`) — Revizyonları da silebilir, sonuçların saklama süresini ve son sürümü değiştirebilir.
- **Kişisel yazı tiplerini indirmeye ve kaydetmeye izin ver** (`mcp:fonts:prepare`) — Uygulama yalnızca size ait kişisel yazı tiplerini indirip kaydedebilir. Bu seçeneği işaretlemezseniz ilgili araçlar listede görünmez. Varsayılan olarak kapalıdır. Bu sürüm yalnızca seçiminizi saklar. Yazı tipi indirmez veya kaydetmez. [v1.12.2 Stable sonrasındaki izin değişiklikleri](/tr/docs/updates/#permission-changes)

Renderer’da görevleri iptal etme ve kayıtlı projelerle sonuçları silme izinlerini ayrı ayrı seçin. İkisi de başlangıçta kapalıdır. Silme için okuma veya işleme izni gerekir. Bu izni aynı anda verebilirsiniz. İzin eklemek için yeniden bağlanın. Yalnızca izin verilen araçlar listelenir. Liste eskiyse uygulamada yenileyin.

Eski Renderer sürümlerine HTTPS ile bağlanırken ağ geçidi yalnızca uygulama isterse işaretlenmemiş iptal kutusunu gösterir. Silme için açık bir istek ve önceden verilmiş okuma veya işleme izni gerekir.

Bir izin seçmeniz istenirse geri dönüp birini seçin. Eski bir aracıyla kod üzerinden bağlandığınızda Renderer, iptal kutusunu yalnızca uygulama isterse gösterir. Kutu başlangıçta işaretli değildir. Bu yolla silme izni veremezsiniz.

Ağ geçidinde **Sunucu**, **Hesap** ve **İzinler** bilgilerini kontrol edip **Bağlantıyı onayla** seçeneğini kullanın.

**Bağlantıyı kontrol etmek için ilk mesaj**

> Bu sunucuda LuaLaTeX ve TikZ kullanabilir miyim? Lütfen herhangi bir şey derlemeden önce kontrol et.

## Ekler ve indirmeler {#添付とダウンロード}

**ChatGPT** için dosya URL’lerinden içe aktarma açık olmalıdır. HTTPS bağlantısında ekleri Renderer, aracı bağlantısında ağ geçidi alır.

Bir TeX ZIP arşivi, 2–100 ayrı dosya veya inceleme için bir PDF (en fazla 20 MiB) ekleyin. PDF ve rapora kabulden itibaren bir saat erişebilirsiniz.

[Ek içe aktarma sonucunu alma](/tr/docs/mcp/#添付の取り込み結果を確認する) / [ChatGPT’ye eklenen PDF’yi inceleme](/tr/docs/mcp/#chatgptに添付したpdfを検査する)

**Claude**’un yerleşik dosya aktarımı için dizin kaydı, sunucu onayı ve uygun bir hesap gerekir. Özel bağlayıcı tek başına yetmez. Claude’da dosya aktarımını açın. Doğrudan yükleme varsayılan olarak kapalıdır ve ağ geçidinin izin verdiği, `mcp:render` yetkili bir profil gerektirir.

Aktarım açıksa Claude tek seferde bir ZIP, 1–10 boş olmayan dosya veya inceleme için bir PDF kabul eder. Yanıt başına en fazla on dosya indirilebilir.

Dosya ekleyemiyorsanız ZIP arşivini [Renderer web uygulamasından](/tr/docs/web/) yükleyin veya [parçalar hâlinde gönderin](/tr/docs/mcp/#chunked-upload).

Renderer varsayılan olarak ZIP başına 20 MiB, açıldıktan sonra toplam 100 MiB ve en fazla 500 dosya kabul eder.

Örnek ayarlarda aracı üzerinden tek seferde toplam 20 MiB içe aktarılabilir ve dosya başına 200 MiB indirilebilir. İstemci ve sunucu sınırları da geçerlidir. Korumalı PDF ve ZIP bağlantılarını onay verdiğiniz tarayıcıda açın ve paylaşmayın. Süre dolunca (varsayılan on dakika) yeni bağlantı isteyin. Büyük dosyalar için Renderer web uygulamasını kullanın.

## Bağlantıları yönetme {#接続を管理する}

Onay verdiğiniz tarayıcıda [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) sayfasını açın. Süre dolunca (en fazla 30 gün) uygulamadan yeniden bağlanın.

- **Bağlantıyı kes** — Belgeleri koruyarak bu erişimi sonlandırır. Ardından **Bağlantıyı unut** ile kaydı kaldırın.
- **Bağlantı yöntemini değiştir** — Aynı kurulum ve hesapta diğer yöntemi onaylayın. İzinleri genişletemez veya süreyi uzatamazsınız.
- **Yeniden oturum aç** — HTTPS için istendiğinde ilk hesapla mevcut izinleri onaylayıp **Oturumu onayla** seçeneğini kullanın.

Ağ geçidi bağlantı bilgilerini, hesap kimliklerini, Renderer sağlarsa görünen adları, yetkileri ve şifreli HTTPS kimlik bilgilerini saklar. Aracının özel anahtarı sunucunuzda kalır. Ağ geçidi kaynakları, ekleri ve sonuçları kalıcı olarak kaydetmeden iletir. Yapay zekâ hizmetinin gizlilik politikasını da inceleyin.

## Sorun giderme {#接続できないとき}

- HTTPS üzerinden oturum açtıktan sonra aynı anda iki özdeş onay sayfası açılırsa bağlantıyı yalnızca birinde onaylayın.
- **Renderer bağlantısı doğrulanamadı** — Herkese açık HTTPS adresini, Renderer sürümünü ve aktarma ayarlarını kontrol edip yeniden deneyin.
- `agent_upgrade_required` / `renderer_upgrade_required` — Yöneticiden aracıyı ve Renderer’ı güncellemesini isteyin.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — İçe aktarma kapalı. Yöneticiden açmasını isteyin. [ChatGPT ekleri](/tr/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Dosya kaynağına izin verilip verilmediğini kontrol edin. [ChatGPT ekleri](/tr/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Bağlantı süresi dolarsa aynı dosyaları yeniden eklemeden önce içe aktarmanın tamamlanıp tamamlanmadığını kontrol edin. [Ek içe aktarma sonucunu alma](/tr/docs/mcp/#添付の取り込み結果を確認する)
- `gateway_busy` durumunda `retryAfterSeconds` saniye bekleyin. Yanıt gelmezse yazma işlemini yinelemeden önce sonucu kontrol edin.
- `SVG_NOT_RETRYABLE` — Yalnızca PDF oluşturulduysa ve SVG başarısız olduysa SVG’yi yeniden deneyin.
- `RETENTION_CONFLICT` — Depolama modunu ve mevcut korumaları kontrol edin. Yalnızca bireysel modda korumasız sonuçları sabitleyebilir ve mevcut korumaları kaldırabilirsiniz. Son kullanma süresini yalnızca erişilebilir, korumasız ve artık kullanılmayan sonuçlar için değiştirin.
- `invalid_client` hatasında adresi kontrol edip uygulamayı yeniden kaydedin.
- Kod geçersizse baştan başlayın. **Çevrimdışı** durumunda yöneticiden aracıyı kontrol etmesini isteyin.
- **Bakımda** veya `429` durumunda bekleyin. Kesintiden sonra yeniden göndermeden önce işi kontrol edin.

## Sunucu yönetimi {#管理者向けの操作}

- [Renderer’ı genel ağ geçidine bağlama](/tr/docs/self-hosting/#ai-relay)
- [ChatGPT ekleri](/tr/docs/self-hosting/#chatgpt-attachments)
- [Kendi genel ağ geçidinizi yönetme](/tr/docs/self-hosting/#public-mcp-gateway)
