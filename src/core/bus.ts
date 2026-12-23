import { EventEmitter } from 'node:events';
export interface BusEvent { kind: 'message' | 'conversation' | 'ndr' | 'timeline'; conversationId?: string; awb?: string }
/** In-process fan-out to browser event streams. Carries ids only, never customer text. */
export class Bus {
  private e = new EventEmitter().setMaxListeners(0);
  emit(ev: BusEvent) { this.e.emit('ev', ev); }
  on(fn: (ev: BusEvent) => void): () => void { this.e.on('ev', fn); return () => this.e.off('ev', fn); }
}
