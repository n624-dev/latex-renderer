import { localFontPreparationMessage } from "@latex-renderer/contracts";
import type { DisplayLocale } from "@latex-renderer/shared/locale";

/**
 * Bundled input errors, fallback messages and recovery advice. Clients cannot
 * read the diagnostic catalogs of the server at run time. A test compares both.
 */
export const inputErrorTexts: Readonly<
  Record<Exclude<DisplayLocale, "en">, Readonly<Record<string, string>>>
> = {
  cs: {
    [localFontPreparationMessage]:
      "Chybí oprávnění ({missing}). Požádejte správce o nový klíč API pro vykreslování s oprávněními {required} a nastavte ho v Local MCP.",
    "Accepted fields": "Povolená pole",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Pro projekty vynechte project a sources. Porovnejte displayName a pro pokračování předejte nextCursor jako cursor. project filtruje zdroje pouze při sources=true.",
    "a required value": "povinnou hodnotu",
    "a string": "řetězec",
    "a number": "číslo",
    "an integer": "celé číslo",
    "a boolean (true or false)": "logickou hodnotu (true nebo false)",
    "an array": "pole",
    "an object": "objekt",
    "a date": "datum",
    "a date and time": "datum a čas",
    "a URL": "adresu URL",
    "exactly {limit}": "přesně {limit}",
    "at least {limit}": "alespoň {limit}",
    "more than {limit}": "více než {limit}",
    "at most {limit}": "nejvýše {limit}",
    "less than {limit}": "méně než {limit}",
    "an array (item count: {bound})": "pole (počet prvků: {bound})",
    "a string (character count: {bound})": "řetězec (počet znaků: {bound})",
    "a string matching the pattern in tools/list":
      "řetězec podle vzoru v tools/list",
    "the format shown in tools/list": "formát uvedený v tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Použijte písmena, číslice, mezery a znaky . _ + - bez mezer na začátku a na konci.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Povolená složka nebyla nalezena. Vytvořte ji nebo připojte její disk a zkuste to znovu. Složka:",
    "The operation failed.": "Operace selhala.",
    "Check the status before retrying.": "Před opakováním ověřte stav.",
    "The client did not cancel this job.": "Klient tuto úlohu nezrušil.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Pokud není přijetí jisté, zopakujte stejný požadavek se stejným klíčem do 24 hodin.",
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
    [localFontPreparationMessage]:
      "Du mangler tilladelser ({missing}). Bed administratoren om en ny API-nøgle til gengivelse med {required}, og angiv den i Local MCP.",
    "Accepted fields": "Tilladte felter",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Udelad project og sources for projekter. Sammenlign displayName og angiv nextCursor som cursor for næste side. project filtrerer kun kilder med sources=true.",
    "a required value": "en påkrævet værdi",
    "a string": "en tekststreng",
    "a number": "et tal",
    "an integer": "et heltal",
    "a boolean (true or false)": "en boolesk værdi (true eller false)",
    "an array": "en liste",
    "an object": "et objekt",
    "a date": "en dato",
    "a date and time": "en dato og et klokkeslæt",
    "a URL": "en URL",
    "exactly {limit}": "præcis {limit}",
    "at least {limit}": "mindst {limit}",
    "more than {limit}": "mere end {limit}",
    "at most {limit}": "højst {limit}",
    "less than {limit}": "mindre end {limit}",
    "an array (item count: {bound})": "en liste (antal elementer: {bound})",
    "a string (character count: {bound})":
      "en tekststreng (antal tegn: {bound})",
    "a string matching the pattern in tools/list":
      "en tekststreng, der følger mønsteret i tools/list",
    "the format shown in tools/list": "formatet i tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Brug bogstaver, cifre, mellemrum og tegnene . _ + - uden mellemrum først eller sidst.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Den tilladte mappe blev ikke fundet. Opret mappen, eller tilslut dens drev, og prøv igen. Mappe:",
    "The operation failed.": "Handlingen mislykkedes.",
    "Check the status before retrying.": "Tjek status, før du prøver igen.",
    "The client did not cancel this job.":
      "Klienten annullerede ikke dette job.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Hvis modtagelsen er usikker, gentag samme anmodning med samme nøgle inden for 24 timer.",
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
    [localFontPreparationMessage]:
      "Berechtigungen fehlen ({missing}). Bitten Sie den Administrator um einen neuen Render-API-Schlüssel mit {required} und richten Sie ihn in Local MCP ein.",
    "Accepted fields": "Zulässige Felder",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Für Projekte project und sources weglassen. displayName vergleichen und für weitere Seiten nextCursor als cursor übergeben. project filtert Quellen nur mit sources=true.",
    "a required value": "ein Pflichtwert",
    "a string": "eine Zeichenfolge",
    "a number": "eine Zahl",
    "an integer": "eine ganze Zahl",
    "a boolean (true or false)": "ein Wahrheitswert (true oder false)",
    "an array": "eine Liste",
    "an object": "ein Objekt",
    "a date": "ein Datum",
    "a date and time": "ein Datum mit Uhrzeit",
    "a URL": "eine URL",
    "exactly {limit}": "genau {limit}",
    "at least {limit}": "mindestens {limit}",
    "more than {limit}": "mehr als {limit}",
    "at most {limit}": "höchstens {limit}",
    "less than {limit}": "weniger als {limit}",
    "an array (item count: {bound})":
      "eine Liste (Anzahl der Elemente: {bound})",
    "a string (character count: {bound})":
      "eine Zeichenfolge (Anzahl der Zeichen: {bound})",
    "a string matching the pattern in tools/list":
      "eine Zeichenfolge nach dem Muster in tools/list",
    "the format shown in tools/list": "das in tools/list angegebene Format",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Verwenden Sie Buchstaben, Ziffern, Leerzeichen und die Zeichen . _ + - ohne Leerzeichen am Anfang oder Ende.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Der erlaubte Ordner wurde nicht gefunden. Erstellen Sie den Ordner oder schließen Sie sein Laufwerk an und versuchen Sie es erneut. Ordner:",
    "The operation failed.": "Der Vorgang ist fehlgeschlagen.",
    "Check the status before retrying.":
      "Prüfen Sie vor dem Wiederholen den Status.",
    "The client did not cancel this job.":
      "Der Client hat diesen Auftrag nicht abgebrochen.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Falls die Annahme unklar ist, wiederholen Sie dieselbe Anfrage mit demselben Schlüssel innerhalb von 24 Stunden.",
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
    [localFontPreparationMessage]:
      "Faltan permisos ({missing}). Pide al administrador una nueva clave de API de renderizado con {required} y configúrala en Local MCP.",
    "Accepted fields": "Campos admitidos",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Para buscar proyectos, omite project y sources. Compara displayName y pasa nextCursor como cursor para continuar. project solo filtra fuentes con sources=true.",
    "a required value": "un valor obligatorio",
    "a string": "una cadena de texto",
    "a number": "un número",
    "an integer": "un número entero",
    "a boolean (true or false)": "un valor lógico (true o false)",
    "an array": "una lista",
    "an object": "un objeto",
    "a date": "una fecha",
    "a date and time": "una fecha y hora",
    "a URL": "una URL",
    "exactly {limit}": "exactamente {limit}",
    "at least {limit}": "al menos {limit}",
    "more than {limit}": "más de {limit}",
    "at most {limit}": "como máximo {limit}",
    "less than {limit}": "menos de {limit}",
    "an array (item count: {bound})":
      "una lista (número de elementos: {bound})",
    "a string (character count: {bound})":
      "una cadena de texto (número de caracteres: {bound})",
    "a string matching the pattern in tools/list":
      "una cadena que siga el patrón de tools/list",
    "the format shown in tools/list": "el formato indicado en tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Use letras, dígitos, espacios y los signos . _ + - sin espacios al principio ni al final.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "No se encontró la carpeta permitida. Cree la carpeta o conecte su unidad e inténtelo de nuevo. Carpeta:",
    "The operation failed.": "La operación falló.",
    "Check the status before retrying.":
      "Compruebe el estado antes de reintentar.",
    "The client did not cancel this job.": "El cliente no canceló esta tarea.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Si no sabe si se aceptó, repita la misma solicitud con la misma clave en un plazo de 24 horas.",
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
    [localFontPreparationMessage]:
      "Oikeuksia puuttuu ({missing}). Pyydä ylläpitäjältä uusi hahmonnuksen API-avain, jolla on oikeudet {required}, ja määritä se Local MCP:n asetuksissa.",
    "Accepted fields": "Sallitut kentät",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Jätä project ja sources pois projektien haussa. Vertaa displayName-arvoa ja jatka antamalla nextCursor parametrina cursor. project suodattaa lähteitä vain asetuksella sources=true.",
    "a required value": "pakollinen arvo",
    "a string": "merkkijono",
    "a number": "luku",
    "an integer": "kokonaisluku",
    "a boolean (true or false)": "totuusarvo (true tai false)",
    "an array": "luettelo",
    "an object": "objekti",
    "a date": "päivämäärä",
    "a date and time": "päivämäärä ja kellonaika",
    "a URL": "URL-osoite",
    "exactly {limit}": "täsmälleen {limit}",
    "at least {limit}": "vähintään {limit}",
    "more than {limit}": "yli {limit}",
    "at most {limit}": "enintään {limit}",
    "less than {limit}": "alle {limit}",
    "an array (item count: {bound})": "luettelo (alkioiden määrä: {bound})",
    "a string (character count: {bound})":
      "merkkijono (merkkien määrä: {bound})",
    "a string matching the pattern in tools/list":
      "tools/list-kohdan mallin mukainen merkkijono",
    "the format shown in tools/list": "tools/list-kohdassa kuvattu muoto",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Käytä kirjaimia, numeroita, välilyöntejä ja merkkejä . _ + - ilman välilyöntiä alussa tai lopussa.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Sallittua kansiota ei löytynyt. Luo kansio tai liitä sen asema ja yritä uudelleen. Kansio:",
    "The operation failed.": "Toimi epäonnistui.",
    "Check the status before retrying.": "Tarkista tila ennen uutta yritystä.",
    "The client did not cancel this job.": "Asiakas ei peruuttanut tätä työtä.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Jos hyväksyntä on epävarma, toista sama pyyntö samalla avaimella 24 tunnin kuluessa.",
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
    [localFontPreparationMessage]:
      "Autorisations manquantes ({missing}). Demandez à un administrateur une nouvelle clé API de rendu avec {required} et configurez-la dans Local MCP.",
    "Accepted fields": "Champs acceptés",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Pour les projets, omettez project et sources. Comparez displayName et passez nextCursor comme cursor pour continuer. project filtre les sources uniquement avec sources=true.",
    "a required value": "une valeur obligatoire",
    "a string": "une chaîne de caractères",
    "a number": "un nombre",
    "an integer": "un entier",
    "a boolean (true or false)": "un booléen (true ou false)",
    "an array": "un tableau",
    "an object": "un objet",
    "a date": "une date",
    "a date and time": "une date et une heure",
    "a URL": "une URL",
    "exactly {limit}": "exactement {limit}",
    "at least {limit}": "au moins {limit}",
    "more than {limit}": "plus de {limit}",
    "at most {limit}": "au plus {limit}",
    "less than {limit}": "moins de {limit}",
    "an array (item count: {bound})":
      "un tableau (nombre d’éléments : {bound})",
    "a string (character count: {bound})":
      "une chaîne (nombre de caractères : {bound})",
    "a string matching the pattern in tools/list":
      "une chaîne conforme au modèle indiqué dans tools/list",
    "the format shown in tools/list": "le format indiqué dans tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Utilisez des lettres, des chiffres, des espaces et les signes . _ + - sans espace au début ni à la fin.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Le dossier autorisé est introuvable. Créez le dossier ou connectez son lecteur, puis réessayez. Dossier :",
    "The operation failed.": "L’opération a échoué.",
    "Check the status before retrying.": "Vérifiez l’état avant de réessayer.",
    "The client did not cancel this job.":
      "Le client n’a pas annulé cette tâche.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "En cas de doute sur l’acceptation, répétez la même demande avec la même clé dans les 24 heures.",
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
    [localFontPreparationMessage]:
      "Mancano i permessi ({missing}). Chiedi a un amministratore una nuova chiave API di rendering con {required} e configurala in Local MCP.",
    "Accepted fields": "Campi ammessi",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Per i progetti, ometti project e sources. Confronta displayName e passa nextCursor come cursor per continuare. project filtra i sorgenti solo con sources=true.",
    "a required value": "un valore obbligatorio",
    "a string": "una stringa",
    "a number": "un numero",
    "an integer": "un numero intero",
    "a boolean (true or false)": "un valore booleano (true o false)",
    "an array": "un elenco",
    "an object": "un oggetto",
    "a date": "una data",
    "a date and time": "una data e un’ora",
    "a URL": "un URL",
    "exactly {limit}": "esattamente {limit}",
    "at least {limit}": "almeno {limit}",
    "more than {limit}": "più di {limit}",
    "at most {limit}": "al massimo {limit}",
    "less than {limit}": "meno di {limit}",
    "an array (item count: {bound})": "un elenco (numero di elementi: {bound})",
    "a string (character count: {bound})":
      "una stringa (numero di caratteri: {bound})",
    "a string matching the pattern in tools/list":
      "una stringa conforme al modello in tools/list",
    "the format shown in tools/list": "il formato indicato in tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Usa lettere, cifre, spazi e i segni . _ + - senza spazi iniziali o finali.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "La cartella consentita non è stata trovata. Crea la cartella o collega la sua unità, poi riprova. Cartella:",
    "The operation failed.": "Operazione non riuscita.",
    "Check the status before retrying.":
      "Verifica lo stato prima di riprovare.",
    "The client did not cancel this job.":
      "Il client non ha annullato questa attività.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Se non sai se è stata accettata, ripeti la stessa richiesta con la stessa chiave entro 24 ore.",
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
    [localFontPreparationMessage]:
      "権限が不足しています（{missing}）。管理者に {required} を付けた新しい描画用 API キーの発行を依頼し、Local MCP に設定してください。",
    "Accepted fields": "指定できる項目",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "プロジェクト名で探すには project と sources を省き、displayName を照合します。続きは nextCursor を cursor に渡します。project は sources=true のときだけ使える入力の検索条件です。",
    "a required value": "必須の値",
    "a string": "文字列",
    "a number": "数値",
    "an integer": "整数",
    "a boolean (true or false)": "真偽値（true または false）",
    "an array": "配列",
    "an object": "オブジェクト",
    "a date": "日付",
    "a date and time": "日時",
    "a URL": "URL",
    "exactly {limit}": "ちょうど{limit}",
    "at least {limit}": "{limit}以上",
    "more than {limit}": "{limit}より大きい値",
    "at most {limit}": "{limit}以下",
    "less than {limit}": "{limit}未満",
    "an array (item count: {bound})": "要素数が{bound}の配列",
    "a string (character count: {bound})": "文字数が{bound}の文字列",
    "a string matching the pattern in tools/list":
      "tools/list のパターンに合う文字列",
    "the format shown in tools/list": "tools/list に示された形式",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "文字、数字、空白、記号 . _ + - を使い、先頭と末尾に空白を入れないでください。",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "許可フォルダーが見つかりません。フォルダーを作るか、ドライブを接続してから、もう一度お試しください。フォルダー：",
    "The operation failed.": "処理に失敗しました。",
    "Check the status before retrying.":
      "再試行する前に状態を確認してください。",
    "The client did not cancel this job.":
      "このクライアントは変換を中止していません。",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "受け付けたか不明な場合は、24時間以内に同じキーで同じ要求を再送してください。",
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
    [localFontPreparationMessage]:
      "권한이 부족합니다({missing}). 관리자에게 {required} 권한이 있는 새 렌더링 API 키를 요청하고 Local MCP에 설정하세요.",
    "Accepted fields": "허용되는 필드",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "프로젝트 이름으로 찾으려면 project와 sources를 생략하고 displayName을 비교하세요. 다음 페이지는 nextCursor를 cursor로 전달하세요. project는 sources=true일 때만 소스를 필터링합니다.",
    "a required value": "필수 값",
    "a string": "문자열",
    "a number": "숫자",
    "an integer": "정수",
    "a boolean (true or false)": "논리값(true 또는 false)",
    "an array": "배열",
    "an object": "객체",
    "a date": "날짜",
    "a date and time": "날짜와 시간",
    "a URL": "URL 주소",
    "exactly {limit}": "정확히 {limit}",
    "at least {limit}": "{limit} 이상",
    "more than {limit}": "{limit} 초과",
    "at most {limit}": "{limit} 이하",
    "less than {limit}": "{limit} 미만",
    "an array (item count: {bound})": "배열(항목 수: {bound})",
    "a string (character count: {bound})": "문자열(문자 수: {bound})",
    "a string matching the pattern in tools/list":
      "tools/list의 패턴에 맞는 문자열",
    "the format shown in tools/list": "tools/list에 표시된 형식",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "글자, 숫자, 공백과 기호 . _ + - 를 사용하고 처음과 끝에는 공백을 넣지 마세요.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "허용된 폴더를 찾을 수 없습니다. 폴더를 만들거나 드라이브를 연결한 후 다시 시도하세요. 폴더:",
    "The operation failed.": "작업에 실패했습니다.",
    "Check the status before retrying.": "재시도 전에 상태를 확인하세요.",
    "The client did not cancel this job.":
      "이 클라이언트는 작업을 취소하지 않았습니다.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "접수 여부가 불확실하면 24시간 안에 같은 키로 같은 요청을 다시 보내세요.",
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
    [localFontPreparationMessage]:
      "Er ontbreken rechten ({missing}). Vraag de beheerder om een nieuwe API-sleutel voor rendering met {required} en stel deze in bij Local MCP.",
    "Accepted fields": "Toegestane velden",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Laat project en sources weg voor projecten. Vergelijk displayName en geef nextCursor door als cursor voor de volgende pagina. project filtert bronnen alleen met sources=true.",
    "a required value": "een verplichte waarde",
    "a string": "een tekenreeks",
    "a number": "een getal",
    "an integer": "een geheel getal",
    "a boolean (true or false)": "een booleaanse waarde (true of false)",
    "an array": "een lijst",
    "an object": "een object",
    "a date": "een datum",
    "a date and time": "een datum en tijd",
    "a URL": "een URL",
    "exactly {limit}": "precies {limit}",
    "at least {limit}": "minstens {limit}",
    "more than {limit}": "meer dan {limit}",
    "at most {limit}": "hoogstens {limit}",
    "less than {limit}": "minder dan {limit}",
    "an array (item count: {bound})": "een lijst (aantal elementen: {bound})",
    "a string (character count: {bound})":
      "een tekenreeks (aantal tekens: {bound})",
    "a string matching the pattern in tools/list":
      "een tekenreeks die voldoet aan het patroon in tools/list",
    "the format shown in tools/list": "de indeling uit tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Gebruik letters, cijfers, spaties en de tekens . _ + - zonder spaties aan het begin of einde.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "De toegestane map is niet gevonden. Maak de map aan of sluit het station aan en probeer het opnieuw. Map:",
    "The operation failed.": "De bewerking is mislukt.",
    "Check the status before retrying.":
      "Controleer de status voordat u het opnieuw probeert.",
    "The client did not cancel this job.":
      "De client heeft deze taak niet geannuleerd.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Bij twijfel over ontvangst herhaalt u hetzelfde verzoek met dezelfde sleutel binnen 24 uur.",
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
    [localFontPreparationMessage]:
      "Du mangler tillatelser ({missing}). Be administratoren om en ny API-nøkkel for gjengivelse med {required} og angi den i Local MCP.",
    "Accepted fields": "Tillatte felt",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Utelat project og sources for prosjekter. Sammenlign displayName og angi nextCursor som cursor for neste side. project filtrerer bare kilder med sources=true.",
    "a required value": "en påkrevd verdi",
    "a string": "en tekststreng",
    "a number": "et tall",
    "an integer": "et heltall",
    "a boolean (true or false)": "en boolsk verdi (true eller false)",
    "an array": "en liste",
    "an object": "et objekt",
    "a date": "en dato",
    "a date and time": "en dato og et klokkeslett",
    "a URL": "en URL",
    "exactly {limit}": "nøyaktig {limit}",
    "at least {limit}": "minst {limit}",
    "more than {limit}": "mer enn {limit}",
    "at most {limit}": "høyst {limit}",
    "less than {limit}": "mindre enn {limit}",
    "an array (item count: {bound})": "en liste (antall elementer: {bound})",
    "a string (character count: {bound})":
      "en tekststreng (antall tegn: {bound})",
    "a string matching the pattern in tools/list":
      "en tekststreng som følger mønsteret i tools/list",
    "the format shown in tools/list": "formatet som vises i tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Bruk bokstaver, sifre, mellomrom og tegnene . _ + - uten mellomrom først eller sist.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Den tillatte mappen ble ikke funnet. Opprett mappen eller koble til stasjonen, og prøv igjen. Mappe:",
    "The operation failed.": "Handlingen mislyktes.",
    "Check the status before retrying.": "Sjekk status før du prøver igjen.",
    "The client did not cancel this job.": "Klienten avbrøt ikke denne jobben.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Hvis mottak er usikkert, gjenta samme forespørsel med samme nøkkel innen 24 timer.",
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
    [localFontPreparationMessage]:
      "Brakuje uprawnień ({missing}). Poproś administratora o nowy klucz API renderowania z uprawnieniami {required} i skonfiguruj go w Local MCP.",
    "Accepted fields": "Dozwolone pola",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Dla projektów pomiń project i sources. Porównaj displayName i przekaż nextCursor jako cursor, aby kontynuować. project filtruje źródła tylko przy sources=true.",
    "a required value": "wymaganej wartości",
    "a string": "ciągu znaków",
    "a number": "liczby",
    "an integer": "liczby całkowitej",
    "a boolean (true or false)": "wartości logicznej (true lub false)",
    "an array": "tablicy",
    "an object": "obiektu",
    "a date": "daty",
    "a date and time": "daty i godziny",
    "a URL": "adresu URL",
    "exactly {limit}": "dokładnie {limit}",
    "at least {limit}": "co najmniej {limit}",
    "more than {limit}": "więcej niż {limit}",
    "at most {limit}": "co najwyżej {limit}",
    "less than {limit}": "mniej niż {limit}",
    "an array (item count: {bound})": "tablicy (liczba elementów: {bound})",
    "a string (character count: {bound})":
      "ciągu znaków (liczba znaków: {bound})",
    "a string matching the pattern in tools/list":
      "ciągu znaków zgodnego ze wzorcem w tools/list",
    "the format shown in tools/list": "formatu podanego w tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Użyj liter, cyfr, spacji i znaków . _ + - bez spacji na początku ani na końcu.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Nie znaleziono dozwolonego folderu. Utwórz folder lub podłącz jego dysk i spróbuj ponownie. Folder:",
    "The operation failed.": "Operacja nie powiodła się.",
    "Check the status before retrying.": "Sprawdź stan przed ponowieniem.",
    "The client did not cancel this job.": "Klient nie anulował tego zadania.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "W razie wątpliwości powtórz to samo żądanie z tym samym kluczem w ciągu 24 godzin.",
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
    [localFontPreparationMessage]:
      "Faltam permissões ({missing}). Peça ao administrador uma nova chave de API de renderização com {required} e configure-a no Local MCP.",
    "Accepted fields": "Campos aceitos",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Para buscar projetos, omita project e sources. Compare displayName e passe nextCursor como cursor para continuar. project só filtra fontes com sources=true.",
    "a required value": "um valor obrigatório",
    "a string": "uma sequência de texto",
    "a number": "um número",
    "an integer": "um número inteiro",
    "a boolean (true or false)": "um valor lógico (true ou false)",
    "an array": "uma lista",
    "an object": "um objeto",
    "a date": "uma data",
    "a date and time": "uma data e hora",
    "a URL": "uma URL",
    "exactly {limit}": "exatamente {limit}",
    "at least {limit}": "pelo menos {limit}",
    "more than {limit}": "mais de {limit}",
    "at most {limit}": "no máximo {limit}",
    "less than {limit}": "menos de {limit}",
    "an array (item count: {bound})": "uma lista (número de itens: {bound})",
    "a string (character count: {bound})":
      "uma sequência de texto (número de caracteres: {bound})",
    "a string matching the pattern in tools/list":
      "um texto que siga o padrão de tools/list",
    "the format shown in tools/list": "o formato indicado em tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Use letras, dígitos, espaços e os sinais . _ + - sem espaços no início ou no fim.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "A pasta permitida não foi encontrada. Crie a pasta ou conecte a unidade e tente novamente. Pasta:",
    "The operation failed.": "A operação falhou.",
    "Check the status before retrying.":
      "Confira o estado antes de tentar novamente.",
    "The client did not cancel this job.":
      "O cliente não cancelou esta tarefa.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Se não souber se foi aceito, repita o mesmo pedido com a mesma chave em até 24 horas.",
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
    [localFontPreparationMessage]:
      "Недостаточно прав ({missing}). Запросите у администратора новый ключ API рендеринга с правами {required} и укажите его в Local MCP.",
    "Accepted fields": "Допустимые поля",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Для поиска проекта пропустите project и sources. Сверьте displayName и передайте nextCursor как cursor для продолжения. project фильтрует исходники только при sources=true.",
    "a required value": "обязательное значение",
    "a string": "строку",
    "a number": "число",
    "an integer": "целое число",
    "a boolean (true or false)": "логическое значение (true или false)",
    "an array": "массив",
    "an object": "объект",
    "a date": "дату",
    "a date and time": "дату и время",
    "a URL": "URL-адрес",
    "exactly {limit}": "ровно {limit}",
    "at least {limit}": "не менее {limit}",
    "more than {limit}": "больше {limit}",
    "at most {limit}": "не более {limit}",
    "less than {limit}": "меньше {limit}",
    "an array (item count: {bound})": "массив (число элементов: {bound})",
    "a string (character count: {bound})": "строку (число символов: {bound})",
    "a string matching the pattern in tools/list":
      "строку по образцу из tools/list",
    "the format shown in tools/list": "формат из tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Используйте буквы, цифры, пробелы и знаки . _ + - без пробелов в начале и в конце.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Разрешённая папка не найдена. Создайте папку или подключите её диск и повторите попытку. Папка:",
    "The operation failed.": "Операция не выполнена.",
    "Check the status before retrying.": "Перед повтором проверьте состояние.",
    "The client did not cancel this job.": "Клиент не отменял это задание.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Если приём не подтверждён, повторите тот же запрос с тем же ключом в течение 24 часов.",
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
    [localFontPreparationMessage]:
      "Behörigheter saknas ({missing}). Be administratören om en ny API-nyckel för rendering med {required} och ange den i Local MCP.",
    "Accepted fields": "Tillåtna fält",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Utelämna project och sources för projekt. Jämför displayName och ange nextCursor som cursor för nästa sida. project filtrerar källor endast med sources=true.",
    "a required value": "ett obligatoriskt värde",
    "a string": "en textsträng",
    "a number": "ett tal",
    "an integer": "ett heltal",
    "a boolean (true or false)": "ett booleskt värde (true eller false)",
    "an array": "en lista",
    "an object": "ett objekt",
    "a date": "ett datum",
    "a date and time": "ett datum och ett klockslag",
    "a URL": "en URL",
    "exactly {limit}": "exakt {limit}",
    "at least {limit}": "minst {limit}",
    "more than {limit}": "mer än {limit}",
    "at most {limit}": "högst {limit}",
    "less than {limit}": "mindre än {limit}",
    "an array (item count: {bound})": "en lista (antal element: {bound})",
    "a string (character count: {bound})":
      "en textsträng (antal tecken: {bound})",
    "a string matching the pattern in tools/list":
      "en textsträng som följer mönstret i tools/list",
    "the format shown in tools/list": "formatet som visas i tools/list",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Använd bokstäver, siffror, blanksteg och tecknen . _ + - utan blanksteg i början eller slutet.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "Den tillåtna mappen hittades inte. Skapa mappen eller anslut enheten och försök igen. Mapp:",
    "The operation failed.": "Åtgärden misslyckades.",
    "Check the status before retrying.":
      "Kontrollera status innan du försöker igen.",
    "The client did not cancel this job.":
      "Klienten avbröt inte det här jobbet.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Om mottagandet är osäkert, upprepa samma begäran med samma nyckel inom 24 timmar.",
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
    [localFontPreparationMessage]:
      "Eksik izinler var ({missing}). Yöneticiden {required} izinlerine sahip yeni bir işleme API anahtarı isteyin ve Local MCP ayarlarına girin.",
    "Accepted fields": "Kabul edilen alanlar",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "Projeler için project ve sources alanlarını atlayın. displayName değerini karşılaştırın ve devam etmek için nextCursor değerini cursor olarak iletin. project yalnızca sources=true ile kaynakları filtreler.",
    "a required value": "zorunlu bir değer",
    "a string": "bir karakter dizisi",
    "a number": "bir sayı",
    "an integer": "bir tam sayı",
    "a boolean (true or false)": "mantıksal bir değer (true veya false)",
    "an array": "bir dizi",
    "an object": "bir nesne",
    "a date": "bir tarih",
    "a date and time": "tarih ve saat",
    "a URL": "bir URL",
    "exactly {limit}": "tam olarak {limit}",
    "at least {limit}": "en az {limit}",
    "more than {limit}": "{limit} değerinden büyük",
    "at most {limit}": "en fazla {limit}",
    "less than {limit}": "{limit} değerinden küçük",
    "an array (item count: {bound})": "bir dizi (öğe sayısı: {bound})",
    "a string (character count: {bound})":
      "bir karakter dizisi (karakter sayısı: {bound})",
    "a string matching the pattern in tools/list":
      "tools/list içindeki desene uyan bir karakter dizisi",
    "the format shown in tools/list": "tools/list içinde gösterilen biçim",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "Harf, rakam, boşluk ve . _ + - işaretlerini kullanın. Başta veya sonda boşluk bırakmayın.",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "İzin verilen klasör bulunamadı. Klasörü oluşturun veya sürücüsünü bağlayın, ardından yeniden deneyin. Klasör:",
    "The operation failed.": "İşlem başarısız oldu.",
    "Check the status before retrying.":
      "Tekrar denemeden önce durumu kontrol edin.",
    "The client did not cancel this job.": "İstemci bu işi iptal etmedi.",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "Kabul edilip edilmediği belirsizse aynı isteği aynı anahtarla 24 saat içinde yineleyin.",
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
    [localFontPreparationMessage]:
      "缺少权限（{missing}）。请让管理员签发具有 {required} 权限的新渲染 API 密钥，并在 Local MCP 中配置此密钥。",
    "Accepted fields": "可用字段",
    "For projects, omit project and sources. Match displayName and pass nextCursor as cursor for more. project filters Sources only with sources=true.":
      "按项目名查找时，省略 project 和 sources，核对 displayName。将 nextCursor 作为 cursor 读取下一页。project 仅在 sources=true 时用于筛选源文件。",
    "a required value": "必填值",
    "a string": "字符串",
    "a number": "数值",
    "an integer": "整数",
    "a boolean (true or false)": "布尔值（true 或 false）",
    "an array": "数组",
    "an object": "对象",
    "a date": "日期",
    "a date and time": "日期和时间",
    "a URL": "网址（URL）",
    "exactly {limit}": "恰好为 {limit}",
    "at least {limit}": "至少为 {limit}",
    "more than {limit}": "大于 {limit}",
    "at most {limit}": "最多为 {limit}",
    "less than {limit}": "小于 {limit}",
    "an array (item count: {bound})": "元素个数{bound} 的数组",
    "a string (character count: {bound})": "字符数{bound} 的字符串",
    "a string matching the pattern in tools/list":
      "符合 tools/list 中所示模式的字符串",
    "the format shown in tools/list": "tools/list 中所示的格式",
    "Use letters, digits, spaces and . _ + - without a leading or trailing space":
      "请使用字母、数字、空格和符号 . _ + -，开头和结尾不能有空格。",
    "The allowed folder was not found. Create the folder or connect its drive, then try again. Folder:":
      "找不到允许的文件夹。请创建该文件夹或连接其所在的驱动器，然后重试。文件夹：",
    "The operation failed.": "操作失败。",
    "Check the status before retrying.": "重试前请检查状态。",
    "The client did not cancel this job.": "此客户端未取消任务。",
    "If acceptance is uncertain, repeat the same request with the same key within 24 hours.":
      "如果无法确定是否已受理，请在 24 小时内用相同密钥重新发送相同请求。",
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
