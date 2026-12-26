// Worker del grafo stradale: carica le tile PMTiles (range requests stessa origine), calcola matrice e
// geometrie dei percorsi (Dijkstra con predecessori) riusando lo stesso grafo.
import { loadGraphFromUrls, matrix, computePaths, type BBox, type Graph, type NetProgress, type Snap } from './net';

let graph: Graph | null = null;
let snaps: (Snap | null)[] = [];
let abort: AbortController | null = null;

interface LoadMsg {
  type: 'load';
  url?: string;
  urls?: string[];
  bbox: BBox;
}
interface MatrixMsg {
  type: 'matrix';
  id: number;
  points: { lat: number; lon: number }[];
  coef: number;
}
interface PathsMsg {
  type: 'paths';
  id: number;
  legs: { from: number; to: number }[];
}
type InMsg = LoadMsg | MatrixMsg | PathsMsg | { type: 'cancel' };

const post = (msg: unknown, transfer?: Transferable[]) => (self as unknown as Worker).postMessage(msg, transfer ?? []);
const progress = (p: NetProgress) => post({ type: 'progress', progress: p });

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'cancel') {
      abort?.abort();
      return;
    }
    if (msg.type === 'load') {
      abort = new AbortController();
      const urls = msg.urls?.length ? msg.urls : msg.url ? [msg.url] : [];
      graph = await loadGraphFromUrls(urls, msg.bbox, { signal: abort.signal, onProgress: progress });
      post({ type: 'ready', nodes: graph.n });
      return;
    }
    if (msg.type === 'matrix') {
      if (!graph) {
        post({ type: 'error', id: msg.id, message: 'grafo non caricato' });
        return;
      }
      abort = new AbortController();
      const out = matrix(graph, msg.points, {
        coef: msg.coef,
        signal: abort.signal,
        onProgress: (done, total) => progress({ phase: 'matrix', done, total }),
      });
      snaps = out.snaps;
      post({ type: 'matrix', id: msg.id, snaps: out.snaps, dist: out.dist.buffer, time: out.time.buffer }, [
        out.dist.buffer,
        out.time.buffer,
      ]);
      return;
    }
    if (msg.type === 'paths') {
      if (!graph) {
        post({ type: 'error', id: msg.id, message: 'grafo non caricato' });
        return;
      }
      abort = new AbortController();
      const out = computePaths(graph, snaps, msg.legs, {
        signal: abort.signal,
        onProgress: (done, total) => progress({ phase: 'paths', done, total }),
      });
      post({ type: 'paths', id: msg.id, offsets: out.offsets.buffer, coords: out.coords.buffer }, [
        out.offsets.buffer,
        out.coords.buffer,
      ]);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (message !== 'annullato') post({ type: 'error', id: 'id' in msg ? msg.id : undefined, message });
  }
};
