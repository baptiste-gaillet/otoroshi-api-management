// The references of the plugins of the core whose description, as the admin API of the gateway serves
// it, does not carry them: the backoffice of Otoroshi describes these forms in the browser
// (javascript/src/forms/ng_plugins), the admin API derives a description from the configuration that
// names no entity — the `Authentication` plugin is a `module` string there. Until the gateway serves
// them, the product completes those descriptions with the same endpoints as the forms of the backoffice.
//
// Kept from the forms of the backoffice: `bun scripts/known-references.js ../otoroshi` reads them and
// says what differs from this list. A path is the field as the configuration of the plugin reads it,
// nested by dots; `many`, a list of ids. Left out: the tunnels (`/api/tunnels`), not an entity the
// gateway declares; the backend form (`NgBackend`), not a plugin. The `certId` of the algorithms is a
// single id — the form of the backoffice says a list, the configuration reads one.

const AUTHS = '/bo/api/proxy/api/auths';
const CERTS = '/bo/api/proxy/api/certificates';
const KEY_PAIRS = '/bo/api/proxy/api/certificates?keypair=true';

// the tls of a client: its certificates, the ones it trusts
const tls = (at, trusted = 'trusted_certs') => [
  { path: `${at}.certs`, label: 'Client certificates', optionsFrom: CERTS, many: true },
  { path: `${at}.${trusted}`, label: 'Trusted certificates', optionsFrom: CERTS, many: true },
];
// the algorithm of a token: the key pair of the RSA and EC key pair algorithms, the client
// certificates of a JWKS one
const algo = (at) => [
  { path: `${at}.certId`, label: 'Key pair (RSA or EC key pair algorithm)', optionsFrom: CERTS },
  ...tls(`${at}.mtlsConfig`, 'trustedCerts').map((r) => ({ ...r, label: `${r.label} (JWKS algorithm)` })),
];

export const KNOWN_REFERENCES = {
  'cp:otoroshi.next.plugins.AuthModule': { references: [{ path: 'module', label: 'Authentication module', optionsFrom: AUTHS }] },
  'cp:otoroshi.next.plugins.MultiAuthModule': { renames: { modules: 'auth_modules' }, references: [{ path: 'auth_modules', label: 'Auth. modules', optionsFrom: AUTHS, many: true }] },
  'cp:otoroshi.next.plugins.NgAuthModuleExpectedUser': { references: [{ path: 'only_from', label: 'Only from', optionsFrom: AUTHS, many: true }] },
  'cp:otoroshi.next.plugins.OAuth2Caller': {
    renames: { tls_config: 'tlsConfig' },
    references: [{ path: 'authModRef', label: 'Auth. module', optionsFrom: AUTHS }, ...tls('tlsConfig', 'trustedCerts')],
  },
  'cp:otoroshi.next.plugins.JweSigner': { references: [{ path: 'certId', label: 'Key pair', optionsFrom: KEY_PAIRS }] },
  'cp:otoroshi.next.plugins.JweExtractor': { references: [{ path: 'certId', label: 'Key pair', optionsFrom: KEY_PAIRS }] },
  'cp:otoroshi.next.plugins.NgClientCredentialTokenEndpoint': { references: [{ path: 'default_key_pair', label: 'Default key pair', optionsFrom: KEY_PAIRS }] },
  'cp:otoroshi.wasm.proxywasm.NgCorazaWAF': { references: [{ path: 'ref', label: 'Coraza WAF configuration', optionsFrom: '/bo/api/proxy/apis/coraza-waf.extensions.otoroshi.io/v1/coraza-configs' }] },
  'cp:otoroshi.next.plugins.NgHasClientCertMatchingHttpValidator': { references: tls('tls') },
  'cp:otoroshi.next.plugins.NgIzanamiV1Proxy': { references: tls('tls') },
  'cp:otoroshi.next.plugins.NgIzanamiV1Canary': { references: tls('tls') },
  'cp:otoroshi.next.plugins.IzanamiV2Proxy': { references: tls('tls') },
  'cp:otoroshi.next.plugins.OtoroshiChallenge': { references: [...algo('algo_to_backend'), ...algo('algo_from_backend')] },
  'cp:otoroshi.next.plugins.OtoroshiInfos': { references: algo('algo') },
  'cp:otoroshi.next.plugins.ExposeDaikoku': { references: algo('algo') },
};

const humanize = (key) => {
  const s = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

// a reference set in a description, the groups on its path made forms where they are not — a group the
// description does not have, or describes as free json
function place(schema, segments, ref) {
  const [head, ...rest] = segments;
  if (!rest.length) {
    if (schema[head]?.props?.optionsFrom) return;
    schema[head] = {
      ...(schema[head] || {}),
      type: ref.many ? 'array-select' : 'select',
      label: ref.label,
      props: { ...(schema[head]?.props || {}), optionsFrom: ref.optionsFrom, optionsTransformer: { label: 'name', value: 'id' } },
    };
    return;
  }
  const group = schema[head];
  const nested = group?.type === 'form' && group.schema && typeof group.schema === 'object' ? { ...group.schema } : {};
  place(nested, rest, ref);
  schema[head] = { ...(group?.type === 'form' ? group : {}), type: 'form', label: group?.label || humanize(head), schema: nested };
}

// a plugin of the catalog, its description completed with the references it does not carry — never
// over a reference it carries
export function withKnownReferences(plugin) {
  const known = KNOWN_REFERENCES[plugin?.id];
  if (!known) return plugin;
  const schema = { ...(plugin.config_schema || {}) };
  // a field the description names otherwise than the configuration reads it
  for (const [from, to] of Object.entries(known.renames || {})) {
    if (schema[from] && !schema[to]) schema[to] = schema[from];
    delete schema[from];
  }
  for (const ref of known.references) place(schema, ref.path.split('.'), ref);
  const flow = Array.isArray(plugin.config_flow) ? plugin.config_flow.map((f) => known.renames?.[f] || f) : plugin.config_flow;
  return { ...plugin, config_schema: schema, config_flow: flow };
}
