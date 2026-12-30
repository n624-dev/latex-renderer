---
slug: projects
category: Projeler
title: TeX ve ZIP dosyalarını hazırlama
description: Gönderilecek dosyaları seçin, sınırları denetleyin ve her motor için şablonları ve kaynakçayı ayarlayın.
navOrder: 50
updated: "2026-12-30"
since: "v1.0.0"
revision: "4b33fe99e63c"
translatedFrom: "e33ba17897df"
---

## Proje yapısı {#構成}

- **Tek dosyalı belge.** Web uygulamasında `.tex` dosyasını doğrudan yükleyin veya CLI’de `n624-latex main.tex` çalıştırın.
- **Görsel, kaynakça veya birden fazla kaynak dosyası içeren belge.** Göreli yolları koruyun. Web uygulamasında dosyaları birlikte veya klasörün tamamını seçin. Tüm dosyaları **tek bir ZIP** içinde de toplayabilirsiniz. CLI’de doğrudan bir klasör belirtebilirsiniz.
- **ZIP oluşturma.** Sıkıştırmak üzere klasörün içeriğini, örneğin `main.tex` ve `images/` öğelerini seçin. Üst klasörü de eklerseniz dönüştürürken `project/main.tex` gibi bir giriş yolu belirtmeniz gerekir.

```text
project/
├─ main.tex
├─ references.bib
├─ images/
│  └─ figure.png
└─ styles/
   └─ local.sty
```

**Giriş noktası ve göreli yollar**
Varsayılan ana belge proje kökündeki `main.tex` dosyasıdır. Alt klasörde bir `.tex` dosyası, örneğin `docs/main.tex` seçseniz bile **derlemenin çalışma dizini daima proje köküdür**. `docs/main.tex` içinden aynı klasördeki `body.tex` dosyasını eklemek için `\input{docs/body.tex}` yazın. `\input{body.tex}` yazarsanız derleyici `body.tex` dosyasını kökte arar.

## Japonca için en küçük örnek {#日本語の最小例}

Varsayılan motor **LuaLaTeX**’tir. Japonca bir belgeyi denemek için aşağıdaki metni `main.tex` olarak UTF-8 kodlamasıyla kaydedin.

```latex
\documentclass{ltjsarticle}
\begin{document}
日本語とEnglishを含む文書です。
\end{document}
```

Kullanılabilen paketleri ve yazı tiplerini [işleme ortamında](/app/environment/) arayın. Liste dağıtım sırasında sunucu kapsayıcısından oluşturulur ve Remote MCP aramalarında da kullanılır. Bir paket yoksa `compile.log` içindeki ilgili iletiyi yöneticiye gönderin.

- **Paketler ve sınıflar** — `\documentclass{article}`, `\usepackage{tikz}`
- **Yazı tipleri** — `Harano Aji`

## Motora göre şablonlar ve kaynakçalar {#エンジン別のテンプレートと書誌}

UTF-8 kodlamalı `main.tex` ile başlayın. Belge boşken düzenleyici `article` ve `report` şablonlarını sunar. pLaTeX veya upLaTeX seçtiğinizde Japonca `jsarticle` şablonu da kullanılabilir. Yukarıda gösterilen LuaLaTeX sınıfı `ltjsarticle`, Japonca koleksiyonunu içeren bir ortam gerektirir.

| Motor | Örnek belge sınıfı | Örnek yazı tipi ayarı | Geleneksel BibTeX kaynakçası | `biblatex` ile Biber kaynakçası |
| --- | --- | --- | --- | --- |
| LuaLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| pdfLaTeX | `\documentclass{article}` veya `\documentclass{report}` | `fontenc` (`T1`), `lmodern` | BibTeX, `plain` | Biber |
| XeLaTeX | `\documentclass{article}` | `fontspec`, `texgyrepagella-regular.otf` | BibTeX, `plain` | Biber |
| upLaTeX | `\documentclass[uplatex,dvipdfmx]{jsarticle}` | Japonca çalışma ortamındaki yazı tipi eşlemeleri | upBibTeX, `jplain` | Biber |
| pLaTeX | `\documentclass[dvipdfmx]{jsarticle}` | Japonca çalışma ortamındaki yazı tipi eşlemeleri | pBibTeX, `jplain` | Biber |

pLaTeX ve upLaTeX için Japonca koleksiyonu gerekir. `fontspec`, LuaLaTeX ve XeLaTeX ile çalışır. Tablodaki örnekler UTF-8 ile sınanır. Düzenleyicide Shift_JIS veya EUC-JP dosyalarını düzenlemek için [UTF-8 kopyası hazırlama](/tr/docs/web/#ブラウザーで文書を編集する) bölümüne bakın.

Kaynakçanın nasıl işleneceğini belge belirler. Geleneksel kaynakça `\bibliographystyle{plain}` (Japonca örneklerde `jplain`) ve `\bibliography{references}` komutlarını kullanır. Biber için başlangıç bölümüne `\usepackage[backend=biber]{biblatex}` ve `\addbibresource{references.bib}`, metne ise `\printbibliography` ekleyin. İki yöntem de `\cite{sample}` ve ilgili kaydı içeren bir `.bib` dosyası gerektirir. Tablodaki birleşimler, işleyici imajının CI sürecinde atıfların ve kaynakçanın doğru oluşturulduğu denetlenen temsilî örneklerdir.

## Kayıtlı projeler ve revizyonlar {#保存projectと改訂}

Yeniden dönüştürmeden önce kayıtlı sürümün menüsünde yazı tipi dosya adlarını, sürümlerini ve kimliklerini kontrol edin. Dönüştürme geçmişinde veya yazı tipi denetiminde ek yazı tiplerini genişletin. Aynı kayda erişilebiliyorsa aile ve stil de görünür. Doğrulanamayan sürümler güncel sürümlerle değiştirilmez.

Web uygulamasında (`/app/`) dönüştürülen belgeler projelere kaydedilir.

- **Otomatik revizyon kaydı.** İçerik, ana belge, motor ve çıktı biçimlerinden oluşan her yeni bileşim proje revizyonu olarak kaydedilir. Öncekiler geçmişte kalır. Yazı tipi seçimini veya yazım profilini değiştirmek de yeni bir revizyon oluşturur.
- **Önceki bir revizyonu dönüştürme.** Kayıtlı belge ve motoru kullanmak için **Yeniden dönüştür** düğmesine basın. Bu sırada çıktı biçimini değiştirirseniz sonuç aynı revizyonun dönüştürme geçmişine eklenir.
- **Paylaşım ve silme.** Web uygulaması, CLI, HTTP API ve MCP kullanıcının projelerini ve revizyonlarını paylaşır. Proje silindiğinde kaydı gizlenir. Mevcut girdiler ve çıktılar saklama sürelerine göre temizlenir. Hemen ve tamamen silinmeleri gerekiyorsa yöneticiye başvurun. Etkin revizyonların başvurduğu girdiler kullanıcı kotasına dahildir. [Paylaşım ve saklama](/tr/docs/reference/#保存プロジェクトの共有-保持) bölümüne bakın. Silme işleminden sonra sürümlerin kaynak ZIP dosyalarını indiremezsiniz. Gerekenleri önce kaydedin.

Revizyon menüsünde (…) dönüşümleri görün ve son sürümü seçin. Projeyi silmek taslağı da siler. En yeni revizyonun ZIP dosyası kaydedilmemiş değişiklikleri içermez.

**[Depolama ve revizyon temizliği](/app/storage/)**

Gerekirse bir proje seçip eski revizyonları silin. Revizyonlar hemen ve kalıcı olarak silinir. Süre ve yedek koruması bitince alan açılır.

### Çıktı saklama ayarlarını değiştir {#project-output-retention}

**Korunmayan sonuçları sil** — 15 dakika içinde onaylayın. Yalnızca bu sayfada silinmek üzere işaretlenen sonuçlara erişim hemen sona erer. Daha sonra temizlik sırasında yer açılabilir. Her sayfada değişiklikleri ne zamana kadar uygulayabileceğiniz gösterilir. Her sonucun saklama süresinin bitiş tarihi ayrıca gösterilir.

**Silmeden sonraki sayfaya geç** ile bu sayfadaki sonuçları değiştirmeden ilerleyebilirsiniz. Silme düğmesi yalnızca bu sayfadan silinecek sonuç sayısını gösterir. Onaydan sonra silinen sonuç sayısını kontrol edin. Başka bir sayfa varsa **Kalan adayları incele** seçeneğini kullanın.

`{"change":"cleanup"}` → `plan.cleanup` → `planHash`: `nextCursor` → `cursor`

`hours` yeni işlerin süresini ayarlar. `inherit` geçerli varsayılana döner. `target` ile tek bir işi değiştirmeden önce `plan.job` değerini kontrol edin. Süreyi kısaltmak işi hemen sona erdirebilir.

```json
{"change":"hours","hours":48,"target":{"revisionId":"…","jobId":"…"}}
```

Mod yeni işler için geçerlidir. Saklanan sonuçlar serbest bırakılana kadar kalır. Son sürüm her modda korunur. Hata veya kısmi başarı son başarılı sonucun yerini almaz. Yalnızca korunan çıktılar yedeklenir. Günlük ve önizleme süreleri ayrıdır.

- `timed` — Süreli
- `final` — Yalnızca son sürüm (varsayılan)
- `latest` — Aynı ilke kapsamında başarıyla tamamlanan işlerden en son kabul edileni saklanır. Önce kabul edilen iş daha sonra bitse bile ilk süresi geçerlidir. `immediate=true` — Daha yeni bir iş başarılı olunca önceki sonuç silme kuyruğuna alınır. Son sürümler ve PDF inceleme kaydı olan işler hariçtir.
- `all` — Tüm başarılı işler
- `individual` — `pin` öncesinde `individual` modunu etkinleştirin. `release` her modda çalışır.

Yönetici yeni uzun süreli saklama işlemlerini engellerse geçerli mod görünür kalır. `timed` veya `final` moduna geçebilir ve mevcut saklama kararlarını kaldırabilirsiniz.

Sunucu veya kullanıcı ayarları süresiz saklamayı engelliyorsa varsayılan seçenek ne olursa olsun yeni projelerin sonuçları süreli saklanır. Süresiz saklanan sonuçlar korunur.

Önce etkisini inceleyip açıklayın. Onaydan sonra `planHash` ile tekrarlayın. Koruma kalkınca süre hemen dolabilir. `release-all` tüm ek korumaları kaldırır. Son sürüm korunur.

`{"change":"release-all"}` — Projeyi silmeden önce `plan.releaseAll` içinde tüm sayfaların toplamlarını kontrol edin. İş sayısı (`count`), bayt sayısı (`bytes`) ve süresi hemen dolacak iş sayısı (`expireNow`) gösterilir. Mod değişmez. Liste değişirse yeniden önizleyin.

`GET` / `PATCH` — `/api/v1/projects/{projectId}/output-retention`, `/app/api/v1/projects/{id}/output-retention`.

```json
{"change":"pin","target":{"revisionId":"…","jobId":"…"}}
```

### Projenin son sürümü {#project-final-version}

Proje sahibi, belirli bir kayıtlı revizyona ait tamamlanmış bir işi son sürüm olarak işaretleyebilir. Yayımlanmış PDF’nin süresi dolmamış olmalıdır. İş seçili kaldığı sürece PDF ve yayımlanmış SVG çıktıları süresiz saklanır. Son sürümü değiştirdiğinizde ayrı korumalar devam eder. İşi veya projeyi silmeden ya da SVG’yi yeniden denemeden önce iki korumayı da kaldırın.

Web uygulamasının proje sayfasında, dönüştürme geçmişinde **Son sürüm yap** seçeneğini kullanın veya seçimi kaldırmak için **Son sürümü kaldır** seçeneğini kullanın. Başka bir koruma yoksa ilk saklama süresi yeniden geçerli olur. Süresi dolmuş dosyalar hemen silinebilir. MCP’de seçimi `get_project_final_version` ile okuyun ve `update_project_final_version` ile değiştirin. Doğrudan Remote MCP ve herkese açık MCP üzerinden yapılan değişiklikler `mcp:delete` gerektirir. Yapay zekâ istemcisi, seçimi değiştirmeden veya kaldırmadan önce etkisini açıklamalı ve onayınızı almalıdır.

Güncel `selectionRevision` değerini [`projects final`](/tr/docs/cli/#project-final-version) ile okuyun. Seçimi değiştirmek için bu değeri `projects mark-final` komutuna, kaldırmak için [`projects unmark-final`](/tr/docs/cli/#project-final-version) komutuna verin. İşaretleme sırasında belirteci yalnızca seçim daha önce hiç değişmemişse atlayabilirsiniz.

Proje sahibi `GET` ve `PATCH` isteklerini API anahtarıyla `/api/v1/projects/{projectId}/final-version` adresine veya tarayıcı oturumuyla `/app/api/v1/projects/{id}/final-version` adresine gönderebilir. API anahtarı, okumak için `render:project:state:read`, değişiklik yapmak için `render:project:state:write` yetkisine sahip olmalıdır. Tarayıcı oturumuyla PATCH gönderildiğinde web uygulaması `Origin` başlığında kendi kökenini ve `X-CSRF-Token` başlığında CSRF belirtecini bekler. PATCH isteğinde okuduğunuz değeri `expectedSelectionRevision` olarak (seçim hiç değişmediyse `null`) ve `revisionId` ile `jobId` alanlarını içeren `target` değerini gönderin. Seçimi kaldırmak için `target: null` kullanın. `409 FINAL_VERSION_CHANGED` sonrasında seçimi yeniden okuyun.

### Paylaşılan projelerde işlere erişim {#共有-project-の-job-アクセス}

Bu tablo, kayıtlı bir revizyona bağlı normal işler için geçerlidir. Proje sahibi, dört erişim yolunun herhangi biriyle oluşturulan işleri geçmişte görebilir. MCP ve HTTP geçmişindeki `detailAccess: "different_connection"`, ilgili işin ayrıntılarının mevcut bağlantı üzerinden açılamadığını gösterir. Başka kullanıcıların işlerine ve projelerine erişilemez. `available` olarak işaretlenen bir kayıt için de işlemin gerektirdiği izin ve işin o işleme uygun bir durumda olması gerekir.

| Erişim yolu | Revizyon geçmişi          | İş durumu                                                                             | Çıktı dosyaları            | Mevcut işlerde yapılabilen işlemler                                                                                                                                                   |
| ----------- | ------------------------- | ------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web         | Oturum açmış proje sahibi | Kullanıcının kendi işleri                                                             | Kullanıcının kendi işleri  | Kullanıcı kendi işlerini iptal edebilir veya silebilir. Yeniden denemek için işi yeniden işlemek için etkin kimlik bilgisi ve uygun durumlarda Remote MCP’nin dahili kimliği gerekir. |
| Remote MCP  | `mcp:read`                | `mcp:read` ve kullanıcıya ayrılmış Remote MCP hizmet hesabı                           | İş durumuyla aynı koşullar | Aynı hizmet hesabı ve iptal için `mcp:cancel`, silme için `mcp:delete`, yeniden deneme için `mcp:render` gerekir.                                                                     |
| Local MCP   | `render:read:own`         | İşin ilk anahtarıyla aynı yenileme zincirindeki bir anahtarla yenilenmiş iş belirteci | İş durumuyla aynı koşullar | Aynı anahtar yenileme zinciri gerekir. İptal ve silme için yenilenmiş iş belirteci, yeniden deneme için `render:create` gerekir.                                                      |
| HTTP API    | `render:read:own`         | İlgili işe ait geçerli iş belirteci                                                   | İş durumuyla aynı koşullar | İptal ve silme için geçerli iş belirteci gerekir. Yeniden deneme için `render:create` ve işin ilk anahtarıyla aynı yenileme zincirinde yer alan bir anahtar gerekir.                  |

Yenilenen biletle iptal veya silme için anahtarda `render:create` izni de gerekir.

HTTP üzerinden iş belirtecini yenilemek için `render:read:own` ve işin ilk anahtarıyla aynı yenileme zincirinde yer alan bir anahtar gerekir. İş oluşturulurken `render:create` ile belirteç verilebilir. Anahtar yenilemeleri izlenmeye başladıktan sonra bir API anahtarı olağan şekilde yenilendiğinde, etkin yeni anahtar kendi izinleri dahilinde erişimi devralır. Eski anahtar ve onunla alınan belirteçler artık çalışmaz. Aynı hizmet hesabı için birbirinden bağımsız verilen anahtarlar, okuma izniyle ortak geçmişi görebilir ve oluşturma izniyle paylaşılan revizyonlardan yeni işler oluşturabilir. Mevcut işler üzerindeki işlemler ilk anahtarın yenileme zinciriyle sınırlı kalır. Bir anahtarın tek başına iptal edilmesi erişimi devretmez. İzleme başlamadan önce yapılan anahtar yenilemeleri de erişimi devretmez.

İş durumu ve çıktı dosyalarının saklama süresi geçerliliğini korur. Taslak önizlemeleri için ayrı okuma kuralları geçerlidir.

### Tarayıcıda düzenleme {#ブラウザーで編集する}

Kayıtlı bir proje açıp **TeX düzenle** seçeneğini kullanın. Değişiklikler taslağa kaydedilir. Yazmaya ara verdiğinizde derleme başlar ve başarılı olursa PDF güncellenir. Önizleme başarısız olursa son kullanılabilir PDF’yi ve karşılık geldiği taslak sürümünü görebilirsiniz.

Yeni projeler boş bir `main.tex` ile açılır. Ana belge boşken bir şablondan başlayabilirsiniz. Kayıtlı sürümden devam etmek için **Bu revizyondan düzenle** seçeneğini kullanın. Bir taslak varsa değiştirmeden önce onaylayın.

Yalnızca istediğiniz zaman derlemek için **Otomatik derleme** seçeneğini kapatıp **Derle** düğmesine basın. Taslağı ve ayarlarını korumak için **⋯** → **Revizyonu kaydet** → **Kaydedilen sürümün çıktıları** seçip **Revizyonu kaydet** düğmesine basın. SVG gerekiyorsa kayıtlı revizyonu açıp **Yeniden dönüştür** düğmesini kullanın.
Düzenleyici, çalışırken derleme durumunu ve önizlemeyi gösterir.

## Yüklemeye dahil edilmeyen dosyalar {#送信から除外されるもの}

- **Otomatik dışlamalar.** CLI, `.git`, `node_modules`, `.n624-latex.json` ve `.render` ile `.aux` gibi yardımcı LaTeX dosyalarını atlar. Sembolik bağlantıları reddeder.
- **Desteklenmeyen dosyalar.** Yüklenecek klasör desteklenmeyen uzantılar içerirse CLI yolu gösterip durur. `README.md` gibi bir dosyayı projede tutup yüklememek için kökteki `.latexrenderignore` dosyasına `README.md` içeren bir satır ekleyin. Sunucu ZIP içindeki uzantıları aynı kurallarla denetler.
- **Kabul edilen uzantılar** (büyük/küçük harf ayrımı yoktur)
  `.tex`, `.sty`, `.cls`, `.bib`, `.bst`, `.csv`, `.dat`, `.txt`, `.png`, `.jpg`, `.jpeg`, `.pdf`
  `.bst` dosyaları BibTeX kaynakça stilleridir ve alt klasörlerde bulunabilir. Özel bir stil listede olmayan bir uzantı kullanıyorsa değiştirmeden önce yöneticiye danışın.

## Sınırlar {#制限}

- **Dosya sayısı.** En fazla 500.
- Dosya adı dahil en fazla 10 yol bileşeni kullanın. Her ad en fazla 200 karakter ve 255 UTF-8 baytı olabilir. Yalnızca harf büyüklüğü veya Unicode normalleştirmesi farklı olan yolları yeniden adlandırın.
- **Varsayılan boyutlar.** ZIP için 20 MiB, açıldıktan sonra toplam 100 MiB, dosya başına 20 MiB.
- **Giriş noktası.** Kaynaklardaki bir `.tex` dosyasının göreli yolu. Varsayılan olarak kökteki `main.tex` kullanılır.
- **Güvenlik.** TeX’ten kabuk erişimi (`\write18` dahil), dış komut çalıştırma ve dış ağ bağlantıları devre dışıdır. Harici program çalıştıran paket işlevleri kullanılamaz.
- **Kaynaklar.** Süre sınırlarını, kullanıcı başına depolama alanını ve çıktı saklama süresini yönetici belirler.
