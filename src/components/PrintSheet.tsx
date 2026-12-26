import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Scenario } from '../core/export';
import type { DirResultsMap } from '../core/print-types';
import { fmtDur, fmtKm, fmtTime } from '../core/format';
import { kidsText, type NameMode } from '../core/names';

export interface PrintSheetProps {
  scenario: Scenario;
  results: DirResultsMap;
  regionName: string;
  mapImage: string | null;
  /** nomi completi, solo iniziali o solo numero di bambini */
  nameMode?: NameMode;
  /** mostra ♿ accanto ai bambini in carrozzina */
  showWc?: boolean;
}

/** Foglio di marcia stampabile: portale dentro #print-root (vedi PrintSheet.astro + print.css). */
export default function PrintSheet({ scenario, results, regionName, mapImage, nameMode = 'full', showWc = true }: PrintSheetProps) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setRoot(document.getElementById('print-root'));
  }, []);
  if (!root) return null;
  const computedAt = new Date().toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  const dirs: { dir: 'andata' | 'ritorno'; label: string }[] = [
    { dir: 'andata', label: 'Andata' },
    { dir: 'ritorno', label: 'Ritorno' },
  ];

  return createPortal(
    <div className="print-doc">
      {dirs.map(({ dir, label }) => {
        const dr = results[dir];
        if (!dr || !dr.sched.routes.length) return null;
        return (
          <section key={dir} className="print-direction">
            {dr.sched.routes.map((r, ri) => (
              <article key={`${dir}-${r.vehicleId}`} className="print-route">
                <header className="print-head">
                  <div>
                    <h1>Foglio di marcia — {label}</h1>
                    <p className="print-sub">
                      {regionName || 'Servizio scuolabus'} · {scenario.school.name}
                    </p>
                  </div>
                  <div className="print-meta">
                    <div>
                      <strong>{r.vehicleName}</strong> ({r.seats}/{r.seatsCap} posti, {r.wc}/{r.wcCap} carrozzine)
                    </div>
                    <div>
                      Partenza <strong>{fmtTime(r.startMin)}</strong> · Arrivo <strong>{fmtTime(r.endMin)}</strong> ·{' '}
                      {fmtKm(r.distM)} · {fmtDur(r.durationSec)}
                    </div>
                  </div>
                </header>
                {ri === 0 && dir === 'andata' && mapImage && (
                  <figure className="print-map">
                    <img src={mapImage} alt={`Mappa dei percorsi (${label})`} />
                    <figcaption>
                      © OpenStreetMap contributors · ODbL 1.0 · openstreetmap.org/copyright · Protomaps — percorsi
                      ottimizzati con euristica
                    </figcaption>
                  </figure>
                )}
                <table className="print-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Orario</th>
                      <th>Tappa</th>
                      <th>Bambini</th>
                      <th>Min a bordo</th>
                      <th>Firma</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.stops.map((s) => (
                      <tr key={s.stop}>
                        <td>{s.order}</td>
                        <td>{fmtTime(s.arriveMin)}</td>
                        <td>{s.label}</td>
                        <td>{kidsText(s.kids, nameMode, showWc)}</td>
                        <td>{Math.round(s.rideSec / 60)}′</td>
                        <td className="print-sign" />
                      </tr>
                    ))}
                  </tbody>
                </table>
                {dr.sched.unserved.length > 0 && ri === dr.sched.routes.length - 1 && (
                  <p className="print-note">
                    Non serviti in questa direzione: {dr.sched.unserved.map((u) => u.label).join('; ')}
                  </p>
                )}
                <footer className="print-foot">
                  <span>© OpenStreetMap contributors · ODbL 1.0 · openstreetmap.org/copyright · Protomaps</span>
                  <span>
                    Calcolato il {computedAt} · {fmtKm(dr.sched.distM)} · percorsi ottimizzati con euristica
                  </span>
                </footer>
              </article>
            ))}
          </section>
        );
      })}
    </div>,
    root,
  );
}
