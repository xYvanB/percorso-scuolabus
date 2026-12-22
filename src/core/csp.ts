// Origini ammesse per i dataset (asset delle release GitHub). Unica eccezione a connect-src 'self'.
export const DATASET_ORIGINS = [
  'https://github.com',
  'https://objects.githubusercontent.com',
  'https://release-assets.githubusercontent.com',
] as const;

export const CSP = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "worker-src 'self' blob:",
  `connect-src 'self' ${DATASET_ORIGINS.join(' ')}`,
].join('; ');
