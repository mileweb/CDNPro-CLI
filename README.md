# CDNPro CLI

A TypeScript-based command-line interface and programmable library for the [CDN Pro API](https://docs.cdnetworks.com) by CDNetworks.

## Features

- Broad coverage of the CDN Pro REST API: properties, certificates, deployments, edge hostnames, cache operations, reports, and more
- Profile-based credential management (multiple environments/accounts)
- Auto-detects output format for API commands: human-readable tables in interactive terminals for `list` commands, JSON when piped
- `--wait` flag on async operations (deploys, validations, purges, prefetches) polls until completion
- OpenAPI schema introspection via `cdnpro schema` — useful for AI agents and tooling
- Shell completion for bash, zsh, fish, and PowerShell
- Self-update via `cdnpro update` — detects global vs. local install and uses the right package manager
- Importable TypeScript/Node.js library for programmatic use

## Installation

**Prerequisites:** Node.js 18+

```bash
npm install -g cdnpro-cli
```

Verify:

```bash
cdnpro --version
```

### Install from source

```bash
git clone https://github.com/mileweb/CDNPro-CLI.git
cd CDNPro-CLI
npm install
npm run build   # downloads openapi.json on first run, so network access is required
npm install -g .
```

## Authentication

CDNPro CLI resolves credentials in this order:

1. CLI flags: `--host`, `--user`, `--secret-key` (all three together; supplying only some is an error)
2. Named profile: `--profile <name>`, or `CDNPRO_PROFILE` when it is set
3. Environment variables: `CDNPRO_HOST`, `CDNPRO_USER`, `CDNPRO_SECRETKEY` (all three together)
4. The saved profile marked `(default)` in `cdnpro auth list`

A named profile is a more specific request than ambient credentials, so selecting one while all
three `CDNPRO_*` credential variables are set prints a warning and uses the profile.

### Saving a profile

```bash
cdnpro auth login
# Prompts for host, username, and secret key.
# Saves a profile named "default" and marks it as the default profile.

cdnpro auth login --profile staging
# Saves or overwrites the profile named "staging".
# The first profile you save is marked (default). Later profiles are not, except
# that saving the profile literally named "default" makes it the default.
# Otherwise the existing default stays until you switch it.
```

Running login again for an existing name updates that profile. When the host or username would
change, login asks `Overwrite? [y/N]` before saving; declining, or closing stdin, leaves the stored
profile untouched and exits 9. Values supplied by flags or `CDNPRO_*` variables are applied without
prompting — a warning on stderr shows the old and new identity — and `--force` skips the question.

`auth login` also runs without prompts:

```bash
cdnpro auth login --profile ci --host qa1.example.com --user ci-bot --secret-key "$CDNPRO_SECRET"
# --host, --user, and --secret-key must be given together; a partial set exits 9.

CDNPRO_HOST=qa1.example.com CDNPRO_USER=ci-bot CDNPRO_SECRETKEY=... cdnpro auth login --profile ci
# With no flags, all three CDNPRO_* variables are used instead of prompting.
```

A pasted host may include `https://` and a trailing slash; both are stripped before saving, and a
value that is not a bare hostname (it contains a path, query, or space) is rejected with exit 9.
Prompts for an existing profile show the stored host and username as defaults.

`--secret-key` exposes the secret in your shell history and in the process list (`ps`). For
automation, prefer the `CDNPRO_SECRETKEY` variable or a value injected from your OS keychain.

### Managing profiles

`cdnpro auth list` prints every saved profile. `(default)` marks the default profile. Switching the default keeps the other profiles saved:

```bash
cdnpro auth list                   # Show saved profiles; "(default)" marks the default profile
cdnpro auth switch staging         # Mark "staging" as the default; other profiles stay
cdnpro auth status                 # Test the default profile
cdnpro auth status --profile qa1   # Test qa1 without changing the default
cdnpro whoami                      # Alias of `auth status`
cdnpro auth logout                 # Remove the profile marked (default)
cdnpro auth logout --profile staging
```

`cdnpro auth logout` with no `--profile` removes the profile marked `(default)`, not a profile whose name is `default`. If other profiles remain, one of them is marked `(default)`. `cdnpro auth logout --profile staging` removes only `staging`. The default marker changes only when `staging` was the default profile.

### When `--profile` is omitted

`--profile <name>` selects a saved profile for that one command. It does not change which profile is marked `(default)`.

When `--profile` is omitted, the command chooses a profile in this order:

1. `CDNPRO_PROFILE`, when that environment variable names a saved profile
2. The profile marked `(default)` in `cdnpro auth list`

`CDNPRO_PROFILE` overrides the `(default)` marker for that command. It does not change the marker.

`CDNPRO_HOST`, `CDNPRO_USER` and `CDNPRO_SECRETKEY` are used only when no profile was selected with
`--profile` or `CDNPRO_PROFILE`. When all three are set and a profile is selected, the profile wins
and a warning is printed.

- Passing only some of `--host`, `--user`, `--secret-key` exits with code 9 rather than silently using a saved profile (which would send that profile's user to the host you named).
- If no profile is selected and only some of the `CDNPRO_*` credential variables are set, they are ignored with a warning and the saved profile is used.
- An explicit `--profile <name>` takes precedence over complete `CDNPRO_*` credentials, since it is the more specific request.

Credentials are stored securely:
- **Secret key** — stored in the OS keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service). If the keychain is unavailable (headless server, CI), a one-time warning is shown and the secret falls back to the config file.
- **Host and username** — stored in the config file (when the secret falls back to this file on Linux/macOS, the file is restricted to mode 0600):
  - Linux: `~/.config/cdnpro-nodejs/config.json`
  - macOS: `~/Library/Preferences/cdnpro-nodejs/config.json`
  - Windows: `%APPDATA%\cdnpro-nodejs\Config\config.json`

## Global Options

These options are available on every command:

| Option | Description |
|---|---|
| `-p, --profile <name>` | Credential profile to use |
| `--host <host>` | Override API host |
| `--user <user>` | Override API username |
| `--secret-key <key>` | Override API secret key |
| `-o, --output <format>` | Output format: `table`, `json`, or `jsonl` (anything else exits 4) |
| `--no-color` | Disable colored output |
| `-v, --verbose` | Increase verbosity (`-vv` prints redacted HTTP diagnostics to stderr) |
| `--on-behalf-of <id>` | Reseller: act on behalf of a customer |

Enumerated option values (e.g. `--target`, `--status`, `--action`) and date-time options (e.g.
`--from`, `--to`, `--start-time`) are validated against the OpenAPI spec before the request is
sent. Date-times must be RFC 3339 with a timezone. An invalid value exits with code 4 and lists the
accepted values or expected format.

Each HTTP request times out after 60 seconds. Set `CDNPRO_REQUEST_TIMEOUT_MS` to a positive number
of milliseconds to change that. A timeout exits with code 8 and the message reports the configured
limit alongside the time actually elapsed.

## Output Formats

| Format | When used | Description |
|---|---|---|
| `table` | API `list` commands in interactive TTY (default) | Human-readable ASCII table |
| `json` | Piped/non-TTY (default), and API commands that are not lists | Single JSON envelope (lists add `meta`) |
| `jsonl` | Explicit `--output jsonl` | One JSON object per line (streaming) |

Machine output uses one top-level shape: `{"data": ...}` on success and `{"error": ...}` on
failure. List/create/update/delete results all live under `data`; for writes it is
`{"data": {"success": true, ...identifiers}}`, e.g. `.data.propertyId`. Writes print that envelope
to stdout for `--output json`/`jsonl` and whenever stdout is not a terminal; with `--output table`
— or a TTY and no explicit `--output` — they print a human message to stderr and leave stdout
empty.

JSON output is indented when stdout is an interactive terminal and compact (single-line) when
stdout is piped, redirected or captured by an agent. `jsonl` is always compact, one object per
line. Large documents such as `cdnpro schema` output shrink by roughly a quarter when piped.

List responses also include a `meta` object, for example
`{"data": [...], "meta": {"total": 42, "limit": 10, "offset": 0}}`. `lastModified` is present when
the API returns that header, and `admin apicall list` reports `hasMore`.

`cdnpro auth`, `cdnpro update` (the install path), and `cdnpro completion` are not API commands:
they print human text or a script and ignore `--output`. The exception is `cdnpro update --check`:
it reports its result as JSON when `-o json`/`-o jsonl` is given or when stdout is not a terminal
(like every other command), and as human text on a terminal or with `-o table`.

### Pagination and `--all`

Paginated list commands accept `--limit <n>` and `--offset <n>`. The reference-data lists
(`isp`, `client-region`, `shield`, `log-aggregation-point`, `staging-server`, `public-ip`,
`origin-fast-route-ip`) return one complete result and take neither flag nor `--all`.
`--all` walks every page and emits JSONL:

- `--limit` sets the page size (default 100 with `--all`, 10 otherwise; `admin apicall list`
  defaults to 100 in both modes). It is validated against the API's declared maximum and
  rejected with exit code 4 if it exceeds it.
- `--offset` is the starting offset (default 0).
- `--max-pages <n>` bounds the number of requests (default 10, maximum 50; exit code 4 outside
  that range). It requires `--all`.
- Pages advance by the number of items actually returned. A short page does not end pagination;
  an empty page does.
- `--all` always emits JSONL; combining it with `--output table` or `--output json` is an error
  (exit code 4).
- If `--max-pages` is reached while more data may exist, a warning is written to stderr and the
  process exits with code **11 (INCOMPLETE)** after streaming the pages it fetched. Increase
  `--max-pages` or narrow the filters to get a complete result.
- `admin apicall list` uses cursor pagination (`before`): it starts from `--before` when supplied
  and continues from the last item's `apiRequestId`. A missing or non-advancing cursor is an
  error (exit code 1).
- `deploy list` and `validation list` return tasks newest first by submission time and take
  either `--offset` or `--before <taskId>` (the ID of the last task of the previous page), never
  both. `--all` pages with `before` from the last task's `id`, so tasks submitted while it runs
  do not shift pages; it starts from `--before` when supplied and rejects `--offset`. The JSON
  `meta` carries `hasMore`, and `total` (`count`) stays the same on every page.
- `deploy list`, `validation list`, `purge list` and `prefetch list` default `--from` to 7 days
  before `--to` or now, whichever is earlier. Pass `--from` to look further back.

### Exit Codes

Errors exit with a code identifying the failure class. With `json`/`jsonl` output the error is also
written to stdout as `{"error": {"code": ..., "message": ...}}`; with table/TTY output it goes to
stderr. Argument-parsing errors (unknown option, missing required argument, unknown command) and
`cdnpro schema` errors use the same envelope when stdout is not a terminal — for example
`{"error":{"code":"VALIDATION","message":"missing required argument 'id'"}}` — so a script never
has to parse plain text out of stderr. In a terminal they print as `Error [CODE]: message`.

Request-body validation failures list `validationErrors` (field paths, messages, and
keyword-specific details) plus a `hint`. Pass `--verbose` (`-v`) to include the full request
`schema` in the JSON error envelope for offline debugging.

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | General error, task failure, aborted confirmation, or unknown command |
| 2 | Authentication error (HTTP 401) |
| 3 | Not found (HTTP 404) |
| 4 | Validation error (bad flag value, unknown option, missing argument, or request body) |
| 5 | Forbidden (HTTP 403) |
| 6 | Rate limited (HTTP 429) |
| 7 | Server error (HTTP 5xx) |
| 8 | Timeout (including the `--wait` deadline) |
| 9 | Configuration error (missing/partial credentials, unknown profile) |
| 10 | Precondition failed (HTTP 412, e.g. `--if-unmodified-since`) |
| 11 | Incomplete (`--all` stopped at `--max-pages`) |
| 12 | Conflict (HTTP 409, e.g. a resource is busy or locked by another operation) |

## Commands

**Behaviour shared by many commands**

- **`--confirm` on `delete`.** Every `delete` command asks `[y/N]` in an interactive terminal; `--confirm`
  skips the prompt. When stdout is not a terminal (scripts, agents, piped output) there is nobody to ask,
  so the command refuses with exit code 1 unless `--confirm` is passed. Answering no, or closing stdin
  before answering, exits with code 1 and deletes nothing.
- **`--if-unmodified-since <date>` on updates.** `update` (and `edge-hostname replace`) for properties,
  property versions, edge hostnames, secrets, webhooks, log configs, log aggregation points, service
  quotas, and API permissions sends `If-Unmodified-Since`, so the change fails with exit code 10
  (precondition failed) if the resource changed since you read it. Accepts an HTTP-date (the API's
  `Last-Modified`) or an RFC 3339 date-time.
- **`--file` is exclusive.** `--file` supplies the whole request body. Combining it with flags that
  build body content (for example `purge create --file p.json --url ...`) is an error (exit code 4)
  instead of silently ignoring one of them. Flags that map to query parameters or headers still apply.
  A leading UTF-8 BOM (as written by Notepad and PowerShell 5.1 `Set-Content -Encoding UTF8`) is
  ignored before the JSON is parsed.
- **`--example` on create/update commands.** Most create/update commands accept `--example` to print
  a schema-based request body and exit, including secrets, webhooks, log configs, log aggregation
  points, annotations, API permissions, and admin resources.
- **Terminal output is sanitized.** In table output, control characters in API-supplied text are shown
  as `\xNN` escapes so they cannot manipulate your terminal. JSON/JSONL output is unaffected.

### Properties

```bash
cdnpro property list [--search <keyword>] [--target <all|staging|production>]
                     [--has-config <value>] [--sort-by <field>]
                     [--sort-order <asc|desc>] [--limit <n>] [--offset <n>]
                     [--report-range <scope>] [--all]
cdnpro property get <id>
cdnpro property create --file <path>   # --example prints an example body
cdnpro property update <id> --file <path>
cdnpro property delete <id>
```

#### Property versions

```bash
cdnpro property-version list <propertyId> [--search <term>] [--sort-by <field>]
                                  [--sort-order <asc|desc>] [--limit <n>]
                                  [--offset <n>] [--all]
cdnpro property-version get <propertyId> <version>
cdnpro property-version create <propertyId> --file <path>
cdnpro property-version update <propertyId> <version> --file <path>
cdnpro property-version delete <propertyId> <version>
```

### Certificates

```bash
cdnpro cert list [--search <keyword>] [--target <all|staging|production>]
                 [--ca-only] [--auto-renew <LE|Off>] [--sort-by <field>]
                 [--sort-order <asc|desc>] [--limit <n>] [--offset <n>]
                 [--report-range <scope>] [--all]
cdnpro cert get <id>
cdnpro cert create --name <name> [--file <path>] [--example]
                   # Upload mode:
                   --cert <file> --key <file> [--ca <file>] [--comments <text>]
                   # Self-signed mode:
                   --self-signed <RSA2048|ECC256> --common-name <cn>
                     --san <hostname>... [--country <CC>] [--state <state>]
                     [--city <city>] [--company <org>] [--department <ou>]
                     [--email <email>] [--comments <text>]
                   # CA-only mode:
                   --ca-only --ca <file> [--comments <text>]
cdnpro cert update <id> [--name <name>] [--file <path>] [--example]
                        # --name alone renames the certificate (no new version)
                        # Upload mode, self-signed mode, CA-only mode:
                        # same flags as `cert create`
cdnpro cert delete <id>
cdnpro cert download-csr <id> [--dcv <provider>] [--out <file>]   # prints to stdout without --out
```

`cert create` and `cert update` support three mutually exclusive creation modes plus `--file`:

`cert create` requires `--name` for every flag-built mode (upload, self-signed, CA-only). When
`--file` supplies the full body, the name comes from the file and the flag is not required.

| Mode | Trigger flags | Description |
|---|---|---|
| **Upload** | `--cert <file>` + `--key <file>` | Upload a PEM certificate and private key. The private key is encrypted client-side (AES-128-CBC with HMAC-SHA256 key derivation) before transmission. Use `--ca <file>` to include the CA chain. |
| **Self-signed** | `--self-signed <RSA2048\|ECC256>` | Have the server generate the certificate and private key. Requires `--common-name` and at least one `--san` (repeatable) for Subject Alternative Names; the API rejects an empty SAN list. Optional subject fields: `--country`, `--state`, `--city`, `--company`, `--department`, `--email`. |
| **CA-only** | `--ca-only --ca <file>` | Register a CA certificate without a leaf certificate or private key. |
| **File** | `--file <path>` | Provide the full JSON request body. Use `--example` to print a schema-based example body and exit. If `newVersion.privateKey` is a plaintext PEM key, it is encrypted before upload the same way as upload mode. |

Private keys are never sent in the clear. Upload mode and a plaintext PEM key in a `--file` body are
encrypted with AES-128-CBC using a key derived from your API secret key and the request's `Date`
header, and the CLI sends that same date so the server can decrypt it. A `--file` value that is not
PEM — `RSA2048`/`ECC256` for a self-signed body, or a key that is already encrypted — is passed
through unchanged. The key must be the one that matches the certificate.

**Upload mode flags** (`cert create` / `cert update`):

| Flag | Description |
|---|---|
| `--cert <file>` | Path to PEM certificate file (required) |
| `--key <file>` | Path to PEM private key file (required) |
| `--ca <file>` | Path to PEM CA chain file |
| `--comments <text>` | Version comments |

**Self-signed mode flags** (`cert create` / `cert update`):

| Flag | Description |
|---|---|
| `--self-signed <alg>` | Algorithm: `RSA2048` or `ECC256` (required) |
| `--common-name <cn>` | Common Name for the certificate (required) |
| `--san <hostname>` | Subject Alternative Name (repeatable; at least one required) |
| `--country <CC>` | 2-letter ISO-3166 country code |
| `--state <state>` | State or province |
| `--city <city>` | Locality / city |
| `--company <org>` | Organization name |
| `--department <ou>` | Organizational unit |
| `--email <email>` | Email address |
| `--comments <text>` | Version comments |

Both commands also accept `--name <name>` (required for `cert create` unless `--file` is used, optional for `cert update`) to set the certificate record's name.

#### Certificate versions

```bash
cdnpro cert-version get <certId> <version>
cdnpro cert-version delete <certId> <version>
```

### Deployments

```bash
cdnpro deploy list [--from <date>] [--to <date>] [--target <staging|production>]
                   [--status <waiting|inprogress|failed|succeeded>]
                   [--property <id>] [--cert <id>] [--search <keyword>]
                   [--task-ids <id,...>] [--limit <n>]
                   [--offset <n> | --before <taskId>]
                   [--report-range <scope>] [--all]
cdnpro deploy get <id>
cdnpro deploy create (--target <staging|production>
                       (--deploy-property <id@version> | --remove-property <id> |
                        --deploy-cert <id@version> | --remove-cert <id>)...
                       | --file <path>)
                      [--name <name>] [--webhook <id>]
                      [--skip-certificate-check] [--skip-client-ca-certificate-check]
                      [--skip-origin-auth-certificate-check] [--skip-usage-check]
                      [--example]
                      [--wait] [--timeout <seconds>] [--poll-interval <seconds>]
```

`deploy create` requires either `--target` plus at least one action flag (`--deploy-property`, `--remove-property`, `--deploy-cert`, or `--remove-cert`), or `--file` to pass the full JSON body. With `--file`, the body must contain `target` and `actions`.

#### Deploy create flags

**Action flags** (at least one required, all repeatable):

| Flag | Description |
|---|---|
| `--deploy-property <id@version>` | Deploy a property at the specified version |
| `--remove-property <id>` | Remove a property from the target environment |
| `--deploy-cert <id@version>` | Deploy a certificate at the specified version |
| `--remove-cert <id>` | Remove a certificate from the target environment |

**Metadata flags** (optional):

| Flag | Description |
|---|---|
| `--name <name>` | Friendly name for the deployment task |
| `--webhook <id>` | Webhook ID to call on task completion |

**Safety-check bypass flags** (optional):

| Flag | Description |
|---|---|
| `--skip-certificate-check` | Skip certificate validity and SAN checks |
| `--skip-client-ca-certificate-check` | Skip client CA certificate expiry check |
| `--skip-origin-auth-certificate-check` | Skip origin auth certificate expiry check |
| `--skip-usage-check` | Skip active-hostname safety check |

**File / example flags** (alternative to individual flags):

| Flag | Description |
|---|---|
| `--file <path>` | JSON body file (`-` for stdin) |
| `--example` | Print example body and exit |

**Polling flags** (optional):

| Flag | Description |
|---|---|
| `--wait` | Poll until the deployment succeeds or fails |
| `--timeout <seconds>` | Max wait time (default: 600) |
| `--poll-interval <seconds>` | Poll frequency in seconds (default: 30) |

The `--wait` flag shows a spinner in a TTY and NDJSON progress lines on stderr when piped; stdout is reserved for the final result, so `-o json` always emits exactly one JSON document. In machine output the create envelope is written to stdout only after the wait succeeds; on a timeout or task failure stdout carries just the error envelope (the created task ID is in the message; timeouts and fatal polling failures also carry it in `error.details.taskId`). `--timeout` and `--poll-interval` must be positive integers and are validated before the request is sent. Polling carries `--on-behalf-of`, makes a final poll at the deadline, and tolerates a few transient errors (429, 5xx, dropped connections) while the task keeps running. If the server returns no resource ID for a created resource, the command exits 1 instead of printing an empty ID.

### Validation

```bash
cdnpro validation list [--from <date>] [--to <date>] [--property <id>]
                      [--property-version <version>]
                      [--status <waiting|"in progress"|failed|succeeded>]
                      [--search <keyword>] [--limit <n>]
                      [--offset <n> | --before <taskId>]
                      [--report-range <scope>] [--all]
cdnpro validation get <id>
cdnpro validation create --property-id <id> --property-version <version>
                         [--name <name>] [--webhook <id>]
                         [--file <path>] [--example]
                         [--wait] [--timeout <seconds>] [--poll-interval <seconds>]
```

`validation create` requires `--property-id` and `--property-version`, or `--file` to pass the full JSON body.

`deploy list` and `validation list` still accept `--sort-by` and `--sort-order`, but the server ignores them: tasks are always newest first by submission time. Both lists default `--from` to 7 days before `--to` or now, whichever is earlier (see [Pagination and `--all`](#pagination-and---all)).

### Cache Operations

#### Purge

```bash
cdnpro purge list [--from <date>] [--to <date>] [--target <staging|production>]
                  [--action <invalidate|delete>] [--search <keyword>]
                  [--max-success-rate <rate>] [--sort-by <field>]
                  [--sort-order <asc|desc>] [--limit <n>] [--offset <n>]
                  [--report-range <scope>] [--all]
cdnpro purge get <id>
cdnpro purge summary --from <date> --to <date> [--target <staging|production>]
cdnpro purge tokens
cdnpro purge create --target <staging|production> [--url <url>] [--dir <dir>] [--regex <pattern>] [--header <name:value>] [--action <invalidate|delete>] [--name <text>] [--webhook <id>] [--file <path>] [--example] [--wait] [--timeout <seconds>] [--poll-interval <seconds>]
```

`purge create` requires at least one of `--url`, `--dir`, `--regex`, or `--file`; `--target` is required unless `--file` is used (the body file must contain it). `--header` (repeatable, `name:value`) selects which cached variant of the `--url` files to purge and requires at least one `--url`. `--action` defaults to `invalidate`; `--dir` accepts at most 20 entries and `--regex` at most 2.

Purge URLs must start with `http://` or `https://` (regex patterns may also use `any://` to match
either scheme) and are checked client-side before the request is sent (exit code 4). Percent-encode
any space or non-ASCII character, and encode a literal `%` as `%25` — a `%` not followed by two hex
digits, a space, or a non-ASCII byte is rejected. `--url` (file) entries may not contain `*`;
wildcards belong in `--dir`. URLs are limited to 2048 characters. When the server rejects a URL
anyway, the CLI prints a hint pointing at `%25` and `%20`.

#### Prefetch

```bash
cdnpro prefetch list [--from <date>] [--to <date>] [--search <keyword>]
                     [--sort-by <field>] [--sort-order <asc|desc>]
                     [--limit <n>] [--offset <n>] [--report-range <scope>]
                     [--all]
cdnpro prefetch get <id>
cdnpro prefetch tokens
cdnpro prefetch create [--url <url>] [--name <name>] [--region <region>] [--start-time <datetime>] [--webhook <id>] [--file <path>] [--example] [--wait] [--timeout <seconds>] [--poll-interval <seconds>]
```

`prefetch create` requires at least one `--url` or `--file`.

### Edge Hostnames

```bash
cdnpro edge-hostname list [--search <keyword>] [--has-beian]
                          [--server-groups <groups>]
                          [--status <creating|updating|active|deleting|error,...>]
                          [--sort-by <field>] [--sort-order <asc|desc>]
                          [--limit <n>] [--offset <n>] [--report-range <scope>] [--all]
cdnpro edge-hostname get <id>
cdnpro edge-hostname create --file <path>
cdnpro edge-hostname update <id> --file <path>
cdnpro edge-hostname replace <id> --file <path>
cdnpro edge-hostname delete <id> [--skip-usage-check] [--confirm]   # --skip-usage-check sends Check-Usage: no
```

The edge hostname's identifier field is `edgeHostname`; the numeric id used by
`get`/`update`/`delete` is the record id. An edge hostname must end in `qtlcdn.com` or
`qtlgslb.com` (for example `myedgehostname.qtlgslb.com`). Use the `qtlgslb.com` suffix unless the
account is allowed to access edge nodes in China and the corresponding property hostname has ICP
filing, in which case use `qtlcdn.com`.

Deletion is asynchronous: `delete` returns before the record is gone, and the record stays in the
list with status `deleting` until the API finishes. By default the API refuses to delete an edge
hostname that received requests in the past 24 hours — a safeguard for visitors still using it — so
point DNS elsewhere before deleting. `--skip-usage-check` sends `Check-Usage: no` to bypass that
recent-traffic check.

### Hostnames

```bash
cdnpro hostname list [--target <all|staging|production>]
                     [--limit <n>] [--offset <n>] [--report-range <scope>]
                     [--all]
cdnpro hostname get <hostname>
```

```bash
cdnpro hostname-history list [--search <keyword>] [--from <date>] [--to <date>] [--target <staging|production|all>] [--limit <n>] [--offset <n>] [--all]
cdnpro hostname-history get <hostname> [--from <date>] [--to <date>] [--target <staging|production|all>]
```

### Configuration & Management

#### Secrets

```bash
cdnpro secret list [--search <keyword>] [--limit <n>] [--offset <n>] [--report-range <scope>] [--all]
cdnpro secret get|create|update|delete
```

#### Webhooks

```bash
cdnpro webhook list [--limit <n>] [--offset <n>] [--report-range <scope>] [--all]
cdnpro webhook get|create|update|delete
```

#### Log Configs

```bash
cdnpro log-config list [--search <keyword>] [--limit <n>] [--offset <n>]
                       [--report-range <scope>] [--all]
cdnpro log-config get|create|update|delete
```

#### Log Aggregation Points

```bash
cdnpro log-aggregation-point list [--search <keyword>]
cdnpro log-aggregation-point get|create|update|delete
cdnpro log-aggregation-point summary --from <date> --to <date>
```

#### Annotations

```bash
cdnpro annotation list --from <date> --to <date> [--type <client|configuration|operation>]
                       [--search <keyword>] [--limit <n>] [--offset <n>]
                       [--report-range <scope>] [--all]
cdnpro annotation get|create|update|delete
```

#### Service Quotas

```bash
cdnpro service-quota list [--search <keyword>] [--status <active|suspended|trial|terminated>]
                          [--allow-production <true|false>]
                          [--advanced-features <features>] [--usage-limit]
                          [--allowed-cache-directives <directive>]
                          [--account-manager-email <email>] [--limit <n>]
                          [--offset <n>] [--report-range <scope>] [--all]
cdnpro service-quota get|update
```

#### API Permissions

```bash
cdnpro api-permission get|create|update|delete
```

#### System Config

```bash
cdnpro system-config get
```

### Infrastructure & Reference Data

```bash
cdnpro isp list [--search <keyword>] [--region-code <code>]
                [--sort-order <asc|desc>]       # ISP information
cdnpro client-region list [--search <keyword>] [--isp-code <code>]
                          [--sort-order <asc|desc>]  # Client regions
cdnpro shield list [--search <keyword>] [--used-in-properties]
                   [--sort-by <field>] [--sort-order <asc|desc>]
cdnpro shield get <id>                              # Origin shield locations
cdnpro staging-server list            # Staging servers
cdnpro public-ip list                 # Public IPs
cdnpro origin-fast-route-ip list      # Origin fast-route IPs
cdnpro ip-details lookup --file <path>            # IP geolocation details (--file required)
```

`public-ip list` and `origin-fast-route-ip list` merge IPv4 and IPv6 ranges into
`{ "ip": ..., "version": 4 | 6 }` items; `meta` carries `lastUpdated` and `effectiveDate`.

### Reports

All report commands require `--from` and `--to` (RFC 3339 UTC dates). Every report command also accepts `--file <path>` to pass the full filter body as JSON, and `--example` to print a schema-based example body and exit.

#### Time-series reports

Require `--type <granularity>` (`fiveminutes` | `hourly` | `daily` | `monthly`). Most accept `--hostname`, `--property`, `--property-hostname`, `--server-group` (all repeatable), `--scheme` (`http` | `https` | `all`), and `--report-range`. The L7 reports (`l7-volume`, `l7-bandwidth`) accept only `--hostname`, `--property-hostname`, and `--content-code` (repeatable) plus `--report-range`; `edge-hostname-requests` filters on `--edge-hostname`; `avg-edge-rtt` accepts `--hostname`, `--property`, and `--property-hostname` but not `--server-group`.

```bash
cdnpro report edge-bandwidth --from <date> --to <date> --type <granularity>
cdnpro report edge-volume --from <date> --to <date> --type <granularity>
cdnpro report edge-upload-volume --from <date> --to <date> --type <granularity>
cdnpro report edge-requests --from <date> --to <date> --type <granularity>
cdnpro report edge-status-codes --from <date> --to <date> --type <granularity>
cdnpro report origin-volume --from <date> --to <date> --type <granularity>
cdnpro report origin-requests --from <date> --to <date> --type <granularity>
cdnpro report origin-status-codes --from <date> --to <date> --type <granularity>
cdnpro report interm-volume --from <date> --to <date> --type <granularity>
cdnpro report cpu-time --from <date> --to <date> --type <granularity>
cdnpro report avg-edge-rtt --from <date> --to <date> --type <granularity> [--hostname <h>] [--property <id>] [--property-hostname <h>]
cdnpro report origin-fast-route-requests --from <date> --to <date> --type <granularity>
cdnpro report origin-fast-route-volume --from <date> --to <date> --type <granularity>
cdnpro report l7-volume --from <date> --to <date> --type <granularity>
cdnpro report l7-bandwidth --from <date> --to <date> --type <granularity>
cdnpro report edge-hostname-requests --from <date> --to <date> --type <granularity> [--edge-hostname <h>]
```

#### Summary reports

Do not take `--type`. Most accept the same filters as time-series reports, plus `--group-by` (repeatable). The accepted `--group-by` values, the item limit, and whether `--scheme` allows `all` differ per endpoint; `cdnpro report <name> --help` lists them for that endpoint (they come from the API spec). Every summary report also accepts `--report-range` (the flag follows the API spec; `report logs` does not take it). The L7 summaries take `--hostname`, `--property-hostname`, `--content-code`, and `--group-by`.

```bash
cdnpro report edge-bandwidth-summary --from <date> --to <date>
cdnpro report edge-volume-summary --from <date> --to <date>
cdnpro report edge-requests-summary --from <date> --to <date>
cdnpro report edge-status-summary --from <date> --to <date>
cdnpro report origin-status-summary --from <date> --to <date>
cdnpro report cpu-summary --from <date> --to <date>
cdnpro report l7-volume-summary --from <date> --to <date>
cdnpro report l7-bandwidth-summary --from <date> --to <date>
cdnpro report edge-hostname-requests-summary --from <date> --to <date> [--edge-hostname <h>]
```

#### Log download

Returns download links for raw access logs.

```bash
cdnpro report logs --from <date> --to <date> [--hostname <h>]
# --hostname is repeatable; use --file <path> to pass a full filter body as JSON
```

### Customer Administration

These commands use `/ngadmin/` endpoints. They are available to any customer
account — a reseller account is **not** required for most of them.

- **Reseller-only commands:** `admin customer list` and `admin customer create`.
- **Non-reseller accounts** can get and update their own customer, manage their
  own contacts and API accounts, and read their own API calls. Updating a
  customer's `configs` object is the exception: it requires a reseller account.
- **Root API account:** each customer has a root API account (`customer.apiName`
  and `customer.apiKey`) created along with the customer. It is the customer
  admin account and has full privileges over all resources under the customer.
- **Read-only / operator API accounts:** a customer can create one or more of
  these for non-admin API access. They can read API accounts, contacts, and API
  calls, but cannot create, update, or delete contacts or API accounts.

#### Customers

```bash
cdnpro admin customer list [--search <keyword>] [--ids <id,...>]
                           [--status <active|suspended>]
                           [--products <product,...>]
                           [--check-history-product]
                           [--regional-offices <office,...>]
                           [--sort-by <field>] [--sort-order <asc|desc>]
                           [--limit <n>] [--offset <n>] [--all]
cdnpro admin customer get|create|update
```

`admin customer list` and `admin customer create` require a reseller account.
`get` and `update` work on the current customer for a non-reseller account, but
a non-reseller account cannot change the `configs` object.

#### Contacts

Any customer account can read and manage its own contacts. Read-only and
operator API accounts can only read contacts.

```bash
cdnpro admin contact list [--search <keyword>] [--ids <id,...>]
                          [--status <active|suspended|pending>] [--is-master]
                          [--sort-by <field>] [--sort-order <asc|desc>]
                          [--limit <n>] [--offset <n>]
                          [--report-range <scope>] [--all]
cdnpro admin contact get|create|update|delete
```

#### API Accounts

Any customer account can read and manage its own API accounts. Read-only and
operator API accounts can only read API accounts.

```bash
cdnpro admin api-account list [--search <keyword>] [--type <operator|read-only>]
                              [--sort-by <field>] [--sort-order <asc|desc>]
                              [--limit <n>] [--offset <n>]
                              [--report-range <scope>] [--all]
cdnpro admin api-account get|create|update|delete
```

#### API Call Audit

Any API account can read its own API calls.

```bash
cdnpro admin apicall list [--from <date>] [--to <date>]
                          [--method <GET|POST|PATCH|PUT|DELETE>]
                          [--path <uri>] [--safe <true|false>]
                          [--caller <name-or-id>]
                          [--for-customer <id|none|any>]
                          [--status <code,...>] [--before <apiRequestId>]
                          [--limit <n>] [--report-range <scope>] [--all]
cdnpro admin apicall counts [--from <date>] [--to <date>]
                            [--path <prefix>] [--self-only]
cdnpro admin apicall get <id>
```

`admin apicall counts` defaults `--from` to 24 hours ago and `--to` to now.
`--self-only` limits the count to calls made directly by the calling customer;
by default, calls made on its behalf are included.
On Windows Git Bash/MSYS2, `--path` values that MSYS rewrites into Windows paths
(for example `C:/Program Files/Git/cdn/report/`) are converted back to their
POSIX form (`/cdn/report/`) before the request is sent.

### Schema Introspection

Inspect the OpenAPI schema for any operation — useful when building automation or working with AI tools:

```bash
cdnpro schema property list
cdnpro schema deploy create
cdnpro schema purge create
```

The output is a JSON object describing the request and response interface for the operation:

- **Request body schema** — JSON Schema of the request body (for POST/PATCH/PUT)
- **Query parameters** — each parameter annotated with `cliFlag`, `required`, `default`, etc.
- **Request headers** — each header annotated with `cliFlag`, `values`, `description`
- **`bodyCliFlags`** — CLI flags that map to properties in the request body (e.g. `--hostname` → `filters.hostnames` for report commands). It is keyed by the dot-notation body path; each entry gives the flag name, whether it is repeatable, and its description.
- **Response schema** — JSON Schema of the successful response body

This gives AI agents and users a complete picture of every CLI flag available for the operation and exactly where each flag maps in the API request (query string, header, or body).

```bash
# Inspect time-series report flags — shows bodyCliFlags for filter options
$ cdnpro schema report edge-bandwidth
```

Abridged example output for a time-series report (the request-body `schema` is omitted). It shows `cliFlag` on query parameters and `bodyCliFlags` for filter options that map into the request body:

```json
{
  "operation": "getEdgeBandwidth",
  "method": "POST",
  "path": "/cdn/report/bandwidth",
  "direction": "both",
  "request": {
    "required": true,
    "contentType": "application/json",
    "queryParameters": {
      "startdate": { "type": "string", "cliFlag": "--from", "required": true, "description": "Start date (RFC 3339 UTC)" },
      "enddate":   { "type": "string", "cliFlag": "--to",   "required": true, "description": "End date (RFC 3339 UTC)" },
      "type":      { "type": "string", "cliFlag": "--type", "required": true, "description": "Granularity: fiveminutes | hourly | daily | monthly" },
      "scheme":    { "type": "string", "cliFlag": "--scheme", "description": "Traffic type: http | https | all [default: all]" }
    },
    "requestHeaders": {
      "On-Behalf-Of": {
        "cliFlag": "--on-behalf-of",
        "description": "If you are a reseller, specify the ID of a child customer."
      },
      "Report-Range": {
        "cliFlag": "--report-range",
        "description": "Scope: self-only | self+children | children-only [default: self-only]"
      }
    },
    "bodyCliFlags": {
      "filters.hostnames": {
        "cliFlag": "--hostname",
        "repeatable": true,
        "description": "Filter by client-facing hostname; repeatable"
      },
      "filters.propertyIds": {
        "cliFlag": "--property",
        "repeatable": true,
        "description": "Filter by property ID; repeatable"
      },
      "filters.propertyHostnames": {
        "cliFlag": "--property-hostname",
        "repeatable": true,
        "description": "Filter by property hostname pattern; repeatable"
      },
      "filters.serverGroups": {
        "cliFlag": "--server-group",
        "repeatable": true,
        "description": "Filter by server group; repeatable"
      }
    }
  },
  "response": {
    "httpStatus": 200,
    "schema": { "type": "object", "properties": { "data": { "type": "array" } } }
  }
}
```

**Direction flag:** `--direction request|response|both` controls which side of the interface is returned (default: `both`).

**Listings:** `cdnpro schema` (all resources and operations) and `cdnpro schema <resource>`
(operations for one resource) are listings. They print plain text and exit 0 by default; pass
`-o json` or `-o jsonl` for a structured form:

```bash
cdnpro schema -o json               # {"data":[{"resource":"property","operations":[...]}, ...]}
cdnpro schema property -o json      # {"data":{"resource":"property","operations":[...]}}
cdnpro schema -o jsonl              # one {"resource":...,"operations":[...]} object per line
cdnpro schema property -o jsonl     # one {"resource":"property","operations":[...]} object
```

A resolved operation (`cdnpro schema <resource> <operation>`) always prints JSON — indented on a
terminal, compact single-line when piped; `-o jsonl` prints the bare compact object. An unknown
resource or operation exits 1 and an invalid `--direction` exits 4, both with the standard error
envelope when stdout is not a terminal.

### Updating

```bash
cdnpro update             # Check for a newer version and install it
cdnpro update --check     # Check only; exit 1 if an update is available (useful in CI)
cdnpro update -y, --yes   # Update without a confirmation prompt
cdnpro update --check -o json   # Machine-readable check for agents and scripts
```

`cdnpro update --check` prints one document to stdout and nothing else when stdout is not a
terminal or when `-o json`/`-o jsonl` is given; on a terminal without `--output` it prints a
human summary, and `-o table` forces that. The JSON form is:

```json
{
  "data": {
    "current": "2.0.0",
    "latest": "2.1.0",
    "updateAvailable": true,
    "installScope": "global"
  }
}
```

Exit status is unchanged by `--output`: `1` when an update is available, `0` when current. Under `npx` there is nothing to compare against, so `latest` is omitted and `installScope` is `npx`. With `-o jsonl` the same fields are emitted as one bare object on a single line, matching how other commands emit single-result `jsonl` output.

`cdnpro update` detects how the package was installed and runs the right command automatically:

| Install method | Command executed |
|---|---|
| `npm install -g cdnpro-cli` | `npm install -g cdnpro-cli@latest` |
| `npm install cdnpro-cli` (local) | `npm install cdnpro-cli@latest` in project root |
| `yarn add cdnpro-cli` (local) | `yarn add cdnpro-cli@latest` in project root |
| `pnpm add cdnpro-cli` (local) | `pnpm add cdnpro-cli@latest` in project root |
| `npx cdnpro-cli ...` | No update needed — npx always fetches the latest |

When a newer version is available, a one-line notice is printed to stderr after a command completes — whether it succeeded or failed, since a version mismatch is often why it failed. The registry check runs in the background at most once per 24 hours in interactive terminals, so the notice usually appears on the next command:

```
Notice: cdnpro-cli 2.1.0 is available (you have 2.0.0). Run `cdnpro update` to upgrade.
```

### Shell Completion

```bash
cdnpro completion bash >> ~/.bashrc
cdnpro completion zsh >> ~/.zshrc
cdnpro completion fish > ~/.config/fish/completions/cdnpro.fish
# PowerShell: follow the on-screen instructions from
cdnpro completion powershell
```

## Programmatic Use

Install as a library in your Node.js/TypeScript project:

```bash
npm install /path/to/CDNPro-CLI
```

```typescript
import { CDNProClient } from 'cdnpro-cli';

const client = new CDNProClient({
  host: 'ngapi.cdnetworks.com',
  user: 'your-username',
  secretKey: 'your-secret-key',
});

// List properties
const properties = await client.properties.list();

// Create a deployment. The new task's ID is returned in the Location header, so ask
// for the raw response ({ obj, ctx }) to read it.
const rsp = (await client.deployments.create(
  {
    target: 'production',
    actions: [{ action: 'deploy_property', propertyId: 'abc123', version: '2' }],
  },
  { raw: true },
)) as {
  obj: { id?: string } | null;
  ctx: { _res: { headers: Record<string, string | string[] | undefined> } };
};
const location = rsp.ctx._res.headers['location'];
const taskId = rsp.obj?.id ?? String(location).split('/').pop()!;

// Poll for completion
let result = (await client.deployments.get(taskId)) as { status: string };
while (result.status !== 'succeeded' && result.status !== 'failed') {
  await new Promise(r => setTimeout(r, 30_000));
  result = (await client.deployments.get(taskId)) as { status: string };
}
```

Path IDs you pass to the client are URL-encoded, and empty values and `.`/`..` are rejected.

Failed API requests reject with an `ApiError`, exported from the package:

```typescript
import { CDNProClient, ApiError } from 'cdnpro-cli';

try {
  await client.properties.list();
} catch (err) {
  if (err instanceof ApiError) {
    console.error(err.code, err.httpStatus, err.body); // e.g. 'AUTH_ERROR', 401, { ... }
  }
}
```

`ApiError` carries `code` (the same class names as the CLI exit codes — `AUTH_ERROR`,
`NOT_FOUND`, `VALIDATION`, `FORBIDDEN`, `RATE_LIMITED`, `SERVER_ERROR`, `CONFLICT`,
`PRECONDITION_FAILED`, or `ERROR`), `httpStatus`, `body` (the parsed API error body), and `ctx`
(response timing and headers). Network failures reject with the underlying Node error
(`code: 'ETIMEDOUT'`, etc.) with `ctx` attached.

## Handling Sensitive Data

Beyond the API credentials covered in [Authentication](#authentication), create/update bodies for
certificates, certificate versions, secrets, webhooks, contacts, and admin accounts can contain
sensitive values (private keys, secret text, API keys, PII). The CLI limits incidental exposure,
but it cannot hide a payload from a caller running under the same OS account.

- Prefer `--file -` to read the body from stdin, e.g.
  `printf '%s' "$SECRET_JSON" | cdnpro secret create --file -`, so the plaintext never has to touch
  the disk. Feed `SECRET_JSON` from your secret store or CI secret variable.
- If you use a file, restrict it: `chmod 600 secret.json`. The CLI does not check file
  permissions; securing the file is the caller's responsibility. (Windows ACLs work the same way
  but are not inspected either.)
- Keep secrets out of command-line arguments: argv is visible to other processes (`ps`) and often to
  shell history. That includes the global `--secret-key` flag, so for your *API credentials* prefer a
  saved profile (the secret goes to the OS keychain) and, for CI, the `CDNPRO_SECRETKEY` environment
  variable populated from your CI's secret store. Environment variables are less exposed than argv,
  but a same-user process can still read `/proc/<pid>/environ`. Secrets inside request bodies belong
  in `--file -` / a restricted file, as above.
- `-v`/`-vv` diagnostics go to **stderr**, so they never corrupt piped JSON. `-vv` redacts the
  `Authorization` header and sensitive body fields (`privateKey`, `secret`, `secretKey`, `apiKey`,
  passwords, tokens, PEM private keys). Redaction is best-effort — still treat logs as sensitive.
- Success response bodies are never written to the diagnostic log.
- For AI agents and other automation, run the CLI under a separate OS account, or through a
  wrapper/credential broker, that can read the secret while the agent cannot. A same-user agent can
  read any file the CLI can read; the CLI cannot enforce that boundary.

## OpenAPI Spec (`openapi.json`)

The CDN Pro API contract lives in the [docs-content-cdn](https://github.com/mileweb/docs-content-cdn/blob/master/en/apispec/openapi.json) repo (`en/apispec/openapi.json`). It is **not committed to this repo**. Instead, `openapi.lock.json` pins the exact docs commit, its sha256, and the spec's shape. `scripts/fetch-openapi.js` installs exactly that revision into `openapi.json` (git-ignored), so every build uses the same spec the code was verified against until someone deliberately advances the pin. The spec drives several layers of the CLI:

| Consumer | How | Where |
|---|---|---|
| **TypeScript types** | `openapi-typescript` reads the spec at build time and emits `src/types/api.ts` | `package.json` `generate:types` script |
| **Request-body validation** | `src/schema/loader.ts` imports the spec at runtime; `src/schema/validate.ts` feeds the extracted JSON Schema to AJV before every POST/PUT/PATCH | All create/update commands |
| **Example body synthesis** | `src/schema/synthesize.ts` walks the spec to produce a filled-in request body for `--example` flags | All create/update commands |
| **Schema introspection** | `src/cli/commands/schema.ts` reads the spec directly to show request/response details for `cdnpro schema <resource> <operation>` | `cdnpro schema` command |
| **CLI flag → API parameter mapping** | Each command file exports an `OptionMapping[]` array that maps CLI flags to their API targets (query params, headers, body properties). `registerMappings()` stores this for schema introspection; `registerOptionsFromMapping()` registers Commander options from the same source. | `src/cli/option-map.ts` + every command file |
| **Packaged artifact** | `dist/` loads the spec at runtime with `require('../../openapi.json')` (it is **not** embedded in `dist/`), so the downloaded file must sit at the package root. `package.json` `files` lists it, so it ships in the published package | `npm pack` / `npm publish` |
| **Baseline pin** | `openapi.lock.json` records the docs commit and sha256; the fetch script installs exactly that revision and verifies its hash | `openapi.lock.json` |

The spec is loaded once per process (as a module import) and reused for every schema function call.

### Getting and refreshing the spec

| Command | What it does |
|---|---|
| `npm run build` | Installs the locked spec if needed, regenerates types, then builds. No network when `openapi.json` already matches the lock. |
| `npm run dev` | Installs the locked spec if needed, then runs the CLI from source with `tsx` (no type regeneration or build). |
| `npm run fetch:spec` | Install the locked spec (no network if the hash matches; hash-verified otherwise). |
| `npm run fetch:spec -- --force` | Re-download the locked spec even when the local copy already matches. |
| `npm run spec:check` | Offline: verify `openapi.json` matches `openapi.lock.json`. |
| `npm run spec:check -- --release` | Compare the lock with live `master` and warn if the lock was not produced from `master`. Also runs on `npm publish` (`prepublishOnly`). |
| `npm run spec:diff -- --from dev` | Enumerate spec changes with oasdiff against the pinned baseline. See [docs/spec-drift.md](docs/spec-drift.md). |
| `npm run spec:update -- --from <ref>` | Advance the pin: download, verify, write `openapi.json` and `openapi.lock.json`, then regenerate `src/types/api.ts`. Add `--dry-run` to print the lock without writing. |

- Downloads try `raw.githubusercontent.com` first, then the GitHub contents API (`api.github.com`). The URL is an immutable docs commit, so the lock's sha256 is the integrity check; a mismatch is refused rather than written.
- When `openapi.json` already matches the lock, no network request is made. If it is missing or mismatched and cannot be downloaded, the build fails instead of using an unverified file.
- Set `GITHUB_TOKEN` (or `GH_TOKEN`) to raise the `api.github.com` rate limit; it is also used when resolving branch names to commit SHAs.
- `OPENAPI_SPEC_URL` is still available as a warned, unpinned escape hatch. It bypasses the lock and cannot be combined with `--check`/`--release`.
- `npm pack` / `npm publish` run `prepack` (full build) and `prepublishOnly` (release check). The release check is warn-only so a GitHub outage does not block a publish; `npm run spec:check -- --release --strict` makes it a hard failure.
- `src/types/api.ts` is committed and regenerated by `spec:update` (and by every build). Never edit it by hand.

### After the spec changes

**End users:** run `cdnpro update`. The published package already includes the spec, regenerated types and a prebuilt `dist/`; no manual steps are needed.

**Contributors** working on the source must do the following before publishing a new release:

1. **Enumerate and triage** — run `npm run spec:diff -- --from dev` and follow [docs/spec-drift.md](docs/spec-drift.md). oasdiff v1.41.0 is an external prerequisite (the guide lists install options). Fill in the ledger before editing code.
2. **Implement code and tests** for each `flag-added` / `behavior-change` row.
3. **Advance the pin and regenerate types** — run `npm run spec:update -- --from dev` (or `--from master` for production). Review `openapi.lock.json` and `src/types/api.ts`; never edit the types by hand.
4. **Rebuild** — run `npm run build` so `dist/` is compiled against the pinned spec.
5. **Update `OPERATION_MAP`** if you added or removed endpoints — open `src/schema/query.ts` and add/remove entries so the new operations are reachable via `cdnpro schema` and `--example`.
6. **Add `OptionMapping[]`** for any new command — each command file exports its CLI flags as an `OptionMapping[]` array and calls `registerMappings()` so `cdnpro schema` can annotate parameters with `cliFlag` and `bodyCliFlags`. Use shared presets (`PAGINATION_OPTIONS`, `SORT_OPTIONS`, `FILE_EXAMPLE`, `CONFIRM`, etc.) from `src/cli/option-map.ts`.
7. **Run tests** — run `npm test`. It compiles first (`tsc`, so type errors fail the run) and then executes the compiled tests, which also audit every flag mapping against the spec.
8. **Release from a `master`-derived lock** — `npm publish` runs `spec:check --release` and warns if the lock's sha256 differs from live `master`. Do not publish a `dev`-pinned build before the API change is in production.

## Development

```bash
# Install dependencies
npm install

# Run in dev mode (no compilation needed)
npm run dev -- auth status
npm run dev -- property list

# Verify the pinned spec, enumerate drift, or advance the pin
npm run spec:check
npm run spec:diff -- --from dev
npm run spec:update -- --from dev

# Build
npm run build

# Run tests (compiles first, then runs the compiled tests)
npm test
```

## See Also

- [CDN Pro product page](https://www.cdnetworks.com/cdnpro)
- [CDN Pro documentation](https://docs.cdnetworks.com)
- [CDN Pro portal](https://console.cdnetworks.com)
- [Legacy bash CLI](https://github.com/mileweb/CDNProSDK/tree/master/cdn/bash) (now in the CDNProSDK repo)
- [Legacy JavaScript library](https://github.com/mileweb/CDNProSDK/tree/master/cdn/js) (now in the CDNProSDK repo)
