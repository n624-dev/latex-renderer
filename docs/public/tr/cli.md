---
slug: cli
category: CLI
title: CLI ile belge dönüştürme ve sonuçları indirme
description: Terminalde TeX derleyip PDF, günlük ve önizlemeleri indirin.
navOrder: 30
updated: "2027-01-02"
since: "v1.0.0"
revision: "49664a816427"
translatedFrom: "97c9b3fde5e1"
---

`main.tex` dosyasının bulunduğu klasörde `n624-latex main.tex` çalıştırarak PDF’yi aynı klasöre kaydedin. İlk kullanımda [CLI’yi kurun](/tr/docs/client/) ve bağlantıyı yapılandırın.

Terminal dilinde yardım için `n624-latex render --help` veya `n624-latex admin --help` çalıştırın. Sunucuda `sudo n624-latex server config --help --format text` kullanın. Sunucu yapılandırmasının varsayılan çıktısı JSON’dır. Betiklerde belge ve yönetim komutlarına `--json` ekleyin.

Terminalde `n624-latex` komutunu bağımsız değişken olmadan çalıştırın veya `n624-latex menu` (`latex-render menu`) kullanın. Bir numara girin. Esc önceki menüye döner. Ctrl+C veya girişin sonu menüyü kapatır. Bağlantı yalnız bu oturum için değişir. Silme veya değiştirmeyi reddetmek için Enter tuşuna basın. `--json` kullanıldığında ya da giriş veya çıkış yönlendirildiğinde menü açılmaz.

Terminalde `n624-latex jobs download` veya `n624-latex admin api-keys rotate` için kimliği atlayabilirsiniz. Ok tuşlarıyla `>` işaretini taşıyıp Enter tuşuna basın veya numara girin. Silmeden veya değiştirmeden önce adı kontrol edin.

Yönetim CLI’sinde `api-keys get` tüm anahtarları, `revoke` süresi dolmuş olanlar dahil iptal edilmemiş anahtarları, `rotate` ise yalnızca etkin anahtarları gösterir. Liste ve ayrıntılar 403 döndürürse değişikliği onaylamadan önce girdiğiniz kimliği kontrol edin. Oturum açma isteğini onaylamadan önce adı, e-postayı ve sağlayıcıyı kontrol edin. Başvuran belirlenemezse onay verilemez. Mevcut bir hesabı bağlarken hesabın adını ve e-postasını da kontrol edin.

Onay veya ret öncesinde CLI seçilen isteğin ayrıntılarını listeyle karşılaştırır. Oturum açma sağlayıcısını ve sağlayıcıdaki kimliği kontrol edin. Onaylamak için hesabın oluşturulacağını mı yoksa bağlanacağını mı kontrol edin, rolü doğrulayın ve küçük y yazın.

Listeden Project, revizyon, Job veya Source seçin. **Daha fazla** ile sonraki sayfaya geçin. Tek seferlik işler dahil hesap işlerini duruma göre filtreleyin. Taslak önizlemeleri hariçtir. Dosyaları görmek için Source seçin. Bağlantıyı değiştirene kadar son seçtiğiniz veya oluşturduğunuz öğe ilk sırada yer alır.

Menüde eksik dosyaları ekleyebilir veya devam edebilirsiniz. Dosya eksikse `--check-files` yüklemeden önce durur. Gösterilen her yol için `--add-file` seçeneğini tekrarlayın. Yalnızca gönderilecek kopya değişir.

Onaylamadan önce kurulum menüsünde kaldırma veya entegrasyon ayarlarını inceleyin. Varsayılan olarak bağlantılar, anahtarlar ve beceriler korunur.

Taslak veya gereksinim değişikliklerinde menü geçerli sürümü gösterir ve kullanır. Çakışma olursa yeniden denemeden önce iki kopyayı karşılaştırıp birleştirin. Derleme veya deneme sonrasında durumu kontrol edip sonuçları indirin ya da hatayı görüntüleyin. Temizlik için sürümleri seçip nelerin silineceğini ve nelerin kalacağını kontrol edin.

```sh
n624-latex main.tex --check-files
n624-latex render . --check-files --add-file chapters/one.tex=../one.tex
```

## Kimlik doğrulama {#認証}

API anahtarını kaydetmek için ayarlar ekranını tarayıcıda açın.

```sh
n624-latex setup --gui
```

Örneğin bir SSH oturumunda tarayıcı açamıyorsanız anahtarın komut argümanlarında görünmemesi için **standart girdiden** kaydedin. Bash veya Zsh’te ilk satırı çalıştırın, anahtarı yapıştırın, Enter’a basın ve sonraki satırları çalıştırın.

```sh
read -rs render_key
printf '%s' "$render_key" | n624-latex auth login --api-key-stdin
unset render_key
```

Windows’ta [yükleyicinin gizli giriş alanını](/tr/docs/windows/#インストール) da kullanabilirsiniz.

Şu komutlar sırasıyla kayıtlı anahtar bulunup bulunmadığını denetler ve anahtarı kaldırır.

```sh
n624-latex auth status
n624-latex auth logout
```

`auth status` kullanılan sunucu adresini ve kimlik bilgisinin kaynağını gösterir: kayıtlı profil adı, `LATEX_RENDER_API_KEY` ortam değişkeni veya kimlik bilgisinin bulunmadığı. `--json` ile `origin` ve `credentialSource` alanlarını görebilirsiniz.

- Bir bağlantıyı açıkça seçmediyseniz `LATEX_RENDER_API_KEY`, kayıtlı anahtara göre önceliklidir.
- `logout` seçili profili kaldırır ve eski kimlik bilgisi dosyası hâlâ varsa yolunu gösterir (JSON: `legacyCredentialPath`). İşlem başarılıysa `removed` her zaman true olur. `profileRemoved` ve `legacyRemoved` nelerin silindiğini gösterir.
- `n624-latex auth logout --remove-legacy` profil olmasa bile bu dosyayı da siler. Diğer profillerdeki kopyalar korunur. Yerel MCP her çağrıda kimlik bilgilerini denetler. Devam eden işlemler tamamlanabilir. Gerekiyorsa ortam değişkenini ayrıca kaldırın veya sunucuda anahtarı iptal edin.

### Sunucuyu seçme {#接続先サーバー}

Bağlantıları terminaldeki bir menüden yönetmek için **`n624-latex connection`** komutunu çalıştırın.

1. Bir ad, sunucunuzun HTTPS URL’sini ve o sunucunun verdiği API anahtarını girerek bağlantı ekleyin. Anahtar yazılırken gösterilmez.
2. Birden fazla bağlantınız varsa en sık kullandığınızı varsayılan yapın.

`n624-latex main.tex` varsayılan bağlantıyı kullanır. `n624-latex --profile work main.tex` ile tek bir komut için başka bir bağlantı seçersiniz. Local MCP için başlatma ortamında `LATEX_RENDER_PROFILE=work` ayarlayın.

Eski bir sürümün kaydettiği anahtarı kullanmak için **Import saved key** seçeneğini seçin ve anahtarın ait olduğu sunucuyu onaylayın. Otomasyon için `n624-latex connection migrate work https://latex.example.com --confirm-origin` komutunu çalıştırın. Kayıtlı anahtar yalnızca onaylanan sunucuyla kullanılır.

Bir sunucuyu soru sorulmadan kaydetmek için anahtarı standart girdiden verin.

```sh
n624-latex connection add work https://latex.example.com --api-key-stdin
n624-latex connection use work
```

CI ortamında `LATEX_RENDER_BASE_URL` ve `LATEX_RENDER_API_KEY` değişkenlerini birlikte ayarlayabilirsiniz. Bir bağlantıyı açıkça seçerseniz o bağlantının kayıtlı anahtarı kullanılır.

## Ayarlar ve tanılama {#セットアップと診断}

Bağlantı ve entegrasyon ayarlarını `n624-latex setup` ile açın. Bağlanamıyorsanız önce şu komutlarla durumu kontrol edin. `n624-latex` bulunamıyorsa [Kurulum ve PATH](/tr/docs/troubleshooting/#インストール-ログイン) bölümüne bakın.

```sh
n624-latex setup status
n624-latex doctor
```

`doctor` kurulumu ve kimlik bilgilerini salt okunur biçimde inceler, API anahtarının değerini göstermez. Sorun belirlerse `2` çıkış kodunu döndürür.

| Kurulum | Güncelleme ve onarım |
| --- | --- |
| APT | [APT ile güncelleyin](/tr/docs/client/#apt-版の更新) veya bozuk paketleri [yeniden kurun](/tr/docs/client/#状態確認と修復). [Local MCP’yi elle kaydedin](/tr/docs/mcp/#local-mcpの登録). |
| Homebrew | [Homebrew ile güncelleyin](/tr/docs/client/#homebrew-版の更新) veya bozuk paketleri [yeniden kurun](/tr/docs/client/#状態確認と修復). Yapay zekâ entegrasyonlarını `n624-latex setup` ile ayarlayın. |
| İndirilebilir yükleyici | [Ayarlardan güncelleyin](/tr/docs/client/#配布インストーラー版の更新). Yönetilen entegrasyonları ve başlatıcıları `n624-latex setup repair` ile onarın. |

Kaldırmak için [kurulum yönteminize ait yönergeleri](/tr/docs/client/#アンインストール) izleyin. Ayarlar arayüzü yereldir ve CLI sonlandığında kapanır.

## İşleme {#レンダリング}

### TeX dosyasını doğrudan dönüştürme {#tex-ファイルを直接変換する}

PDF oluşturmak için proje klasöründeki `.tex` dosyasını belirtin. Görsellere, kaynakçaya ve yerel `.sty` dosyalarına göreli yollarla başvurabilirsiniz.

```sh
n624-latex main.tex
n624-latex chapters/report.tex -o build/report.pdf
```

- `-o` belirtmezseniz komutu çalıştırdığınız klasöre aynı taban adını taşıyan bir PDF, örneğin `main.pdf` kaydedilir.
- LaTeX hata verirse belirlenebilen dosya, satır ve iş kimliği gösterilir. Derleme veya indirme başarısız olursa son başarıyla kaydedilen PDF korunur.

#### LaTeX motorunu seçme {#latex-のエンジンを選ぶ}

XeLaTeX kullanmak için motor adını dosyadan önce yazın.

```sh
n624-latex xelatex main.tex
```

Motor belirtmezseniz CLI belgenin başında `% !TeX program = xelatex` veya
`% !TEX TS-program = xelatex` arar. Bir yönerge yoksa proje kökündeki
`.n624-latex.json` dosyasını okur. Aynı motoru başka bilgisayarlarda da kullanmak için
bu dosyayı Git üzerinden paylaşabilirsiniz.

```json
{"engine":"xelatex"}
```

Motor belirtilmezse LuaLaTeX kullanılır. pLaTeX ve upLaTeX için
sunucudaki çalışma ortamında Japonca koleksiyonu bulunmalıdır.

| Motor | Belge taşırken denetlenecekler |
| --- | --- |
| LuaLaTeX | `fontspec` veya LuaTeX-ja kullanan belgelerin ayarlarını kontrol edin. |
| pdfLaTeX | `fontspec` desteklenmez. pdfLaTeX yazı tipi ayarlarını kullanın. |
| XeLaTeX | `fontspec` desteklenir. Yalnızca LuaTeX’e özgü paketleri kontrol edin. |
| pLaTeX / upLaTeX | Motorla uyumlu bir Japonca belge sınıfı kullanın. upLaTeX altında `jsarticle` için `uplatex` sınıf seçeneğini belirtin. |

Kaynakça işleme belgenin paketlerine ve ayarlarına bağlıdır. `.bib` ve özel `.bst` dosyalarını ekleyin. pLaTeX ve upLaTeX altında BibTeX belgeleri sırasıyla pBibTeX ve upBibTeX kullanır. PDF ve SVG doğrulamasını [işleme ortamında](/app/environment/) inceleyin.

### ZIP dönüştürme veya birden fazla çıktı isteme {#zip-複数の出力を指定する}

ZIP dönüştürmek veya günlükler, önizlemeler ve SVG’ler dahil çıktı kümesini indirmek için `render` alt komutunu kullanın.

`render` veya `projects save` ile `--engine xelatex` kullanın. Varsayılan motor LuaLaTeX’tir. `projects render` kayıtlı motoru mevcut ortamda çalıştırır. `jobs get` çıktısında `runtimeDigest` ve ortam değiştiyse `previousRuntimeDigest` görünür.

```sh
n624-latex render [directory-or-zip] [--engine xelatex] [--entrypoint main.tex] [--output .render] [--open] [--svg]
```

**Örnekler**

```sh
# Compile main.tex in the current directory and open the completed PDF
n624-latex render . --open

# Choose the main document in a ZIP and generate both PDF and SVG
n624-latex render ./report.zip --entrypoint reports/report.tex --output .render/report --svg
```

- Varsayılan yol geçerli klasör, `--entrypoint` için varsayılan değer `main.tex` şeklindedir. CLI en fazla 500 dosyalık bir girdi hazırlayıp işin bitmesini bekler. Giriş noktası bir `.tex` dosyasına göreli yol olabilir. Sunucu yolun güvenli, dosyanın mevcut olduğunu doğrular.
- `--svg` ile en dıştaki matematik ifadeleri ve üst düzey TikZ çizimleri ayrıca bağımsız SVG’ler olarak çıkarılır. Çıkarılacak formül veya diyagram yoksa dönüştürme başarıyla tamamlanır ve SVG çıktısında yalnızca `manifest.json` bulunur.

### Birden fazla belge için girdiyi yeniden kullanma {#同じ入力から複数の文書を作る-source-の再利用}

Bir klasörde veya ZIP’te birden çok ana belge varsa girdiyi `source upload` ile bir kez yükleyip kimliğini yeniden kullanın. Her iş için ayrı bir çıktı klasörü (`--output`) seçin.

```sh
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint reports/a.tex --output .render/a
n624-latex render --source source_... --entrypoint reports/b.tex --output .render/b
```

Yüklenen bir girdinin ne zaman silineceğini ve dosyalarını görebilir, özgün ZIP’i veya tek bir dosyayı kaydedebilirsiniz. Aynı adda bir dosya varsa komut onu değiştirmeden durur. Kayıtlı bir projenin revizyonu için `projects source` komutunu kullanın.

Dosya yolunun bir kısmı, proje adı veya kimliği ve oluşturma tarihi (UTC) ile arayın. Filtreleri birleştirebilirsiniz. Sayfa boş olsa bile filtreleri koruyup `nextCursor` ile devam edin.

`--date` yerine iki UTC zamanı belirtin. Başlangıç `--created-from` dahil, bitiş `--created-before` hariçtir.

`skippedFileNameCount` — Her sayfada, dosya listesi olmadığı için ada göre aramada atlanan kaynak sayısı gösterilir.

```sh
n624-latex source list [--file-name main.tex] [--project Paper] [--date 2026-12-20] [--cursor <nextCursor>]
n624-latex source list --created-from 2026-12-19T15:00:00Z --created-before 2026-12-20T15:00:00Z
n624-latex source get <sourceId>
n624-latex source download <sourceId> --output .render/source
n624-latex source download <sourceId> --file main.tex --output .render/source
```

> [!DETAILS] Hedef temizliği, dışlanan dosyalar ve yinelenen yüklemeler
>
> - Çıktılar için ayrı bir dizin kullanın. İstemci, dosyaları yüklemeden veya işi göndermeden önce ve kaydederken hedefi denetler. Diğer dosyaların içeriğini kopyalar ve dizinin tamamını değiştirir. inode numaraları değiştiği için dosya izlemeyi yeniden başlatın. Birden fazla sabit bağlantısı olan dosyalar kabul edilmez. POSIX sistemlerinde yeni dizinlerin izinleri 0700 olarak ayarlanır. Dosya sistemi destekliyorsa istemci dosyaların zaman damgalarını geri yükler, ancak hassasiyet azalabilir.
> - **Önceki çıktıları temizleme.** Aynı işin sonuçlarını yeniden indirdiğinizde sunucunun artık listelemediği dosyalar yerel olarak korunur. Başarılı bir işin tüm sonuçlarının saklama süresi dolmuşsa komut dosyaları değiştirmeden `1` çıkış koduyla sonlanır. Başka bir iş için yalnızca önceki `job.json` dosyasında kayıtlı olup yeni sonuçta bulunmayan üretilmiş dosyalar silinir.
> - **Hedefi denetleme.** Sembolik bağlantı içeren yollar reddedilir. POSIX sistemlerinde sahiplik ile grup ve diğerlerinin yazma izinleri de denetlenir. Windows POSIX kip bitlerini denetlemez.
> - **Çıktı dizinini dışlama.** `--output` projenin bir alt klasörünü gösteriyorsa sonraki ZIP’ten yalnızca o klasör çıkarılır. Benzer adlı klasörler içinde kalır. Proje kökü hedef olamaz.
> - **Yinelenen yüklemeler.** Aynı sahibin aynı SHA-256 değerine sahip geçerli bir ZIP’i sunucuda duruyorsa sunucu `uploadRequired: false` döndürüp aktarımı atlar. Girdi kimliğini sonraki işlerde yalnızca o sahip kullanabilir.

## Kayıtlı projeler ve revizyonlar {#保存projectと改訂}

CLI ile sunucudaki projeleri ve revizyonları yönetip yeniden derleyebilirsiniz. Web, API, MCP ve aynı kullanıcının diğer anahtarları projeleri paylaşır. Geçici `render` ve `source upload` işlemleri için proje kaydetmek gerekmez.

```sh
n624-latex projects list
n624-latex projects create <name> [--idempotency-key <key>]
n624-latex projects save <projectId> ./project --engine xelatex --entrypoint main.tex --name <revision-name>
n624-latex projects get <projectId>
n624-latex projects jobs <projectId> <revisionId>
n624-latex projects source <projectId> <revisionId> --output .render
n624-latex projects render <projectId> <revisionId>
n624-latex projects rename <projectId> <name>
n624-latex projects delete <projectId> --yes
```

- **`create`** Yanıt gelmezse `projects create` komutunu aynı ad ve `--idempotency-key` ile 24 saat içinde tekrarlayın. Anahtarı belirtmezseniz CLI oluşturur ve bağlantı hatasında gösterir.
- **`save`** klasörü veya ZIP’i girdi olarak hazırlar ve projeye değişmez bir revizyon kaydeder. `--svg` ile revizyonun ilk çıktı biçimleri PDF ve SVG olur.
- **`render`** kayıtlı bir revizyondan iş oluşturur. Yalnızca `--svg` çıktı ayarlarını geçersiz kılar. Gönderim yanıtı kaybolursa komutu 24 saat içinde aynı seçeneklerle ve hatada gösterilen `--idempotency-key` değeriyle yineleyin. Yeni bir iş istemek için yeni bir anahtar kullanın.
- **`list`, `get` ve `jobs`** sonraki sayfayı almak için `--cursor` kabul eder.
- **`delete`** projeyi listeden gizler. Mevcut işler hemen silinmez. Silme işleminden sonra sürümlerin kaynak ZIP dosyalarını indiremezsiniz. Gerekenleri önce kaydedin.

### Paylaşılan taslak {#cli-draft}

`show` sürümünü kullanın. UTF-8 metni yeni bir dosyaya indirip düzenleyin. Taslak yolunu ve yerel dosyayı çiftler halinde gönderin. Dönen sürümü önizleyin veya kaydedin. Çakışmada ayrı bir kopya indirip önce değişiklikleri birleştirin.

`draft show` — Taslak dosyalarını sayfa sayfa listelemek için `--page-size` (1–50) ayarlayın. `nextCursor` değeri `null` olana kadar `nextCursor` değerini `--cursor` olarak gönderin. `DRAFT_VERSION_CONFLICT` hatasında önceki sayfaları atıp `--cursor` olmadan baştan başlayın.

`draft put` — Her değişiklikte en fazla 100 dosya, dosya başına 1 MiB ve toplam 4 MiB.

```sh
n624-latex draft open <project-id>
n624-latex draft show <project-id> [--page-size <number>] [--cursor <nextCursor>]
n624-latex draft get <project-id> <version> main.tex --output local.tex
n624-latex draft put <project-id> <version> main.tex local.tex --yes [--idempotency-key <key>]
n624-latex draft render <project-id> <new-version> [--idempotency-key <key>]
n624-latex draft save <project-id> <new-version> <name> [--idempotency-key <key>]
```

### Belge gereksinimleri {#cli-requirements}

`edit` için tüm `conditions.entries` dizisini ve sürümünü (yoksa 0), `check` için ortam denetimi isteğini verin.

- `entries.json` — `[{"kind":"purpose","basis":"user_specified","text":"A4"}]`
- `check.json` — `{"engine":"lualatex","requirements":[{"kind":"package","name":"amsmath"}]}`

```sh
n624-latex requirements show <project-id>
n624-latex requirements edit <project-id> <version> entries.json --yes
n624-latex requirements check ./check.json
```

### İşleyici özellikleri, paketler ve yazı tipleri {#cli-renderer}

`not_checked` işaretli sonuçlar doğrulanmamıştır. Paket araması dağıtım adlarını ve yardımcı dosyaları da bulabilir.

```sh
n624-latex renderer capabilities
n624-latex renderer packages search <query> [--cursor <nextCursor>]
n624-latex renderer packages check <name...>
n624-latex renderer fonts search <query> [--cursor <nextCursor>]
n624-latex renderer fonts check <name...>
```

### Çıktı saklama ayarlarını değiştir {#project-output-retention}

`cleanup` — Korunmayan sonuçları sil. Her sayfayı 15 dakika içinde onaylayın. Korunan sonuçlar kalır. Diğerlerine erişim hemen sona erer. Alan daha sonra temizlik sırasında açılır.

`hours` yeni işlerin süresini ayarlar. `inherit` geçerli varsayılana döner. `target` ile tek bir işi değiştirmeden önce `plan.job` değerini kontrol edin. Süreyi kısaltmak işi hemen sona erdirebilir.

[Proje çıktılarının saklama ayarlarını göster](/tr/docs/projects/#project-output-retention). Önce etkisini inceleyip açıklayın. Onaydan sonra `--plan-hash` ile tekrarlayın. Koruma kalkınca süre hemen dolabilir. `release-all` tüm ek korumaları kaldırır. Son sürüm korunur. `pin` öncesinde `individual` modunu etkinleştirin. `release` her modda çalışır.

```sh
n624-latex projects retention <project-id> [nextCursor]
n624-latex projects set-retention <project-id> <timed|final|all>
n624-latex projects set-retention <project-id> hours --hours 48
n624-latex projects set-retention <project-id> hours <revision-id> <job-id> --hours 24
n624-latex projects set-retention <project-id> inherit
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>]
n624-latex projects set-retention <project-id> cleanup [--cursor <nextCursor>] --plan-hash <planHash>
n624-latex projects set-retention <project-id> latest [--immediate]
n624-latex projects set-retention <project-id> latest [--immediate] --plan-hash <planHash>
n624-latex projects set-retention <project-id> individual
n624-latex projects set-retention <project-id> individual --plan-hash <planHash>
n624-latex projects set-retention <project-id> pin <revision-id> <job-id>
n624-latex projects set-retention <project-id> release <revision-id> <job-id>
n624-latex projects set-retention <project-id> release-all
n624-latex projects set-retention <project-id> release-all --plan-hash <planHash>
```

### Projenin son sürümü {#project-final-version}

```sh
n624-latex projects final <project-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id>
n624-latex projects mark-final <project-id> <revision-id> <job-id> --expected-selection-revision <selection-revision>
n624-latex projects unmark-final <project-id> <selection-revision>
```

[Projenin son sürümü](/tr/docs/projects/#project-final-version)

### Depolamayı denetleme ve revizyonları temizleme {#revision-cleanup}

```sh
n624-latex projects storage <project-id>
n624-latex projects protect <project-id> <revision-id>
n624-latex projects unprotect <project-id> <revision-id>
n624-latex projects plan-cleanup <project-id> <revision-id> <revision-id>
n624-latex projects cleanup <project-id> <revision-id> <revision-id> --plan-hash <planHash> --yes
n624-latex projects cleanup-status <project-id> <planHash>
```

Terminalde `cleanup` ve `set-retention` için `--plan-hash` seçeneğini atlayabilirsiniz. Yeni planı inceleyip uygulamak için y yazın. `--plan-hash` ile proje kimliğini ve tüm hedef kimliklerini belirtin. Menüden bu oturumda istediğiniz temizliği seçin. Aksi durumda ilk `planHash` değerini girin.

- **`storage`** kaynakların, çıktıların ve ayrılmış alanın boyutunu, her kaynağı kullanan revizyonları, taslakları ve işleri ve hesap sınırınızı gösterir. Gerçek disk kullanımını ölçmez.
- **`plan-cleanup`** seçilen revizyonları yalnızca denetler, hiçbir şeyi silmez. `reasons` alanı boş olan revizyon silinebilir. `estimatedSourceBytes` daha sonra boşaltılabilecek alandır. `sharedSourceBytes` ise aynı kaynakları başka revizyonlar, taslaklar veya işler kullandığı için kalır.
- **Korunan revizyonlar.** En son ve benimsenen revizyon, `protect` ile korunan revizyonlar, kayıtlı PDF incelemesi olanlar, bir taslağın başlangıç revizyonu ve iş geçmişine hâlâ bağlı olanlar silinemez.
- **`cleanup`** plandaki revizyonların aynısını ve planın `planHash` değerini ister. O zamandan beri başvurular veya koruma değiştiyse hiçbir şeyi silmez ve nedenleri gösterir. Alan, saklama süresi ve yedek koruması bittikten sonra boşalır. `cleanup-status` sonucu 24 saat boyunca gösterir.
- **İzinler.** Denetleme ve planlama için `render:project:read`, `cleanup` için `render:project:delete`, korumayı değiştirmek için `render:create` gerekir.

## İş işlemleri {#ジョブ操作}

Jobs menüsünde üretim ayrıntılarını görebilirsiniz. PDF karşılaştırırken değeri bildirim dosyasından okumak için SHA-256 alanını boş bırakın. Komut her iki değeri de gerektirir.

`jobs list` için `render:read:own` gerekir. Sonraki sayfa için `--cursor <nextCursor>` kullanın. `--page-size` değerini 1 ile 100 arasında ayarlayın (varsayılan 50).

Otomatik temizlikten sonra işler kayıt süresi dolana kadar geçmişte kalır. `status` ve `detailAccess` değerleri `expired` ise ayrıntılar açılamaz.

```sh
n624-latex jobs list --status failed --page-size 20 [--cursor <nextCursor>] --json
n624-latex jobs get <jobId>
n624-latex jobs manifest <jobId> --limit 25 --offset 0 --json
n624-latex jobs compare <jobId1> <pdfSha2561> <jobId2> <pdfSha2562> --json
n624-latex jobs cancel <jobId>
n624-latex jobs retry <jobId> --idempotency-key <key> --json
n624-latex jobs download <jobId> --output .render
n624-latex jobs download <jobId> --pdf-only --output .render
n624-latex jobs download <jobId> --preview-page 2 5 --dpi 300 --output .render
n624-latex jobs download <jobId> --include-source --output .render
n624-latex jobs download <jobId> --bundle --output .render
n624-latex jobs retry-svg <jobId> --output .render
n624-latex jobs delete <jobId> --yes
```

- `jobs manifest` (`render:read:own`, `--limit` 1–50, `--offset` 0–1000000) — Girdileri, koşulları ve aşama ölçümlerini inceleyin. Sayıyı `--limit` ile ayarlayın ve sonraki sayfa için `page.nextOffset` değerini `--offset` olarak iletin. `render:pdf:inspect` izniyle kayıtlı qpdf iletilerini de okuyabilirsiniz. Yapı denetimi başarısız olsa bile PDF açılabilir. `projects render` veya `jobs retry` sonrasında aynı bağlantıda dönen iş kimliğiyle `jobs manifest <jobId>` komutunu çalıştırın. `fontEvidence.pinned` sabitlenen sürümleri ve kimlikleri gösterir. Sunucu işi kabul ederken bu bilgileri döndürürse bilgiler ek istek olmadan terminalde standart hata akışında veya menü sonucunda otomatik olarak gösterilir. Seçim, yazı tipinin PDF içinde kullanıldığını kanıtlamaz.
  - **PDF yapı denetimi**
    - `passed` — Başarılı
    - `failed` — Başarısız
    - `requires_review` — İnceleme gerekiyor
    - `not_checked` — PDF yapısı denetlenemedi. 8. sürümden önce okuma hatası denetim başarısızlığı olarak görünebiliyordu. Yeni bir rapor isteyin.
- `jobs compare` (`render:pdf:inspect`) — Önce her PDF için inceleme isteyin ve iki raporun da hazır olmasını bekleyin. İş kimlikleri ve PDF SHA-256 değerleriyle iki raporu karşılaştırın. Üst verileri, metni ve sayfa görüntülerini ayrı ayrı inceleyin. Özet değeri tek başına aynı sonucu garanti etmez. PDF ve SVG farklı olabilir.
  PDF yazı tipi adları, gömülme durumu ve alt kümeler, her iş için sabitlenen kayıtlı sürümlerden ayrı karşılaştırılır. Yeni inceleme başlatılmaz. Eksik kayıtlar atlanır.

- **İndirme ve bekleme.** Bu komutlar kısa ömürlü bir belirteci API anahtarıyla yeniler. `jobs download` kaydedilmiş kümeyi değiştirmeden önce iş bitene kadar bekler. Bekleme hatayla biter veya kesilirse önceki küme korunur. `delete` yalnızca tamamlanmış işler için geçerlidir.
- **Girdiyi de kaydetme.** `jobs download --include-source`, çıktıların yanına özgün girdi ZIP’ini `<sourceId>.zip` adıyla kaydeder. Girdi kullanılamıyorsa komut nedenini bildirir ve hiçbir şey kaydetmez.
- **`--bundle`** — Kaynağı ve sonuçları tek ZIP dosyasına kaydet. `manifest.json` iş, motor, zamanlar, üretim bilgileri, dosya boyutları, SHA-256 değerleri ve eksik dosyaların nedenlerini içerir. `source.zip` değişmez.
  Kayıtlı projelerde ZIP, işte kullanılan sürümün `source.zip` dosyasını içerir. Bu sürümü indirmek için `render:project:read` izni de gerekir. Taslaklar için `omitted` alanında `unsaved_draft` ve dosyaları alma adımları yer alır. Sürüm hâlâ güncelse revizyon olarak kaydedip indirin.
- **İşin tamamını yeniden deneme.** `jobs retry`, biten işin girdisi, ana dosyası, motoru ve çıktılarıyla kuyruğa yeni bir iş ekler. Girdinin hâlâ saklanıyor olması ve işin etkin işleme anahtarının (yenileme sonrası yerine geçen anahtar dahil) `render:create` iznine sahip olması gerekir. Aynı iş kimliğini ve `--idempotency-key` değerini 24 saat içinde yinelerseniz aynı yeni işi geri alırsınız. Anahtarlar 16–200 ASCII harf, rakam, `.`, `_`, `:` veya `-` içerir ve harf ya da rakamla başlar. Anahtarı belirtmezseniz CLI bir tane üretir ve gönderimi doğrulayamadığında hatada gösterir. `--json` ile sonuçta `jobId`, `retryOfJobId` ve güncel `status` bulunur. Çıkış kodu `0` kabulü veya başarılı yinelemeyi, `1` bir CLI ya da API hatasını, `130` gönderim sırasında Ctrl+C kullanıldığını gösterir. İşin bittiğini yeni kimlikle `jobs get` kullanarak denetleyin.
- **İşlem süresi sınırı.** Yükleme, işleme ve indirme için toplam 30 dakikalık bir sınır vardır. Sunucu kabul edilen bir işi bundan sonra da işlemeyi sürdürebilir. Aynı iş kimliğiyle `jobs get` veya `jobs download` kullanarak devam edin.
- **Ek PNG önizlemeleri alma.** Başlangıçta yalnızca ilk sayfa üretilir. Normal indirme zaten üretilmiş PNG’leri alır. Örneğin `--preview-page 2 5` ile seçili sayfaları üretin, boyut ve SHA-256 değerlerini doğrulayın ve kaydedin. PDF yeniden derlenmez ve saklama süresi uzamaz.
- **PDF’yi erken indirme ve SVG’yi yeniden deneme.** PDF ve SVG işlerinde SVG’yi beklemeden PDF’yi almak için `--pdf-only` kullanın. Yalnızca SVG başarısızsa PDF korunur ve sonuç kısmi başarıdır. `retry-svg` yalnızca çıkarmayı yineler. İlk deneme dahil 8 denemeye izin verilir, saklama süresi uzamaz. Çalışma ortamı değiştiyse yeni iş oluşturun. [PDF’nin erken kullanıma açılması ve SVG’yi yeniden deneme](/tr/docs/api/#pdfの先行公開とsvgの再試行) bölümüne bakın.
- **Ağ sorunlarında yeniden deneme.** Durum sorgusunda geçici hatalar yeniden denenir. Kimlik doğrulama ve izin hataları hemen döner. CLI beklemeyi bırakırsa sunucu çalışmaya devam edebilir. Yeni iş oluşturmadan önce aynı `<jobId>` ile durumu sorgulayın. [CLI’de bekleme ve yeniden deneme](/tr/docs/reference/#cliの待機と再試行) bölümüne bakın.

## Çıktı dosyaları {#成果物}

PDF’yi erken indirmek, PNG sayfalarını seçmek veya SVG’yi yeniden denemek için [PDF, PNG ve SVG alma](/tr/docs/outputs/) bölümüne bakın.

| Yol | İçerik |
| --- | --- |
| `.render/result.pdf` | Başarıyla oluşturulan PDF |
| `.render/compile.log` | LaTeX derleme günlüğü |
| `.render/errors.json` | Tüm geçişlerdeki hatalar ve uyarılar. Önceki uyarılar ayrı sayılır. |
| `.render/job.json` | İşin son durumu |
| `.render/previews/page-N.png` | En fazla 100 sayfanın önizlemesi |
| `.render/svg/manifest.json` | SVG, kaynak konumları ve PDF koordinatları arasındaki eşleme |
| `.render/svg/objects/*.svg` | Matematik ifadesi veya TikZ çizimi başına bir SVG |

## JSON çıktısı {#json出力}

Herhangi bir komuta `--json` ekleyerek ilerleme iletileri olmadan standart çıktıya tek bir JSON nesnesi yazdırın. Normal görünümle aynı `client-core` sonucunu kullanır ve API anahtarlarıyla kısa ömürlü belirteçleri içermez.

```sh
n624-latex auth status --json
n624-latex render . --json
n624-latex source upload ./project.zip --json
n624-latex render --source source_... --entrypoint report.tex --output .render/report --json
n624-latex jobs get <jobId> --json
n624-latex jobs download <jobId> --output .render --json
n624-latex doctor --json
```

Başarı ve hata şemaları ile çıkış kodları için [CLI JSON biçimine](/tr/docs/reference/#cliのjson形式) bakın.

## Ek yazı tipleri {#追加フォント}

Yüklenen yazı tipleri özeldir. Yalnızca yöneticiler kendi yazı tiplerini paylaşabilir. Başkaları TeX ile asıl dosyayı okuyabilir. Yalnızca yeniden dağıtıma izin veriliyorsa paylaşın.

```sh
n624-latex fonts upload ./Example.ttf --font-version 1.0 --license-name OFL --license-file LICENSE.txt
n624-latex fonts list --page-size 20 --json
n624-latex fonts show <id>
n624-latex render ./project --engine xelatex --font <id>
n624-latex projects save <projectId> ./project --engine lualatex --font <id>
```

`--font <id>` — Kimliğe göre seçin. Birden çok kez kullanabilirsiniz. Ek yazı tipleri LuaLaTeX veya XeLaTeX gerektirir. En çok 16 yazı tipi seçin (64 MiB).

Aynı ailede Regular ve Bold için ayrı dosyalar kullanabilirsiniz. Dosya ve stil adları farklı olmalıdır. Kalınlık, eğim veya genişlik farklı olmalıdır. Değişken yazı tipini ailesinden tek başına seçin.
- `fonts list --cursor <nextCursor>`
- `fonts disable <id>`
- `fonts delete <id> --yes`
- `fonts share <id> --yes`

- `render:fonts:read` — Yazı tiplerini listele ve incele
- `render:fonts:write` — Yazı tipi yükle, devre dışı bırak ve sil
- `render:fonts:share` — Herkesle paylaş (yalnızca yöneticiler)

- Gerekli yazı tiplerini denetle (`render:fonts:read` + `render:project:read`) — `fonts check <sourceId> --entrypoint main.tex --engine xelatex --font <id>` / `fonts check <projectId> <revisionId>`
  - Kaynağı veya revizyonu salt okunur olarak incele — `fonts check <sourceId> --diagnosis` / `fonts check <projectId> <revisionId> --diagnosis` → `result.diagnosis` (`--json`)
  - `--characters "A字"` — `--diagnosis` ile 1–32 UTF-16 kod biriminden oluşan tek bir örnek girin. Çalışma ortamında tek bir yazı tipi çeşidi belirlenebilirse yalnızca tek başına duran karakterler denetlenir. Denetlenmeyen karakterler desteklenebilir.
  - `tex_environment` — Yöneticiden TeX paketlerini ve dil desteğini denetlemesini isteyip yeniden deneyin.
- `fonts check <jobId>` (`render:read:own`) → `diagnostics.missingFonts`
- Yalnızca yöneticiler (`render:fonts:write` + `render:fonts:share`)
  - Yazı tipi paketini dışa aktar — `fonts export pack.bin <id> [ids...]`
  - Yazı tipi paketini içe aktar — `fonts import pack.bin`
  - Yazı tipi deposunu denetle — `fonts diagnose` → `plan`
  - Süresi dolan yüklemeleri temizle — `fonts diagnose --repair <plan>`

Lisansın sunucuda kullanıma, gömmeye ve paylaşıma izin verdiğini doğrulayın. Dosyaları arşivlemeden tek tek yükleyin.

Değişken yazı tipleri için LuaLaTeX kullanın. Renkli yazı tipleri desteklenmez. `fonts show <id>` → `engines`.

## Denetim günlüğü {#監査ログ}

`n624-latex admin audit list --format text --outcome failed` ret ve zaman aşımı dahil hataları listeler. JSON her kaydı korur ve `outcome` alanını ekler.

Denetim günlüğünü ve sistem durumunu okuyabilen bir sahip anahtarıyla metin çıktısı, başarısız yedekleme sırasında veri miktarının arttığını belirtebilir.
