---
slug: api
category: API
title: Genel API
description: HTTP üzerinden ZIP gönderin, dönüştürmenin durumunu sorgulayın ve PDF’yi indirin.
navOrder: 70
updated: "2027-01-02"
since: "v1.0.0"
revision: "cc634be22251"
translatedFrom: "ce91cc588729"
---

## İş akışı {#利用の流れ}

Bir işleme API anahtarı (`lrk_...`) ve [desteklenen bir ZIP](/tr/docs/projects/#構成) hazırlayın. Akışı baştan sona denemek için [curl örneğine](#curlの例) bakın.

1. **Girdi için yer ayırın.** ZIP’in bayt cinsinden boyutunu ve SHA-256 değerini hesaplayın. Kaynak dosya kümesi (Source) için `POST /api/v1/source-tickets` ile yer ayırın.
2. **ZIP’i yükleyin.** Yalnızca `uploadRequired` değeri `true` ise dönen URL’yi ve kısa ömürlü `uploadTicket` değerini kullanıp ZIP’i `PUT` ile gönderin. Aynı kullanıcının aynı içeriğe sahip geçerli ZIP’i varsa yeniden kullanılır.
3. **İşi oluşturun.** Hazırlanan `sourceId` ve ana belgenin göreli yolunu (`entrypoint`) `POST /api/v1/render-tickets` isteğinde kullanın. Tek dönüştürme için ilk üç adımı birleştiren [önceki akışı](#ジョブ作成) da kullanabilirsiniz.
4. **Durumu sorgulayıp indirin.** Kısa ömürlü `jobTicket` ile `GET /api/v1/jobs/{jobId}` yolunu aralıklarla sorgulayın ve tamamlanınca PDF ile diğer dosyaları alın.

OpenAPI tanımları [yer ayırma ve iş oluşturmayı (gateway.openapi.yaml)](/openapi/gateway.openapi.yaml) ve [yükleme ile çıktı indirmeyi (renderer.openapi.yaml)](/openapi/renderer.openapi.yaml) kapsar.

## Kimlik doğrulama ve kapsamlar {#認証とスコープ}

Tüm kimlik bilgilerini HTTP `Authorization: Bearer <TOKEN>` üstbilgisinde gönderin.

- **API anahtarı (`lrk_...`).** Girdi için yer ayırma, iş oluşturma, proje işlemleri, iş belirteçlerini yeniden verme (`job-tickets`) ve SVG’yi yeniden deneme için kullanılır.
  - `render:create` iş oluşturma, proje oluşturma, yeniden adlandırma ve silme, revizyon kaydetme ve revizyon korumasını ayarlama izni verir.
  - `render:read:own` kendi işlerinizin kısa ömürlü belirteçlerini yenilemeye ve proje ile geçmişi incelemeye izin verir.
  - `render:project:read` — Kayıtlı revizyonların dosyalarını, farklarını ve Source ZIP’lerini okuma, projenin depolama kullanımını görme ve revizyon temizliğini planlama. Anahtarı oluştururken açıkça seçin.
  - `render:project:state:read` — Belge koşullarını, benimsenen revizyonu ve PDF inceleme kayıtlarını okuma.
  - `render:project:state:write` — Belge koşullarını değiştirme, revizyon benimseme ve PDF incelemesi kaydetme.
  - `render:project:delete` — Kayıtlı revizyonların temizliğini uygulama.
  - `render:draft:read` — Paylaşılan taslağın meta verilerini ve dosyalarını okuma.
  - `render:draft:write` — Paylaşılan taslakları açma, düzenleme ve kaydetme.
  - `render:pdf:inspect` — Bu anahtara ait işler için PDF denetimi isteme ve sonuçları okuma.
  - `render:fonts:prepare` — Local MCP yalnızca anahtar sahibinin özel yazı tiplerini alıp kaydedebilir. Seçilmezse araç listede görünmez. Araç için `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write` izinleri de gerekir. Anahtar değişimi, güncelleme veya yeniden bağlanma mevcut anahtarlara bu izni eklemez. [v1.12.2 Stable sonrasındaki izin değişiklikleri](/tr/docs/updates/#permission-changes)
- **Kısa ömürlü belirteçler (`uploadTicket` ve `jobTicket`).** ZIP yükleme, durum sorgulama, iptal, dosya indirme veya işi silme için kullanılır. Yenilenen biletle iptal veya silme için anahtarda `render:create` izni de gerekir.

Belge durumunu okuma veya değiştirme ve revizyon temizliğini uygulama izinlerini anahtarı oluştururken açıkça seçin.

> [!WARNING]
> API anahtarını, `uploadTicket` ve `jobTicket` değerlerini günlüklere, URL sorgu dizelerine veya girdi ZIP’lerine eklemeyin.

Yönetim arayüzünde bir API anahtarını yenilediğinizde yeni anahtar mevcut işlerin belirteçlerini yenileyebilir, aynı `Idempotency-Key` ile oluşturma yanıtını yeniden alabilir ve SVG çıkarmayı yeniden deneyebilir. Eski anahtar ve belirteçleri hemen geçersiz olur. Yeni anahtarın işleme izni varsa kuyruktaki işler devam edebilir. Bu, yükseltmeden sonra yapılan anahtar yenilemeleri için geçerlidir.

Ayrı oluşturulan anahtarlar, aynı hizmet hesabına ait olsa bile bu işlemlerde `404` alır. Ele geçirilen bir anahtarı iptal edin. Kullanıcı, girdilerini ve kayıtlı projelerini kendi anahtarları arasında paylaşır ve paylaşılan girdiden yeni iş oluşturabilir. Bir geçmiş kaydında `detailAccess: "different_connection"` varsa ayrıntıları işin sahibi olan bağlantıyla açın.

## API uç noktaları {#apiエンドポイント}

| Yöntem | Yol | Amaç |
| --- | --- | --- |
| `GET` | `/api/v1/job-tickets/list` | İş geçmişi (`render:read:own`) |
| `GET` / `HEAD` | `/api/v1/health` | Gateway’in yanıt verip vermediğini denetleme. Kimlik doğrulama gerekmez. HEAD içerik döndürmez. |
| `GET` | `/api/v1/source-tickets` | İşleme API anahtarıyla geçerli ZIP sınırlarını okuma |
| `POST` | `/api/v1/source-tickets` | Girdi için yer ayırma veya aynı kullanıcının ZIP’ini yeniden kullanma |
| `PUT` | `/api/v1/sources/{sourceId}/content` | Girdi ZIP’ini yükleyip doğrulama |
| `GET` | `/api/v1/sources/downloads/list` | Tek seferlik render kaynaklarını yeniden eskiye listeler (`cursor`, `pageSize`) |
| `GET` | `/api/v1/sources/downloads/{sourceId}` | Tek seferlik render kaynağının durumunu, son kullanma zamanını ve dosya listesini getirir |
| `GET` | `/api/v1/sources/downloads/{sourceId}/archive` | Tek seferlik render için oluşturulan kaynağın özgün ZIP arşivini indirir |
| `GET` | `/api/v1/sources/downloads/{sourceId}/file` | `path` ile belirtilen dosyayı özgün baytlarıyla indirir |
| `POST` | `/api/v1/render-tickets` | Girdiden iş oluşturma, SVG’yi yeniden deneme veya tek işe yükleme için yer ayırma |
| `POST` | `/api/v1/job-tickets/{jobId}` | Kendi işiniz için `jobTicket` değerini yeniden verme |
| `GET` | `/api/v1/job-tickets/{jobId}/archive` | Biten bir işin çıktılarını tek ZIP olarak alma (`includeSource=true` ile kaynağı da ekler) |
| `PUT` | `/api/v1/jobs/{jobId}/source` | Önceki tek iş akışında ZIP’i doğrudan yükleme |
| `GET` | `/api/v1/jobs/{jobId}` | İşin durumunu ve hatalarını alma |
| `POST` | `/api/v1/jobs/{jobId}/cancel` | Kuyruktaki veya çalışan işi iptal etme |
| `GET` | `/api/v1/jobs/{jobId}/artifacts/{path}` | PDF, günlük, yapılandırılmış hata veya SVG alma |
| `GET` | `/api/v1/jobs/{jobId}/previews/{page}` | `page-N.png` önizlemesini alma (`page-2.png?dpi=300`) |
| `DELETE` | `/api/v1/jobs/{jobId}` | Tamamlanmış işi silinmek üzere işaretleme |
| `GET` / `POST` | `/api/v1/projects` | Kayıtlı projeleri listeleme veya oluşturma |
| `GET` / `PATCH` / `DELETE` | `/api/v1/projects/{projectId}` | Ayrıntı ve revizyon alma, projeyi yeniden adlandırma veya silme (kaydı gizleme) |
| `GET` | `/api/v1/projects/{projectId}/draft` | Paylaşılan taslağın meta verilerini ve dosya listesini alma |
| `GET` | `/api/v1/projects/{projectId}/draft/file` | Belirtilen taslak sürümünden metin okuma |
| `POST` | `/api/v1/projects/{projectId}/draft/open` | Paylaşılan taslağı açma |
| `POST` | `/api/v1/projects/{projectId}/draft/changes` | Tam olarak belirtilen taslak sürümüne toplu değişiklik uygulama |
| `POST` | `/api/v1/projects/{projectId}/draft/preview` | Belirtilen sürümün PDF önizlemesini oluşturma veya yeniden kullanma |
| `POST` | `/api/v1/projects/{projectId}/draft/save` | Taslağı değişmez revizyon olarak kaydetme |

### Ortam, yazı tipleri ve tanılama {#api-environment}

`not_checked` işaretli sonuçlar doğrulanmamıştır. Paket araması dağıtım adlarını ve yardımcı dosyaları da bulabilir.

| Yöntem | Yol | Amaç |
| --- | --- | --- |
| `GET` | `/api/v1/environment` | İşleme ortamını ve sınırları okuma |
| `GET` | `/api/v1/environment/profiles` | Yazım profillerini ve doğrulama durumlarını okuma |
| `POST` | `/api/v1/environment/packages/check` | Belirtilen paketlerin yüklü olup olmadığını denetleme |
| `GET` | `/api/v1/environment/packages/search` | Paket adlarını arama |
| `GET` | `/api/v1/fonts` | Yazı tiplerini listele (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/check` | Gerekli yazı tiplerini denetle (`render:fonts:read` + `render:project:read`) |
| `POST` | `/api/v1/fonts/preparation` | Local MCP `prepare_personal_fonts` (`render:fonts:prepare` + `render:create` + `render:project:read` + `render:fonts:read` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/import` | Yazı tipi paketini içe aktar (Yalnızca yöneticiler, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/export` | Yazı tipi paketini dışa aktar (Yalnızca yöneticiler, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts/diagnose` | Yazı tipi deposunu denetle (Yalnızca yöneticiler, `render:fonts:share` + `render:fonts:write`) |
| `POST` | `/api/v1/fonts` | Yazı tipi yükle (`render:fonts:write`) |
| `GET` | `/api/v1/fonts/{fontId}` | Yazı tipi ayrıntılarını göster (`render:fonts:read`) |
| `POST` | `/api/v1/fonts/{fontId}/share` | Herkesle paylaş (yalnızca yöneticiler) (`render:fonts:share`) |
| `POST` | `/api/v1/fonts/{fontId}/disable` | Yazı tipini devre dışı bırak (`render:fonts:write`) |
| `DELETE` | `/api/v1/fonts/{fontId}` | Yazı tipini sil (`render:fonts:write`) |
| `POST` | `/api/v1/environment/fonts/check` | Belirtilen yazı tiplerinin yüklü olup olmadığını denetleme |
| `GET` | `/api/v1/environment/fonts/search` | Yazı tipi adlarını arama |
| `POST` | `/api/v1/environment/requirements/check` | Belge gereksinimlerini Runtime ile karşılaştırma |
| `POST` | `/api/v1/environment/requirements/probe` | Küçük bir deneme belgesini kuyruğa ekleme veya sonucunu okuma |
| `POST` | `/api/v1/job-tickets/{jobId}/retry` | Tamamlanmış işin saklanan girdisi ve ayarlarıyla yeni bir işi kuyruğa ekleme |
| `GET` | `/api/v1/job-tickets/{jobId}/diagnostics` | Tanılamanın bir bölümünü okuma |
| `GET` | `/api/v1/job-tickets/{jobId}/log` | Günlüğü bayt konumuna veya satır numarasına göre okuma |
| `GET` | `/api/v1/job-tickets/{jobId}/manifest` | İşin girdi, Runtime ve çıktı tanımlayıcılarını okuma |
| `POST` | `/api/v1/pdf-inspections/compare` | İki PDF’nin denetim sonuçlarını karşılaştırma |
| `GET` / `POST` | `/api/v1/job-tickets/{jobId}/pdf-inspection` | Belirtilen PDF’nin denetimini okuma veya isteme |

Yürütme ayrıntıları için `Prefer: render-production-v1`, yazı tipi bilgilerini de almak için `Prefer: render-production-v2` kullanın. Eski sunucular desteklemedikleri bir tercihi yok sayıp HTTP 200 döndürebilir. v2 ile aldığınız yanıtta bildirim dosyasında `production` veya PDF karşılaştırmasında `executionComparison` yoksa ilgili isteği v1 ile yineleyin.

`fontEvidence` / `fontDiff` — PDF yazı tipi adları, gömülme durumu ve alt kümeler, her iş için sabitlenen kayıtlı sürümlerden ayrı karşılaştırılır. Yeni inceleme başlatılmaz. Eksik kayıtlar atlanır.

- `GET /api/v1/job-tickets/{jobId}/manifest` — Girdileri, koşulları ve aşama ölçümlerini inceleyin. Sayıyı `limit` ile ayarlayın ve sonraki sayfa için `page.nextOffset` değerini `offset` olarak iletin. (`Prefer: render-production-v5`) `render:pdf:inspect` izniyle kayıtlı qpdf iletilerini de okuyabilirsiniz. Yapı denetimi başarısız olsa bile PDF açılabilir.
  - **PDF yapı denetimi**
    - `passed` — Başarılı
    - `failed` — Başarısız
    - `requires_review` — İnceleme gerekiyor
    - `not_checked` — PDF yapısı denetlenemedi. 8. sürümden önce okuma hatası denetim başarısızlığı olarak görünebiliyordu. Yeni bir rapor isteyin.
- `/api/v1/job-tickets/{jobId}/pdf-inspection` (GET `details=v2`, POST `"details":"v2"`) — Raporda en fazla altı satır qpdf iletisi yer alır. Kısaltmalar belirtilir. `report.checks.structure.reasons`, `truncated`. `params.longEdgePx` (384, 512, 768 px) → `pixelWidth` × `pixelHeight`.
- `POST /api/v1/pdf-inspections/compare` — Önce her PDF için inceleme isteyin ve iki raporun da hazır olmasını bekleyin. İş kimlikleri ve PDF SHA-256 değerleriyle iki raporu karşılaştırın. Üst verileri, metni ve sayfa görüntülerini ayrı ayrı inceleyin. Özet değeri tek başına aynı sonucu garanti etmez. PDF ve SVG farklı olabilir.

### Revizyonlar ve depolama {#api-revisions}

| Yöntem | Yol | Amaç |
| --- | --- | --- |
| `POST` | `/api/v1/projects/{projectId}/revisions` | Hazır girdiyi değişmez revizyon olarak kaydetme |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/jobs` | Revizyonun iş geçmişini alma |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/files` | Kayıtlı revizyonun dosyalarını listeleme veya `path` vererek metin okuma |
| `POST` | `/api/v1/projects/{projectId}/revision-diff` | Aynı projenin iki kayıtlı revizyonunda bir dosyayı karşılaştırma. `nextOffset` ile devam edin |
| `POST` | `/api/v1/projects/{projectId}/revisions/{revisionId}/render` | Revizyonu yeniden dönüştürme |
| `GET` | `/api/v1/projects/{projectId}/document-state` | Koşulları, benimsemeyi ve isteğe bağlı olarak revizyon değişiklik geçmişini okuma |
| `PATCH` | `/api/v1/projects/{projectId}/document-state/conditions` | Beklenen sürümde koşulları değiştirme |
| `POST` | `/api/v1/projects/{projectId}/document-state/adoption` | Benimsenen revizyonu ayarlama veya kaldırma |
| `GET` | `/api/v1/projects/{projectId}/output-retention` | [Proje çıktılarının saklama ayarlarını göster](/tr/docs/projects/#project-output-retention) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/output-retention` | `cleanup` — Korunmayan sonuçları sil (`plan.cleanup`). Önce etkisini inceleyip açıklayın. Onaydan sonra `planHash` ile tekrarlayın. Koruma kalkınca süre hemen dolabilir. `release-all` tüm ek korumaları kaldırır. Son sürüm korunur. (`render:project:state:write`) |
| `GET` | `/api/v1/projects/{projectId}/final-version` | [Projenin son sürümü](/tr/docs/projects/#project-final-version) (`render:project:state:read`) |
| `PATCH` | `/api/v1/projects/{projectId}/final-version` | [Projenin son sürümü](/tr/docs/projects/#project-final-version) (`render:project:state:write`) |
| `GET` / `POST` | `/api/v1/projects/{projectId}/pdf-reviews` | Projenin PDF incelemelerini listeleme veya kaydetme |
| `GET` | `/api/v1/projects/{projectId}/storage-usage` | Projenin depolama kullanımını, sahibin görebildiği Source başvurularını ve hesap kotasını okuma |
| `POST` | `/api/v1/projects/{projectId}/revision-protection` | Kayıtlı revizyonun açık korumasını ayarlama veya kaldırma |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/plan` | Seçilen kayıtlı revizyonların temizliğini planlama |
| `POST` | `/api/v1/projects/{projectId}/revision-cleanup/apply` | Geçerli plan özetiyle temizliği uygulama. Aynı seçim ve özet 24 saat içinde yeniden gönderilirse özgün sonuç döner. |
| `GET` | `/api/v1/projects/{projectId}/revision-cleanup/status` | Temizlikten sonraki 24 saat içinde hangi revizyonların kaldırıldığını görmek için sorgu parametresi olarak `planHash` verin. Eksik veya süresi dolmuş sonuç `{"cleanup":null}` döndürür. |
| `GET` | `/api/v1/projects/{projectId}/revisions/{revisionId}/source.zip` | Kaydedilen Source ZIP’ini aynen indirme |

> [!DETAILS] Kayıtlı projeler ve bakım modları
>
> - **Paylaşılan taslak önizlemesi.** `render:create` ve `render:draft:write` izinleri olan bir API anahtarıyla `version` gönderin. Dönen `jobId` için belirteç alındığında aynı kullanıcı önizlemenin durumunu ve çıktılarını okuyabilir. Paylaşılan önizleme belirteçleri iptal etme veya silme izni vermez.
> - Listelerde `cursor` ve `pageSize` kullanın. Revizyonu kaydetmek için `POST .../revisions` ile `sourceId`, `entrypoint`, `displayName` ve `originalFilename` gönderin. Bu işlem, `sourceId`, `entrypoint`, `engine`, `outputs` ve `fontIds` eşleşirse aynı projede yazım profili olmayan bir revizyonu yeniden kullanır. Revizyonu işleme (`POST .../render`) 16–200 karakterlik bir `Idempotency-Key` gerektirir. `outputs` verilmezse ilk ayarlar kullanılır.
> - **Bakım kısıtları**
>   - `reject-new-jobs` projeleri görüntülemeye, yeniden adlandırıp silmeye, revizyon kaydetmeye ve girdi hazırlamaya izin verir. Yeni işler reddedilir.
>   - `read-only` — Okumaya izin verir. Proje değişiklikleri ve önceden ayrılmış yüklemeler dahil kaynak dosyalara yazma engellenir.
>   - `lockdown` (`503 LOCKDOWN`) — Yeni istekler, görüntüleme ve indirme engellenir. Aktarımlar durur. Çalışan işler kuyruğa döner ve yönetici hizmeti yeniden başlatana kadar bekler. Kısa bir durdurmada bile önizlemeler, PDF kontrolleri ve belge testleri kuyruğa geri döner.

`GET /api/v1/projects/{projectId}/draft?pageSize=20` — Taslak dosyalarını sayfa sayfa listelemek için `pageSize` (1–50) ayarlayın. `nextCursor` değeri `null` olana kadar `nextCursor` değerini `cursor` olarak gönderin. `DRAFT_VERSION_CONFLICT` hatasında önceki sayfaları atıp `cursor` olmadan baştan başlayın.

`GET /api/v1/job-tickets/list?status=failed&pageSize=20` — Tek seferlik işler dahil hesap işlerini duruma göre filtreleyin. Taslak önizlemeleri hariçtir. Sonraki sayfa — `status=failed&cursor=<nextCursor>`.

Otomatik temizlikten sonra işler kayıt süresi dolana kadar geçmişte kalır. `status` ve `detailAccess` değerleri `expired` ise ayrıntılar açılamaz.

**`POST /api/v1/projects`** `Idempotency-Key` başlığı isteğe bağlıdır. Proje kimliğini almak için aynı adı ve anahtarı 24 saat içinde tekrar gönderin. `displayName` değişirse sunucu `409 IDEMPOTENCY_CONFLICT` döndürür. Proje silindiyse `410 IDEMPOTENT_RESOURCE_GONE` döndürür.

## Tek seferlik render için oluşturulan kaynağı indirme {#単発sourceのダウンロード}

`GET /api/v1/sources/downloads/list?fileName=main.tex&project=Paper&date=2026-12-20` — Dosya yolunun bir kısmı, proje adı veya kimliği ve oluşturma tarihi (UTC) ile arayın. Filtreleri birleştirebilirsiniz. Sayfa boş olsa bile filtreleri koruyup `nextCursor` ile devam edin. `nextCursor` → `cursor`.

`date` yerine iki UTC zamanı belirtin. Başlangıç `createdFrom` dahil, bitiş `createdBefore` hariçtir.

`skippedFileNameCount` — Her sayfada, dosya listesi olmadığı için ada göre aramada atlanan kaynak sayısı gösterilir.

`retentionReason=project` — Bir proje kullandığı sürece saklanır. `retentionReason=job` — Bir iş kullandığı sürece saklanır.

`retention.state=none`, `retention.reasons=["revision"]` — Bir proje kullandığı sürece saklanır. `retention.reasons=["job"]` — Bir iş kullandığı sürece saklanır.

`render:read:own` yetkisine sahip bir render API anahtarı ve kaynak kimliğini kullanın. Kimliği kaynak rezervasyonundan, iş durumundan veya doğrudan Remote MCP bağlantısındaki `create_source` sonucundan (`source.id`) alabilirsiniz. Size ait, tek seferlik render için oluşturulan hazır bir kaynağı saklandığı sürece indirebilirsiniz. Bunun için bir iş olması veya işin başarılı olması gerekmez. İndirmeye uygunluk kaynak oluşturulurken kaydedilir. Proje düzenlenirken veya kaydedilirken oluşturulan kaynaklar için proje API’lerini kullanın.

`create_source` önce indirilebilir bir eşleşmeyi yeniden kullanır. Yalnızca kökeni bilinmeyen eski bir kaynak eşleşiyorsa ve sahibinin depolama kotası izin veriyorsa indirilebilir bir kopya kaydeder. Aksi hâlde eski kaynağı döndürür ve isteğe bağlı `source.downloadUnavailableReason` alanını `"legacy_origin"` olarak ayarlar. Kimlik render için kullanılabilir, ancak iki indirme ucu da `404 SOURCE_NOT_FOUND` döndürür.

Tek bir dosya için ZIP içindeki göreli yolun tamamını, özgün yazımı ve büyük-küçük harfleri koruyarak URL kodlamasından geçirin ve `path` sorgu parametresinin değeri olarak gönderin. İki uç da ek dosyayla birlikte SHA-256 `Content-Digest`, tırnak içinde onaltılık SHA-256 içeren `ETag` ve bayt cinsinden `X-Source-Download-Size` döndürür. ZIP’i yeniden yükleyebilirsiniz.

`404`, kaynağın bilinmediğini veya erişilemediğini ya da dosyanın eksik olduğunu gösterir. `409 SOURCE_NOT_READY`, yüklemenin tamamlanmadığı anlamına gelir. `410`, `SOURCE_EXPIRED`, `SOURCE_DELETED` ve `SOURCE_ARCHIVE_UNAVAILABLE` (arşiv eksik ya da bütünlük doğrulaması başarısız) durumlarını ayırır. `429 SOURCE_DOWNLOAD_LIMIT`, sahibin veya hizmetin eşzamanlı indirme sınırına ulaştığını belirtir. Aktarımlardan biri bitince yeniden deneyin.

`GET /api/v1/job-tickets/{jobId}/archive?includeSource=true`, biten bir işin çıktılarını ve özgün kaynağını (`source.zip`) tek bir ZIP’te döndürür. İşin sahibi olan ve `render:read:own` yetkisi bulunan render API anahtarı gerekir. `jobTicket` gerekmez. `includeSource` verilmezse ZIP yalnızca çıktıları içerir. Hâlâ saklanan çıktılar eklenir; önizlemelerin ve günlüklerin süresi PDF’ten önce dolabilir. Aktarım başlamadan önce tüm dosyalar denetlenir ve biri bile kullanılamıyorsa isteğin tamamı başarısız olur. Çalışan bir iş `409 JOB_NOT_FINISHED`, kullanılamayan çıktılar `410 ARTIFACT_NOT_AVAILABLE` döndürür. Bağlantı erken kesilirse ZIP eksiktir. Dosyayı silip yeniden deneyin.

`manifest.json` iş, motor, zamanlar, üretim bilgileri, dosya boyutları, SHA-256 değerleri ve eksik dosyaların nedenlerini içerir. `source.zip` değişmez.

Kayıtlı projelerde ZIP, işte kullanılan sürümün `source.zip` dosyasını içerir. Bu sürümü indirmek için `render:project:read` izni de gerekir. Taslaklar için `omitted` alanında `unsaved_draft` ve dosyaları alma adımları yer alır. Sürüm hâlâ güncelse revizyon olarak kaydedip indirin.

## İş oluşturma {#ジョブ作成}

### Yöntem 1. İş oluşturmadan önce yeniden kullanılabilir girdiyi hazırlama (önerilir) {#方法-1-source-を準備してからジョブを作る-推奨-再利用対応}

1. Girdi için yer ayırın.

```http
POST /api/v1/source-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters"}
```

**Aynı işlem için hâlâ geçerli olan aynı `Idempotency-Key` ile `POST` isteğini yinelediğinizde**

Boyut veya SHA-256 değişti → `409 IDEMPOTENCY_CONFLICT`. İstek aynıysa yanıt Source durumuna bağlıdır.

- Rezervasyon etkin ve nonce kullanılabilir → `200` (`uploadRequired: true`, `uploadTicket`)
- Yükleme sürüyor → `409 IDEMPOTENCY_IN_PROGRESS`
- `ready` — ZIP mevcut ve boyutu kayıtla eşleşiyor → `200` (`uploadRequired: false`)
- `ready` — ZIP eksik veya boyutu kayıttan farklı → `409 SOURCE_NOT_READY`. Yeni bir anahtarla yeniden rezervasyon yapın.

2. ZIP’i yalnızca `uploadRequired: true` olduğunda yükleyin. Boyut ve SHA-256 ayrılan değerlerle tam eşleşmelidir. Başarılı `PUT` isteği HTTP `204` döndürür.

```http
PUT /api/v1/sources/{sourceId}/content
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

3. Hazır `sourceId` ile işi oluşturun. `entrypoint` için varsayılan değer `main.tex`, `outputs` için `["pdf"]` şeklindedir. Yalnızca `["svg"]` istenemez. Boş alan ayarlanan alt sınırın altına düşerse yeni iş istekleri `503 STORAGE_PRESSURE` döndürür. Bu durum kayıtlı revizyonların dönüştürülmesi, yeni taslak önizlemeleri ve yalnızca SVG için yeniden denemelerde de geçerlidir. Eski tek işlik akıştaki rezervasyonlar alanı yükleme sırasında denetler. Bir yönetici otomatik sınırlamayı açtıysa uzun süren bir kaynak yetersizliğinde yeni iş istekleri `503 RESOURCE_SHORTAGE` döndürür. Kabul edilen işler ve aynı `Idempotency-Key` ile yinelenen istekler etkilenmez.

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"sourceId":"source_...","entrypoint":"chapters/report.tex","outputs":["pdf","svg"]}
```

ZIP zaten hazır olduğundan yanıtta `uploadTicket` ve `uploadUrl` bulunmaz.

```json
{
  "jobId": "job_...",
  "jobTicket": "<JOB_TICKET>",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

### Yöntem 2. Tek iş için yer ayırıp doğrudan yükleme {#方法-2-1-ジョブ用の従来フロー-予約とアップロードを直結}

```http
POST /api/v1/render-tickets
Authorization: Bearer <API_KEY>
Content-Type: application/json
Idempotency-Key: <16–200 characters>

{"size":12345,"sha256":"64 lowercase hexadecimal characters","outputs":["pdf","svg"]}
```

ZIP’i dönen `uploadUrl` adresine (`/api/v1/jobs/{jobId}/source`) `uploadTicket` kullanarak `PUT` yöntemiyle gönderin. Başarı yanıtı HTTP `204` olur.

```json
{
  "jobId": "job_...",
  "uploadTicket": "<UPLOAD_TICKET>",
  "jobTicket": "<JOB_TICKET>",
  "uploadUrl": "https://latex-render.n624.jp/api/v1/jobs/job_.../source",
  "expiresAt": "2026-08-17T12:34:56.000Z"
}
```

> [!DETAILS] Girdinin saklanması ve Idempotency-Key
>
> - **Girdi saklama süresi ve referanslar.** İlk sona erme tarihi (varsayılan 1 saat, `source_orphan_retention_minutes` ile 5 dakika ile 24 saat arasında ayarlanabilir) ile varsa render işlemine bağlı saklama süresinin bitişinden daha geç olanı geçerlidir. Tek seferlik bir iş kabul edildiğinde girdinin saklama süresi kaydedilir (varsayılan 7 gün). Sonraki bir tek seferlik iş, ortak girdinin son tarihini uzatabilir. Kaydedilmiş revizyonlar, taslak girdileri ve girdi saklama politikası bulunmayan eski işler, bu süreden sonra da girdinin yeniden kullanılmasını sağlayabilir. Bu tür son referans kalktığında süre zaten dolmuşsa girdi erişilemez olur ve temizlenebilir. Referans, yüklenmekte ya da silinmekte olan girdiyi yeniden hazır hâle getirmez.
> - **`expiresAt` anlamı.** `uploadRequired` değeri `true` ise girdi bileti, yükleme rezervasyonunun son tarihini (10 dakika) gösterir. Girdi hazır olduğunda bilet, yukarıda açıklanan geçerli son tarihi belirtir. [Web uygulamasındaki girdi sayfasının](/tr/docs/web/#source-downloads) indirme üst verileri de bu tarihi kullanır. Referanslar girdinin yeniden kullanılmasını sağlıyorsa veya girdi indirilemiyorsa bu üst verilerde `expiresAt` değeri `null` olur. MCP `sourceRef` en fazla 15 dakika geçerlidir ve saklama süresini uzatmaz.
> - Bir kaynağın indirilebilmesi nasıl oluşturulduğuna bağlıdır. Tek seferlik olduğu doğrulanabilen eski kaynaklar da indirilebilir. Kökeni bilinmeyen eski bir kaynak render için hâlâ kullanılabilir. Proje revizyonlarının girdilerini proje indirme uçlarından alın.
> - **`Idempotency-Key` davranışı.** Aynı ZIP yeniden kullanıldığında anahtar kabulden itibaren 24 saat kayıtlı kalır. Yeniden gönderme süreyi uzatmaz. Bu sürede farklı içerik `409`, süresi dolmuş ilk girdi `410`, silinmiş girdi `404` ve devam eden yükleme `409` döndürür. 24 saat sonra zamanlanmış temizliği beklemeden anahtarı yeniden kullanabilirsiniz. İlk girdi bu yolla geri getirilmez.

### PDF’nin erken kullanıma açılması ve SVG’yi yeniden deneme {#pdfの先行公開とsvgの再試行}

Web ve CLI için [PDF, PNG ve SVG alma](/tr/docs/outputs/) bölümüne bakın.

- **Erken erişim ve `stages`.** PDF ve SVG işinde doğrulanmış PDF ile önizlemeler SVG tamamlanmadan alınabilir. Genel `status` tüm çıktıların sonucunu belirtir. `stages.pdf` (`sha256` ile) ve `stages.svg` (`attempt` ile) aşama durumunu, tamamlanma zamanını ve hataları gösterir. Eski işler için bu alanlar tahmin edilmez.
- **Yalnızca SVG’yi yeniden deneme.** `POST /api/v1/render-tickets` uç noktasına API anahtarıyla kimlik doğrulayarak (`jobTicket` kabul edilmez) `{"retrySvgJobId":"job_..."}` gövdesi ve bir `Idempotency-Key` ile istek gönderin. İlk `jobTicket` döner ve PDF yeniden derlenmeden, saklama süresi uzatılmadan çıkarma yinelenir. Girdi, PDF ve çalışma ortamı eşleşiyorsa ilk deneme dahil en fazla 8 denemeye izin verilir. SVG tanılaması `svg/compile.log`, `svg/errors.json` ve `svg/dependencies.json` içindedir.

> [!DETAILS] svg/manifest.json koordinatları ve şeması (schemaVersion 2)
>
> SVG’ler `svg/objects/math-NNNNNN.svg` veya `tikz-NNNNNN.svg` olarak `Content-Type: image/svg+xml` ve `Content-Disposition: attachment` ile kaydedilir. Nesne sayısı uyuşmazsa veya etkin içerik (dış başvurular, betikler veya olay öznitelikleri) varsa işin tamamı başarısız olur. `svg/manifest.json` eşlemeleri tanımlar. Yeni çıktılar her zaman `schemaVersion: 2` kullanır, `1` sürümü okunmaya devam eder. Hiçbir öğe çıkarılmazsa `objects` boş bir dizidir.
>
> - **Koordinatlar (`coordinateSystem`).** `id` ve `page` 1’den başlar. Birim PDF noktasıdır (1/72 inç). Başlangıç sol üst köşedir; x sağa, y aşağıya artar.
> - **Konum biliniyor (`placementStatus: "known"`)**
>   ```json
>   {
>     "id": 1,
>     "kind": "math",
>     "artifact": "svg/objects/math-000001.svg",
>     "sourceFile": "chapters/formula.tex",
>     "sourceLine": 18,
>     "placementStatus": "known",
>     "page": 2,
>     "x": 123.4,
>     "y": 85.2,
>     "width": 210.6,
>     "height": 32.8
>   }
>   ```
> - **Konum bilinmiyor (`placementStatus: "unknown"`).** SyncTeX örneğin aynı satırdaki birden çok ifadeyi ayırt edemiyorsa `page`, `x` ve `y` tahmin edilmeden atlanır. Bu durumda `width` ve `height` çıkarılan SVG’nin boyutudur, PDF’deki konumu değildir. PDF üstüne yerleştirmeden önce `schemaVersion` ve `placementStatus` değerlerini denetleyin.
>   ```json
>   {"id":2,"kind":"math","artifact":"svg/objects/math-000002.svg","sourceFile":"main.tex","sourceLine":20,"placementStatus":"unknown","width":10,"height":5}
>   ```

## ZIP yükleme {#zipアップロード}

Bu uç nokta önceki akışta ayrılmış bir işe ZIP yükler. Ayrı hazırlanmış girdi için `PUT /api/v1/sources/{sourceId}/content` kullanın.

```http
PUT /api/v1/jobs/{jobId}/source
Authorization: Bearer <UPLOAD_TICKET>
Content-Type: application/zip
Content-Length: <ZIP size in bytes>
```

## İş durumları {#ジョブ状態}

| Durum | Anlam | İstemcinin yapması gereken |
| --- | --- | --- |
| `reserved` / `uploading` | Yer ayrılmış veya yükleniyor | Süre dolmadan ZIP’i gönderin |
| `queued` / `validating` / `running` | Kuyrukta, doğrulanıyor veya derleniyor | Sorgular arasında bekleyin |
| `succeeded` | Başarılı | PDF ve gerekli dosyaları indirin |
| `failed` / `timeout` / `rejected` | Başarısız, süre dolmuş veya reddedilmiş | Hataları denetleyin |
| `canceled` | İptal edilmiş | Gerekirse yeni iş oluşturun |
| `deleting` / `deleted` / `expired` | Siliniyor, silinmiş veya süresi dolmuş | Gerekirse yeni iş oluşturun |

### Saklama ve devam eden indirmelerin korunması {#render-retention}

`retention.deadline`, `retention.reasons` — Girdi veya sonuç için saklama süresi ve nedenleri. Bağlantı ayrı bir zamanda sona erer. `none` = Süresiz, `unknown` = Bilinmiyor.

Tek seferlik çıktılar otomatik olarak temizlendikten sonra Source ve iş geçmişi kullanılabildiği sürece işi tekrarlayabilirsiniz.

Yeni işlerin çıktıları varsayılan olarak tek seferlik işlemlerde 7 gün, proje sürümlerinin işlenmesinde 30 gün sonra sona erer. Süre PDF'nin yayımlanmasıyla veya bu bilgi yoksa işin tamamlanması ya da son güncellemeyle başlar. Süre dolduğunda temizlenmeyi bekleyen dosyalar hâlâ bulunsa bile yeni indirme başlatılamaz. Bu kural web, API, işleyici ve Remote MCP için geçerlidir. Zamanında başlayan indirmeler, ZIP alımları ve MCP okumaları silinmeye karşı korumayı yalnızca veri aktarılırken yeniler. Koruma işlem bittiğinde veya bağlantı kesildiğinde bırakılır. Aktarım olağan dışı kesilirse son yenilemeden 5 dakika sonra sona erer. Yenileme başarısız olursa süresi dolmuş dosyalar yeniden açılmadan aktarım iptal edilir.

Her yeni iş kabul edildiğinde saklama ayarlarını kaydeder. Değişiklikler yeni işler için geçerlidir. [Projenin son sürümü](/tr/docs/projects/#project-final-version), seçilen PDF’yi ve yayımlanmış SVG çıktılarını süresiz saklar. [yönetim saklama ayarları](/tr/docs/server-setup/#render-retention-controls). Son sürümü değiştirdiğinizde ayrı korumalar devam eder. İşi veya projeyi silmeden ya da SVG’yi yeniden denemeden önce iki korumayı da kaldırın.

## Sık hatalar {#共通エラー}

Hata bildirirken `X-Request-Id` yanıt başlığının değerini belirtin. Standart JSON hatalarında `error.requestId` alanı da aynı değeri içerir. MCP ve OAuth için yanıt başlığını kullanın.

HTTP API’leri hem başarılı hem de hatalı yanıtlarda bu başlığı döndürür. Kimlik 1–128 ASCII karakterinden (harfler, rakamlar, `_`, `-`, `=`) oluşabilir. Kimlik yoksa, geçersizse veya bilinen bir kimlik doğrulama bilgisi biçimiyle eşleşiyorsa API bir UUID oluşturur. Bu başlık günlüğe kaydedildiğinden başlığa asla kimlik doğrulama bilgileri veya belge içeriği eklemeyin. Herkese açık MCP ağ geçidi her zaman yeni bir UUID atar ve kimliği doğrulanmış HTTPS çağrılarında bunu Renderer’a iletir.

```json
{ "error": { "code": "ERROR_CODE", "message": "Description", "requestId": "5d719926-0d5e-41f0-8454-79204c64ce34" } }
```

| HTTP durumu | Anlam | Ne zaman yeniden denenir |
| --- | --- | --- |
| `400` | Geçersiz girdi, üstbilgi veya ZIP içeriği | Göndermeden önce verileri düzeltin |
| `401` / `403` | Geçersiz, süresi dolmuş veya kapsamı yetersiz belirteç | Kimlik bilgilerini ve izinleri denetleyin |
| `404` / `410` | İş veya dosya yok, başka anahtara ait ya da girdinin süresi dolmuş | Gerekirse yeni iş oluşturun |
| `408` | `UPLOAD_TIMEOUT` | Yüklemeyi yeniden deneyin |
| `409` | Uyuşmayan durum veya `Idempotency-Key` çakışması | Mevcut durumu sorgulayın |
| `429` / `503` | Hız sınırı, yetersiz kapasite, dolu kuyruk veya bakım | Yeniden denemeden önce bekleyin |

## curl örneği {#curlの例}

Linux’ta Bash için bu uçtan uca örnek yer ayırır, `source.zip` yükler, 2 saniyede bir en fazla 60 kez durumu sorgular ve PDF’yi kaydeder. ZIP’in bulunduğu dizinde çalıştırın. `curl`, `jq`, `sha256sum` ve `uuidgen` gerekir. Kendi sunucunuz için `base` değerini değiştirin.

> [!DETAILS] ZIP yükleyip PDF indirme
>
> ```bash
> (
>   set -euo pipefail
>   base=https://latex-render.n624.jp
>   zip=source.zip
>   read -rs -p 'Rendering API key: ' api_key
>   printf '\n'
>   size=$(wc -c < "$zip")
>   digest=$(sha256sum "$zip")
>   idempotency_key=$(uuidgen)
>   request=$(jq -n --argjson size "$size" --arg sha "${digest%% *}" \
>     '{size: $size, sha256: $sha}')
>
>   reservation=$(curl -fsS "$base/api/v1/render-tickets" \
>     --header @- \
>     -H "Idempotency-Key: $idempotency_key" \
>     -H 'Content-Type: application/json' --data "$request" <<< "Authorization: Bearer $api_key")
>   job_id=$(jq -er '.jobId' <<< "$reservation")
>   token=$(jq -er '.jobTicket' <<< "$reservation")
>   upload_token=$(jq -er '.uploadTicket' <<< "$reservation")
>   printf 'Job ID: %s\n' "$job_id"
>
>   curl -fsS --upload-file "$zip" "$base/api/v1/jobs/$job_id/source" \
>     --header @- \
>     -H 'Content-Type: application/zip' <<< "Authorization: Bearer $upload_token"
>
>   for attempt in {1..60}; do
>     status=$(curl -fsS "$base/api/v1/jobs/$job_id" \
>       --header @- <<< "Authorization: Bearer $token" | jq -er '.status')
>     case "$status" in
>       succeeded)
>         curl -fsS "$base/api/v1/jobs/$job_id/artifacts/result.pdf" \
>           --header @- --output result.pdf <<< "Authorization: Bearer $token"
>         printf 'Saved result.pdf\n'
>         exit 0
>         ;;
>       reserved|uploading|queued|validating|running) sleep 2 ;;
>       *) printf 'Job %s: %s\n' "$job_id" "$status" >&2; exit 1 ;;
>     esac
>   done
>   printf 'Job %s is still pending; check the same job later.\n' "$job_id" >&2
>   exit 1
> )
> ```

60 sorgu sonra iş hâlâ bitmediyse gösterilen `jobId` ile aynı işi daha sonra sorgulayın. `jobTicket` süresi dolarsa işi oluşturan API anahtarıyla `POST /api/v1/job-tickets/{jobId}` çağırın. Şu örnekler yer ayırmayı ve ZIP yüklemeyi kapsar.

## PowerShell {#powershell}

> [!DETAILS] PowerShell örneği
>
> ```powershell
> $zip = Resolve-Path .\source.zip
> $bytes = [IO.File]::ReadAllBytes($zip)
> $sha = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
> $headers = @{
>   Authorization = "Bearer $env:LATEX_RENDER_API_KEY"
>   "Idempotency-Key" = [guid]::NewGuid().ToString()
> }
> $ticket = Invoke-RestMethod -Method Post `
>   -Uri https://latex-render.n624.jp/api/v1/render-tickets `
>   -Headers $headers -ContentType application/json `
>   -Body (@{size=$bytes.Length;sha256=$sha} | ConvertTo-Json)
> Invoke-WebRequest -Method Put -Uri $ticket.uploadUrl `
>   -Headers @{Authorization="Bearer $($ticket.uploadTicket)"} `
>   -ContentType application/zip -InFile $zip
> ```

## JavaScript / TypeScript {#javascript-typescript}

> [!DETAILS] JavaScript / TypeScript örneği
>
> ```typescript
> import { readFile } from "node:fs/promises";
> import { createHash, randomUUID } from "node:crypto";
>
> const zip = await readFile("source.zip");
> const sha256 = createHash("sha256").update(zip).digest("hex");
> const response = await fetch(
>   "https://latex-render.n624.jp/api/v1/render-tickets",
>   {
>     method: "POST",
>     headers: {
>       Authorization: "Bearer " + process.env.LATEX_RENDER_API_KEY,
>       "Content-Type": "application/json",
>       "Idempotency-Key": randomUUID(),
>     },
>     body: JSON.stringify({ size: zip.length, sha256 }),
>   },
> );
> if (!response.ok) throw new Error(`Reservation failed: ${response.status}`);
> const ticket = await response.json();
> const upload = await fetch(ticket.uploadUrl, {
>   method: "PUT",
>   headers: {
>     Authorization: "Bearer " + ticket.uploadTicket,
>     "Content-Type": "application/zip",
>   },
>   body: zip,
> });
> if (!upload.ok) throw new Error(`Upload failed: ${upload.status}`);
> ```

## Python {#python}

> [!DETAILS] Python örneği
>
> ```python
> import hashlib
> import os
> import pathlib
> import uuid
>
> import requests
>
> data = pathlib.Path("source.zip").read_bytes()
> headers = {
>     "Authorization": "Bearer " + os.environ["LATEX_RENDER_API_KEY"],
>     "Idempotency-Key": str(uuid.uuid4()),
> }
> response = requests.post(
>     "https://latex-render.n624.jp/api/v1/render-tickets",
>     headers=headers,
>     json={"size": len(data), "sha256": hashlib.sha256(data).hexdigest()},
> )
> response.raise_for_status()
> ticket = response.json()
> requests.put(
>     ticket["uploadUrl"],
>     headers={
>         "Authorization": "Bearer " + ticket["uploadTicket"],
>         "Content-Type": "application/zip",
>     },
>     data=data,
> ).raise_for_status()
> ```

## Ek yazı tipleri {#追加フォント}

Yüklenen yazı tipleri özeldir. Yalnızca yöneticiler kendi yazı tiplerini paylaşabilir. Başkaları TeX ile asıl dosyayı okuyabilir. Yalnızca yeniden dağıtıma izin veriliyorsa paylaşın.

`GET /api/v1/fonts?pageSize=20` → `nextCursor` → `GET /api/v1/fonts?cursor=…`

En fazla 32 MiB boyutundaki TTF, OTF, TTC veya OTC dosyasını `application/octet-stream` biçiminde `POST /api/v1/fonts` ile gönderin. `licenseText` sınırı 64 KiB değeridir. Sunucu özgün `.otc` adını kaydeder ve dosyayı `.ttc` olarak saklar. Ad çakışması tüm içe aktarmayı durdurur. Tüm biçimlerde kayıtlı dosya adları büyük ve küçük harf ayrımı yapılmadan karşılaştırılır.

Uzantı dahil en fazla 128 baytlık bir ASCII dosya adı kullanın.
Tek satır UTF-8 JSON, LF ve yazı tipi baytlarını gönderin. Content-Length için toplam boyutu kullanın.

```json
{"filename":"Example.ttf","version":"1.0","licenseName":"OFL","licenseText":"…"}
```

Source işlerken ve revizyon kaydederken `fontIds` kullanın. Düzenlemeler ve taslak önizlemeleri seçimi devralır. MCP ile yazı tipi yüklenemez. Ek yazı tipleri LuaLaTeX veya XeLaTeX gerektirir. En çok 16 yazı tipi seçin (64 MiB). `"fontIds": ["font_…"]`

Taslağı kaydetmeyi yeniden denerken `fontIds` sırası önemli değildir. Yazı tiplerini devralmak için alanı atlayın veya seçimi temizlemek için `[]` gönderin.

Aynı ailede Regular ve Bold için ayrı dosyalar kullanabilirsiniz. Dosya ve stil adları farklı olmalıdır. Kalınlık, eğim veya genişlik farklı olmalıdır. Değişken yazı tipini ailesinden tek başına seçin.

Yazı tiplerini denetlemek için `POST /api/v1/fonts/check` ile `{"sourceId":"source_…","entrypoint":"main.tex","engine":"xelatex"}` veya `{"projectId":"project_…","revisionId":"revision_…"}` gönderin. Yanıt `items`, `candidates`, `unavailable`, `truncated` alanlarını içerir.

Yerel tanılama sonuçlarını `diagnosis.items` içinde aynı sırayla almak için `"diagnosis":{"characters":"A字"}` ekleyin. Örnek metin en fazla 32 UTF-16 kod birimi içerebilir. `not_checked` doğrulanmadığı anlamına gelir. Yazı tipi indirilmez veya seçilmez.

`diagnostics.missingFonts` almak için `GET /api/v1/job-tickets/{jobId}/diagnostics` isteğine `Prefer: diagnostics-fonts` ekleyin.

Yöneticiler `/fonts/export` ile `{"fontIds":["font_…"]}` gönderip aldıkları `application/octet-stream` dosyasını `/fonts/import` (≤ 16 yazı tipi, 32 MiB) ile aktarabilir. Süresi dolan yüklemeleri temizlemek için `/fonts/diagnose` ile `{}` gönderin ve dönen `plan` değerini `{"repair":"…"}` içinde kullanın.

Kaydederken devralınan yazı tiplerinin seçili motorla uyumu da denetlenir. Her işlem aynı anda iki paket dışa aktarabilir. `503 FONT_EXPORT_BUSY` yanıtını alırsanız yeniden denemeden önce `Retry-After` alanında belirtilen saniye kadar bekleyin.

Lisansın sunucuda kullanıma, gömmeye ve paylaşıma izin verdiğini doğrulayın. Dosyaları arşivlemeden tek tek yükleyin.

Değişken yazı tipleri için LuaLaTeX kullanın. Renkli yazı tipleri desteklenmez. `GET /api/v1/fonts/{fontId}` → `engines`, `faces[].axes`, `faces[].colorTables`.

`faces[]` içinde `version` dosyadaki sürümü belirtir. Sürüm bilinmiyorsa boş dizedir. `licenseName` ve `licenseText` yalnızca okunabiliyorsa döndürülür. `fsType` sıfır olmasa da yazı tipini kaydedebilirsiniz. Dönüştürme sırasında gömme engellenirse tanı sonucunda `font-embedding-restricted` görünebilir.
