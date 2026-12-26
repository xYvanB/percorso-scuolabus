import { describe, it, expect, vi, afterEach } from 'vitest';
import { chunkLoadErrorMessage, installChunkReload, isChunkLoadError } from '../chunks';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('isChunkLoadError', () => {
  it('riconosce gli errori di import dinamico (Chrome/Firefox/Safari) e Vite', () => {
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /_astro/export.Z_nO70qR.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: /_astro/x.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /_astro/route.css'))).toBe(true);
    expect(isChunkLoadError(new Error('Outdated Optimize Dep'))).toBe(true);
  });

  it('non scambia gli errori di scenario per errori di chunk', () => {
    expect(isChunkLoadError(new Error('il file non è un JSON valido'))).toBe(false);
    expect(isChunkLoadError(new Error('versione scenario non supportata'))).toBe(false);
    expect(isChunkLoadError(new Error('area «boh» non disponibile'))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });

  it('il messaggio dice di ricaricare, non «scenario non valido»', () => {
    expect(chunkLoadErrorMessage('caricamento scenario')).toMatch(/ricarica la pagina/);
  });
});

describe('installChunkReload', () => {
  it('ricarica una volta su vite:preloadError, senza loop se fallisce di nuovo', () => {
    vi.useFakeTimers();
    const listeners = new Map<string, (ev: unknown) => void>();
    const reload = vi.fn();
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      addEventListener: (type: string, fn: (ev: unknown) => void) => listeners.set(type, fn),
      location: { reload },
    });
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    });

    installChunkReload();
    const onError = listeners.get('vite:preloadError');
    expect(onError).toBeTypeOf('function');

    // errore non di chunk: nessun reload
    onError!({ payload: new Error('boom') });
    vi.runAllTimers();
    expect(reload).not.toHaveBeenCalled();

    // errore di chunk: reload
    onError!({ payload: new TypeError('Failed to fetch dynamically imported module: /_astro/export.X.js') });
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(1);

    // secondo errore ravvicinato: nessun altro reload (niente loop)
    onError!({ payload: new TypeError('Failed to fetch dynamically imported module: /_astro/export.X.js') });
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(1);

    // dopo la finestra di guardia si può ricaricare di nuovo
    vi.advanceTimersByTime(16_000);
    onError!({ payload: new TypeError('Importing a module script failed.') });
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
