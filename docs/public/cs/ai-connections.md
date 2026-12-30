---
slug: ai-connections
category: AI a MCP
title: Připojení k AI (Vlastní server)
description: Připojte ChatGPT nebo Claude k vlastnímu serveru Renderer a spravujte přístup.
navOrder: 46
updated: "2026-12-30"
since: "v1.9.0"
revision: "9a9dfe51c92c"
translatedFrom: "c8b74e2519c7"
---

Tento návod je pro připojení k vlastnímu serveru přes veřejnou bránu. [Připojení k AI (Tento web)](/cs/docs/mcp/)

Hostovaná brána předává požadavky. Ke zpracování dokumentů potřebujete účet na vlastním serveru LaTeX Renderer s povoleným připojením k AI. Dokumenty, úlohy a výstupy ukládá připojený Renderer.

## Přidání aplikace {#アプリを追加する}

Správce musí jednou zapnout předávání přes HTTPS nebo agenta. Při připojení přes HTTPS zadáte vlastní adresu až na stránce brány.

**Veřejný katalog služby Claude**

Otevřete `Connectors` → `Discover` a vyberte `LaTeX Renderer`. Připojte se pomocí `Connect` nebo `Install`.

**Alternativa pro Claude**

1. Na stránce konektorů vyberte `Add` → `Custom` → `Web` pro přidání vlastního konektoru.
2. Zadejte název a URL veřejné brány `https://latex-mcp.n624.jp/mcp` a vyberte `Continue`.
3. Ponechte zjištěné nastavení OAuth. V poli `OAuth client` vyberte `Use Claude’s published identity (Recommended)`. Nepřidávejte žádné hlavičky a vyberte `Add`.

LaTeX Renderer zatím není v katalogu ChatGPT. Tabulka slouží k ručnímu nastavení v ChatGPT nebo k nastavení vlastního konektoru v Claude.

| Pole | ChatGPT | Claude |
| --- | --- | --- |
| První krok | V nastavení aplikací ve webové verzi zapněte vývojářský režim a vytvořte aplikaci. | Na stránce konektorů vyberte `Add` → `Custom` → `Web` pro přidání vlastního konektoru. |
| Název | Libovolný název, který jste ještě nepoužili | Libovolný název |
| URL serveru MCP | `https://latex-mcp.n624.jp/mcp` | `https://latex-mcp.n624.jp/mcp` |
| Ověření | OAuth | OAuth (rozpozná se automaticky) |
| ID a tajný klíč klienta | Obě pole nechte prázdná | — |
| OAuth client | — | `Use Claude’s published identity (Recommended)` |
| Další hlavičky | — | Žádné |

Ověřte tarif a nastavení pracovního prostoru.

## Volba připojení {#renderer-への接続方式を選ぶ}

Zkontrolujte, kdo žádá o přístup a kam se prohlížeč vrátí. Pokud se domény shodují, uvidíte doménu jen jednou. Nespoléhejte jen na **Název uvedený aplikací (neověřeno)**. Pokud žádost nebo návrat do místní aplikace nečekáte, zvolte **Zrušit**.

### HTTPS {#https}

Pokud správce nastavil veřejný přístup přes HTTPS na portu 443, do pole **Adresa vašeho LaTeX Rendereru** zadejte název hostitele, například `latex.example.com`, nebo vložte adresu stránky z prohlížeče. Zvolte **Pokračovat**, přihlaste se k Rendereru. Před schválením zkontrolujte účet vpravo nahoře.

### Agent {#エージェント}

Ověřte, že Renderer otevřete například přes místní síť nebo VPN.

1. Pro soukromý server musí správce zaregistrovat a spustit agenta, který se připojí k bráně. Zvolte **Získat kód připojení**.
2. Přihlaste se k Rendereru a v nabídce účtu otevřete **Připojení k AI**. Pokud položka chybí, přidejte na konec adresy serveru `/oauth/relay` a otevřete tuto adresu. Do pole **Kód připojení** zadejte osm číslic a zvolte **Pokračovat**. Na schválení máte standardně pět minut od otevření stránky se žádostí. Pak kód vyprší.
3. Ověřte aplikaci a oprávnění. Zvolte **Povolit přístup** a v původním prohlížeči **Zkontrolovat schválení**.

### Oprávnění {#権限}

Výchozí oprávnění jsou `mcp:read` a `mcp:render`.

- **Zobrazení dokumentů a výsledků** (`mcp:read`) — Aplikace může také číst protokoly a nastavení a stahovat soubory.
- **Vytváření, úpravy a převod dokumentů** (`mcp:render`) — Aplikace může v dokumentu také přidávat a odebírat soubory.
- **Povolit zastavení převodů** (`mcp:cancel`) — Může zastavit čekající i probíhající převody.
- **Povolit mazání projektů a výsledků převodu** (`mcp:delete`) — Může také mazat revize, měnit dobu uchování výsledků a vybírat konečnou verzi.
- **Povolit stahování a registraci osobních písem** (`mcp:fonts:prepare`) — Aplikace může pouze stahovat a registrovat vaše vlastní osobní písma. Pokud volbu nezaškrtnete, příslušné nástroje se v seznamu nezobrazí. Ve výchozím nastavení je volba vypnutá. Tato verze pouze uloží vaši volbu. Písma nestahuje ani neregistruje. [Změny oprávnění od v1.12.2 Stable](/cs/docs/updates/#permission-changes)

V Rendereru můžete zvlášť povolit rušení úloh a mazání uložených projektů a výsledků. Obě volby jsou ve výchozím stavu vypnuté. Mazání vyžaduje oprávnění ke čtení nebo vykreslování, které můžete udělit současně. Další oprávnění přidáte novým připojením. Zobrazí se jen povolené nástroje. Pokud je seznam zastaralý, obnovte ho v aplikaci.

Při připojení ke staršímu Rendereru přes HTTPS zobrazí brána nezaškrtnuté políčko pro rušení úloh jen na žádost aplikace. Mazání vyžaduje výslovnou žádost a dříve udělené právo číst nebo vykreslovat.

Pokud se zobrazí výzva k výběru oprávnění, vraťte se a jedno vyberte. Při připojení kódem přes staršího agenta zobrazí Renderer nezaškrtnuté políčko pro rušení pouze na žádost aplikace. Mazání takto povolit nelze.

Na bráně zkontrolujte **Server**, **Účet** a **Oprávnění**. Zvolte **Potvrdit připojení**.

**První zpráva pro ověření připojení**

> Mohu na tomto serveru používat LuaLaTeX a TikZ? Než cokoli zkompiluješ, nejprve to prosím ověř.

## Přílohy a stahování {#添付とダウンロード}

**ChatGPT** vyžaduje import z URL souborů. Přes HTTPS stahuje přílohy Renderer, při použití agenta brána.

Přiložte jeden ZIP se zdroji TeX, 2–100 jednotlivých souborů nebo jedno PDF ke kontrole (nejvýše 20 MiB). PDF i zpráva jsou dostupné hodinu od přijetí.

[Obnovení výsledku importu přílohy](/cs/docs/mcp/#添付の取り込み結果を確認する) / [Kontrola PDF přiloženého v ChatGPT](/cs/docs/mcp/#chatgptに添付したpdfを検査する)

Nativní přenos souborů v **Claude** vyžaduje zařazení do katalogu, schválení hostitele a způsobilý účet. Samotný vlastní konektor nestačí. Zapněte přenos souborů v Claude. Přímé nahrávání je ve výchozím stavu vypnuté a vyžaduje profil povolený bránou s oprávněním `mcp:render`.

Pokud je přenos aktivní, Claude přijme najednou jeden ZIP, 1–10 neprázdných souborů nebo jedno PDF ke kontrole. V jedné odpovědi nabídne ke stažení až deset souborů.

Pokud soubory nelze přiložit, nahrajte ZIP ve [webové aplikaci Rendereru](/cs/docs/web/) nebo [po částech](/cs/docs/mcp/#chunked-upload).

Výchozí limit Rendereru je 20 MiB na ZIP, po rozbalení celkem 100 MiB a nejvýše 500 souborů.

Ukázková konfigurace povoluje celkem 20 MiB na import přes agenta a 200 MiB na stažený soubor. Platí i limity klienta a serveru. Chráněné odkazy na PDF nebo ZIP otevřete v prohlížeči použitém ke schválení a nesdílejte je. Po vypršení (standardně deset minut) požádejte o nový odkaz. Velké soubory stáhněte ve webové aplikaci Rendereru.

## Správa připojení {#接続を管理する}

Otevřete [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) v prohlížeči použitém ke schválení. Po vypršení přístupu (nejvýše 30 dní) se z aplikace připojte znovu.

- **Odpojit** — Ukončí tento přístup a zachová dokumenty. Poté záznam odstraňte volbou **Zapomenout připojení**.
- **Změnit způsob připojení** — Potvrďte druhý způsob na stejné instalaci se stejným účtem. Oprávnění nelze rozšířit ani prodloužit platnost.
- **Přihlásit se znovu** — Na výzvu u HTTPS schvalte původní oprávnění pod stejným účtem a zvolte **Potvrdit přihlášení**.

Brána ukládá údaje o připojení, identifikátory účtů, případná zobrazovaná jména z Rendereru, oprávnění a šifrované přihlašovací údaje HTTPS. Soukromý klíč agenta zůstává na serveru. Brána přenáší zdroje, přílohy a výsledky bez trvalého uložení. Ověřte i pravidla služby AI.

## Řešení potíží {#接続できないとき}

- Pokud se po přihlášení přes HTTPS otevřou současně dvě stejné potvrzovací stránky, potvrďte připojení jen na jedné z nich.
- **Připojení k Rendereru se nepodařilo ověřit** — Zkontrolujte veřejnou adresu HTTPS, verzi Rendereru a nastavení předávání a zkuste to znovu.
- `agent_upgrade_required` / `renderer_upgrade_required` — Požádejte správce o aktualizaci agenta a Rendereru.
- `ATTACHMENT_UNSUPPORTED` / `attachment_unsupported` — Import je vypnutý. Požádejte správce o zapnutí. [Přílohy v ChatGPT](/cs/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_ORIGIN_INVALID` — Ověřte, zda je původ souboru povolený. [Přílohy v ChatGPT](/cs/docs/self-hosting/#chatgpt-attachments)
- `ATTACHMENT_EXPIRED` — Pokud platnost odkazu vyprší, před opětovným přiložením souborů ověřte, zda se import zdařil. [Obnovení výsledku importu přílohy](/cs/docs/mcp/#添付の取り込み結果を確認する)
- Při chybě `gateway_busy` počkejte `retryAfterSeconds` sekund. Pokud odpověď nedorazila, ověřte před opakováním zápisu výsledek.
- `SVG_NOT_RETRYABLE` — Vytvoření SVG opakujte jen tehdy, když se podařilo vytvořit PDF a SVG selhalo.
- `RETENTION_CONFLICT` — Ověřte režim ukládání a aktuální ochranu. Připnout lze jen nechráněný výsledek v individuálním režimu. Odebrat lze jen existující ochranu. Platnost měňte jen u dostupných nechráněných výsledků, které se již nepoužívají.
- Při `invalid_client` zkontrolujte adresu a znovu zaregistrujte aplikaci.
- Při neplatném kódu začněte znovu. Při stavu **Offline** požádejte správce o kontrolu agenta.
- Při **Probíhá údržba** nebo `429` počkejte. Po přerušení před opakováním zkontrolujte úlohu.

## Správa serveru {#管理者向けの操作}

- [Připojení Rendereru k veřejné bráně](/cs/docs/self-hosting/#ai-relay)
- [Přílohy v ChatGPT](/cs/docs/self-hosting/#chatgpt-attachments)
- [Provoz vlastní veřejné brány](/cs/docs/self-hosting/#public-mcp-gateway)
