// Direttive CSP (Astro aggiunge script-src/style-src con gli hash degli script inline).
// I dataset stanno su public/data (stessa origine): connect-src resta 'self'.
export const CSP_DIRECTIVES = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "worker-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
];

// 'unsafe-inline' vale solo per gli attributi style="" (React); i fogli di stile sono file locali.
export const STYLE_RESOURCES = ["'self'", { resource: "'unsafe-inline'", kind: 'attribute' }];

export function cspString() {
  return [
    ...CSP_DIRECTIVES,
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
  ].join('; ');
}
