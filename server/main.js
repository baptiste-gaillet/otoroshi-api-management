// One binary, started with a comma-separated list of roles (APIM_ROLES):
//   ingester   -> /ingest
//   api        -> /api                     (bearer token)
//   backoffice -> /backoffice, /backoffice/api   (console session)
//   portal     -> /, /front/api             (one portal per workspace)
//   controller -> no route: reconciles the Kubernetes resources of the product (not a default role)

import { randomBytes } from 'node:crypto';
import { normalize } from 'node:path';
import { uiFile } from './ui-files.js';
import { checkProductionConfig, config, hasRole } from './config.js';
import { migrateAll } from './db/index.js';
import { errorResponse, json, parseCookies, readJson, HttpError } from './http/router.js';
import * as identity from './domain/identity.js';
import * as joining from './domain/joining.js';
import { adminRouter } from './roles/admin-api.js';
import * as portalDesign from './domain/portal-design.js';
import { portalRouter, testProxy } from './roles/portal-api.js';
import { ingest, parseEvents } from './domain/ingest.js';
import { workOnce } from './domain/tasks.js';
import { runDriftDetection } from './otoroshi/drift.js';
import { consoleAuth, portalAuth, publicAuthConfig } from './auth/settings.js';
import { authorizeUrl, completeLogin } from './auth/oidc.js';
import { verifyOtoroshiClaim } from './auth/otoroshi.js';
import { metricsByToken } from './metrics/index.js';
import { observeBatch, observeRequest, watchInstance, worker } from './metrics/instance.js';
import { checkConfig, currentForm, isBareDomain, match, portalHistory, portalUrl, recordPortalForm, redirectFrom } from './portal-exposure.js';

const BO_COOKIE = 'apim_bo';
const PORTAL_COOKIE = 'apim_portal';

function cookie(name, value, { path = '/', maxAge } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'HttpOnly', 'SameSite=Lax'];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

// the origin the browser used: oidc redirect uris are built from it
function origin(req) {
  const url = new URL(req.url);
  const proto = req.headers.get('x-forwarded-proto') || url.protocol.replace(':', '');
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;
  return `${proto}://${host}`;
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { location, ...headers } });
}

function clientIp(req, server) {
  return req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || server?.requestIP(req)?.address || null;
}

async function dispatch(router, req, path, ctx) {
  const m = router.match(req.method, path);
  if (!m) throw new HttpError(404, `no route for ${req.method} ${path}`);
  if (m.methodNotAllowed) throw new HttpError(405, 'method not allowed');
  const url = new URL(req.url);
  const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readJson(req) : {};
  const out = await m.route.handler({ req, ctx, params: m.params, query: url.searchParams, body });
  if (out instanceof Response) return out;
  return json(out ?? {});
}

// cookie-authenticated mutations must be json: a cross-site form cannot send that without a preflight
function checkCsrf(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const ct = req.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new HttpError(415, 'json content-type required');
}

// ---------------------------------------------------------------- static files

// a face is 'backoffice' or 'portal': its files come from dist/, or from the binary (ui-files.js)
async function serveStatic(face, relPath) {
  const clean = normalize(relPath).replace(/^(\.\.[/\\])+/, '').replace(/^\/+/, '');
  const file = clean ? await uiFile(face, clean) : null;
  if (file) {
    const immutable = clean.startsWith('assets/');
    return new Response(file, { headers: { 'content-type': file.type, ...(immutable ? { 'cache-control': 'public, max-age=31536000, immutable' } : {}) } });
  }
  return null;
}

async function spaIndex(face, inject, { csp } = {}) {
  const file = await uiFile(face, 'index.html');
  if (!file) {
    return new Response('ui not built: run `bun run build`', { status: 503 });
  }
  let html = await file.text();
  if (inject) html = html.replace('</head>', `<script>window.__APIM__ = ${JSON.stringify(inject).replace(/</g, '\\u003c')};</script></head>`);
  // a content security policy: the inline scripts of the page carry its nonce, nothing else inline runs
  const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' };
  if (csp) {
    const nonce = randomBytes(16).toString('base64');
    html = html.replaceAll('<script>', `<script nonce="${nonce}">`);
    headers['content-security-policy'] = csp(nonce);
  }
  return new Response(html, { headers });
}

// the portal: its own scripts, its inline ones by nonce; images and fonts of the web, never a frame of
// another site. A portal whose administrators allowed scripts lets its script load others from the web
const portalCsp = (ws) => (nonce) => {
  const scripts = portalDesign.scriptsOf(ws).enabled;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'${scripts ? ' https:' : ''}`,
    "style-src 'self' 'unsafe-inline' https:",
    "font-src 'self' data: https:",
    "img-src 'self' data: blob: https:",
    `connect-src 'self'${scripts ? ' https:' : ''}`,
    "worker-src 'self' blob:",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
};

// ---------------------------------------------------------------- roles

async function handleIngest(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '') || req.headers.get('x-apim-ingest-token') || new URL(req.url).searchParams.get('token');
  if (token !== config.ingest.token) {
    observeBatch('rejected');
    return json({ error: 'unauthorized' }, 401);
  }
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let events;
  try {
    events = parseEvents(await req.text());
  } catch (e) {
    observeBatch('invalid');
    throw e;
  }
  try {
    const stored = await ingest(events);
    observeBatch('stored');
    return json(stored);
  } catch (e) {
    observeBatch('error');
    throw e;
  }
}

// Stripe: its webhook (Stripe Connect: every linked account), the way back of the link of an
// account, and the pages of the fake provider of the development
async function handlePayments(req, url) {
  const billing = await import('./payments/billing.js');
  const path = url.pathname;
  if (path === '/payments/stripe/webhook' && req.method === 'POST') return json(await billing.receive(await req.text(), req.headers));
  if (path === '/payments/stripe/callback') return redirect(await billing.connected({ code: url.searchParams.get('code'), state: url.searchParams.get('state'), error: url.searchParams.get('error') }));
  if (path === '/payments/fake/authorize') return redirect(await billing.fakeAuthorize(url.searchParams));
  const m = /^\/payments\/fake\/checkout\/([^/]+)(?:\/(pay|cancel))?$/.exec(path);
  if (m && !m[2]) return new Response(billing.fakeCheckoutPage(m[1]), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  if (m && req.method === 'POST') return new Response(null, { status: 303, headers: { location: await billing.fakeCheckout(m[1], m[2]) } });
  return json({ error: 'not found' }, 404);
}

async function handleAdminApi(req, path, server) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  const user = await identity.tokenUser(token);
  return dispatch(adminRouter, req, path, { user, via: 'api', ip: clientIp(req, server) });
}

async function handleBackofficeApi(req, path, server) {
  const cookies = parseCookies(req);
  const auth = await consoleAuth();
  if (path === '/auth/config') return json(publicAuthConfig(auth));
  // via Otoroshi: exclusive, the identity comes from the gateway on every request
  if (auth.mode === 'otoroshi') {
    if (path.startsWith('/auth/')) return json({ error: 'authentication is delegated to Otoroshi on this installation' }, 400);
    let user = null;
    try {
      const id = verifyOtoroshiClaim(req.headers.get(auth.otoroshi.header), auth.otoroshi);
      user = await identity.externalUser(id, 'otoroshi');
    } catch (e) {
      return json({ error: `unauthorized: ${e.message}` }, 401);
    }
    checkCsrf(req);
    return dispatch(adminRouter, req, path, { user, via: 'backoffice', ip: clientIp(req, server) });
  }
  if (path === '/auth/oidc/login' && auth.oidc.enabled) {
    try {
      return redirect(await authorizeUrl(auth.oidc, { redirectUri: `${origin(req)}/backoffice/api/auth/oidc/callback`, context: { face: 'backoffice' } }));
    } catch (e) {
      return redirect(`/backoffice/?error=${encodeURIComponent(`identity provider unreachable: ${e.message}`)}`);
    }
  }
  if (path === '/auth/oidc/callback' && auth.oidc.enabled) {
    const url = new URL(req.url);
    try {
      if (url.searchParams.get('error')) throw new Error(url.searchParams.get('error_description') || url.searchParams.get('error'));
      const id = await completeLogin(auth.oidc, { code: url.searchParams.get('code'), state: url.searchParams.get('state') });
      const user = await identity.externalUser(id, 'oidc');
      const s = await identity.createSession(user.id, 'backoffice');
      return redirect('/backoffice/', { 'set-cookie': cookie(BO_COOKIE, s.id, { path: '/backoffice', maxAge: config.sessionTtlMs / 1000 }) });
    } catch (e) {
      return redirect(`/backoffice/?error=${encodeURIComponent(e.message)}`);
    }
  }
  if (path === '/auth/login' && req.method === 'POST') {
    const body = await readJson(req);
    const user = await identity.checkPassword(body.email, body.password);
    if (!user) return json({ error: 'invalid credentials' }, 401);
    // with the IdP as the norm, the local form stays open to bootstrap administrators only
    if (!publicAuthConfig(auth).local && !config.bootstrap.admins.map((x) => x.toLowerCase()).includes(user.email)) return json({ error: 'sign in with the identity provider' }, 403);
    const s = await identity.createSession(user.id, 'backoffice');
    return json({ user: identity.publicUser(user) }, 200, { 'set-cookie': cookie(BO_COOKIE, s.id, { path: '/backoffice', maxAge: config.sessionTtlMs / 1000 }) });
  }
  if (path === '/auth/logout' && req.method === 'POST') {
    await identity.deleteSession(cookies[BO_COOKIE]);
    return json({ ok: true }, 200, { 'set-cookie': cookie(BO_COOKIE, '', { path: '/backoffice', maxAge: 0 }) });
  }
  const user = await identity.sessionUser(cookies[BO_COOKIE], 'backoffice');
  checkCsrf(req);
  return dispatch(adminRouter, req, path, { user, via: 'backoffice', ip: clientIp(req, server) });
}

const requestHost = (req, url) => req.headers.get('x-forwarded-host') || req.headers.get('host') || url.host;

// the workspace is read from the url — hostname, root path, or the root of a single-workspace
// installation — never from a session. The URLs of the forms served before are redirected.
async function resolvePortal(req, url) {
  const at = { host: requestHost(req, url), pathname: url.pathname };
  const form = currentForm();
  const { previous } = portalHistory();
  const opts = { findWorkspace: identity.findWorkspace, form, search: url.search };
  // the host of an older hostname form is an old URL whatever its path; in a root portal, so is
  // an older path URL
  const early = previous.filter((f) => f.kind === 'hostname' || form.kind === 'root');
  const before = early.length ? await redirectFrom(early, at, opts) : null;
  if (before) return { redirect: before };
  const m = match(form, at);
  if (m) {
    const ws = await identity.findWorkspace(m.slug);
    if (ws && portalUrl(ws.slug, form)) return { ws, base: form.kind === 'path' ? `/${ws.slug}` : '', rest: m.rest };
  }
  const after = await redirectFrom(previous, at, opts);
  return after ? { redirect: after } : null;
}

// a permanent redirect that keeps the method of a form or an api call. Not kept by the browsers:
// a form changed back would otherwise loop between their cached redirects and the new ones
const moved = (req, location) => new Response(null, { status: ['GET', 'HEAD'].includes(req.method) ? 301 : 308, headers: { location, 'cache-control': 'no-store' } });

async function handlePortal(req, url, server) {
  const resolved = await resolvePortal(req, url);
  if (resolved?.redirect) return moved(req, resolved.redirect);
  if (!resolved) {
    // there is no global portal: the root of the installation leads to the default workspace portal
    const form = currentForm();
    if ((url.pathname === '/' && form.kind === 'path') || isBareDomain(form, requestHost(req, url))) {
      const ws = await identity.findWorkspace(config.bootstrap.workspace);
      if (ws) return redirect(portalUrl(ws.slug, form));
    }
    return json({ error: 'no portal here' }, 404);
  }
  const { ws, base, rest } = resolved;
  const cookies = parseCookies(req);
  const user = await identity.sessionUser(cookies[PORTAL_COOKIE], 'portal');
  const role = user ? (user.is_admin ? 'admin' : await identity.membership(ws.id, user.id)) : null;
  // a person signed in who is not a member — waiting for approval, refused, or a member of another
  // portal — is known, and has no right here
  const ctx = { user, workspace: ws, role, via: 'portal', ip: clientIp(req, server) };

  // the files of the design: its assets by digest, its script — served only where the portal allows
  // scripts, the published one (or the draft, through a preview link)
  if (rest.startsWith('/_design/')) return serveDesign(req, ws, rest.slice('/_design/'.length));
  if (rest.startsWith('/front/api/')) {
    const path = rest.slice('/front/api'.length);
    if (path === '/test' || path.startsWith('/test?')) {
      return testProxy(req, ctx);
    }
    const pauth = portalAuth(ws);
    if (path === '/auth/config') return json({ local: pauth.localLogin, selfSignup: !!ws.portal?.selfSignup && pauth.localLogin, oidc: pauth.oidc.enabled ? { label: pauth.oidc.label } : null });
    if (path.startsWith('/auth/oidc/login') && pauth.oidc.enabled) {
      const next = new URL(req.url).searchParams.get('next') || '/';
      try {
        return redirect(await authorizeUrl(pauth.oidc, { redirectUri: `${origin(req)}${base}/front/api/auth/oidc/callback`, context: { face: 'portal', workspace: ws.id, next } }));
      } catch (e) {
        return redirect(`${base}/signin?error=${encodeURIComponent(`identity provider unreachable: ${e.message}`)}`);
      }
    }
    const signedIn = (u, body = {}) => async () => {
      const s = await identity.createSession(u.id, 'portal');
      return json({ user: identity.publicUser(u), ...body }, 200, { 'set-cookie': cookie(PORTAL_COOKIE, s.id, { path: '/', maxAge: config.sessionTtlMs / 1000 }) });
    };
    if (path.startsWith('/auth/oidc/callback') && pauth.oidc.enabled) {
      const url = new URL(req.url);
      try {
        if (url.searchParams.get('error')) throw new Error(url.searchParams.get('error_description') || url.searchParams.get('error'));
        const id = await completeLogin(pauth.oidc, { code: url.searchParams.get('code'), state: url.searchParams.get('state') });
        if (id.context?.workspace !== ws.id) throw new Error('this login was started on another portal');
        const u = await identity.externalUser(id, `oidc:${ws.slug}`);
        const next = String(id.context?.next || '/').startsWith('/') ? id.context.next : '/';
        const member = u.is_admin || (await identity.membership(ws.id, u.id));
        // the workspace's own IdP vouches for who its people are: they join as consumers at once — or
        // they ask, when the workspace holds its new members for approval; the form of the workspace,
        // when it has one, is filled on the portal first. A workspace may let the people of its IdP in
        // as before, without the form or the review
        let to = next;
        if (!member) {
          const state = await joining.joinState(ws, u, null);
          const exempt = joining.joiningOf(ws.portal).identityProviderExempt;
          const after = state.status === 'none' && (exempt || !(await joining.asksForm(ws))) ? await joining.join({ via: 'portal' }, ws, u, { via: 'oidc' }, { checked: true }) : state;
          if (after.status !== 'member') to = `/join?next=${encodeURIComponent(next)}`;
        }
        if (u.is_admin || (await identity.membership(ws.id, u.id))) await identity.personalTeam({ user: u, via: 'portal' }, ws.id, u);
        const s = await identity.createSession(u.id, 'portal');
        return redirect(`${base}${to}`, { 'set-cookie': cookie(PORTAL_COOKIE, s.id, { path: '/', maxAge: config.sessionTtlMs / 1000 }) });
      } catch (e) {
        return redirect(`${base}/signin?error=${encodeURIComponent(e.message)}`);
      }
    }
    if (path === '/auth/login' && req.method === 'POST') {
      if (!pauth.localLogin) return json({ error: 'sign in with the identity provider of this portal' }, 403);
      const body = await readJson(req);
      const u = await identity.checkPassword(body.email, body.password);
      if (!u) return json({ error: 'invalid credentials' }, 401);
      if (u.is_admin || (await identity.membership(ws.id, u.id))) return signedIn(u, { joining: { status: 'member' } })();
      // not a member yet: a request of theirs, waiting or refused, is shown to them
      const state = await joining.joinState(ws, u, null);
      if (state.status !== 'none') return signedIn(u, { joining: state })();
      if (!ws.portal?.selfSignup) return json({ error: 'you are not a member of this portal' }, 403);
      // nothing to ask: they join, or ask to, as they sign in; otherwise the portal leads them to the form
      if (!(await joining.asksForm(ws))) return signedIn(u, { joining: await joining.join({ via: 'portal' }, ws, u, { via: 'portal' }, { checked: true }) })();
      return signedIn(u, { joining: state })();
    }
    if (path === '/auth/signup' && req.method === 'POST') {
      if (!ws.portal?.selfSignup || !pauth.localLogin) return json({ error: 'self signup is disabled on this portal' }, 403);
      const body = await readJson(req);
      if (!body.password || body.password.length < 8) return json({ error: 'the password must have at least 8 characters' }, 400);
      // the answers checked before the account exists: a refused form leaves nothing behind
      const given = await joining.checkAnswers(ws, { answers: body.answers, motivation: body.motivation });
      const u = await identity.createUser({ email: body.email, name: body.name, password: body.password });
      const state = await joining.join({ via: 'portal' }, ws, u, { via: 'portal', ...given }, { checked: true });
      return signedIn(u, { joining: state })();
    }
    if (path === '/auth/logout' && req.method === 'POST') {
      await identity.deleteSession(cookies[PORTAL_COOKIE]);
      return json({ ok: true }, 200, { 'set-cookie': cookie(PORTAL_COOKIE, '', { path: '/', maxAge: 0 }) });
    }
    checkCsrf(req);
    return dispatch(portalRouter, req, path, ctx);
  }
  return spaIndex('portal', { workspace: ws.slug, base, exposure: currentForm().kind }, { csp: portalCsp(ws) });
}

// assets are never scripts: an svg is a document of its own, sandboxed; nothing is sniffed
async function serveDesign(req, ws, rel) {
  const m = /^assets\/([0-9a-f]{64})$/.exec(rel);
  if (m) {
    const a = await portalDesign.getAsset(ws.id, m[1]).catch(() => null);
    if (!a) return json({ error: 'not found' }, 404);
    return new Response(a.data, {
      headers: {
        'content-type': a.content_type,
        'cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        ...(a.content_type === 'image/svg+xml' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
      },
    });
  }
  if (rel === 'script.js') {
    if (!portalDesign.scriptsOf(ws).enabled) return json({ error: 'scripts are not allowed on this portal' }, 404);
    const preview = new URL(req.url).searchParams.get('preview');
    const shown = preview && portalDesign.readPreviewToken(preview, ws) ? { design: await portalDesign.draftOf(ws) } : await portalDesign.publishedDesign(ws);
    if (!shown.design.script) return json({ error: 'not found' }, 404);
    return new Response(shown.design.script, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' } });
  }
  return json({ error: 'not found' }, 404);
}

async function fetchHandler(req, server) {
  const url = new URL(req.url);
  const path = url.pathname;
  // the probes and the scrapes are not the traffic of the product
  if (path === '/health') return json({ status: 'ok', roles: config.roles });
  // the metrics: of the admin api, and answered by every instance, whatever its roles, to a static token
  if (path === '/api/metrics') {
    const metrics = await metricsByToken(req);
    if (metrics) return metrics;
    if (!hasRole('api')) return json({ error: 'unauthorized' }, 401);
    return answer(req, server, url, path);
  }
  return observeRequest(path, () => answer(req, server, url, path));
}

async function answer(req, server, url, path) {
  try {
    if (path.startsWith('/ingest') && hasRole('ingester')) return await handleIngest(req);
    if (path.startsWith('/api/') && hasRole('api')) return await handleAdminApi(req, path.slice(4), server);
    if (path.startsWith('/payments/') && hasRole('api')) return await handlePayments(req, url);
    if (hasRole('backoffice')) {
      if (path.startsWith('/backoffice/api/')) return await handleBackofficeApi(req, path.slice('/backoffice/api'.length), server);
      if (path === '/backoffice') return Response.redirect('/backoffice/', 302);
      if (path.startsWith('/backoffice/')) {
        const rel = path.slice('/backoffice/'.length);
        // a missing asset is a 404, not the page of the console
        return (await serveStatic('backoffice', rel)) || (rel.startsWith('assets/') ? json({ error: 'not found' }, 404) : await spaIndex('backoffice', { otoroshi: config.otoroshi.backofficeUrl }));
      }
    }
    if (hasRole('portal')) {
      if (path.startsWith('/_portal/')) return (await serveStatic('portal', path.slice('/_portal/'.length))) || json({ error: 'not found' }, 404);
      return await handlePortal(req, url, server);
    }
    return json({ error: 'not found' }, 404);
  } catch (e) {
    return errorResponse(e);
  }
}

async function start() {
  checkProductionConfig();
  checkConfig();
  (await import('./payments/billing.js')).checkPaymentsConfig();
  // the global settings the installation declares (APIM_SETTINGS_FILE): read before anything, refused
  // when they are not right
  const declared = await import('./domain/declared.js');
  declared.loadDeclared();
  await migrateAll();
  // the secrets stored in clear, or with a previous key, sealed with the current one
  const sealedNow = await (await import('./domain/secrets-store.js')).resealAll();
  if (sealedNow.resealed) console.log(`[apim] ${sealedNow.resealed} secret(s) sealed with the current key`);
  for (const e of sealedNow.errors || []) console.error(`[apim] secret not sealed: ${e}`);
  await identity.bootstrap();
  await identity.checkTenancy();
  const applied = await declared.applyDeclared();
  if (applied.seeded.length) console.log(`[apim] first values written from the installation: ${applied.seeded.join(', ')}`);
  await recordPortalForm();
  if (hasRole('controller')) {
    const { startController } = await import('./kube/controller.js');
    startController();
  }
  watchInstance(config.roles);
  const server = Bun.serve({ port: config.port, fetch: fetchHandler, idleTimeout: 60, maxRequestBodySize: 50 * 1024 * 1024 });
  console.log(`[apim] listening on ${server.url} with roles: ${config.roles.join(', ')}`);
  if (config.workers.enabled && (hasRole('api') || hasRole('backoffice'))) {
    worker('projection', config.workers.projectionIntervalMs, workOnce);
    // a gateway that does not answer: nothing could be compared
    worker('drift', config.workers.driftIntervalMs, runDriftDetection, { firstMs: 5000, errorOf: (out) => out.errors.find((e) => e.gateway)?.gateway });
    // remote catalogs, each on its own interval
    const { syncDue } = await import('./domain/catalogs.js');
    const apisMod = await import('./domain/apis.js');
    const depsMod = await import('./domain/deployments.js');
    worker('catalogs', 30000, () => syncDue({ apis: apisMod, deployments: depsMod }));
    // the payments: the grace of an unpaid subscription every minute, Stripe read again every hour
    const billing = await import('./payments/billing.js');
    worker('payment_grace', 60000, billing.graceSweep);
    // the subscriptions whose end date passed expire
    const subsMod = await import('./domain/subscriptions.js');
    worker('subscription_expiry', 60000, subsMod.expirySweep);
    // the consumers told before the end of their subscriptions
    worker('subscription_reminders', 300000, subsMod.reminderSweep, { firstMs: 15000 });
    // the dictionaries refreshed from their source, when due
    const dictionaries = await import('./domain/dictionaries.js');
    worker('dictionaries', 30000, dictionaries.refreshSweep);
    worker('payment_reconciliation', config.payments.reconcileMs, () => billing.reconcile());
    const { deliverAll } = await import('./domain/auditExport.js');
    worker('audit_export', 5000, deliverAll);
    // the outgoing webhooks: the new events of the trail fanned out, what is due sent
    const { runWebhooks } = await import('./domain/webhooks.js');
    worker('webhooks', 2000, runWebhooks);
  }
  // the ingester rolls its calls up and applies the retention of each path
  if (config.workers.enabled && hasRole('ingester')) {
    const { runRetention } = await import('./domain/retention.js');
    worker('retention', config.ingest.retentionMs, () => runRetention(), { firstMs: 10000, errorOf: (out) => out.usage?.error || out.compacted?.error });
  }
  return server;
}

// on SIGTERM (a container stopped, a pod replaced) or SIGINT: no new request, the ones in flight
// finished, then out — at most `graceMs`. A process 1 of a container that handles no signal is
// killed at the end of the grace period
function stopOnSignals(server, { graceMs = 10000 } = {}) {
  const stop = (signal) => {
    console.log(`[apim] ${signal}: stopping`);
    setTimeout(() => process.exit(0), graceMs).unref();
    Promise.resolve(server.stop())
      .catch(() => null)
      .finally(() => process.exit(0));
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
}

// started by itself (bun server/main.js), not imported by the binary (bin.js) or by a test
if (import.meta.main && !globalThis.__APIM_BIN__) {
  start()
    .then(stopOnSignals)
    .catch((e) => {
      console.error('[apim] failed to start:', e.config ? e.message : e);
      process.exit(1);
    });
}

export { start, fetchHandler, stopOnSignals };
