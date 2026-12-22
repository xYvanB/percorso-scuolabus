// Worker del grafo stradale: carica le tile PMTiles (range requests stessa origine) e calcola la matrice.
import { loadGraphFromUrl, matrix, type BBox, type Graph, type NetProgress } from './net';

let graph: Graph | null = null;
let abort: AbortController | null = null;

interface LoadMsg {
  type: 'load';
  url: string;
  bbox: BBox;
}
interface MatrixMsg {
  type: 'matrix';
  points: { lat: number; lon: number }[];
  coef: number;
}
type InMsg = LoadMsg | MatrixMsg | { type: 'cancel' };

const post = (msg: unknown, transfer?: Transferable[]) => (self as unknown as Worker).postMessage(msg, transfer ?? []);

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'cancel') {
      abort?.abort();
      return;
    }
    if (msg.type === 'load') {
      abort = new AbortController();
      graph = await loadGraphFromUrl(msg.url, msg.bbox, {
        signal: abort.signal,
        onProgress: (progress: NetProgress) => post({ type: 'progress', progress }),
      });
      post({ type: 'ready', nodes: graph.n });
      return;
    }
    if (msg.type === 'matrix') {
      if (!graph) {
        post({ type: 'error', message: 'grafo non caricato' });
        return;
      }
      abort = new AbortController();
      const out = matrix(graph, msg.points, {
        coef: msg.coef,
        signal: abort.signal,
        onProgress: (done, total) => post({ type: 'progress', progress: { phase: 'matrix', done, total } }),
      });
      post(
        { type: 'matrix', snaps: out.snaps, dist: out.dist.buffer, time: out.time.buffer },
        [out.dist.buffer, out.time.buffer],
      );
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message !== 'annullato') post({ type: 'error', message });
  }
};
