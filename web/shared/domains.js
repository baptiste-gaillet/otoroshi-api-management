// The domains the APIs of a workspace may be served on (Workspace settings › General): `api.example.com`,
// or `*.example.com` for any domain under example.com; none, any domain. The server checks them
// (server/domain/model.js); the console says so before.

const bare = (d) => String(d ?? '').trim().toLowerCase().replace(/\.$/, '');

export function domainAllowed(patterns, domain) {
  if (!patterns?.length) return true;
  const d = bare(domain);
  return patterns.some((p) => (p.startsWith('*.') ? d.endsWith(p.slice(1)) && d.length > p.length - 1 : d === p));
}

// a domain for a new API of that slug: under the first pattern of the workspace, else under oto.tools
export function suggestDomain(patterns, slug) {
  const p = patterns?.[0];
  if (!p) return `${slug}.oto.tools`;
  return p.startsWith('*.') ? `${slug}${p.slice(1)}` : p;
}
