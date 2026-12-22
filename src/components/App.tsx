import { useEffect, useState } from 'react';

// Isola React dell'app: in fase 1 è solo lo scheletro delle sezioni.
export default function App() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <div>
      <h1>Percorso Scuolabus</h1>
      <div className="card">
        <p>
          App in costruzione. <span className="badge ok">{ready ? 'React attivo' : '...'}</span>
        </p>
      </div>
    </div>
  );
}
