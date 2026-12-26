// Direttive CSP (Astro aggiunge script-src/style-src con gli hash degli script inline).
// I dataset stanno su public/data (stessa origine): connect-src resta 'self'.
export const CSP_DIRECTIVES = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
];

export const STYLE_RESOURCES = ["'self'", "'unsafe-inline'"];

export function cspString() {
  return [
    ...CSP_DIRECTIVES,
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
  ].join('; ');
}
