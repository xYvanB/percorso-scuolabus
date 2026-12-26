// I moduli caricati in lazy (Excel/export, mappa, workbook) sono chunk con hash nel nome:
// se la pagina resta aperta da una build precedente, o il server cambia (preview → dev),
// il file non esiste più e l'import dinamico fallisce con
// «Failed to fetch dynamically imported module». In quel caso ricarichiamo la pagina una
// volta per riprendere index + chunk aggiornati, invece di mostrare un errore fuorviante
// («Scenario non valido»).

const RELOAD_KEY = 'scuolabus.chunkReload';
/** Niente ricariche a raffica se il chunk manca davvero anche dopo il reload. */
const RELOAD_MIN_MS = 15_000;

export function isChunkLoadError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : String((e as { message?: unknown })?.message ?? e ?? '');
  return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Outdated Optimize Dep/i.test(
    msg,
  );
}

/** Messaggio per l'utente quando un chunk non si trova (di solito: build/server cambiati). */
export function chunkLoadErrorMessage(what = 'il file'): string {
  return `L'app è stata aggiornata o il server è cambiato: ricarica la pagina (Ctrl+Maiusc+R) e riprova (${what}).`;
}

let installed = false;

/** Registra il reload automatico su `vite:preloadError` (una sola volta per pagina). */
export function installChunkReload(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('vite:preloadError', (ev) => {
    const err = (ev as Event & { payload?: unknown }).payload;
    if (!isChunkLoadError(err)) return;
    try {
      const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
      if (Date.now() - last < RELOAD_MIN_MS) return; // già ricaricato: lascia passare l'errore
      sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    } catch {
      /* sessionStorage non disponibile: ricarica comunque */
    }
    // non preventDefault: l'await resta in errore e il chiamante mostra un messaggio sensato
    setTimeout(() => window.location.reload(), 0);
  });
}
