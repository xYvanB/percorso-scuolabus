// Testi dei bambini sulle tappe per stampa ed Excel: nomi completi, solo iniziali o solo conteggio.
export type NameMode = 'full' | 'initials' | 'count';

export interface KidName {
  nome: string;
  wc?: boolean;
}

/** Iniziali di un nome: «Mario Rossi» → «M. R.». */
export function initials(nome: string): string {
  const parts = nome
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return '';
  return parts.map((p) => `${p[0].toUpperCase()}.`).join(' ');
}

/** Elenco bambini di una tappa, secondo la modalità scelta. */
export function kidsText(kids: KidName[], mode: NameMode, showWc = true): string {
  if (!kids.length) return '';
  if (mode === 'count') {
    const wc = kids.filter((k) => k.wc).length;
    const base = `${kids.length} ${kids.length === 1 ? 'bambino' : 'bambini'}`;
    return showWc && wc ? `${base} (${wc} ♿)` : base;
  }
  const fmt = (k: KidName) => {
    const n = mode === 'initials' ? initials(k.nome) : k.nome;
    return `${n}${showWc && k.wc ? ' ♿' : ''}`;
  };
  return kids.map(fmt).join(', ');
}

/** Bambini in carrozzina (colonna dedicata dell'Excel). */
export function wcKidsText(kids: KidName[], mode: NameMode, showWc = true): string {
  if (!showWc) return '';
  const wc = kids.filter((k) => k.wc);
  if (!wc.length) return '';
  if (mode === 'count') return String(wc.length);
  return wc.map((k) => (mode === 'initials' ? initials(k.nome) : k.nome)).join(', ');
}
