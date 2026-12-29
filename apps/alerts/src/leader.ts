import type { Redis } from '@driftline/node-kit';

const RENEW = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

/**
 * Single-leader election with a Redis lease (SET NX PX + compare-and-renew).
 * Several alert workers can run for availability; only the lease holder
 * evaluates rules, so a rule never fires twice for the same window. If the
 * leader dies, the lease expires and another instance takes over within one TTL.
 */
export class LeaderLease {
  private held = false;

  constructor(
    private redis: Redis,
    private key: string,
    private id: string,
    private ttlMs: number,
  ) {}

  get isLeader(): boolean {
    return this.held;
  }

  /** Acquire or renew; call more often than ttlMs (e.g. every ttl/3). */
  async refresh(): Promise<boolean> {
    if (this.held) {
      const renewed = Number(await this.redis.eval(RENEW, 1, this.key, this.id, this.ttlMs));
      this.held = renewed === 1;
    }
    if (!this.held) {
      this.held = (await this.redis.set(this.key, this.id, 'PX', this.ttlMs, 'NX')) === 'OK';
    }
    return this.held;
  }

  async release(): Promise<void> {
    if (this.held) await this.redis.eval(RELEASE, 1, this.key, this.id);
    this.held = false;
  }
}
