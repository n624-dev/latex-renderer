// Types only: the client build bundles this file without the built packages.
import type { DisplayLocale } from "@latex-renderer/shared/locale";

const connectionFailure: Record<DisplayLocale, string> = {
  en: "Could not reach the server. Check your connection and try again.",
  ja: "サーバーに接続できませんでした。通信を確認して、もう一度お試しください。",
  cs: "Nelze se připojit k serveru. Zkontrolujte připojení a zkuste to znovu.",
  da: "Kunne ikke oprette forbindelse til serveren. Tjek forbindelsen, og prøv igen.",
  de: "Verbindung zum Server fehlgeschlagen. Prüfen Sie die Verbindung und versuchen Sie es erneut.",
  es: "No se pudo conectar al servidor. Compruebe la conexión e inténtelo de nuevo.",
  fi: "Yhteys palvelimeen epäonnistui. Tarkista yhteys ja yritä uudelleen.",
  fr: "Connexion au serveur impossible. Vérifiez votre connexion et réessayez.",
  it: "Impossibile connettersi al server. Verifica la connessione e riprova.",
  ko: "서버에 연결할 수 없습니다. 연결을 확인하고 다시 시도하세요.",
  nl: "Kan geen verbinding maken met de server. Controleer uw verbinding en probeer het opnieuw.",
  no: "Kan ikke koble til serveren. Sjekk tilkoblingen og prøv igjen.",
  pl: "Nie udało się połączyć z serwerem. Sprawdź połączenie i spróbuj ponownie.",
  pt: "Não foi possível ligar ao servidor. Verifique a ligação e tente novamente.",
  ru: "Не удалось подключиться к серверу. Проверьте соединение и повторите попытку.",
  sv: "Det gick inte att ansluta till servern. Kontrollera anslutningen och försök igen.",
  tr: "Sunucuya bağlanılamadı. Bağlantınızı kontrol edip tekrar deneyin.",
  "zh-CN": "无法连接到服务器。请检查网络连接后重试。",
};

export function connectionMessage() {
  // Pages always set one of the display locales as their language.
  const { lang } =
    typeof document === "undefined" ? { lang: "en" } : document.documentElement;
  return Object.hasOwn(connectionFailure, lang)
    ? connectionFailure[lang as DisplayLocale]
    : connectionFailure.en;
}

export function requestError(error: unknown): never {
  // Keep TypeError for readers that retry interrupted requests. Preserve aborts.
  if (error instanceof TypeError) {
    throw new TypeError(connectionMessage(), { cause: error });
  }
  throw error;
}

export function browserFetch(input: RequestInfo | URL, init?: RequestInit) {
  return globalThis.fetch(input, init).catch(requestError);
}
