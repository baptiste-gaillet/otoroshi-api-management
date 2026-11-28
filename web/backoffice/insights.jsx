import React from 'react';
import { Link } from '../shared/router.jsx';
import { Icon } from '../shared/ui.jsx';
import { tr } from '../shared/i18n.jsx';

// From an API, a plan, an application or a subscription, to its dashboards and its usage report: the
// filters of the context set in the url of the page they lead to

const query = (values) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : '';
};

// the dashboards of observability, filtered on the context; the subscription filter needs its api
export const dashboardsPath = (slug, { api, plan, application, subscription, view } = {}) => `/ws/${slug}/observability${query({ view, api, plan, application, subscription })}`;

// the usage report of the last month, filtered on the context, grouped one level finer
export function reportPath(slug, { api, plan, application, team, subscription, by } = {}) {
  const finer = by || (subscription ? 'subscription' : application ? 'subscription' : plan ? 'subscription' : api ? 'plan' : team ? 'application' : 'api');
  return `/ws/${slug}/reports${query({ period: 'last-month', by: finer, api, plan, application, team, subscription })}`;
}

export function InsightLinks({ slug, context, size = 'sm', dashboards = true }) {
  return (
    <>
      {dashboards && (
        <Link className={`btn ${size}`} to={dashboardsPath(slug, context)} title={tr('the dashboards of observability, filtered on it')}>
          <Icon name="chart" /> {tr('Dashboards')}
        </Link>
      )}
      <Link className={`btn ${size}`} to={reportPath(slug, context)} title={tr('its usage report, last month')}>
        <Icon name="doc" /> {tr('Usage report')}
      </Link>
    </>
  );
}
