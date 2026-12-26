import { useEffect, useMemo, useState } from 'react';
import { loadGeocoder, Geocoder, type GeoResult } from '../core/geocoder';
import { loadRegions, dataUrl, type RegionInfo } from '../core/regions';

interface SampleRow {
  nome: string;
  via: string;
  civico: string;
  comune: string;
  atteso: { lat: number; lon: number };
}

function distM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const dLat = (b.lat - a.lat) * 111320;
  const dLon = (b.lon - a.lon) * 111320 * Math.cos(((a.lat + b.lat) / 2 * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}

export default function Playground() {
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [regionId, setRegionId] = useState('');
  const [geo, setGeo] = useState<Geocoder | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [sample, setSample] = useState<SampleRow[]>([]);
  const [query, setQuery] = useState('Via Prova 12/A');
  const [single, setSingle] = useState<GeoResult | null>(null);

  useEffect(() => {
    document.getElementById('playground-fallback')?.remove();
    // ritarda il fetch del dataset dopo il primo paint: il contenuto iniziale è già leggibile
    // (LCP/FCP immediati) e il caricamento pesante non blocca il rendering.
    const t = setTimeout(() => {
      loadRegions()
        .then((r) => {
          setRegions(r);
          if (r.length) setRegionId(r[0].id);
        })
        .catch((e) => setErr(String(e.message || e)));
    }, 600);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!regionId) return;
    const region = regions.find((r) => r.id === regionId);
    if (!region) return;
    let cancelled = false;
    setLoading(true);
    setErr('');
    setGeo(null);
    setSample([]);
    loadGeocoder(dataUrl(region.addr))
      .then(async (g) => {
        if (cancelled) return;
        setGeo(g);
        try {
          const res = await fetch(dataUrl(`data/prova-30-${region.id}.json`));
          if (res.ok) {
            const json = await res.json();
            if (!cancelled) setSample(json.righe || []);
          }
        } catch {
          /* tabella di prova opzionale */
        }
      })
      .catch((e) => !cancelled && setErr(String(e.message || e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [regionId, regions]);

  const results = useMemo(() => {
    if (!geo || !sample.length) return [];
    return sample.map((row) => ({
      row,
      res: geo.find({ street: row.via, num: row.civico, city: row.comune }),
    }));
  }, [geo, sample]);

  const summary = useMemo(() => {
    const found = results.filter((r) => r.res.status === 'found').length;
    const dubbio = results.filter((r) => r.res.status === 'dubbio').length;
    const none = results.filter((r) => r.res.status === 'non_trovato').length;
    const near = results.filter(
      (r) => r.res.best && distM(r.res.best, r.row.atteso) < 80,
    ).length;
    return { found, dubbio, none, near };
  }, [results]);

  function tryQuery() {
    if (!geo) return;
    setSingle(geo.find(query));
  }

  return (
    <div className="playground-wrap">
      <h1>Playground geocoding</h1>
      <p className="muted">
        Indice civici locale (sql.js + FTS5) nel browser. Nessuna richiesta: i dati arrivano dal manifest
        <code> data/regions.json</code>.
      </p>
      <div className="card">
        <div className="row">
          <div className="field">
            <label htmlFor="pg-region">Area</label>
            <select id="pg-region" value={regionId} onChange={(e) => setRegionId(e.target.value)}>
              {regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nome} ({r.civici} civici, {Math.round(r.quotaVia * 100)}% con via)
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="pg-q">Indirizzo</label>
            <input
              id="pg-q"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && tryQuery()}
              placeholder="Via Prova 12/A, Comune"
              style={{ minWidth: 280 }}
            />
          </div>
          <button className="btn" type="button" onClick={tryQuery} disabled={!geo}>
            Cerca
          </button>
        </div>
        {loading && <p role="status">Caricamento indice indirizzi…</p>}
        {err && <p role="alert" className="badge err">{err}</p>}
        {single && (
          <div aria-live="polite">
            <p>
              <span className={`badge ${single.status === 'found' ? 'ok' : single.status === 'dubbio' ? 'warn' : 'err'}`}>
                {single.status}
              </span>{' '}
              conf {single.conf.toFixed(2)}
              {single.best && (
                <>
                  {' '}→ {single.best.street} {single.best.num}, {single.best.city} ({single.best.lat.toFixed(5)},{' '}
                  {single.best.lon.toFixed(5)})
                </>
              )}
            </p>
            {single.candidates.length > 1 && (
              <ul className="small">
                {single.candidates.slice(1).map((c) => (
                  <li key={c.id}>
                    {c.street} {c.num}, {c.city} — conf {c.conf.toFixed(2)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {sample.length > 0 && (
        <div className="card">
          <h2>Tabella di prova: 30 indirizzi di {sample[0].comune}</h2>
          <p className="muted small">
            Nomi bambini finti, vie e civici reali del campione. Esito:{' '}
            <strong>{summary.found}</strong> trovati, {summary.dubbio} dubbi, {summary.none} non trovati ·{' '}
            {summary.near} entro 80 m dalla posizione OSM attesa.
          </p>
          <table>
            <thead>
              <tr>
                <th>Bambino</th>
                <th>Indirizzo</th>
                <th>Esito</th>
                <th>Conf.</th>
                <th>Match</th>
                <th>Scarto</th>
              </tr>
            </thead>
            <tbody>
              {results.map(({ row, res }) => (
                <tr key={row.nome}>
                  <td>{row.nome}</td>
                  <td>
                    {row.via} {row.civico}, {row.comune}
                  </td>
                  <td>
                    <span className={`badge ${res.status === 'found' ? 'ok' : res.status === 'dubbio' ? 'warn' : 'err'}`}>
                      {res.status}
                    </span>
                  </td>
                  <td>{res.conf.toFixed(2)}</td>
                  <td>{res.best ? `${res.best.street} ${res.best.num}, ${res.best.city}` : '—'}</td>
                  <td>{res.best ? `${Math.round(distM(res.best, row.atteso))} m` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
