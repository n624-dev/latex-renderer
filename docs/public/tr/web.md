---
slug: web
category: Web uygulaması
title: Belgeleri tarayıcıda dönüştürme
description: TeX dosyası veya ZIP arşivinden PDF oluşturun ve önceki dönüşümlerin sonuçlarını görüntüleyin.
navOrder: 12
updated: "2027-01-02"
since: "v1.0.0"
revision: "65f0d50f8ce2"
translatedFrom: "7088d0fc72bc"
---

## Tarayıcıda PDF oluşturma {#ブラウザでpdfへ変換}

**Acil durdurma** — Yeni istekler, görüntüleme ve indirme engellenir. Aktarımlar durur. Çalışan işler kuyruğa döner ve yönetici hizmeti yeniden başlatana kadar bekler. Kısa bir durdurmada bile önizlemeler, PDF kontrolleri ve belge testleri kuyruğa geri döner.

1. [Web uygulamasını](/app/) açın ve yöneticinizin belirttiği yöntemle giriş yapın.
2. Dosyaları seçin veya sayfaya sürükleyin.
   - Tek dosyalı bir belge için `.tex` dosyasını doğrudan seçin.
   - Görsel, kaynakça veya birden çok `.tex` dosyası (örneğin `\input` ile) kullanılıyorsa tüm dosyaları birlikte seçin veya **Proje klasörü** alanından klasörü seçin. Bunları sayfaya sürükleyebilir ya da tek bir `.zip` kullanabilirsiniz. [Desteklenen dosyalar ve ZIP yapısı](/tr/docs/projects/) bölümüne bakın.
   - Yalnızca `.tex` dosyaları seçerseniz her birinin bağımsız bir belge olarak mı yoksa tümünün tek bir belge olarak mı dönüştürüleceğini belirleyin. Aralarında `main.tex` varsa birlikte dönüştürme önceden seçilidir.
   - Klasördeki gizli dosyalar ve desteklenmeyen dosya türleri gönderilmez. Sayfa bunları dönüştürmeden önce listeler.
3. En üst düzeydeki `main.tex` ana belgedir (giriş noktası). Bu dosya yoksa ve birden çok `.tex` dosyası varsa ana belgeyi seçin.
   - Yüklemeden önce tarayıcı eksik dosyaları kontrol eder. Eksik dosya varsa ona başvuran dosya ve satır numarası gösterilir. **Dosya ekle** ile dosyayı beklenen yola ekleyebilir veya eklemeden dönüştürebilirsiniz. Makrolarla oluşturulan dosya adları gözden kaçabilir.
4. **PDF’ye dönüştür** düğmesine basın. İşlem bitince sonuç sayfasında PDF ve sayfa önizlemeleri görünür.

Bir klasör veya ZIP seçin ve **Dönüştürmeden yükle** düğmesine basın. Proje ya da iş oluşturmadan geçici bir Source kaydedilir. Geçmişi duruma göre filtreleyebilirsiniz.

Durumu bilinmeyen işler de üç iş sınırına dahildir. Bekleyen belgeler varsa bağlantı geri geldiğinde **Tekrar gönder** seçeneğini kullanın. Tarayıcı kabul edilen işleri izlemeye devam eder.

Telefonda birden çok belgeyi ayrı ayrı dönüştürürken dönüştürmenin başarısız olduğu satırda **Diğer işlemler** menüsünü açın ve **Düzeltilen dosyaları seç** seçeneğine dokunun.

LuaLaTeX dışında bir motor kullanacaksanız **Hedef ve çıktı seçenekleri → Motor** bölümünden seçin. [İşleme ortamında](/app/environment/) kullanılabilen motorları ve PDF ve SVG için doğrulama durumunu görebilirsiniz. pLaTeX ve upLaTeX için sunucuda Japonca koleksiyonu gerekir.

**Yazı tiplerini kontrol et** Yüklenen kaynağı veya kayıtlı bir sürümün menüsünü açın. Denetim seçilen motoru ve yazı tiplerini kullanır. Yazı tiplerini indirmez veya değiştirmez. Değişiklikleri yeni bir sürüm olarak kaydedin. **Örnek metin (isteğe bağlı)** En fazla 32 karakter girin. Emoji gibi bazı karakterler iki karakter sayılır. Kayıt tek başına yüklemeyi, glif biçimlendirmeyi veya PDF’ye gömmeyi doğrulamaz. Günlüğü ve PDF’yi kontrol edin.

**[Yazı tipleri](/app/fonts/)** Depolama kullanımını kontrol edin. Stilleri, eklenme tarihini ve lisansı görmek için adı seçin. Paylaşmadan önce her stilin gömme kısıtlamalarını kontrol edin.

[Yazı tipi yönetiminde](/admin/fonts/) otomatik güncelleme satırını genişleterek eklediğiniz paylaşılan yazı tipinin geçmişini görebilirsiniz. Diğer güncelleme geçmişleriniz listenin altındadır. Normal kullanıcıların sahip olduğu yazı tipleri haftalık olarak güncellenmez.

**Silme ertelendiyse** Sunucu eski sürümü sakladı. Bir sonraki silme denemesinden önce silmenin güvenli olup olmadığını yeniden kontrol edecek.

İzin verilen bir kaynak seçin. Google Fonts ve Fontsource’ta ada göre arayın. Fontsource için bir alt küme seçin. En son sürüm WOFF2 biçiminde kullanılır. GitHub Releases için `owner/repository` girip bir dosya seçin. En son kararlı sürüm önceden seçilidir. Dosya yükleme izni ayrıdır.

Tüm stiller ve bağlantılı aileler birlikte eklenir. Yazı tiplerini dönüştürme seçeneklerinde veya düzenleyicide sürüm kaydederken seçin. LuaLaTeX veya XeLaTeX gerekir. Değişken yazı tipleri için LuaLaTeX gerekir. En fazla 16 grup seçin. Tüm stiller için toplam sınır 64 dosya ve 64 MiB’tır. Sonraki önizlemede kullanmak için sürümü kaydedin. Mevcut işler bu sürümü korur. Devre dışı bırakmak yeni dönüştürmeleri engeller. Bir iş veya kayıtlı sürüm kullanıyorsa silinemez. Projeyi sildiğinizde kayıtlı sürümleri artık yazı tipini silmenizi engellemez.

Yeniden dönüştürmeden önce sonuçta veya geçmiş menüsünde sabitlenen yazı tiplerinin dosya adlarını ve sürümlerini kontrol edin. İlk PDF değişmez. Doğrulanamayan sürümler güncel sürümlerle değiştirilmez. Varsa yazı tipi ailesi ve stili de dönüştürme ayrıntılarında gösterilir. PDF içinde kullanılan yazı tipleri için üretim ayrıntılarına bakın.

Yüklenen yazı tipleri özeldir. Yalnızca yöneticiler kendi yazı tiplerini paylaşabilir. Başkaları TeX ile asıl dosyayı okuyabilir. Yalnızca yeniden dağıtıma izin veriliyorsa paylaşın.

Paylaşmadan önce her dosyanın koşullarını kontrol edin. Ekranda gösterilen yasak işlemi engellemez. Paylaşıma izin verilip verilmediğini yönetici belirlemelidir.

## Belgeyi tarayıcıda düzenleme {#ブラウザーで文書を編集する}

1. [Projeler](/app/projects/) bölümünde bir belge açıp **TeX düzenle** seçeneğini kullanın. Yeni proje boş bir `main.tex` ile başlar. İsterseniz şablon seçebilirsiniz.
2. Değişiklikler taslağa otomatik kaydedilir. Görsel veya kaynakça eklemek için **Dosya iliştir** düğmesini kullanın.
3. Yazmaya ara verdiğinizde PDF’nin güncellenmesi için **Otomatik derleme** seçeneğini açın. Hemen güncellemek için **Derle** düğmesine basın.
4. Kaynakları geçmişte saklamak için **Revizyonu kaydet** düğmesine basın. Kayıtlı bir sürümden devam etmek için **Bu revizyondan düzenle** seçeneğini kullanın. Mevcut bir taslak varsa üzerine yazılmadan önce onay istenir.

Kod panelindeki **⋯** menüsünden dosya ekleyin. Derleme düğmesinin yanındaki **⋯** menüsünden sürüm kaydedebilir ve ayarları açabilirsiniz. PDF görünüm menüsünden yakınlaştırmayı ve PNG biçimini seçebilirsiniz.

Derleme başarısız olursa taslak ve son başarılı PDF korunur. Dosya adı ve satır numarası olan bir hatayı seçerek ilgili satıra gidebilirsiniz. Mobilde **Kod**, **PDF** ve **Hatalar** arasında geçiş yapın. PDF yavaş görüntüleniyorsa **PNG (hafif önizleme)** seçeneğini kullanın.

Geçici önizlemeler yalnızca düzenleyicide görünür. PDF’yi saklamak için **PDF’yi kaydet** düğmesiyle indirin.

Düzenleyici UTF-8 kullanır. Shift_JIS veya EUC-JP dosyalarını metin düzenleyicisinde özgün kodlamasıyla açın, metnin doğru göründüğünü denetleyin ve UTF-8 olarak bir kopya kaydedin. Kopyayı aynı adla ekleyip değiştirmeyi onaylayın.

## Denklemleri ve TikZ çizimlerini SVG olarak alma {#数式や-tikz-を-svg-で取得する}

1. Dönüştürmeden önce **Hedef ve çıktı seçenekleri** bölümünü açın ve **Denklemleri ve TikZ'yi SVG olarak da dışa aktar** seçeneğini işaretleyin.
2. PDF hazır olur olmaz indirilebilir.
3. **Kısmi başarı**, PDF’nin hazır olduğunu ancak SVG çıkarmanın başarısız olduğunu belirtir. Önce PDF’yi kaydedin ve gerekirse **Yalnızca SVG'yi yeniden dene** düğmesine basın.

Başlangıçta yalnızca ilk sayfanın PNG önizlemesi oluşturulur. Diğer sayfalar açtığınızda hazırlanır. Önizlemeler hazırlanırken tamamlanmış PDF’yi indirebilirsiniz. [PDF, PNG ve SVG alma](/tr/docs/outputs/) bölümüne bakın.

## Önceki belgeleri ve sonuçları açma {#以前の文書や結果を開く}

Saatler tarayıcınızın saat dilimine göre gösterilir. Saat farkı değişiyorsa saatin yanındaki ① veya ② işaretini başlığın altındaki değerlerle karşılaştırın.

- **[Geçmiş](/app/history/)** işlem durumunu ve sonuç dosyalarını gösterir. Tarayıcıyı kapattıktan sonra aynı sonuç sayfasına dönebilirsiniz.
- **[Projeler](/app/projects/)** kayıtlı belgeleri ve revizyonları gösterir. Önceki kaynakları dönüştürmek için revizyonu açıp **Yeniden dönüştür** düğmesine basın.
- Hesap menüsünden [Depolama](/app/storage/) bölümünü açın. Varsayılan olarak en büyük sonuçlar önce gösterilir. Silinecek sonuçları seçmeden önce listeyi en yeniden veya en eskiden başlayacak şekilde sıralayabilirsiniz. Önce projesiz girdileri kaydedin.
- Sunucudaki LaTeX paketlerini ve yazı tiplerini **[İşleme ortamı](/app/environment/)** bölümünde arayabilirsiniz. Envanter uyarısı görürseniz sonuçlar doğrulanmamış bir listeden alınmıştır. Paket araması dağıtım adlarını ve yardımcı dosyaları da bulabilir.

Geçmiş otomatik güncellenir. PDF, önizleme ve günlük farklı zamanlarda sona erebilir. Süresi dolan dönüşümler kayıt süresi bitene kadar kalır. Silinenler kaybolur. Hata durumunda özgün mesajı kontrol edin. Kayıtlı sürümlerde dosya ve satır bağlantısı düzenleyiciyi açar.

Geçmişten bir dönüştürme açın. Üretim ayrıntıları aşama sürelerini gösterir ve belgenin bildirdiği dosya ve yazı tiplerini işaretler. JSON tüm kayıtları içerir. Aynı projeden iki PDF’yi karşılaştırın. Üst veriler, çıkarılan metin ve sayfa görüntüleri ayrı ayrı kontrol edilir. Kontrol edilmeyenler eşleşme sayılmaz. Farklı sayfaları iki önizlemede de açabilirsiniz.

PDF yazı tipi adları, gömülme durumu ve alt kümeler, her iş için sabitlenen kayıtlı sürümlerden ayrı karşılaştırılır. Yeni inceleme başlatılmaz. Eksik kayıtlar atlanır.

Proje sahibi dönüştürme ve proje ayrıntılarında saklama nedenini ve süresini görür. Kaydetmeden önce **Değişiklikleri incele** seçeneğini belirleyin. İlgili sonucun geçerli ve yeni bitiş tarihlerini karşılaştırın. Süresi hemen dolacak sonuç varsa sayısı gösterilir.

Yeni dönüştürmeler için projeyi, korumasız tek bir sonuç için o sonucun ayrıntılarını açın. **Saklama süresi (saat)** alanına sınırlar içinde bir tam sayı girin veya **Süreyi devral** seçeneğini seçin. Sonuç, projenin süresini devralır. Depolama sayfasında son sürümler ve ayrıca saklanan sonuçlar silinemez.

Sonucun süresi dolduktan sonra ilk girdi ve iş hâlâ mevcutsa ve dönüştürme yetkiniz devam ediyorsa geçmişten yeniden deneyebilirsiniz.

## Kaynağı indirme {#source-downloads}

**Depolama → Girdi dosyaları** — Dosya yolunun bir kısmı, proje adı veya kimliği ve oluşturma tarihi (cihazın saat dilimi) ile arayın. Filtreleri birleştirebilirsiniz. Projeye bağlı ve ayrı indirilebilen girdiler de aranır.

Her sayfada, dosya listesi olmadığı için ada göre aramada atlanan kaynak sayısı gösterilir.

Kaynağın sahibi olarak oturum açın. Tek seferlik işin sonucundan kaynak ayrıntılarını açın veya kaynak kimliğini biliyorsanız `/app/sources/<sourceId>/` adresine gidin. Kaynak saklandığı ve indirmeye uygun olduğu sürece sayfadan özgün ZIP’i veya tek bir dosyayı indirebilirsiniz.

Kaynak ayrıntılarında bu kaynakla yaptığınız dönüşümler en yeniden en eskiye doğru sıralanır. Kaynağın ve sonuçların saklama süreleri ayrıdır. Tarihe ve motora göre bir dönüşüm seçip açın veya mevcut PDF, SVG ya da kaynak ve sonuçları içeren ZIP dosyasını kaydedin. Eski dönüşümler için sonraki sayfaya geçin.

Tek seferlik işin sonucundaki **Kaynak ve sonuçları ZIP olarak indir** bağlantısı, özgün `source.zip` dosyasını ve kullanılabilir çıktıları tek bir ZIP’te toplar. Kayıtlı bir revizyonun kaynak ZIP’ini proje sayfasından indirebilirsiniz.

Kayıtlı projelerde ZIP, işte kullanılan sürümün `source.zip` dosyasını içerir.

## Herkese açık ve özel bilgiler {#公開される情報}

- **Giriş gerektiren sayfalar.** Belgelerinizi ve dönüştürmelerinizi geçmişte veya sonuçlarda görmek için web uygulamasına (`/app/`) giriş yapın. Yönetim alanını (`/admin/`) yalnızca yöneticiler ve sahipler kullanabilir. [Hesap ve belge güvenliği](/tr/docs/security/) bölümüne bakın.
- **Herkese açık sayfalar.** Giriş yapamıyorsanız [hizmet durumuna](/status/) veya [sorun giderme kılavuzuna](/tr/docs/troubleshooting/) bakın. CLI [İndirmeler](/downloads/) bölümünde, entegrasyon özellikleri ise [Genel API](/tr/docs/api/) sayfasındadır.
