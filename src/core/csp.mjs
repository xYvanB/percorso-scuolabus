// Origini ammesse per i dataset (asset delle release GitHub). Unica eccezione a connect-src 'self'.
export const DATASET_ORIGINS = [
  'https://github.com',
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
];

// Direttive CSP (Astro aggiunge script-src/style-src con gli hash degli script inline).
export const CSP_DIRECTIVES = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  `connect-src 'self' ${DATASET_ORIGINS.join(' ')}`,
];

export const STYLE_RESOURCES = ["'self'", "'unsafe-inline'"];

export function cspString() {
  return [
    ...CSP_DIRECTIVES,
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
  ].join('; ');
}
