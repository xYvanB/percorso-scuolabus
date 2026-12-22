// Normalizzazione indirizzi condivisa tra build dei dati (Node) e geocoder (browser).
// Chi modifica qui deve rigenerare i dataset (npm run data:build): i due lati devono restare identici.

const ABBREV = {
  v: 'via',
  via: 'via',
  pza: 'piazza',
  pzza: 'piazza',
  pz: 'piazza',
  piazza: 'piazza',
  cso: 'corso',
  corso: 'corso',
  str: 'strada',
  strl: 'strada',
  strada: 'strada',
  fraz: 'frazione',
  frazione: 'frazione',
  loc: 'localita',
  localita: 'localita',
  vle: 'viale',
  viale: 'viale',
  lgo: 'largo',
  largo: 'largo',
  pco: 'parco',
  parco: 'parco',
  piazzale: 'piazzale',
  ple: 'piazzale',
  circonv: 'circonvallazione',
  circonvallazione: 'circonvallazione',
  ss: 'statale',
  sp: 'provinciale',
  sr: 'regionale',
};

const DOTTED = [
  [/\bv\.?\s*le\b\.?/g, ' viale '],
  [/\bp\.?\s*za\b\.?/g, ' piazza '],
  [/\bp\.?\s*le\b\.?/g, ' piazzale '],
  [/\bc\.?\s*so\b\.?/g, ' corso '],
  [/\bfraz\.?\b/g, ' frazione '],
  [/\bloc\.?\b/g, ' localita '],
  [/\bstr\.?\b/g, ' strada '],
  [/\bv\.\s*/g, ' via '],
  [/\bp\.\s*/g, ' piazza '],
  [/\bc\.\s*/g, ' corso '],
];

/** Normalizza una via: minuscolo, senza accenti, punteggiatura a spazi, abbreviazioni espanse. */
export function norm(input) {
  let s = String(input ?? '');
  s = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const [re, rep] of DOTTED) s = s.replace(re, rep);
  s = s.replace(/[^a-z0-9]+/g, ' ').trim();
  if (!s) return '';
  const out = [];
  for (const tok of s.split(/\s+/)) out.push(ABBREV[tok] || tok);
  return out.join(' ');
}

/** Normalizza un civico: minuscolo, senza spazi, slash e puntini (12/A -> 12a, 12 bis -> 12bis). */
export function normNum(input) {
  return String(input ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s./\\-]+/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const CIV = String.raw`\d+(?:\s*(?:bis|ter|quater)\b|\s*[/-]\s*\d*\s*[A-Za-z]?(?:\s*(?:bis|ter|quater))?|\s*[A-Za-z]\b)?`;
const CIV_END = new RegExp(`[,\\s]+(${CIV})\\s*$`, 'i');

/** Divide "Via Roma 12/A" o "Via Roma, 12 bis" in { street, num }. */
export function splitCivico(input) {
  const s = String(input ?? '').trim();
  if (!s) return { street: '', num: '' };
  const m = s.match(CIV_END);
  if (m && m.index > 0) return { street: s.slice(0, m.index).trim(), num: m[1].trim() };
  return { street: s, num: '' };
}

/** Similarità di Dice sui bigrammi di due stringhe normalizzate. */
export function diceBigrams(a, b) {
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.length && !gb.length) return 1;
  if (!ga.length || !gb.length) return 0;
  const counts = new Map();
  for (const g of ga) counts.set(g, (counts.get(g) || 0) + 1);
  let inter = 0;
  for (const g of gb) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      inter++;
      counts.set(g, c - 1);
    }
  }
  return (2 * inter) / (ga.length + gb.length);
}

function bigrams(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  if (t.length === 1) return [t];
  const out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}
