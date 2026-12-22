import { describe, expect, it } from 'vitest';
import { Masker, redact, redactDeep } from '../src/safety/pii.js';
import { checkPincode, findMalformedPincode, findPincode } from '../src/geo/pincode.js';
import { detectLanguage, nextLanguage, requestedLanguage } from '../src/nlu/language.js';
import { RateLimiter } from '../src/lib/rateLimiter.js';
import { KeyedMutex } from '../src/lib/keyedMutex.js';
import { stableHash } from '../src/lib/ids.js';

describe('PII masking', () => {
  const m = () => new Masker({ name: 'Priya Raman', phone: '9876543210', address: '12/4 MG Road, Bengaluru' });
  it.each(['call me on 98765 43210', '+91-9876543210 pe call karo', '९८७६५४३२१० पर', 'mail a.b@x.co', 'pin 560034', 'pay to priya@okaxis', 'flat no 402 tower B-7', 'card 4111 1111 1111 1111', '12/4 MG Road, Bengaluru'])('leaks no digits or handles: %s', (s) => {
    const x = m(); const out = x.mask(s);
    expect(out.replace(/\[[A-Z]+_\d+\]/g, '')).not.toMatch(/\d|@/);
    expect(x.unmask(out)).toBe(s.replace(/[०-९]/g, (c) => String(c.charCodeAt(0) - 0x966)));
  });
  it('masks known names, not substrings', () => { expect(m().mask('Priya here, supriya is my sister')).toBe('[NAME_1] here, supriya is my sister'); });
  it('leaves dates and times readable to the model', () => expect(m().mask('kal 5 baje, 26 dec')).toBe('kal 5 baje, 26 dec'));
  it('redacts logs', () => { expect(redact('ph 9876543210')).toBe('ph [PHONE]'); expect(redactDeep({ customer_name: 'A', x: { note: '9876543210' } })).toEqual({ customer_name: '[redacted]', x: { note: '[PHONE]' } }); });
});
describe('pincode', () => {
  it('validates', () => {
    expect(checkPincode('560034')).toMatchObject({ ok: true, info: { state: 'KARNATAKA' } });
    expect(checkPincode('५६००३४').ok).toBe(true);
    expect(checkPincode('000000')).toMatchObject({ ok: false, reason: 'format' });
    expect(checkPincode('999999')).toMatchObject({ ok: false, reason: 'unknown' });
  });
  it('finds', () => { expect(findPincode('koramangala 560 034')).toBe('560034'); expect(findPincode('9876543210')).toBeUndefined(); expect(findPincode('+91 98765 43210')).toBeUndefined(); expect(findMalformedPincode('pincode is 56003')).toBe('56003'); });
});
describe('language', () => {
  it.each([['Please deliver tomorrow', 'en'], ['kal shaam ko bhej do', 'hinglish'], ['मुझे नहीं चाहिए', 'hi'], ['எனக்கு வேண்டாம்', 'ta'], ['naalaikku anuppunga', 'tanglish'], ['நாளைக்கு delivery பண்ணுங்க please', 'ta'], ["I don't want it", 'en'], ['do not send it to me', 'en'], ['order cancel kar do', 'hinglish'], ['enaku vendam', 'tanglish']])('%s', (s, l) => expect(detectLanguage(s)?.lang).toBe(l));
  it('is sticky on weak evidence', () => { expect(nextLanguage('ta', 'ok')).toBe('ta'); expect(nextLanguage('hi', 'yes')).toBe('hi'); expect(nextLanguage('en', 'haan bhej do kal')).toBe('hinglish'); });
  it('obeys explicit requests', () => { expect(requestedLanguage('hindi mein baat karo')).toBe('hi'); expect(requestedLanguage('Tamil please')).toBe('ta'); expect(requestedLanguage('in english')).toBe('en'); });
});
describe('primitives', () => {
  it('limiter never exceeds the window and serves high priority first', async () => {
    let t = 0; const starts: [string, number][] = [];
    const l = new RateLimiter(3, 1000, 1, () => t, async (ms) => { t += ms; await Promise.resolve(); });
    const go = (n: string, p: 'high' | 'low') => l.acquire(p).then(() => starts.push([n, t]));
    await Promise.all([...Array(6).keys()].map((i) => go(`l${i}`, 'low')).concat([go('h0', 'high'), go('h1', 'high')]));
    for (const [, s] of starts) expect(starts.filter(([, x]) => x > s - 1000 && x <= s).length).toBeLessThanOrEqual(3);
    const order = starts.map(([n]) => n); expect(order.indexOf('h1')).toBeLessThan(order.indexOf('l2'));
  });
  it('mutex serialises per key', async () => {
    const mx = new KeyedMutex(); const log: string[] = [];
    await Promise.all([mx.run('a', async () => { log.push('1s'); await new Promise((r) => setTimeout(r, 15)); log.push('1e'); }), mx.run('a', async () => { log.push('2s'); })]);
    expect(log).toEqual(['1s', '1e', '2s']);
  });
  it('hash ignores key order', () => expect(stableHash({ a: 1, b: { c: 2, d: 3 } })).toBe(stableHash({ b: { d: 3, c: 2 }, a: 1 })));
});
