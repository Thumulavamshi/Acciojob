import type { Lang } from '../nlu/language.js';

export type ReasonCode = 'CUSTOMER_NOT_REACHABLE' | 'ADDRESS_ISSUE' | 'FUTURE_DELIVERY_REQUESTED' | 'CUSTOMER_REFUSED' | 'COD_NOT_READY';
export const SLOTS = ['morning', 'afternoon', 'evening'] as const;
export type Slot = (typeof SLOTS)[number];

export interface Address { line1: string; landmark: string; city: string; pincode: string }

/** Everything the agent can do to the TMS. There is deliberately no refund, discount or cancel-charge op. */
export type WriteOp =
  | { type: 'address'; address: Address }
  | { type: 'prepaid' }
  | { type: 'reattempt'; date: string; slot: Slot; note?: string }
  | { type: 'rto'; reason: string }
  | { type: 'opt_out' };

export type WriteResult =
  | { status: 'ok'; paymentLink?: string }
  /** The TMS understood and said no (4xx). Retrying won't help; the customer or desk must act. */
  | { status: 'rejected'; httpStatus: number; message: string }
  /** Not confirmed within the reply budget; the outbox keeps trying. */
  | { status: 'pending' };

export type Asked = 'want' | 'when' | 'slot' | 'address' | 'line1' | 'landmark' | 'pincode' | 'pay' | 'change' | 'confirm' | null;
export type Phase = 'open' | 'confirming' | 'resolved' | 'closed' | 'handoff' | 'opted_out';
export type Outcome = 'reattempt' | 'address_update' | 'prepaid' | 'rto' | 'opt_out' | 'closed_abuse' | 'handoff' | 'no_reply';

export interface Draft {
  date?: string;
  slot?: Slot;
  note?: string;
  line1?: string;
  landmark?: string;
  noLandmark?: boolean;
  pincode?: string;
  city?: string;
  wantsAddress?: boolean;
  wantsPrepaid?: boolean;
  addressOk?: boolean;
}
export interface ConvState {
  phase: Phase;
  lang: Lang;
  asked: Asked;
  draft: Draft;
  pending: WriteOp[] | null;
  /** Ops the TMS has accepted (or that are queued) in this conversation. */
  done: WriteOp['type'][];
  booked?: { date: string; slot: Slot };
  outcome: Outcome | null;
  handoffReason?: string;
  /** The customer has said they want it, so a later "no" answers our question; it doesn't refuse the parcel. */
  wants?: boolean;
  /** The summary they said no to, in case the no was a slip. */
  kept?: WriteOp[];
  counts: { unclear: number; abuse: number; promise: number; rejects: number; /** turns in a row that settled nothing */ stuck?: number };
}
export const initialState = (lang: Lang): ConvState => ({ phase: 'open', lang, asked: null, draft: {}, pending: null, done: [], outcome: null, counts: { unclear: 0, abuse: 0, promise: 0, rejects: 0 } });

export interface BrandConfig {
  tone: 'friendly' | 'formal';
  languages: Lang[];
  allow: { prepaid: boolean; rto: boolean; address: boolean };
}
export interface CaseContext {
  brand: string;
  brandConfig: BrandConfig;
  reason: ReasonCode;
  remark: string;
  customerName: string;
  codAmount: number;
  paymentMode: string;
  item: string;
  address: { line1: string; city: string; pincode: string; landmark?: string };
}
