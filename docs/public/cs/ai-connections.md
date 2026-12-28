---
slug: ai-connections
category: AI a MCP
title: Připojení k AI (Vlastní server)
description: Připojte ChatGPT nebo Claude k vlastnímu serveru Renderer a spravujte přístup.
navOrder: 46
updated: "2026-12-27"
since: "v1.9.0"
revision: "a298d0ea34ed"
translatedFrom: "73262aaff6c1"
---

Tento návod je pro připojení k vlastnímu serveru přes veřejnou bránu. [Připojení k AI (Tento web)](/cs/docs/mcp/)

Hostovaná brána předává požadavky. Ke zpracování dokumentů potřebujete účet na vlastním serveru LaTeX Renderer s povoleným připojením k AI. Dokumenty, úlohy a výstupy ukládá připojený Renderer.

## Přidání aplikace {#アプリを追加する}

Správce musí jednou zapnout předávání přes HTTPS nebo agenta. Adresa URL v obou tabulkách patří **veřejné bráně**.

**ChatGPT** — V nastavení aplikací ve webové verzi zapněte vývojářský režim a vytvořte aplikaci.

| Pole | Hodnota |
| --- | --- |
| Název | Libovolný název, který jste ještě nepoužili |
| URL serveru MCP | `https://latex-mcp.n624.jp/mcp` |
| Ověření | OAuth |
| ID a tajný klíč klienta | Obě pole nechte prázdná |

**Claude** — V části s doplňky otevřete nabídku pro přidání a vyberte vlastní konektor.

| Pole | Hodnota |
| --- | --- |
| URL serveru | `https://latex-mcp.n624.jp/mcp` |
| Název | Libovolný název |
| Způsob přihlášení | OAuth (rozpozná se automaticky) |
| Klient OAuth | `Claude's OAuth client (CIMD)` |
| Další hlavičky | Žádné |

Integrace zatím není v žádném z katalogů. Ověřte tarif a nastavení pracovního prostoru.

U obou aplikací pak na stránce brány zadejte **adresu svého LaTeX Rendereru**, například `latex.example.com`. Přihlaste se svým účtem LaTeX Rendereru. U soukromého serveru použijte kód připojení.

Zkontrolujte, kdo žádá o přístup a kam se prohlížeč vrátí. Pokud se domény shodují, uvidíte doménu jen jednou. Nespoléhejte jen na **Název uvedený aplikací (neověřeno)**. Pokud žádost nebo návrat do místní aplikace nečekáte, zvolte **Zrušit**.

## Volba připojení {#renderer-への接続方式を選ぶ}

### HTTPS {#https}

Pokud správce nastavil veřejný přístup přes HTTPS na portu 443, do pole **Adresa vašeho LaTeX Rendereru** zadejte název hostitele, například `latex.example.com`, nebo vložte adresu stránky z prohlížeče. Zvolte **Pokračovat**, přihlaste se k Rendereru a povolte přístup.

### Agent {#エージェント}

Ověřte, že Renderer otevřete například přes místní síť nebo VPN.

1. Pro soukromý server musí správce zaregistrovat a spustit agenta, který se připojí k bráně. Zvolte **Můj server není dostupný z internetu** → **Získat kód připojení**.
2. Přihlaste se k Rendereru a v nabídce účtu otevřete **Připojení k AI**. Pokud položka chybí, přidejte na konec adresy serveru `/oauth/relay` a otevřete tuto adresu. Do pole **Kód připojení** zadejte osm číslic a zvolte **Pokračovat**. Na schválení máte standardně pět minut od otevření stránky se žádostí. Pak kód vyprší.
3. Ověřte aplikaci a oprávnění. Zvolte **Povolit přístup** a v původním prohlížeči **Zkontrolovat schválení**.

### Oprávnění {#権限}

Výchozí oprávnění jsou `mcp:read` a `mcp:render`. V Rendereru můžete zvlášť povolit rušení úloh a mazání uložených projektů a výsledků. Obě volby jsou ve výchozím stavu vypnuté. Mazání vyžaduje oprávnění ke čtení nebo vykreslování, které můžete udělit současně. Další oprávnění přidáte novým připojením. Zobrazí se jen povolené nástroje. Pokud je seznam zastaralý, obnovte ho v aplikaci.

- **Zobrazení dokumentů a výsledků** (`mcp:read`) — Aplikace může také číst protokoly a nastavení a stahovat soubory.
- **Vytváření, úpravy a převod dokumentů** (`mcp:render`) — Aplikace může v dokumentu také přidávat a odebírat soubory.
- **Povolit zastavení převodů** (`mcp:cancel`) — Může zastavit čekající i probíhající převody.
- **Povolit mazání projektů a výsledků převodu** (`mcp:delete`) — Může také mazat revize, měnit dobu uchování výsledků a vybírat konečnou verzi.

Při připojení ke staršímu Rendereru přes HTTPS zobrazí brána nezaškrtnuté políčko pro rušení úloh jen na žádost aplikace. Mazání vyžaduje výslovnou žádost a dříve udělené právo číst nebo vykreslovat.

Pokud se zobrazí výzva k výběru oprávnění, vraťte se a jedno vyberte. Při připojení kódem přes staršího agenta zobrazí Renderer nezaškrtnuté políčko pro rušení pouze na žádost aplikace. Mazání takto povolit nelze.

Na bráně zkontrolujte **Server**, **Účet** a **Oprávnění**. Zvolte **Potvrdit připojení**.

**První zpráva pro ověření připojení**

> Mohu na tomto serveru používat LuaLaTeX a TikZ? Než cokoli zkompiluješ, nejprve to prosím ověř.

## Přílohy a stahování {#添付とダウンロード}

Je-li povolen import z ChatGPT, přiložte jeden ZIP se zdroji TeX, 2–100 jednotlivých souborů nebo jedno PDF ke kontrole (nejvýše 20 MiB). PDF i zpráva jsou dostupné hodinu od přijetí.

Výchozí limit Rendereru je 20 MiB na ZIP, po rozbalení celkem 100 MiB a nejvýše 500 souborů.

Přes HTTPS stahuje přílohy Renderer, při použití agenta brána.

Nativní přenos souborů v Claude vyžaduje zařazení do katalogu, schválení hostitele a způsobilý účet. Pokud je přenos aktivní, Claude přijme najednou jeden ZIP, 1–10 neprázdných souborů nebo jedno PDF ke kontrole. V jedné odpovědi nabídne ke stažení až deset souborů.

Ukázková konfigurace povoluje celkem 20 MiB na import přes agenta a 200 MiB na stažený soubor. Platí i limity klienta a serveru. Chráněné odkazy na PDF nebo ZIP otevřete v prohlížeči použitém ke schválení a nesdílejte je. Po vypršení (standardně deset minut) požádejte o nový odkaz. Velké soubory stáhněte ve webové aplikaci Rendereru.

## Správa připojení {#接続を管理する}

Otevřete [/oauth/connection](https://latex-mcp.n624.jp/oauth/connection) v prohlížeči použitém ke schválení. Po vypršení přístupu (nejvýše 30 dní) se z aplikace připojte znovu.

- **Odpojit** — Ukončí tento přístup a zachová dokumenty. Poté záznam odstraňte volbou **Zapomenout připojení**.
- **Změnit způsob připojení** — Potvrďte druhý způsob na stejné instalaci se stejným účtem. Oprávnění nelze rozšířit ani prodloužit platnost.
- **Přihlásit se znovu** — Na výzvu u HTTPS schvalte původní oprávnění pod stejným účtem a zvolte **Potvrdit přihlášení**.

Brána ukládá údaje o připojení, identifikátory účtů, případná zobrazovaná jména z Rendereru, oprávnění a šifrované přihlašovací údaje HTTPS. Soukromý klíč agenta zůstává na serveru. Brána přenáší zdroje, přílohy a výsledky bez trvalého uložení. Ověřte i pravidla služby AI.

## Řešení potíží {#接続できないとき}

- **Připojení k Rendereru se nepodařilo ověřit** — Zkontrolujte veřejnou adresu HTTPS, verzi Rendereru a nastavení předávání a zkuste to znovu.
- `agent_upgrade_required` / `renderer_upgrade_required` — Požádejte správce o aktualizaci agenta a Rendereru.
- `attachment_unsupported` / `ATTACHMENT_EXPIRED` — Požádejte správce o kontrolu nastavení importu. Pokud platnost odkazu vyprší, před opětovným přiložením souborů ověřte, zda se import zdařil.
- Při `invalid_client` zkontrolujte adresu a znovu zaregistrujte aplikaci.
- Při neplatném kódu začněte znovu. Při stavu **Offline** požádejte správce o kontrolu agenta.
- Při **Probíhá údržba** nebo `429` počkejte. Po přerušení před opakováním zkontrolujte úlohu.

## Správa serveru {#管理者向けの操作}

V nastavení serveru otevřete **Přenos přes HTTPS** a zkontrolujte veřejnou adresu. `/mcp` a `/.well-known/oauth-protected-resource/mcp` musí být dostupné přes HTTPS na portu 443.

Stav zjistíte také příkazem `sudo n624-latex server ai https status --json`. Změnu zkontrolujte příkazem `sudo n624-latex server ai https enable` nebo `sudo n624-latex server ai https disable` a potvrďte zopakováním příkazu s `--approval ID`. Služba Remote MCP se obvykle restartuje. Pokud je zastavená nebo selhala, nastavení se uloží bez spuštění služby. Při příštím spuštění zůstane přenos vypnutý. Po vypnutí se klíč sdílený s agentem zachová.

`server ai` funguje i pod starším názvem `server chatgpt`. Volba `--skip` odloží nastavení. Zaregistrujte agenta příkazem `sudo n624-latex server ai --connect https://latex-mcp.n624.jp`. Službu nastavte a spusťte zvlášť. Stav ověříte příkazem `sudo n624-latex server ai --status`.

`--stop` zastaví a zakáže službu. `--retire-key` nejprve zneplatní klíč a potom službu zastaví a zakáže. Pro obměnu klíče přidejte k registraci `--rotate-agent-key`. Po úspěšné obměně restartujte službu agenta. Pokud ji znovu registrujete po `--retire-key`, spusťte místo toho `sudo systemctl enable --now latex-renderer-public-mcp-agent.service`.
