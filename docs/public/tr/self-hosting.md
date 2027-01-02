---
slug: self-hosting
category: Kendi sunucunuzda barındırma
title: LaTeX Renderer’ı kendi sunucunuzda işletme
description: Desteklenen bir yapılandırma seçin, ana makineyi hazırlayın ve hizmeti güncelleme ve yedeklemeleriyle birlikte kurun.
navOrder: 63
updated: "2027-01-02"
since: "v1.2.0"
revision: "1ab4a97744c7"
translatedFrom: "c6bf33bd1db8"
---

## Kurulum seçenekleri {#現在の提供状況}

[APT paketini](/tr/docs/client/#debian-ubuntu-の-apt-パッケージ) kurup sihirbazı çalıştırarak bir sunucu hazırlayabilirsiniz. Sihirbaz HTTPS’yi, oturum açma yöntemini ve ilk sahibi ayarlar.

### İlk kurulum sırası {#初回導入の順序}

1. **Sunucuyu hazırlayın.** [Desteklenen sistemleri ve erişim yollarını](#対応する構成) kontrol edip [Docker Engine ve Nginx’i kurun](#準備するもの).
2. **APT paketini kurun.** `n624-latex` paketini kurmak için [Debian ve Ubuntu yönergelerini](/tr/docs/client/#debian-ubuntu-の-apt-パッケージ) izleyin.
3. **Sunucuyu yapılandırın.** Root olmayan dağıtım hesabından `sudo /usr/bin/n624-latex server setup --plan` çalıştırın. Eksik gereksinimleri giderip [tarayıcıda kuruluma](/tr/docs/server-setup/#ブラウザで開く) geçin.
4. **İlk PDF’nizi oluşturun.** Yapılandırılan HTTPS URL’sini açın, [giriş yapıp bir deneme belgesi dönüştürün](#導入完了の確認). İlk TeX ortamını sihirbaz hazırlar.

Var olan sunucu için [Yönetimden güncelleme](/tr/docs/updates/) bölümüne bakın. Tar arşivi kullanacaksanız [elle kurulum yönergelerini](#v1-6-9をダウンロードして検証) izleyin.

## LAN’da otomatik HTTPS {#lan-内の自動-https}

**Akebi** sunucunun özel IP adresinden türetilen bir HTTPS URL’si ayarlamanızı sağlar. Paylaşılan sertifika hizmetiyle başlayabilirsiniz. [Akebi ile LAN’da HTTPS kullanma](/tr/docs/lan-https/) bölümüne bakın.

## Desteklenen yapılandırmalar {#対応する構成}

APT ile amd64 veya arm64 üzerinde Debian 12/13 ya da Ubuntu 24.04/26.04 çalıştıran, `systemd` kullanan tek bir ana makineye yeni kurulum yapılabilir. LaTeX derlemesi özel bir kullanıcıyla rootless Docker üzerinde çalışır.

| Dağıtım modu (`DEPLOYMENT_MODE`) | Giriş noktası | Oturum açma yöntemleri |
| --- | --- | --- |
| `standalone` | Nginx, Caddy, Apache veya LAN’da HTTPS (Akebi) | Yerel parola, OIDC veya ikisi |
| `cloudflare` | Cloudflare Tunnel ve Worker | Cloudflare Access veya yerleşik kimlik doğrulama (parola, OIDC veya ikisi) |

- **OIDC.** Kuruluşunuzun kimlik sağlayıcısını (IdP) kullanabilirsiniz.
- **Cloudflare Access.** Kullanıcılar için Cloudflare’da bir Access uygulaması hazırlayın.
- **Yerel parolalar.** Kullanıcıları dış IdP olmadan sunucu yönetiminde kaydedin.
- **Parolalar ve OIDC.** Yerleşik kimlik doğrulamada `AUTH_BACKEND=native`, `AUTH_PASSWORD_ENABLED=true` ve `AUTH_OIDC_ENABLED=true` ile ikisini etkinleştirin. Tek yöntemli eski yapılandırmalarda `AUTH_MODE` kullanın.

## Sunucuyu hazırlama {#準備するもの}

Yönetim araçlarını güvenilir paketlerden yalnızca root kullanıcısının yazabildiği dizinlere kurun. [Node.js 24/26 ve Corepack](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-updater.md#register-independent-tools) araçlarını ayrı kurduysanız ilk yapılandırmadan önce kaydedin. Yükseltme sırasında [ön kontrol yönergelerini](/tr/docs/updates/#update-preflight) izleyin.

Updater için 4 GiB boş alan ayırın. Yedekleri yüklüyorsanız `BACKUP_UPLOAD_EXECUTABLE` değerini `/usr/local/bin` dışında güvenilir bir programın yoluna ayarlayın.

- **Çalışma hesabı.** Root olmayan bir hesapla bağlanın ve kurulum komutlarını `sudo` ile çalıştırın.
- **Disk.** İlk denetim `/opt` veya `/var/lib` içeren her dosya sisteminde **en az 5 GiB boş alan** gerektirir. TeX imajları, sürümler, çıktılar ve şifrelenmiş yedekler için ek alan ayırın.
- **Docker Engine.** Resmî depodan Docker Engine ve `docker-ce-rootless-extras` paketini kurun. Sihirbaz derleme için rootless Docker’ı ayarlar. [Debian](https://docs.docker.com/engine/install/debian/) veya [Ubuntu](https://docs.docker.com/engine/install/ubuntu/) için resmî yönergelere bakın.
- **Nginx.** `sudo apt install nginx` ile kurun. Yeni APT kurulumları, hizmet Caddy, Apache veya Cloudflare ile yayımlansa bile Nginx’in kurulu olduğunu denetler.
- **Erişim ve TLS.** Kendi HTTPS’niz için ana makine adı, sertifika ve özel anahtar hazırlayıp yerleşik HTTPS’nin adresini ve portunu boş bırakın. Cloudflare için Tunnel, DNS ve Worker hazırlayın. [LAN’da HTTPS gereksinimlerine](#lan-内の自動-https) bakın.
- **Kimlik bilgileri**
  - OIDC için verenin URL’si, istemci kimliği ve sırrı ve ilk sahibin sabit `subject` değeri gerekir.
  - Cloudflare Access için Access uygulamasının bilgileri ve sahibin `subject` değeri gerekir.
  - Parola kullanırken sahibin giriş adını ve ilk parolasını hazırlayın.
- **Dışarı doğru bağlantı.** Sunucunun GitHub Releases ve Attestations, GHCR (`ghcr.io`), TeX Live arşivleri ve Debian veya Ubuntu paket depolarına HTTPS erişimi olmalıdır.
- **APT paketi.** Node.js içerir. [APT yönergelerine](/tr/docs/client/#debian-ubuntu-の-apt-パッケージ) bakın.

## Kurulumu doğrulama {#導入完了の確認}

1. Yapılandırdığınız HTTPS URL’sinde `/admin/` açıp kurulumda kaydedilen sahip olarak giriş yapın.
2. Aynı URL’de `/app/` açın, [örnek `main.tex` dosyasını](/tr/docs/#最短でpdfを作る) seçip **PDF’ye dönüştür** düğmesine basın.
3. Sonuç sayfasındaki PDF’yi açıp örnek metnin göründüğünü doğrulayın.

> [!DETAILS] Ek hizmet ve çıktı denetimleri
>
> Yöneticiler herkese açık URL üzerinden deneme dönüştürmesi yapabilir. Testin verdiği API anahtarı hemen ardından iptal edilir.
>
> ```bash
> sudo sh /opt/latex-renderer/current/deploy/scripts/smoke-test-production.sh
> ```
>
> Normal bir kullanıcının girişini, herkese açık kılavuzları, TeX ortamında listelenen imaj ve dilleri, Japonca belge veya SVG gibi sık kullanılan çıktıları da denetleyebilirsiniz.

### Kullanıcı kaydetme ve anahtar verme {#利用者と-api-キーの発行}

`/admin/` üzerinde sahip olarak giriş yapabildiğinizde kullanıcıları kaydedin. Birden fazla giriş yöntemi varsa önce birini seçin.

- Parolayla giriş için en az 12 karakter girin veya **Parola oluştur** seçeneğini kullanın. Kullanıcıyı oluşturmadan önce **Kopyala** düğmesiyle parolayı kopyalayıp güvenli bir yerde saklayın. Daha sonra parolayı göremezsiniz.
- **Cloudflare Access / OIDC** — Önce uygulama adresini gönderin. Oturum açınca **Erişim iste** seçeneğini kullanın. **Yönetim → Kullanıcılar** bölümünde kimliği doğrulayın, rolü seçip onaylayın veya reddedin. Mevcut bir kullanıcıyı yalnızca sahip ad veya e-posta ile seçebilir. Bağlantı, hesabın tüm yetkilerini verir. Onaydan sonra tekrar oturum açın. İstek 14 gün geçerlidir. Ret sonrası 7 gün bekleyin. İstekler kapalıysa kullanıcı oluştururken **Tanımlayıcıyla ekle** seçeneğini kullanın.
- **Web ve Remote MCP.** **Kullanıcılar** bölümünde kullanıcıyı oluşturun, seçilen giriş yöntemi için kimliğini kaydedin ve web uygulamasının URL’sini iletin.
- **CLI, Local MCP ve HTTP API.** Kullanıcıyla ilişkili bir hizmet hesabı oluşturun. **API anahtarları → API anahtarı ver** bölümünde `render:create` ve `render:read:own` kapsamlarıyla bir işleme anahtarı (`lrk_...` önekiyle) verip güvenli bir kanaldan iletin. Hesap devre dışıyken API anahtarları çalışmaz. Hesap yeniden etkinleştirildiğinde, sahibi etkinse süresi dolmamış ve iptal edilmemiş anahtarlar tekrar çalışır.

### Gizli değeri alınamayan bir API anahtarını yenileme {#発行済み-api-キーのシークレットを受け取れなかった場合}

Anahtar oluşturulduysa ancak yalnızca bir kez gösterilen gizli değer alıcıya ulaşmadıysa anahtarı iptal edin ve aynı hizmet hesabı için gereken izinlerle yenisini oluşturun.

Yönetim CLI’sinde oluşturulan anahtarın kimliğini, hizmet hesabını ve izinlerini bulun. Örnek, bir işleme anahtarını yeniden oluşturur. Kimlikleri, adı ve izinleri kendi değerlerinizle değiştirin.

```bash
n624-latex admin api-keys list --query render-client
n624-latex admin api-keys get KEY_ID
n624-latex admin api-keys revoke KEY_ID --yes
n624-latex admin api-keys create --service-account SERVICE_ACCOUNT_ID \
  --name render-client --scope render:create render:read:own
```

`/admin/` içinde **API anahtarları** bölümünü açın ve anahtarı adına ve önekine göre bulun. **Ayrıntılar** altında anahtar kimliğini, hizmet hesabını ve izinleri doğrulayın. O satırda **İptal et** düğmesine tıklayıp onaylayın. Ardından **API anahtarını ver** seçeneğini açın, hizmet hesabını, anahtar türünü ve gereken izinleri seçin, bir ad girin ve **Ver** düğmesine tıklayın. **Kopyala** düğmesine tıklayın, anahtarı güvenli bir yere kaydedin ve **Kapat** düğmesine tıklayın. Anahtar yalnızca bir kez gösterilir. Güvenli bir kanaldan iletin.

## Renderer’ı genel ağ geçidine bağlama {#ai-relay}

Yöneticinin HTTPS aktarım hizmetini veya aracıyı bir kez etkinleştirmesi gerekir.

**HTTPS**

Genel adresi kontrol etmek için sunucu ayarlarında **HTTPS aktarma** bölümünü açın. `/mcp` ve `/.well-known/oauth-protected-resource/mcp` yollarına 443 numaralı bağlantı noktasından HTTPS ile erişilebilmelidir.

Durumu `sudo n624-latex server ai https status --json` ile de kontrol edebilirsiniz. Değişikliği `sudo n624-latex server ai https enable` veya `sudo n624-latex server ai https disable` ile inceleyin ve onaylamak için komutu `--approval ID` ekleyerek tekrarlayın. Normalde Remote MCP yeniden başlar. Hizmet durdurulmuşsa veya hata nedeniyle durmuşsa kapatma ayarı hizmet başlatılmadan kaydedilir. Sonraki başlatmada aktarım kapalı kalır. Aktarımı kapattığınızda aracıyla paylaşılan anahtar korunur.

**Aracı**

`server ai` için eski `server chatgpt` adı da geçerlidir. `--skip` ile kurulumu erteleyin. Aracıyı `sudo n624-latex server ai --connect https://latex-mcp.n624.jp` ile kaydedin. Hizmeti ayrıca yapılandırıp başlatın ve `sudo n624-latex server ai --status` ile kontrol edin.

`--stop` hizmeti durdurur ve devre dışı bırakır. `--retire-key` önce anahtarı iptal eder, ardından hizmeti durdurur ve devre dışı bırakır. Anahtarı yenilemek için kayıt komutuna `--rotate-agent-key` ekleyin. Anahtar başarıyla yenilendikten sonra aracı hizmetini yeniden başlatın. `--retire-key` sonrasında yeniden kaydolursanız bunun yerine `sudo systemctl enable --now latex-renderer-public-mcp-agent.service` komutunu çalıştırın.

[Uygulamayı ekleme](/tr/docs/ai-connections/#アプリを追加する)

### ChatGPT ekleri {#chatgpt-attachments}

Doğrudan Remote MCP ve HTTPS aktarımında dosyaları Renderer alır. `REMOTE_MCP_FILE_ORIGINS` tanımsız veya boşsa içe aktarma kapalıdır. Aracı için [ağ geçidi ayarlarına](#public-mcp-gateway) bakın.

OpenAI dosya dağıtım sunucularını belirtmez. Sunucular değişirse sabit liste çalışmayabilir (`ATTACHMENT_ORIGIN_INVALID`). ChatGPT için `/etc/latex-renderer/renderer.env` dosyasında `REMOTE_MCP_FILE_ORIGINS=*` kullanmak pratiktir.

> [!WARNING]
> `*` tek başına kullanılmalıdır. Karma liste başlatmayı engeller. Böylece oturum açmış ve `mcp:render` yetkisi olan kullanıcılar, hizmetin süre, boyut ve eşzamanlılık sınırları içinde 443 numaralı bağlantı noktasından genel HTTPS URL’lerine erişmesini sağlayabilir.
>
> Her iki seçenek de kimlik bilgilerini, URL parçalarını, yönlendirmeleri, doğrudan yazılan IP adreslerini, özel ağ adreslerini ve bilinen Renderer ve ağ geçidi adlarını reddeder. Bilinmeyen diğer adlar gözden kaçabilir. İmzalı URL’leri ve sunucu adlarını günlüğe yazmayın.

`sudo systemctl restart latex-renderer-remote-mcp.service` komutunu çalıştırın. ChatGPT araçlarını yenileyin, `get_renderer_capabilities` ile `attachmentImport` değerini kontrol edin ve ZIP içe aktarmayı ve PDF incelemeyi deneyin. Kapatmak için `REMOTE_MCP_FILE_ORIGINS` değerini temizleyin, hizmeti yeniden başlatın ve araçları yenileyin.

Yalnızca kesin bir liste için doğrudan Remote MCP’ye bağlı test hesabıyla `get_profile` çağrısı yapın. Hesap kimliğini `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` olarak ayarlayın, hizmeti yeniden başlatın ve araçları yenileyin. ChatGPT’ye örnek dosya ekleyip `verify_attachment_delivery_origin` aracını çağırın. Araç dosyayı indirmeden yalnızca HTTPS kaynağını döndürür. Genel ağ geçidi bu aracı sunmaz.

Doğrulanmış HTTPS kaynaklarını (DNS adları, bağlantı noktası 443) `REMOTE_MCP_FILE_ORIGINS` alanına virgülle ayırarak yazın. `REMOTE_MCP_ATTACHMENT_VERIFICATION_USER` ayarını kaldırın, hizmeti yeniden başlatın ve araçları yenileyin.

### Kendi genel ağ geçidinizi yönetme {#public-mcp-gateway}

`/etc/latex-renderer-mcp-gateway/gateway.env` dosyasını düzenleyin. Yeni yüklemeleri duraklatın. Ağ geçidini yeniden başlatmadan önce çağrıların, yüklemelerin ve yeniden tamamlama denemelerinin aynı süreçte bitmesini bekleyin.

Dışarıya bağlanan aracıda dosyaları ağ geçidi alır. `GATEWAY_FILE_ORIGINS` tanımsızsa yalnızca `https://files.oaiusercontent.com` kabul edilir. Boş değer içe aktarmayı kapatır. Doğrulanmış kaynakları virgülle ayırın veya ChatGPT için `GATEWAY_FILE_ORIGINS=*` kullanın. Aynı [erişim kuralları ve istisnalar](#chatgpt-attachments) geçerlidir. Yeniden başlattıktan sonra araçları yenileyip ZIP ve PDF’yi deneyin.

- [Ek sınırları](https://github.com/n624-dev/latex-renderer/blob/main/RESOURCE_LIMITS.md#attachment-imports-and-pdf-inspections) — Renderer (`REMOTE_MCP_MAX_ATTACHMENT_IMPORTS=8`, `REMOTE_MCP_ATTACHMENT_TIMEOUT_MS=45000`), Aracı üzerinden aktarım (`GATEWAY_MAX_ATTACHMENT_TRANSFERS=8`, `GATEWAY_ATTACHMENT_TIMEOUT_MS=45000`).
- Çağrılar `GATEWAY_MAX_OPERATIONS` (süreç başına 256) ve `GATEWAY_MAX_OPERATIONS_PER_PROFILE` (genellikle profil başına 32) sınırlarını paylaşır. `0` ilgili sınırı kaldırır. İki çağrıyı aşmak için eski `GATEWAY_MAX_OPERATIONS=2` ayarını artırın veya kaldırın.
- `GATEWAY_QUEUE_WAIT_MS` genellikle 10000 ms beklemeye izin verir. `0` hemen reddeder. `GATEWAY_MAX_QUEUED` (toplam 16) ve `GATEWAY_MAX_QUEUED_PER_PROFILE` (genellikle profil başına 4) kuyruğu sınırlar. Kuyruk dolduğunda veya bekleme süresi sona erdiğinde ağ geçidi `gateway_busy` döndürür. Bu sınır, indirme başlamadan önceki bekleme süresi için de geçerlidir.
- `GATEWAY_ORDINARY_RESPONSE_BYTES` (varsayılan 160 KiB) üzerindeki yanıtların tamamı `GATEWAY_LARGE_BUDGET_BYTES` (varsayılan 48 MiB) sınırına sayılır. `GATEWAY_MAX_RESPONSE_BYTES` her yanıtı sınırlar (örnekte 24 MiB). Genel sınıra veya profil sınırına (`GATEWAY_LARGE_BUDGET_BYTES_PER_PROFILE`) ulaşıldığında yeni çağrılar ve HTTPS ile aracı dosya kanalı üzerinden yapılan okumalar bekler. İptal işlemleri devam eder. Yer veya bellek ayıran yanıtlar için boyuttan bağımsız olarak varsayılan teslim süresi, yanıt hazır olduğunda başlayan 60 saniyedir (`GATEWAY_REPLY_DELIVERY_MS`). [Hizmetlerin bellek sınırlarını](#service-memory-limits) ve [tüm ayarları](https://github.com/n624-dev/latex-renderer/blob/main/docs/public-mcp-gateway.md) inceleyin.

`GATEWAY_NATIVE_UPLOADS=off` doğrudan yüklemeyi varsayılan olarak gizler. `test` listedeki profillere, `on` tüm profillere yükleme sunar. İkisi de `mcp:render` gerektirir. Tam yetkiyle varsayılan olarak 74, yükleme açıkken 77 araç sunulur. İndirmeler ve URL’den içe aktarma bağımsızdır.

`test` için her hesapla ağ geçidi üzerinden `get_profile` çağrısı yapın. Her `structuredContent.id` değerini `GATEWAY_NATIVE_UPLOAD_TEST_PROFILE_IDS` alanına kopyalayın (bir veya daha çok farklı kimlik, boşluksuz ve virgülle ayrılmış). `off` ve `on` için listeyi boş bırakın.

## Güncelleme ve geri alma {#更新とロールバック}

### Uygulamayı güncelleme {#アプリケーションを更新する}

[Yükseltmeden önce](/tr/docs/updates/#update-preflight)

- Sahip olarak **Yönetim → Güncellemeler** bölümünü açın. [Sunucuyu güncelleme veya önceki sürüme dönme](/tr/docs/updates/) bölümüne bakın.
- TeX Live sürümünü veya dilleri değiştirmek için **Yönetim → TeX ortamı** bölümünü açın. [TeX ortamını yapılandırma](#tex環境の初期設定) bölümüne bakın.

> [!DETAILS] 履歴資料　Geçiş ve özel kurtarma durumları
>
> ### v1.2.x root güncelleyiciden ayrıcalıkları ayrılmış güncelleyiciye geçme {#v1-2-xのroot-updaterから権限分離updaterへ移行する場合}
>
> [Güncelleyici geçiş yönergelerine](/tr/docs/reference/#v1-2-xのroot-updaterから権限分離updaterへ移行する場合) bakın.
>
> ### GNU tar çıkarmayı Function not implemented ile durduruyor {#gnu-tarの展開がfunction-not-implementedで停止する場合}
>
> [Çıkarma hatası işlemlerine](/tr/docs/reference/#gnu-tarの展開がfunction-not-implementedで停止する場合) bakın.
>
> ### Değişiklik kilidi kullanımda {#mutation-lockが使用中と表示される場合}
>
> [Kilidi tutan süreci belirleme](/tr/docs/reference/#mutation-lockが使用中と表示される場合) bölümüne bakın.

## Yedeklemeler {#バックアップ}

Düzenli yedekler, güncelleme öncesi noktalar, geri yükleme denemeleri ve kurtarma için [Yedek oluşturma, doğrulama ve geri yükleme](/tr/docs/backups/) bölümüne bakın. Geri yüklemeden sonra denetim dışa aktarım konumu uyuşmuyorsa [Denetim günlüklerini kurtarma](/tr/docs/reference/#監査ログの復旧) bölümüne bakın.

## Sorun giderme {#問題が起きた場合}

| Belirti | Önce denetlenecekler |
| --- | --- |
| `/app/` açılamıyor | DNS, TLS sertifikası, Tunnel veya vekil ayarları ve yerel hizmetlerin başlama sırası |
| Yalnızca yöneticiler giriş yapamıyor | Açıkça kayıtlı sahip kimliği veya kimlik bilgisi, `AUTH_MODE`, veren, hedef kitle ve roller |
| TeX imajı alınamıyor | `ghcr.io` için HTTPS erişimi, paket görünürlüğü ve etiket mimarisi |
| TeX değişikliği uzun sürüyor | İşlem kimliği ve hassas bilgiler ayıklanmış Image Manager günlükleri |
| Güncelleme reddediliyor | Sürümün değişmezliği, arşiv özeti, güncelleme yolu ve boş alan |
| Ana makine hazırlığı güvensiz yol nedeniyle duruyor | `/var/lib/latex-renderer` sahibinin `root:latex-renderer` ve kipinin `2770` olduğunu doğrulayın |
| Yalnızca güncellemeler ekranı çalışmıyor | Dağıtımda `client-dist/manifest.json` varlığı ve Admin Web durumu |
| Dönüştürme başlamıyor | Kuyruk durumu, en az 5 GiB boş alan, işçi hizmeti ve rootless Docker soketi |
| Güncellemenin hemen ardından sorun çıkıyor | Geri almaya karar vermeden önce yeni iş alımını durdurup önceki ve yeni uygulama/ortam sürümlerini denetleyin |

İşlem kimliğini, hatanın oluştuğu aşamayı ve paylaşılabilir hata kodunu kaydedin. [Sorun giderme](/tr/docs/troubleshooting/), [Hesap ve belge güvenliği](/tr/docs/security/) ve [Dağıtım ayarları ve yapılandırma dosyaları (DEPLOYMENT.md)](https://github.com/n624-dev/latex-renderer/blob/main/DEPLOYMENT.md) bölümlerine bakın.

## Hizmet bellek sınırları {#service-memory-limits}

Sürekli çalışan hizmetler geçici bellek ve görev sınırlarıyla başlar. Değerler üretim ana makinelerindeki ölçümlerden sonra gözden geçirilecektir.

| Hizmetler | `MemoryHigh` | `MemoryMax` |
| --- | --- | --- |
| `latex-renderer-api`, `latex-renderer-admin-api`, `latex-renderer-internal-api`, `latex-renderer-remote-mcp` | 1 GiB | 1,5 GiB |
| `latex-renderer-public-mcp-gateway` | 1,5 GiB | 2 GiB |
| `latex-renderer-web`, `latex-renderer-standalone-gateway`, `latex-renderer-public-mcp-agent` | 768 MiB | 1 GiB |

Her hizmet ayrıca `TasksMax=256`, `MemorySwapMax=0` ve `OOMPolicy=stop` ayarlar. Çekirdek bellek boşaltmak için birimin bir işlemini sonlandırırsa systemd hizmeti durdurur ve yeniden başlatır.

Bu sınırlar denetimden çıkan tek bir hizmeti sınırlar. Her birim için ayrı geçerlidir, RAM ayırmaz ve ana makinenin tamamında bellek tükenmesini önlemez. Üç API, uzak MCP ve web hizmetinin toplam `MemoryMax` değeri yaklaşık 7 GiB, bağımsız ağ geçidiyle 8 GiB’dir. Bu, küçük ana makinelerin RAM’ini şimdiden aşar. Herkese açık MCP ağ geçidi ve aracı aynı ana makinede 2 GiB ve 1 GiB ekler. Küçük ana makinelerde işleme worker’ına, işlerine ve işletim sistemine yeterli RAM kalacak şekilde sınırları düşürün.

Node.js, JavaScript yığınının boyutunu bu sınırlara göre belirler. Uygulamada `MemoryHigh`, yığını kendi değerinin yarısından biraz fazlasıyla sınırlar: 768 MiB için yaklaşık 432 MiB, 1 GiB için 560 MiB ve 1,5 GiB için 864 MiB. Önceki sürümler ana makinenin RAM’ini temel alıyordu.

Sınırları değiştirmek için gerçekten çalışan birimin adıyla `sudo systemctl edit UNIT` komutunu çalıştırın, yeni değerleri ekleyin ve hizmeti yeniden başlatın:

```ini
[Service]
MemoryHigh=1536M
MemoryMax=2G
```

Birleşik web hizmetinden önce kurulan ana makinelerde hizmetin adı `latex-renderer-admin-web.service` olur. Drop-in dosyasını bu adla oluşturun. `systemctl status latex-renderer-web.service latex-renderer-admin-web.service` hangisinin yüklü olduğunu gösterir. `/etc/systemd/system/UNIT.d/` altındaki drop-in dosyaları uygulama güncellendiğinde korunur.

Herkese açık MCP ağ geçidi ve aracının sınırları, ayarlanan istek sınırlarını karşılamalıdır. `gateway.env` içinde `GATEWAY_MAX_*` veya `agent-limits.env` içinde `RENDERER_RELAY_MAX_*` değerini artırırsanız aynı hizmetin `MemoryHigh` ve `MemoryMax` değerlerini de artırın. Hata türlerini ayırt etmek için sorun gidermedeki [Hizmet bellek sınırları](/tr/docs/troubleshooting/#service-memory-limits) bölümüne bakın.

## İşleme çıktısı depolaması {#output-storage}

Çıktı depolaması, bir işleme aşaması çalışırken geçici dosyaları tutar. Worker sonuçları kabul etmeden önce mantıksal boyutu ve dosya ile dizin sayısını da denetler. Kayıtlı belgelerin ve çıktıların kendi depolama sınırları vardır.

| Mod | Ana makine gereksinimleri ve çıktı koruması |
| --- | --- |
| `auto` — Otomatik (önerilen) | Sırasıyla **ext4 birimi** ve **Proje kotası** seçeneklerini dener. Dosya sisteminin iki sınırı da doğrulanmış olmalıdır. İkisi de çalışmazsa **İzleme** kullanılır. Böylece kullanılabilir loop aygıtı veya proje kotası olmayan LXC konukları gibi ana makinelerde işleme sürebilir. |
| `ext4-volume` — ext4 birimi | Worker doğruladıktan sonra **Tam**. Kullanılabilir loop aygıtları, disk alanı ve `e2fsprogs` ile `quota` araçları gerekir. Ana makine hizmeti bayt ve inode sınırı olan ayrı bir ext4 birimi hazırlar. |
| `project-quota` — Proje kotası | Worker mevcut ext4 veya XFS dosya sisteminde uygulanan kesin bayt ve inode sınırlarını doğruladığında **Tam**. Kurulum bunları ayrı bir dizine atar. Kota esnekse veya worker onu okuyamıyorsa ilgili sınır doğrulanmamış kalır. XFS `prjquota` kullanabilir. ext4 için `project` ve `quota` özellikleri ile etkin proje kotaları gerekir. |
| `zfs-quota` — ZFS kotası | En fazla **Kısmi**. OpenZFS araçları ve POSIX ACL desteği gerekir. Veri kümesinin doğrulanmış `quota` veya `refquota` değeri ortak bir bayt sınırı sağlayabilir. ZFS projelerinin bayt ve nesne sınırları eşzamansız uygulandığından ayrı bildirilir. |
| `btrfs-quota` — Btrfs kotası | En fazla **Kısmi**. `btrfs-progs`, ayrı bir alt birim ve worker’ın okuyabildiği kota bilgileri gerekir. Doğrulanmış bir qgroup veya basit kota ortak bir bayt sınırı sağlayabilir. Btrfs burada dosya sayısı sınırı sağlamaz. Kota hesabı, özellikle paylaşılan extent’ler ve anlık görüntülerle ek yük getirebilir. |
| `external-storage` — Harici depolama | Worker’ın doğrulayabildiklerine göre **Kısmi** veya **Yalnızca izleme**. Proxmox LXC bağlama noktası, ayrı bölüm, LVM birimi, veri kümesi, alt birim veya kotalı dizin gibi hazırlanmış bir bağlama noktası ya da dizin kullanın. Sınırlar ortak alan için geçerlidir. |
| `tmpfs` — tmpfs (önerilmez) | Worker bağlama noktasını doğruladıktan sonra **Tam**. TeX ve çıktısı ana makinenin RAM’ini paylaştığından büyük belgelerde bellek tükenebilir. Kurulum, çıktı payını TeX bellek sınırına ve boş bellek eşiğine ekler, ana makinenin bellek sınırı ikisini karşılamıyorsa uyarır. |
| `monitoring` — İzleme | **Yalnızca izleme**. Worker işleme sırasında çıktıyı denetler ve sınırı aşan aşamaları durdurur. Denetimler arasında kullanım sınırı aşabilir. |

**Tam**, dosya sisteminin çalışma alanı için bir bayt sınırı ve dosyalarla dizinler için bir inode sınırı uyguladığı anlamına gelir. **Kısmi**, ortak depolamada geçerli en az bir sınırın doğrulandığını belirtir. **Yalnızca izleme**, ayarlanan çıktı miktarı için iki sınırın da doğrulanmadığını belirtir. Otomatik mod, mevcut dosya sistemini değiştirmeden iki sınırı da koyabildiği için kendine ait bir birimi yeğler. Proje kotasıyla, bu kotaların zaten etkin olduğu bir dosya sistemini kullanabilir. ZFS, Btrfs ve harici depolama modları ortak alan kullanır ve açıkça seçilmelidir. Tam işlemelerde kullanmak için `tmpfs` seçeneğini de açıkça seçin. Disk kullanan bir worker’da daha küçük çıktı payı olan bir aşama, kendi bayt sınırı bulunan ve belleği hesaba katılan özel bir tmpfs kullanabilir.

Açıkça seçilen bir mod kullanılamaz duruma gelirse durum bölümü nedenini gösterir ve worker mod düzelene kadar yeni işleme başlatmaz. Modu sunucu kurulumundan değiştirin.

ZFS, Btrfs ve harici depolama için `/var/lib/latex-renderer/output-storage` konumunda root’a ait, grup ve diğer kullanıcılara yazma izni vermeyen ayrı bir yol hazırlayın. Worker ve rootless Docker kapsayıcısının eşlenen UID’si üst dizinlerden geçebilmelidir. Kurulum orada kendi çalışma alanını ve izinlerini yönetir. Ana makinenin bölümlerini, dosya sistemlerini, bağlama noktalarını veya kotalarını değiştirmez. Ana makine bir LXC konuğu olsa bile Docker rootless kalır.

Web yönetiminde **Sistem → Durum** bölümünü açın ve **Yapılandırılmış çıktı modu**, **Etkin çıktı modu**, **Çıktı dosya sistemi**, iki sınır, **Çıktı koruması** ve **Son çıktı denetimi** alanlarını, görünüyorsa **Alternatif modun veya hatanın nedeni** alanını denetleyin. Aynı veriler `n624-latex admin system status --json` çıktısındaki `rendering.output` alanında bulunur. Ana makinede `sudo n624-latex server config status` bunları `output` olarak gösterir, `sudo /usr/bin/n624-latex server setup --plan` da çıktı durumunu ve uyarıları içerir.

Modu değiştirmek için `sudo /usr/bin/n624-latex server setup --web` veya `--cui` açın ve **Kapasite ve zaman limitleri → Çıktı depolama modu** seçeneğini seçin. Değişikliği gözden geçirip uygulayın, ardından web yönetiminde etkin modu ve sınırları denetleyin. Otomasyonda `--set runtime.outputMode=MODE` değişikliğini `server config preview` ile önizleyin, sonra aynı değişikliği ve dönen `--approval` kimliğini `server config apply` komutuna verin.

## TeX ortamını değiştirme {#tex環境の初期設定}

İlk kurulum derleme ortamını hazırlar. Dil eklemek veya TeX Live sürümünü değiştirmek için **Yönetim → TeX ortamı** (`/admin/tex-environment/`) bölümünü açın. Şu örnek İngilizce ve Japoncayı destekler.

| Ayar | Önerilen değer |
| --- | --- |
| Seçim yöntemi | `latest` (sabit tarihli etikette mimarinizle eşleşeni seçin) |
| Dil | `collection-langenglish`, `collection-langjapanese` |
| Normal otomatik güncellemeler | `weekly` |

**Seçim yöntemi → Tarih** seçeneğini seçin ve **Sürüm** alanına `2026-12-03-r2` (`-r2`–`-r99`) girin. Normal güncellemeler elle yapılacak. Eksik imaj yalnızca ek içermeyen bir tarih seçildiğinde yerel olarak derlenebilir. Bu seçenek varsayılan olarak açıktır. `operator.managerBuilder=true` ayarı için yayımlanmış bir temel imaj gerekir.

- `n624-latex admin tex apply --image 2026-12-03-r2 --language collection-langenglish collection-langjapanese --auto-update off --reason "2026-12-03-r2" --yes`
- `n624-latex admin tex status` çıktısında `current.debianSnapshot` değerini kontrol edin.
- Kimliği `n624-latex admin tex history` ile bulun ve ayrıntıları `n624-latex admin tex operation <id>` ile görüntüleyin.

Normal güncellemeler için `daily`, `weekly`, `monthly` veya `manual` seçin. Haftalık ve aylık etiketler sabittir. Güvenlik güncellemelerini ayrıca açarsanız elle güncelleme modunda veya sabitlenmiş bir imajda bile imzalı bir düzeltme uygulanabilir. Önem düzeyi ve önerilen düzeltmeler için `n624-latex admin tex status`, geçmiş için `n624-latex admin tex history` kullanın.

- Genel GHCR paketinden yalnızca dilsiz **temel imaj** indirilir ve özetine göre sabitlenir. Sunucu seçilen diller ve güncel işleyici koduyla bir **çalışma zamanı imajı** oluşturur. Aynı yapılandırmaya sahip yerel imaj varsa yeniden kullanılır. Çalışma zamanı imajları dışarıya yayımlanmaz.
- Tarayıcıyı kapatsanız da derleme sürer. Sonrasında yönetim ekranında etkin ortamı ve dilleri denetleyin. İndirme başarısızsa `ghcr.io` için HTTPS erişimini ve mimari uyumluluğunu doğrulayın.

### Otomatik disk temizliği {#自動容量整理}

> [!DETAILS] Kullanılmayan imajları ve derleme önbelleğini temizleme
>
> Image Manager varsayılan olarak kullanılmayan yönetilen imajları 24 saatte bir temizler. Etkin temel imaj ve çalışma ortamını, geri alma için öncekileri ve yapılandırmada başvurulan imajları korur. Diğerleri oluşturulduktan 24 saat sonra silinebilir. Kullanılmayan derleme önbelleği için 2 GiB hedeflenir, tüm Docker’a sınır konmaz.
>
> Değerleri `/etc/latex-renderer/renderer.env` içinde ayarlayıp TeX güncellemesi yapılmıyorken `sudo systemctl restart latex-renderer-image-manager.service latex-renderer-worker.service` ile uygulayın.
>
> ```dotenv
> IMAGE_CLEANUP_INTERVAL_HOURS=24
> IMAGE_CLEANUP_RETENTION_HOURS=24
> IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES=true
> IMAGE_BUILD_CACHE_MAX_GIB=2
> ```
>
> - [`IMAGE_CLEANUP_KEEP_PREVIEW_RUNTIMES`](/docs/server-setup/#preview-runtimes) — Önizlemeler için eski işleme imajlarını sakla. Yer kazanmak için kapatın. İlk imaj yoksa yeni önizlemeler güncel imajla oluşturulur ve farklı görünebilir.
> - `INTERVAL_HOURS` temizliği kapatmak için `0` veya `1` ile `720` saat arasında bir aralık kabul eder. Başlangıçtan 5 dakika sonra başlayarak her 5 dakikada bir temizlik zamanının gelip gelmediği denetlenir. Ortak kilit güncellemeler ve dağıtımlar sırasında temizliği erteler. Web veya CLI’den elle temizlik, saklama süresini beklemeden korunmayan öğeleri kaldırır.
> - `RETENTION_HOURS` için `0` ile `8760` saat, `BUILD_CACHE_MAX_GIB` için `0` ile `1024` GiB kabul edilir.
> - `1.3.4-rc.2` sürümünden itibaren rootless Docker’ın Buildx meta verileri root derlemeleriyle izin çakışmasını önlemek için işçinin ev dizininde `.docker/buildx-worker` altına ayrılmıştır. Otomatik temizlik eski yapılandırma imajlarını ve elle kurtarma dizinlerini atlar. Öğeleri gereksiz olduklarını doğrulamadan tek tek silmeyin. Docker veri dizinini doğrudan silmeyin.

## Kurulum ve işletim ayrıcalıkları {#sudoと通常運用の境界}

İlk kurulum sistem kullanıcıları, dizinler, `systemd` birimleri, rootless Docker ve anahtar dosyalarını `sudo` ile hazırlar. **Normal işletimde yönetim web arayüzü ve API’ye `sudo` ayrıcalıkları verilmez.**

- **TeX değişiklikleri.** Sınırlı izinli bir Unix soketi üzerinden root’a ait Image Manager’dan istenir.
- **Güncellemeler.** Bir Unix soketi root olmayan Update Manager denetleyicisine bağlanır. Denetleyici sabit işlemleri kısa ömürlü root yardımcısına devreder.
- **Karşılıklı dışlama.** Ortak kilit TeX değişiklikleriyle güncellemeleri sıraya sokar. Web ve API’den root’a keyfî komut, yol veya URL gönderilemez.

## Yapılandırma ve sırlar {#設定と秘密情報}

Makineye özgü ayar ve sırlar uygulamanın ve Git çalışma ağacının dışında, örneğin `/etc/latex-renderer/` altında tutulur.

| Yol | İçerik | Önerilen kip |
| --- | --- | --- |
| `/etc/latex-renderer/renderer.env` | Erişim profili, URL, sınırlar ve gizli olmayan IdP ayarları | `0640` |
| `/etc/latex-renderer/deployment.env` | Cloudflare profiline özgü kimlik ve belirteçler | `0600` |
| `/etc/latex-renderer/update-manager.env` | Root olmayan dağıtım hesabı | `0600` |
| `/etc/latex-renderer/gateway-worker.wrangler.jsonc` | Üretim Worker’ının bağlamaları ve yolları | `0600` |
| `/etc/cloudflared/config.yml` | Cloudflare Tunnel giriş kuralları | `0640` |
| `/etc/latex-renderer/secrets/` | Pepper ve yönetici hizmetlerinin kimlik bilgileri | Dosyaya göre |
| `/etc/latex-renderer/ticket-keys/` | Bilet imzalama anahtarları (`TICKET_SIGNING_KEY_DIR`) | Klasör `0750`, anahtar dosyaları `0440` |
| `/etc/latex-renderer/secrets/oidc-client-secret` | OIDC profilinin istemci sırrı | `0440` |

> [!WARNING]
> `.env` dosyalarını, Cloudflare belirteçlerini, Tunnel kimlik bilgilerini, API anahtarlarını, SQLite veritabanlarını, gerçek belgeleri, PDF’leri veya ayıklanmamış günlükleri Git’e eklemeyin, hata kayıtlarına ve destek isteklerine yapıştırmayın. Depodaki `*.example` dosyaları alanları gösteren şablonlardır.

## Tar arşivinden elle kurulum ve eski sürümler {#手動配置-旧版向けの構築手順-tarball-導入}

APT ve `sudo /usr/bin/n624-latex server setup` kullanıldığında sihirbaz arşiv çıkarma, ana makine hazırlığı ve sahip kaydını yürütür veya yönlendirir. `v1.12.2` dağıtımını elle yapıyorsanız ya da erişim sınırlarını veya kimlik doğrulama değişikliğini inceleyecekseniz aşağıdaki bölümü açın.

> [!DETAILS] v1.12.2 ile indirme, doğrulama, dağıtma ve sahip kaydı
>
> Yeni elle kurulumda kararlı [v1.12.2](https://github.com/n624-dev/latex-renderer/releases/tag/v1.12.2) sürümünün `latex-renderer-server-1.12.2-managed.tar.gz` arşivini kullanın. Yayımlanınca etiket ve dosyalar değişmez. Geliştirme dalı `main` üzerinden doğrudan dağıtım ve TeX’in yerel `docker build` işlemi desteklenen işletim kapsamında değildir.
>
> ### v1.12.2 sürümünü indirip doğrulama {#v1-6-9をダウンロードして検証}
>
> `asset=` değerini `version=` ile eşleştirin. v1.8 ve sonraki sürümlerde `latex-renderer-server-$version-managed.tar.gz` kullanın. Önceki sürümlerde dosya adından `-managed` kısmını çıkarın.
>
> `curl`, `jq`, `tar`, `sha256sum` ve `gh attestation verify` destekleyen GitHub CLI hazırlayın. Node.js ve Corepack daha sonra ana makine hazırlanırken kurulur.
>
> Normal kullanıcı olarak aşağıdakileri aynı Bash oturumunda çalıştırın. GitHub Releases SHA-256 değeri ve GitHub Actions kaynak imzası doğrulanır. Kaynak doğrulama verileri GitHub hesabı veya belirteci gerekmeden genel API’den `gh` aracına iletilir. Bir adım başarısız olursa `bundle_root` tanımsız kalır. Nedeni düzeltip yeniden deneyin.
>
> ```bash
> version=1.12.2
> repository=n624-dev/latex-renderer
> asset="latex-renderer-server-$version-managed.tar.gz"
> unset bundle_root
> work_dir=$(mktemp -d) &&
> bash -euo pipefail -s -- "$version" "$repository" "$asset" "$work_dir" <<'BASH' && bundle_root="$work_dir/latex-renderer-server-$version"
> version=$1
> repository=$2
> asset=$3
> work_dir=$4
> release_json="$work_dir/release.json"
>
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/releases/tags/v$version" \
>   --output "$release_json"
> jq -e --arg version "$version" --arg asset "$asset" '
>   .immutable == true and
>   .tag_name == ("v" + $version) and
>   any(.assets[]; .name == $asset and (.digest | test("^sha256:[a-f0-9]{64}$")))
> ' "$release_json"
>
> asset_url=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .browser_download_url' "$release_json")
> asset_digest=$(jq -r --arg asset "$asset" '.assets[] | select(.name == $asset) | .digest' "$release_json")
> curl --proto '=https' --tlsv1.2 --fail --location --silent --show-error \
>   "$asset_url" --output "$work_dir/$asset"
> printf '%s  %s\n' "${asset_digest#sha256:}" "$work_dir/$asset" | sha256sum --check -
> attestation_response="$work_dir/attestations.json"
> attestation_bundle="$work_dir/attestations.jsonl"
> curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
>   "https://api.github.com/repos/$repository/attestations/$asset_digest" \
>   --output "$attestation_response"
> jq -ce '.attestations | length > 0' "$attestation_response" >/dev/null
> jq -c '.attestations[].bundle' "$attestation_response" > "$attestation_bundle"
> gh attestation verify "$work_dir/$asset" \
>   --bundle "$attestation_bundle" \
>   --repo "$repository" \
>   --signer-workflow "$repository/.github/workflows/server-release.yml" \
>   --source-ref "refs/tags/v$version" \
>   --deny-self-hosted-runners
>
> tar -xzf "$work_dir/$asset" -C "$work_dir"
> BASH
> ```
>
> ### Ana makineyi hazırlama {#ホストを準備}
>
> Depolama izinleri için `setfacl`, kısıtlı güncelleyicide arşiv çıkarma için `bsdtar` ve ZIP denetimi için `unzip` kurun. Node.js 26 veya 24 (`/usr/local/bin/node` ve `/usr/local/bin/corepack`) ve rootless Docker araçlarını resmî yönergelerle kurun. `cloudflare` için ayrıca `cloudflared` kurun. Update Manager dağıtım kullanıcısı için belirtilen pnpm sürümünü Corepack ile kurar ve doğrular.
>
> ```bash
> sudo apt-get install --no-install-recommends acl libarchive-tools unzip
> command -v setfacl
> /usr/bin/bsdtar --version
> command -v unzip
>
> /usr/local/bin/node --version
> /usr/local/bin/corepack --version
> command -v dockerd-rootless-setuptool.sh
> # Only for DEPLOYMENT_MODE=cloudflare
> cloudflared --version
> ```
>
> Her zamanki dağıtım hesabından ana makineyi ilklendirin ve `latex-render-worker` için rootless Docker’ı ayarlayın.
>
> ```bash
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/install-host.sh"
> sudo sh "${bundle_root:?Complete release verification first}/deploy/scripts/configure-rootless-docker.sh"
> ```
>
> ### Ana makineye özgü yapılandırmayı oluşturma {#ホスト固有設定を作成}
>
> Yeni bir elle kurulumda `renderer.env` içinde `RENDERER_OUTPUT_MODE` değerini ayarlayın. Varsayılan `auto` değeridir. Modların gereksinimleri ve yönetilen kurulumu değiştirme adımları [İşleme çıktısı depolaması](/tr/docs/self-hosting/#output-storage) bölümündedir.
>
> Tüm profillerde `renderer.env` oluşturup `PUBLIC_ORIGIN`, `DEPLOYMENT_MODE` ve `AUTH_MODE` ayarlayın. `ADMIN_ALLOWED_ORIGINS` gibi bir takma ad yoktur. Tarayıcı işlemlerinde izin verilen kaynak `PUBLIC_ORIGIN` ile tam eşleşmelidir.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0640 \
>   "$bundle_root/.env.example" /etc/latex-renderer/renderer.env
> sudoedit /etc/latex-renderer/renderer.env
> ```
>
> - **`cloudflare` profili.** `example.com`, `REPLACE_*`, tüm UUID’ler ve Access hedef kitlesini kurulum değerlerinizle değiştirin. Uzaktan yönetilen Tunnel için yerel `config.yml` dosyasını atlayın ve önce bağlayıcının etkin olduğunu doğrulayın.
>
> ```bash
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/deploy/deployment.env.example" /etc/latex-renderer/deployment.env
> sudo install -o root -g root -m 0600 \
>   "$bundle_root/apps/gateway-worker/wrangler.example.jsonc" \
>   /etc/latex-renderer/gateway-worker.wrangler.jsonc
> # Only for host-local Tunnel configuration
> sudo install -o root -g cloudflared -m 0640 \
>   "$bundle_root/deploy/cloudflared/config.example.yml" /etc/cloudflared/config.yml
> ```
>
> - **`standalone` profili.** Nginx, Caddy veya Apache kurun, `deploy/reverse-proxy/` içinden bir örnek kopyalayın ve tam alan adıyla sertifika yollarını belirtin. Vekil gelen `CF-Access-*` üstbilgilerini kaldırır ve istemci IP’sini yeniden yazar. 3100–3105 portlarındaki yerel hizmetleri doğrudan dışarıya açmayın.
>
> ```bash
> # Nginx example
> sudo install -o root -g root -m 0644 \
>   "$bundle_root/deploy/reverse-proxy/nginx.conf.example" \
>   /etc/nginx/sites-available/latex-renderer.conf
> sudoedit /etc/nginx/sites-available/latex-renderer.conf
> sudo ln -s /etc/nginx/sites-available/latex-renderer.conf /etc/nginx/sites-enabled/latex-renderer.conf
> sudo nginx -t && sudo systemctl reload nginx
> ```
>
> - **`AUTH_MODE=oidc` kullanırken.** `https://<PUBLIC_ORIGIN-host>/auth/oidc/callback` adresini IdP’ye kaydedin. `renderer.env` içinde `OIDC_ISSUER` ve `OIDC_CLIENT_ID` değerlerini ayarlayıp sırrı sonunda satır sonu olmayan ayrı bir dosyada tutun. Oturum, IdP’nin verdiği kimlik belirtecinin süresi dolana kadar, en fazla 8 saat sürer. Bu süre kısa gelirse IdP’de kimlik belirtecinin geçerlilik süresini uzatın.
>
> ```bash
> sudo install -o root -g latex-renderer -m 0440 /dev/null \
>   /etc/latex-renderer/secrets/oidc-client-secret
> sudoedit /etc/latex-renderer/secrets/oidc-client-secret
> ```
>
> ### Hizmetleri dağıtma {#サービスを配置}
>
> ```bash
> release_id=$(jq -r '"v\(.version)-\(.commit[0:12])"' "${bundle_root:?Complete release verification first}/.latex-renderer-release.json")
> sudo /usr/local/bin/node "${bundle_root:?Complete release verification first}/deploy/scripts/bootstrap-published-host.mjs" "$version"
> ```
>
> - İlk başlatma yayımlanan değişmez arşivi yeniden indirip doğrular, root denetim ağacını ayrıcalıksız derleme ağacından ayırır, `client-dist` oluşturup `/opt/latex-renderer/releases/$release_id` altına dağıtır. Veritabanı veya `current` bulunan makineleri reddeder. Kurulumdan sonra normal güncelleme yolunu kullanın.
> - Dağıtımdan önce `renderer.env` (root’a ait, `0640` kipinde, yinelenen anahtarsız), `PUBLIC_ORIGIN`, kimlik doğrulama ayarları ile pepper ve sırların sahiplik, izin ve uzunluklarını değerleri göstermeden denetleyin.
> - Güncelleyici `/opt/latex-renderer/updater` altında ayrı tutulur. Bu düzen depodaki `docs/independent-updater.md` dosyasında açıklanır. Yalnızca dağıtım kullanıcısının birincil grubu `/opt/latex-renderer/update-staging` üzerinden geçebilir. Her hazırlık alanı `0700` ile yalıtılır ve bittiğinde ya da kesildiyse 24 saat geçtikten sonraki bir başlangıçta temizlenir.
>
> ### Herkese açık erişim sınırları {#公開境界}
>
> - **`cloudflare-access`.** `/auth/*`, `/app/`, `/admin/` ve `/oauth/authorize` yollarını insan kullanıcılar için aynı Access uygulamasıyla koruyup hedef kitleyi kaynak sunucuda da doğrulayın. Cloudflare ile OIDC veya parola kullanırken Access’in `/auth/*` yolunu engellemediğini doğrulayın. Belgeler ve indirmeler herkese açıktır. Worker Routes yalnızca işleme API’sinin genel bölümünü sunar. Tunnel girişinde önce özel API ve yönetim yollarını, sonra varsayılan web yolunu, en son `http_status:404` kuralını koyun.
> - **`standalone`.** Bir TLS ters vekili yolu temel alarak istekleri yerel hizmetlere dağıtır. Standalone Gateway’in 3105 portuna yalnızca küçük JSON bilet işlemleri gider. Nginx örneği parola girişleri ve bilet API’si için bağlantı ve istek sıklığını sınırlar. Eklentisiz Caddy ve Apache’de istemci başına eşdeğer sınır bulunmadığından bunu yük dengeleyicide veya sağlayıcıda uygulamak zorunludur. `/internal/*`, veritabanı ve yönetim soketlerini özel tutun.
>
> ### İlk sahip {#最初のowner}
>
> Dış kimlik `provider + issuer + subject`, parola kimliği `login name` üzerinden belirlenir. E-posta yalnızca gösterilir. E-postası eşleşen hesaplar bağlanmaz, giriş sırasında otomatik hesap açılmaz. Seçtiğiniz yöntemin adımlarını bir kez uygulayın.
>
> **Cloudflare Access veya OIDC**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> IFS= read -r -p 'Stable subject: ' owner_subject
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_SUBJECT="$owner_subject" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> unset owner_email owner_name owner_subject
> ```
>
> **Yerel parola (`owner` adlı kullanıcı örneği)**
>
> ```bash
> IFS= read -r -p 'Owner display name: ' owner_name
> IFS= read -r -p 'Owner email (optional): ' owner_email
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   LATEX_RENDER_OWNER_EMAIL="$owner_email" \
>   LATEX_RENDER_OWNER_NAME="$owner_name" \
>   LATEX_RENDER_OWNER_LOGIN_NAME=owner \
>   LATEX_RENDER_OWNER_PASSWORD_FILE="$password_file" \
>   sh /opt/latex-renderer/current/deploy/scripts/bootstrap-owner.sh
> shred -u "$password_file"
> unset owner_email owner_name owner_subject password_file
> ```
>
> ### AUTH_MODE değerini daha sonra değiştirme {#後からauth-modeを変更する場合}
>
> [Sunucu sihirbazı](/tr/docs/server-setup/) kullanılamadığında bu işlemi izleyin.
> Şifrelenmiş yedek alıp yönetim API’sini durdurun. Yönetimden veya `users list` ile aldığınız değişmez kimlikle (`user_...` biçimi) yeni kimlik doğrulama yöntemini ekleyin. Mevcut kimlik bilgisinin üzerine yazılması reddedilir ve mevcut oturumlar iptal edilir. Ardından `renderer.env` değiştirip API ile web’i yeniden başlatın. Yeni girişi gizli pencerede doğrulayana kadar eski kimlik bilgilerini saklayın.
>
> Önce aşağıdaki hazırlığı ve ardından yalnızca hedef yöntemin komutlarını çalıştırın.
>
> ```bash
> admin_local=/opt/latex-renderer/current/apps/admin-local/dist/index.js
> IFS= read -r -p 'Owner user ID: ' owner_id
> if [ -f /opt/latex-renderer/current/deploy/scripts/http-services.mjs ]; then
>   sudo node /opt/latex-renderer/current/deploy/scripts/http-services.mjs stop latex-renderer-admin-api.service
> else
>   sudo systemctl stop latex-renderer-admin-api.service
> fi
> ```
>
> **OIDC veya Cloudflare Access’e geçmek için** `oidc` veya `cloudflare-access` girin.
>
> ```bash
> IFS= read -r -p 'Target auth mode: ' target_mode
> IFS= read -r -p 'Exact issuer: ' target_issuer
> IFS= read -r -p 'Stable subject: ' target_subject
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode "$target_mode" \
>   --issuer "$target_issuer" --subject "$target_subject" --yes
> ```
>
> **Parolaya geçmek için** parolayı gizli alana girin.
>
> ```bash
> password_file=$(mktemp)
> chmod 0600 "$password_file"
> read -r -s -p 'Initial password: ' owner_password
> printf '%s' "$owner_password" > "$password_file"
> unset owner_password
> sudo env \
>   DATABASE_PATH=/var/lib/latex-renderer/renderer.sqlite3 \
>   API_KEY_PEPPER_ID=v1 \
>   API_KEY_PEPPER_FILE=/etc/latex-renderer/secrets/api-key-pepper \
>   AUTH_PASSWORD_PEPPER_FILE=/etc/latex-renderer/secrets/auth-password-pepper \
>   /usr/local/bin/node "$admin_local" auth provision-owner \
>   --owner-id "$owner_id" --auth-mode password --login-name owner \
>   --password-file "$password_file" --yes
> shred -u "$password_file"
> ```
