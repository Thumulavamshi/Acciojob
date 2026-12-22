import { describe, expect, it } from 'vitest';
import { parseWhen } from '../src/nlu/datetime.js';
const T = '2026-12-22'; // Tuesday
const day = (s: string) => parseWhen(s, T).date;
describe('parseWhen dates', () => {
  it.each([
    ['please deliver tomorrow', '2026-12-23'], ['kal bhej do', '2026-12-23'], ['कल शाम को भेज दो', '2026-12-23'],
    ['naalaikku evening anuppunga', '2026-12-23'], ['நாளைக்கு மாலை அனுப்புங்க', '2026-12-23'], ['parso subah', '2026-12-24'],
    ['day after tomorrow pls', '2026-12-24'], ['நாளை மறுநாள்', '2026-12-24'], ['परसों दोपहर', '2026-12-24'], ['kal nahi, parso aana', '2026-12-24'],
    ['not tomorrow, friday', '2026-12-25'], ['shukravar ko', '2026-12-25'], ['வெள்ளிக்கிழமை', '2026-12-25'], ['tuesday', '2026-12-29'],
    ['26 dec', '2026-12-26'], ['Dec 26th', '2026-12-26'], ['26/12', '2026-12-26'], ['2 january morning', '2027-01-02'], ['27th', '2026-12-27'],
    ['3 din baad', '2026-12-25'], ['aaj hi', '2026-12-22'], ['2 tarikh', '2027-01-02'],
  ])('%s', (s, d) => expect(day(s)).toBe(d));
  it.each(['kal koi nahi aaya tha', 'flat 12/4 mg road', '2nd floor, 5th cross', 'ok', 'my number is 9876543210', 'sundar nagar', 'mango street'])('no date in: %s', (s) => expect(day(s)).toBeUndefined());
  it('complaint about yesterday plus request', () => expect(day('kal koi aaya nahi tha, parso bhejo')).toBe('2026-12-24'));
  it('flags past, impossible and ambiguous dates', () => {
    expect(parseWhen('20 dec', T).invalidDate).toBe('past');
    expect(parseWhen('31 feb', T).invalidDate).toBe('nonexistent');
    expect(parseWhen('tomorrow or friday', T)).toMatchObject({ alternatives: ['2026-12-23', '2026-12-25'], });
  });
});
describe('parseWhen times', () => {
  it.each([
    ['after 6pm', { from: 18 }], ['shaam 6 baje ke baad', { from: 18 }], ['between 10 and 12 am', { from: 10, to: 12 }], ['4-6 pm', { from: 16, to: 18 }],
    ['10am to 1pm', { from: 10, to: 13 }], ['5 baje', { from: 17, to: 18 }], ['before 11 am', { to: 11 }], ['subah 10 baje tak', { to: 10 }], ['maalai 5 manikku mela', { from: 17 }],
  ])('%s', (s, h) => expect(parseWhen(s, T).hours).toEqual(h));
  it.each([['tomorrow morning', 'morning'], ['दोपहर में', 'afternoon'], ['மாலையில்', 'evening'], ['after 6pm', 'evening'], ['11 am', 'morning'], ['kaalaila', 'morning'], ['raat ko', 'evening']])('%s', (s, p) => expect(parseWhen(s, T).part).toBe(p));
  it('26/12 is not a time range', () => expect(parseWhen('26-12', T).hours).toBeUndefined());
  it('anytime', () => expect(parseWhen('kal kabhi bhi', T)).toMatchObject({ anytime: true, date: '2026-12-23' }));
});
