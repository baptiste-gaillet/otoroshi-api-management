// The references of the plugins to other entities of the gateway, without a gateway: the type an
// endpoint of a form lists, the references a configuration holds, and the descriptions of the plugins
// of the core completed with the references they do not carry.

import { describe, expect, test } from 'bun:test';
import { referencesIn, sourceOf } from '../server/otoroshi/usable.js';
import { KNOWN_REFERENCES, withKnownReferences } from '../server/otoroshi/known-references.js';

const known = new Map(
  ['security.otoroshi.io/auth-modules', 'pki.otoroshi.io/certificates', 'plugins.otoroshi.io/workflows', 'ai-gateway.extensions.cloud-apim.com/providers'].map((t) => [t, { type: t }])
);

describe('the type an endpoint of a form lists', () => {
  test('a generic endpoint, by its group and its plural — a kind of an extension the same', () => {
    expect(sourceOf('/bo/api/proxy/apis/security.otoroshi.io/v1/auth-modules', known)).toEqual({ type: 'security.otoroshi.io/auth-modules', filter: null });
    expect(sourceOf('/bo/api/proxy/apis/ai-gateway.extensions.cloud-apim.com/v1/providers', known)).toEqual({ type: 'ai-gateway.extensions.cloud-apim.com/providers', filter: null });
    // a kind the gateway does not declare: nothing
    expect(sourceOf('/bo/api/proxy/apis/nowhere.example.com/v1/things', known)).toBeNull();
  });

  test('a legacy endpoint by its correspondence, its query a filter within the kind', () => {
    expect(sourceOf('/bo/api/proxy/api/auths', known)).toEqual({ type: 'security.otoroshi.io/auth-modules', filter: null });
    expect(sourceOf('/bo/api/proxy/api/auths?types=basic&types=ldap', known)).toEqual({ type: 'security.otoroshi.io/auth-modules', filter: { type: ['basic', 'ldap'] } });
    expect(sourceOf('/bo/api/proxy/api/certificates?keypair=true', known)).toEqual({ type: 'pki.otoroshi.io/certificates', filter: { keypair: ['true'] } });
    // the certificates a form of the core names under security.otoroshi.io
    expect(sourceOf('/bo/api/proxy/apis/security.otoroshi.io/v1/certificates', known).type).toBe('pki.otoroshi.io/certificates');
  });

  test('an endpoint that lists no entity, or nothing, is none', () => {
    expect(sourceOf('/bo/api/proxy/api/plugins/all', known)).toBeNull();
    expect(sourceOf('', known)).toBeNull();
    expect(sourceOf(null, known)).toBeNull();
  });
});

describe('the references a configuration holds', () => {
  const schema = {
    module: { type: 'select', props: { optionsFrom: '/bo/api/proxy/api/auths' } },
    providers: { type: 'array-select', props: { optionsFrom: '/bo/api/proxy/apis/ai-gateway.extensions.cloud-apim.com/v1/providers' } },
    tls: { type: 'form', schema: { cert: { type: 'select', props: { optionsFrom: '/bo/api/proxy/api/certificates' } } } },
    steps: { type: 'array', format: 'form', schema: { workflow: { type: 'select', props: { optionsFrom: '/bo/api/proxy/apis/plugins.otoroshi.io/v1/workflows' } } } },
    note: { type: 'string' },
  };

  test('at the top, nested in a form, in a list of forms; one id or several; nothing for a field not set', () => {
    const config = { module: 'auth_1', providers: ['p1', 'p2'], tls: { cert: 'c1' }, steps: [{ workflow: 'w1' }, {}], note: 'module' };
    expect(referencesIn(schema, config)).toEqual([
      { path: 'module', optionsFrom: '/bo/api/proxy/api/auths', ids: ['auth_1'] },
      { path: 'providers', optionsFrom: '/bo/api/proxy/apis/ai-gateway.extensions.cloud-apim.com/v1/providers', ids: ['p1', 'p2'] },
      { path: 'tls.cert', optionsFrom: '/bo/api/proxy/api/certificates', ids: ['c1'] },
      { path: 'steps[0].workflow', optionsFrom: '/bo/api/proxy/apis/plugins.otoroshi.io/v1/workflows', ids: ['w1'] },
    ]);
    expect(referencesIn(schema, { module: null, providers: [], tls: null })).toEqual([]);
  });
});

describe('the descriptions of the plugins of the core', () => {
  test('completed with the references they do not carry, the field the configuration reads', () => {
    const auth = withKnownReferences({ id: 'cp:otoroshi.next.plugins.AuthModule', config_schema: { module: { label: 'module', type: 'string' }, pass_with_apikey: { type: 'bool' } } });
    expect(auth.config_schema.module).toEqual({ label: 'Authentication module', type: 'select', props: { optionsFrom: '/bo/api/proxy/api/auths', optionsTransformer: { label: 'name', value: 'id' } } });
    expect(auth.config_schema.pass_with_apikey).toEqual({ type: 'bool' });
    // a field the description names otherwise than the configuration: renamed
    const multi = withKnownReferences({ id: 'cp:otoroshi.next.plugins.MultiAuthModule', config_schema: { modules: { type: 'string' } }, config_flow: ['modules', 'pass_with_apikey'] });
    expect(Object.keys(multi.config_schema)).toEqual(['auth_modules']);
    expect(multi.config_schema.auth_modules.type).toBe('array-select');
    expect(multi.config_flow).toEqual(['auth_modules', 'pass_with_apikey']);
  });

  test('nested: into the group the description has, or a group made where it has none', () => {
    // the tls of an Izanami proxy: its group described, the references set in it, the rest kept
    const izanami = withKnownReferences({ id: 'cp:otoroshi.next.plugins.NgIzanamiV1Proxy', config_schema: { tls: { type: 'form', label: 'TLS', schema: { enabled: { type: 'bool' }, certs: { type: 'array' } } } } });
    expect(izanami.config_schema.tls.label).toBe('TLS');
    expect(izanami.config_schema.tls.schema.enabled).toEqual({ type: 'bool' });
    expect(izanami.config_schema.tls.schema.certs).toMatchObject({ type: 'array-select', props: { optionsFrom: '/bo/api/proxy/api/certificates' } });
    expect(izanami.config_schema.tls.schema.trusted_certs.type).toBe('array-select');
    // the algorithms of the challenge: no group described, made — a key pair, one id
    const challenge = withKnownReferences({ id: 'cp:otoroshi.next.plugins.OtoroshiChallenge', config_schema: {} });
    expect(challenge.config_schema.algo_to_backend).toMatchObject({ type: 'form', label: 'Algo to backend' });
    expect(challenge.config_schema.algo_to_backend.schema.certId).toMatchObject({ type: 'select', props: { optionsFrom: '/bo/api/proxy/api/certificates' } });
    expect(challenge.config_schema.algo_from_backend.schema.mtlsConfig.schema.trustedCerts.type).toBe('array-select');
    // the tls of the OAuth2 caller, described under the name its configuration does not read
    const caller = withKnownReferences({ id: 'cp:otoroshi.next.plugins.OAuth2Caller', config_schema: { tls_config: { type: 'form', schema: { mtls: { type: 'bool' } } } } });
    expect(caller.config_schema.tls_config).toBeUndefined();
    expect(Object.keys(caller.config_schema.tlsConfig.schema).sort()).toEqual(['certs', 'mtls', 'trustedCerts']);
    // and the validation reads them where the configuration holds them
    expect(referencesIn(challenge.config_schema, { algo_to_backend: { type: 'RSAKPAlgoSettings', certId: 'kp_1' }, algo_from_backend: { mtlsConfig: { certs: ['c1'] } } }).map((r) => [r.path, r.ids])).toEqual([
      ['algo_to_backend.certId', ['kp_1']],
      ['algo_from_backend.mtlsConfig.certs', ['c1']],
    ]);
  });

  test('never over a reference a description carries, nor a plugin it does not know', () => {
    const carried = { id: 'cp:otoroshi.next.plugins.AuthModule', config_schema: { module: { type: 'select', props: { optionsFrom: '/bo/api/proxy/apis/security.otoroshi.io/v1/auth-modules' } } } };
    expect(withKnownReferences(carried).config_schema.module.props.optionsFrom).toBe('/bo/api/proxy/apis/security.otoroshi.io/v1/auth-modules');
    const other = { id: 'cp:otoroshi.next.plugins.OverrideHost', config_schema: {} };
    expect(withKnownReferences(other)).toBe(other);
    // every known reference names an endpoint that maps to a kind
    const all = new Map([...known, ['coraza-waf.extensions.otoroshi.io/coraza-configs', {}]]);
    for (const k of Object.values(KNOWN_REFERENCES)) for (const r of k.references) expect([r.optionsFrom, sourceOf(r.optionsFrom, all)?.type ?? null]).not.toEqual([r.optionsFrom, null]);
  });
});
