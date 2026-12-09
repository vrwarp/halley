/**
 * Delivery of developer events to the control plane (`POST /internal/developer/events`).
 * Events are sent one at a time, in the order they were emitted, each retried with exponential
 * backoff. An event the control plane rejects outright (4xx other than 408/425/429) is dropped;
 * one that cannot be delivered after every attempt is dropped too, and both are logged.
 */
import { DEVELOPER_EVENTS_PATH, DeveloperEventSchema, type DeveloperEvent } from '@halley/shared';
import { errMessage, logger } from './log.js';
import { sleep } from './proc.js';

export interface EventClientOptions {
  controlPlaneUrl: string;
  /** Bearer token, read at each attempt (it may arrive through the handshake after startup). */
  getToken: () => string;
  fetch?: typeof fetch;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  requestTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export type DeliveryOutcome = 'delivered' | 'rejected' | 'gave_up';

export function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt - 1));
}

export class EventClient {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly requestTimeoutMs: number;
  private readonly sleepImpl: (ms: number) => Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(private readonly opts: EventClientOptions) {
    this.url = `${opts.controlPlaneUrl.replace(/\/+$/, '')}${DEVELOPER_EVENTS_PATH}`;
    this.fetchImpl = opts.fetch ?? fetch;
    this.maxAttempts = opts.maxAttempts ?? 10;
    this.baseDelayMs = opts.baseDelayMs ?? 500;
    this.maxDelayMs = opts.maxDelayMs ?? 30_000;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 15_000;
    this.sleepImpl = opts.sleep ?? ((ms) => sleep(ms));
  }

  /** Queues an event; resolves when it was delivered, rejected or given up on. Never rejects. */
  emit(event: DeveloperEvent): Promise<DeliveryOutcome> {
    const parsed = DeveloperEventSchema.safeParse(event);
    if (!parsed.success) {
      logger.error('events: refusing to send a malformed event', { type: event.type, issues: parsed.error.issues.length });
      return Promise.resolve('rejected');
    }
    const next = this.chain.then(() => this.deliver(parsed.data));
    this.chain = next;
    return next;
  }

  /** Resolves when everything queued so far has been dealt with. */
  async flush(): Promise<void> {
    await this.chain;
  }

  /** Stops retrying: queued events get one last attempt each. */
  stop(): void {
    this.stopped = true;
  }

  private async deliver(event: DeveloperEvent): Promise<DeliveryOutcome> {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      let why: string;
      try {
        const token = this.opts.getToken();
        const res = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify(event),
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        });
        if (res.ok) return 'delivered';
        const retryable = res.status >= 500 || res.status === 408 || res.status === 425 || res.status === 429;
        if (!retryable) {
          logger.error('events: control plane rejected an event', {
            type: event.type,
            jobId: event.jobId,
            status: res.status,
          });
          return 'rejected';
        }
        why = `HTTP ${res.status}`;
      } catch (err) {
        why = errMessage(err);
      }
      if (attempt === this.maxAttempts || this.stopped) {
        logger.error('events: giving up on an event', { type: event.type, jobId: event.jobId, attempts: attempt, why });
        return 'gave_up';
      }
      logger.warn('events: delivery failed; will retry', { type: event.type, jobId: event.jobId, attempt, why });
      await this.sleepImpl(backoffDelay(attempt, this.baseDelayMs, this.maxDelayMs));
    }
    return 'gave_up';
  }
}
