// Directives shared by the Hono-served app and the static build, so the same
// templates receive the same policy however they are served.
export const sharedContentSecurityPolicy = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'"],
  connectSrc: ["'self'"],
  imgSrc: ["'self'", "data:", "blob:"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
};

export const staticContentSecurityPolicy = Object.entries(
  sharedContentSecurityPolicy,
)
  .map(
    ([directive, sources]) =>
      `${directive.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} ${sources.join(" ")}`,
  )
  .join("; ");
