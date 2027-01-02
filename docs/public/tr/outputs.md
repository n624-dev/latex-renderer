---
slug: outputs
category: Web ve CLI
title: PDF, PNG ve SVG alma
description: PDF’yi kaydedin, sayfa görüntülerini indirin ve denklemlerle TikZ çizimlerini SVG olarak dışa aktarın veya yeniden çıkarın.
navOrder: 55
updated: "2027-01-02"
since: "v1.5.0"
revision: "1f63c4552982"
translatedFrom: "f1ff3601a6e2"
---

## PDF açma ve kaydetme {#pdf-を開く-保存する}

- **Web uygulaması.** [Geçmiş](/app/history/) bölümünde belgeyi seçin ve sonuç sayfasındaki dosya listesinde `result.pdf` dosyasını açın. PDF ve SVG istediyseniz PDF hazır olduğunda hemen indirebilirsiniz.
- **CLI.** Görüntülenen `<jobId>` ile sonucu indirin. SVG’leri beklemeden PDF’yi indirmek için `--pdf-only` ekleyin. Başka bir belgenin dosyalarını korumak istiyorsanız `--output` için farklı bir klasör seçin.

```sh
n624-latex jobs download <jobId> --pdf-only --output .render
```

## Sayfa görüntülerini alma {#ページ画像を取得する}

Düzenleyici PDF’yi gösteremezse yalnızca açık sayfanın PNG görüntüsünü ister.

Sayfaların tamamını görüntü olarak almak için PNG önizlemelerini kullanın. Başlangıçta yalnızca 1. sayfa oluşturulur. Diğerleri istek üzerine hazırlanır. Sayfa hazırlanıyorsa bekleyin veya aynı sayfayı tekrar açın. Bu sırada tamamlanmış PDF’yi indirebilirsiniz.

- **Web uygulaması.** Sonuçlarda görüntülemek istediğiniz sayfanın önizlemesini seçin.
- **CLI.** Şu komut 2. ve 5. sayfaların PNG görüntülerini indirir. Dosyalar `.render/previews/page-2.png` gibi adlarla kaydedilir.

```sh
n624-latex jobs download <jobId> --preview-page 2 5 --output .render
```

PNG dosyaları varsayılan olarak 150 DPI’dır. Başka bir boyut için yalnızca bir değer belirtin: çözünürlük (DPI), uzun kenar, genişlik veya yükseklik.

- **Web uygulaması.** Sonuç sayfasında **Başka boyutta PNG olarak kaydet** bölümünü açın, değeri girin ve **PNG’yi kaydet** düğmesini seçin.
- **CLI.** `--preview-page` ile birlikte `--dpi` veya `--long-edge-px`, `--width-px`, `--height-px` seçeneklerinden birini kullanın. Örnekte dosyalar `.render/previews/dpi-300/page-2.png` gibi adlarla kaydedilir.
- **HTTP API ve MCP.** Sayfa önizlemesi isterken `dpi`, `longEdgePx`, `widthPx`, `heightPx` parametrelerinden birini belirtin.

```sh
n624-latex jobs download <jobId> --preview-page 2 --dpi 300 --output .render
```

Web uygulaması ve yönetim paneli PNG’nin tahmini genişliğini ve yüksekliğini gösterir. Bilinen bir sınır aşılırsa kaydetme düğmesi devre dışı kalır. Değeri gösterilen üst sınıra veya altına indirin. Sayfa ölçüleri yoksa boyutlar hesaplanamasa da kaydetmeyi deneyebilirsiniz.

Yönetici çözünürlük, kenar uzunluğu ve piksel sayısı sınırlarını düşürebilir. Ayrıca sayfa başına ve iş başına kaydedilebilecek boyut sayısını azaltabilir. PNG dosyası başına 10 MiB sınırı sabittir. Güncel sınırlar için API veya CLI iş ayrıntılarındaki `previewLimits` alanına veya MCP’de `capabilities.connection.previewLimits` alanına bakın.

Varsayılan sınırlar 1.200 DPI, kenar başına 8.192 px ve görüntü başına 16 milyon pikseldir. Piksel sınırı A4 için yaklaşık 400 DPI’a karşılık gelir. Daha büyük istekler hata döndürür, hiçbir zaman daha küçük bir görüntü döndürmez. PDF yeniden derlenmez. Sayfa başına 8, iş başına toplam 200 özel boyut seçebilirsiniz. Başarısız istekler bir saat boyunca sayılır. `PREVIEW_VARIANT_LIMIT` için mevcut bir boyutu seçin.

## Denklemleri ve TikZ’yi SVG olarak kaydetme {#数式と-tikz-を-svg-で保存する}

En dıştaki matematik ifadelerini ve üst düzey TikZ çizimlerini bağımsız vektör görüntüleri olarak çıkarabilirsiniz. Çıkarılacak formül veya diyagram yoksa dönüştürme başarıyla tamamlanır ve SVG çıktısında yalnızca `manifest.json` bulunur.

- **Web uygulaması.** Dönüştürmeden önce **Hedef ve çıktı seçenekleri** bölümünü açıp **Denklemleri ve TikZ'yi SVG olarak da dışa aktar** seçeneğini işaretleyin. Çıkarma tamamlanınca SVG dosyalarını sonuç sayfasından indirin.
- **CLI.** Belgeyi `--svg` ile dönüştürün. SVG dosyaları `.render/svg/objects/` içine kaydedilir. Özgün `.tex` dosyasındaki satırların PDF koordinatlarına karşılıkları `.render/svg/manifest.json` içinde bulunur.

```sh
n624-latex render . --svg
```

## PDF hazır olduğu hâlde SVG çıkarma başarısızsa {#pdf-はあるが-svg-が失敗した場合}

**Kısmi başarı**, PDF’nin hazır olduğunu ve yalnızca SVG çıkarmanın başarısız olduğunu belirtir. PDF’yi kaydedin ve tekrar derlemeden çıkarmayı yeniden deneyin.

- **Web uygulaması.** Sonuçlarda **Yalnızca SVG'yi yeniden dene** düğmesine basın.
- **CLI.** Şu komutu çalıştırın.

```sh
n624-latex jobs retry-svg <jobId> --output .render
```

**Koşullar ve deneme sınırı**
- Özgün kaynaklar ve nihai PDF mevcut olduğu, sunucunun TeX ortamı değişmediği sürece ilk deneme dahil **en fazla 8 deneme** yapılabilir. Yeni denemeler dosyaların saklanma süresini uzatmaz.
- Sorun sürerse sonuç sayfasındaki veya `.render/svg/errors.json` içindeki tanılamayı inceleyin.
- TeX ortamı değişirse (`SVG_RUNTIME_CHANGED`) web uygulamasında yeni bir işle PDF ve SVG oluşturun. Önceki PDF hâlâ indirilebilir. Bu seçenek yoksa [özgün belgeden veya kayıtlı revizyondan yeni bir dönüştürme başlatın](/tr/docs/web/#以前の文書や結果を開く).

Ayrıca [HTTP API üzerinden indirme ve yeniden deneme](/tr/docs/api/#pdfの先行公開とsvgの再試行) ile [çıktı işleme belirtimine](https://github.com/n624-dev/latex-renderer/blob/main/docs/independent-output-stages.md) bakın.
