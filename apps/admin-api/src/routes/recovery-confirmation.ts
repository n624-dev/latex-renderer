import { brandLinks, isolatedName, type Brand } from "@latex-renderer/shared";
import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { html, raw } from "hono/html";
import { parseAccept } from "hono/utils/accept";
import {
  preferredDisplayLanguages,
  resolveDisplayLocale,
  type DisplayLocale,
} from "@latex-renderer/shared/locale";
import { standalonePageStyle } from "../../../../deploy/scripts/standalone-page-style.mjs";

const messages: Record<DisplayLocale, { title: string; action: string }> = {
  en: { title: "Browser paired", action: "Verify identity with provider" },
  ja: {
    title: "ブラウザーのペアリング完了",
    action: "認証サービスで本人確認する",
  },
  "zh-CN": { title: "浏览器已配对", action: "前往认证服务验证身份" },
  ko: { title: "브라우저 페어링 완료", action: "인증 서비스에서 본인 확인" },
  es: {
    title: "Navegador vinculado",
    action: "Verificar mi identidad con el proveedor",
  },
  pt: {
    title: "Navegador emparelhado",
    action: "Verificar a identidade com o fornecedor",
  },
  fr: {
    title: "Navigateur associé",
    action: "Vérifier mon identité auprès du fournisseur",
  },
  de: {
    title: "Browser gekoppelt",
    action: "Identität beim Anbieter bestätigen",
  },
  it: {
    title: "Browser abbinato",
    action: "Verifica l’identità con il provider",
  },
  ru: {
    title: "Браузер подключён",
    action: "Подтвердить личность у провайдера",
  },
  tr: {
    title: "Tarayıcı eşleştirildi",
    action: "Sağlayıcıda kimliğimi doğrula",
  },
  pl: {
    title: "Przeglądarka sparowana",
    action: "Potwierdź tożsamość u dostawcy",
  },
  cs: {
    title: "Prohlížeč spárován",
    action: "Ověřit totožnost u poskytovatele",
  },
  nl: {
    title: "Browser gekoppeld",
    action: "Identiteit verifiëren bij de provider",
  },
  sv: {
    title: "Webbläsaren är parkopplad",
    action: "Verifiera identiteten hos leverantören",
  },
  no: {
    title: "Nettleseren er tilkoblet",
    action: "Bekreft identiteten hos leverandøren",
  },
  da: {
    title: "Browseren er parret",
    action: "Bekræft din identitet hos udbyderen",
  },
  fi: {
    title: "Selain on yhdistetty",
    action: "Vahvista henkilöllisyys palveluntarjoajalla",
  },
};

const style =
  standalonePageStyle +
  `
header { overflow-wrap:anywhere;gap:var(--space-2);display:flex; align-items:center; min-block-size:var(--header); border-bottom:var(--border); padding-inline:var(--gutter); font-weight:600 }
main { display:grid; gap:var(--space-4); max-inline-size:calc(22rem + 2 * var(--gutter)); margin-inline:auto; padding:var(--space-6) var(--gutter) }
main .btn { min-block-size:2.75rem }
`;

const withIcon = new WeakSet<Request>();
const recoveryConfirmationPolicy = [
  "default-src 'none'",
  `style-src 'sha256-${createHash("sha256").update(style).digest("base64")}'`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

// Run after secureHeaders on the response. Only the successful pairing
// document needs its fixed stylesheet. Redirects keep the API policy.
export const recoveryConfirmationHeaders: MiddlewareHandler = async (
  c,
  next,
) => {
  await next();
  if (
    c.req.method === "POST" &&
    c.res.status === 200 &&
    c.res.headers.get("Content-Type")?.startsWith("text/html;")
  ) {
    c.header(
      "Content-Security-Policy",
      recoveryConfirmationPolicy +
        (withIcon.has(c.req.raw) ? "; img-src 'self'" : ""),
    );
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.res.headers.append(
      "Vary",
      "Accept, Sec-Fetch-Mode, Sec-Fetch-Dest, Accept-Language, Cookie",
    );
  }
};

// Some browsers omit Fetch Metadata. Require explicit HTML support and
// reject contradictory metadata, including fetches and embedded frames.
export function wantsRecoveryPage(headers: Headers): boolean {
  const mode = headers.get("Sec-Fetch-Mode");
  const destination = headers.get("Sec-Fetch-Dest");
  return (
    (mode === null || mode === "navigate") &&
    (destination === null || destination === "document") &&
    parseAccept(headers.get("Accept") ?? "").some(({ type, params, q }) => {
      // The parser defaults malformed weights to 1. Only opt in on a
      // valid positive weight or an omitted weight.
      const weight = params.q ?? params.Q;
      return (
        type.toLowerCase() === "text/html" &&
        q > 0 &&
        (weight === undefined ||
          /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight))
      );
    })
  );
}

export function recoveryConfirmation(
  c: Context,
  authorizationUrl: string,
  brand: Brand,
) {
  if (brand.icon) withIcon.add(c.req.raw);
  const locale = resolveDisplayLocale({
    saved: getCookie(c, "latex_renderer_locale"),
    preferred: preferredDisplayLanguages(c.req.header("Accept-Language")),
  });
  const { title, action } = messages[locale];
  const provider = new URL(authorizationUrl).origin;
  return html`<!doctype html><html lang="${locale}"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} | ${isolatedName(brand.name)}</title>${brand.icon ? raw(brandLinks(brand)) : ""}<style>${raw(style)}</style>
    </head><body><header>${brand.icon ? html`<img width="22" height="22" alt="" src="${brand.icon}">` : ""}<bdi>${brand.name}</bdi></header>
    <main><h1>${title}</h1><p id="provider"><bdi>${provider}</bdi></p>
    <a class="btn primary" href="${authorizationUrl}" rel="noreferrer noopener" referrerpolicy="no-referrer" aria-describedby="provider">${action}</a>
    </main></body></html>`;
}
