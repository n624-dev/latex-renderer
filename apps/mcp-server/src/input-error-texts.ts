import type { DisplayLocale } from "@latex-renderer/shared/locale";

/**
 * The sentences of input errors, included in the bundled clients. They cannot
 * read the diagnostic catalogs of the server at run time. A test compares both.
 */
export const inputErrorTexts: Readonly<
  Record<Exclude<DisplayLocale, "en">, Readonly<Record<string, string>>>
> = {
  cs: {
    "PDF output is required": "Do outputs zahrňte pdf.",
    "Render outputs must be unique": "V outputs neopakujte hodnoty.",
    "Remove the unknown field {field}.": "Odeberte neznámé pole {field}.",
    "Missing {field}. Expected {expected}.":
      "Chybí {field}. Zadejte {expected}.",
    "Invalid {field}. Expected {expected}.":
      "Neplatné pole {field}. Zadejte {expected}.",
    "Check the arguments against the tool schema.":
      "Porovnejte argumenty se schématem nástroje.",
    "More details omitted.": "Další podrobnosti byly vynechány.",
    "Choose exactly one option.": "Vyberte právě jednu možnost.",
    "Remove this character.": "Odeberte tento znak.",
    "Use distinct values.": "Použijte různé hodnoty.",
    "Keep the crop inside the displayed page.":
      "Ořez musí být uvnitř zobrazené stránky.",
  },
  da: {
    "PDF output is required": "Medtag pdf i outputs.",
    "Render outputs must be unique": "Angiv kun hver værdi én gang i outputs.",
    "Remove the unknown field {field}.": "Fjern det ukendte felt {field}.",
    "Missing {field}. Expected {expected}.":
      "{field} mangler. Angiv {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} er ugyldigt. Angiv {expected}.",
    "Check the arguments against the tool schema.":
      "Kontrollér argumenterne i værktøjets skema.",
    "More details omitted.": "Flere oplysninger er udeladt.",
    "Choose exactly one option.": "Vælg præcis én mulighed.",
    "Remove this character.": "Fjern dette tegn.",
    "Use distinct values.": "Brug forskellige værdier.",
    "Keep the crop inside the displayed page.":
      "Hold udsnittet inden for den viste side.",
  },
  de: {
    "PDF output is required": "Nehmen Sie pdf in outputs auf.",
    "Render outputs must be unique":
      "Geben Sie jeden Wert in outputs nur einmal an.",
    "Remove the unknown field {field}.":
      "Entfernen Sie das unbekannte Feld {field}.",
    "Missing {field}. Expected {expected}.":
      "{field} fehlt. Erwartet wird {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} ist ungültig. Erwartet wird {expected}.",
    "Check the arguments against the tool schema.":
      "Prüfen Sie die Argumente anhand des Werkzeugschemas.",
    "More details omitted.": "Weitere Details ausgelassen.",
    "Choose exactly one option.": "Wählen Sie genau eine Option.",
    "Remove this character.": "Entfernen Sie dieses Zeichen.",
    "Use distinct values.": "Verwenden Sie unterschiedliche Werte.",
    "Keep the crop inside the displayed page.":
      "Der Ausschnitt muss innerhalb der angezeigten Seite liegen.",
  },
  es: {
    "PDF output is required": "Incluya pdf en outputs.",
    "Render outputs must be unique": "No repita valores en outputs.",
    "Remove the unknown field {field}.":
      "Elimine el campo desconocido {field}.",
    "Missing {field}. Expected {expected}.":
      "Falta {field}. Se espera {expected}.",
    "Invalid {field}. Expected {expected}.":
      "El campo {field} no es válido. Se espera {expected}.",
    "Check the arguments against the tool schema.":
      "Revise los argumentos según el esquema de la herramienta.",
    "More details omitted.": "Se omiten más detalles.",
    "Choose exactly one option.": "Elija solo una opción.",
    "Remove this character.": "Elimine este carácter.",
    "Use distinct values.": "Use valores distintos.",
    "Keep the crop inside the displayed page.":
      "Recorte dentro de la página mostrada.",
  },
  fi: {
    "PDF output is required": "Lisää pdf kohtaan outputs.",
    "Render outputs must be unique":
      "Anna kukin arvo vain kerran kohdassa outputs.",
    "Remove the unknown field {field}.": "Poista tuntematon kenttä {field}.",
    "Missing {field}. Expected {expected}.":
      "{field} puuttuu. Anna {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} on virheellinen. Anna {expected}.",
    "Check the arguments against the tool schema.":
      "Tarkista argumentit työkalun skeemasta.",
    "More details omitted.": "Loput tiedot on jätetty pois.",
    "Choose exactly one option.": "Valitse täsmälleen yksi vaihtoehto.",
    "Remove this character.": "Poista tämä merkki.",
    "Use distinct values.": "Käytä eri arvoja.",
    "Keep the crop inside the displayed page.":
      "Rajauksen pitää mahtua näytetylle sivulle.",
  },
  fr: {
    "PDF output is required": "Incluez pdf dans outputs.",
    "Render outputs must be unique": "Ne répétez pas de valeur dans outputs.",
    "Remove the unknown field {field}.": "Supprimez le champ inconnu {field}.",
    "Missing {field}. Expected {expected}.":
      "Il manque {field}. Valeur attendue : {expected}.",
    "Invalid {field}. Expected {expected}.":
      "Le champ {field} est invalide. Valeur attendue : {expected}.",
    "Check the arguments against the tool schema.":
      "Vérifiez les arguments dans le schéma de l’outil.",
    "More details omitted.": "La suite des détails est omise.",
    "Choose exactly one option.": "Choisissez une seule option.",
    "Remove this character.": "Supprimez ce caractère.",
    "Use distinct values.": "Utilisez des valeurs distinctes.",
    "Keep the crop inside the displayed page.":
      "Limitez le recadrage à la page affichée.",
  },
  it: {
    "PDF output is required": "Includi pdf in outputs.",
    "Render outputs must be unique": "Non ripetere i valori in outputs.",
    "Remove the unknown field {field}.":
      "Rimuovi il campo sconosciuto {field}.",
    "Missing {field}. Expected {expected}.":
      "Manca {field}. Valore previsto: {expected}.",
    "Invalid {field}. Expected {expected}.":
      "Campo non valido: {field}. Valore previsto: {expected}.",
    "Check the arguments against the tool schema.":
      "Controlla gli argomenti nello schema dello strumento.",
    "More details omitted.": "Altri dettagli omessi.",
    "Choose exactly one option.": "Scegli una sola opzione.",
    "Remove this character.": "Rimuovi questo carattere.",
    "Use distinct values.": "Usa valori distinti.",
    "Keep the crop inside the displayed page.":
      "Mantieni il ritaglio nella pagina visualizzata.",
  },
  ja: {
    "PDF output is required": "outputs に pdf を含めてください。",
    "Render outputs must be unique":
      "outputs に同じ値を2回指定しないでください。",
    "Remove the unknown field {field}.":
      "不明な項目 {field} を削除してください。",
    "Missing {field}. Expected {expected}.":
      "{field} がありません。{expected} を指定してください。",
    "Invalid {field}. Expected {expected}.":
      "{field} が正しくありません。{expected} を指定してください。",
    "Check the arguments against the tool schema.":
      "ツールの定義に合わせて引数を確認してください。",
    "More details omitted.": "残りの詳細は省略しました。",
    "Choose exactly one option.": "どれか1つだけを指定してください。",
    "Remove this character.": "この文字を削除してください。",
    "Use distinct values.": "重複しない値を指定してください。",
    "Keep the crop inside the displayed page.":
      "表示中のページ内で範囲を指定してください。",
  },
  ko: {
    "PDF output is required": "outputs에 pdf를 포함하세요.",
    "Render outputs must be unique":
      "outputs에 같은 값을 두 번 지정하지 마세요.",
    "Remove the unknown field {field}.":
      "알 수 없는 필드 {field}을(를) 삭제하세요.",
    "Missing {field}. Expected {expected}.":
      "{field}이(가) 없습니다. {expected}을(를) 지정하세요.",
    "Invalid {field}. Expected {expected}.":
      "{field}이(가) 잘못되었습니다. {expected}을(를) 지정하세요.",
    "Check the arguments against the tool schema.":
      "도구 스키마에 맞게 인수를 확인하세요.",
    "More details omitted.": "나머지 내용은 생략했습니다.",
    "Choose exactly one option.": "하나만 선택하세요.",
    "Remove this character.": "이 문자를 삭제하세요.",
    "Use distinct values.": "서로 다른 값을 사용하세요.",
    "Keep the crop inside the displayed page.":
      "표시된 페이지 안에서 자르세요.",
  },
  nl: {
    "PDF output is required": "Neem pdf op in outputs.",
    "Render outputs must be unique":
      "Gebruik elke waarde maar één keer in outputs.",
    "Remove the unknown field {field}.":
      "Verwijder het onbekende veld {field}.",
    "Missing {field}. Expected {expected}.":
      "{field} ontbreekt. Verwacht: {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} is ongeldig. Verwacht: {expected}.",
    "Check the arguments against the tool schema.":
      "Controleer de argumenten aan de hand van het toolschema.",
    "More details omitted.": "Overige details weggelaten.",
    "Choose exactly one option.": "Kies precies één optie.",
    "Remove this character.": "Verwijder dit teken.",
    "Use distinct values.": "Gebruik verschillende waarden.",
    "Keep the crop inside the displayed page.":
      "Houd de uitsnede binnen de weergegeven pagina.",
  },
  no: {
    "PDF output is required": "Ta med pdf i outputs.",
    "Render outputs must be unique": "Oppgi hver verdi bare én gang i outputs.",
    "Remove the unknown field {field}.": "Fjern det ukjente feltet {field}.",
    "Missing {field}. Expected {expected}.":
      "{field} mangler. Angi {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} er ugyldig. Angi {expected}.",
    "Check the arguments against the tool schema.":
      "Kontroller argumentene mot verktøyets skjema.",
    "More details omitted.": "Flere detaljer er utelatt.",
    "Choose exactly one option.": "Velg nøyaktig ett alternativ.",
    "Remove this character.": "Fjern dette tegnet.",
    "Use distinct values.": "Bruk ulike verdier.",
    "Keep the crop inside the displayed page.":
      "Hold utsnittet innenfor den viste siden.",
  },
  pl: {
    "PDF output is required": "Dodaj pdf do outputs.",
    "Render outputs must be unique": "Nie powtarzaj wartości w outputs.",
    "Remove the unknown field {field}.": "Usuń nieznane pole {field}.",
    "Missing {field}. Expected {expected}.":
      "Brakuje pola {field}. Oczekiwano {expected}.",
    "Invalid {field}. Expected {expected}.":
      "Nieprawidłowe pole {field}. Oczekiwano {expected}.",
    "Check the arguments against the tool schema.":
      "Porównaj argumenty ze schematem narzędzia.",
    "More details omitted.": "Pominięto pozostałe szczegóły.",
    "Choose exactly one option.": "Wybierz dokładnie jedną opcję.",
    "Remove this character.": "Usuń ten znak.",
    "Use distinct values.": "Użyj różnych wartości.",
    "Keep the crop inside the displayed page.":
      "Obszar przycięcia musi mieścić się na wyświetlonej stronie.",
  },
  pt: {
    "PDF output is required": "Inclua pdf em outputs.",
    "Render outputs must be unique": "Não repita valores em outputs.",
    "Remove the unknown field {field}.": "Remova o campo desconhecido {field}.",
    "Missing {field}. Expected {expected}.":
      "Falta {field}. Esperado: {expected}.",
    "Invalid {field}. Expected {expected}.":
      "Campo inválido: {field}. Esperado: {expected}.",
    "Check the arguments against the tool schema.":
      "Confira os argumentos no esquema da ferramenta.",
    "More details omitted.": "Outros detalhes foram omitidos.",
    "Choose exactly one option.": "Escolha apenas uma opção.",
    "Remove this character.": "Remova este caractere.",
    "Use distinct values.": "Use valores distintos.",
    "Keep the crop inside the displayed page.":
      "Mantenha o recorte dentro da página exibida.",
  },
  ru: {
    "PDF output is required": "Добавьте pdf в outputs.",
    "Render outputs must be unique": "Не повторяйте значения в outputs.",
    "Remove the unknown field {field}.": "Удалите неизвестное поле {field}.",
    "Missing {field}. Expected {expected}.":
      "Нет поля {field}. Укажите {expected}.",
    "Invalid {field}. Expected {expected}.":
      "Неверное поле {field}. Укажите {expected}.",
    "Check the arguments against the tool schema.":
      "Сверьте аргументы со схемой инструмента.",
    "More details omitted.": "Остальные сведения опущены.",
    "Choose exactly one option.": "Выберите один вариант.",
    "Remove this character.": "Уберите этот символ.",
    "Use distinct values.": "Укажите разные значения.",
    "Keep the crop inside the displayed page.":
      "Область обрезки должна быть внутри показанной страницы.",
  },
  sv: {
    "PDF output is required": "Ta med pdf i outputs.",
    "Render outputs must be unique": "Ange varje värde bara en gång i outputs.",
    "Remove the unknown field {field}.": "Ta bort det okända fältet {field}.",
    "Missing {field}. Expected {expected}.": "{field} saknas. Ange {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} är ogiltigt. Ange {expected}.",
    "Check the arguments against the tool schema.":
      "Kontrollera argumenten mot verktygets schema.",
    "More details omitted.": "Fler uppgifter har utelämnats.",
    "Choose exactly one option.": "Välj exakt ett alternativ.",
    "Remove this character.": "Ta bort detta tecken.",
    "Use distinct values.": "Använd olika värden.",
    "Keep the crop inside the displayed page.":
      "Håll utsnittet inom den visade sidan.",
  },
  tr: {
    "PDF output is required": "outputs listesine pdf ekleyin.",
    "Render outputs must be unique":
      "outputs içinde aynı değeri tekrarlamayın.",
    "Remove the unknown field {field}.": "Bilinmeyen {field} alanını kaldırın.",
    "Missing {field}. Expected {expected}.":
      "{field} eksik. Beklenen değer: {expected}.",
    "Invalid {field}. Expected {expected}.":
      "{field} geçersiz. Beklenen değer: {expected}.",
    "Check the arguments against the tool schema.":
      "Bağımsız değişkenleri araç şemasına göre kontrol edin.",
    "More details omitted.": "Diğer ayrıntılar atlandı.",
    "Choose exactly one option.": "Yalnızca bir seçenek belirleyin.",
    "Remove this character.": "Bu karakteri kaldırın.",
    "Use distinct values.": "Farklı değerler kullanın.",
    "Keep the crop inside the displayed page.":
      "Kırpmayı gösterilen sayfanın içinde tutun.",
  },
  "zh-CN": {
    "PDF output is required": "请在 outputs 中包含 pdf。",
    "Render outputs must be unique": "请勿在 outputs 中重复指定相同的值。",
    "Remove the unknown field {field}.": "请删除未知字段 {field}。",
    "Missing {field}. Expected {expected}.":
      "缺少 {field}。请指定 {expected}。",
    "Invalid {field}. Expected {expected}.":
      "{field} 无效。请指定 {expected}。",
    "Check the arguments against the tool schema.": "请根据工具定义检查参数。",
    "More details omitted.": "其余详情已省略。",
    "Choose exactly one option.": "请只选择一项。",
    "Remove this character.": "请删除此字符。",
    "Use distinct values.": "请使用不同的值。",
    "Keep the crop inside the displayed page.": "裁剪范围必须在显示页面内。",
  },
};
