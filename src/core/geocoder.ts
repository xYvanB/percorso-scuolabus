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
  query: { street: string; num: string; city: string; cap: string };
  /** chiave stabile per la cache correzioni: solo indirizzo normalizzato, mai nomi */
  key: string;
  /** query normalizzata, es. "via roma|12a|biella" */
  normQuery: string;
}

export interface GeoSuggestion {
  kind: 'address' | 'street' | 'place';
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

/** Distanza approssimata in km (equirettangolare: sufficiente per ordinare/misurare a scala locale). */
function distKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * 111.32;
  const dLon = (lon2 - lon1) * 111.32 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

export function addressKey(q: AddressQuery | string): string {
  const p = parseQuery(q);
  return `${norm(p.street)}|${normNum(p.num)}|${norm(p.city)}`;
}

/** CAP normalizzato: 5 cifre, '' se assente/placeholder (nel dataset i CAP mancanti sono '00000' o ''). */
export function normCap(cap: unknown): string {
  const d = String(cap ?? '').replace(/\D/g, '');
  if (d.length !== 5 || d === '00000') return '';
  return d;
}

export function parseQuery(input: AddressQuery | string): { street: string; num: string; city: string; cap: string } {
  if (typeof input === 'string') {
    let s = input.trim();
    let city = '';
    let cap = '';
    // "Via Roma 12, Biella" → la parte dopo l'ultima virgola è il comune se il resto ha già un civico o una via;
    // "Via Roma 12, 13900 Biella" → la parte dopo la virgola porta anche il CAP
    const comma = s.lastIndexOf(',');
    if (comma > 0) {
      const tail = s.slice(comma + 1).trim();
      const head = s.slice(0, comma).trim();
      const withCap = /^(\d{5})(?:[\s,-]+(.*))?$/.exec(tail);
      if (withCap && /\d|\s/.test(head)) {
        cap = withCap[1];
        city = (withCap[2] || '').trim();
        s = head;
      } else if (tail && !/\d/.test(tail) && /\d|\s/.test(head)) {
        city = tail;
        s = head;
      }
    }
    const { street, num } = splitCivico(s);
    return { street, num, city, cap };
  }
  return {
    street: String(input.street ?? '').trim(),
    num: String(input.num ?? '').trim(),
    city: String(input.city ?? '').trim(),
    cap: String(input.cap ?? '').trim(),
  };
}

interface RawRow {
  id: number;
  street_norm: string;
  num: string;
  cap: string;
  city: string;
  comune?: string;
  lat: number;
  lon: number;
}

interface PlaceRow {
  name: string;
  name_norm: string;
  kind: string;
  comune: string;
  is_comune: number;
  lat: number;
  lon: number;
}

interface CityContext {
  nc: string;
  exactPlaces: PlaceRow[];
  resolved: PlaceRow[];
  municipality: boolean;
  /** ok = il comune/località dichiarato è compatibile col candidato; dist = km dal luogo richiesto */
  match: (cityName: string, comuneName: string | undefined, lat: number, lon: number) => { ok: boolean; exact: boolean; dist: number };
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
  private places: PlaceRow[] | null = null;
  private comuneColumn: boolean | null = null;

  constructor(db: Database) {
    this.db = db;
  }

  /** La colonna addr.comune esiste solo nei dataset rigenerati (fallback '' per dataset vecchi/fixture). */
  private hasComune(): boolean {
    if (this.comuneColumn === null) {
      try {
        const cols = rowsFrom(this.db, 'PRAGMA table_info(addr)', []) as unknown as { name: string }[];
        this.comuneColumn = cols.some((c) => c.name === 'comune');
      } catch {
        this.comuneColumn = false;
      }
    }
    return this.comuneColumn;
  }

  private allPlaces(): PlaceRow[] {
    if (!this.places) {
      try {
        this.places = rowsFrom(this.db, 'SELECT name, name_norm, kind, comune, is_comune, lat, lon FROM places', []) as unknown as PlaceRow[];
      } catch {
        this.places = [];
      }
    }
    return this.places;
  }

  /** Risolve il nome di comune/frazione scritto dall'utente in luoghi noti (esatto, poi refusi/parziali). */
  private resolvePlaces(nc: string): PlaceRow[] {
    if (!nc) return [];
    const all = this.allPlaces();
    if (!all.length) return [];
    const exact = all.filter((p) => p.name_norm === nc);
    if (exact.length) return exact;
    const qt = nc.split(/\s+/).filter(Boolean);
    if (!qt.length) return [];
    const scored: { p: PlaceRow; s: number }[] = [];
    for (const p of all) {
      const pt = p.name_norm.split(/\s+/).filter(Boolean);
      let sum = 0;
      let ok = true;
      for (const t of qt) {
        let best = 0;
        for (const w of pt) {
          const sc = w === t ? 1 : w.startsWith(t) || t.startsWith(w) ? 0.92 : diceBigrams(t, w);
          if (sc > best) best = sc;
        }
        if (best < 0.72) {
          ok = false;
          break;
        }
        sum += best;
      }
      if (!ok) continue;
      const whole = diceBigrams(nc, p.name_norm);
      scored.push({ p, s: 0.75 * (sum / qt.length) + 0.25 * whole });
    }
    if (!scored.length) return [];
    scored.sort((a, b) => b.s - a.s || a.p.name.length - b.p.name.length);
    const best = scored[0].s;
    return scored
      .filter((x) => x.s >= Math.max(0.68, best - 0.06))
      .slice(0, 6)
      .map((x) => x.p);
  }

  private cityContext(nc: string): CityContext | null {
    if (!nc) return null;
    const resolved = this.resolvePlaces(nc);
    const exactPlaces = resolved.filter((p) => p.name_norm === nc);
    const qt = nc.split(/\s+/).filter(Boolean);
    const municipality = resolved.some((p) => p.name_norm === nc && Number(p.is_comune) === 1);
    const match: CityContext['match'] = (cityName, comuneName, lat, lon) => {
      const cn = norm(cityName);
      if (cn && cn === nc) return { ok: true, exact: true, dist: 0 };
      if (cn) {
        const ct = cn.split(/\s+/).filter(Boolean);
        // «Bazzano» vale anche per «Costa di Bazzano» (la località scritta è parte del nome del centro)
        if (qt.length && qt.every((t) => ct.includes(t))) return { ok: true, exact: false, dist: 0 };
      }
      const cm = norm(comuneName);
      if (cm) {
        if (cm === nc) return { ok: true, exact: false, dist: 0 };
        if (municipality && exactPlaces.some((p) => norm(p.comune) === cm)) return { ok: true, exact: false, dist: 0 };
      }
      let dist = Infinity;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        for (const p of resolved) {
          const d = distKm(lat, lon, p.lat, p.lon);
          if (d < dist) dist = d;
        }
      }
      return { ok: false, exact: false, dist };
    };
    return { nc, exactPlaces, resolved, municipality, match };
  }

  /**
   * CAP come segnale di coerenza: se sia il file sia l'indice hanno il CAP, un CAP diverso declassa il
   * candidato a «da confermare» (CAP sbagliato o civico in un'altra frazione), uno uguale lo premia.
   * Dataset senza CAP (quelli attuali: le tile Protomaps non li portano) → nessun effetto.
   */
  private applyCap(base: number, cap: string, candCap: string): number {
    if (!cap) return base;
    const cc = normCap(candCap);
    if (!cc) return base;
    if (cc === cap) return Math.min(1, base + 0.03);
    return Math.max(0, base - 0.25);
  }

  /** Adatta la confidenza al comune/località dichiarato: match esatto premia, luogo lontano declassa a dubbio. */
  private applyCity(base: number, ctx: CityContext | null, cityName: string, comuneName: string | undefined, lat: number, lon: number): number {
    if (!ctx) return base;
    const m = ctx.match(cityName, comuneName, lat, lon);
    if (m.ok) return Math.min(1, base + (m.exact ? 0.04 : 0.02));
    if (Number.isFinite(m.dist)) {
      // entro ~3,5 km il luogo dichiarato e il candidato sono ancora «la stessa zona» (frazioni sparse):
      // penalità lieve; oltre, il candidato è chiaramente in un altro paese → dubbio/non trovato.
      let pen: number;
      if (m.dist <= 0.4) pen = 0;
      else if (m.dist <= 3.5) pen = 0.02 + (m.dist - 0.4) * 0.03;
      else pen = 0.113 + (m.dist - 3.5) * 0.35;
      pen = Math.min(0.6, pen);
      return Math.max(0, base - pen);
    }
    // comune indicato ma sconosciuto al dataset: mai dichiarare «trovato» altrove in silenzio
    return Math.max(0, base - 0.25);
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
    const cap = normCap(q.cap);
    const key = `${ns}|${nn}|${nc}${cap ? `|${cap}` : ''}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = this.search(q, ns, nn, nc, cap);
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
    const q = parseQuery(raw);
    const { street, num, city } = q;
    const ns = norm(street);
    const nn = normNum(num);
    const nc = norm(city);
    const ctx = this.cityContext(nc);
    const out = new Map<string, GeoSuggestion>();
    const placeMatches = ctx ? ctx.exactPlaces : nc ? [] : this.resolvePlaces(ns).filter((p) => p.name_norm === ns);
    const addPlaceSuggestions = () => {
      for (const p of placeMatches.slice(0, 3)) {
        const label = p.comune && norm(p.comune) !== p.name_norm ? `${p.name}, ${p.comune}` : p.name;
        out.set(`p:${p.name_norm}|${p.lat.toFixed(4)}|${p.lon.toFixed(4)}`, {
          kind: 'place',
          label,
          street: '',
          num: '',
          city: p.name,
          lat: p.lat,
          lon: p.lon,
          conf: 1,
        });
      }
    };
    if (!ns) {
      addPlaceSuggestions();
      return [...out.values()].slice(0, limit);
    }
    const comuneSel = this.hasComune() ? 'comune' : "'' AS comune";
    if (nn) {
      const res = this.find({ street, num, city, cap: q.cap });
      for (const c of res.candidates) {
        if (!c.street) continue;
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
    const rank = (k: GeoSuggestion['kind']) => (k === 'address' ? 0 : k === 'place' ? 1 : 2);
    // match esatto sulla via (aggregato per comune)
    if (!nn) {
      const exact = rowsFrom(
        this.db,
        `SELECT street_norm, city, ${comuneSel}, count(*) AS c, avg(lat) AS lat, avg(lon) AS lon
         FROM addr WHERE street_norm = ? GROUP BY street_norm, city${this.hasComune() ? ', comune' : ''} LIMIT 20`,
        [ns],
      ) as unknown as { street_norm: string; city: string; comune?: string; c: number; lat: number; lon: number }[];
      for (const r of exact) {
        const conf = this.applyCity(1, ctx, r.city, r.comune, r.lat, r.lon);
        if (conf >= SOGLIA_DUBBIO) addStreet(r.street_norm, r.city, r.lat, r.lon, conf);
      }
    }
    // FTS5 sulle vie: aggrega per via+comune
    const tokens = ns.split(/\s+/).filter((t) => /^[a-z0-9]+$/.test(t));
    if (tokens.length && (!nn || out.size < 3)) {
      const tryFts = (expr: string): RawRow[] =>
        rowsFrom(
          this.db,
          `SELECT a.street_norm, a.city, ${this.hasComune() ? 'a.comune' : "'' AS comune"}, a.lat, a.lon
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
      const agg = new Map<string, { street: string; city: string; comune: string; n: number; lat: number; lon: number }>();
      for (const r of rows) {
        const k = `${r.street_norm}|${r.city}`;
        const cur = agg.get(k);
        if (!cur) agg.set(k, { street: r.street_norm, city: r.city, comune: r.comune || '', n: 1, lat: r.lat, lon: r.lon });
        else {
          cur.n++;
          cur.lat += r.lat;
          cur.lon += r.lon;
        }
      }
      const ranked = [...agg.values()]
        .map((x) => {
          const lat = x.lat / x.n;
          const lon = x.lon / x.n;
          let score = diceBigrams(ns, x.street) * (ns === x.street ? 1.03 : 1);
          if (ctx) {
            const m = ctx.match(x.city, x.comune, lat, lon);
            if (m.ok) score += m.exact ? 0.04 : 0.03;
            else if (Number.isFinite(m.dist)) score -= m.dist <= 3.5 ? (m.dist - 0.4) * 0.03 : 0.1 + (m.dist - 3.5) * 0.3;
            else score -= 0.2;
          }
          return { ...x, lat, lon, score };
        })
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
          `SELECT city, ${comuneSel}, count(*) AS c, avg(lat) AS lat, avg(lon) AS lon FROM addr WHERE street_norm = ? GROUP BY city${this.hasComune() ? ', comune' : ''} LIMIT 8`,
          [st.street],
        ) as unknown as { city: string; comune?: string; c: number; lat: number; lon: number }[];
        for (const r of rows) {
          let conf = 0.7 * st.score;
          if (ctx) {
            const m = ctx.match(r.city, r.comune, r.lat, r.lon);
            if (m.ok) conf += m.exact ? 0.04 : 0.03;
            else if (Number.isFinite(m.dist)) conf -= m.dist <= 3.5 ? (m.dist - 0.4) * 0.03 : 0.1 + (m.dist - 3.5) * 0.3;
            else conf -= 0.1;
          }
          if (conf >= 0.45) addStreet(st.street, r.city, r.lat, r.lon, conf);
        }
      }
    }
    addPlaceSuggestions();
    return [...out.values()].sort((a, b) => rank(a.kind) - rank(b.kind) || b.conf - a.conf).slice(0, limit);
  }

  private search(
    q: { street: string; num: string; city: string; cap: string },
    ns: string,
    nn: string,
    nc: string,
    cap: string,
  ): GeoResult {
    const suffix = cap ? `|${cap}` : '';
    const empty: GeoResult = {
      status: 'non_trovato',
      conf: 0,
      best: null,
      candidates: [],
      query: q,
      key: `${ns}|${nn}|${nc}${suffix}`,
      normQuery: `${ns}|${nn}|${nc}${suffix}`,
    };
    if (!ns) return empty;
    const ctx = this.cityContext(nc);
    const comuneSel = this.hasComune() ? 'comune' : "'' AS comune";

    const scored = new Map<number, GeoCandidate>();
    const consider = (row: RawRow, base: number) => {
      let conf = this.applyCity(base, ctx, row.city, row.comune, row.lat, row.lon);
      conf = this.applyCap(conf, cap, row.cap);
      if (!nn) conf = Math.min(0.93, conf); // via senza civico: non è un match di civico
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
        `SELECT id, street_norm, num, cap, city, ${comuneSel}, lat, lon FROM addr WHERE street_norm = ? AND num = ? LIMIT 20`,
        [ns, nn],
      );
      for (const r of rows) {
        const cityOk = !ctx || ctx.match(r.city, r.comune, r.lat, r.lon).ok;
        consider(r, 1);
        if (cityOk) exactFound = true;
      }
      if (exactFound) return this.finish(scored, q, ns, nn, nc, cap);
    }

    // 2) match esatto sulla sola via (senza civico, o come fallback)
    const streetRows = rowsFrom(
      this.db,
      `SELECT id, street_norm, num, cap, city, ${comuneSel}, lat, lon FROM addr WHERE street_norm = ? LIMIT 40`,
      [ns],
    );
    for (const r of streetRows) {
      let conf: number;
      if (nn) {
        conf = r.num === nn ? 1 : Math.min(0.78, SOGLIA_TROVATO - 0.01);
      } else {
        conf = 0.9; // via esatta, civico non indicato
      }
      consider(r, conf);
    }

    // 3) FTS5 con rerank Dice sui bigrammi
    const tokens = ns.split(/\s+/).filter((t) => /^[a-z0-9]+$/.test(t));
    if (tokens.length) {
      const tryFts = (expr: string): RawRow[] =>
        rowsFrom(
          this.db,
          `SELECT a.id, a.street_norm, a.num, a.cap, a.city, ${this.hasComune() ? 'a.comune' : "'' AS comune"}, a.lat, a.lon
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
          conf = Math.min(0.93, 0.95 * dice);
        }
        consider(r, conf);
      }
    }

    // 4) fallback fuzzy: refusi che il prefisso FTS non trova
    const bestFts = Math.max(0, ...[...scored.values()].map((c) => c.conf));
    if (bestFts < SOGLIA_TROVATO) {
      for (const st of this.fuzzyStreets(ns)) {
        const rows = rowsFrom(
          this.db,
          `SELECT id, street_norm, num, cap, city, ${comuneSel}, lat, lon FROM addr WHERE street_norm = ? LIMIT 20`,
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
          consider(r, conf);
        }
      }
    }

    // 5) il comune dichiarato esiste ma la via è stata trovata solo altrove (o non c'è):
    //    aggiunge il centro del luogo come candidato (poi si trascina sulla mappa)
    if (ctx && ctx.exactPlaces.length) {
      const addrCands = [...scored.values()].filter((c) => c.street);
      const bestAddrCand = addrCands.reduce<GeoCandidate | null>((best, c) => (!best || c.conf > best.conf ? c : best), null);
      const bestAddr = bestAddrCand?.conf ?? 0;
      const anyFound = [...scored.values()].some((c) => c.conf >= SOGLIA_TROVATO);
      const bestCityOk = bestAddrCand ? ctx.match(bestAddrCand.city, undefined, bestAddrCand.lat, bestAddrCand.lon).ok : false;
      if (addrCands.length && !anyFound && !bestCityOk && bestAddr >= SOGLIA_DUBBIO && bestAddr < SOGLIA_TROVATO) {
        let synthId = -1000;
        const placeConf = Math.min(0.83, Math.max(0.66, bestAddr + 0.02));
        for (const p of ctx.exactPlaces.slice(0, 2)) {
          const close = [...scored.values()].some((c) => distKm(c.lat, c.lon, p.lat, p.lon) < 0.3);
          if (close) continue;
          scored.set(synthId, {
            id: synthId--,
            street: '',
            num: '',
            cap: '',
            city: p.name,
            lat: p.lat,
            lon: p.lon,
            conf: placeConf,
          });
        }
      }
    }

    return this.finish(scored, q, ns, nn, nc, cap);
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
    q: { street: string; num: string; city: string; cap: string },
    ns: string,
    nn: string,
    nc: string,
    cap: string,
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
      key: `${ns}|${nn}|${nc}${cap ? `|${cap}` : ''}`,
      normQuery: `${ns}|${nn}|${nc}${cap ? `|${cap}` : ''}`,
    };
  }

  close(): void {
    this.db.close();
  }
}

/** Interfaccia minima usata dall'app per interrogare una o più aree. */
export interface GeoIndex {
  find(input: AddressQuery | string): GeoResult;
  suggest(input: string, limit?: number): GeoSuggestion[];
}

/**
 * Geocoder su più aree contemporaneamente (es. Neviano + Traversetolo): interroga tutti gli indici
 * e restituisce il match migliore, con i candidati di tutte le aree. Utile perché i confini dei
 * dataset non coincidono con quelli dei comuni serviti dallo scuolabus.
 */
export class MultiGeocoder implements GeoIndex {
  readonly geocoders: Geocoder[];

  constructor(geocoders: Geocoder[]) {
    this.geocoders = geocoders;
  }

  get size(): number {
    return this.geocoders.reduce((n, g) => n + g.size, 0);
  }

  find(input: AddressQuery | string): GeoResult {
    const results = this.geocoders.map((g) => g.find(input));
    const first = results[0] ?? {
      status: 'non_trovato' as const,
      conf: 0,
      best: null,
      candidates: [],
      query: parseQuery(input),
      key: '',
      normQuery: '',
    };
    const merged = new Map<string, GeoCandidate>();
    for (const r of results) {
      for (const c of r.candidates) {
        const k = `${c.street}|${c.num}|${c.city}|${c.lat.toFixed(5)}|${c.lon.toFixed(5)}`;
        const prev = merged.get(k);
        if (!prev || c.conf > prev.conf) merged.set(k, { ...c });
      }
    }
    const candidates = [...merged.values()]
      .filter((c) => c.conf >= SOGLIA_DUBBIO)
      .sort((a, b) => b.conf - a.conf || a.city.localeCompare(b.city) || a.id - b.id)
      .slice(0, 8);
    let conf = candidates[0]?.conf ?? 0;
    // stesso punteggio ma luoghi diversi (comuni diversi): non dichiarare «trovato» in silenzio
    const second = candidates[1];
    if (second && candidates[0].conf - second.conf < 0.03 && Math.abs(second.lat - candidates[0].lat) > 0.002) {
      conf = Math.min(conf, SOGLIA_TROVATO - 0.01);
    }
    const best = candidates[0] ?? null;
    if (best) best.conf = +conf.toFixed(4);
    const status: GeoStatus = conf >= SOGLIA_TROVATO ? 'found' : conf >= SOGLIA_DUBBIO ? 'dubbio' : 'non_trovato';
    return {
      status,
      conf: +conf.toFixed(4),
      best,
      candidates,
      query: first.query,
      key: first.key,
      normQuery: first.normQuery,
    };
  }

  suggest(input: string, limit = 8): GeoSuggestion[] {
    const out = new Map<string, GeoSuggestion>();
    for (const g of this.geocoders) {
      for (const s of g.suggest(input, limit)) {
        const k = `${s.kind}|${s.label}|${s.lat.toFixed(4)}|${s.lon.toFixed(4)}`;
        if (!out.has(k)) out.set(k, s);
      }
    }
    const rank = (k: GeoSuggestion['kind']) => (k === 'address' ? 0 : k === 'place' ? 1 : 2);
    return [...out.values()]
      .sort((a, b) => rank(a.kind) - rank(b.kind) || b.conf - a.conf)
      .slice(0, limit);
  }

  close(): void {
    for (const g of this.geocoders) g.close();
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
