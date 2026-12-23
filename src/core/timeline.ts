import type { Queryable } from '../db/client.js';
export interface TimelineEntry { tenantId: string; awb: string; conversationId?: string | null; type: string; actor: 'agent' | 'customer' | 'ops' | 'system' | 'tms'; detail?: Record<string, unknown>; at?: string }
export async function addTimeline(q: Queryable, e: TimelineEntry): Promise<void> {
  await q.query('INSERT INTO timeline(tenant_id, awb, conversation_id, type, actor, detail, at) VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()))',
    [e.tenantId, e.awb, e.conversationId ?? null, e.type, e.actor, JSON.stringify(e.detail ?? {}), e.at ?? null]);
}
