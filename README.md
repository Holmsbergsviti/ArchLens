# ArchLens

**Point it at any codebase. Get a live, clickable map of how it really works, and the bugs hiding in its logic.**

ArchLens reads a source folder (or a GitHub repository) and draws an
interactive architecture map in your browser: every entry point, the components
behind it, the databases, queues, topics, outside services, mail servers and
identity providers they use, and every flow between them. Then it reads the
logic inside each method and flags the bugs that code review misses: a message
sent before the data is saved, a balance check two requests can both pass,
money truncated instead of rounded, a branch that can never run.

The analysis is static. Nothing is executed, and nothing leaves your machine.

![A single service: routes, components, databases and outside systems](docs/screenshots/10-express-details.png)

```bash
npm install && node bin/archlens.js ./my-service
```

<table>
<tr>
<td width="50%"><img src="docs/screenshots/16-express-flow-step1.png" alt="Playing a request flow step by step"><br><b>Play a flow.</b> Watch one request travel through the map, step by step.</td>
<td width="50%"><img src="docs/screenshots/30-system-landscape.png" alt="Several services as one system"><br><b>Whole systems.</b> Point it at a folder of services and see how they talk.</td>
</tr>
<tr>
<td><img src="docs/screenshots/40-system-findings.png" alt="Findings list grouped by severity and rule"><br><b>Logic bugs, on the map.</b> Red and amber badges on the boxes, a findings list, and a PDF report.</td>
<td><img src="docs/screenshots/42-method-logic.png" alt="A method's logic tree with the lines that have findings"><br><b>Read any method as a tree.</b> Branches, loops, calls and side effects, with the bad lines lit up.</td>
</tr>
</table>

## Why you'll like it

- **Onboard in minutes, not weeks.** Open a service you have never seen and know
  its routes, jobs, data stores and dependencies before you read a line.
- **Five languages, the frameworks you use.** Java, Kotlin, C#, JavaScript /
  TypeScript and Python, from Spring and ASP.NET Core to Express, NestJS,
  FastAPI, Django and Celery (full list below).
- **Finds real bugs, not lint.** Over 20 logic checks, backed by a small
  built-in condition solver, aimed at the mistakes that cost money and data.
- **Fits your workflow.** One command for the viewer, `--check` for CI (exit
  code 1 on errors), `--html` for a single self-contained file you can send to
  anyone, `--pdf` for a report, JSON for your own tools.
- **Zero setup, zero cloud.** Node.js 18+, one dependency (the layout engine),
  and a viewer that runs on `localhost`.

ArchLens also powers the architecture map in every
[Vemirix](https://github.com/Holmsbergsviti/vemirix-frontend) security scan,
where each security finding is pinned to the component it lives in.

## Quick start

```bash
npm install                 # Node.js 18+, the only dependency is elkjs
node bin/archlens.js        # start the viewer and pick a folder in the browser
node bin/archlens.js ./my-service
```

After `npm link` (or a global install) the command is just `archlens`.

On Windows, `archlens.cmd` runs the server hidden in the background:

```bat
archlens start          :: start in the background and open the browser
archlens status         :: exit code 1 when the server is down
archlens logs           :: last log lines (archlens logs -Follow to follow)
archlens stop
archlens restart
archlens autostart      :: start at logon (Task Scheduler)
archlens no-autostart
archlens C:\src\shop    :: anything else goes to the CLI
```

The pid and log files live in `%USERPROFILE%\.archlens\` (`server.pid`, `server.log`, `server.err.log`).

## CLI

```
archlens [dir...] [options]

  archlens                          start the viewer and pick a folder in the browser
  archlens ./my-service             analyse one service and open the map
  archlens ./svc-a ./svc-b          analyse several services as one system
  archlens --system ./platform      analyse every project below a parent folder as a system
  archlens github:owner/repo[@ref]  scan a GitHub repository (also https://github.com/owner/repo)
  archlens ./svc -o model.json      write the JSON model and exit
  archlens ./svc --html map.html    write a self-contained offline viewer and exit
  archlens ./svc --check            print the logic-check findings; exit code 1 if any error

Options:
  --system <parent>   treat every project below <parent> as one system
  --name <n>          system name
  -o, --out <file>    write the model as JSON
  --html <file>       write a self-contained offline HTML viewer
  --check [level]     print findings (error, warn or info; default warn), exit 1 on errors
  -p, --port <n>      server port (default 4173, next free port if busy)
  --no-open           do not open a browser
  -v, --version       print the version
  -h, --help          show this help
```

The offline viewer is a single HTML file with the viewer, the layout engine and the model inlined. It works from disk, without a server.

## What it understands

| Language | Frameworks and libraries |
|---|---|
| Java | Spring (MVC, WebFlux, Kafka, RabbitMQ, JMS, scheduling, Feign, RestTemplate, WebClient, JPA, JavaMail), Quarkus (RESTEasy, SmallRye Reactive Messaging, REST Client, Mailer, Scheduler), JAX-RS, JAX-WS, EJB (MDB, `@Schedule`), gRPC, Micronaut, Quartz |
| Kotlin | Spring, Ktor (routing and client) |
| C# | ASP.NET Core (controllers and minimal APIs), MassTransit, EF Core, hosted services and `BackgroundService`, typed `HttpClient`, health checks, Hangfire, MailKit |
| JavaScript / TypeScript | Express, Fastify, Koa, Hono, NestJS, Next.js routes, Prisma, TypeORM, Sequelize, Mongoose, Knex, pg, kafkajs, amqplib, BullMQ, node-cron, axios, fetch, nodemailer |
| Python | FastAPI, Flask, Django (urls, DRF routers, ORM), Celery (tasks and beat), SQLAlchemy, httpx, requests, smtplib, APScheduler |

Configuration is read from `application.yml` / `.properties` (with profiles), `appsettings*.json`, `.env`, `docker-compose*.yml`, `pom.xml`, `build.gradle(.kts)`, `package.json`, `*.csproj`, `requirements.txt` and `pyproject.toml`. `${placeholders}` are resolved, and database URLs, topics, queues, external base URLs, mail hosts and identity providers are extracted. Passwords in connection strings are masked.

### The model

One JSON document: `{ meta, services, groups, nodes, links, flows, warnings, findings }`.

- **Components** have a kind (controller, listener, scheduler, startup, health, service, processor, repository, client, sender), a tag such as «SCHEDULED TASK», a one-line summary and their methods with line numbers.
- **External nodes** are databases, topics and queues, external systems, mail servers and identity providers.
- **Links** have a type (`http`, `rpc`, `msg`, `sql`, `call`, `schedule`, `auth`, `mail`), an `async` flag and every call site.
- **Flows**: one per entry point (HTTP operation, consumer, scheduled task, startup hook), with ordered steps `{from, to, type, text}`.
- Components that no entry point reaches are marked **unused**.
- Components are grouped by module or package.
- Each method carries its **logic** tree, and components carry their **findings** (see below).
- Schedules are written in plain English: `*/5 * * * * MON-FRI` reads «every 5 seconds on weekdays». The raw expression stays in tooltips. Spring and Quartz (6 or 7 fields with `? L # W`), Unix cron, macros like `@daily`, ISO durations like `PT5M`, `every 10s`, fixed delay and fixed rate are supported.

### Systems

Open several services at once, or a parent folder, to see them as one system:

- Topics and queues with the same name merge into one **shared** node (orange border) that shows producers → consumers.
- HTTP clients are matched to the other services by name: the client name, the URL host, or a `XXX_URL` variable, with `-service` / `-api` stripped. If no name matches, ArchLens matches by endpoint path. The link goes straight to the target controller.
- Databases stay per service.
- Flows are stitched across services into **end-to-end flows**, with steps grouped by service.
- Topics that have producers but no consumer are reported as warnings.

![System landscape](docs/screenshots/30-system-landscape.png)

## GitHub repositories

**GitHub** in the top bar (or *Open folder › GitHub*) lets you sign in and scan repositories straight from GitHub, private ones included, without cloning them:

1. Sign in in one of three ways:
   - **Sign in with GitHub** (device flow): ArchLens shows a short code, you approve it on github.com. It needs the Client ID of a GitHub OAuth App, which you create once: [New OAuth App](https://github.com/settings/applications/new), any homepage and callback URL (for example `http://127.0.0.1:4173`), tick **Enable Device Flow**, and paste the Client ID into ArchLens. No client secret is needed. You can also set it with `ARCHLENS_GITHUB_CLIENT_ID`.
   - **Use your GitHub CLI login** if `gh` is installed and signed in (`gh auth login`).
   - **Paste a personal access token**: a classic token with the `repo` scope (add `read:org` for organisation repositories), or a fine-grained token with read-only *Contents* and *Metadata*.
2. Pick a repository (filter by name, description or language), choose a branch, and press **Scan repository**.

ArchLens downloads a snapshot of that commit through the GitHub API (no git needed) into `~/.archlens/repos/<owner>/<sha>/<repo>`, skipping `node_modules`, `.git`, build output and files over 4 MB, and reuses it until the branch moves. A repository with several projects opens as a system. Line numbers then open the file on github.com at the scanned commit. Scanned repositories appear under **Recent**.

Public repositories can be scanned by name (`owner/repo` or a github.com URL) without signing in. From the command line: `archlens github:owner/repo`, `archlens https://github.com/owner/repo/tree/dev --check`. The CLI uses the viewer's sign-in, else `GITHUB_TOKEN` / `GH_TOKEN`, else the GitHub CLI login.

The token is stored only in `~/.archlens/github.json` (readable by your user only), is never sent to the browser, and **Sign out** deletes it. The server only answers requests addressed to `127.0.0.1` / `localhost` from its own pages.

![Picking a repository](docs/screenshots/52-github-repos.png)

## Logic checks

ArchLens also reads the logic inside each method of every component: `if` / `else if` / `else`, loops (including `forEach` / `map` lambdas and Python comprehensions), `try` / `catch` / `finally`, `switch` / `when` / `match`, `return` and `throw`, and the side effect of each line (database read or write, HTTP or gRPC call, published message, mail), following calls into helpers and repositories.

On that tree it looks for likely bugs:

| Rule | Severity | What it means |
|---|---|---|
| Message sent before the data is saved | error | A message or mail goes out before the database write in the same method. |
| Message sent before the transaction commits | warning | Publishing inside `@Transactional` / `transaction.atomic` / `BeginTransaction` with no after-commit hook or outbox. |
| Remote call inside a database transaction | warning | An HTTP or gRPC call while the transaction is open. |
| Database write inside a loop | warning / note | One round trip per item and partial saves on failure (a note only when the method runs in a transaction). Queries, remote calls and publishes in loops are notes. |
| HTTP call without a timeout | warning / note | Python `requests` without `timeout=` (warning); clients with no timeout, retry or circuit breaker in their file or the config (note). |
| Exception swallowed | warning / note | An empty `catch (Exception)` / `except:` (warning); an empty catch of a narrow type, or one that only logs (note). |
| Unreachable code | warning | Statements after a `return` / `throw` on every path. |
| Duplicate case | warning | The same label twice in a `switch`. |
| `@Transactional` ignored on self-call | warning | Spring proxies do not apply to `this.method()` calls. |
| Money truncated instead of rounded | warning | `int(amount * 100)`, `Math.floor(x * 100)`, `(long)(x * 100)`: 19.99 becomes 1998 cents. |
| Day count leaves out the last day | warning / note | `(end - start).days`, `ChronoUnit.DAYS.between`, `differenceInDays` used as a count of billable days, with no `+ 1`: a same-day range counts 0. Names with "night" are left alone. |
| Check-then-write race on a balance | warning | A row is read with `SELECT`, checked, and the read value is written back with `UPDATE … SET col = ?`. Concurrent requests both pass the check (CWE-362). Skipped with `FOR UPDATE` / `select_for_update`. |
| Total wraps around above 2,147,483,647 | warning | JavaScript `x \| 0`, `x >> 0`, `~~x`, or a helper such as `toInt = n => n \| 0`, applied to a price × quantity (CWE-190). |
| Date and time read without a time zone | warning / note | `new Date(\`${d}T23:59:59\`)` without `Z` or an offset is read in the server's zone; a warning when the project stores a time zone per record. |
| Discount codes can be repeated and stacked | warning | A loop over codes from the request takes a discount off a total each time, and the list is not de-duplicated (CWE-837). |
| Boxed values compared with `==` | error | Java `Long`/`Integer`/`String`/`BigDecimal` compared with `==` or `!=` (types read from parameters, locals and record components). |
| Source and target can be the same | warning | Two records loaded the same way from different arguments, one decreased and one increased, with no check that the arguments differ. Found from the code's shape, whatever the names. |
| Guard checks the raw quantity | warning | `onHand < qty` before reserving or taking more, when a derived `available = onHand - reserved` exists (Java/Kotlin methods, JS getters, Python properties). |
| Value used in the wrong unit | warning | A count of cases, packs, boxes, cartons, pallets… added to a stock or quantity without the project's pack size (`unitsPerCase`, `carton_size`, `unitsInBox`, …). |
| Field written without the check used elsewhere | warning | One method refuses `onHand < reserved`, another sets `onHand` with no check. |

A small built-in **condition solver** (SMT style, no dependencies) checks every branch condition against the checks that come before it on the same path, including early `return` / `throw` guards. It handles booleans, comparisons with constants, `null` checks and linear comparisons of numbers (difference logic over the reals), and it forgets what it knew about a variable once the code assigns it, and what it knew about a call's result (`if await is_cancelled(job)`) once the code awaits or makes a call that may change the answer. It reports:

- **Condition can never be true** (error): for example `elif nights > 14` after `if nights > 7`.
- **Else branch can never run** and **check is always true**.
- **Value can go negative**: a stock, balance, quantity or similar field reduced by an amount without a guard that keeps it at or above zero.
- **Input has no lower bound**: a quantity or amount read from the request is checked from above (`qty > stock`) or used in a price, but a negative value still passes every check (CWE-840). Module constants (`MAX_TOPUP = 50000`) and Python chained comparisons (`MIN <= x <= MAX`) are understood.
- **State check lets a finished record through**: `UPDATE … SET status = 'checked_in'` after checks that only rule out some states; the solver finds a final state (refunded, cancelled, …) known elsewhere in the project that still gets through (CWE-841).

The solver follows calls into helpers in other files: a value from `parsePositiveInt(req.body.qty)` counts as positive when every return of that helper is proved positive or empty.

Seed, demo, fixture and migration code is not checked for loops or negative values.

Anything the solver does not understand becomes an unknown fact, so it only says “never” when that follows from what it parsed. The rules are static heuristics, though: they can flag code that is fine in context, and they do not prove the whole program correct.

In the viewer, red and amber badges on the map count errors and warnings (`B` hides them), the **Findings** tab lists every finding grouped by severity and rule, and the details panel shows the findings of a component and a **▸ logic** tree for each method, with the lines that have findings highlighted. `archlens ./svc --check` prints the same findings for CI.

The fixtures contain one example of each rule.

**PDF report.** *Export → PDF report*, or *Download PDF report* in the details panel, saves a report you can hand to someone: a summary with counts per severity and rule, a linked list of every finding, then one section per rule that explains why it matters and how to fix it (with its CWE reference), followed by each finding with its location, message and the code around it. The PDF has bookmarks and clickable links. From the command line: `archlens ./svc --pdf report.pdf` (add `--check warn` to leave out notes).

![Logic tree with a dead branch](docs/screenshots/43-solver-dead-branch.png)

## The viewer

- **Levels**:
  - **1 Landscape**: services as boxes, plus the shared topics. Double-click a service to expand it, and press Esc to go back.
  - **2 Components**
  - **3 Details**: adds module groups and summaries.
- **Toggles**: internal calls (C), unused components (D), edge labels (L).
- **Sidebar**:
  - Flows, Components and External tabs.
  - Groups fold by service, flow type or package, with Collapse all and Expand all. The selected item stays visible inside a folded group.
  - Search expands all groups.
- **Canvas**:
  - Wheel to zoom, drag to pan, plus a minimap and fit.
  - Click a box or an arrow: related items light up and the rest fades.
  - Each link type has its own colour, dash pattern and animation:

    | Type | Animation |
    |---|---|
    | HTTP | request and response |
    | RPC | fast ping |
    | Message | envelopes |
    | Database | query and rows |
    | Call | dot |
    | Schedule | ticks |
    | Auth | token |
    | Mail | letter with delivery rings |

- **Legend**: a vertical panel or a bottom bar, collapsible. Both choices are remembered.
- **Details panel**:
  - Description, role, methods with clickable line numbers, incoming and outgoing links, related flows and a source link.
  - The title and the ◎ button centre the map on the selection.
- **Finding features**: the top bar groups the map options under *View* (levels) and *Show* (calls, unused, labels, bug badges), and has a findings button that opens the Findings list, plus Export, GitHub and Open folder. A *Play a flow* button sits at the top of the map, and the details panel starts with a *Getting started* card (dismiss it with ×, bring it back from Help). On narrow windows the labels shrink to icons and the legend starts collapsed.
- **Flow player**:
  - Play, pause, previous, next and stop, with «Step k / N».
  - The current step is bright and glows. Earlier steps stay as a dimmed trail, and the camera follows each step.
  - At the end the view zooms out to the whole flow.
- **Open in IDE**: line numbers open the file in a running IntelliJ IDEA, inside the open project that contains it. Otherwise VS Code opens it (`code -g`), otherwise the default app.
- **Full screen** (Z): hides the chrome. The details panel floats half-transparent.
- **Help** (?): a normal dialog, or a nearly transparent click-through overlay.
- **Export**: a PDF report of the findings, a self-contained HTML viewer, an SVG of the current view, or the JSON model.
- **Progress**: while a folder is analysed, a progress bar shows the current step, the file being read, the elapsed time and a Cancel button (Esc also cancels). If nothing moves for 15 seconds it says which file it is stuck on. On a Mac, projects in iCloud Drive (Documents, Desktop) can be slow when their files are only in the cloud. Whole drives and the home folder are refused, and very large folders stop after 40,000 folders or 25,000 source files with a warning.

![Flow player](docs/screenshots/16-express-flow-step1.png)

### Hotkeys

| Key | Action |
|---|---|
| `1` `2` `3` | Landscape / Components / Details |
| `/` | Search |
| `[` `]` | Previous / next flow |
| Space | Play / pause |
| `←` `→` | Previous / next step |
| `F` | Fit |
| `Z` | Full screen |
| `+` `-` | Zoom |
| `L` `C` `D` | Labels / internal calls / unused |
| `B` | Bug badges from the logic checks |
| `O` | Open folder |
| `R` | Re-analyse |
| `?` | Help |
| Esc | Close help › exit full screen › stop playing › clear selection › back to the landscape |

## Embedding

Another web app can show the viewer in an iframe and feed it a model: serve
`public/` (with `vendor/elk.bundled.js`) and load `index.html?embed=1` from the
same origin. The viewer then runs without a server and talks to its parent with
`postMessage`; messages from any other window or origin are ignored.

Load it with `sandbox="allow-scripts allow-downloads"` (no `allow-same-origin`)
so the viewer cannot read the host's cookies or storage. Its origin is then
opaque, so it accepts messages from its parent window only, and the host must
check `event.source === iframe.contentWindow` instead of the origin. Serve it
with `frame-ancestors 'self'` so no other site can frame it.

| Direction | Message |
|---|---|
| viewer → host | `{type: 'archlens:ready'}` once it can take a model |
| host → viewer | `{type: 'archlens:model', model}` to show a model (send again to refresh it) |
| host → viewer | `{type: 'archlens:select', node}` to select and centre a node (`svc:<id>` for a service) |
| viewer → host | `{type: 'archlens:open', service, file, line}` when a line number is clicked |
| viewer → host | `{type: 'archlens:selected', node}` when the selection changes (`null` when cleared) |
| viewer → host | `{type: 'archlens:fullscreen', on}` when the full-screen button (or `Z`) is pressed; the host takes the frame to real full screen, and the panels stay visible |
| host → viewer | `{type: 'archlens:fullscreen', on}` when the host leaves (or enters) full screen, so the button stays in step |

The node findings are rebuilt from the flat `model.findings`, so a host can add
or drop findings by editing that one list. A finding with `kind: 'security'`
(and optionally `category`, `source`) is drawn as a separate purple 🛡 badge,
and the Findings tab splits into **Security** and **Logic**. `method` and
`line` are optional for those.

## HTTP API

The server listens on `127.0.0.1` only, rejects cross-origin requests and requests for other host names (DNS rebinding).

| Route | Purpose |
|---|---|
| `GET /api/health` | name, version, pid |
| `GET /api/fs/list?path=` | sub-folders of `path` (drives when empty), marking project folders |
| `GET /api/pick` | native folder dialog (PowerShell, osascript, zenity or kdialog) |
| `GET /api/analyze?path=[&force=1][&job=id]` | model of one service (`job` lets the viewer poll progress) |
| `GET /api/progress?job=`, `GET /api/cancel?job=` | progress of a running analysis, cancel it |
| `GET /api/system?path=&path=&name=[&force=1][&job=id]` | model of several services, or of every project below one parent |
| `GET /api/discover?path=` | projects below a folder |
| `GET /api/open?root=&file=&line=` | open a file in the IDE |
| `GET /api/recent`, `DELETE /api/recent?key=` | recent projects and systems |
| `GET/POST /api/settings` | `{ home, githubClientId }`: the picker's Home folder (★), the OAuth App for GitHub sign-in |
| `GET/POST /api/systems`, `DELETE /api/systems?name=` | saved systems |
| `POST /api/export/html` | offline viewer for a posted model |
| `GET /api/github/status` | GitHub sign-in state (never the token) |
| `POST /api/github/device/start`, `POST /api/github/device/poll?id=` | device-flow sign-in |
| `POST /api/github/gh-cli`, `POST /api/github/token`, `POST /api/github/logout` | sign in with the GitHub CLI login or a token, sign out |
| `GET /api/github/repos[?force=1]`, `GET /api/github/branches?repo=`, `GET /api/github/resolve?q=` | your repositories, branches, a repository by name or URL |
| `GET /api/github/analyze?repo=[&ref=][&force=1][&job=id]` | download a snapshot of the repository and return its model |

State is kept in `~/.archlens/` (`settings.json`, `recent.json`, `systems.json`, `github.json`, and repository snapshots in `repos/`). Set `ARCHLENS_HOME` to use another folder and `ARCHLENS_PORT` to change the default port.

## Development

```bash
npm test                    # analyzer, CLI, export, IDE and HTTP API tests over fixtures/
npm run screenshots         # headless Chromium run of the viewer (needs Playwright); fails on any page error
```

The fixtures in `fixtures/` cover each stack:

- `express`, `nest`, `fastapi`
- `aspnet`
- `kotlin` (Spring), `ktor`
- `multi-service`: three Spring services sharing Kafka topics, with an HTTP call between them

Layout:

```
bin/archlens.js        CLI entry
src/cli.js             argument parsing, file export, server start
src/server.js          static viewer + JSON API (analysis runs in a worker thread)
src/analyzer/          walk, config, per-language parsers, rules, effects, model, system merge, schedules
src/ide.js             IntelliJ / VS Code / default-app opener
src/export.js          self-contained offline viewer
public/                viewer (vanilla JS + SVG + CSS, laid out by ELK)
archlens.ps1/.cmd      Windows background helper
```
