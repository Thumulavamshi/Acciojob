import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { asciiDigits } from '../safety/pii.js';

/** India Post directory, bundled so the check works offline and costs no API budget. */
export interface PincodeInfo { pincode: string; districts: string[]; state: string; offices: string[]; delivery: boolean }

let table: Map<string, PincodeInfo> | undefined;
function load(): Map<string, PincodeInfo> {
  if (table) return table;
  table = new Map();
  const raw = gunzipSync(readFileSync(new URL('../../data/pincodes.psv.gz', import.meta.url))).toString('utf8');
  for (const line of raw.split('\n')) {
    const [pincode, d, state, o, del] = line.split('|');
    if (pincode) table.set(pincode, { pincode, districts: d ? d.split(';') : [], state: state ?? '', offices: o ? o.split(';') : [], delivery: del === '1' });
  }
  return table;
}

export const lookupPincode = (p: string): PincodeInfo | undefined => load().get(p);

export type PincodeCheck =
  | { ok: true; info: PincodeInfo }
  | { ok: false; reason: 'format' | 'unknown' | 'no_delivery'; info?: PincodeInfo };

export function checkPincode(raw: string): PincodeCheck {
  const p = asciiDigits(raw).replace(/\s/g, '');
  if (!/^[1-9]\d{5}$/.test(p)) return { ok: false, reason: 'format' };
  const info = lookupPincode(p);
  if (!info) return { ok: false, reason: 'unknown' };
  return info.delivery ? { ok: true, info } : { ok: false, reason: 'no_delivery', info };
}

/** First pincode in free text. Spaced form ("560 034") counts; a phone number doesn't. */
export function findPincode(text: string): string | undefined {
  const m = asciiDigits(text).match(/(?<![\d+])([1-9]\d{2})\s?(\d{3})(?!\s?\d)/);
  return m ? m[1]! + m[2]! : undefined;
}
/** A number offered as a pincode but with the wrong digit count ("pincode 56003"). */
export function findMalformedPincode(text: string): string | undefined {
  const t = asciiDigits(text);
  if (findPincode(t)) return undefined;
  return t.match(/(?:pin\s?code|pin|पिन\s?कोड|पिन|பின்\s?கோடு|பின்)\D{0,12}(\d{3,9})(?!\d)/iu)?.[1];
}
