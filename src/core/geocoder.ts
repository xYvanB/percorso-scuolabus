// Geocoder locale su sql.js-fts5 (SQLite WASM + FTS5; il pacchetto sql.js standard non ha FTS5).
// Ricerca: match esatto (via normalizzata + civico) → FTS5 (bm25) → rerank Dice sui bigrammi.
// Soglie: >= 0.85 trovato · 0.55..0.85 dubbio · < 0.55 non trovato. Mai accettare sotto 0.85 in silenzio.
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js-fts5';
import { norm, normNum, splitCivico, diceBigrams } from './norm.mjs';

export interface AddressQuery {
  street: string;
  num?: string;
  city?: string;
  cap?: string;
}

export interface GeoCandidate {
  id: number;
  street: string;
  num: string;
  cap: string;
  city: string;
  lat: number;
  lon: number;
  conf: number;
}

export type GeoStatus = 'found' | 'dubbio' | 'non_trovato';

export interface GeoResult {
  status: GeoStatus;
  conf: number;
  best: GeoCandidate | null;
  candidates: GeoCandidate[];
  query: { street: string; num: string; city: string };
  /** chiave stabile per la cache correzioni: solo indirizzo normalizzato, mai nomi */
  key: string;
  /** query normalizzata, es. "via roma|12a|biella" */
  normQuery: string;
}

export interface GeoSuggestion {
  kind: 'address' | 'street';
  label: string;
  street: string;
  num: string;
  city: string;
  lat: number;
  lon: number;
  conf: number;
}

export const SOGLIA_TROVATO = 0.85;
export const SOGLIA_DUBBIO = 0.55;

export function addressKey(q: AddressQuery | string): string {
  const p = parseQuery(q);
  return `${norm(p.street)}|${normNum(p.num)}|${norm(p.city)}`;
}

export function parseQuery(input: AddressQuery | string): { street: string; num: string; city: string } {
  if (typeof input === 'string') {
    let s = input.trim();
    let city = '';
    // "Via Roma 12, Biella" → la parte dopo l'ultima virgola è il comune se il resto ha già un civico o una via
    const comma = s.lastIndexOf(',');
    if (comma > 0) {
      const tail = s.slice(comma + 1).trim();
      const head = s.slice(0, comma).trim();
      if (tail && !/\d/.test(tail) && /\d|\s/.test(head)) {
        city = tail;
        s = head;
      }
    }
    const { street, num } = splitCivico(s);
    return { street, num, city };
  }
  return {
    street: String(input.street ?? '').trim(),
    num: String(input.num ?? '').trim(),
    city: String(input.city ?? '').trim(),
  };
}

interface RawRow {
  id: number;
  street_norm: string;
  num: string;
  cap: string;
  city: string;
  lat: number;
  lon: number;
}

function rowsFrom(db: Database, sql: string, params: (string | number)[]): RawRow[] {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const out: RawRow[] = [];
    while (stmt.step()) out.push(stmt.getAsObject() as unknown as RawRow);
    return out;
  } finally {
    stmt.free();
  }
}

function titleCaseStreet(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

export class Geocoder {
  readonly db: Database;
  private cache = new Map<string, GeoResult>();
  private streets: { street: string; tokens: string; len: number }[] | null = null;

  constructor(db: Database) {
    this.db = db;
  }

  static fromBytes(bytes: Uint8Array, SQL: SqlJsStatic): Geocoder {
    return new Geocoder(new SQL.Database(bytes));
  }

  get size(): number {
    const stmt = this.db.prepare('SELECT count(*) AS c FROM addr');
    try {
      stmt.step();
      return Number(stmt.getAsObject().c) || 0;
    } finally {
      stmt.free();
    }
  }

  /** Trova l'indirizzo. Non lancia mai per query vuote: risponde "non_trovato". */
  find(input: AddressQuery | string): GeoResult {
    const q = parseQuery(input);
    const ns = norm(q.street);
    const nn = normNum(q.num);
    const nc = norm(q.city);
    const key = `${ns}|${nn}|${nc}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = this.search(q, ns, nn, nc);
    if (this.cache.size > 5000) this.cache.clear();
    this.cache.set(key, result);
    return result;
  }

  /**
   * Suggerimenti per la ricerca sulla mappa: indirizzi (via+civico) e strade (centroide per comune).
   * Accetta "Via X 12", "Via X" oppure "Via X, Comune".
   */
  suggest(input: string, limit = 8): GeoSuggestion[] {
    const raw = String(input ?? '').trim();
    if (!raw) return [];
    let text = raw;
    let city = '';
    const comma = raw.lastIndexOf(',');
    if (comma > 0) {
      city = raw.slice(comma + 1).trim();
      text = raw.slice(0, comma).trim();
    }
    const { street, num } = splitCivico(text);
    const ns = norm(street);
    const nn = normNum(num);
    const nc = norm(city);
    if (!ns) return [];
    const out = new Map<string, GeoSuggestion>();
    if (nn) {
      const res = this.find({ street, num, city });
      for (const c of res.candidates) {
        out.set(`a:${c.street}|${c.num}|${c.city}`, {
          kind: 'address',
          label: `${titleCaseStreet(c.street)} ${c.num}, ${c.city}`,
          street: c.street,
          num: c.num,
          city: c.city,
          lat: c.lat,
          lon: c.lon,
          conf: c.conf,
        });
      }
    }
    const addStreet = (streetNorm: string, cityName: string, lat: number, lon: number, conf: number) => {
      const key = `s:${streetNorm}|${cityName}`;
      if (out.has(key)) return;
      if (nn && out.size >= limit) return;
      out.set(key, {
        kind: 'street',
        label: `${titleCaseStreet(streetNorm)}, ${cityName}`,
        street: streetNorm,
        num: '',
        city: cityName,
        lat,
        lon,
        conf,
      });
    };
    // match esatto sulla via (aggregato per comune)
    if (!nn) {
      const exact = rowsFrom(
        this.db,
        'SELECT street_norm, city, count(*) AS c, avg(lat) AS lat, avg(lon) AS lon FROM addr WHERE street_norm = ? GROUP BY street_norm, city LIMIT 20',
        [ns],
      ) as unknown as { street_norm: string; city: string; c: number; lat: number; lon: number }[];
      for (const r of exact) {
        if (nc && norm(r.city) !== nc) continue;
        addStreet(r.street_norm, r.city, r.lat, r.lon, 1);
      }
    }
    // FTS5 sulle vie: aggrega per via+comune
    const tokens = ns.split(/s+/).filter((t) => /^[a-z0-9]+$/.test(t));
    if (tokens.length && (!nn || out.size < 3)) {
      const tryFts = (expr: string): RawRow[] =>
        rowsFrom(
          this.db,
          `SELECT a.street_norm, a.city, a.lat, a.lon
           FROM addr_fts JOIN addr a ON a.id = addr_fts.rowid
           WHERE addr_fts MATCH ? AND a.street_norm <> '' ORDER BY bm25(addr_fts) LIMIT 200`,
          [expr],
        );
      let rows: RawRow[] = [];
      try {
        rows = tryFts(tokens.map((t) => `"${t}"*`).join(' AND '));
        if (!rows.length && tokens.length > 1) rows = tryFts(tokens.map((t) => `"${t}"*`).join(' OR '));
      } catch {
        rows = [];
      }
      const agg = new Map<string, { street: string; city: string; n: number; lat: number; lon: number }>();
      for (const r of rows) {
        if (nc && norm(r.city) !== nc) continue;
        const k = `${r.street_norm}|${r.city}`;
        const cur = agg.get(k);
        if (!cur) agg.set(k, { street: r.street_norm, city: r.city, n: 1, lat: r.lat, lon: r.lon });
        else {
          cur.n++;
          cur.lat += r.lat;
          cur.lon += r.lon;
        }
      }
      const ranked = [...agg.values()]
        .map((x) => ({
          ...x,
          lat: x.lat / x.n,
          lon: x.lon / x.n,
          score: diceBigrams(ns, x.street) * (ns === x.street ? 1.03 : 1) + (nc && norm(x.city) === nc ? 0.04 : 0),
        }))
        .filter((x) => x.score >= 0.5)
        .sort((a, b) => b.score - a.score || b.n - a.n || a.street.localeCompare(b.street));
      for (const r of ranked.slice(0, limit)) addStreet(r.street, r.city, r.lat, r.lon, Math.min(0.95, r.score));
    }
    // fallback fuzzy: ogni parola della query deve somigliare a una parola della via (refusi/parziali)
    if (out.size < 3) {
      const qTokens = ns.split(/\s+/).filter(Boolean);
      const candidates: { street: string; score: number }[] = [];
      for (const st of this.allStreets()) {
        const words = st.street.split(' ');
        let sum = 0;
        let ok = true;
        for (const t of qTokens) {
          let best = 0;
          for (const w of words) {
            const sc = w === t ? 1 : w.startsWith(t) || t.startsWith(w) ? 0.95 : diceBigrams(t, w);
            if (sc > best) best = sc;
          }
          if (best < 0.65) {
            ok = false;
            break;
          }
          sum += best;
        }
        if (ok) candidates.push({ street: st.street, score: sum / qTokens.length });
      }
      candidates.sort((a, b) => b.score - a.score || a.street.localeCompare(b.street));
      for (const st of candidates.slice(0, 6)) {
        const rows = rowsFrom(
          this.db,
          'SELECT city, count(*) AS c, avg(lat) AS lat, avg(lon) AS lon FROM addr WHERE street_norm = ? GROUP BY city LIMIT 8',
          [st.street],
        ) as unknown as { city: string; c: number; lat: number; lon: number }[];
        for (const r of rows) {
          if (nc && norm(r.city) !== nc) continue;
          addStreet(st.street, r.city, r.lat, r.lon, 0.7 * st.score);
        }
      }
    }
    return [...out.values()].sort((a, b) => (a.kind === b.kind ? b.conf - a.conf : a.kind === 'address' ? -1 : 1)).slice(0, limit);
  }

  private search(q: { street: string; num: string; city: string }, ns: string, nn: string, nc: string): GeoResult {
    const empty: GeoResult = {
      status: 'non_trovato',
      conf: 0,
      best: null,
      candidates: [],
      query: q,
      key: `${ns}|${nn}|${nc}`,
      normQuery: `${ns}|${nn}|${nc}`,
    };
    if (!ns) return empty;

    const scored = new Map<number, GeoCandidate>();
    const consider = (row: RawRow, conf: number) => {
      const prev = scored.get(row.id);
      if (prev && prev.conf >= conf) return;
      scored.set(row.id, {
        id: row.id,
        street: row.street_norm,
        num: row.num,
        cap: row.cap,
        city: row.city,
        lat: row.lat,
        lon: row.lon,
        conf,
      });
    };

    // 1) match esatto via + civico
    let exactFound = false;
    if (nn) {
      const rows = rowsFrom(
        this.db,
        'SELECT id, street_norm, num, cap, city, lat, lon FROM addr WHERE street_norm = ? AND num = ? LIMIT 20',
        [ns, nn],
      );
      for (const r of rows) {
        const cityOk = !nc || norm(r.city) === nc;
        consider(r, cityOk ? 1 : 0.9);
        if (cityOk) exactFound = true;
      }
      if (exactFound) return this.finish(scored, q, ns, nn, nc);
    }

    // 2) match esatto sulla sola via (senza civico, o come fallback)
    const streetRows = rowsFrom(
      this.db,
      'SELECT id, street_norm, num, cap, city, lat, lon FROM addr WHERE street_norm = ? LIMIT 40',
      [ns],
    );
    for (const r of streetRows) {
      let conf: number;
      if (nn) {
        // stessa via ma civico diverso/assente: al massimo "dubbio"
        conf = r.num === nn ? 1 : 0.78;
        if (r.num !== nn) conf = Math.min(conf, SOGLIA_TROVATO - 0.01);
      } else {
        conf = 0.9; // via esatta, civico non indicato
      }
      if (nc) conf = norm(r.city) === nc ? Math.min(1, conf + 0.03) : Math.max(0, conf - 0.08);
      consider(r, conf);
    }

    // 3) FTS5 con rerank Dice sui bigrammi
    const tokens = ns.split(/\s+/).filter((t) => /^[a-z0-9]+$/.test(t));
    if (tokens.length) {
      const tryFts = (expr: string): RawRow[] =>
        rowsFrom(
          this.db,
          `SELECT a.id, a.street_norm, a.num, a.cap, a.city, a.lat, a.lon
           FROM addr_fts JOIN addr a ON a.id = addr_fts.rowid
           WHERE addr_fts MATCH ? ORDER BY bm25(addr_fts) LIMIT 40`,
          [expr],
        );
      let rows: RawRow[] = [];
      try {
        rows = tryFts(tokens.map((t) => `"${t}"*`).join(' AND '));
        if (!rows.length && tokens.length > 1) rows = tryFts(tokens.map((t) => `"${t}"*`).join(' OR '));
      } catch {
        rows = [];
      }
      for (const r of rows) {
        if (!r.street_norm) continue;
        const dice = diceBigrams(ns, r.street_norm);
        let conf: number;
        if (nn) {
          const numEq = r.num === nn;
          conf = 0.78 * dice + (numEq ? 0.22 : 0);
          if (!numEq) conf = Math.min(conf, SOGLIA_TROVATO - 0.05);
        } else {
          conf = 0.95 * dice;
        }
        if (nc && r.city) {
          if (norm(r.city) === nc) conf = Math.min(1, conf + 0.04);
          else conf = Math.max(0, conf - 0.08);
        }
        if (!nn) conf = Math.min(0.93, conf); // via senza civico: non è un match di civico
        consider(r, conf);
      }
    }

    // 4) fallback fuzzy: refusi che il prefisso FTS non trova
    const bestFts = Math.max(0, ...[...scored.values()].map((c) => c.conf));
    if (bestFts < SOGLIA_TROVATO) {
      for (const st of this.fuzzyStreets(ns)) {
        const rows = rowsFrom(
          this.db,
          'SELECT id, street_norm, num, cap, city, lat, lon FROM addr WHERE street_norm = ? LIMIT 20',
          [st.street],
        );
        for (const r of rows) {
          const dice = diceBigrams(ns, r.street_norm);
          let conf: number;
          if (nn) {
            const numEq = r.num === nn;
            conf = 0.78 * dice + (numEq ? 0.22 : 0);
            if (!numEq) conf = Math.min(conf, SOGLIA_TROVATO - 0.05);
          } else conf = Math.min(0.93, 0.95 * dice);
          if (nc && r.city) conf = norm(r.city) === nc ? Math.min(1, conf + 0.04) : Math.max(0, conf - 0.08);
          consider(r, conf);
        }
      }
    }

    return this.finish(scored, q, ns, nn, nc);
  }

  private allStreets(): { street: string; tokens: string; len: number }[] {
    if (!this.streets) {
      const rows = rowsFrom(this.db, "SELECT street_norm, count(*) AS c FROM addr WHERE street_norm <> '' GROUP BY street_norm", []);
      this.streets = rows.map((r) => ({ street: r.street_norm, tokens: r.street_norm, len: r.street_norm.length }));
    }
    return this.streets;
  }

  private fuzzyStreets(ns: string): { street: string }[] {
    const all = this.allStreets();
    const out: { street: string; score: number }[] = [];
    const tol = Math.max(3, Math.floor(ns.length * 0.35));
    for (const st of all) {
      if (Math.abs(st.len - ns.length) > tol) continue;
      const d = diceBigrams(ns, st.tokens);
      if (d >= 0.6) out.push({ street: st.street, score: d });
    }
    out.sort((a, b) => b.score - a.score || a.street.localeCompare(b.street));
    return out.slice(0, 8);
  }

  private finish(
    scored: Map<number, GeoCandidate>,
    q: { street: string; num: string; city: string },
    ns: string,
    nn: string,
    nc: string,
  ): GeoResult {
    // sotto la soglia di dubbio non sono candidati: "non trovato" senza match (si corregge a mano)
    const all = [...scored.values()]
      .filter((c) => c.conf >= SOGLIA_DUBBIO)
      .sort((a, b) => b.conf - a.conf || a.id - b.id);
    const candidates = all.slice(0, 8);
    const best = candidates[0] ?? null;
    let conf = best ? best.conf : 0;
    if (best) {
      // ambiguità: due candidati quasi a pari merito (stessa via in comuni diversi) → non dichiarare "trovato"
      const second = candidates[1];
      if (
        second &&
        best.conf - second.conf < 0.03 &&
        norm(second.city) !== norm(best.city) &&
        Math.abs(second.lat - best.lat) > 0.002
      ) {
        conf = Math.min(conf, SOGLIA_TROVATO - 0.01);
      }
      best.conf = +conf.toFixed(4);
    }
    const status: GeoStatus = conf >= SOGLIA_TROVATO ? 'found' : conf >= SOGLIA_DUBBIO ? 'dubbio' : 'non_trovato';
    return {
      status,
      conf: +conf.toFixed(4),
      best,
      candidates,
      query: q,
      key: `${ns}|${nn}|${nc}`,
      normQuery: `${ns}|${nn}|${nc}`,
    };
  }

  close(): void {
    this.db.close();
  }
}

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

/** Carica sql.js-fts5 (wasm passato come binary: niente locateFile/CDN). */
export async function getSqlJs(opts: { wasmUrl?: string; wasmBinary?: Uint8Array } = {}): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      let bin = opts.wasmBinary;
      if (!bin) {
        let url = opts.wasmUrl;
        if (!url) {
          const mod = await import('sql.js-fts5/dist/sql-wasm.wasm?url');
          url = mod.default;
        }
        const isUrl = typeof window !== 'undefined' || /^(https?:|blob:|data:|\/)/i.test(url);
        if (isUrl) {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`wasm sql.js non disponibile (${res.status})`);
          bin = new Uint8Array(await res.arrayBuffer());
        } else {
          const fsp = await import('node:fs/promises');
          bin = new Uint8Array(await fsp.readFile(url));
        }
      }
      return initSqlJs({ wasmBinary: bin });
    })();
  }
  return sqlJsPromise;
}

/** Decomprime un gzip (dataset indirizzi compresso lato build). */
export async function gunzipJson(bytes: Uint8Array): Promise<Uint8Array> {
  const DS = (globalThis as { DecompressionStream?: typeof DecompressionStream }).DecompressionStream;
  if (!DS) throw new Error('DecompressionStream non supportato da questo browser');
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new DS('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Scarica il dataset (stessa origine o URL del manifest) e costruisce il Geocoder. */
export async function loadGeocoder(url: string, opts: { wasmUrl?: string; wasmBinary?: Uint8Array; fetchImpl?: typeof fetch } = {}): Promise<Geocoder> {
  const f = opts.fetchImpl ?? fetch;
  const [raw, SQL] = await Promise.all([
    f(url).then(async (r) => {
      if (!r.ok) throw new Error(`Dataset indirizzi non disponibile (${r.status}): ${url}`);
      let bytes: Uint8Array = new Uint8Array(await r.arrayBuffer());
      // alcuni server (o Chromium) decompromono già i .gz con Content-Encoding: gzip
      if (/\.gz$/i.test(url) && bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzipJson(bytes);
      return bytes;
    }),
    getSqlJs({ wasmUrl: opts.wasmUrl, wasmBinary: opts.wasmBinary }),
  ]);
  return Geocoder.fromBytes(raw, SQL);
}

export { norm, normNum, splitCivico, diceBigrams, titleCaseStreet };
