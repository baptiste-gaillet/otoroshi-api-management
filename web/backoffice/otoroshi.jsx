// Links to the entities the product projects on the gateway, in the backoffice of Otoroshi — when its
// address is known (OTOROSHI_BACKOFFICE_URL, Gateway › Connection). The product never needs them: they
// are the escape hatch, to look at what the gateway holds.
import React from 'react';
import { Icon } from '../shared/ui.jsx';
import { tr } from '../shared/i18n.jsx';
import { useSession } from './context.jsx';

const enc = encodeURIComponent;

// where each kind of entity is, in the backoffice of Otoroshi 18
export const OTOROSHI_PATHS = {
  api: (id) => `/bo/dashboard/apis/${enc(id)}`,
  subscription: (apiId, id) => `/bo/dashboard/apis/${enc(apiId)}/subscriptions/${enc(id)}/edit`,
  apikey: (clientId) => `/bo/dashboard/apikeys/edit/${enc(clientId)}`,
  certificate: (id) => `/bo/dashboard/certificates/edit/${enc(id)}`,
  authModule: (id) => `/bo/dashboard/auth-configs/edit/${enc(id)}`,
  jwtVerifier: (id) => `/bo/dashboard/jwt-verifiers/edit/${enc(id)}`,
  exporter: (id) => `/bo/dashboard/exporters/edit/${enc(id)}`,
  route: (id) => `/bo/dashboard/routes/${enc(id)}`,
};

export function useOtoroshiUrl() {
  const { me } = useSession();
  const base = me?.installation?.otoroshi_backoffice || null;
  return (kind, ...args) => (base && OTOROSHI_PATHS[kind] && args.every((a) => a) ? `${base}${OTOROSHI_PATHS[kind](...args)}` : null);
}

// a link to an entity in Otoroshi, or nothing when its backoffice is not known
export function OtoroshiLink({ kind, args = [], label, className = 'link small', title }) {
  const url = useOtoroshiUrl()(kind, ...args);
  if (!url) return null;
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer" title={title || tr('open it in the backoffice of Otoroshi')}>
      {label || tr('in Otoroshi')} <Icon name="external" size={12} />
    </a>
  );
}
