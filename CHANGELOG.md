# Changelog

The notes of each release: the section of a version is the body of its GitHub release
(`.github/workflows/release.yaml`).

## Unreleased

- **The entities of the gateway a workspace may reference from its flows** (#7): many plugins work
  with another entity of the gateway — the `Authentication` plugin an auth module, others a
  certificate, a workflow, an AI provider, a threat policy. A workspace administrator makes them
  usable kind by kind (**Workspace settings › Gateway entities**), an installation administrator for
  every workspace (**Global settings › Gateway entities**); the forms of the plugins offer them by
  name, filtered as each plugin asks, instead of an id to type; a flow — or a policy group — that
  references another one, or an entity the gateway no longer has, is not published. The kinds come
  from the gateway (`GET /apis/entities`), its extensions included; the older endpoints of the forms
  by a list of correspondences. The plugins of the core whose description does not name their
  references — `Authentication`, the JWE and Izanami plugins, the Otoroshi challenge… — are completed
  by the product, nested fields included, from the forms of the backoffice of Otoroshi
  (`bun scripts/known-references.js ../otoroshi` keeps the list in step). The admin API
  (`…/gateway-entities`, `/api/gateway/entities`), `otoroshi-apim gateway-entities`, the export of a
  workspace. Upgrading: the entities the drafts of a workspace — its APIs, its policy groups — already
  reference are made usable there at the first start, once the gateway answers (a task of the queue),
  so that they go on being published. Two migrations of the database.

## 0.3.0 — beta

The console and the portal apart — the members of a workspace and the users of its portal, their
teams —; the domains of the APIs of a workspace; an API exported as a file, for a remote catalog or
Kubernetes; the configuration and the global settings declared by the installation, in a file, the
Helm chart or Kustomize; links to Otoroshi wherever the console shows what it projects.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later and an admin
  key with every right, as for 0.2.0.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later.
- Optional: an email transport, a Prometheus; to link the entities of the gateway, the address of its
  backoffice (`OTOROSHI_BACKOFFICE_URL`).

### What changes

- **A configuration file, said explicitly**: `otoroshi-apim serve --config apim.toml` — or
  `apim.env`, or `APIM_CONFIG_FILE` —, `setup` and `health` too. A `.env`, or a TOML whose keys are
  the variables or their paths (`[database] url` is `APIM_DATABASE_URL`). A variable set in the
  environment is kept; a name the product does not read refuses the start, with the one it probably
  meant. The executable no longer reads by itself a `.env` or a `bunfig.toml` found in its directory.
- **Global settings declared by the installation** — `globalSettings` in the Helm chart, a
  `settings.yaml` in a Kustomize overlay, or a file, `APIM_SETTINGS_FILE`: the email transport, the sign-in to the console, the audit exporters, the
  ingestion policy, each optional. A section declared is the installation's: read only in the
  console, *Set by the installation*, refused by the admin API, changed where declared. Marked
  `initial: true`, it is a first value: written once where the console has nothing, the console's
  after. An audit exporter the same, one by one, known by its name. A secret stays out of the values:
  `${NAME}`, a variable of the pods. A file that is not right refuses the start, saying why. A
  migration of the database.
- **The Helm chart**: `podAnnotations`, annotations on the pods of the product and of its controller,
  beside the checksums the chart sets, which they cannot override (#5); the values say how the keys
  of an existing Secret are named — `otoroshiClientId` is the key `otoroshi-client-id` (#6).
- **The console and the portal apart.** The members of a workspace — its administrators, producers
  and viewers — in **Workspace settings › Members**; the users of its portal — its consumers — in a
  tab of their own, **Developer portal › Users**, beside the requests to join the portal, counted
  beside the portal in the navigation. The earlier links lead there.
  **Global settings › Accounts**, formerly Users: an account per person, and where each reaches —
  the console of which workspaces, with which role, the portal of which —, filtered on the console or
  the portal. In the admin API, `GET …/members?side=console|portal` and `GET /users?access=console|portal`,
  each account with its `memberships`; `otoroshi-apim members list` and `users list` take
  `--console` or `--portal`.
- **The teams apart too.** A team is of the console or of the portal from its making — the personal
  team of a user of the portal, and the teams they share there, are the portal's —, and the two never
  mix: **Workspace settings › Teams** lists the console's, **Developer portal › Users › Teams** the
  portal's, read. An API is owned by a team of the console only, and the console's choices of a team
  no longer offer the personal teams of the users of the portal; an application made on the portal
  belongs to a team of the portal, one made in the console to a team of the console; a team takes the
  people of its side, and adding a person to a team no longer makes them a user of the portal
  (`GET …/teams?side=console|portal`). A migration of the database sorts the teams made before.
- **The domains of the APIs of a workspace** (**Workspace settings › General**, `api_domains`): a
  domain, or `*.example.com` for any domain under it. A new API takes a domain under the first, or one
  of them — another is refused, whatever the way it comes (console, admin API, command line, remote
  catalog, Kubernetes) —; a draft does not move to another domain; an API made before on another
  domain is not published until its domain changes. None: any domain, as before. A migration of the
  database. `otoroshi-apim workspaces domains <ws>` prints or sets them.
- **Export an API as a file** — **Export** on its page —: its declarative document, for a remote
  catalog or `otoroshi-apim apply`, or the same API as a resource Api of Kubernetes, its namespace
  chosen; copied or downloaded. Also `GET …/apis/<api>/document?format=kubernetes` and
  `otoroshi-apim apis get <ws> <api> --kubernetes`.
- **Links to Otoroshi**, wherever the console shows an entity it projects — an `Api`, its derived
  certificates, auth modules and JWT verifiers, an `ApiSubscription` and its keys, a drift report, an
  API of the gateway to adopt, what the setup made —, when the address of its backoffice is known
  (`OTOROSHI_BACKOFFICE_URL`). The banner of an API links its `Api`, under **APIs** in Otoroshi 18,
  not **Routes**.
- **The page of an API says when its dashboards have nothing to show**: no event from the gateway
  for fifteen minutes, or no call of the API yet — a call made to the backend directly is counted
  nowhere.
- **An announcement says whether it goes by email**, before and after it is published — and when it
  does not, why: the workspace sends no email to the people of its portal, or not for announcements,
  or the installation has no transport.

### Fixed

- Adding as a user of the portal a person who was a member of the console took their console, without
  a word: refused, and said why.
- Adding to a team a person of no workspace made them a user of its portal: refused — a person is
  added to the workspace first, on the side of the team.
- The executable read by itself a `.env` or a `bunfig.toml` found in the directory it started in: it
  no longer does — the configuration file is named.
- `podAnnotations:` left empty in a values file stopped the Helm chart.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.2.0: the new executable or image — its migrations run at start, in place: the side of each
team, the domains of a workspace, the audit exporters an installation declares.

- **A `.env` in the directory of the executable is no longer read by itself**: name it,
  `otoroshi-apim serve --config .env`, or `APIM_CONFIG_FILE`. The image and the chart, configured by
  the environment, change nothing.
- **The teams are sorted** between the console and the portal: a personal team, or a team of users of
  the portal alone owning no API, is the portal's; any other, the console's. Look at **Workspace
  settings › Teams** once upgraded. A user of the portal already in a team of the console stays in it;
  none is added any more.
- **On Kubernetes, upgrade the chart with the image**: it adds a `Secret` of the global settings,
  mounted in both deployments — empty unless `globalSettings` declares some. With Kustomize, apply
  the base again: it generates that `Secret`.
- `/settings/users` and the links to the requests to join under **Workspace settings › Members** lead
  to their new places — **Global settings › Accounts**, **Developer portal › Users**.

## 0.2.0 — beta

Plans with a term, paid once and renewed from the portal; usage reports and a viewer role for the
business; the members of a portal approved on their way in; messages, webhooks, email and
announcements; the metrics of the product, and an installation on Kubernetes step by step.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later and an admin
  key with every right, as for 0.1.1.
- **PostgreSQL 14** or later, two databases.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later.
- Optional too: an email transport — SMTP, Mailgun, Mailjet or SendGrid — to send the notifications
  by email, and a Prometheus to scrape the metrics of the product.

### What changes

- **Plans with a term** (**Plan › Catalogue & approval › Term**, off by default): 15 days, 3 months,
  a year — the subscriptions of the plan end that long after they start (at once, on acceptance, once
  paid), then expire, their keys disabled on the gateway and kept, whatever the kind of the plan. The
  term is frozen on each subscription when it is asked for; the consumer is told the days before the
  end the plan names (7 and 1 by default), in the portal and by email, then when it expires. The
  portal shows the term on the plan and the end on the subscription. A shorter term, or a term where
  there was none, is a change of contract on a transfer.
- **A paid plan with a term is paid once for it**: a Checkout in payment mode at the price of the
  whole term (or a one-time price at Stripe), with its invoice, Stripe renewing nothing; a bank debit
  waits for its confirmation; a lost event is caught by the reconciliation. Add
  `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed` to the
  events of the Stripe webhook.
- **Renewing a subscription with a term**: another term, the same keys — early, from its end, no
  day lost; once expired, from the renewal, its keys working again. From the portal (**Renew**) when
  its plan says so (**Renewable from the portal**: from how many days before the end, until how many
  days after it, how many times), reviewed by a producer when the plan is, paid once first when it is
  paid; by a producer at once, whatever the window (console, `POST …/subscriptions/<id>/renew`,
  `otoroshi-apim subscriptions renew`). Each renewal kept on the subscription. A migration of the
  database.
- **Moving at the end**: an expired subscription moves to another plan and is active again — a
  trial that ended moves to a paid tier, its key kept. A move to a plan paid once for its term is paid
  first, whatever the plan it leaves; a recurring price at Stripe then stops.

- **Usage reports, for the business** (**Reports** in the console): the calls of a period — last
  month, a quarter, a year, from a day to a day — grouped by API, plan, application, team or
  subscription, split by month, week or day, compared with the period before (October against
  September), counted as the usage billing counts them — successful, served, billed — with the prices
  of the plans and the usage amount per currency; downloaded as a spreadsheet (`.xlsx`: the report,
  a sheet per month, a sheet that says how it counts) or CSV; in the url, the admin API
  (`GET …/reports/usage`) and `otoroshi-apim reports usage`. Not an invoice: the quantities and
  prices an invoice, or an internal chargeback, is checked against.
- **A viewer of a workspace**, the role of the business: the dashboards of usage and the reports,
  nothing else — no request log, security event, draft, credential, setting or action; the admin API
  refuses it everything but these. In each workspace it is a viewer of, the selector of the sidebar
  going from one to the other; its search finds the APIs, plans, applications and teams by name and
  leads to their dashboards.
- **From an API, a plan, an application or a subscription**, two links: its dashboards, filtered on
  it — a subscription too —, and its usage report. The dashboards of Observability lead to the report
  of what they are filtered on; an embedded dashboard opens in Observability.
- The rollups keep the calls refused for their quota (429) apart (migration of the analytics database).

- **New members of a portal may wait for an administrator's approval** (**Developer portal ›
  Settings › New members**, off by default): a person who joins — signing up, with an account of the
  installation, through the identity provider — asks, and waits signed in, seeing the public APIs and
  acting on nothing, until an administrator of the workspace accepts them or not (**Workspace settings
  › Members › Requests to join**, counted in the navigation; the admin API; `otoroshi-apim members`).
  Rejected with a message, they may ask again — with new answers — once the delay of the portal has
  passed (7 days by default), never while a request waits, or never, the reviewer deciding so. The
  people of the identity provider may come in as before. Each side told, by email too.
- **Questions on the way in**: the **member** metadata fields marked for the portal, and a
  motivation, asked to the people who join — at sign-up, or on the page **Join** —; the answers kept
  with the decision they were judged on, then the metadata of the membership, which the
  administrators read and complete (`PUT …/members/<user>/metadata`). Audited as `membership.request`,
  `membership.accept`, `membership.reject` and `membership.join`. A migration of the database.

- **Messages.** A person of a portal writes to the workspace — **Messages**, **Ask a question** on an
  API, **Ask about it** on a subscription —, the subject routing the conversation to the team that
  answers (the administrators otherwise), answered from **Messages** in the console or with
  `otoroshi-apim messages`; each side told, by email too when the workspace sends it.

- **Webhooks.** The events of a workspace — what its audit trail records — sent to the endpoints its
  administrators declare, each one taking the types it names (**Workspace settings › Webhooks**, the
  admin API, `otoroshi-apim webhooks`): signed as Standard Webhooks, tried again at 5 s, 5 min, 30 min,
  2 h, 5 h, 10 h and 10 h, then kept 30 days and replayed by hand, the administrators told; an endpoint
  answering 410 or failing for five days turned off; private networks refused unless allowed.

- **Email.** The notifications of a workspace sent by email, once its administrators turn it on —
  to the people of its portal, to its producers, kind by kind (**Workspace settings › Email**) —,
  through the transport of the installation: SMTP, Mailgun, Mailjet or SendGrid (**Global settings ›
  Email**, or `APIM_EMAIL_*`), with a test email and the list of the emails sent.

- **Announcements of an API**, like a blog: posts on its page in the portal, for all its versions,
  its subscribers told in their notifications (console, admin API, `otoroshi-apim announcements`).
  A version deprecated or archived is told to its subscribers too.

- **The usage in finer grain.** On the portal, the usage of one key — a filter of the analytics and
  the request log, and **Usage of this key** on each subscription —, and its history set per portal
  (**Developer portal › Settings › Usage history**: 90 days by default, up to the retention of the
  rollups). In the console, the dashboards and the request log filtered by an endpoint of the API —
  a method and a templated path —, from the calls and from the rollups.

- **Monitoring**: the metrics of the product itself for those who operate it, `GET /api/metrics` in
  the text format of Prometheus (`otoroshi-apim metrics`) — its databases and its gateway, the
  projection queue and the age of what waits, the deployments, the drift, the ingestion and its
  rollups, the background workers, the requests, the webhooks, emails, audit exports, catalogs and
  payments. `APIM_METRICS_TOKEN` opens them and nothing else, on every instance whatever its roles,
  and while the database is down. With 28 alerts and a Grafana dashboard, and in the Helm chart
  `metrics.podMonitor`, `metrics.rules`, `metrics.dashboard` and `secrets.metricsToken`.

- **Install on Kubernetes**, a page of the documentation of its own: an installation with Helm step
  by step — the secrets, the values, the setup of the gateway —, every value of the chart, recipes
  (a test cluster, portals by hostname, exposing only what browsers need, roles split between
  releases, paid plans, single sign-on and email), upgrades, rotations, uninstalling,
  troubleshooting, and the Kustomize overlays.
- **The Helm chart**: `secrets.extraEnv`, the secret variables that have no value of their own —
  Stripe, OIDC, SMTP… —, in a Secret of the chart; `extraEnvFrom`, a Secret or a ConfigMap made
  elsewhere (an external-secrets operator, a vault); the pods restart when a Secret the chart makes
  changes; the controller takes the scheduling values too.

- **Pages instead of windows**: a webhook has a page of its own, reached from its list — its secret,
  a test, its deliveries; **Edit** turns the page into its form; a new webhook leads to it, its secret
  shown once.
  An announcement of an API too, in the console: on its page, written in Markdown — Edit, Preview —
  (`GET …/announcements/<id>`, `otoroshi-apim announcements show`).
  A snapshot of an API, at `…/deployment/snapshots/<n>`: exported, deployed or rolled back to from
  there.
  A version of the design of a portal, at `…/portal/versions/<n>`, restored into the draft from there.
  A team, at `…/settings/teams/<id>`: its members, owners or members, and the APIs and applications
  it owns.
  A remote catalog, at `…/settings/catalogs/<id>`: its settings, its last sync, the APIs it manages,
  a sync previewed then run.
  An audit exporter, at `/settings/audit/exporters/<id>`: its settings, what it delivered, how far
  behind it is, its last error.

- **The page of an API on two levels of tabs**: its groups — Overview, Design, Documentation, Portal,
  Subscriptions, Operate, Settings —, then the pages of the group shown; no scroll whatever the screen.

### Fixed

- **A person signed in on one portal was signed in on the others of the installation** served by
  path: not a member there, they still saw its APIs for signed-in people and could create applications
  in it. A portal now acts only for its members; anyone else sees what any visitor sees.

- **The drift reports and the APIs of the gateway no workspace manages** (`GET /api/gateway/drift-reports`,
  `GET /api/gateway/unmanaged-apis`) answered anyone signed in — a consumer of a portal too, the second
  one naming the APIs of the gateway the product does not manage and their domains. They are the
  producers' and the administrators'.
- **Adopting an API overwrote what the product has no field for.** Its first deployment reset, without
  announcing it, the mTLS, weights, protocols and predicates of its targets, the health checks, load
  balancing and client settings (timeouts, retries, proxy) of its backends, the second paths and the
  headers, query and cookies its routes match, the index and listeners of its plugins, the
  restrictions — lifted for every key of the plan —, the other plugins and the rest of the
  configuration of its plans, its groups, metadata, owner, documentation and testing; its
  subscriptions lost their name, tags and metadata. They are kept in the draft and written back
  (**Settings › Kept from the gateway**), the deployment preview and the drift compare every field
  the product writes, and an adopted name is no longer suffixed twice with its version. An API adopted
  but not deployed yet: its deployment preview now shows what it would change — delete it and adopt
  it again. An API already deployed: compare it with the last deployments Otoroshi keeps of it.
- Instances started at once on an empty database — the replicas of a Kubernetes deployment, at
  their first install — failed their migrations but one, and restarted: they migrate one at a time.
- The Helm chart and the Kubernetes manifests ran the pods as uid 1000, which the image does not
  know: the product could not open its working directory and stopped at start, on a misleading
  `Connection closed`. They run as the user of the image (10001), and their pods no longer get the
  variables Kubernetes adds for each service of the namespace — a service named `apim` would have set
  `APIM_PORT`.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.1.1: the new executable or image — its migrations run at start, in place, in both databases.
With paid plans and a term, add `checkout.session.async_payment_succeeded` and
`checkout.session.async_payment_failed` to the events of the Stripe webhook. On Kubernetes, upgrade
the chart with the image: its pods run as the user of the image.

## 0.1.1 — beta

The beta on the release of Otoroshi 18.1: one API key for every API of an application, the requests
to review easier to reach, a person deleted on request, a quickstart and a tutorial played as written.

### What it needs

- **[Otoroshi 18.1](https://github.com/MAIF/otoroshi/releases/tag/v18.1.0)** or later, the jar of its release — no longer a build of its
  `master` — and an admin key with every right.
- **PostgreSQL 14** or later, two databases, as for 0.1.0.
- Its extensions, optional: the **Threat Protection Suite 1.1.0** and the **LLM extension 0.0.91**
  or later, built for Otoroshi 18.1 — the earlier releases do not start on it.

### What changes

- **One API key for every API of an application**: its subscriptions to apikey plans share one
  client id and one secret, each with the quotas, the restrictions and the plugins of its own plan —
  nothing pooled. Chosen on the application (console, portal, admin API `shared_credential`, the
  Kubernetes `Application`), for the subscriptions made from then on; a new secret is taken by
  every API, suspending or closing a subscription cuts its API only.
- **The subscription requests to review lead to themselves** in the console: a notice above the list
  of APIs, the *pending* badge of an API opening its requests, a notice on the page of the API and a
  count on its Subscriptions tab. A request to an API of no team is notified to the administrators
  of its workspace — it was notified to nobody.
- **A person can be deleted** by an installation administrator — Global settings › Users,
  `DELETE /api/users/<id or email>`, `otoroshi-apim users delete` —, with their personal
  applications, whose keys the gateway revokes.
- **The documentation**: a quickstart that makes an installation as in production, a tutorial end to
  end — a producer exposes an API, a consumer subscribes and calls it —, a page for the development
  of the product.

### Fixed

- A producer could adopt an API of the gateway into a team that is not theirs.
- A subscription deleted from the product while the gateway was unreachable kept its key working on
  the gateway: it is removed once the gateway answers.
- `otoroshi-apim subscriptions transfer` announced the new plan of a move that waits for the
  consumer's consent or for a payment: it says it waits.
- The documentation checked the extensions with `sha256sum -c`, which cannot read their checksum
  files (the digest alone): its commands build the line to check.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **The Threat Protection Suite** has four gaps open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)): the known
  limitations of the documentation say what the product does meanwhile.
- The accessibility of the console and the portal has not been audited.

### Upgrades

From 0.1.0: the gateway on the release of Otoroshi 18.1, then the new executable or image — its
migrations run at start, in place. The applications keep one key per subscription until they choose
one key for every API.

## 0.1.0 — beta

The first release, for beta testers: the API management console and the developer portal of
Otoroshi, one executable or one image, with its documentation.

### What it needs

- **Otoroshi 18.1** — until it is released, built from the `master` branch of Otoroshi — and an
  admin key with every right.
- **PostgreSQL 14** or later, two databases created beforehand (the application, the analytics).
- Its documentation is attached to the release (`otoroshi-api-management-docs-0.1.0.zip`): a static
  site, served from its root by any static web server (`python3 -m http.server`, its `README.txt`).
- The configuration of the documentation, *Install › Configuration*: an instance that lacks a
  variable it needs names it and does not start. `DEV=true` is for the development stack of the
  repository only.

### What it does

- **APIs as products**: a draft, published as immutable snapshots, deployed to the gateway —
  routes, backends, flows of plugins, versions, deprecation, rollback by redeploying a snapshot.
- **Plans**: keyless, API key, JWT, OAuth2 (local and remote) and mTLS; quotas and rate limits,
  resource filters, selection by claims, approval, visibility, terms; shared policy groups and
  shared resources pinned by version; dictionaries.
- **Consumers**: applications, subscriptions and their credentials, approval workflows, end dates,
  moves between plans; paid plans through Stripe Connect.
- **The developer portal**, one per workspace: the catalogue and its discovery (categories,
  reviews, usage), the documentation and its reference (OpenAPI, AsyncAPI), *try it*,
  subscriptions, credentials, usage; its design — a theme, a home of blocks, pages written as
  Markdoc templates, previewed before they are published.
- **Observability**: the events of the gateway ingested and attributed to APIs, plans and
  applications, pseudonymised, rolled up and kept by retention; dashboards, the request log and
  its export, the security events of the Threat Protection Suite, the AI and MCP audits kept.
- **Administration by program**: the admin API (the console is its client), the CLI, declarative
  documents, remote catalogs from git, S3 or HTTP, Kubernetes resources and their controller,
  promotion of snapshots between installations.
- **Operations**: workspaces, teams and roles, sign-in with OpenID Connect, an audit trail and its
  exporters, secrets sealed at rest, drift detection and adoption of existing Otoroshi APIs, the
  setup of the gateway (the product's key, the data exporter, the routes of the console and the
  portals); instances split by role; the Helm chart and Kubernetes manifests.

### Known limitations

- **REST APIs only.** The other types — event-driven, MCP, AI, then GraphQL and gRPC — come next.
- **One credential per subscription**: a key cannot serve the subscriptions of a consumer to
  several APIs yet (Otoroshi, [#2964](https://github.com/MAIF/otoroshi/issues/2964)).
- **The extensions of the gateway** must be built for the same Otoroshi: the Threat Protection
  Suite and the LLM extension released so far do not run on Otoroshi `master`. Without them, a plan
  that asks for the threat protection is warned, and no AI or MCP audit comes in. With the
  extension, four gaps of the threat protection are open
  ([waf#60 to #63](https://github.com/cloud-apim/otoroshi-waf-extension/issues)).
- The accessibility of the console and the portal has not been audited.

### Upgrades

The migrations run at start. From this release on, a migration that shipped is never changed: a
later release migrates the databases of this one in place.
