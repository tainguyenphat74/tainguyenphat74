import { DurableObject } from 'cloudflare:workers';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.tainguyenphat.com') {
      url.hostname = 'tainguyenphat.com';
      return Response.redirect(url.href, 308);
    }

    if (url.pathname !== '/api/views') return env.ASSETS.fetch(request);

    const headers = { 'Cache-Control': 'no-store' };
    if (!['GET', 'POST'].includes(request.method)) {
      return Response.json({ error: 'method not allowed' }, {
        status: 405,
        headers: { ...headers, Allow: 'GET, POST' },
      });
    }

    try {
      const counter = env.VIEWS.getByName('home');
      const count = await counter.views(request.method === 'POST');
      return Response.json({ count }, { headers });
    } catch {
      return Response.json({ error: 'counter unavailable' }, { status: 503, headers });
    }
  },
};

export class PortfolioViews extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS totals (id INTEGER PRIMARY KEY, views INTEGER NOT NULL)');
    // Carry over the last pre-migration GET from the previous production counter.
    this.sql.exec('INSERT OR IGNORE INTO totals (id, views) VALUES (1, 186)');
  }

  views(increment) {
    const query = increment
      ? 'UPDATE totals SET views = views + 1 WHERE id = 1 RETURNING views'
      : 'SELECT views FROM totals WHERE id = 1';
    return this.sql.exec(query).one().views;
  }
}
