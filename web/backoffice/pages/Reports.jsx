import React, { useState } from 'react';
import { Link, useQuery } from '../../shared/router.jsx';
import { Badge, Callout, Empty, Icon, Loader, Select, Switch, useLoad } from '../../shared/ui.jsx';
import { StatTile } from '../../shared/charts.jsx';
import { ListToolbar, Pager, useLocalPaging } from '../../shared/lists.jsx';
import { locale } from '../../shared/lib.js';
import { useWs } from '../context.jsx';
import { PageHead } from '../layout.jsx';
import { dashboardsPath } from '../insights.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';

// Usage reports, for the business: the calls of a period, grouped, split, compared with the period
// before, counted as the usage billing counts them, with the prices of the plans — to read here, or
// to download as a spreadsheet or CSV. Everything it shows is in the url: a report is a link.

const PERIODS = [
  { value: 'last-month', label: tr('Last month') },
  { value: 'this-month', label: tr('This month') },
  { value: 'last-quarter', label: tr('Last quarter') },
  { value: 'this-quarter', label: tr('This quarter') },
  { value: 'last-year', label: tr('Last year') },
  { value: 'this-year', label: tr('This year') },
  { value: 'last-30-days', label: tr('Last 30 days') },
  { value: 'custom', label: tr('From… to…') },
];
const GROUPS = [
  { value: 'api', label: tr('By API') },
  { value: 'plan', label: tr('By plan') },
  { value: 'application', label: tr('By application') },
  { value: 'team', label: tr('By team') },
  { value: 'subscription', label: tr('By subscription') },
];
const SPLITS = [
  { value: 'none', label: tr('Whole period') },
  { value: 'month', label: tr('Month by month') },
  { value: 'week', label: tr('Week by week') },
  { value: 'day', label: tr('Day by day') },
];
// the columns of the buckets shown here; more, in the spreadsheet
const MAX_BUCKETS = 12;
const DIMS = { api: ['api'], plan: ['api', 'plan'], application: ['application', 'team'], team: ['team'], subscription: ['application', 'api', 'plan'] };
const DIM_LABELS = { api: tr('API'), plan: tr('Plan'), application: tr('Application'), team: tr('Team') };

const count = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString(locale(), { maximumFractionDigits: 0 }));
const money = (n, currency) => Number(n || 0).toLocaleString(locale(), { style: 'currency', currency, maximumFractionDigits: 2 });
const percent = (v, signed = false) =>
  v === null || v === undefined ? '—' : `${signed && v > 0 ? '+' : ''}${(v * 100).toLocaleString(locale(), { maximumFractionDigits: 1 })} %`;
const day = (iso) => new Date(iso).toISOString().slice(0, 10);
// the last day of a period, its end being the first instant after it
const lastDay = (iso) => day(new Date(new Date(iso).getTime() - 1).toISOString());

export function ReportsPage() {
  const { wapi, slug } = useWs();
  const [params, setParams] = useQuery();
  const scope = useLoad(() => wapi.get('/analytics/scope'), [slug]);
  const period = params.get('period') || (params.get('from') ? 'custom' : 'last-month');
  const by = params.get('by') || 'api';
  const split = params.get('split') || 'none';
  const compare = params.get('compare') === 'true';
  const f = Object.fromEntries(['api', 'plan', 'application', 'team', 'subscription'].map((k) => [k, params.get(k) || '']));
  const [from, setFrom] = useState(params.get('from') || '');
  const [to, setTo] = useState(params.get('to') || '');
  const q = new URLSearchParams({ by, split, ...(compare ? { compare: 'true' } : {}) });
  if (period === 'custom') {
    if (params.get('from')) q.set('from', params.get('from'));
    if (params.get('to')) q.set('to', params.get('to'));
  } else q.set('period', period);
  for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
  const ready = period !== 'custom' || (params.get('from') && params.get('to'));
  const state = useLoad(() => (ready ? wapi.get(`/reports/usage?${q}`) : Promise.resolve(null)), [slug, q.toString()]);
  const reset = { rep_page: null };
  const set = (patch) => setParams({ ...patch, ...reset });
  const apis = scope.data?.apis || [];
  const plans = apis.find((a) => a.id === f.api)?.plans || [];
  const download = (format) => `/backoffice/api/workspaces/${slug}/reports/usage?${new URLSearchParams({ ...Object.fromEntries(q), format })}`;
  return (
    <div className="page">
      <PageHead
        title={tr('Reports')}
        sub={tr('The usage of the APIs over a period, for the business: grouped, compared with the period before, counted as the usage billing counts it — to analyse it, or to prepare the invoices.')}
        actions={
          ready && (
            <>
              <a className="btn" href={download('csv')} download>
                <Icon name="download" /> {tr('CSV')}
              </a>
              <a className="btn primary" href={download('xlsx')} download>
                <Icon name="download" /> {tr('Spreadsheet (.xlsx)')}
              </a>
            </>
          )
        }
      />
      <div className="col gap-16">
        <div className="row wrap">
          <Select value={period} onChange={(v) => set({ period: v === 'custom' ? 'custom' : v, from: null, to: null })} options={PERIODS} style={{ width: 170 }} aria-label={tr('period')} />
          {period === 'custom' && (
            <span className="row gap-6">
              <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={tr('from')} style={{ width: 160 }} />
              <span className="muted">→</span>
              <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label={tr('to, included')} style={{ width: 160 }} />
              <button className="btn sm" disabled={!from || !to} onClick={() => set({ period: 'custom', from, to })}>
                {tr('Apply')}
              </button>
            </span>
          )}
          <Select value={by} onChange={(v) => set({ by: v })} options={GROUPS} style={{ width: 180 }} aria-label={tr('group by')} />
          <Select value={split} onChange={(v) => set({ split: v === 'none' ? null : v })} options={SPLITS} style={{ width: 170 }} aria-label={tr('split by')} />
          <Switch checked={compare} onChange={(v) => set({ compare: v ? 'true' : null })} label={tr('Compare with the period before')} />
        </div>
        <div className="row wrap">
          <Select
            value={f.api}
            onChange={(v) => set({ api: v, plan: null, subscription: null })}
            options={[{ value: '', label: tr('All APIs') }, ...apis.map((a) => ({ value: a.id, label: `${a.name} ${a.version}` }))]}
            style={{ width: 220 }}
            aria-label={tr('only the API')}
          />
          {f.api && (
            <Select value={f.plan} onChange={(v) => set({ plan: v })} options={[{ value: '', label: tr('All plans') }, ...plans.map((p) => ({ value: p.id, label: p.name }))]} style={{ width: 180 }} aria-label={tr('only the plan')} />
          )}
          <Select
            value={f.application}
            onChange={(v) => set({ application: v })}
            options={[{ value: '', label: tr('All applications') }, ...(scope.data?.applications || []).map((a) => ({ value: a.id, label: a.name }))]}
            style={{ width: 200 }}
            aria-label={tr('only the application')}
          />
          <Select
            value={f.team}
            onChange={(v) => set({ team: v })}
            options={[{ value: '', label: tr('All teams') }, ...(scope.data?.teams || []).filter((t) => !t.personal).map((t) => ({ value: t.id, label: t.name }))]}
            style={{ width: 180 }}
            aria-label={tr('only the team')}
          />
          {f.subscription && (
            <Badge kind="info">
              <Tr text={'subscription {0}'} args={[f.subscription]} />{' '}
              <button className="btn xs ghost icon" onClick={() => set({ subscription: null })} aria-label={tr('every subscription')}>
                <Icon name="x" size={12} />
              </button>
            </Badge>
          )}
        </div>
        {!ready ? (
          <div className="card">
            <Empty title={tr('Choose the first and the last day')} icon="chart" />
          </div>
        ) : (
          <Loader state={state}>{(r) => <Report r={r} slug={slug} />}</Loader>
        )}
      </div>
    </div>
  );
}

function Report({ r, slug }) {
  const page = useLocalPaging(r.rows, { prefix: 'rep', size: 25, text: (x) => Object.values(x.names).join(' ') });
  const t = r.totals;
  const buckets = r.split !== 'none' && r.buckets.length <= MAX_BUCKETS ? r.buckets : [];
  const dims = DIMS[r.by];
  const change = t.previous_calls ? (t.calls - t.previous_calls) / t.previous_calls : null;
  // a row in the dashboards: its filters, the period of the report
  const toDashboards = (x) => {
    const ids = x.ids || {};
    const base = dashboardsPath(slug, { api: ids.api, plan: ids.plan, application: ids.application, subscription: ids.subscription });
    return `${base}${base.includes('?') ? '&' : '?'}range=custom&from=${encodeURIComponent(r.period.from)}&to=${encodeURIComponent(r.period.to)}`;
  };
  return (
    <div className="col gap-16">
      <div className="muted small">
        <Tr text={'From {0} to {1}, UTC'} args={[day(r.period.from), lastDay(r.period.to)]} />
        {r.previous && (
          <>
            {' · '}
            <Tr text={'compared with {0} to {1}'} args={[day(r.previous.from), lastDay(r.previous.to)]} />
          </>
        )}
      </div>
      <div className="grid-4">
        <StatTile
          label={tr('Calls')}
          value={count(t.calls)}
          hint={r.previous ? (t.previous_calls ? tr('{0} against the period before', [percent(change, true)]) : tr('none the period before')) : tr('{0} successful', [count(t.success)])}
        />
        <StatTile label={tr('Errors')} value={count(t.errors)} hint={tr('{0} of the calls', [percent(t.calls ? t.errors / t.calls : 0)])} />
        <StatTile label={tr('Billed calls')} value={count(t.billed)} hint={tr('what the usage prices of the plans count')} />
        <StatTile
          label={tr('Usage amount')}
          value={r.currencies.length ? r.currencies.map((c) => money(t.amounts[c], c)).join(' · ') : '—'}
          hint={r.currencies.length ? tr('at the price per call of the plans') : tr('no plan of this report has a usage price')}
        />
      </div>
      <div className="card">
        <ListToolbar paging={page} placeholder={tr('search the rows')} />
        {page.items.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  {dims.map((d) => (
                    <th key={d}>{DIM_LABELS[d]}</th>
                  ))}
                  <th className="num">{tr('Calls')}</th>
                  {r.previous && <th className="num">{tr('Change')}</th>}
                  <th className="num">{tr('Errors')}</th>
                  <th className="num">{tr('Billed calls')}</th>
                  {r.currencies.map((c) => (
                    <th key={c} className="num">
                      {c}
                    </th>
                  ))}
                  {buckets.map((b) => (
                    <th key={b} className="num">
                      {b}
                    </th>
                  ))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {page.items.map((x) => (
                  <tr key={JSON.stringify(x.ids)}>
                    {dims.map((d) => (
                      <td key={d}>{x.names[d]}</td>
                    ))}
                    <td className="num">{count(x.calls)}</td>
                    {r.previous && <td className="num">{percent(x.change, true)}</td>}
                    <td className="num">
                      {count(x.errors)} <span className="faint tiny">{percent(x.error_rate)}</span>
                    </td>
                    <td className="num">{count(x.billed)}</td>
                    {r.currencies.map((c) => (
                      <td key={c} className="num">
                        {money(x.amounts[c], c)}
                      </td>
                    ))}
                    {buckets.map((b) => (
                      <td key={b} className="num">
                        {count(x.buckets[b].calls)}
                      </td>
                    ))}
                    <td>
                      <Link className="btn xs ghost icon" to={toDashboards(x)} title={tr('its dashboards, over the period of the report')} aria-label={tr('its dashboards')}>
                        <Icon name="chart" size={14} />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title={page.q ? tr('No row matches') : tr('No call in this period')} icon="chart" />
        )}
        <Pager paging={page} total={page.total} />
      </div>
      {r.split !== 'none' && r.buckets.length > MAX_BUCKETS && (
        <Callout kind="info">{tr('{0} columns: the spreadsheet has them all, one sheet for the calls, one for the billed calls and one per currency.', [r.buckets.length])}</Callout>
      )}
      <p className="faint small">
        {tr('Counted from every call the gateway exported, as the usage billing counts them. Billed calls: what the usage price of a paid plan counts — its successful calls, or the ones it served. A usage amount is not an invoice: subscription prices, taxes and invoices are the payment provider’s.')}
      </p>
    </div>
  );
}
