import { describe, it, expect } from 'vitest';
import { norm, normNum, splitCivico, diceBigrams } from '../norm.mjs';

describe('norm()', () => {
  it('minuscolo, accenti e punteggiatura', () => {
    expect(norm('Via XX Settembre')).toBe('via xx settembre');
    expect(norm("Via dell'Asilo")).toBe('via dell asilo');
    expect(norm('Città  Alta, (TO)')).toBe('citta alta to');
    expect(norm('  ')).toBe('');
    expect(norm(null)).toBe('');
  });

  it('abbreviazioni', () => {
    expect(norm('v. Roma')).toBe('via roma');
    expect(norm('V.le della Rimembranza')).toBe('viale della rimembranza');
    expect(norm('p.za Vittorio')).toBe('piazza vittorio');
    expect(norm('P.za Vittorio')).toBe('piazza vittorio');
    expect(norm('c.so Italia')).toBe('corso italia');
    expect(norm('str. del Molino')).toBe('strada del molino');
    expect(norm('fraz. San Giovanni')).toBe('frazione san giovanni');
    expect(norm('loc. Belvedere')).toBe('localita belvedere');
    expect(norm('p.le Marconi')).toBe('piazzale marconi');
  });

  it('idempotente', () => {
    for (const s of ['v. Roma', 'P.za della Vittoria', 'C.so Europa 12']) {
      expect(norm(norm(s))).toBe(norm(s));
    }
  });
});

describe('normNum()', () => {
  it('normalizza civici', () => {
    expect(normNum('12/A')).toBe('12a');
    expect(normNum('12 bis')).toBe('12bis');
    expect(normNum('12/14A')).toBe('1214a');
    expect(normNum(' 7 A ')).toBe('7a');
  });
});

describe('splitCivico()', () => {
  it('divide via e civico nei formati italiani', () => {
    expect(splitCivico('Via Prova 12/A')).toEqual({ street: 'Via Prova', num: '12/A' });
    expect(splitCivico('Via Prova, 12 bis')).toEqual({ street: 'Via Prova', num: '12 bis' });
    expect(splitCivico('Via Prova 12-14')).toEqual({ street: 'Via Prova', num: '12-14' });
    expect(splitCivico('Via Prova 12/14A')).toEqual({ street: 'Via Prova', num: '12/14A' });
    expect(splitCivico('Via Prova 7 A')).toEqual({ street: 'Via Prova', num: '7 A' });
    expect(splitCivico('Via 25 Aprile')).toEqual({ street: 'Via 25 Aprile', num: '' });
    expect(splitCivico('Via Prova')).toEqual({ street: 'Via Prova', num: '' });
    expect(splitCivico('')).toEqual({ street: '', num: '' });
  });
});

describe('diceBigrams()', () => {
  it('misura la similarità', () => {
    expect(diceBigrams('via roma', 'via roma')).toBe(1);
    expect(diceBigrams('via roma', 'via romma')).toBeGreaterThan(0.85);
    expect(diceBigrams('via roma', 'corso italia')).toBeLessThan(0.2);
    expect(diceBigrams('', '')).toBe(1);
  });
});
