import { createHash } from "node:crypto";

export const standardName = "LaTeX Renderer";
export const brandingKey = "server_branding";
export interface Brand {
  name: string;
  icon?: string;
  touch?: string;
}
export interface StoredBrand {
  name: string;
  images?: { icon: string; touch: string };
}

export function validServerName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    Array.from(value).length <= 48 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) &&
    /[\p{L}\p{N}\p{S}\p{P}]/u.test(value)
  );
}

export function storedBrand(db: {
  settings: { value<T>(key: string, fallback: T): T };
}): StoredBrand {
  const value = db.settings.value<StoredBrand | null>(brandingKey, null);
  if (!value || !validServerName(value.name)) return { name: standardName };
  const images = value.images;
  return {
    name: value.name,
    ...(images &&
      [images.icon, images.touch].every(
        (x) =>
          typeof x === "string" &&
          x.length < 200000 &&
          /^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(x),
      ) && { images: { icon: images.icon, touch: images.touch } }),
  };
}
export function iconUrl(image: string) {
  return (
    "/auth/branding/" +
    createHash("sha256").update(Buffer.from(image, "base64")).digest("hex") +
    ".png"
  );
}
export function publicBrand({ name, images }: StoredBrand): Brand {
  return images
    ? { name, icon: iconUrl(images.icon), touch: iconUrl(images.touch) }
    : { name };
}
export function brandLinks(brand: Brand, fallback = "/favicon.svg") {
  return (
    (brand.icon
      ? '<link rel="icon" type="image/png" sizes="32x32" href="' +
        brand.icon +
        '">'
      : '<link rel="icon" type="image/svg+xml" sizes="any" href="' +
        fallback +
        '">') +
    '<link rel="apple-touch-icon" href="' +
    (brand.touch ?? fallback) +
    '">'
  );
}
// Isolate natural RTL text in plain text contexts. HTML headers use bdi.
export function isolatedName(name: string) {
  return name === standardName ? name : "\u2068" + name + "\u2069";
}
