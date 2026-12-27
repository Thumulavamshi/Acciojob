import { useState } from 'react';
import { api, LANG, useLoad } from './api.js';
interface Cfg { tone: 'friendly' | 'formal'; languages: string[]; allow: { prepaid: boolean; rto: boolean; address: boolean } }
const ALLOW = { address: 'Correct the address', prepaid: 'Switch to prepaid', rto: 'Confirm a return' } as const;
export function Brands({ locked }: { locked: boolean }) {
  const { data, error, reload } = useLoad<{ brand: string; config: Cfg }[]>('/api/ops/brands');
  const [msg, setMsg] = useState<{ brand: string; text: string; bad?: boolean } | null>(null);
  if (!data) return <div className="center"><p>{error ?? 'Loading…'}</p></div>;
  const save = async (brand: string, config: Cfg) => { try { await api(`/api/ops/brands/${encodeURIComponent(brand)}`, { method: 'PUT', body: config }); setMsg({ brand, text: 'Saved' }); } catch (e) { setMsg({ brand, text: (e as Error).message, bad: true }); } reload(); };
  return <main className="brands">{locked && <p className="note">You are looking around as a guest, so these can’t be changed.</p>}<fieldset disabled={locked}><p className="muted">Changes apply from the next message. When something is switched off, the agent sends that request to the desk. Refunds and discounts can’t be switched on.</p>
    <div className="tablewrap"><table><thead><tr><th>Brand</th><th>Tone</th><th>Agent may</th><th>Languages</th><th /></tr></thead><tbody>{data.map(({ brand, config: c }) => <tr key={brand}>
      <th scope="row">{brand}</th>
      <td><select aria-label={`Tone for ${brand}`} value={c.tone} onChange={(e) => void save(brand, { ...c, tone: e.target.value as Cfg['tone'] })}><option value="friendly">Friendly</option><option value="formal">Formal</option></select></td>
      <td>{(Object.keys(ALLOW) as (keyof typeof ALLOW)[]).map((k) => <label key={k}><input type="checkbox" checked={c.allow[k]} onChange={(e) => void save(brand, { ...c, allow: { ...c.allow, [k]: e.target.checked } })} />{ALLOW[k]}</label>)}</td>
      <td>{Object.entries(LANG).map(([k, v]) => <label key={k}><input type="checkbox" checked={c.languages.includes(k)} disabled={c.languages.length === 1 && c.languages.includes(k)} onChange={(e) => void save(brand, { ...c, languages: e.target.checked ? [...c.languages, k] : c.languages.filter((x) => x !== k) })} />{v}</label>)}</td>
      <td role="status" className={msg?.bad ? 'err' : 'muted'}>{msg?.brand === brand ? msg.text : ''}</td></tr>)}
      {!data.length && <tr><td colSpan={5} className="empty">Brands appear here once the first failed deliveries arrive.</td></tr>}</tbody></table></div></fieldset></main>;
}
