import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  FIELDS,
  autoDetectMapping,
  buildChildren,
  childrenErrors,
  presetHeaders,
  previewRows,
  validChildren,
  type ChildRecord,
  type FieldKey,
  type Mapping,
  type SheetData,
  type WorkbookData,
} from '../core/importer';
import {
  dataUrl,
  loadRegions,
  unionBbox,
  type RegionInfo,
} from '../core/regions';
import {
  loadGeocoder,
  MultiGeocoder,
  type GeoCandidate,
  type GeoIndex,
  type GeoResult,
  type GeoSuggestion,
} from '../core/geocoder';
import { NetSession, type MatrixOutput } from '../core/net';
import type { HeaderMode } from '../core/workbook';
import { ctxFromInput, solve } from '../core/solver';
import { schedule as buildSchedule, REASON_LABEL, type ScheduleResult, type UnservedStop } from '../core/schedule';
import type {
  Direction,
  Kid,
  Matrix,
  RoutePlan,
  School,
  SolveLock,
  SolveParams,
  SolveResult,
  SolveVehicle,
  Stop,
  Vehicle,
} from '../core/types';
import { DEFAULT_PARAMS } from '../core/types';
import {
  fmtDur,
  fmtKm,
  fmtTime,
  parseTime,
  VEHICLE_COLORS,
  roundCoord,
} from '../core/format';
import {
  clearAllLocalData,
  clearGeocache,
  clearLegacyLocalData,
  geoKey,
  loadConfig,
  loadGeocache,
  loadMappingPresets,
  rememberCorrections,
  removeGeocacheEntry,
  saveConfig,
  saveGeocacheEntry,
  saveMappingPreset,
  setRememberCorrections,
} from '../core/storage';
import { isRecord, MAX_FILE_BYTES, parseParams, parseSchool, parseVehicles } from '../core/validate';
import type { NameMode } from '../core/names';
import { chunkLoadErrorMessage, installChunkReload, isChunkLoadError } from '../core/chunks';
import type { MapMarker } from './MapView';

// chunk lazy mancanti (pagina vecchia dopo un deploy / cambio di server) → reload automatico
installChunkReload();

// MapLibre pesa: si carica solo quando serve davvero la mappa
const MapView = lazy(() => import('./MapView'));
import PrintSheet from './PrintSheet.tsx';
import type { FakeStop, Scenario } from '../core/export';

type Step = 'import' | 'geocode' | 'config' | 'results';
type PickTarget =
  | { kind: 'address'; key: string }
  | { kind: 'school' }
  | { kind: 'depot'; vehicleId: string }
  | { kind: 'fake' }
  | null;

/** Tooltip informativo accessibile: si apre con clic/tastiera, si vede anche in hover. */
interface AddrEntry {
  key: string;
  via: string;
  civico: string;
  cap: string;
  comune: string;
  andata: number;
  ritorno: number;
}

interface GeoState {
  status: 'found' | 'dubbio' | 'non_trovato' | 'confermato' | 'manuale';
  conf: number;
  best: GeoCandidate | null;
  candidates: GeoCandidate[];
  lat?: number;
  lon?: number;
}

interface PreparedDir {
  dir: Direction;
  stops: Stop[];
  vehicles: Vehicle[];
  solveVehicles: SolveVehicle[];
  matrix: Matrix;
  ctx: ReturnType<typeof ctxFromInput>;
  extraUnserved: UnservedStop[];
  /** indici dei punti nella matrice grande del worker: tappe, scuola, rimesse */
  pointIdx: number[];
  schoolPointIdx: number;
  depotPointIdx: number[];
}

interface DirResult {
  result: SolveResult;
  sched: ScheduleResult;
  prepared: PreparedDir;
}

const STEPS: { id: Step; label: string }[] = [
  { id: 'import', label: 'Importa' },
  { id: 'geocode', label: 'Indirizzi' },
  { id: 'config', label: 'Scuola e mezzi' },
  { id: 'results', label: 'Percorsi' },
];

function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

const defaultSchool: School = { name: 'Scuola primaria', lat: 44.5824, lon: 10.3157 };
const defaultVehicles: Vehicle[] = [
  {
    id: 'v1',
    name: 'Scuolabus 1',
    seats: 30,
    wc: 1,
    acc: true,
    depot: { lat: 44.578, lon: 10.311, label: 'Rimessa comunale' },
    color: VEHICLE_COLORS[0],
    forward: true,
    return: true,
    returnToDepot: true,
  },
  {
    id: 'v2',
    name: 'Scuolabus 2',
    seats: 16,
    wc: 0,
    acc: false,
    depot: { lat: 44.59, lon: 10.306, label: 'Rimessa comunale' },
    color: VEHICLE_COLORS[1],
    forward: true,
    return: true,
    returnToDepot: true,
  },
];

/* ---- icone SVG inline (design .italia: nessuna emoji nell'interfaccia) ---- */
function SvgIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

const ICONS = {
  info: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </>
  ),
  success: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  warning: (
    <>
      <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </>
  ),
  danger: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="m15 9-6 6" />
      <path d="m9 9 6 6" />
    </>
  ),
} as const;

function CloseIcon() {
  return (
    <SvgIcon>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </SvgIcon>
  );
}

function CheckIcon() {
  return (
    <SvgIcon>
      <path d="m20 6-11 11-5-5" />
    </SvgIcon>
  );
}

/** Icona carrozzina (sostituisce la ♿ nei testi dell'interfaccia). */
function WheelchairIcon() {
  return (
    <SvgIcon>
      <circle cx="16" cy="4" r="1" />
      <path d="m18 19 1-7-6 1" />
      <path d="m5 8 3-3 5.5 3-2.36 3.5" />
      <path d="M4.24 14.5a5 5 0 0 0 6.88 6" />
      <path d="M13.76 17.5a5 5 0 0 0-6.88-6" />
    </SvgIcon>
  );
}

type AlertKind = 'info' | 'success' | 'warning' | 'danger';

/** Alert .italia: barra colorata a sinistra, icona, testo (e chiusura facoltativa). */
function Alert({
  kind = 'info',
  id,
  role,
  onClose,
  children,
}: {
  kind?: AlertKind;
  id?: string;
  role?: 'alert' | 'status';
  onClose?: () => void;
  children: ReactNode;
}) {
  return (
    <div className={`alert alert-${kind}`} id={id} role={role}>
      <SvgIcon>{ICONS[kind]}</SvgIcon>
      <div className="alert-body">{children}</div>
      {onClose && (
        <button type="button" className="alert-close" aria-label="Chiudi il messaggio" onClick={onClose}>
          <CloseIcon />
        </button>
      )}
    </div>
  );
}

interface ConfirmOpts {
  title: string;
  text?: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

/** Modale di conferma .italia (dialog nativo: Esc e focus li gestisce il browser). */
function ConfirmDialog({ opts, onDone }: { opts: ConfirmOpts; onDone: (ok: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby="confirm-title"
      aria-describedby={opts.text ? 'confirm-text' : undefined}
      onCancel={(e) => {
        e.preventDefault();
        onDone(false);
      }}
      onClick={(e) => {
        // clic sullo sfondo (fuori dai bottoni) = annulla
        if (e.target === ref.current) onDone(false);
      }}
    >
      <h2 id="confirm-title">{opts.title}</h2>
      {opts.text && <p id="confirm-text">{opts.text}</p>}
      <div className="modal-actions">
        <button type="button" className="btn secondary" onClick={() => onDone(false)}>
          {opts.cancelLabel ?? 'Annulla'}
        </button>
        <button type="button" className={`btn${opts.danger ? ' danger' : ''}`} onClick={() => onDone(true)}>
          {opts.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

function InfoTip({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    // si chiude con Esc (riportando il focus sul «?») o cliccando fuori
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);
  return (
    <span className="tip-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className="tip-btn"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        ?
      </button>
      {open && (
        <div id={id} className="tip-panel open" role="region" aria-label={label}>
          <button
            type="button"
            className="tip-close"
            aria-label="Chiudi la spiegazione"
            onClick={() => {
              setOpen(false);
              btnRef.current?.focus();
            }}
          >
            <CloseIcon />
          </button>
          {children}
        </div>
      )}
    </span>
  );
}

function configSnapshot(c: {
  regionIds: string[];
  vehicles: Vehicle[];
  school: School;
  params: SolveParams;
  mapping: Mapping;
}): string {
  return JSON.stringify({
    regionIds: c.regionIds,
    vehicles: c.vehicles,
    school: c.school,
    params: c.params,
    mapping: c.mapping,
  });
}

export default function App() {
  const [step, setStep] = useState<Step>('import');
  const [regions, setRegions] = useState<RegionInfo[]>([]);
  const [regionIds, setRegionIds] = useState<string[]>([]);
  const [workbook, setWorkbook] = useState<WorkbookData | null>(null);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [mapping, setMapping] = useState<Mapping>({});
  const [presets, setPresets] = useState<Record<string, { headers: string[]; mapping: Mapping }>>({});
  const [presetName, setPresetName] = useState('');
  const [children, setChildren] = useState<ChildRecord[]>([]);
  /** bambini aggiunti a mano dalla fase Indirizzi (restano solo in memoria finché non salvi lo scenario) */
  const [manualKids, setManualKids] = useState<ChildRecord[]>([]);
  /** tappe tecniche senza bambini: forzano il passaggio su una strada */
  const [fakeStops, setFakeStops] = useState<FakeStop[]>([]);
  const [manualForm, setManualForm] = useState({
    nome: '',
    via: '',
    civico: '',
    cap: '',
    comune: '',
    usaAndata: true,
    usaRitorno: true,
    wc: false,
  });
  const [manualError, setManualError] = useState<{ field: 'via' | 'modo'; msg: string } | null>(null);
  const [editOpen, setEditOpen] = useState<Record<string, boolean>>({});
  const [geoMap, setGeoMap] = useState<Record<string, GeoState>>({});
  const [geoBusy, setGeoBusy] = useState(false);
  const [geoError, setGeoError] = useState('');
  const [editQueries, setEditQueries] = useState<Record<string, string>>({});
  const [pickTarget, setPickTarget] = useState<PickTarget>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [school, setSchool] = useState<School>(defaultSchool);
  const [vehicles, setVehicles] = useState<Vehicle[]>(defaultVehicles);
  const [params, setParams] = useState<SolveParams>(DEFAULT_PARAMS);
  const [locks, setLocks] = useState<Record<Direction, Record<string, string>>>({ andata: {}, ritorno: {} });
  const [direction, setDirection] = useState<Direction>('andata');
  const [dirResults, setDirResults] = useState<Partial<Record<Direction, DirResult>>>({});
  const [computing, setComputing] = useState(false);
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [resultSignature, setResultSignature] = useState('');
  const [importError, setImportError] = useState('');
  const [printPayload, setPrintPayload] = useState<Scenario | null>(null);
  const [mapImage, setMapImage] = useState<string | null>(null);
  const [mapQuery, setMapQuery] = useState('');
  const [mapSuggestions, setMapSuggestions] = useState<GeoSuggestion[]>([]);
  const [mapSearchEmpty, setMapSearchEmpty] = useState(false);
  const [searchPoint, setSearchPoint] = useState<{ lat: number; lon: number } | null>(null);
  /** come è stata letta la prima riga, foglio per foglio (chiave = nome foglio): automatico, titoli o dati */
  const [sheetHeaderModes, setSheetHeaderModes] = useState<Record<string, HeaderMode>>({});
  /** preferenza «ricorda le correzioni su questo computer» (cache geocache) */
  const [remember, setRemember] = useState(true);
  /** password per salvare uno scenario cifrato / aprirne uno cifrato */
  const [scenarioPassword, setScenarioPassword] = useState('');
  const [pendingEncrypted, setPendingEncrypted] = useState<{ name: string; text: string } | null>(null);
  /** come scrivere i nomi su foglio di marcia ed Excel */
  const [nameMode, setNameMode] = useState<NameMode>('full');
  const [showWc, setShowWc] = useState(true);
  /** richiesta di conferma in corso (modale .italia al posto di window.confirm) */
  const [confirmReq, setConfirmReq] = useState<{ opts: ConfirmOpts; resolve: (ok: boolean) => void } | null>(null);
  const askConfirm = useCallback(
    (opts: ConfirmOpts) => new Promise<boolean>((resolve) => setConfirmReq({ opts, resolve })),
    [],
  );

  const geocoderRef = useRef<{ key: string; geo: GeoIndex } | null>(null);
  const geocoderPromiseRef = useRef<{ key: string; promise: Promise<GeoIndex> } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<NetSession | null>(null);
  const pathCacheRef = useRef<Map<string, [number, number][]>>(new Map());
  const mapRef = useRef<import('maplibre-gl').MapLibreMap | null>(null);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const geoBusyRef = useRef(false);
  const mapCardRef = useRef<HTMLElement | null>(null);
  const restoredRef = useRef(false);
  const lastConfigJsonRef = useRef('');
  const importSourceRef = useRef<{ data: ArrayBuffer; name: string } | null>(null);

  useEffect(() => {
    return () => {
      sessionRef.current?.terminate();
      sessionRef.current = null;
    };
  }, []);

  // ---- avvio: manifest aree + configurazione salvata ----
  useEffect(() => {
    // rimuove il fallback statico della pagina (LCP immediato)
    document.getElementById('app-fallback')?.remove();
    clearLegacyLocalData();
    setRemember(rememberCorrections());
    loadRegions()
      .then((r) => {
        setRegions(r);
        const cfg = loadConfig();
        setPresets(loadMappingPresets());
        const savedIds = (Array.isArray(cfg.regionIds) ? cfg.regionIds : []).filter((id) => r.some((x) => x.id === id));
        const savedRegion = savedIds.length
          ? savedIds
          : [cfg.regionId && r.some((x) => x.id === cfg.regionId) ? cfg.regionId : r[0]?.id || ''];
        setRegionIds((prev) => (prev.length ? prev : savedRegion));
        if (!restoredRef.current) {
          restoredRef.current = true;
          let nextVehicles = defaultVehicles;
          let nextSchool = defaultSchool;
          let nextParams = DEFAULT_PARAMS;
          let nextMapping: Mapping = {};
          try {
            if (cfg.vehicles?.length) nextVehicles = parseVehicles(cfg.vehicles);
          } catch {
            /* config locale malformata: restano i valori di default */
          }
          try {
            if (cfg.school) nextSchool = parseSchool(cfg.school);
          } catch {
            /* ignora scuola malformata */
          }
          try {
            if (cfg.params) nextParams = parseParams(cfg.params);
          } catch {
            /* ignora parametri malformati */
          }
          if (isRecord(cfg.mapping)) nextMapping = cfg.mapping as Mapping;
          setVehicles(nextVehicles);
          setSchool(nextSchool);
          setParams(nextParams);
          setMapping(nextMapping);
          lastConfigJsonRef.current = configSnapshot({
            regionIds: savedRegion,
            vehicles: nextVehicles,
            school: nextSchool,
            params: nextParams,
            mapping: nextMapping,
          });
        }
      })
      .catch((e) => setError(String(e.message || e)));
  }, []);

  // Cambiando fase si torna in cima alla pagina: la mappa a destra (fasi 2 e 3) resta subito a vista
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0 });
  }, [step]);

  // Esc annulla «Segna sulla mappa» e chiude i suggerimenti della ricerca mappa
  useEffect(() => {
    if (!pickTarget && !mapSuggestions.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setPickTarget(null);
      setMapSuggestions([]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickTarget, mapSuggestions.length]);

  const regionId = regionIds[0] || '';
  const selectedRegions = useMemo(() => regions.filter((r) => regionIds.includes(r.id)), [regions, regionIds]);
  const region = selectedRegions[0] || null;
  /** tutte le aree scelte, come nell'Excel: «Neviano degli Arduini + Traversetolo» */
  const regionNames = useMemo(() => selectedRegions.map((r) => r.nome).join(' + '), [selectedRegions]);
  const mapUrls = useMemo(() => selectedRegions.map((r) => dataUrl(r.map)), [selectedRegions]);
  const areaBbox = useMemo(() => unionBbox(selectedRegions), [selectedRegions]);
  const mapBounds = useMemo(() => selectedRegions.map((r) => r.bbox as [number, number, number, number]), [selectedRegions]);
  const minZoom = useMemo(() => Math.min(...selectedRegions.map((r) => r.minzoom ?? 0), 10), [selectedRegions]);
  const maxZoom = useMemo(() => Math.max(...selectedRegions.map((r) => r.maxzoom ?? 15), 15), [selectedRegions]);

  // Prefetch delle mappe: lo fa public/warm.js su tutte le pagine (cache intera nel SW, avanzamento via
  // evento 'scuolabus-warm'). Qui si tiene solo lo stato per il badge «Dati offline pronti».
  const [warm, setWarm] = useState<{ state: string; done: number; total: number } | null>(null);
  useEffect(() => {
    const onWarm = (e: Event) => {
      const d = (e as CustomEvent).detail as { state?: string; done?: number; total?: number } | null;
      if (!d || typeof d.state !== 'string') return;
      setWarm({ state: d.state, done: Number(d.done) || 0, total: Number(d.total) || 0 });
    };
    window.addEventListener('scuolabus-warm', onWarm);
    return () => window.removeEventListener('scuolabus-warm', onWarm);
  }, []);

  const sheet: SheetData | null = workbook?.sheets[sheetIdx] ?? null;
  /** prima riga non riconosciuta: chiediamo se sono titoli (solo finché non si è risposto, per quel foglio) */
  const ambiguousHeader =
    !!sheet && (sheetHeaderModes[sheet.name] ?? 'auto') === 'auto' && sheet.firstRowGuess === 'dubbio';

  // ricalcola i bambini quando cambiano foglio o mappatura
  useEffect(() => {
    if (!sheet) {
      setChildren([]);
      return;
    }
    setChildren(buildChildren(sheet, mapping));
  }, [sheet, mapping]);

  const valid = useMemo(() => [...validChildren(children), ...manualKids], [children, manualKids]);
  const invalid = useMemo(() => childrenErrors(children), [children]);

  const addresses = useMemo<AddrEntry[]>(() => {
    const map = new Map<string, AddrEntry>();
    for (const c of valid) {
      if (c.usaAndata) {
        const key = geoKey(c.via, c.civico, c.comune);
        const prev = map.get(key);
        if (prev) prev.andata++;
        else
          map.set(key, {
            key,
            via: c.via,
            civico: c.civico,
            cap: c.cap,
            comune: c.comune,
            andata: 1,
            ritorno: 0,
          });
      }
      if (c.usaRitorno) {
        const key = geoKey(c.viaRitorno, c.civicoRitorno, c.comuneRitorno);
        const prev = map.get(key);
        if (prev) prev.ritorno++;
        else
          map.set(key, {
            key,
            via: c.viaRitorno,
            civico: c.civicoRitorno,
            cap: c.capRitorno,
            comune: c.comuneRitorno,
            andata: 0,
            ritorno: 1,
          });
      }
    }
    return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [valid]);

  const coordsByKey = useMemo<Record<string, { lat: number; lon: number }>>(() => {
    const out: Record<string, { lat: number; lon: number }> = {};
    for (const [k, g] of Object.entries(geoMap)) {
      if (g.lat != null && g.lon != null) out[k] = { lat: g.lat, lon: g.lon };
    }
    return out;
  }, [geoMap]);

  const resolvedCount = Object.keys(coordsByKey).length;
  const pendingAddresses = addresses.filter((a) => !coordsByKey[a.key]);

  // ---- salva configurazione (senza nomi), solo quando cambia davvero ----
  useEffect(() => {
    if (!regionIds.length && !restoredRef.current) return;
    const snapshot = configSnapshot({ regionIds, vehicles, school, params, mapping });
    if (snapshot === lastConfigJsonRef.current) return;
    lastConfigJsonRef.current = snapshot;
    saveConfig({ regionId, regionIds, vehicles, school, params, mapping });
  }, [regionId, regionIds, vehicles, school, params, mapping]);

  // ---- caricamento geocoder quando serve (una o più aree) ----
  const ensureGeocoder = useCallback(async (rs: RegionInfo[]): Promise<GeoIndex> => {
    const key = rs
      .map((r) => r.id)
      .slice()
      .sort()
      .join('+');
    if (geocoderRef.current?.key === key) return geocoderRef.current.geo;
    if (geocoderPromiseRef.current?.key === key) return geocoderPromiseRef.current.promise;
    const promise = Promise.all(rs.map((r) => loadGeocoder(dataUrl(r.addr)))).then((list) => {
      const geo: GeoIndex = list.length === 1 ? list[0] : new MultiGeocoder(list);
      geocoderRef.current = { key, geo };
      return geo;
    });
    geocoderPromiseRef.current = { key, promise };
    // se fallisce (rete/dataset) non si lascia il rifiuto appeso: al prossimo tentativo si ricarica
    promise.catch(() => {
      if (geocoderPromiseRef.current?.promise === promise) geocoderPromiseRef.current = null;
    });
    return promise;
  }, []);

  // Prima visita: oltre ai dataset (public/warm.js) si preparano subito indice indirizzi e moduli caricati
  // a richiesta (Excel, export, mappa): primo uso immediato e tutto in cache del SW per l'offline.
  const [appReady, setAppReady] = useState(false);
  useEffect(() => {
    if (!selectedRegions.length) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      Promise.all([
        ensureGeocoder(selectedRegions),
        import('../core/workbook'),
        import('../core/export'),
        import('./MapView'),
      ])
        .catch(() => {})
        .then(() => {
          if (!cancelled) setAppReady(true);
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [selectedRegions, ensureGeocoder]);

  // ricalcola gli indirizzi mancanti/dati (usata all'ingresso nello step e dopo "Svuota cache")
  const runGeocode = useCallback(
    async (pending: AddrEntry[]) => {
      if (!selectedRegions.length || !pending.length || geoBusyRef.current) return;
      geoBusyRef.current = true;
      setGeoBusy(true);
      setGeoError('');
      try {
        const geo = await ensureGeocoder(selectedRegions);
        const cache = loadGeocache();
        const computed: Record<string, GeoState> = {};
        let processed = 0;
        for (const a of pending) {
          const cached = cache[a.key];
          if (cached) {
            // la coordinata in cache vince; il match serve solo a mostrare la via canonica
            const res = geo.find({ street: a.via, num: a.civico, city: a.comune, cap: a.cap });
            const near = res.best && Math.abs(res.best.lat - cached[0]) < 0.0005 && Math.abs(res.best.lon - cached[1]) < 0.0005;
            const best: GeoCandidate = near && res.best
              ? { ...res.best, lat: cached[0], lon: cached[1], conf: 1 }
              : { id: -1, street: a.via, num: a.civico, cap: a.cap, city: a.comune, lat: cached[0], lon: cached[1], conf: 1 };
            computed[a.key] = {
              status: 'confermato',
              conf: 1,
              best,
              candidates: res.candidates,
              lat: cached[0],
              lon: cached[1],
            };
          } else {
            const res = geo.find({ street: a.via, num: a.civico, city: a.comune, cap: a.cap });
            const best = res.best;
            if (res.status === 'found' && best) {
              computed[a.key] = {
                status: 'found',
                conf: res.conf,
                best,
                candidates: res.candidates,
                lat: best.lat,
                lon: best.lon,
              };
            } else {
              computed[a.key] = {
                status: res.status === 'dubbio' ? 'dubbio' : 'non_trovato',
                conf: res.conf,
                best,
                candidates: res.candidates,
              };
            }
          }
          processed++;
          if (processed % 25 === 0) setProgress({ label: 'Geocodifica indirizzi…', done: processed, total: pending.length });
        }
        setGeoMap((prev) => ({ ...prev, ...computed }));
        setProgress(null);
      } catch (e) {
        setGeoError(String((e as Error).message || e));
      } finally {
        setGeoBusy(false);
        geoBusyRef.current = false;
      }
    },
    [selectedRegions, ensureGeocoder],
  );

  // geocodifica automatica entrando nello step indirizzi (o dopo cambio area/file)
  useEffect(() => {
    if (step !== 'geocode' || !selectedRegions.length || !addresses.length) return;
    const pending = addresses.filter((a) => !geoMap[a.key]);
    if (!pending.length) return;
    void runGeocode(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, selectedRegions, addresses, runGeocode]);

  /** Aggiunge/toglie un'area dati dalla selezione (almeno una resta sempre attiva). */
  function toggleRegion(id: string) {
    const next = regionIds.includes(id) ? regionIds.filter((x) => x !== id) : [...regionIds, id];
    if (!next.length) return;
    setRegionIds(next);
    sessionRef.current?.terminate();
    sessionRef.current = null;
    pathCacheRef.current.clear();
    setGeoMap({});
    setDirResults({});
    setResultSignature('');
    setEditOpen({});
    setSelectedKey(null);
    setPickTarget(null);
  }

  /** Riporta un indirizzo al match automatico (toglie la sola correzione in cache per quella chiave). */
  async function resetAddress(a: AddrEntry) {
    removeGeocacheEntry(a.key);
    setGeoMap((prev) => {
      const next = { ...prev };
      delete next[a.key];
      return next;
    });
    setEditQueries((q) => {
      const next = { ...q };
      delete next[a.key];
      return next;
    });
    setEditOpen((o) => ({ ...o, [a.key]: true }));
    await runGeocode([a]);
  }

  // ---- import file ----
  /**
   * `modes` = risposte sulla prima riga, per nome foglio (le altre restano in automatico).
   * `keepSheetName` = foglio da tenere selezionato dopo la rilettura (es. quello su cui si è risposto).
   */
  async function readIntoWorkbook(
    buf: ArrayBuffer,
    name: string,
    modes: Record<string, HeaderMode> = {},
    keepSheetName?: string,
  ) {
    const { readWorkbook } = await import('../core/workbook');
    const wb = readWorkbook(buf, name, { headers: modes });
    // i fogli vengono riordinati per numero di righe: si ritrova quello di prima per nome
    const kept = keepSheetName ? wb.sheets.findIndex((s) => s.name === keepSheetName) : -1;
    const idx = kept >= 0 ? kept : 0;
    if (!wb.sheets.length || !wb.sheets[idx]?.headers.length) {
      setImportError('Il file non contiene righe con intestazioni.');
      return;
    }
    setSheetHeaderModes(modes);
    setWorkbook(wb);
    setSheetIdx(idx);
    const auto = autoDetectMapping(wb.sheets[idx].headers);
    setMapping(auto);
    setGeoMap({});
    setEditQueries({});
    setEditOpen({});
    setManualKids([]);
    setManualError(null);
    setDirResults({});
    setLocks({ andata: {}, ritorno: {} });
    setNotice(
      wb.truncated
        ? `File molto grande: lette solo le prime ${5000} righe e ${200} colonne di ogni foglio.`
        : '',
    );
  }

  async function onFile(file: File | null | undefined) {
    if (!file) return;
    setImportError('');
    setError('');
    if (file.size > MAX_FILE_BYTES) {
      setImportError(
        `File troppo grande (${(file.size / 1048576).toFixed(1)} MB): massimo ${MAX_FILE_BYTES / 1048576} MB.`,
      );
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      importSourceRef.current = { data: buf, name: file.name };
      // file nuovo: nessuna risposta precedente sulla prima riga
      await readIntoWorkbook(buf, file.name);
    } catch (e) {
      setImportError(isChunkLoadError(e) ? chunkLoadErrorMessage('lettura file') : `Lettura fallita: ${(e as Error).message || e}`);
    }
  }

  /** Risposta alla domanda «la prima riga contiene i titoli?» per il foglio che si sta guardando. */
  function answerFirstRow(titles: boolean) {
    const src = importSourceRef.current;
    if (!src || !sheet) return;
    setImportError('');
    const modes: Record<string, HeaderMode> = { ...sheetHeaderModes, [sheet.name]: titles ? 'yes' : 'no' };
    void readIntoWorkbook(src.data, src.name, modes, sheet.name).catch((e) =>
      setImportError(`Lettura fallita: ${(e as Error).message || e}`),
    );
  }

  function selectSheet(i: number) {
    setSheetIdx(i);
    const sh = workbook?.sheets[i];
    if (sh) setMapping(autoDetectMapping(sh.headers));
    setGeoMap({});
  }

  function savePreset() {
    if (!sheet || !presetName.trim()) return;
    // solo le intestazioni riconosciute finiscono nel preset: il resto diventa «Colonna N»
    const all = saveMappingPreset(presetName.trim(), presetHeaders(sheet.headers), mapping);
    setPresets(all);
    setPresetName('');
    setNotice(`Preset «${presetName.trim()}» salvato.`);
  }

  function applyPreset(name: string) {
    const p = presets[name];
    if (!p) return;
    // riapplica per indice se le intestazioni coincidono, altrimenti per nome
    const next: Mapping = {};
    for (const [field, col] of Object.entries(p.mapping) as [FieldKey, number | null][]) {
      if (col == null) {
        next[field] = null;
        continue;
      }
      const header = p.headers[col];
      const idx = sheet ? sheet.headers.indexOf(header) : -1;
      next[field] = idx >= 0 ? idx : col;
    }
    setMapping(next);
    setGeoMap({});
    setNotice(`Preset «${name}» applicato.`);
  }

  // ---- geocoding: azioni manuali ----
  function acceptCandidate(key: string, cand: GeoCandidate) {
    saveGeocacheEntry(key, cand.lat, cand.lon);
    setGeoMap((prev) => ({
      ...prev,
      [key]: { status: 'confermato', conf: cand.conf, best: cand, candidates: [], lat: cand.lat, lon: cand.lon },
    }));
  }

  function searchEdited(key: string) {
    const geo = geocoderRef.current?.geo;
    const text = editQueries[key];
    if (!geo || !text?.trim()) return;
    const res: GeoResult = geo.find(text);
    const best = res.best;
    setSelectedKey(key);
    if (res.status === 'found' && best) {
      saveGeocacheEntry(key, best.lat, best.lon);
      setGeoMap((prev) => ({
        ...prev,
        [key]: { status: 'found', conf: res.conf, best, candidates: res.candidates, lat: best.lat, lon: best.lon },
      }));
      // se stavo segnando proprio questo indirizzo, il match trovato chiude il segnaposto
      if (pickTarget?.kind === 'address' && pickTarget.key === key) setPickTarget(null);
    } else {
      setGeoMap((prev) => ({
        ...prev,
        [key]: {
          status: res.status === 'dubbio' ? 'dubbio' : 'non_trovato',
          conf: res.conf,
          best: res.best,
          candidates: res.candidates,
        },
      }));
    }
    setEditOpen((o) => ({ ...o, [key]: true }));
  }

  function applyCoordinate(p: { lat: number; lon: number }, target: PickTarget) {
    if (!target) return;
    if (target.kind === 'address') {
      const key = target.key;
      saveGeocacheEntry(key, p.lat, p.lon);
      setGeoMap((prev) => ({
        ...prev,
        [key]: {
          status: 'manuale',
          conf: 1,
          best: { id: -2, street: '', num: '', cap: '', city: '', lat: p.lat, lon: p.lon, conf: 1 },
          candidates: [],
          lat: p.lat,
          lon: p.lon,
        },
      }));
      setEditOpen((o) => ({ ...o, [key]: true }));
      setPickTarget(null);
    } else if (target.kind === 'school') {
      setSchool((s) => ({ ...s, lat: roundCoord(p.lat), lon: roundCoord(p.lon) }));
      setPickTarget(null);
    } else if (target.kind === 'depot') {
      setVehicles((vs) =>
        vs.map((v) => (v.id === target.vehicleId ? { ...v, depot: { ...v.depot, lat: roundCoord(p.lat), lon: roundCoord(p.lon) } } : v)),
      );
      setPickTarget(null);
    } else if (target.kind === 'fake') {
      const lat = roundCoord(p.lat);
      const lon = roundCoord(p.lon);
      setFakeStops((list) => {
        const n = list.length + 1;
        return [...list, { id: `f${Date.now().toString(36)}`, label: `Tappa tecnica ${n}`, lat, lon }];
      });
      setPickTarget(null);
    }
  }

  // ---- bambini aggiunti a mano (fase Indirizzi) ----
  function addManualChild() {
    const via = manualForm.via.trim();
    const civico = manualForm.civico.trim();
    const comune = manualForm.comune.trim();
    if (!via) {
      setManualError({ field: 'via', msg: 'Serve almeno la via: scrivila qui sopra.' });
      document.getElementById('manual-via')?.focus();
      return;
    }
    if (!manualForm.usaAndata && !manualForm.usaRitorno) {
      setManualError({ field: 'modo', msg: 'Scegli almeno andata o ritorno per questo indirizzo.' });
      return;
    }
    setManualError(null);
    setManualKids((list) => [
      ...list,
      {
        id: `man${Date.now().toString(36)}${list.length}`,
        sourceRow: 0,
        nome: manualForm.nome.trim() || 'Bambino',
        via,
        civico,
        cap: manualForm.cap.trim(),
        comune,
        usaAndata: manualForm.usaAndata,
        usaRitorno: manualForm.usaRitorno,
        viaRitorno: via,
        civicoRitorno: manualForm.usaRitorno ? civico : '',
        capRitorno: manualForm.cap.trim(),
        comuneRitorno: comune,
        wc: manualForm.wc,
        errors: [],
      },
    ]);
    setManualForm({ nome: '', via: '', civico: '', cap: '', comune: manualForm.comune, usaAndata: true, usaRitorno: true, wc: false });
    setNotice('Indirizzo aggiunto a mano: verrà geocodificato insieme agli altri.');
  }

  function removeManualChild(id: string) {
    setManualKids((list) => list.filter((k) => k.id !== id));
  }

  function onMapPick(p: { lat: number; lon: number }) {
    if (!pickTarget) return;
    applyCoordinate(p, pickTarget);
  }

  /** Attiva «segnando sulla mappa» per un elemento e porta la mappa in vista (utile su schermi piccoli). */
  function startPick(target: Exclude<PickTarget, null>) {
    setPickTarget(target);
    if (target.kind === 'address') setSelectedKey(target.key);
    requestAnimationFrame(() => {
      const el = mapCardRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
      if (visible < Math.min(r.height, 240)) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  async function runMapSearch() {
    if (!selectedRegions.length) return;
    const q = mapQuery.trim();
    if (!q) {
      setMapSuggestions([]);
      setMapSearchEmpty(false);
      return;
    }
    try {
      const geo = geocoderRef.current?.geo ?? (await ensureGeocoder(selectedRegions));
      const sug = geo.suggest(q, 8);
      setMapSuggestions(sug);
      setMapSearchEmpty(sug.length === 0);
    } catch (e) {
      setError(String((e as Error).message || e));
    }
  }

  function pickSuggestion(s: GeoSuggestion) {
    const pt = { lat: s.lat, lon: s.lon };
    setSearchPoint(pt);
    setMapSuggestions([]);
    setMapSearchEmpty(false);
    if (pickTarget) applyCoordinate(pt, pickTarget);
  }

  function mapSearchUI() {
    const pickLabel = !pickTarget
      ? ''
      : pickTarget.kind === 'address'
        ? addrLabel(pickTarget.key)
        : pickTarget.kind === 'school'
          ? `scuola «${school.name}»`
          : pickTarget.kind === 'depot'
            ? `rimessa di «${vehicles.find((v) => v.id === pickTarget.vehicleId)?.name || 'scuolabus'}»`
            : 'la tappa finta';
    return (
      <div className="map-search-wrap">
        <form
          className="map-search"
          onSubmit={(e) => {
            e.preventDefault();
            void runMapSearch();
          }}
        >
          <label className="sr-only" htmlFor="map-search-input">
            Cerca via o civico
          </label>
          <input
            id="map-search-input"
            value={mapQuery}
            onChange={(e) => setMapQuery(e.target.value)}
            placeholder={
              pickTarget
                ? 'Via o civico da assegnare…'
                : 'Via o civico (es. Strada Cedogno 3)'
            }
          />
          <button
            id="map-search-btn"
            type="submit"
            className="btn secondary small"
            title="Cerca nell'indice strade: scegli un risultato per andarci sulla mappa"
          >
            Cerca sulla mappa
          </button>
        </form>
        <p className="small muted map-search-hint">
          {pickTarget
            ? `Scegli un risultato: diventa subito la posizione di ${pickLabel}.`
            : 'La ricerca sposta solo la vista della mappa: per cambiare la posizione di un indirizzo usa «Segna sulla mappa» nella sua scheda.'}
        </p>
        {mapSuggestions.length > 0 && (
          <ul className="map-search-results" aria-label="Risultati ricerca mappa">
            {mapSuggestions.map((sg, i) => (
              <li key={sg.kind + '-' + sg.street + '-' + sg.num + '-' + sg.city + '-' + i}>
                <button type="button" className="map-suggestion" onClick={() => pickSuggestion(sg)}>
                  <span className={'badge ' + (sg.kind === 'address' ? 'ok' : sg.kind === 'place' ? 'warn' : 'warn')}>
                    {sg.kind === 'address' ? 'indirizzo' : sg.kind === 'place' ? 'luogo' : 'via'}
                  </span>
                  <span>{sg.label}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {mapSearchEmpty && (
          <p className="small muted">
            Nessun risultato: prova con il nome della via o «via, comune» (oppure «via, CAP comune»).
          </p>
        )}
        {searchPoint && pickTarget?.kind === 'address' && (
          <p className="small muted">
            Posizione scelta: {searchPoint.lat.toFixed(5)}, {searchPoint.lon.toFixed(5)}
          </p>
        )}
      </div>
    );
  }

  /** Etichetta tappa: usa via/civico/comune trovati dal geocoder quando l'indirizzo è risolto. */
  function addressStopLabel(key: string, via: string, civ: string, comune: string): string {
    const g = geoMap[key];
    const b = g?.best;
    const resolved = g?.lat != null && g?.lon != null;
    if (resolved && b && b.street && (g.status === 'found' || g.status === 'confermato')) {
      const num = b.num || civ || '';
      const city = b.city || comune;
      return `${titleCase(b.street)} ${num}${city ? `, ${titleCase(city)}` : ''}`.replace(/\s+/g, ' ').trim();
    }
    return `${titleCase(via || 'Via')} ${civ || ''}${comune ? `, ${titleCase(comune)}` : ''}`.replace(/\s+/g, ' ').trim();
  }

  // ---- stops per direzione ----
  function buildStops(dir: Direction): { stops: Stop[]; unresolved: ChildRecord[] } {
    const map = new Map<string, Stop>();
    const unresolved: ChildRecord[] = [];
    for (const c of valid) {
      const useDir = dir === 'andata' ? c.usaAndata : c.usaRitorno;
      if (!useDir) continue;
      const via = dir === 'andata' ? c.via : c.viaRitorno;
      const civ = dir === 'andata' ? c.civico : c.civicoRitorno;
      const comune = dir === 'andata' ? c.comune : c.comuneRitorno;
      const key = geoKey(via, civ, comune);
      const coord = coordsByKey[key];
      if (!coord) {
        unresolved.push(c);
        continue;
      }
      let st = map.get(key);
      if (!st) {
        st = {
          id: `${dir}:${key}`,
          label: addressStopLabel(key, via, civ, comune),
          lat: coord.lat,
          lon: coord.lon,
          kids: [],
          seats: 0,
          wc: 0,
        };
        map.set(key, st);
      }
      const kid: Kid = { id: c.id, nome: c.nome || 'Bambino', wc: c.wc };
      st.kids.push(kid);
      if (c.wc) st.wc++;
      else st.seats++;
    }
    const stops = [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
    for (const f of fakeStops) {
      stops.push({
        id: `${dir}:fake:${f.id}`,
        label: `${f.label} (tappa tecnica)`,
        lat: f.lat,
        lon: f.lon,
        kids: [],
        seats: 0,
        wc: 0,
      });
    }
    return { stops, unresolved };
  }

  function makeSignature(): string {
    return JSON.stringify({
      regionIds,
      school,
      vehicles,
      params,
      locks,
      stopsA: buildStops('andata').stops.map((s) => [s.id, s.seats, s.wc]),
      stopsR: buildStops('ritorno').stops.map((s) => [s.id, s.seats, s.wc]),
    });
  }

  // ---- calcolo completo: grafo + matrice (worker) + solve + schedule ----
  async function runSolve() {
    setError('');
    setNotice('');
    if (!region) {
      setError('Scegli prima un\'area dati.');
      return;
    }
    if (!Number.isFinite(school.lat) || !Number.isFinite(school.lon)) {
      setError('Coordinate della scuola mancanti.');
      return;
    }
    const availVehicles = vehicles.filter((v) => v.forward || v.return);
    if (!availVehicles.length) {
      setError('Serve almeno un veicolo disponibile.');
      return;
    }
    const a = buildStops('andata');
    const r = buildStops('ritorno');
    if (!a.stops.length && !r.stops.length) {
      setError('Nessuna tappa geocodificata: correggi gli indirizzi prima di calcolare.');
      setStep('geocode');
      return;
    }
    sessionRef.current?.terminate();
    sessionRef.current = null;
    pathCacheRef.current.clear();
    setSearchPoint(null);
    setMapSuggestions([]);
    const abort = new AbortController();
    abortRef.current = abort;
    setStep('results');
    setComputing(true);
    setProgress({ label: 'Carico la mappa stradale…', done: 0, total: 1 });
    try {
      // punti unici: tappe di entrambe le direzioni + scuola + rimesse
      const pointKeys: string[] = [];
      const pointIndex = new Map<string, number>();
      const addPoint = (key: string) => {
        if (!pointIndex.has(key)) {
          pointIndex.set(key, pointKeys.length);
          pointKeys.push(key);
        }
        return pointIndex.get(key)!;
      };
      const stopPointIdx: Record<Direction, number[]> = { andata: [], ritorno: [] };
      for (const s of a.stops) stopPointIdx.andata.push(addPoint(`stop:${s.id}`));
      for (const s of r.stops) stopPointIdx.ritorno.push(addPoint(`stop:${s.id}`));
      const schoolIdx = addPoint('school');
      const depotIdx = new Map<string, number>();
      for (const v of availVehicles) depotIdx.set(v.id, addPoint(`depot:${v.id}`));
      const coordsOf = (key: string): { lat: number; lon: number } => {
        if (key === 'school') return { lat: school.lat, lon: school.lon };
        if (key.startsWith('depot:')) {
          const v = vehicles.find((x) => x.id === key.slice(6))!;
          return { lat: v.depot.lat, lon: v.depot.lon };
        }
        const id = key.slice(5); // "andata:chiave" | "ritorno:chiave"
        const st = (a.stops.concat(r.stops)).find((s) => s.id === id);
        if (!st) throw new Error('tappa non trovata');
        return { lat: st.lat, lon: st.lon };
      };
      const points = pointKeys.map((k) => coordsOf(k));
      // bbox delle tappe (+3 km dentro il worker): non tutto il bbox della regione
      let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      for (const p of points) {
        minLat = Math.min(minLat, p.lat);
        maxLat = Math.max(maxLat, p.lat);
        minLon = Math.min(minLon, p.lon);
        maxLon = Math.max(maxLon, p.lon);
      }
      const pad = 0.005;
      const workBbox: [number, number, number, number] = [minLon - pad, minLat - pad, maxLon + pad, maxLat + pad];
      const session = new NetSession({
        mapUrls,
        bbox: workBbox,
        signal: abort.signal,
        onProgress: (p) => {
          if (p.phase === 'tiles' || p.phase === 'graph') {
            setProgress({ label: 'Leggo strade e incroci dalla mappa…', done: p.done, total: p.total });
          } else if (p.phase === 'matrix') {
            setProgress({ label: 'Calcolo tempi e distanze…', done: p.done, total: p.total });
          } else if (p.phase === 'snap') {
            setProgress({ label: 'Aggancio gli indirizzi alle strade…', done: p.done, total: p.total });
          } else if (p.phase === 'paths') {
            setProgress({ label: 'Disegno i percorsi sulle strade…', done: p.done, total: p.total });
          }
        },
      });
      sessionRef.current = session;
      const matrixOut: MatrixOutput = await session.matrix(points, params.coef);

      setProgress({ label: 'Ottimizzo i percorsi…', done: 0, total: 1 });
      const prepared: Partial<Record<Direction, PreparedDir>> = {};
      for (const dir of ['andata', 'ritorno'] as Direction[]) {
        const bs = dir === 'andata' ? a : r;
        const list = bs.stops;
        const pIdx = stopPointIdx[dir];
        const extraUnserved: UnservedStop[] = [];
        // bambini con indirizzo non ancora geocodificato: finiscono tra i non serviti, il calcolo prosegue
        const unresolvedByKey = new Map<string, UnservedStop>();
        for (const c of bs.unresolved) {
          const via = dir === 'andata' ? c.via : c.viaRitorno;
          const civ = dir === 'andata' ? c.civico : c.civicoRitorno;
          const comune = dir === 'andata' ? c.comune : c.comuneRitorno;
          const k = geoKey(via, civ, comune);
          let u = unresolvedByKey.get(k);
          if (!u) {
            u = {
              stop: -1 - unresolvedByKey.size,
              label: `${addressStopLabel(k, via, civ, comune)} — indirizzo da correggere`,
              lat: 0,
              lon: 0,
              kids: [],
              reason: 'da_correggere',
            };
            unresolvedByKey.set(k, u);
          }
          u.kids.push({ id: c.id, nome: c.nome || 'Bambino', wc: c.wc });
        }
        extraUnserved.push(...unresolvedByKey.values());
        const keptStops: Stop[] = [];
        const keptPointIdx: number[] = [];
        list.forEach((st, i) => {
          const pi = pIdx[i];
          const snap = matrixOut.snaps[pi];
          if (!snap) {
            extraUnserved.push({ stop: i, label: st.label, lat: st.lat, lon: st.lon, kids: st.kids, reason: 'da_correggere' });
          } else {
            keptStops.push(st);
            keptPointIdx.push(pi);
          }
        });
        const dirVehicles = availVehicles.filter((v) => (dir === 'andata' ? v.forward : v.return));
        const solveVehicles: SolveVehicle[] = dirVehicles.map((v, i) => ({
          id: v.id,
          name: v.name,
          seats: Math.max(0, v.seats - (v.acc ? 1 : 0)),
          wc: v.wc,
          depotIndex: i,
        }));
        // sottomatrice: tappe (0..S-1), scuola (S), rimesse (S+1..)
        const S = keptStops.length;
        const V = dirVehicles.length;
        const n = S + 1 + V;
        const srcIdx = [...keptPointIdx, schoolIdx, ...dirVehicles.map((v) => depotIdx.get(v.id)!)];

        function buildSub(): Matrix {
          const dist = new Float64Array(n * n);
          const time = new Float64Array(n * n);
          const BIG = 1e9;
          for (let i = 0; i < n; i++) {
            for (let j = 0; j < n; j++) {
              const d = matrixOut.dist[srcIdx[i] * points.length + srcIdx[j]];
              const t = matrixOut.time[srcIdx[i] * points.length + srcIdx[j]];
              dist[i * n + j] = Number.isFinite(d) ? d : i === j ? 0 : BIG;
              time[i * n + j] = Number.isFinite(t) ? t : i === j ? 0 : BIG;
            }
          }
          return { n, stops: S, school: S, depot: dirVehicles.map((_, i) => S + 1 + i), dist, time };
        }
        const matrix = buildSub();
        const solveInputBase = {
          direction: dir,
          stops: keptStops.map((s) => ({ seats: s.seats, wc: s.wc, kids: s.kids.length })),
          vehicles: solveVehicles,
          matrix,
          params,
        };
        const ctx = ctxFromInput(solveInputBase);
        prepared[dir] = {
          dir,
          stops: keptStops,
          vehicles: dirVehicles,
          solveVehicles,
          matrix,
          ctx,
          extraUnserved,
          pointIdx: keptPointIdx,
          schoolPointIdx: schoolIdx,
          depotPointIdx: dirVehicles.map((v) => depotIdx.get(v.id)!),
        };
      }
      const next: Partial<Record<Direction, DirResult>> = {};
      for (const dir of ['andata', 'ritorno'] as Direction[]) {
        const prep = prepared[dir];
        if (!prep) continue;
        if (!prep.vehicles.length) {
          next[dir] = {
            result: { direction: dir, routes: [], unserved: prep.stops.map((_, i) => ({ stop: i, reason: 'nessun_veicolo' })), vehiclesUsed: 0, dist: 0, durationSec: 0, cost: 0, ms: 0 },
            sched: buildSchedule({ direction: dir, routes: [], unserved: prep.stops.map((_, i) => ({ stop: i, reason: 'nessun_veicolo' })), ctx: prep.ctx, stops: prep.stops, vehicles: prep.vehicles, school }),
            prepared: prep,
          };
          continue;
        }
        next[dir] = await withGeometry(dir, finalizeDir(prep, locks[dir]));
      }
      setDirResults(next);
      const bothEmpty = !next.andata?.sched.routes.length && !next.ritorno?.sched.routes.length;
      if (bothEmpty) setNotice('Nessun percorso calcolabile con questa configurazione: controlla i motivi dei non serviti.');
      setResultSignature(makeSignature());
      // direzione attiva: quella con più tappe servite
      if (next[direction]?.sched.routes.length === 0 && next[direction === 'andata' ? 'ritorno' : 'andata']?.sched.routes.length) {
        setDirection(direction === 'andata' ? 'ritorno' : 'andata');
      }
    } catch (e) {
      const err = e as Error;
      if (err.name === 'AbortError') setNotice('Calcolo annullato.');
      else setError(`Calcolo non riuscito: ${err.message || err}`);
    } finally {
      if (abort.signal.aborted) {
        sessionRef.current?.terminate();
        sessionRef.current = null;
      }
      setComputing(false);
      setProgress(null);
      abortRef.current = null;
    }
  }

  function finalizeDir(prep: PreparedDir, dirLocks: Record<string, string>): DirResult {
    const idToIdx = new Map(prep.stops.map((s, i) => [s.id, i]));
    const solveLocks: SolveLock[] = [];
    for (const [stopId, vehId] of Object.entries(dirLocks)) {
      const idx = idToIdx.get(stopId);
      if (idx != null && prep.vehicles.some((v) => v.id === vehId)) solveLocks.push({ stop: idx, vehicleId: vehId });
    }
    const result = solve({
      direction: prep.dir,
      stops: prep.stops.map((s) => ({ seats: s.seats, wc: s.wc, kids: s.kids.length })),
      vehicles: prep.solveVehicles,
      matrix: prep.matrix,
      params,
      locks: solveLocks,
    });
    const sched = buildSchedule({
      direction: prep.dir,
      routes: result.routes,
      unserved: result.unserved,
      ctx: prep.ctx,
      stops: prep.stops,
      vehicles: prep.vehicles,
      school,
    });
    // aggiungi le tappe senza strada agganciata
    if (prep.extraUnserved.length) {
      sched.unserved = [...sched.unserved, ...prep.extraUnserved];
    }
    return { result, sched, prepared: prep };
  }

  /** Gambe stradali da chiedere al worker per i giri correnti di una direzione. */
  function planGeometry(dir: Direction, dr: DirResult) {
    const prep = dr.prepared;
    const legs: { from: number; to: number }[] = [];
    const routes: { vehicleId: string; start: [number, number]; end: [number, number] | null; keys: string[] }[] = [];
    for (const plan of dr.result.routes) {
      const sched = dr.sched.routes.find((r) => r.vehicleId === plan.vehicleId);
      const veh = prep.vehicles[plan.vehicle];
      if (!sched || !veh) continue;
      const stopPts = plan.stops.map((si) => prep.pointIdx[si]);
      const depotPt = prep.depotPointIdx[plan.vehicle];
      const seq =
        dir === 'andata'
          ? [depotPt, ...stopPts, prep.schoolPointIdx]
          : [prep.schoolPointIdx, ...stopPts, ...(params.returnDepot ? [depotPt] : [])];
      const start: [number, number] = dir === 'andata' ? [veh.depot.lon, veh.depot.lat] : [school.lon, school.lat];
      const lastStop = plan.stops.length ? prep.stops[plan.stops[plan.stops.length - 1]] : null;
      const end: [number, number] | null =
        dir === 'andata'
          ? [school.lon, school.lat]
          : params.returnDepot
            ? [veh.depot.lon, veh.depot.lat]
            : lastStop
              ? [lastStop.lon, lastStop.lat]
              : null;
      const keys: string[] = [];
      for (let i = 0; i + 1 < seq.length; i++) {
        legs.push({ from: seq[i], to: seq[i + 1] });
        keys.push(seq[i] + '>' + seq[i + 1]);
      }
      routes.push({ vehicleId: plan.vehicleId, start, end, keys });
    }
    return { legs, routes };
  }

  /** Sostituisce le linee rette con le polilinee stradali del worker e aggiorna il GeoJSON. */
  async function withGeometry(dir: Direction, dr: DirResult): Promise<DirResult> {
    const session = sessionRef.current;
    if (!session || !dr.result.routes.length) return dr;
    const plan = planGeometry(dir, dr);
    const cache = pathCacheRef.current;
    const missing: { from: number; to: number }[] = [];
    const missingKeys: string[] = [];
    const seen = new Set<string>();
    for (const lg of plan.legs) {
      const k = lg.from + '>' + lg.to;
      if (!cache.has(k) && !seen.has(k)) {
        seen.add(k);
        missing.push(lg);
        missingKeys.push(k);
      }
    }
    if (missing.length) {
      try {
        const out = await session.paths(missing);
        for (let i = 0; i < missingKeys.length; i++) {
          const a = out.offsets[i];
          const b = out.offsets[i + 1];
          const coords: [number, number][] = [];
          for (let j = a; j < b; j++) coords.push([out.coords[j * 2], out.coords[j * 2 + 1]]);
          cache.set(missingKeys[i], coords);
        }
      } catch {
        // sessione chiusa/annullata: restano le linee rette
      }
    }
    const byVehicle = new Map(plan.routes.map((r) => [r.vehicleId, r]));
    const newRoutes = dr.sched.routes.map((route) => {
      const rp = byVehicle.get(route.vehicleId);
      if (!rp) return route;
      const pts: [number, number][] = [rp.start];
      const add = (pt: [number, number]) => {
        const last = pts[pts.length - 1];
        if (!last || Math.abs(last[0] - pt[0]) > 1e-7 || Math.abs(last[1] - pt[1]) > 1e-7) pts.push(pt);
      };
      for (const k of rp.keys) {
        const poly = cache.get(k);
        if (poly && poly.length) for (const pt of poly) add(pt);
      }
      if (rp.end) add(rp.end);
      if (pts.length < 2) return route;
      return { ...route, line: pts };
    });
    const features = dr.sched.geojson.features.map((f) => {
      const props = f.properties as { kind?: string; vehicleId?: string };
      if (f.geometry.type === 'LineString' && props.kind === 'route' && props.vehicleId) {
        const r = newRoutes.find((x) => x.vehicleId === props.vehicleId);
        if (r) {
          return {
            ...f,
            geometry: { type: 'LineString' as const, coordinates: r.line as unknown as number[][] },
          };
        }
      }
      return f;
    });
    return { ...dr, sched: { ...dr.sched, routes: newRoutes, geojson: { ...dr.sched.geojson, features } } };
  }

  async function moveStop(dir: Direction, stopIdx: number, vehicleId: string) {
    const dr = dirResults[dir];
    if (!dr) return;
    const stopId = dr.prepared.stops[stopIdx]?.id;
    if (!stopId) return;
    const nextLocks = { ...locks[dir], [stopId]: vehicleId };
    setLocks((l) => ({ ...l, [dir]: nextLocks }));
    const updated = await withGeometry(dir, finalizeDir(dr.prepared, nextLocks));
    setDirResults((prev) => ({ ...prev, [dir]: updated }));
  }

  async function toggleLock(dir: Direction, stopId: string, currentVehicleId: string) {
    const dr = dirResults[dir];
    if (!dr) return;
    const nextLocks = { ...locks[dir] };
    if (nextLocks[stopId]) delete nextLocks[stopId];
    else nextLocks[stopId] = currentVehicleId;
    setLocks((l) => ({ ...l, [dir]: nextLocks }));
    const updated = await withGeometry(dir, finalizeDir(dr.prepared, nextLocks));
    setDirResults((prev) => ({ ...prev, [dir]: updated }));
  }

  function cancelCalc() {
    abortRef.current?.abort();
  }

  // ---- scenario: salva/carica JSON ----
  function currentScenario(): Scenario {
    const stopEntries = addresses.map((a) => ({ ...a }));
    return {
      versione: 1,
      creato: new Date().toISOString(),
      regionId,
      regionIds,
      school,
      vehicles,
      params,
      stops: stopEntries.map((a) => ({
        key: a.key,
        via: a.via,
        civico: a.civico,
        cap: a.cap,
        comune: a.comune,
        lat: coordsByKey[a.key]?.lat,
        lon: coordsByKey[a.key]?.lon,
      })),
      kids: valid.map((c) => ({
        id: c.id,
        nome: c.nome,
        via: c.via,
        civico: c.civico,
        cap: c.cap,
        comune: c.comune,
        usaAndata: c.usaAndata,
        usaRitorno: c.usaRitorno,
        viaRitorno: c.viaRitorno,
        civicoRitorno: c.civicoRitorno,
        capRitorno: c.capRitorno,
        comuneRitorno: c.comuneRitorno,
        wc: c.wc,
      })),
      ...(fakeStops.length ? { fakeStops } : {}),
      locks,
    };
  }

  async function saveScenarioFile() {
    try {
      const { downloadText, scenarioJson } = await import('../core/export');
      const sc = currentScenario();
      let out = scenarioJson(sc);
      const pwd = scenarioPassword.trim();
      let encrypted = false;
      if (pwd) {
        const { encryptScenarioText } = await import('../core/crypto');
        // già trimmata qui: normalizeScenarioPassword() fa lo stesso trim in apertura
        out = await encryptScenarioText(out, pwd);
        encrypted = true;
      }
      downloadText(`scenario-scuolabus-${new Date().toISOString().slice(0, 10)}.json`, out, 'application/json');
      setScenarioPassword('');
      setNotice(encrypted ? 'Scenario JSON cifrato scaricato: senza password non si apre.' : 'Scenario JSON scaricato.');
    } catch (e) {
      setError(isChunkLoadError(e) ? chunkLoadErrorMessage('salvataggio scenario') : `Salvataggio non riuscito: ${(e as Error).message || e}`);
    }
  }

  async function applyScenarioText(text: string) {
    try {
      let regionHints: string[] = [];
      try {
        const raw = JSON.parse(text) as unknown;
        if (isRecord(raw)) {
          if (Array.isArray(raw.regionIds)) regionHints = raw.regionIds.filter((x): x is string => typeof x === 'string');
          if (!regionHints.length && typeof raw.regionId === 'string') regionHints = [raw.regionId];
        }
      } catch {
        /* il parse vero segnala l'errore */
      }
      const targetRegions = regionHints.length
        ? regionHints.map((id) => regions.find((r) => r.id === id)).filter((r): r is RegionInfo => !!r)
        : selectedRegions;
      if (regionHints.length && !targetRegions.length) throw new Error(`area «${regionHints[0]}» non disponibile`);
      const { parseScenario } = await import('../core/export');
      const parsed = parseScenario(
        text,
        targetRegions.length
          ? { bbox: unionBbox(targetRegions), areaName: targetRegions.map((r) => r.nome).join(' + ') }
          : undefined,
      );
      // la chiave si ricalcola dall'indirizzo: quello che c'è nel file non entra in cache così com'è
      const stops = parsed.stops.map((st) => ({ ...st, key: geoKey(st.via, st.civico, st.comune) }));
      const sc = { ...parsed, stops };
      // la geocache salvata non viene sovrascritta in silenzio, e le coordinate nuove si chiedono
      const cache = loadGeocache();
      let conflicts = 0;
      let fresh = 0;
      let withCoords = 0;
      for (const st of stops) {
        if (st.lat == null || st.lon == null) continue;
        withCoords++;
        const old = cache[st.key];
        if (!old) fresh++;
        else if (Math.abs(old[0] - st.lat) > 1e-6 || Math.abs(old[1] - st.lon) > 1e-6) conflicts++;
      }
      let writeCache = true;
      if (conflicts > 0 || fresh > 0) {
        const parts: string[] = [];
        if (conflicts) parts.push(`${conflicts} diverse da quelle già salvate`);
        if (fresh) parts.push(`${fresh} nuove`);
        writeCache = await askConfirm({
          title: 'Coordinate nello scenario',
          text: `Lo scenario contiene ${withCoords} indirizzi con coordinate (${parts.join(', ')}). Le salvo nella cache di questo browser?`,
          confirmLabel: 'Salva nella cache',
          cancelLabel: 'No, solo per questo scenario',
        });
      }
      if (sc.regionIds?.length) setRegionIds(sc.regionIds.filter((id) => regions.some((r) => r.id === id)));
      else if (sc.regionId) setRegionIds([sc.regionId]);
      setSchool(sc.school);
      setVehicles(sc.vehicles);
      setParams(sc.params);
      setLocks(sc.locks);
      setFakeStops(sc.fakeStops || []);
      setManualKids([]);
      const nextMap: Record<string, GeoState> = {};
      for (const st of stops) {
        if (st.lat != null && st.lon != null) {
          if (writeCache) saveGeocacheEntry(st.key, st.lat, st.lon);
          nextMap[st.key] = {
            status: 'confermato',
            conf: 1,
            best: { id: -1, street: st.via, num: st.civico, cap: st.cap, city: st.comune, lat: st.lat, lon: st.lon, conf: 1 },
            candidates: [],
            lat: st.lat,
            lon: st.lon,
          };
        }
      }
      setGeoMap(nextMap);
      setChildren(
        sc.kids.map((k, i) => ({
          id: k.id || `s${i}`,
          sourceRow: i + 1,
          nome: k.nome,
          via: k.via,
          civico: k.civico,
          cap: k.cap,
          comune: k.comune,
          usaAndata: k.usaAndata,
          usaRitorno: k.usaRitorno,
          viaRitorno: k.viaRitorno,
          civicoRitorno: k.civicoRitorno,
          capRitorno: k.capRitorno,
          comuneRitorno: k.comuneRitorno,
          wc: k.wc,
          errors: [],
        })),
      );
      setWorkbook(null);
      setDirResults({});
      setNotice(
        writeCache
          ? 'Scenario caricato: premi «Calcola percorsi».'
          : 'Scenario caricato (coordinate non salvate in cache): premi «Calcola percorsi».',
      );
    } catch (e) {
      setError(
        isChunkLoadError(e)
          ? chunkLoadErrorMessage('caricamento scenario')
          : `Scenario non valido: ${(e as Error).message || e}`,
      );
    }
  }

  async function loadScenarioFile(file: File | null | undefined) {
    if (!file) return;
    setError('');
    setImportError('');
    if (file.size > MAX_FILE_BYTES) {
      setError(`Scenario troppo grande (${(file.size / 1048576).toFixed(1)} MB): massimo ${MAX_FILE_BYTES / 1048576} MB.`);
      return;
    }
    try {
      const text = await file.text();
      const { scenarioTextIsEncrypted } = await import('../core/crypto');
      if (scenarioTextIsEncrypted(text)) {
        setPendingEncrypted({ name: file.name, text });
        setScenarioPassword('');
        return;
      }
      await applyScenarioText(text);
    } catch (e) {
      setError(
        isChunkLoadError(e)
          ? chunkLoadErrorMessage('caricamento scenario')
          : `Scenario non valido: ${(e as Error).message || e}`,
      );
    }
  }

  async function openEncryptedScenario() {
    if (!pendingEncrypted) return;
    setError('');
    try {
      const { decryptScenarioText, normalizeScenarioPassword } = await import('../core/crypto');
      // stessa normalizzazione del salvataggio: gli spazi iniziali/finali non contano
      const plain = await decryptScenarioText(pendingEncrypted.text, normalizeScenarioPassword(scenarioPassword));
      setPendingEncrypted(null);
      setScenarioPassword('');
      await applyScenarioText(plain);
    } catch (e) {
      setError(`Scenario non apribile: ${(e as Error).message || e}`);
    }
  }

  function clearAllLocal() {
    clearAllLocalData();
    const defaultRegion = regions[0]?.id || '';
    setPresets({});
    setPresetName('');
    setWorkbook(null);
    setSheetIdx(0);
    setSheetHeaderModes({});
    setMapping({});
    setChildren([]);
    setManualKids([]);
    setManualError(null);
    setFakeStops([]);
    setGeoMap({});
    setEditQueries({});
    setEditOpen({});
    setSchool(defaultSchool);
    setVehicles(defaultVehicles);
    setParams(DEFAULT_PARAMS);
    setLocks({ andata: {}, ritorno: {} });
    setDirResults({});
    setDirection('andata');
    setPrintPayload(null);
    setMapImage(null);
    setMapQuery('');
    setMapSuggestions([]);
    setMapSearchEmpty(false);
    setSearchPoint(null);
    setPickTarget(null);
    setSelectedKey(null);
    setImportError('');
    setError('');
    setStep('import');
    setRegionIds(defaultRegion ? [defaultRegion] : []);
    setNotice('Tutti i dati locali sono stati cancellati.');
    lastConfigJsonRef.current = configSnapshot({
      regionIds: defaultRegion ? [defaultRegion] : [],
      vehicles: defaultVehicles,
      school: defaultSchool,
      params: DEFAULT_PARAMS,
      mapping: {},
    });
  }

  // ---- stampa / export ----
  function buildPrint(): Scenario {
    return currentScenario();
  }

  function captureMapImage(): string | null {
    try {
      const m = mapRef.current;
      if (!m) return null;
      return m.getCanvas().toDataURL('image/png');
    } catch {
      return null;
    }
  }

  /** Avviso prima di esportare: solo se il foglio contiene i nomi completi. */
  async function confirmMinors(): Promise<boolean> {
    if (nameMode !== 'full') return true;
    return askConfirm({
      title: 'Esportare con i nomi completi?',
      text: 'Il foglio contiene nomi e indirizzi di minori. Puoi scegliere «Solo iniziali» o «Solo numero di bambini» qui sopra.',
      confirmLabel: 'Continua',
    });
  }

  async function openPrint() {
    if (!(await confirmMinors())) return;
    // aspetta che la mappa abbia finito di caricare i tile (max 2 s) per avere lo screenshot
    const m = mapRef.current;
    if (m && !m.loaded()) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 2000);
        m.once('idle', () => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    setMapImage(captureMapImage());
    setPrintPayload(buildPrint());
    setTimeout(() => window.print(), 120);
  }

  async function doExportExcel() {
    if (!(await confirmMinors())) return;
    try {
      const { exportExcel } = await import('../core/export');
      exportExcel({
        scenario: buildPrint(),
        results: dirResults,
        regionName: regionNames,
        nameMode,
        showWc,
      });
      setNotice('Excel scaricato.');
    } catch (e) {
      setError(isChunkLoadError(e) ? chunkLoadErrorMessage('esportazione Excel') : `Esportazione non riuscita: ${(e as Error).message || e}`);
    }
  }

  function addrLabel(key: string): string {
    const a = addresses.find((x) => x.key === key);
    return a ? `${titleCase(a.via)} ${a.civico}${a.cap ? ` (${a.cap})` : ''}, ${titleCase(a.comune)}` : key;
  }

  const activeRes = dirResults[direction];
  const stale = !!resultSignature && resultSignature !== makeSignature() && !computing;

  const markers = useMemo<MapMarker[]>(() => {
    if (step === 'results' && activeRes) {
      const out: MapMarker[] = [];
      for (const r of activeRes.sched.routes) {
        for (const s of r.stops) {
          out.push({ lon: s.lon, lat: s.lat, label: String(s.order), color: r.color, kind: 'stop', title: `${s.order}. ${s.label} (${fmtTime(s.arriveMin)})` });
        }
      }
      out.push({ lon: school.lon, lat: school.lat, label: 'S', color: '#004080', kind: 'school', title: school.name });
      for (const v of vehicles) {
        if (!v.forward && !v.return) continue;
        out.push({ lon: v.depot.lon, lat: v.depot.lat, label: 'P', color: '#334155', kind: 'depot', title: v.depot.label || `Rimessa ${v.name}` });
      }
      return out;
    }
    if (step === 'geocode' && selectedKey && coordsByKey[selectedKey]) {
      return [];
    }
    return [];
  }, [step, activeRes, school, vehicles, selectedKey, coordsByKey]);

  const features = step === 'results' && activeRes ? activeRes.sched.geojson.features : [];

  const pickPoint = useMemo(() => {
    if (!pickTarget) return null;
    if (pickTarget.kind === 'address') {
      const g = geoMap[pickTarget.key];
      if (g?.lat != null && g?.lon != null) return { lat: g.lat, lon: g.lon };
      const e = addresses.find((a) => a.key === pickTarget.key);
      void e;
      return null;
    }
    if (pickTarget.kind === 'school') return { lat: school.lat, lon: school.lon };
    if (pickTarget.kind === 'fake') return null;
    const v = vehicles.find((x) => x.id === pickTarget.vehicleId);
    return v ? { lat: v.depot.lat, lon: v.depot.lon } : null;
  }, [pickTarget, geoMap, addresses, school, vehicles]);

  const mapCenterPick = selectedKey && coordsByKey[selectedKey] ? coordsByKey[selectedKey] : null;

  const stepIdx = Math.max(0, STEPS.findIndex((s) => s.id === step));

  // ---- render ----
  return (
    <div className="app">
      <header className="app-head">
        <h1>Percorso Scuolabus</h1>
        <p className="muted">
          Carichi, geocodifichi, calcoli e stampi. Tutto nel browser: i nomi restano qui.
        </p>
        <nav className="steps" aria-label="Fasi di lavoro">
          <ol className="steps-list">
            {STEPS.map((s, i) => {
              const active = step === s.id;
              const done = !active && i < stepIdx;
              return (
                <li key={s.id}>
                  <button
                    type="button"
                    className={`step-btn${active ? ' active' : ''}${done ? ' done' : ''}`}
                    aria-current={active ? 'step' : undefined}
                    aria-label={`Passo ${i + 1} di ${STEPS.length}: ${s.label}${done ? ' (completato)' : ''}`}
                    onClick={() => setStep(s.id)}
                  >
                    <span className="step-num" aria-hidden="true">
                      {done ? <CheckIcon /> : i + 1}
                    </span>
                    {s.label}
                  </button>
                </li>
              );
            })}
          </ol>
          <button type="button" className="btn secondary small" onClick={() => setStep('import')}>
            Nuovo file
          </button>
        </nav>
        <p className="step-current" aria-hidden="true">
          Passo {stepIdx + 1} di {STEPS.length} · {STEPS[stepIdx]?.label}
        </p>
        {warm &&
          (warm.state === 'done' && appReady ? (
            <Alert kind="success" role="status">
              <span className="alert-title">Dati offline pronti</span>
              Mappa e indirizzi già scaricati: l’app funziona anche senza rete.
            </Alert>
          ) : (
            <p className="small muted" role="status">
              Preparo i dati per l’offline… {warm.done}/{warm.total}
            </p>
          ))}
      </header>

      {error && (
        <Alert kind="danger" role="alert" onClose={() => setError('')}>
          {error}
        </Alert>
      )}
      {notice && (
        <Alert kind="success" role="status" onClose={() => setNotice('')}>
          {notice}
        </Alert>
      )}

      {/* ---------- STEP 1: IMPORT ---------- */}
      {step === 'import' && (
        <div>
          <section className="card">
            <h2>Carica il file</h2>
            <div className="row">
              <div className="field">
                <label htmlFor="file-input">File Excel o CSV (.xlsx, .xls, .csv) — obbligatorio</label>
                <input
                  id="file-input"
                  type="file"
                  accept=".xlsx,.xls,.csv,text/csv"
                  aria-invalid={importError ? true : undefined}
                  aria-describedby={importError ? 'import-error' : undefined}
                  onChange={(e) => onFile(e.target.files?.[0])}
                />
              </div>
              <div className="field">
                <label htmlFor="scenario-input">…oppure riapri uno scenario JSON</label>
                <input id="scenario-input" type="file" accept=".json,application/json" onChange={(e) => loadScenarioFile(e.target.files?.[0])} />
              </div>
            </div>
            {importError && (
              <Alert kind="danger" id="import-error" role="alert">
                {importError}
              </Alert>
            )}
            {ambiguousHeader && (
              <div className="first-row-question" role="group" aria-label="Prima riga del foglio">
                <p className="small">
                  La prima riga del foglio non sembra un’intestazione. <strong>Contiene i titoli delle colonne?</strong>
                </p>
                <div className="row">
                  <button type="button" className="btn secondary small" onClick={() => answerFirstRow(true)}>
                    Sì, sono titoli
                  </button>
                  <button type="button" className="btn secondary small" onClick={() => answerFirstRow(false)}>
                    No, è già un bambino
                  </button>
                </div>
                <p className="small muted">
                  Finché non rispondi la prima riga resta tra i bambini e le colonne si chiamano «Colonna 1», «Colonna 2», …
                </p>
              </div>
            )}
            {pendingEncrypted && (
              <div className="encrypted-panel">
                <h3>Scenario protetto da password</h3>
                <p className="small">«{pendingEncrypted.name}» è cifrato: inserisci la password per aprirlo.</p>
                <div className="row">
                  <div className="field">
                    <label htmlFor="scenario-open-password">Password</label>
                    <input
                      id="scenario-open-password"
                      type="password"
                      value={scenarioPassword}
                      onChange={(e) => setScenarioPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void openEncryptedScenario();
                        }
                      }}
                    />
                  </div>
                  <button type="button" className="btn" onClick={() => void openEncryptedScenario()}>
                    Apri scenario
                  </button>
                  <button
                    type="button"
                    className="btn secondary"
                    onClick={() => {
                      setPendingEncrypted(null);
                      setScenarioPassword('');
                    }}
                  >
                    Annulla
                  </button>
                </div>
              </div>
            )}
            <p className="small">
              File di prova:{' '}
              <a href={dataUrl('data/mock-bambini.xlsx')} download>
                mock-bambini.xlsx
              </a>{' '}
              (Excel «sporco»: refuso, indirizzo inesistente, ritorno diverso, wc, righe da sistemare) ·{' '}
              <a href={dataUrl('data/bambini-40.csv')} download>
                bambini-40.csv
              </a>{' '}
              (40 bambini in CSV)
            </p>
            <p className="small">
              Modello vuoto da compilare:{' '}
              <a href={dataUrl('data/modello-bambini.xlsx')} download>
                modello-bambini.xlsx
              </a>{' '}
              (solo le colonne che servono, con due righe di esempio)
            </p>
            <p className="small muted">
              Nessun upload: il file viene letto direttamente dal browser. I nomi dei bambini non vengono salvati
              in cache; la cache di geocoding contiene solo indirizzo normalizzato → coordinate.
            </p>
            <div className="row" style={{ marginTop: 10 }}>
              <button
                type="button"
                className="btn danger small"
                onClick={async () => {
                  const ok = await askConfirm({
                    title: 'Cancellare i dati locali?',
                    text: 'Rimuove configurazione, preset e cache indirizzi salvati in questo browser. I bambini importati restano solo finché non ricarichi la pagina.',
                    confirmLabel: 'Cancella i dati',
                    danger: true,
                  });
                  if (ok) clearAllLocal();
                }}
              >
                Cancella tutti i dati locali
              </button>
              <span className="small muted">Rimuove configurazione, preset e cache indirizzi da questo browser.</span>
            </div>
          </section>

          {workbook && sheet && (
            <>
              <section className="card">
                <h2>Foglio e colonne</h2>
                <div className="row">
                  {workbook.sheets.length > 1 && (
                    <div className="field">
                      <label htmlFor="sheet-select">Foglio</label>
                      <select id="sheet-select" value={sheetIdx} onChange={(e) => selectSheet(Number(e.target.value))}>
                        {workbook.sheets.map((s, i) => (
                          <option key={s.name} value={i}>
                            {s.name} ({s.rows.length} righe)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="preset-select">Preset mappatura</label>
                    <select
                      id="preset-select"
                      value=""
                      onChange={(e) => {
                        if (e.target.value) applyPreset(e.target.value);
                      }}
                    >
                      <option value="">— scegli un preset —</option>
                      {Object.keys(presets).map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="preset-name">Salva preset come</label>
                    <div className="row">
                      <input id="preset-name" value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder="Es. Comune 2026" />
                      <button type="button" className="btn secondary" onClick={savePreset} disabled={!presetName.trim()}>
                        Salva
                      </button>
                    </div>
                  </div>
                </div>

                <div className="mapping-grid">
                  {FIELDS.map((f) => (
                    <div className="field" key={f.key}>
                      <label htmlFor={`map-${f.key}`}>
                        {f.label}
                        {f.hint ? <span className="muted small"> ({f.hint})</span> : null}
                      </label>
                      <select
                        id={`map-${f.key}`}
                        value={mapping[f.key] == null ? '' : String(mapping[f.key])}
                        onChange={(e) => {
                          const v = e.target.value === '' ? null : Number(e.target.value);
                          setMapping((m) => ({ ...m, [f.key]: v }));
                          setGeoMap({});
                        }}
                      >
                        <option value="">— non usata —</option>
                        {sheet.headers.map((h, i) => (
                          <option key={i} value={i}>
                            {String.fromCharCode(65 + (i % 26))} · {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>

                <h3>Anteprima (prime 20 righe)</h3>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        {FIELDS.map((f) => (
                          <th key={f.key}>{f.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows(sheet, mapping).map((row, i) => (
                        <tr key={i}>
                          {row.map((cell, j) => (
                            <td key={j}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="card">
                <h2>Controllo righe</h2>
                <p>
                  <span className="badge ok">{valid.length} bambini validi</span>{' '}
                  <span className={`badge ${invalid.length ? 'warn' : 'ok'}`}>{invalid.length} righe da sistemare</span>
                </p>
                {invalid.length > 0 && (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Riga</th>
                          <th>Nome</th>
                          <th>Via</th>
                          <th>Problema</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invalid.slice(0, 50).map((c) => (
                          <tr key={c.id}>
                            <td>{c.sourceRow}</td>
                            <td>{c.nome || '—'}</td>
                            <td>
                              {c.via} {c.civico}
                            </td>
                            <td>{c.errors.join('; ')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="row" style={{ marginTop: 10 }}>
                  <button type="button" className="btn" disabled={!valid.length} onClick={() => setStep('geocode')}>
                    Avanti: indirizzi →
                  </button>
                  <span className="small muted">
                    {addresses.length} indirizzi unici ({addresses.filter((a) => a.andata).length} andata,{' '}
                    {addresses.filter((a) => a.ritorno).length} ritorno)
                  </span>
                </div>
              </section>
            </>
          )}
        </div>
      )}

      {/* ---------- STEP 2: GEOCODING ---------- */}
      {step === 'geocode' && (
        <div>
          <section className="card">
            <h2>Aree dati e geocoding</h2>
            <div className="row">
              <div className="field" style={{ flex: 1, minWidth: 280 }}>
                <span className="field-label">Aree dati (indice civici + mappa)</span>
                <div className="region-checks" role="group" aria-label="Aree dati">
                  {regions.map((r) => {
                    const on = regionIds.includes(r.id);
                    return (
                      <label key={r.id} className="check region-check">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={on && regionIds.length === 1}
                          onChange={() => toggleRegion(r.id)}
                        />
                        <span>
                          {r.nome} — {r.civici} civici, {Math.round(r.quotaVia * 100)}% con via ({r.build})
                        </span>
                      </label>
                    );
                  })}
                </div>
                <span className="small muted">
                  Puoi selezionare più aree: gli indirizzi si cercano in tutte e la mappa le mostra insieme.
                </span>
              </div>
              <div className="field">
                <span className={`badge ${resolvedCount === addresses.length ? 'ok' : 'warn'}`} role="status">
                  {resolvedCount}/{addresses.length} indirizzi pronti
                </span>
              </div>
            </div>
            {geoBusy && (
              <p role="status" className="small">
                Geocodifica in corso… {progress ? `${progress.done}/${progress.total}` : ''}
              </p>
            )}
            {geoError && (
              <Alert kind="danger" role="alert">
                {geoError}
              </Alert>
            )}
            {region && (
              <p className="small muted">
                Soglie: ≥ 0.85 trovato · 0.55–0.85 da confermare · sotto 0.55 non trovato. Nessun match sotto 0.85
                viene accettato da solo: conferma o correggi (anche cliccando sulla mappa).
              </p>
            )}
          </section>

          <div className="geo-layout">
            <section className="card geo-list-card">
              <h3>Indirizzi da geocodificare</h3>
              {!addresses.length && <p className="muted">Importa prima un file con almeno un indirizzo.</p>}
              <details className="manual-add">
                <summary>Aggiungi un indirizzo a mano</summary>
                <form
                  className="manual-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addManualChild();
                  }}
                >
                  <div className="row">
                    <div className="field">
                      <label htmlFor="manual-nome">Nome bambino (facoltativo)</label>
                      <input
                        id="manual-nome"
                        value={manualForm.nome}
                        onChange={(e) => setManualForm((f) => ({ ...f, nome: e.target.value }))}
                        placeholder="Es. Mario Rossi"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="manual-via">Via (obbligatorio)</label>
                      <input
                        id="manual-via"
                        value={manualForm.via}
                        onChange={(e) => setManualForm((f) => ({ ...f, via: e.target.value }))}
                        placeholder="Es. Via Roma"
                        aria-invalid={manualError?.field === 'via' ? true : undefined}
                        aria-describedby={manualError?.field === 'via' ? 'manual-via-error' : undefined}
                      />
                      {manualError?.field === 'via' && (
                        <p className="field-error" id="manual-via-error" role="alert">
                          <SvgIcon>{ICONS.danger}</SvgIcon>
                          {manualError.msg}
                        </p>
                      )}
                    </div>
                    <div className="field">
                      <label htmlFor="manual-civico">Civico (facoltativo)</label>
                      <input
                        id="manual-civico"
                        value={manualForm.civico}
                        onChange={(e) => setManualForm((f) => ({ ...f, civico: e.target.value }))}
                        placeholder="12"
                      />
                    </div>
                  </div>
                  <div className="row">
                    <div className="field">
                      <label htmlFor="manual-cap">CAP (facoltativo)</label>
                      <input
                        id="manual-cap"
                        value={manualForm.cap}
                        onChange={(e) => setManualForm((f) => ({ ...f, cap: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="manual-comune">Comune (facoltativo)</label>
                      <input
                        id="manual-comune"
                        value={manualForm.comune}
                        onChange={(e) => setManualForm((f) => ({ ...f, comune: e.target.value }))}
                        placeholder="Es. Neviano degli Arduini"
                      />
                    </div>
                  </div>
                  <div className="row manual-checks">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={manualForm.usaAndata}
                        aria-invalid={manualError?.field === 'modo' ? true : undefined}
                        aria-describedby={manualError?.field === 'modo' ? 'manual-modo-error' : undefined}
                        onChange={(e) => setManualForm((f) => ({ ...f, usaAndata: e.target.checked }))}
                      />{' '}
                      Andata
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={manualForm.usaRitorno}
                        aria-invalid={manualError?.field === 'modo' ? true : undefined}
                        aria-describedby={manualError?.field === 'modo' ? 'manual-modo-error' : undefined}
                        onChange={(e) => setManualForm((f) => ({ ...f, usaRitorno: e.target.checked }))}
                      />{' '}
                      Ritorno
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={manualForm.wc}
                        onChange={(e) => setManualForm((f) => ({ ...f, wc: e.target.checked }))}
                      />{' '}
                      Carrozzina
                    </label>
                  </div>
                  {manualError?.field === 'modo' && (
                    <p className="field-error" id="manual-modo-error" role="alert">
                      <SvgIcon>{ICONS.danger}</SvgIcon>
                      {manualError.msg}
                    </p>
                  )}
                  <button type="submit" className="btn secondary">
                    Aggiungi indirizzo
                  </button>
                </form>
              </details>
              {manualKids.length > 0 && (
                <ul className="manual-list" aria-label="Indirizzi aggiunti a mano">
                  {manualKids.map((k) => (
                    <li key={k.id} className="small">
                      <span>
                        {k.nome}: {k.via} {k.civico}
                        {k.comune ? `, ${k.comune}` : ''}
                      </span>{' '}
                      <button type="button" className="btn secondary small" onClick={() => removeManualChild(k.id)}>
                        Rimuovi
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <ul className="addr-list">
                {addresses.map((a) => {
                  const g = geoMap[a.key];
                  const resolved = g?.lat != null && g?.lon != null;
                  const open = editOpen[a.key] ?? !resolved;
                  const badgeCls = resolved ? 'ok' : g?.status === 'dubbio' ? 'warn' : g ? 'err' : '';
                  const badgeText = !g
                    ? 'in coda'
                    : resolved
                      ? g.status === 'manuale'
                        ? 'segnato sulla mappa'
                        : g.status === 'confermato'
                          ? 'confermato'
                          : `trovato ${g.conf.toFixed(2)}`
                      : g.status === 'dubbio'
                        ? `da confermare ${g.conf.toFixed(2)}`
                        : 'non trovato';
                  return (
                    <li key={a.key} className={`addr-item${selectedKey === a.key ? ' selected' : ''}`}>
                      <div className="addr-head">
                        <button
                          type="button"
                          className="addr-title"
                          onClick={() => {
                            setSelectedKey(a.key);
                            setEditOpen((o) => ({ ...o, [a.key]: true }));
                          }}
                        >
                          {titleCase(a.via)} {a.civico}, {titleCase(a.comune)}
                          {a.cap ? ` ${a.cap}` : ''}
                        </button>
                        <span className="small muted">
                          {a.andata > 0 && `${a.andata} andata `}
                          {a.ritorno > 0 && `${a.ritorno} ritorno`}
                        </span>
                        <span className={`badge ${badgeCls}`}>{badgeText}</span>
                        <button
                          type="button"
                          className="btn secondary small"
                          aria-expanded={open}
                          onClick={() => setEditOpen((o) => ({ ...o, [a.key]: !open }))}
                        >
                          {open ? 'Chiudi' : 'Modifica'}
                        </button>
                      </div>
                      {g?.best && g.best.street && (
                        <div className="small">
                          match: {g.best.street} {g.best.num}, {g.best.city} · {g.best.lat.toFixed(5)},{' '}
                          {g.best.lon.toFixed(5)}
                        </div>
                      )}
                      {resolved && g?.status === 'manuale' && (
                        <div className="small muted">
                          posizione {g.lat!.toFixed(5)}, {g.lon!.toFixed(5)}
                        </div>
                      )}
                      {open && (
                        <div className="addr-actions">
                          {g && g.candidates.length > 0 && (
                            <div className="row">
                              {g.candidates.slice(0, 4).map((c) => (
                                <button
                                  key={`${c.street}-${c.num}-${c.city}-${c.lat}`}
                                  type="button"
                                  className="btn secondary small"
                                  title="Accetta questo risultato dell'indice come posizione dell'indirizzo"
                                  onClick={() => acceptCandidate(a.key, c)}
                                >
                                  {c.street ? `Usa ${c.street} ${c.num}, ${c.city} (${c.conf.toFixed(2)})` : `Usa ${c.city} (centro) (${c.conf.toFixed(2)})`}
                                </button>
                              ))}
                            </div>
                          )}
                          <div className="fix-block">
                            <label className="small muted" htmlFor={`edit-${a.key}`}>
                              1 · Correggi il testo e cerca nell’indice (via, civico, comune o CAP)
                            </label>
                            <div className="row">
                              <input
                                id={`edit-${a.key}`}
                                value={editQueries[a.key] ?? `${a.via} ${a.civico}${a.comune ? `, ${a.comune}` : ''}`}
                                onChange={(e) => setEditQueries((q) => ({ ...q, [a.key]: e.target.value }))}
                                placeholder="Via, civico e comune (es. Via Roma 12, 43036 Fidenza)"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    searchEdited(a.key);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="btn secondary small"
                                title="Cerca questo testo nell'indice indirizzi e usa il miglior risultato"
                                onClick={() => searchEdited(a.key)}
                              >
                                Cerca indirizzo
                              </button>
                            </div>
                          </div>
                          <div className="fix-block">
                            <span className="small muted">2 · Oppure scegli tu il punto sulla mappa</span>
                            <div className="row">
                              <button
                                type="button"
                                className={
                                  pickTarget?.kind === 'address' && pickTarget.key === a.key
                                    ? 'btn small'
                                    : 'btn secondary small'
                                }
                                aria-pressed={pickTarget?.kind === 'address' && pickTarget.key === a.key}
                                title="Attiva il segnaposto: poi clicca sulla mappa (o trascinalo) nel punto giusto"
                                onClick={() => startPick({ kind: 'address', key: a.key })}
                              >
                                {pickTarget?.kind === 'address' && pickTarget.key === a.key
                                  ? 'Clicca sulla mappa…'
                                  : 'Segna sulla mappa'}
                              </button>
                              {pickTarget?.kind === 'address' && pickTarget.key === a.key && (
                                <button type="button" className="btn secondary small" onClick={() => setPickTarget(null)}>
                                  Annulla
                                </button>
                              )}
                              {g && (
                                <button
                                  type="button"
                                  className="btn secondary small"
                                  title="Torna al match automatico per questo indirizzo"
                                  onClick={() => void resetAddress(a)}
                                >
                                  Ripristina
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="row" style={{ marginTop: 10 }}>
                <button type="button" className="btn" disabled={!resolvedCount} onClick={() => setStep('config')}>
                  Avanti: scuola e mezzi →
                </button>
                <button
                  type="button"
                  className="btn secondary"
                  disabled={geoBusy}
                  onClick={() => {
                    if (geoBusy || !addresses.length) return;
                    clearGeocache();
                    setGeoMap({});
                    setEditQueries({});
                    setGeoError('');
                    setMapSuggestions([]);
                    setNotice('Cache correzioni svuotata: ricalcolo gli indirizzi…');
                    void runGeocode(addresses);
                  }}
                >
                  Svuota cache correzioni
                </button>
                <label className="check small">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setRemember(on);
                      setRememberCorrections(on);
                      if (!on) clearGeocache();
                      setNotice(
                        on
                          ? 'Le correzioni scelte o confermate restano su questo computer fino al 1º settembre.'
                          : 'Cache correzioni spenta: nulla viene ricordato su questo computer.',
                      );
                    }}
                  />
                  Ricorda le correzioni su questo computer (scadenza 1º settembre)
                </label>
                <span className="small muted">{pendingAddresses.length} ancora da risolvere</span>
              </div>
            </section>

            <section className="card map-card geo-map-card" ref={mapCardRef}>
              <h3>Mappa</h3>
              {mapSearchUI()}
              {pickTarget?.kind === 'address' && (
                <div className="pick-banner">
                  <Alert kind="warning">
                    Clicca sulla mappa per posizionare «{addrLabel(pickTarget.key)}» (oppure trascina il segnaposto)
                  </Alert>
                  <button type="button" className="btn secondary small" onClick={() => setPickTarget(null)}>
                    Annulla (Esc)
                  </button>
                </div>
              )}
              {pickTarget && (
                <p className="small muted">
                  {pickPoint
                    ? `Segnaposto: ${pickPoint.lat.toFixed(5)}, ${pickPoint.lon.toFixed(5)} — clicca sulla mappa o trascinalo per spostarlo.`
                    : 'Clicca sulla mappa nel punto giusto: puoi ingrandire con la rotella e trascinare la mappa.'}
                </p>
              )}
              {region ? (
                <Suspense fallback={<div className="map-view map-placeholder" aria-hidden="true">Caricamento mappa…</div>}><MapView
                  mapUrl={dataUrl(region.map)}
                  mapUrls={mapUrls}
                mapBounds={mapBounds}
                  bbox={areaBbox}
                  minzoom={minZoom}
                  maxzoom={maxZoom}
                  pickMode={!!pickTarget}
                  pickPoint={pickPoint || mapCenterPick}
                  focusPoint={searchPoint}
                  onPick={onMapPick}
                  onReady={(m) => (mapRef.current = m)}
                  height={420}
                  ariaLabel="Mappa per correggere gli indirizzi"
                /></Suspense>
              ) : (
                <p className="muted">Caricamento aree…</p>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ---------- STEP 3: CONFIG ---------- */}
      {step === 'config' && (
        <div className="geo-layout config-layout">
          <div className="config-col">
          <section className="card">
            <h2>Scuola</h2>
            <div className="row">
              <div className="field">
                <label htmlFor="school-name">Nome scuola</label>
                <input id="school-name" value={school.name} onChange={(e) => setSchool((s) => ({ ...s, name: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="school-lat">Latitudine</label>
                <input
                  id="school-lat"
                  type="number"
                  step="0.00001"
                  value={school.lat}
                  onChange={(e) => setSchool((s) => ({ ...s, lat: Number(e.target.value) }))}
                />
              </div>
              <div className="field">
                <label htmlFor="school-lon">Longitudine</label>
                <input
                  id="school-lon"
                  type="number"
                  step="0.00001"
                  value={school.lon}
                  onChange={(e) => setSchool((s) => ({ ...s, lon: Number(e.target.value) }))}
                />
              </div>
              <button
                type="button"
                className="btn secondary"
                title="Attiva il segnaposto: poi clicca sulla mappa nel punto della scuola"
                onClick={() => startPick({ kind: 'school' })}
              >
                Scegli sulla mappa
              </button>
            </div>
          </section>

          <section className="card">
            <h2>Veicoli</h2>
            {vehicles.map((v, vi) => (
              <div className="vehicle-card" key={v.id}>
                <div className="row">
                  <div className="field">
                    <label htmlFor={`v-name-${vi}`}>Nome</label>
                    <input
                      id={`v-name-${vi}`}
                      value={v.name}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, name: e.target.value } : x)))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`v-seats-${vi}`}>Posti</label>
                    <input
                      id={`v-seats-${vi}`}
                      type="number"
                      min={0}
                      max={120}
                      value={v.seats}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, seats: Math.max(0, Number(e.target.value)) } : x)))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`v-wc-${vi}`}>Posti carrozzina</label>
                    <input
                      id={`v-wc-${vi}`}
                      type="number"
                      min={0}
                      max={10}
                      value={v.wc}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, wc: Math.max(0, Number(e.target.value)) } : x)))
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`v-color-${vi}`}>Colore</label>
                    <input
                      id={`v-color-${vi}`}
                      type="color"
                      value={v.color}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, color: e.target.value } : x)))
                      }
                    />
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={v.acc}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, acc: e.target.checked } : x)))
                      }
                    />{' '}
                    Accompagnatore (−1 posto)
                  </label>
                </div>
                <div className="row">
                  <div className="field">
                    <label htmlFor={`v-depot-lat-${vi}`}>Rimessa lat</label>
                    <input
                      id={`v-depot-lat-${vi}`}
                      type="number"
                      step="0.00001"
                      value={v.depot.lat}
                      onChange={(e) =>
                        setVehicles((vs) =>
                          vs.map((x) => (x.id === v.id ? { ...x, depot: { ...x.depot, lat: Number(e.target.value) } } : x)),
                        )
                      }
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`v-depot-lon-${vi}`}>Rimessa lon</label>
                    <input
                      id={`v-depot-lon-${vi}`}
                      type="number"
                      step="0.00001"
                      value={v.depot.lon}
                      onChange={(e) =>
                        setVehicles((vs) =>
                          vs.map((x) => (x.id === v.id ? { ...x, depot: { ...x.depot, lon: Number(e.target.value) } } : x)),
                        )
                      }
                    />
                  </div>
                  <button
                    type="button"
                    className="btn secondary"
                    title="Attiva il segnaposto: poi clicca sulla mappa nel punto della rimessa"
                    onClick={() => startPick({ kind: 'depot', vehicleId: v.id })}
                  >
                    Rimessa sulla mappa
                  </button>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={v.forward}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, forward: e.target.checked } : x)))
                      }
                    />{' '}
                    Disponibile andata
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={v.return}
                      onChange={(e) =>
                        setVehicles((vs) => vs.map((x) => (x.id === v.id ? { ...x, return: e.target.checked } : x)))
                      }
                    />{' '}
                    Disponibile ritorno
                  </label>
                  <button
                    type="button"
                    className="btn danger small"
                    onClick={() => setVehicles((vs) => vs.filter((x) => x.id !== v.id))}
                    disabled={vehicles.length <= 1}
                  >
                    Rimuovi
                  </button>
                </div>
              </div>
            ))}
            <button
              type="button"
              className="btn secondary small"
              onClick={() =>
                setVehicles((vs) => [
                  ...vs,
                  {
                    id: `v${Date.now().toString(36)}`,
                    name: `Scuolabus ${vs.length + 1}`,
                    seats: 30,
                    wc: 0,
                    acc: false,
                    depot: { lat: school.lat, lon: school.lon, label: 'Rimessa' },
                    color: VEHICLE_COLORS[vs.length % VEHICLE_COLORS.length],
                    forward: true,
                    return: true,
                    returnToDepot: true,
                  },
                ])
              }
            >
              + Aggiungi veicolo
            </button>
          </section>

          <section className="card">
            <h2>Tappe finte (facoltative)</h2>
            <p className="small muted">
              Una tappa finta non ha bambini: serve a far passare lo scuolabus da un punto preciso (es. una strada
              larga invece di una scorciatoia stretta). Viene visitata in andata e in ritorno.
            </p>
            {fakeStops.length > 0 && (
              <ul className="fake-list">
                {fakeStops.map((f) => (
                  <li key={f.id} className="row">
                    <label className="sr-only" htmlFor={`fake-label-${f.id}`}>
                      Etichetta tappa tecnica
                    </label>
                    <input
                      id={`fake-label-${f.id}`}
                      value={f.label}
                      onChange={(e) =>
                        setFakeStops((list) => list.map((x) => (x.id === f.id ? { ...x, label: e.target.value } : x)))
                      }
                    />
                    <span className="small muted">
                      {f.lat.toFixed(5)}, {f.lon.toFixed(5)}
                    </span>
                    <button
                      type="button"
                      className="btn danger small"
                      onClick={() => setFakeStops((list) => list.filter((x) => x.id !== f.id))}
                    >
                      Rimuovi
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button"
              className="btn secondary small"
              title="Attiva il segnaposto: poi clicca sulla mappa nel punto da far percorrere"
              onClick={() => startPick({ kind: 'fake' })}
            >
              ＋ Aggiungi tappa finta sulla mappa
            </button>
            {pickTarget?.kind === 'fake' && (
              <Alert kind="warning">Clicca sulla mappa nel punto dove far passare l’autobus</Alert>
            )}
          </section>

          <section className="card">
            <h2>
              Orari, vincoli e obiettivo{' '}
              <InfoTip id="params-tip" label="Spiegazione dei campi orari, vincoli e obiettivo">
                <strong>Cosa significano i campi</strong>
                <dl className="tip-list">
                  <dt>Ingresso a scuola (andata)</dt>
                  <dd>ora entro cui l’autobus deve arrivare a scuola; determina la partenza dalla rimessa.</dd>
                  <dt>Prima salita consentita</dt>
                  <dd>nessun bambino può essere preso prima di quest’ora (vuoto = nessun limite).</dd>
                  <dt>Partenza rimessa da / entro</dt>
                  <dd>finestra in cui l’autobus può uscire dalla rimessa.</dd>
                  <dt>Uscita da scuola (ritorno)</dt>
                  <dd>ora di partenza da scuola per il giro di ritorno.</dd>
                  <dt>Sosta per tappa / per bambino</dt>
                  <dd>secondi persi a ogni fermata: base fissa più un piccolo tempo per ogni bambino che sale o scende.</dd>
                  <dt>Coefficiente tempi</dt>
                  <dd>maggiora i tempi di percorrenza (1,15 = +15%) per tenere conto del traffico reale.</dd>
                  <dt>Max tempo a bordo</dt>
                  <dd>minuti massimi di viaggio per un bambino; oltre, la tappa è tra i non serviti per «tempo a bordo» (vuoto = senza limite).</dd>
                  <dt>Obiettivo</dt>
                  <dd>a parità di veicoli usati, minimizza i km oppure il tempo di servizio.</dd>
                  <dt>Ritorno in rimessa</dt>
                  <dd>a fine giro di ritorno l’autobus torna in rimessa invece di fermarsi all’ultima tappa.</dd>
                </dl>
              </InfoTip>
            </h2>
            <div className="params-grid">
              <div className="field">
                <label htmlFor="p-arriveby">Ingresso a scuola (andata)</label>
                <input
                  id="p-arriveby"
                  type="time"
                  value={fmtTime(params.arriveByMin)}
                  onChange={(e) => {
                    const v = parseTime(e.target.value);
                    if (v != null) setParams((p) => ({ ...p, arriveByMin: v }));
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="p-firstpickup">Prima salita consentita</label>
                <input
                  id="p-firstpickup"
                  type="time"
                  value={params.firstPickupMin != null ? fmtTime(params.firstPickupMin) : ''}
                  onChange={(e) => {
                    const v = parseTime(e.target.value);
                    setParams((p) => ({ ...p, firstPickupMin: v }));
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="p-slo">Partenza rimessa da</label>
                <input
                  id="p-slo"
                  type="time"
                  value={fmtTime(params.sLoMin)}
                  onChange={(e) => {
                    const v = parseTime(e.target.value);
                    if (v != null) setParams((p) => ({ ...p, sLoMin: v }));
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="p-shi">Partenza rimessa entro</label>
                <input
                  id="p-shi"
                  type="time"
                  value={fmtTime(params.sHiMin)}
                  onChange={(e) => {
                    const v = parseTime(e.target.value);
                    if (v != null) setParams((p) => ({ ...p, sHiMin: v }));
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="p-leaveat">Uscita da scuola (ritorno)</label>
                <input
                  id="p-leaveat"
                  type="time"
                  value={fmtTime(params.leaveAtMin)}
                  onChange={(e) => {
                    const v = parseTime(e.target.value);
                    if (v != null) setParams((p) => ({ ...p, leaveAtMin: v }));
                  }}
                />
              </div>
              <div className="field">
                <label htmlFor="p-service">Sosta per tappa (s)</label>
                <input
                  id="p-service"
                  type="number"
                  min={0}
                  value={params.service}
                  onChange={(e) => setParams((p) => ({ ...p, service: Math.max(0, Number(e.target.value)) }))}
                />
              </div>
              <div className="field">
                <label htmlFor="p-servicekid">Sosta per bambino (s)</label>
                <input
                  id="p-servicekid"
                  type="number"
                  min={0}
                  value={params.servicePerKid}
                  onChange={(e) => setParams((p) => ({ ...p, servicePerKid: Math.max(0, Number(e.target.value)) }))}
                />
              </div>
              <div className="field">
                <label htmlFor="p-coef">Coefficiente tempi</label>
                <input
                  id="p-coef"
                  type="number"
                  step="0.01"
                  min={1}
                  max={2}
                  value={params.coef}
                  onChange={(e) => setParams((p) => ({ ...p, coef: Math.max(1, Number(e.target.value) || 1.15) }))}
                />
              </div>
              <div className="field">
                <label htmlFor="p-maxride">Max tempo a bordo (min, vuoto = senza limite)</label>
                <input
                  id="p-maxride"
                  type="number"
                  min={1}
                  value={params.maxRide ?? ''}
                  onChange={(e) =>
                    setParams((p) => ({ ...p, maxRide: e.target.value === '' ? null : Math.max(1, Number(e.target.value)) }))
                  }
                />
              </div>
              <div className="field">
                <label htmlFor="p-objective">Obiettivo (a parità di veicoli)</label>
                <select
                  id="p-objective"
                  value={params.objective}
                  onChange={(e) => setParams((p) => ({ ...p, objective: e.target.value === 'time' ? 'time' : 'dist' }))}
                >
                  <option value="dist">Minimizza km</option>
                  <option value="time">Minimizza tempo</option>
                </select>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={params.returnDepot}
                  onChange={(e) => setParams((p) => ({ ...p, returnDepot: e.target.checked }))}
                />{' '}
                Ritorno in rimessa a fine giro
              </label>
            </div>
            <div className="row" style={{ marginTop: 10 }}>
              <button type="button" className="btn" onClick={runSolve} disabled={computing}>
                Calcola percorsi
              </button>
              <button type="button" className="btn secondary" onClick={() => setStep('geocode')}>
                ← Indietro
              </button>
              <span className="small muted">
                Le tappe senza coordinate vengono elencate tra i non serviti; il calcolo non si blocca.
              </span>
            </div>
          </section>
          </div>

          <section className="card map-card geo-map-card" ref={mapCardRef}>
            <h3>Mappa (scuola e rimesse)</h3>
            {region ? (
              <>
                {mapSearchUI()}
                {pickTarget && (
                  <Alert kind="warning">
                    {pickTarget.kind === 'fake'
                      ? 'Clicca sulla mappa per aggiungere una tappa finta'
                      : `Clicca sulla mappa (o trascina il segnaposto) per: ${
                          pickTarget.kind === 'school' ? 'la scuola' : pickTarget.kind === 'depot' ? 'la rimessa' : 'l’indirizzo'
                        }`}
                  </Alert>
                )}
                {pickTarget && pickPoint && (
                  <p className="small muted">Segnaposto: {pickPoint.lat.toFixed(5)}, {pickPoint.lon.toFixed(5)}</p>
                )}
                <Suspense fallback={<div className="map-view map-placeholder" aria-hidden="true">Caricamento mappa…</div>}><MapView
                  mapUrl={dataUrl(region.map)}
                  mapUrls={mapUrls}
                  mapBounds={mapBounds}
                  bbox={areaBbox}
                  minzoom={minZoom}
                  maxzoom={maxZoom}
                  pickMode={!!pickTarget}
                  pickPoint={pickPoint}
                  focusPoint={searchPoint}
                  onPick={onMapPick}
                  markers={[
                    { lon: school.lon, lat: school.lat, label: 'S', color: '#004080', kind: 'school', title: school.name },
                    ...vehicles.map((v) => ({
                      lon: v.depot.lon,
                      lat: v.depot.lat,
                      label: 'P',
                      color: '#334155',
                      kind: 'depot' as const,
                      title: v.depot.label || v.name,
                    })),
                    ...fakeStops.map((f) => ({
                      lon: f.lon,
                      lat: f.lat,
                      label: 'T',
                      color: '#5c6f82',
                      kind: 'stop' as const,
                      title: f.label,
                    })),
                  ]}
                  onReady={(m) => (mapRef.current = m)}
                  height={420}
                  ariaLabel="Mappa per scegliere scuola e rimesse"
                /></Suspense>
              </>
            ) : (
              <p className="muted">Caricamento aree…</p>
            )}
          </section>
        </div>
      )}

      {/* ---------- STEP 4: RISULTATI ---------- */}
      {step === 'results' && (
        <div ref={resultsRef}>
          <section className="card">
            <h2>Percorsi calcolati</h2>
            {computing && (
              <div className="progress-box" role="status" aria-live="polite">
                <p>{progress?.label || 'Calcolo in corso…'}</p>
                <progress value={progress?.done ?? 0} max={progress?.total || 1} />
                <span className="small muted">
                  {progress ? `${progress.done}/${progress.total}` : ''}
                </span>
                <button type="button" className="btn danger small" onClick={cancelCalc}>
                  Annulla
                </button>
              </div>
            )}
            {!computing && !activeRes && (
              <p className="muted">
                Nessun risultato ancora. Vai a <button type="button" className="btn secondary small" onClick={() => setStep('config')}>Scuola e mezzi</button> e premi «Calcola percorsi».
              </p>
            )}
            {!computing && activeRes && (
              <>
                <div className="row">
                  <div className="row">
                    <button
                      type="button"
                      className={`btn${direction === 'andata' ? '' : ' secondary'}`}
                      onClick={() => setDirection('andata')}
                    >
                      Andata
                    </button>
                    <button
                      type="button"
                      className={`btn${direction === 'ritorno' ? '' : ' secondary'}`}
                      onClick={() => setDirection('ritorno')}
                    >
                      Ritorno
                    </button>
                  </div>
                  <div className="small muted">
                    {direction === 'andata' ? 'Rimessa → tappe → scuola' : 'Scuola → tappe → fine'}
                    {' · '}
                    calcolo in {activeRes.result.ms} ms
                  </div>
                </div>
                {stale && (
                  <Alert kind="warning" role="status">
                    Configurazione modificata dopo il calcolo: premi «Ricalcola».
                  </Alert>
                )}
                <p>
                  <strong>{activeRes.sched.vehiclesUsed}</strong> veicoli usati ·{' '}
                  {fmtKm(activeRes.sched.distM)} totali · {fmtDur(activeRes.sched.durationSec)} di servizio ·{' '}
                  {activeRes.sched.unserved.reduce((n, u) => n + u.kids.length, 0)} bambini non serviti
                </p>
                <div className="row">
                  <button type="button" className="btn secondary" onClick={runSolve} disabled={computing}>
                    Ricalcola
                  </button>
                  <button type="button" className="btn secondary" onClick={openPrint}>
                    Stampa foglio di marcia
                  </button>
                  <button type="button" className="btn secondary" onClick={doExportExcel}>
                    Esporta Excel
                  </button>
                  <button type="button" className="btn secondary" onClick={saveScenarioFile}>
                    Salva scenario JSON
                  </button>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <div className="field">
                    <label htmlFor="name-mode">Nomi su foglio di marcia ed Excel</label>
                    <select id="name-mode" value={nameMode} onChange={(e) => setNameMode(e.target.value as NameMode)}>
                      <option value="full">Completi</option>
                      <option value="initials">Solo iniziali</option>
                      <option value="count">Solo numero di bambini</option>
                    </select>
                  </div>
                  <label className="check small">
                    <input id="show-wc" type="checkbox" checked={showWc} onChange={(e) => setShowWc(e.target.checked)} />{' '}
                    <span className="icon-inline"><WheelchairIcon /></span> carrozzine sul foglio
                  </label>
                </div>
                <details className="scenario-password">
                  <summary className="small">Proteggi lo scenario con password</summary>
                  <div className="field">
                    <label htmlFor="scenario-password">Password (vuota = file in chiaro)</label>
                    <input
                      id="scenario-password"
                      type="password"
                      value={scenarioPassword}
                      onChange={(e) => setScenarioPassword(e.target.value)}
                    />
                  </div>
                  <p className="small muted">
                    Cifratura AES-GCM con chiave PBKDF2 nel browser, nessun server. <strong>Senza password il file non si
                    recupera.</strong>
                  </p>
                </details>
              </>
            )}
          </section>

          {activeRes && (
            <>
              {activeRes.sched.unserved.length > 0 && (
                <section className="card">
                  <h3>Non serviti ({activeRes.sched.unserved.length} tappe)</h3>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Tappa</th>
                          <th>Bambini</th>
                          <th>Motivo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeRes.sched.unserved.map((u, i) => (
                          <tr key={`${u.stop}-${i}`}>
                            <td>{u.label}</td>
                            <td>{u.kids.map((k) => k.nome).join(', ') || '—'}</td>
                            <td>
                              <span className="badge err">{REASON_LABEL[u.reason]}</span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              <section className="card">
                <h3>Veicoli — {direction}</h3>
                <div className="table-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Veicolo</th>
                        <th>Tappe</th>
                        <th>Km</th>
                        <th>Durata</th>
                        <th>Posti</th>
                        <th>Carrozzine</th>
                        <th>Partenza</th>
                        <th>Arrivo</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeRes.sched.routes.map((r) => (
                        <tr key={r.vehicleId}>
                          <td>
                            <span className="color-dot" style={{ background: r.color }} /> {r.vehicleName}
                          </td>
                          <td>{r.stops.length}</td>
                          <td>{fmtKm(r.distM)}</td>
                          <td>{fmtDur(r.durationSec)}</td>
                          <td>
                            {r.seats}/{r.seatsCap}
                          </td>
                          <td>
                            {r.wc}/{r.wcCap}
                          </td>
                          <td>{fmtTime(r.startMin)}</td>
                          <td>{fmtTime(r.endMin)}</td>
                        </tr>
                      ))}
                      {activeRes.sched.routes.length === 0 && (
                        <tr>
                          <td colSpan={8}>Nessun percorso per questa direzione.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              {activeRes.sched.routes.map((r) => (
                <section className="card" key={`route-${r.vehicleId}`}>
                  <h3>
                    <span className="color-dot" style={{ background: r.color }} /> {r.vehicleName} —{' '}
                    {r.stops.length} tappe
                  </h3>
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Orario</th>
                          <th>Tappa</th>
                          <th>Tratto</th>
                          <th>Bambini</th>
                          <th>A bordo</th>
                          <th>Sposta / blocca</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.stops.map((s) => {
                          const stopId = activeRes.prepared.stops[s.stop]?.id || '';
                          const lockedTo = locks[direction][stopId];
                          return (
                            <tr key={s.stop}>
                              <td>{s.order}</td>
                              <td>{fmtTime(s.arriveMin)}</td>
                              <td>{s.label}</td>
                              <td>
                                {fmtKm(s.legDistM)} · {fmtDur(s.legTimeSec)}
                              </td>
                              <td>
                                {s.kids.map((k, ki) => (
                                  <span key={ki}>
                                    {ki > 0 ? ', ' : ''}
                                    {k.nome}
                                    {k.wc && (
                                      <>
                                        {' '}
                                        <span className="icon-inline">
                                          <WheelchairIcon />
                                          <span className="sr-only"> (carrozzina)</span>
                                        </span>
                                      </>
                                    )}
                                  </span>
                                ))}
                              </td>
                              <td>{fmtDur(s.rideSec)}</td>
                              <td>
                                <label className="sr-only" htmlFor={`move-${direction}-${s.stop}`}>
                                  Sposta tappa su veicolo
                                </label>
                                <select
                                  id={`move-${direction}-${s.stop}`}
                                  value={r.vehicleId}
                                  onChange={(e) => moveStop(direction, s.stop, e.target.value)}
                                >
                                  {activeRes.prepared.vehicles.map((v) => (
                                    <option key={v.id} value={v.id}>
                                      {v.name}
                                    </option>
                                  ))}
                                </select>{' '}
                                <label className="check small">
                                  <input
                                    type="checkbox"
                                    checked={!!lockedTo}
                                    onChange={() => toggleLock(direction, stopId, r.vehicleId)}
                                  />{' '}
                                  bloccata
                                </label>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}

              {region && (
                <section className="card map-card">
                  <h3>Mappa — {direction}</h3>
                  <Suspense fallback={<div className="map-view map-placeholder" aria-hidden="true">Caricamento mappa…</div>}><MapView
                    mapUrl={dataUrl(region.map)}
                    mapUrls={mapUrls}
                mapBounds={mapBounds}
                    bbox={areaBbox}
                    minzoom={minZoom}
                    maxzoom={maxZoom}
                    features={features}
                    markers={markers}
                    fitToContent
                    onReady={(m) => (mapRef.current = m)}
                    height={520}
                    ariaLabel={`Mappa dei percorsi ${direction}`}
                  /></Suspense>
                  <p className="small muted">
                    ©{' '}
                    <a href="https://www.openstreetmap.org/copyright" rel="noopener">OpenStreetMap contributors</a> ·{' '}
                    <a href="https://esa-worldcover.org" rel="noopener">ESA WorldCover</a> · Protomaps — percorsi
                    ottimizzati con euristica (veicoli minimi, poi {params.objective === 'dist' ? 'km' : 'tempo'}).
                  </p>
                </section>
              )}
            </>
          )}
        </div>
      )}

      {confirmReq && (
        <ConfirmDialog
          opts={confirmReq.opts}
          onDone={(ok) => {
            confirmReq.resolve(ok);
            setConfirmReq(null);
          }}
        />
      )}

      {printPayload && (
        <PrintSheet
          scenario={printPayload}
          results={dirResults}
          regionName={regionNames}
          mapImage={mapImage}
          nameMode={nameMode}
          showWc={showWc}
        />
      )}
    </div>
  );
}
