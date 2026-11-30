// The people of a workspace, on two sides kept apart: the members of its console — admins, producers,
// viewers — in Workspace settings › Members; the users of its developer portal — its consumers, and the
// people who ask to join it — in Developer portal › Users. One account per person all the same: a user
// of the portal added as a member of the console leaves the portal's list.
import React, { useEffect, useState } from 'react';
import { Link, useQuery, useRouter } from '../../shared/router.jsx';
import { Badge, Callout, Drawer, Empty, Field, Icon, Input, Loader, Seg, Select, StatusBadge, TextArea, errorMessage, useLoad, useToast } from '../../shared/ui.jsx';
import { fmtDate, fmtRelative } from '../../shared/lib.js';
import { useWs, useMetadataFields } from '../context.jsx';
import { MetadataForm, MetadataView } from '../../shared/metadata.jsx';
import { ListToolbar, Pager, useLocalPaging, usePaging } from '../../shared/lists.jsx';
import { tr, Tr } from '../../shared/i18n.jsx';

const CONSOLE_ROLES = ['admin', 'producer', 'viewer'];
const roleLabel = (role) => ({ admin: tr('administrator'), producer: tr('producer'), viewer: tr('viewer'), consumer: tr('portal user') })[role] || role;

// the people asking to join the portal, counted for its administrators — again when one is decided
export function usePendingRequests() {
  const { wapi, slug, isAdmin } = useWs();
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!isAdmin) return;
    const count = () =>
      wapi
        .get('/membership-requests?status=pending&limit=1')
        .then((x) => setN(x.pending || 0))
        .catch(() => {});
    count();
    window.addEventListener('apim:requests', count);
    return () => window.removeEventListener('apim:requests', count);
  }, [slug, isAdmin]);
  return n;
}

const tags = (list) =>
  (list || []).map((t) => (
    <span key={t} className="tag" style={{ marginRight: 4 }}>
      {t}
    </span>
  ));

// ---------------------------------------------------------------- the console

// Workspace settings › Members: the people of the console. The requests to join the portal moved to
// Developer portal › Users — an earlier link, a notification already sent, follows them there
export function ConsoleMembers() {
  const { isAdmin, slug } = useWs();
  const { navigate } = useRouter();
  const [params, setParams] = useQuery();
  const moved = params.get('view') === 'requests' || !!params.get('request');
  useEffect(() => {
    if (moved) navigate(`/ws/${slug}/portal/users?${params}`, { replace: true });
  }, [moved]);
  if (moved) return null;
  const member = params.get('member');
  return (
    <div className="col gap-16">
      <MemberList />
      {member && isAdmin && <MemberDrawer id={member} onClose={() => setParams({ member: null })} />}
    </div>
  );
}

function MemberList() {
  const { wapi, slug, isAdmin } = useWs();
  const toast = useToast();
  const [, setParams] = useQuery();
  const state = useLoad(() => wapi.get('/members?side=console'), [slug]);
  const membersPage = useLocalPaging(state.data, { prefix: 'members', size: 25, text: (m) => `${m.name} ${m.email} ${m.role} ${roleLabel(m.role)} ${(m.tags || []).join(' ')} ${Object.values(m.metadata || {}).join(' ')}` });
  const [invite, setInvite] = useState({ email: '', role: 'producer' });
  const change = async (fn, done) => {
    try {
      await fn();
      if (done) toast(done);
      state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  const roles = CONSOLE_ROLES.map((r) => ({ value: r, label: roleLabel(r) }));
  return (
    <div className="col gap-16">
      {!isAdmin && <Callout kind="info">{tr('Read only: the administrators of the workspace choose its members and their roles.')}</Callout>}
      {isAdmin && (
        <div className="card">
          <div className="card-body row wrap">
            <Input value={invite.email} onChange={(v) => setInvite({ ...invite, email: v })} placeholder={tr('email')} aria-label={tr('email of the new member')} />
            <Select value={invite.role} onChange={(v) => setInvite({ ...invite, role: v })} options={roles} style={{ width: 160 }} aria-label={tr('role of the new member')} />
            <button className="btn primary" disabled={!invite.email} onClick={() => change(() => wapi.post('/members', invite).then(() => setInvite({ email: '', role: 'producer' })))}>
              {tr('Add member')}
            </button>
            <p className="faint small" style={{ flexBasis: '100%', margin: 0 }}>
              {tr('administrator: everything of the workspace · producer: the APIs of its teams and their subscriptions · viewer: the dashboards and the reports, nothing else — for the business.')}
              <br />
              {tr('A user of the developer portal added here becomes a member of the console, and leaves its list of users.')}
            </p>
          </div>
        </div>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        <Tr text={'The members of the console. The users of the developer portal are in {0}.'} args={[<Link key="l" className="link" to={`/ws/${slug}/portal/users`}>{tr('Developer portal › Users')}</Link>]} />
      </p>
      <ListToolbar paging={membersPage} placeholder={tr('search members, emails, roles, tags, answers')} onReload={state.reload} loading={state.loading} />
      <Loader state={state}>
        {() =>
          membersPage.items.length ? (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{tr('Member')}</th>
                      <th>{tr('Role')}</th>
                      <th>{tr('Tags')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {membersPage.items.map((m) => (
                      <tr key={m.id}>
                        <td>
                          {isAdmin ? (
                            <button className="plain-button link bold" style={{ width: 'auto', textAlign: 'left' }} onClick={() => setParams({ member: m.id })}>
                              {m.name}
                            </button>
                          ) : (
                            <div className="bold">{m.name}</div>
                          )}
                          <div className="faint tiny">{m.email}</div>
                        </td>
                        <td>
                          {!isAdmin ? (
                            <Badge>{roleLabel(m.role)}</Badge>
                          ) : (
                            <Select value={m.role} onChange={(role) => change(() => wapi.post('/members', { user_id: m.id, role }))} options={roles} style={{ width: 150 }} aria-label={tr('role of {0}', [m.email])} />
                          )}
                        </td>
                        <td className="small">{tags(m.tags)}</td>
                        <td className="actions">
                          {isAdmin && (
                            <button className="btn ghost sm icon" aria-label={tr('remove member')} title={tr('remove from the workspace')} onClick={() => change(() => wapi.del(`/members/${m.id}`))}>
                              <Icon name="trash" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paging={membersPage} total={membersPage.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={membersPage.q ? tr('No member matches') : tr('No member')} icon="users" />
            </div>
          )
        }
      </Loader>
    </div>
  );
}

// ---------------------------------------------------------------- the portal

// Developer portal › Users: the people of the portal, their teams, and — for its administrators — the
// people who ask to join it
export function PortalUsers() {
  const { isAdmin } = useWs();
  const [params, setParams] = useQuery();
  const pending = usePendingRequests();
  const asked = params.get('view');
  const view = asked === 'teams' ? 'teams' : isAdmin && asked === 'requests' ? 'requests' : 'users';
  const request = params.get('request');
  const member = params.get('member');
  return (
    <div className="col gap-16">
      <Seg
        value={view}
        onChange={(v) => setParams({ view: v === 'users' ? null : v, request: null, member: null, users_page: null, teams_page: null, requests_page: null })}
        options={[
          { value: 'users', label: tr('Users') },
          { value: 'teams', label: tr('Teams') },
          ...(isAdmin
            ? [
                {
                  value: 'requests',
                  label: (
                    <span className="row" style={{ gap: 6 }}>
                      {tr('Requests to join')}
                      {pending > 0 && <span className="count">{pending}</span>}
                    </span>
                  ),
                },
              ]
            : []),
        ]}
      />
      {view === 'users' ? <UserList /> : view === 'teams' ? <PortalTeamList /> : <RequestList />}
      {request && isAdmin && <RequestDrawer id={request} onClose={() => setParams({ request: null })} />}
      {member && isAdmin && <MemberDrawer id={member} title={tr('User of the portal')} onClose={() => setParams({ member: null })} />}
    </div>
  );
}

function UserList() {
  const { wapi, slug, isAdmin } = useWs();
  const toast = useToast();
  const [, setParams] = useQuery();
  const state = useLoad(() => wapi.get('/members?side=portal'), [slug]);
  const page = useLocalPaging(state.data, { prefix: 'users', size: 25, text: (m) => `${m.name} ${m.email} ${(m.tags || []).join(' ')} ${Object.values(m.metadata || {}).join(' ')}` });
  const [email, setEmail] = useState('');
  const change = async (fn, done) => {
    try {
      await fn();
      if (done) toast(done);
      state.reload();
    } catch (e) {
      toast(errorMessage(e), 'error');
    }
  };
  // a member of the console is not made a user of the portal from here: that would take their console
  const add = async () => {
    const known = (await wapi.get('/members?side=console')).find((m) => m.email.toLowerCase() === email.trim().toLowerCase());
    if (known) throw new Error(tr('{0} is a member of the console ({1}): they sign in on the portal already. Workspace settings › Members changes their role.', [known.email, roleLabel(known.role)]));
    await wapi.post('/members', { email: email.trim(), role: 'consumer' });
    setEmail('');
  };
  return (
    <div className="col gap-16">
      {!isAdmin && <Callout kind="info">{tr('Read only: the administrators of the workspace choose the users of its portal.')}</Callout>}
      {isAdmin && (
        <div className="card">
          <div className="card-body row wrap">
            <Input value={email} onChange={setEmail} placeholder={tr('email')} aria-label={tr('email of the new user')} />
            <button className="btn primary" disabled={!email} onClick={() => change(add, tr('{0} is a user of the portal', [email]))}>
              {tr('Add user')}
            </button>
            <p className="faint small" style={{ flexBasis: '100%', margin: 0 }}>
              {tr('a user added here never waits for approval; the others sign up on the portal, or come through its identity provider.')}
            </p>
          </div>
        </div>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        <Tr text={'The users of the developer portal: they browse its APIs, create applications, subscribe. The members of the console are in {0}.'} args={[<Link key="l" className="link" to={`/ws/${slug}/settings/members`}>{tr('Workspace settings › Members')}</Link>]} />
      </p>
      <ListToolbar paging={page} placeholder={tr('search users, emails, tags, answers')} onReload={state.reload} loading={state.loading} />
      <Loader state={state}>
        {() =>
          page.items.length ? (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{tr('User')}</th>
                      <th>{tr('Tags')}</th>
                      <th>{tr('Since')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {page.items.map((m) => (
                      <tr key={m.id}>
                        <td>
                          {isAdmin ? (
                            <button className="plain-button link bold" style={{ width: 'auto', textAlign: 'left' }} onClick={() => setParams({ member: m.id })}>
                              {m.name}
                            </button>
                          ) : (
                            <div className="bold">{m.name}</div>
                          )}
                          <div className="faint tiny">{m.email}</div>
                        </td>
                        <td className="small">{tags(m.tags)}</td>
                        <td className="small muted nowrap">{fmtRelative(m.created_at)}</td>
                        <td className="actions">
                          {isAdmin && (
                            <button className="btn ghost sm icon" aria-label={tr('remove {0} from the portal', [m.email])} title={tr('remove from the portal')} onClick={() => change(() => wapi.del(`/members/${m.id}`))}>
                              <Icon name="trash" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paging={page} total={page.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={page.q ? tr('No user matches') : tr('No user of the portal yet')} icon="users" />
            </div>
          )
        }
      </Loader>
    </div>
  );
}

// the teams of the portal: the personal team of each of its users, and the teams they make there to
// share applications — read here, chosen by their users on the portal
function PortalTeamList() {
  const { wapi, slug } = useWs();
  const state = useLoad(() => wapi.get('/teams?side=portal'), [slug]);
  const page = useLocalPaging(state.data, { prefix: 'teams', size: 25, text: (t) => `${t.name} ${t.id} ${t.personal ? tr('personal') : ''}` });
  return (
    <div className="col gap-16">
      <p className="muted small" style={{ margin: 0 }}>
        <Tr text={'The teams of the users of the portal: the personal team of each one, which holds their own applications, and the teams they make there to share applications. The teams of the console are in {0}.'} args={[<Link key="l" className="link" to={`/ws/${slug}/settings/teams`}>{tr('Workspace settings › Teams')}</Link>]} />
      </p>
      <ListToolbar paging={page} placeholder={tr('search teams')} onReload={state.reload} loading={state.loading} />
      <Loader state={state}>
        {() => (
          <div className="card">
            {!page.items.length && <Empty title={page.q ? tr('No team matches') : tr('No team of the portal yet')} icon="users" />}
            {page.items.map((t) => (
              <Link key={t.id} to={`/ws/${slug}/portal/teams/${t.id}`} className="list-item clickable">
                <Icon name="users" />
                <div className="grow">
                  <div className="bold">
                    {t.name} {t.personal && <Badge>{tr('personal')}</Badge>}
                  </div>
                  <div className="faint tiny mono">
                    <Tr text={'team:{0}'} args={[t.id]} />
                  </div>
                </div>
                <span className="muted small">
                  <Tr text={'{0} member(s)'} args={[t.members_count]} /> · <Tr text={'{0} application(s)'} args={[t.applications_count]} />
                </span>
                <Icon name="chevronRight" size={14} />
              </Link>
            ))}
            <Pager paging={page} total={page.total} />
          </div>
        )}
      </Loader>
    </div>
  );
}

// ---------------------------------------------------------------- the requests to join, a member

const REQUEST_STATUS = { pending: 'pending', accepted: 'active', rejected: 'rejected' };
const requestBadge = (r) => <StatusBadge status={REQUEST_STATUS[r.status] || r.status} label={r.status === 'rejected' && r.blocked ? tr('rejected for good') : tr(r.status)} />;

// the people who ask to join the portal: searched and paged on the server, the waiting ones first
function RequestList() {
  const { wapi, slug } = useWs();
  const [params, setParams] = useQuery();
  const status = params.has('status') ? params.get('status') : 'pending';
  const page = usePaging({ prefix: 'requests', size: 25 });
  const state = useLoad(() => wapi.get(`/membership-requests?${page.query}${status ? `&status=${status}` : ''}`), [slug, page.key, status]);
  const fields = useMetadataFields('member');
  return (
    <div className="col gap-16">
      <ListToolbar paging={page} placeholder={tr('search people, answers, motivations')} onReload={state.reload} loading={state.loading}>
        <Select
          value={status}
          onChange={(v) => setParams({ status: v, requests_page: null })}
          options={[
            { value: 'pending', label: tr('Waiting') },
            { value: 'accepted', label: tr('Accepted') },
            { value: 'rejected', label: tr('Rejected') },
            { value: '', label: tr('All requests') },
          ]}
          aria-label={tr('filter by status')}
          style={{ width: 180 }}
        />
      </ListToolbar>
      <Loader state={state}>
        {(d) =>
          d.items.length ? (
            <div className="card">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{tr('Person')}</th>
                      <th>{tr('Answers')}</th>
                      <th>{tr('Status')}</th>
                      <th>{tr('Asked')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.items.map((r) => (
                      <tr key={r.id} className="clickable" onClick={() => setParams({ request: r.id })}>
                        <td>
                          <div className="bold">{r.name}</div>
                          <div className="faint tiny">
                            {r.email}
                            {r.via === 'oidc' ? ` · ${tr('identity provider')}` : ''}
                          </div>
                        </td>
                        <td className="small" style={{ maxWidth: 360 }}>
                          <div className="ellipsis">{fields.filter((f) => r.answers?.[f.key] !== undefined).map((f) => `${f.label}: ${f.type === 'boolean' ? (r.answers[f.key] ? tr('yes') : tr('no')) : r.answers[f.key]}`).join(' · ') || <span className="faint">—</span>}</div>
                          {r.motivation && <div className="faint tiny ellipsis">{r.motivation}</div>}
                        </td>
                        <td>{requestBadge(r)}</td>
                        <td className="small muted">{fmtRelative(r.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager paging={page} total={d.total} />
            </div>
          ) : (
            <div className="card">
              <Empty title={page.q ? tr('No request matches') : status === 'pending' ? tr('No request waiting') : tr('No request')} icon="users" />
            </div>
          )
        }
      </Loader>
    </div>
  );
}

// a request: who asks, what they answered, their earlier requests; accepted, or rejected with a
// message — the person may ask again after the delay of the portal, or never
function RequestDrawer({ id, onClose }) {
  const { wapi, ws } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get(`/membership-requests/${id}`), [id]);
  const fields = useMetadataFields('member');
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState('delay');
  const [busy, setBusy] = useState(false);
  const days = ws.portal?.joining?.retryAfterDays || 7;
  const act = async (action, body, label) => {
    setBusy(true);
    try {
      await wapi.post(`/membership-requests/${id}/${action}`, body);
      toast(label);
      setMessage('');
      state.reload();
      window.dispatchEvent(new Event('apim:requests'));
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer title={tr('Request to join')} subtitle={id} onClose={onClose}>
      <Loader state={state}>
        {(r) => (
          <>
            <div className="row">
              <div className="grow">
                <div className="bold">{r.name}</div>
                <div className="muted small">{r.email}</div>
              </div>
              {requestBadge(r)}
            </div>
            <dl className="kv">
              <dt>{tr('Asked')}</dt>
              <dd>{fmtDate(r.created_at)}</dd>
              <dt>{tr('Came')}</dt>
              <dd>{r.via === 'oidc' ? tr('through the identity provider') : tr('with an account of the portal')}</dd>
              {r.decided_at && (
                <>
                  <dt>{tr('Decided')}</dt>
                  <dd>
                    <Tr text={'{0} by {1}'} args={[fmtDate(r.decided_at), r.decided_by || tr('an administrator')]} />
                  </dd>
                </>
              )}
              {r.status === 'rejected' && (
                <>
                  <dt>{tr('Asks again')}</dt>
                  <dd>{r.blocked ? tr('never') : <Tr text={'from {0}'} args={[fmtDate(r.retry_at)]} />}</dd>
                </>
              )}
              {r.member && (
                <>
                  <dt>{tr('Member')}</dt>
                  <dd>{r.member}</dd>
                </>
              )}
            </dl>
            {/* what the decision is based on, kept with it */}
            <div className="panel col gap-6">
              <div className="label">{tr('Answers')}</div>
              {Object.keys(r.answers || {}).length ? <MetadataView fields={fields} values={r.answers} /> : <p className="faint small">{tr('No answer: the portal asked no question.')}</p>}
              {r.motivation ? <p style={{ whiteSpace: 'pre-wrap' }}>{r.motivation}</p> : null}
            </div>
            {r.message && (
              <div className="panel col gap-6">
                <div className="label">{tr('Message to the person')}</div>
                <p style={{ whiteSpace: 'pre-wrap' }}>{r.message}</p>
              </div>
            )}
            {['pending', 'rejected'].includes(r.status) && (
              <div className="card flat">
                <div className="card-body col">
                  <Field label={tr('Message to the person')} hint={tr('optional, sent with the decision')}>
                    <TextArea value={message} onChange={setMessage} rows={2} />
                  </Field>
                  {r.status === 'pending' && (
                    <Field label={tr('If rejected')}>
                      <Select
                        value={retry}
                        onChange={setRetry}
                        options={[
                          { value: 'delay', label: tr('they may ask again in {0} days', [days]) },
                          { value: 'never', label: tr('they may not ask again') },
                        ]}
                      />
                    </Field>
                  )}
                  <div className="row">
                    <button className="btn primary" disabled={busy} onClick={() => act('accept', { message }, tr('Request accepted: a user of the portal'))}>
                      <Icon name="check" /> {r.status === 'rejected' ? tr('Accept after all') : tr('Accept')}
                    </button>
                    {r.status === 'pending' && (
                      <button className="btn danger" disabled={busy} onClick={() => act('reject', { message, retry }, tr('Request rejected'))}>
                        <Icon name="x" /> {tr('Reject')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
            {r.history.length > 0 && (
              <div className="col gap-6">
                <div className="label">{tr('Earlier requests')}</div>
                {r.history.map((h) => (
                  <div key={h.id} className="panel col gap-4">
                    <div className="row">
                      <span className="small grow">{fmtDate(h.created_at)}</span>
                      {requestBadge(h)}
                    </div>
                    {h.message && <p className="small muted" style={{ whiteSpace: 'pre-wrap' }}>{h.message}</p>}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </Loader>
    </Drawer>
  );
}

// a member, of the console or of the portal: their answers on the way in, the member fields the
// administrators fill
function MemberDrawer({ id, onClose, title = tr('Member') }) {
  const { wapi, slug } = useWs();
  const toast = useToast();
  const state = useLoad(() => wapi.get('/members'), [slug, id]);
  const fields = useMetadataFields('member');
  const [meta, setMeta] = useState(null);
  return (
    <Drawer title={title} subtitle={id} onClose={onClose}>
      <Loader state={state}>
        {(list) => {
          const m = list.find((x) => x.id === id);
          if (!m) return <Empty title={tr('Not a member of this workspace')} icon="users" />;
          return (
            <>
              <div>
                <div className="bold">{m.name}</div>
                <div className="muted small">
                  {m.email} · {roleLabel(m.role)}
                </div>
              </div>
              <div className="panel col gap-6">
                <div className="label">{tr('Metadata')}</div>
                <p className="faint small">{tr('The fields marked for the portal are asked to the people who join it; the others are filled here.')}</p>
                <MetadataForm fields={fields} values={meta || m.metadata} onChange={setMeta} emptyHint={<p className="faint small">{tr('No member field: Workspace settings › Metadata declares them.')}</p>} />
                {meta && (
                  <button
                    className="btn sm primary"
                    style={{ alignSelf: 'flex-start' }}
                    onClick={async () => {
                      try {
                        await wapi.put(`/members/${id}/metadata`, meta);
                        setMeta(null);
                        toast(tr('Metadata saved'));
                        state.reload();
                      } catch (e) {
                        toast(errorMessage(e), 'error');
                      }
                    }}
                  >
                    {tr('Save metadata')}
                  </button>
                )}
              </div>
            </>
          );
        }}
      </Loader>
    </Drawer>
  );
}

