/** Traffic model: who visits, from where, on what, and how they move through a site. */

export const REFERRERS: readonly (readonly [string | undefined, number])[] = [
  ['https://www.google.com/', 34],
  [undefined, 24], // direct
  ['https://news.ycombinator.com/', 5],
  ['https://x.com/', 6],
  ['https://www.reddit.com/r/webdev/', 5],
  ['https://newsletter.example.com/issue-42', 6],
  ['https://www.linkedin.com/feed/', 4],
  ['https://www.bing.com/', 4],
  ['https://duckduckgo.com/', 3],
  ['https://www.producthunt.com/', 3],
  ['https://github.com/', 4],
  ['https://dev.to/', 2],
];

export const COUNTRIES: readonly (readonly [string, number])[] = [
  ['US', 30], ['IN', 11], ['GB', 8], ['DE', 7], ['CA', 5], ['FR', 4], ['BR', 5], ['JP', 3], ['AU', 3],
  ['NL', 2], ['ES', 3], ['IT', 2], ['SE', 1.5], ['PL', 1.5], ['MX', 2], ['SG', 1], ['KR', 1.5], ['ZA', 1],
  ['NG', 1], ['AR', 1], ['IE', 0.8], ['CH', 0.8], ['TR', 1], ['ID', 1.5], ['PH', 1],
];

export const USER_AGENTS: readonly (readonly [string, number])[] = [
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 18],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 20],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 6],
  ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 8],
  ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 3],
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0', 3],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 20],
  ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 12],
  ['Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36', 4],
  ['Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 4],
  ['Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 2],
];

export interface Page {
  path: string;
  title: string;
}

export interface Profile {
  name: 'storefront' | 'docs';
  host: string;
  /** Landing pages weighted by referrer type: search lands deep, direct lands home. */
  landing: readonly (readonly [string, number])[];
  /** Markov transitions: path pattern → [next, weight]; '$exit' ends the session. */
  transitions: Record<string, readonly (readonly [string, number])[]>;
  titles: Record<string, string>;
}

const PRODUCTS = [
  'aurora-desk-lamp', 'nimbus-headphones', 'tidal-water-bottle', 'ember-mug', 'summit-backpack', 'pulse-smartwatch',
  'harbor-throw-blanket', 'cedar-cutting-board', 'drift-sneakers', 'lumen-ring-light', 'quill-notebook', 'orbit-speaker',
  'atlas-wallet', 'zephyr-fan', 'cobalt-kettle', 'sierra-jacket', 'glacier-cooler', 'prism-sunglasses',
];
const BLOG = ['spring-collection', 'gift-guide', 'how-we-source', 'care-instructions', 'sustainability-report'];
const DOCS = [
  'getting-started', 'installation', 'configuration', 'api/authentication', 'api/events', 'api/queries',
  'guides/dashboards', 'guides/alerts', 'guides/funnels', 'sdk/javascript', 'sdk/python', 'self-hosting', 'faq',
];

export const storefront: Profile = {
  name: 'storefront',
  host: 'shop.acme.example',
  landing: [
    ['/', 40],
    ['/products', 15],
    ...PRODUCTS.map((p) => [`/products/${p}`, 2] as const),
    ...BLOG.map((b) => [`/blog/${b}`, 1.5] as const),
    ['/pricing', 3],
    ['/sale', 5],
  ],
  transitions: {
    '/': [['/products', 35], ['/sale', 12], ['/search', 10], ['/blog', 5], ['/about', 4], ['/product', 14], ['$exit', 20]],
    '/products': [['/product', 55], ['/search', 10], ['/', 5], ['$exit', 30]],
    '/sale': [['/product', 50], ['/products', 15], ['$exit', 35]],
    '/search': [['/product', 50], ['/products', 15], ['$exit', 35]],
    '/product': [['/product', 25], ['/cart', 18], ['/products', 15], ['$exit', 42]],
    '/cart': [['/checkout', 55], ['/product', 15], ['$exit', 30]],
    '/checkout': [['/checkout/complete', 60], ['/cart', 10], ['$exit', 30]],
    '/checkout/complete': [['/', 10], ['$exit', 90]],
    '/blog': [['/blog-post', 60], ['/', 10], ['$exit', 30]],
    '/blog-post': [['/products', 20], ['/blog-post', 15], ['/product', 15], ['$exit', 50]],
    '/about': [['/', 30], ['/products', 20], ['$exit', 50]],
    '/pricing': [['/products', 40], ['/', 10], ['$exit', 50]],
  },
  titles: { '/': 'Acme — Everyday goods', '/products': 'All products', '/cart': 'Your cart', '/checkout': 'Checkout' },
};

export const docs: Profile = {
  name: 'docs',
  host: 'docs.nimbus.example',
  landing: [['/', 20], ...DOCS.map((d) => [`/docs/${d}`, 5] as const), ['/blog', 4], ['/changelog', 6], ['/pricing', 4]],
  transitions: {
    '/': [['/docs-page', 50], ['/pricing', 10], ['/changelog', 8], ['/signup', 7], ['$exit', 25]],
    '/docs-page': [['/docs-page', 55], ['/signup', 4], ['/pricing', 3], ['$exit', 38]],
    '/pricing': [['/signup', 25], ['/docs-page', 20], ['$exit', 55]],
    '/changelog': [['/docs-page', 30], ['/blog', 10], ['$exit', 60]],
    '/blog': [['/docs-page', 30], ['/signup', 5], ['$exit', 65]],
    '/signup': [['/docs-page', 40], ['$exit', 60]],
  },
  titles: { '/': 'Nimbus — Docs', '/pricing': 'Pricing', '/changelog': 'Changelog' },
};

export const PROFILES = { storefront, docs } as const;

export function stateOf(path: string): string {
  if (path.startsWith('/products/')) return '/product';
  if (path.startsWith('/blog/')) return '/blog-post';
  if (path.startsWith('/docs/')) return '/docs-page';
  return path;
}

/** Resolve an abstract state into a concrete URL path. */
export function concretePath(state: string, pick: <T>(items: readonly T[]) => T): string {
  if (state === '/product') return `/products/${pick(PRODUCTS)}`;
  if (state === '/blog-post') return `/blog/${pick(BLOG)}`;
  if (state === '/docs-page') return `/docs/${pick(DOCS)}`;
  return state;
}

export function priceOf(path: string): number {
  let h = 0;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return 12 + (h % 180) + 0.99;
}

/**
 * Traffic multiplier for a moment in time: a diurnal curve peaking mid-
 * afternoon UTC with a night-time trough, a softer weekend, and a little noise
 * supplied by the caller. Returns roughly 0.2 – 1.3.
 */
export function diurnalFactor(ts: number): number {
  const d = new Date(ts);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  // Two-harmonic curve: main peak ~15:00 UTC, shoulder in the US evening.
  const main = Math.cos(((hour - 15) / 24) * 2 * Math.PI);
  const shoulder = 0.25 * Math.cos(((hour - 21) / 12) * 2 * Math.PI);
  const day = d.getUTCDay();
  const weekend = day === 0 || day === 6 ? 0.78 : 1;
  return Math.max(0.15, (0.62 + 0.38 * main + 0.1 * shoulder) * weekend);
}
