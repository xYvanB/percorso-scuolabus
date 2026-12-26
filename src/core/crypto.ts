// Scenario JSON protetto da password: WebCrypto, nessuna dipendenza.
// PBKDF2-SHA-256 (310 000 iterazioni) + AES-GCM 256 con salt e IV casuali.

export const ENCRYPTED_FORMAT = 'scuolabus-cifrato';
export const PBKDF2_ITERATIONS = 310_000;

export interface EncryptedEnvelope {
  versione: 2;
  formato: typeof ENCRYPTED_FORMAT;
  kdf: 'PBKDF2-SHA-256';
  iter: number;
  cifrario: 'AES-GCM';
  salt: string;
  iv: string;
  dati: string;
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function unb64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function subtle(): SubtleCrypto {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!c?.subtle) {
    throw new Error('cifratura non disponibile: serve HTTPS (o localhost) e un browser aggiornato');
  }
  return c.subtle;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await subtle().importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as unknown as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Password «come la intende l'utente»: gli spazi iniziali/finali non contano.
 * Va usata sia in cifratura sia in decifratura, altrimenti la stessa password
 * scritta con uno spazio di troppo non apre il file.
 */
export function normalizeScenarioPassword(password: string): string {
  return password.trim();
}

export async function encryptScenarioText(plain: string, password: string): Promise<string> {
  if (!password) throw new Error('password vuota');
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, PBKDF2_ITERATIONS);
  const ct = new Uint8Array(
    await subtle().encrypt(
      { name: 'AES-GCM', iv: iv as unknown as BufferSource },
      key,
      new TextEncoder().encode(plain),
    ),
  );
  const env: EncryptedEnvelope = {
    versione: 2,
    formato: ENCRYPTED_FORMAT,
    kdf: 'PBKDF2-SHA-256',
    iter: PBKDF2_ITERATIONS,
    cifrario: 'AES-GCM',
    salt: b64(salt),
    iv: b64(iv),
    dati: b64(ct),
  };
  return JSON.stringify(env, null, 2);
}

export function isEncryptedScenario(value: unknown): value is EncryptedEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.formato === ENCRYPTED_FORMAT &&
    v.versione === 2 &&
    typeof v.salt === 'string' &&
    typeof v.iv === 'string' &&
    typeof v.dati === 'string' &&
    typeof v.iter === 'number' &&
    Number.isInteger(v.iter) &&
    v.iter >= 1000 &&
    v.iter <= 5_000_000 &&
    v.kdf === 'PBKDF2-SHA-256' &&
    v.cifrario === 'AES-GCM'
  );
}

/** Riconosce un file scenario cifrato (senza bisogno della password). */
export function scenarioTextIsEncrypted(text: string): boolean {
  try {
    return isEncryptedScenario(JSON.parse(text));
  } catch {
    return false;
  }
}

export async function decryptScenarioText(text: string, password: string): Promise<string> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('il file non è un JSON valido');
  }
  if (!isEncryptedScenario(raw)) throw new Error('il file non è uno scenario cifrato');
  let key: CryptoKey;
  try {
    key = await deriveKey(password, unb64(raw.salt), raw.iter);
  } catch (e) {
    throw new Error(`chiave non derivabile: ${(e as Error).message || e}`);
  }
  try {
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: unb64(raw.iv) as unknown as BufferSource },
      key,
      unb64(raw.dati) as unknown as BufferSource,
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error('password sbagliata o file danneggiato');
  }
}
