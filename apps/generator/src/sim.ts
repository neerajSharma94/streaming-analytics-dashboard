import type { ClientEvent } from '@driftline/shared';
import { COUNTRIES, concretePath, priceOf, REFERRERS, stateOf, USER_AGENTS, type Profile } from './model.js';
import type { Rng } from './random.js';

export interface SimEvent {
  ts: number;
  event: ClientEvent;
}

export interface Incident {
  type: 'spike' | 'errors' | 'outage';
  until: number;
  /** Traffic multiplier for spikes. */
  factor: number;
}

interface SimUser {
  anonymousId: string;
  userId: string | null;
  country: string;
  ua: string;
  /** Baseline chance this user comes back on a given day. */
  propensity: number;
  lastSeen: number;
}

const DAY = 86_400_000;
const MAX_POOL = 250_000;

/**
 * Generates whole sessions as timestamped events. Users are remembered in a
 * pool so some come back on later days (that's what makes retention cohorts
 * meaningful); each has a stable country and device.
 */
export class Simulator {
  private pool: SimUser[] = [];
  incident: Incident | null = null;
  /** Running mean of events per session, used to convert an event rate into a session rate. */
  avgEventsPerSession = 7;
  private sessionsGenerated = 0;
  private eventsGenerated = 0;

  constructor(
    readonly profile: Profile,
    private rng: Rng,
  ) {}

  activeIncident(ts: number): Incident | null {
    if (this.incident && ts < this.incident.until) return this.incident;
    return null;
  }

  private pickUser(ts: number): SimUser {
    if (this.pool.length > 50 && this.rng.chance(0.45)) {
      for (let i = 0; i < 6; i++) {
        const u = this.rng.pick(this.pool);
        const days = (ts - u.lastSeen) / DAY;
        if (days > 0.1 && this.rng.chance(u.propensity * Math.exp(-days / 12))) return u;
      }
    }
    return this.remember(ts);
  }

  /** Create a new user and add them to the pool. */
  private remember(ts: number): SimUser {
    const u: SimUser = {
      anonymousId: `anon_${this.rng.id(14)}`,
      userId: null,
      country: this.rng.weighted(COUNTRIES),
      ua: this.rng.weighted(USER_AGENTS),
      propensity: this.rng.weighted([
        [0.08, 60],
        [0.35, 30],
        [0.75, 10],
      ]),
      lastSeen: ts,
    };
    // Random replacement instead of FIFO: old users survive with exponentially
    // decaying probability, so retention curves taper over weeks instead of
    // falling off a cliff once the pool wraps.
    if (this.pool.length < MAX_POOL) this.pool.push(u);
    else this.pool[this.rng.int(0, MAX_POOL - 1)] = u;
    return u;
  }

  /**
   * Pre-populate the pool with `count` users last seen at random moments in
   * the `days` before `ts`, as if the site had been running for a while. A
   * simulation that starts mid-history (the in-browser demo) would otherwise
   * see far too many same-day repeat visits from its first users.
   */
  warmUp(count: number, ts: number, days = 30): void {
    for (let i = 0; i < count; i++) this.remember(ts - this.rng.next() * days * DAY);
  }

  session(start: number): SimEvent[] {
    const rng = this.rng;
    const incident = this.activeIncident(start);
    const user = this.pickUser(start);
    user.lastSeen = start;
    const sessionId = `s_${rng.id(16)}`;
    const referrer =
      incident?.type === 'spike' && rng.chance(0.7) ? 'https://news.ycombinator.com/' : rng.weighted(REFERRERS);
    const out: SimEvent[] = [];
    let ts = start;
    const errorRate = incident?.type === 'errors' ? 0.6 : 0.025;

    const base = (): Pick<ClientEvent, 'anonymousId' | 'userId' | 'sessionId'> => ({
      anonymousId: user.anonymousId,
      ...(user.userId ? { userId: user.userId } : {}),
      sessionId,
    });
    const context = (path: string, withReferrer: boolean): ClientEvent['context'] => ({
      page: {
        path,
        url: `https://${this.profile.host}${path}`,
        title: this.profile.titles[stateOf(path)] ?? path,
        ...(withReferrer && referrer ? { referrer } : {}),
      },
      userAgent: user.ua,
      country: user.country,
    });
    const track = (event: string, path: string, properties: Record<string, string | number | boolean>, delayS = 2) => {
      ts += Math.round(rng.lognormal(delayS, 0.5) * 1000);
      out.push({ ts, event: { type: 'track', event, ...base(), properties, context: context(path, false) } });
    };
    const page = (path: string, first: boolean) => {
      out.push({ ts, event: { type: 'page', ...base(), context: context(path, first) } });
    };

    let path = concretePath(rng.weighted(this.profile.landing), rng.pick.bind(rng));
    let cart = 0;
    let cartItems = 0;
    page(path, true);
    for (let step = 0; step < 40; step++) {
      const state = stateOf(path);
      // Side events on the current page.
      if (state === '/product') {
        track('view_product', path, { product: path.split('/')[2] ?? 'unknown', price: priceOf(path) }, 1);
      } else if (state === '/search' && rng.chance(0.9)) {
        track('search', path, { query: rng.pick(['lamp', 'mug', 'gift', 'sale', 'jacket', 'speaker']), results: rng.int(0, 40) });
      } else if (state === '/docs-page') {
        if (rng.chance(0.28)) track('copy_code', path, { language: rng.pick(['bash', 'typescript', 'python', 'json']) }, 15);
        if (rng.chance(0.04)) track('feedback', path, { helpful: rng.chance(0.8) }, 20);
      } else if (state === '/checkout') {
        track('checkout_started', path, { cart_value: Math.round(cart * 100) / 100, items: cartItems }, 3);
        if (rng.chance(errorRate)) {
          track('checkout_error', path, { code: rng.pick(['card_declined', 'gateway_timeout', 'address_invalid']) }, 6);
          if (rng.chance(0.7)) break;
        }
      } else if (state === '/checkout/complete') {
        track('purchase', path, { revenue: Math.round(cart * 100) / 100, items: cartItems, currency: 'USD' }, 1);
      } else if (state === '/signup' && !user.userId && rng.chance(0.45)) {
        this.signup(user, out, () => (ts += Math.round(rng.lognormal(20, 0.5) * 1000)), base, context(path, false));
      }

      const transitions = this.profile.transitions[state] ?? [['$exit', 1]];
      let next = rng.weighted(transitions);
      if (incident?.type === 'outage' && rng.chance(0.6)) next = '$exit';
      if (next === '$exit') break;
      if (next === '/cart' && state === '/product') {
        const price = priceOf(path);
        const qty = rng.weighted([
          [1, 80],
          [2, 15],
          [3, 5],
        ]);
        track('add_to_cart', path, { product: path.split('/')[2] ?? 'unknown', price, quantity: qty }, 4);
        cart += price * qty;
        cartItems += qty;
      }
      if ((next === '/checkout' || next === '/cart') && cart === 0) next = '/products';
      ts += Math.round(Math.min(600, Math.max(2, rng.lognormal(22, 0.85))) * 1000);
      path = concretePath(next, rng.pick.bind(rng));
      page(path, false);
    }

    // Storefront: a few visitors create an account mid-session.
    if (this.profile.name === 'storefront' && !user.userId && rng.chance(0.035)) {
      this.signup(user, out, () => (ts += Math.round(rng.lognormal(30, 0.4) * 1000)), base, context(path, false));
    }

    this.sessionsGenerated++;
    this.eventsGenerated += out.length;
    this.avgEventsPerSession = this.eventsGenerated / this.sessionsGenerated;
    return out;
  }

  private signup(
    user: SimUser,
    out: SimEvent[],
    advance: () => number,
    base: () => Pick<ClientEvent, 'anonymousId' | 'userId' | 'sessionId'>,
    context: ClientEvent['context'],
  ): void {
    const ts = advance();
    out.push({ ts, event: { type: 'track', event: 'signup', ...base(), properties: { plan: this.rng.pick(['free', 'free', 'pro']) }, context } });
    user.userId = `user_${this.rng.id(10)}`;
    out.push({ ts: ts + 50, event: { type: 'identify', ...base(), userId: user.userId, context } });
  }
}
