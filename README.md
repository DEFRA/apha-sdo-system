# apha-sdo-system

[![Security Rating](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_apha-sdo-system&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=DEFRA_apha-sdo-system)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_apha-sdo-system&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=DEFRA_apha-sdo-system)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=DEFRA_apha-sdo-system&metric=coverage)](https://sonarcloud.io/summary/new_code?id=DEFRA_apha-sdo-system)

Frontend service for APHA SDO submissions, built with Hapi and the DEFRA forms engine.

## Requirements

- Node.js 24 (use the version in `.nvmrc`)
- npm
- Docker

## Run it locally

You need Node.js, npm and Docker. Use the Node version in `.nvmrc`.

```bash
nvm use
npm install
cp .env.example .env
npm run docker:up
npm run dev
```

Open <http://localhost:3000>.

`docker:up` starts the local dependencies, including LocalStack, Redis,
Azurite, cdp-uploader, the OIDC stub (Entra) and the Defra ID stub (Customer
Identity), and seeds the Defra ID stub's test identities.

## Authentication

Internal Defra and APHA users sign in with Microsoft Entra ID using the
authorization-code flow with PKCE.

- Local development uses the OIDC stub on `http://localhost:5556`.
- DEV uses the real `apha-sdo-system-dev` Entra registration.

External laboratory users sign in with Defra Customer Identity (Defra ID),
which offers them GOV.UK One Login and returns their
laboratory and service roles; see [External sign-in](#external-sign-in-defra-customer-identity).

- Local development uses the `cdp-defra-id-stub` container on
  `http://localhost:3200`.
- DEV uses the Customer Identity **CPDEV (UAT)** environment.

Authentication is required for the form journeys. Health checks, static
assets, the uploader callback, the home page and authentication routes remain
public.

Only a random session ID is stored in the browser. Tokens and identity claims
are stored in the server-side cache: memory locally and Redis when deployed.

### Session behaviour

- Signing in returns the user to the page that sent them to sign in, rather
  than always to `/submission-welcome`. The requested page is carried as a
  `redirect` query parameter and, across the round trip to Entra, in a
  short-lived `signInReturnTo` cookie. It is checked by `getSafeRedirect`
  before use, so it can only ever point at a page within this service.
- The sign-in pages and `/signed-out` send an already signed-in user on to
  their destination instead of starting a second handshake.
- Signing out is a `POST` carrying a CSRF crumb, so another site cannot end a
  user's session by linking to it.
- Pages are served `no-store`, so a signed-out user cannot use the browser's
  back button to redisplay a previous user's name or report data.
- The session cookie is `SameSite=Lax`. Only the OIDC state cookie is
  `SameSite=None`, which it needs to survive Entra's cross-site `form_post`
  callback on CDP.
- `keepAlive` extends the cookie on each request, so the four hour lifetime
  runs from the last request rather than from sign-in.
- A user who authenticates but is not in an allowed group is sent to
  `/no-access`, which names the account used and offers a sign-out so they can
  try another one.
- A failed token refresh only ends the session once the access token itself
  has expired, so a brief Entra outage does not sign everyone out mid-report.

### Report access (Entra app roles)

Which lab a user belongs to and which report types they may submit come from
Entra **app roles** on the app registration, named:

```text
Lab.<LAB>.<CODE>      e.g. Lab.TestLab1.BR, Lab.TestLab1.AHR
```

`<LAB>` is the lab code and `<CODE>` is a report type code from
`src/server/forms/report-types.js` (`BR` for Bat rabies, `AHR` for Animal
Health Regulations). One security group per lab per report type is assigned
to the matching role, so a person who does both journeys for a lab is in two
groups and receives two roles. Entra emits assigned app roles in the ID
token's `roles` claim without any token-configuration change.

On every request the session user is rebuilt from the token claims
(`getUserProfile` in `src/server/auth/authorization.js`), which parses the
roles into:

- `organisationId`: the lab code (`TestLab1`)
- `journeys`: the report type codes granted (`['BR']`, `['BR', 'AHR']` or `[]`)

The same two fields will be filled from Defra Customer Identity claims for
external users, so nothing downstream depends on the identity provider.

What the user sees:

- `/submission-welcome` only offers the report types in `journeys`. With none,
  it explains that no report type is assigned to the account.
- Bat rabies continues straight into its upload journey (`/bat-rabies`).
  Animal Health Regulations can be submitted either as a data file or as a web
  form, so it first asks "How would you like to report?" at
  `/animal-health-regulations/how-to-report`, then continues into
  `/animal-health-regulations` (upload) or
  `/animal-health-regulations-web-form` (web form). A report type gets this
  screen by naming a `webFormSlug` in `report-types.js`; the web form journey
  itself is `src/server/forms/definitions/animal-health-regulations-web-form.js`.
- Opening a journey URL directly (`/bat-rabies`, `/animal-health-regulations`,
  `/animal-health-regulations-web-form`, the how-to-report screen and their
  pages) without the matching role is caught by an `onPostAuth` extension
  (`restrictReportJourneys` in `src/server/auth/report-access.js`) and lands
  on `/no-access`, naming the report type. The session stays valid. Both AHR
  journeys are guarded by the same `Lab.<LAB>.AHR` role.
- Roles for more than one lab are refused (no lab, no journeys) and logged as a
  warning at sign-in; choosing a lab is not supported yet.
- **Update your diagnostic tests in use** is offered on the Animal Health
  Regulations "How would you like to report?" screen, so only to users who
  hold that report type, and starts an update at `/diagnostic-tests/update`,
  which opens `/diagnostic-tests/laboratory-details` (see
  [Diagnostic tests](#diagnostic-tests)).

A group membership change takes effect at the next token refresh. The
successful sign-in log line records `organisationId` and `journeys`, so a DEV
sign-in confirms from the logs that the groups are wired to the right roles.

Adding a report type means adding an entry with a new `code` to
`report-types.js` and a matching `Lab.<LAB>.<CODE>` role per lab in Entra.
Adding a lab means two app roles and two groups; no code or configuration
change.

#### DEV test setup

The `apha-sdo-system-dev` registration defines `Lab.TestLab1.BR` and
`Lab.TestLab1.AHR`, assigned from the groups `AG-APHA-SDO-DEV-TESTLAB1-BR` and
`AG-APHA-SDO-DEV-TESTLAB1-AHR`. Real labs follow `AG-APHA-SDO-<LAB>-<BR|AHR>`
without the environment in the name. Group members must be direct members;
Entra does not honour nested groups for app assignment. "Assignment required"
stays on, so anyone outside the groups is refused by Entra before reaching the
service.

#### Report access locally

The OIDC stub signs its user in with the roles in `OIDC_STUB_ROLES` (default
`Lab.LocalLab.BR,Lab.LocalLab.AHR`, both journeys). To see the other cases:

```bash
OIDC_STUB_ROLES=Lab.LocalLab.BR npm run auth:stub   # BR only
OIDC_STUB_ROLES= npm run auth:stub                  # no report access
```

With `npm run docker:up`, set `OIDC_STUB_ROLES` in `.env` instead (Compose
reads it) and recreate the `oidc-stub` service.

### Test authentication locally

The local `.env` should use the values from `.env.example`. Do not put the DEV
client ID, tenant ID or secret in it.

```dotenv
AUTH_ENTRA_ID_CREDENTIAL_MODE=mock
AUTH_ENTRA_ID_OIDC_CONFIGURATION_URL=http://localhost:5556/.well-known/openid-configuration
AUTH_ENTRA_ID_CLIENT_ID=local-stub-client
AUTH_ENTRA_ID_AUTHORIZATION_MODE=groups
AUTH_ENTRA_ID_ALLOWED_GROUP_IDS=local-dev-group
APP_BASE_URL=http://localhost:3000
```

Run `npm run docker:up`, start the app and select **Defra Single Sign-on**.
Successful authentication lands on `/submission-welcome`.

## First DEV authentication test

The tenant, client ID and callback combination has been checked against Entra:

- Tenant ID: `6f504113-6b64-43f2-ade9-242e05780007`
- Client ID: `de586797-a50f-4b14-b777-e5889a37e4f8`
- Callback:
  `https://apha-sdo-system.dev.cdp-int.defra.cloud/signin-entra-id`

`Assignment required` is set to **Yes** on the Enterprise Application, so only
members of the groups assigned to it (the `AG-APHA-SDO-DEV-TESTLAB1-*` lab
groups) can sign in. The service itself runs in `tenant-only` mode and does
not check group membership again; report access comes from the app roles.

The remaining checks before deployment are:

1. Add the temporary DEV client secret to CDP Secrets.
2. Add a new cookie password to CDP Secrets.

### DEV environment variables

```dotenv
APP_BASE_URL=https://apha-sdo-system.dev.cdp-int.defra.cloud
AUTH_ENTRA_ID_CREDENTIAL_MODE=client-secret
AUTH_ENTRA_ID_TENANT_ID=6f504113-6b64-43f2-ade9-242e05780007
AUTH_ENTRA_ID_CLIENT_ID=de586797-a50f-4b14-b777-e5889a37e4f8
AUTH_ENTRA_ID_AUTHORIZATION_MODE=tenant-only
AUTH_ENTRA_ID_TENANT_WIDE_ACCESS_CONFIRMED=true
SESSION_COOKIE_SECURE=true
SESSION_CACHE_ENGINE=redis
AZURE_STORAGE_ENABLED=true
AZURE_CONTAINER_NAME=sdo
AZURE_BLOB_PREFIX=landingzone
```

`AZURE_CONTAINER_NAME` and `AZURE_BLOB_PREFIX` are also the defaults, so
submissions land in `sdo/landingzone` unless set otherwise. The storage
account credentials (`AZURE_STORAGE_CONNECTION_STRING`, or the `AZURE_*`
account or identity values) are secrets.

Do not set `AUTH_ENTRA_ID_OIDC_CONFIGURATION_URL` in DEV. CDP must also supply
`NODE_USE_ENV_PROXY=1` with its normal proxy settings.

### DEV secrets

```dotenv
AUTH_ENTRA_ID_CLIENT_SECRET=<temporary-dev-secret>
SESSION_COOKIE_PASSWORD=<unique-random-value-at-least-32-characters>
SUBMISSION_HISTORY_API_CLIENT_SECRET=<secret-issued-by-the-api-team>
```

The submission history API's other settings are ordinary environment
variables; see [Submission history API](#submission-history-api).

Do not put these values in source control, logs or tickets.

### Smoke-test steps

1. Open <https://apha-sdo-system.dev.cdp-int.defra.cloud>.
2. Select **Defra Single Sign-on**.
3. Sign in with a Defra or APHA account in the DefraDev tenant.
4. Confirm you land on `/submission-welcome`.
5. Select **Bat rabies report** and confirm the protected form at
   `/bat-rabies` is available. Repeat for **Animal Health Regulations report**
   at `/animal-health-regulations`.
6. In a private browser window, open `/bat-rabies` directly and confirm it
   redirects to sign-in.
7. Check the application logs. Cookies, authorization codes, secrets and
   tokens must not be present.

If sign-in fails, record the Entra `AADSTS` code, callback error and
application correlation ID.

After this first test succeeds, complete the logout, denied-user, token
refresh and multi-instance Redis tests.

Who may sign in is decided by Entra's "Assignment required" setting on the
Enterprise Application, and what they may submit by the app roles described
in [Report access](#report-access-entra-app-roles). Neither needs
`AUTH_ENTRA_ID_AUTHORIZATION_MODE=groups` or a groups claim; `groups` mode
remains available as an additional allow-list if ever needed. DEV can move
from a client secret to web identity once its federated credential is
available.

## External sign-in (Defra Customer Identity)

Laboratory users choose **GOV.UK One Login** on `/sign-in-choose`. That
starts one integration: OpenID Connect with Defra Customer Identity (Defra
ID). Customer Identity offers the user GOV.UK One Login, handles registration
of the laboratory as an organisation and the laboratory admin's team
management, and returns a signed ID token naming the organisation the user
picked and their roles in this service. The token's `amr` claim (`one`) is
logged at sign-in.

The flow lives in `src/server/auth/defra-id.js`. `@defra/hapi-auth-oidc`
drives the Entra sign-in and can only be registered once, so the second
provider is built from the pieces that package exports: discovery
(`createOidcConfig`, with `client_secret_post`), the callback (`postLogin`,
which validates state, PKCE and the ID token signature) and refresh
(`ensureValidToken`). The authorize request is written here because Customer
Identity needs its own `serviceId` parameter. The code is bound to the
browser session with PKCE (S256) and `state`; no nonce is sent. A nonce
protects the implicit and hybrid flows, the Customer Identity guide lists it
as recommended rather than required for the code flow, and the local stub
drops any nonce it is given (which would fail ID token validation), so
leaving it out keeps the stub and Customer Identity on the same path. On CDP
the response mode is `form_post` and the `defraIdOidc` state cookie
`SameSite=None`, exactly as for Entra; locally the response comes back in the
query string (the protocol default, sent without a `response_mode` parameter,
which the stub rejects) with a `Lax` cookie.

### Report access (Customer Identity service roles)

Customer Identity packs the user's organisations and roles into
colon-delimited claims:

```text
relationships: <relationshipId>:<organisationId>:<organisationName>:<orgLoa>:<Employee|Agent|Citizen>:<relLoa>
roles:         <relationshipId>:<roleName>:<status>
```

`currentRelationshipId` is the organisation the user picked when signing in.
`getDefraIdReportAccess` in `src/server/auth/report-access.js` takes that
relationship's `organisationId` and `organisationName` as the laboratory, and
turns its roles with status `3` (Complete, approved) into journeys using the
configured role names:

| Variable                 | Default | Grants |
| ------------------------ | ------- | ------ |
| `AUTH_DEFRA_ID_ROLE_BR`  | `BR`    | `BR`   |
| `AUTH_DEFRA_ID_ROLE_AHR` | `AHR`   | `AHR`  |

These are the service roles GIO configured for the service: `Default`, `BR`
and `AHR`. Names are compared trimmed and case-insensitively. Any other role,
including the `Default` placeholder every laboratory's first admin receives
through auto-enrolment, grants nothing: the user reaches
`/submission-welcome` and is told to ask their laboratory's account
administrator for access in Your Defra account, linked from
`AUTH_DEFRA_ID_ACCOUNT_MANAGEMENT_URL`. A user holding both roles sees both
journeys.

The roles the service acts on are the ones in the session's token, and a
refreshed token from Customer Identity carries the roles as they are at the
time of the refresh. Normally a refresh only happens shortly before the
access token expires (`AUTH_DEFRA_ID_EARLY_REFRESH_MS`, about an hour after
sign-in), so links to Your Defra account go through `/manage-account`, which
revokes the session's token before redirecting there. The first request
after the user comes back refreshes it, so a role they gave themselves, or
were given while they were there, is offered straight away. A role changed
for someone who did not go through that link reaches them at their next
normal refresh or sign-in. While Customer Identity cannot be reached, the
current token stays in use and the next request tries the refresh again.

The session user has the same shape as for Entra (`organisationId`,
`journeys`), plus `provider: 'defraId'`, `organisationName`, `uniqueReference`
and `amr`. `organisationName` is shown as the laboratory name and written to
`submission.json`, because the Customer Identity organisation ID is a GUID.

### Test external sign-in locally

`npm run docker:up` starts the `defra-id-stub` container
([cdp-defra-id-stub](https://github.com/DEFRA/cdp-defra-id-stub)) and runs
`npm run defra-id:register`, which seeds three identities at **Local Test
Laboratory**:

| Email                      | Role      | Sees                      |
| -------------------------- | --------- | ------------------------- |
| `br.reporter@example.com`  | `BR`      | Bat rabies only           |
| `ahr.reporter@example.com` | `AHR`     | Animal Health Regulations |
| `default.only@example.com` | `Default` | The "ask your admin" note |

The stub allows one role per relationship, so the both-roles case is covered
by `src/server/auth/report-access.test.js` and the integration test. The
`.env` values from `.env.example` point at the stub:

```dotenv
AUTH_DEFRA_ID_ENABLED=true
AUTH_DEFRA_ID_OIDC_CONFIGURATION_URL=http://localhost:3200/cdp-defra-id-stub/.well-known/openid-configuration
AUTH_DEFRA_ID_CLIENT_ID=local-defra-id-client
AUTH_DEFRA_ID_CLIENT_SECRET=test_value
AUTH_DEFRA_ID_SCOPES=openid offline_access
AUTH_DEFRA_ID_ACCOUNT_MANAGEMENT_URL=http://localhost:3200/cdp-defra-id-stub
```

Start the app, select **GOV.UK One Login**, pick an
identity on the stub's page and confirm you land on `/submission-welcome`
with the expected report types. Re-seed with `npm run defra-id:register` if
the stub container is recreated. With the stub down, the app still starts
(discovery failure is a warning off CDP) and the first sign-in retries.

### DEV environment (Customer Identity CPDEV)

GIO registered the DEV app with redirect URL
`https://apha-sdo-system.dev.cdp-int.defra.cloud/signin-defra-id`
(`AUTH_PATHS.DEFRA_ID_CALLBACK`); the path must not change without the app
registration changing too. `localhost` is not registered, so the real CPDEV
is tested from DEV, not from a developer machine.

These six are ordinary **environment variables**, set alongside the existing
`AUTH_ENTRA_ID_*` and `APP_BASE_URL` values for the environment (not in the
Secrets screen):

```dotenv
AUTH_DEFRA_ID_ENABLED=true
AUTH_DEFRA_ID_OIDC_CONFIGURATION_URL=https://your-account.cpdev.cui.defra.gov.uk/idphub/b2c/b2c_1a_cui_cpdev_signupsignin/.well-known/openid-configuration
AUTH_DEFRA_ID_CLIENT_ID=88e687ba-ffb2-40a2-b74e-1c55d97be02f
AUTH_DEFRA_ID_SERVICE_ID=74cdcbb8-0b66-f011-bec2-00224882d95b
AUTH_DEFRA_ID_SCOPES=openid,offline_access,88e687ba-ffb2-40a2-b74e-1c55d97be02f
AUTH_DEFRA_ID_ACCOUNT_MANAGEMENT_URL=https://your-account.cpdev.cui.defra.gov.uk/management
```

Scopes may be separated by commas or spaces; CDP configuration fields do not
accept spaces, so the comma form is shown. The client ID is repeated in
`AUTH_DEFRA_ID_SCOPES` because Customer Identity only issues an access token
when it is asked for as a scope, and session refresh relies on one; start-up
validation on CDP checks this, along with HTTPS, the service ID and that the
stub is not in use.

The client secret (expires 23/07/2027) is the only value that is a **CDP
Secret**:

```dotenv
AUTH_DEFRA_ID_CLIENT_SECRET=<from GIO Customer Identity>
```

Do not put it in source control, `.env.example`, logs or tickets. Rotate it
through GIO (`giocustomeridentity@defra.gov.uk`) before it expires.

The content security policy's `form-action` must allow every origin the
sign-in redirect chain passes through. The Customer Identity discovery,
authorize (`*.b2clogin.com`) and sign-out origins are read from the discovery
document at start-up; `AUTH_DEFRA_ID_REDIRECT_HOSTS` (default
`https://*.account.gov.uk`) covers the GOV.UK One Login hops.

#### CPDEV smoke-test steps

1. Open <https://apha-sdo-system.dev.cdp-int.defra.cloud> and select
   **GOV.UK One Login**.
2. Create or use a GOV.UK One Login account when
   Customer Identity offers the choice, register yourself and a test
   laboratory as the organisation, and complete auto-enrolment.
3. Confirm you land on `/submission-welcome`. With only the `Default` role
   you should see the "ask your laboratory's account administrator" note and
   a **Manage your Defra account** link in the header.
4. Follow **Manage your Defra account**, give yourself the `BR` role, come
   back to `/submission-welcome` and confirm **Bat rabies report** is offered
   without signing in again. The logs show the token being refreshed
   (`Defra ID token revoked by the service, refreshing`). Add `AHR` the same
   way and confirm both appear.
5. Check the application logs for the sign-in line with `organisationId`,
   `journeys` and `amr`. Cookies, authorization codes, secrets and tokens
   must not be present.
6. Sign out and confirm Customer Identity returns you to `/signed-out`.

If sign-in fails, record the Customer Identity `correlationId` from the error
page or token, the callback error and the application correlation ID.

Later Customer Identity environments (PRE, PROD) use the same variables with
their own metadata URL (`b2c_1a_cui_signupsignin` policy), client ID, service
ID and Account Management URL, and their own registered redirect URL.

## Sessions and Redis

Sessions use Catbox memory locally and Redis in deployed environments. Set
`SESSION_CACHE_ENGINE` to `memory` or `redis` when an override is needed.

Memory sessions must not be used in CDP because they are not shared between
application instances and are lost when an instance restarts.

The same cache holds the forms engine's state for a report in progress. An
Animal Health Regulations web form report is kept there for the signed-in
person rather than the session, so it survives signing out (see "Saved web
form reports" under Submission output).

## File uploads

File uploads are handled by `@defra/forms-engine-plugin` and
[cdp-uploader](https://github.com/DEFRA/cdp-uploader). The uploader scans the
file, stores it in S3 when clean and calls this service at `/file`.

A report is one data file. The upload page takes a single file (`schema.max`
of 1 on the `FileUploadField` in `src/server/forms/definitions/report-journey.js`):
the file picker is single-file and the engine stops offering an upload once
one is attached, so a user who chose the wrong file removes it and uploads
again.

Local configuration is in `.env.example`. The local mock scanner rejects
filenames containing `virus`.

### Submission output

On submit, the confirmation page shows the user their reference number (the
`showReferenceNumber` option of every journey definition), and
`src/server/forms/services/output-service.js` copies the scanned file from S3
to the landing zone of the Azure container as
`landingzone/{referenceNumber}/{filename}` and writes
`landingzone/{referenceNumber}/submission.json` alongside. The container
(`AZURE_CONTAINER_NAME`, `sdo`) and the folder within it (`AZURE_BLOB_PREFIX`,
`landingzone`) are configuration; every record this service delivers, the
diagnostic tests declaration included, goes under that folder.

```json
{
  "referenceNumber": "AB12-CD34-EF56",
  "form": "bat-rabies",
  "processName": "BR",
  "userId": "<Entra object ID>",
  "userEmail": "a.person@apha.gov.uk",
  "organisationId": "Test Lab 1",
  "organisationName": "Test Lab 1",
  "submittedAt": "2026-09-09T10:30:00.000Z",
  "fileName": "March2025.csv",
  "reportMonthYear": "March 2025",
  "answers": [
    { "name": "reportDate", "title": "Report date", "value": "March 2025" },
    {
      "name": "supportingDocuments",
      "title": "Supporting documents",
      "value": "Uploaded 1 file"
    }
  ],
  "entries": []
}
```

- `processName` is the report type `code` for the journey slug in `form`.
- `userId`, `userEmail`, `organisationId`, `organisationName` and
  `organisationUniqueId` come from the signed-in user
  (`src/server/forms/services/submission-identity.js`), the same way for every
  record this service writes:
  - `userId` is the user's ID: the Entra object ID, or the Defra Customer
    Identity contact ID for an external user. `userEmail` is their email
    address.
  - `organisationId` and `organisationName` are both the lab's name. For an
    external user that is the name Customer Identity gives the organisation
    they signed in for ("Local Test Laboratory" locally). For an internal user
    it is read from the lab code in their app role: `Lab.TestLab1.AHR` gives
    "Test Lab 1", `APHAWeybridge` would give "APHA Weybridge". A lab whose
    code does not read as its name is named in `AUTH_ENTRA_ID_LAB_NAMES`, as
    comma-separated `Code=Name` entries with the name percent-encoded, since
    CDP configuration fields take no spaces
    (`APHAVIC=APHA%20Veterinary%20Investigation%20Centre`); a configured name
    wins.
  - `organisationUniqueId` is the lab's Customer Identity organisation ID. It
    is only present for external users, after `organisationName`; Entra does
    not identify the lab beyond its code.
  - The lab's saved reports are still kept under the session's lab (the
    Entra lab code or Customer Identity organisation ID), not the name, and
    the pages still show the laboratory as before. Its submission history is
    asked for, and its latest diagnostic tests kept, by this name (see
    [Previous submissions](#previous-submissions) and
    [Lab diagnostic tests store](#lab-diagnostic-tests-store)).
- `fileName` is the data file the uploader completed or, for a web form
  report, the workbook built from its entries (below); it is left out when
  the report has neither.
- `reportMonthYear` is the report date exactly as shown on check your answers.
- `entries` carries the entries of a web-form report (below) and is empty for
  an uploaded one, so the record has the same shape for every journey.
- No notification email is recorded or sent. The journey definitions still
  name one (`notificationEmail` in their metadata) because the forms engine
  only runs a live form's submission when it is set.
- The lab's submission history is built downstream from the delivered
  record (see [Previous submissions](#previous-submissions)); this service
  does not record it.

An Animal Health Regulations report entered as a web form goes through the
same output service and produces the same record, so the user and lab
fields, `processName` (`AHR`) and `reportMonthYear` are filled in the same
way. What differs is that the user uploads no data file: the
report itself is in `entries`, `form` is
`animal-health-regulations-web-form`, `answers` holds only the `reportDate`,
and the data file is built here. APHA's "Monthly disease reporting for labs"
workbook (`src/server/forms/templates/animal-health-regulations-template.xlsx`,
v4.0-beta, the template an uploading lab fills in by hand) is filled in from
the entries by `src/server/forms/services/animal-health-regulations-workbook.js`
and written as
`landingzone/{referenceNumber}/{referenceNumber}-{YYYY-MM}-animal-health-regulations.xlsx`
before `submission.json`, which names it in `fileName`; the name carries
the report month as `YYYY-MM`, the way an uploaded report's must (see
`src/server/forms/validation/report-file-name.js`). Downstream therefore
reads one format whichever way the report came. The workbook gets the signed-in user's
name as who prepared the report (B4), the month by name and the year (B5,
C5), and one row per entry from row 11: the pathogen, the species (the
form's "Other" as the template's "Other (please specify)", with the other
species alongside), the country and the three counts as numbers. The
disease and qualifying tests columns are the template's own lookup
formulas, left to Excel, which is asked to recalculate on open. As with the
diagnostic tests workbook, the template is edited as the zip of XML parts it
is (see `src/server/common/helpers/xlsx-template.js`) so its dropdowns,
validation rules, protection and hidden lookup sheet survive; text is
written as inline strings and every other part is copied through unchanged.
The template has 50 entry rows, which is why `MAX_ENTRIES` (below) is 50.

A web-form report covers one month but any number of entries, one per
pathogen, species and country. After the report date, the user answers the
pathogen, species, country and count pages for an entry, then reaches the
report entries page (`/animal-health-regulations-web-form/report-entries`),
which lists the entries added so far and offers **Continue** and, once every
entry is complete, **Add another entry to the report**; while an entry is
incomplete (a saved report picked up again part-way through one, say) it has
to be completed or removed first. Entries can be changed and removed there
and from check your answers. The species offered depend on the pathogen chosen (the
conditions on the species list items in the definition), and the counts must
be whole numbers that are not negative and agree with each other: no more
submissions with a positive sample than submissions with a qualifying test,
and at least as many positive samples as submissions with one. Each entry
page lists the answers
given so far (the report date and the entry's earlier answers) above its
question, each with a Change link, and has a back link to the entry's
previous page. Changing an earlier answer, from an entry page, the report
entries page or check your answers, keeps the answers that followed it; only
an answer the change made impossible is dropped, and the user is asked for
that alone before being returned to where the change came from. Changing
the species to "Other" asks for the other species; changing it back to one on
the list drops the other species; changing the pathogen to one the species
is not reported for asks for the species again, keeping the country and
counts. The page's caption says
whether the entry is being added ("Adding entry 2") or, once it has been
completed before, edited ("Editing entry 2/3"). Beside **Continue**, **Save
and exit** returns to Submission Welcome without saving the page being left
(earlier pages are already saved; see "Saved web form reports" below for how
long they are kept), and while adding, **Abort new entry**
(a form post, so it cannot be triggered from another site) drops the entry
and returns to the report entries page; when it was the only one the whole
report is abandoned, report date included, and the user returns to
Submission Welcome. Each entry is one object in
`entries`, keyed by answer name and holding the value shown on check your
answers; `otherSpecies` is only present when that entry's species is "Other":

```json
{
  "referenceNumber": "AB12-CD34-EF56",
  "form": "animal-health-regulations-web-form",
  "processName": "AHR",
  "fileName": "AB12-CD34-EF56-2026-08-animal-health-regulations.xlsx",
  "reportMonthYear": "August 2026",
  "answers": [
    { "name": "reportDate", "title": "Report Date", "value": "August 2026" }
  ],
  "entries": [
    {
      "pathogen": "Tritrichomonas foetus",
      "species": "Other",
      "otherSpecies": "Alpaca",
      "country": "England",
      "submissionsWithQualifyingTest": "12",
      "submissionsWithPositiveSamples": "3",
      "positiveSamples": "5"
    },
    {
      "pathogen": "Bovine Herpes Virus 1 (BHV-1)",
      "species": "Cattle",
      "country": "Wales",
      "submissionsWithQualifyingTest": "1",
      "submissionsWithPositiveSamples": "1",
      "positiveSamples": "0"
    }
  ]
}
```

The forms engine only repeats single pages, so the entry pages are served by
`ReportEntryPageController` and the report entries page by
`ReportEntriesPageController` (see `src/server/forms/controllers/report-entries.js`
for how entries are kept in form state and validated). A report needs at least
one entry and every entry complete before it can continue or be submitted;
`MAX_ENTRIES` in that module caps how many can be added, at the number of
entry rows the workbook template has (`ENTRY_ROWS`, 50).

Locally, Azurite receives the same blobs under the same `sdo/landingzone`
layout (see `AZURE_*` in `.env.example`); `npm run storage:check` lists them.

### Saved web form reports

The forms engine keeps a journey's answers in the session cache under the
browser's session id, which signing out or in resets, so an upload report
part-way through is lost when the user signs out. A web form report is not:
`src/server/forms/services/report-draft-cache-service.js` is the engine's
`CacheService` with the web form's state keyed by the signed-in person, their
laboratory and the journey instead, the way DEFRA's grants-ui keys form state
by business and grant. One saved report per person per laboratory, kept
until it is submitted, abandoned with **Abort new entry**, replaced with a
new one, or left for `REPORT_DRAFT_TTL` (28 days by default) since it was
last saved; every save starts that time again. It lives in the session cache
(Redis in CDP; memory locally, so a restart drops it). The upload journeys,
whose file is only held in the uploader's staging bucket for so long, keep
the engine's per-session state.

Submission Welcome says nothing of a saved report. Choosing **Submit an
Animal Health Regulations report** there opens "How would you like to
report", which tells a person with a saved report so in a banner, with its
month, how many entries it has and when it was last saved, and offers
**Continue your saved web form report** first: it opens the report entries
page when the report has entries, the first entry page when only the report
date was answered. The web form option becomes **Start a new web form
report**, which asks for confirmation at
`/animal-health-regulations/how-to-report/start-new` before the saved report
is discarded; **Continue saved report** there picks it up instead. The upload
option and **Update your diagnostic tests in use**, which comes last, are
unaffected. Until the pipeline has accepted the lab's latest diagnostic tests
a saved report is not offered (see
[Holding reports back](#holding-reports-back-until-the-tests-are-accepted)).

## Diagnostic tests

Before a lab reports, it gives its laboratory details and defines the
qualifying tests it uses for each pathogen and whether each is UKAS
accredited. Choosing **Submit an Animal Health Regulations report** on
Submission Welcome opens "How would you like to report?"
(`/animal-health-regulations/how-to-report`), whose last option, **Update
your diagnostic tests in use**, goes through `/diagnostic-tests/update` to
`/diagnostic-tests/laboratory-details`, then `/diagnostic-tests` ("Define
your qualifying tests in use"): plain pages served by
`src/server/routes/diagnostic-tests` rather than a forms-engine journey. The
pathogens are the ones of the Animal Health Regulations report; the tests are
those of APHA's "Define diagnostic tests in use" workbook, in its row order,
listed in `src/server/routes/diagnostic-tests/qualifying-tests.js`.

### Laboratory details

The first page ("Laboratory details", `laboratory-details.js` and
`laboratory-details-controller.js`) asks for the lab's address, using the
Design System's [address pattern](https://design-system.service.gov.uk/patterns/addresses/)
(address line 1, address line 2 (optional), town or city, county (optional),
postcode), and its UKAS accreditation number (optional). The reporting person
and the laboratory name are not asked for: they come from the sign-in, as
shown above every page, and go into the record from there.

Answers are trimmed. Address line 1, town or city and postcode are required;
text fields take up to 100 characters; the postcode must be a full UK
postcode and is kept upper case with one space (`SY23 1ND`); the UKAS number,
when given, must be up to 10 digits. Errors are shown in an error summary and
next to their field. Valid answers are kept in the session
(`diagnosticTestsLaboratoryDetails`), with the reference of the lab's latest
submission they would replace, and the user goes on to the tests.
**Back** returns to "How would you like to report?", and the breadcrumbs
place the diagnostic tests pages under the Animal Health Regulations report.

The page starts from what was answered earlier in this update (the user came
back from the tests), otherwise from the lab's latest submitted details (see
the store below), otherwise blank. So that every browser signed in for the
lab shows the same details:

- An update starts at `/diagnostic-tests/update`, from "How would you like to
  report?" and from the "Change" link of an Animal Health Regulations
  report's check your answers. It drops whatever an earlier update left
  unsubmitted in the session, then opens the page.
- Answers given before the lab's latest submission, from this browser or
  another, no longer count: the page starts from that submission instead,
  and the tests page, opened or posted, sends the user back to the page
  rather than replacing a submission they have not seen.

### Qualifying tests

The tests page needs the laboratory details in the session: opened or posted
without them (directly, once the session has expired, or once the lab has
submitted again since they were given) it sends the user to
`/diagnostic-tests/laboratory-details`. Each pathogen is a collapsed accordion
section of checkboxes, one per test. Ticking a test reveals an
**Accreditation** select (Yes, No, Unknown), which must be answered for every
ticked test; at least one test must be ticked. On an error the page comes
back with the sections holding a tick or an error opened. **Go back** returns
to the laboratory details. Once the lab has submitted its tests, the page
opens with those of its latest submission already ticked and their sections
open, so updating them starts from what the lab has now.

**Continue** delivers the declaration the way a report is delivered: the
workbook, filled in from the ticks, is written to the landing zone of the
Azure container as
`landingzone/{referenceNumber}/{referenceNumber}-diagnostic-tests.xlsx`,
then the record below alongside it as
`landingzone/{referenceNumber}/submission.json`
(`src/server/routes/diagnostic-tests/diagnostic-tests-output.js`, reusing the
output service's `uploadSubmissionJson`). The workbook goes first, so a
record is never written without the file it names. Once delivered, it is
kept as just submitted for the lab's submission history, as a report is (see
[Reports just submitted](#reports-just-submitted)). When
`AZURE_STORAGE_ENABLED` is off the submission is only logged
(`Diagnostic tests submission received`). The tests and laboratory details
are then kept as the lab's latest submission, not accepted yet (see
[Lab diagnostic tests store](#lab-diagnostic-tests-store)), the laboratory
details are cleared from the session, and the user is sent to
`/diagnostic-tests/confirmation`, laid out like the report journeys'
confirmation: a "Diagnostic tests submitted" panel with the reference
number, that a "Reportable diseases monthly report" can be submitted once
the tests have been accepted (which usually takes a few minutes), and a link
back to Submission Welcome. The reference is kept in
the session, so refreshing the confirmation still shows it; opening either
page of the journey again ends it. Without one, the confirmation sends the
user to `/diagnostic-tests/laboratory-details`. A failed delivery shows the
error page and keeps nothing.

The workbook is APHA's template
(`src/server/routes/diagnostic-tests/templates/diagnostic-tests-template.xlsx`)
with one row per test: the disease, the test, an **Accreditation** dropdown
and, hidden, a `TRUE`/`FALSE` cell driven by a form-control checkbox. Filling
it means writing that cell and the accreditation for every row and setting
the checkbox's state; a ticked test gets `TRUE` and its accreditation, every
other row `FALSE` and `Not applicable`, which is why the page does not offer
`Not applicable` for a test in use. Spreadsheet libraries drop form controls,
so `diagnostic-tests-workbook.js` edits the workbook's XML parts inside the
zip (with `fflate`, through the helpers of
`src/server/common/helpers/xlsx-template.js`, shared with the Animal Health
Regulations web form workbook) and copies everything else through unchanged,
keeping the template's styles, dropdowns, check formulas and protection
intact. The
catalogue in `qualifying-tests.js` is in the template's row order, and each
test carries its row (`xlsRow`), so the n-th test is written to the n-th test
row of the sheet.

The record follows the shape of `submission.json` with just the fields that
apply: it names the workbook (`fileName`), carries the laboratory details as
one block (a blank optional field is `null`), and one row per ticked test so
the tests can be read without opening the workbook. `reportMonthYear` is the
month the declaration was submitted, written the way a report writes its
month ("November 2026"), taken from the same instant as `submittedAt`:

```json
{
  "referenceNumber": "ABC-DEF-GHJ",
  "form": "diagnostic-tests",
  "processName": "DT",
  "userId": "<Entra object ID>",
  "userEmail": "caroline.ford@apha.gov.uk",
  "organisationId": "Test Lab 1",
  "organisationName": "Test Lab 1",
  "submittedAt": "2026-09-24T14:04:00.000Z",
  "fileName": "ABC-DEF-GHJ-diagnostic-tests.xlsx",
  "reportMonthYear": "September 2026",
  "laboratoryDetails": {
    "reportingPerson": "Caroline Ford",
    "laboratoryName": "TestLab1",
    "addressLine1": "Y Buarth",
    "addressLine2": null,
    "townOrCity": "Aberystwyth",
    "county": "Ceredigion",
    "postcode": "SY23 1ND",
    "ukasAccreditationNumber": "9934"
  },
  "diagnosticTestsData": [
    {
      "pathogen": "Mycoplasma gallisepticum / M. meleagridis",
      "test": "PCR",
      "accreditation": "Yes"
    },
    {
      "pathogen": "Bovine Herpes Virus 1 (BHV-1)",
      "test": "FAT",
      "accreditation": "No"
    }
  ]
}
```

### Holding reports back until the tests are accepted

A lab's first step, once registered, is to give its laboratory details and
define its diagnostic tests, which are submitted together. Animal Health
Regulations reports can only be submitted while the pipeline has accepted
the lab's **latest** diagnostic tests submission: until the first one is
accepted, and again after every update until that update is accepted. A
lab whose latest submission is rejected stays held back until it submits
again and that is accepted. Other report types are not affected.

The gate (`diagnosticTestsStatusOf` in
`src/server/routes/diagnostic-tests/diagnostic-tests-gate.js`, worked out
once per request) puts the lab's latest submission in one of these states:

| Status        | When                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------- |
| `accepted`    | The kept submission is marked accepted, or any row the API returns for it is `Successful` |
| `processing`  | The API returns it as running, or does not return it yet                                  |
| `rejected`    | The API returns it as rejected (and no row of it as accepted)                             |
| `unavailable` | The API cannot be read (fail closed: reports stay held back)                              |
| `not-set-up`  | Nothing is kept for the lab and the API returns no diagnostic tests for it                |

The latest submission is the one kept for the lab in Redis (see
[Lab diagnostic tests store](#lab-diagnostic-tests-store)) or, when none is
kept, the newest the API returns. It is looked up in the API with
`getSubmissionPage` for `DT` (see [Submission history](#submission-history)),
which also places a submission just made on the first page as processing.
The API can list one submission more than once, an earlier row still
`Running` beside a later `Successful` one, so any accepted row counts. Once
accepted, the kept submission is marked so and the API is not asked again
until the lab submits another; every gate check is then a Redis read. While
it is not, How would you like to report and a blocked journey URL each ask
the API (3 to 10 seconds on DEV). With `SUBMISSION_HISTORY_API_ENABLED` off,
as locally, a submission kept for the lab is taken as accepted, so the
service works without the API.

- **Submission Welcome** still offers **Submit an Animal Health Regulations
  report**. A user who only holds Animal Health Regulations, whose lab has
  not submitted its diagnostic tests, is offered just that (no submission
  history yet); once the lab has submitted them, whatever their status, the
  history is offered too, where they are listed. A user who also holds Bat
  rabies keeps Bat rabies and submission history.
- **How would you like to report?** shows a GOV.UK notification banner
  saying why, and offers only **Update your diagnostic tests in use**: no
  upload, no web form, and no saved web form report to continue. Posting any
  of those anyway gets "Select how you would like to report". The banner
  depends on the status:
  - `not-set-up`: "You need to set up your diagnostic tests before you can
    submit a ‘Reportable diseases monthly report’." and to select **Update
    your diagnostic tests in use**.
  - `processing`: "Your diagnostic tests are being processed." and that the
    report can be submitted once they have been accepted, which usually
    takes a few minutes.
  - `rejected`: "Your diagnostic tests could not be accepted." and to select
    **Update your diagnostic tests in use** and submit them again.
  - `unavailable`: "We cannot check your diagnostic tests at the moment."
    and to try again later.

  Once the latest tests are accepted, upload and web form are offered as
  usual, with **Update your diagnostic tests in use** last. The page does
  not refresh itself: reload it to see a change.

- **Journey URLs** opened directly (`/animal-health-regulations`,
  `/animal-health-regulations-web-form`, their pages,
  `/animal-health-regulations/how-to-report/start-new` and the preview routes)
  send the user to `/animal-health-regulations/how-to-report`, which is let
  through. This is the `requireDiagnosticTestsFirst` `onPostAuth` extension,
  which runs after `restrictReportJourneys`, so a user without the role still
  gets `/no-access` first. Because an update holds the whole lab back, a user
  of the lab part-way through an Animal Health Regulations journey when
  someone updates the tests is sent there on their next page.

### Lab diagnostic tests store

`src/server/routes/diagnostic-tests/lab-diagnostic-tests.js` keeps each
lab's latest diagnostic tests submission in the shared server cache (segment
`labDiagnosticTests`; memory locally, Redis on CDP), under the lab's name
(the `organisationId` of its records, as its submission history is asked
for), for a year from when it was last written. Every user of the lab sees
the same, whichever instance serves them:

```json
{
  "referenceNumber": "ABC-DEF-GHJ",
  "submittedAt": "2026-11-30T10:00:00.000Z",
  "accepted": false,
  "tests": { "bhv-fat": "Yes", "mycoplasma-pcr": "Unknown" },
  "laboratoryDetails": { "addressLine1": "Y Buarth", "postcode": "SY23 1ND" }
}
```

- `recordLabDiagnosticTests(request, { submission, selections,
laboratoryDetails })` replaces the lab's record with a submission just
  delivered, not accepted yet, which holds its reports back again. Blank
  laboratory details are left out.
- `markLabDiagnosticTestsAccepted(request, { referenceNumber, submittedAt })`
  marks it accepted, for the gate. Without a record, one is kept for the
  submission the API returned, with no tests or details; when the lab has
  submitted again since, the newer record is left as it is.
- `getLabDiagnosticTestsRecord(request)` resolves to the record, or `null`;
  it is read once per request and memoised on `request.app`.
- `getLabDiagnosticTests(request)` resolves to the tests of the record in
  catalogue order as `{ test, accreditation }` (the shape
  `parseDiagnosticTestsPayload` reads a posted form into), or `null`, for the
  tests page to start from. Tests no longer in the catalogue and
  accreditations no longer offered are dropped.
- `getLabDetails(request)` resolves to the record's laboratory details with
  every field present (`null` where it has no text), or `null`, for the
  laboratory details page to start from. The page validates what it is
  posted, so this is only a starting point.
- `registerLabDiagnosticTestsStore(server)` sets the cache up when the
  diagnostic tests routes are registered.

A failure to read the record is logged as a warning and read as none (the
API still decides the gate); a failure to write it is logged as an error.
The `diagnosticTests` and `laboratoryDetails` cookies earlier versions kept
the tests in are no longer read. To start over locally, restart the service
(the memory cache) or delete the lab's key in Redis.

Tests that open Animal Health Regulations journeys mock the store as holding
an accepted submission with `test-helpers/lab-diagnostic-tests.js`.

**Mapping rows to the catalogue.** `diagnosticTestsData` in the record
carries pathogen and test names. Should the tests ever be read back from the
API rather than the store, the (pathogen, test) pair is unique (several
pathogens share test names such as PCR), so rows can be matched on both.
Better: add each test's stable `key` to the rows of the record (as
`testKey`) so the mapping survives a test being renamed. Not done yet,
because it changes the downstream record.

## Previous submissions

Choosing **View your laboratory submission history** on Submission Welcome
opens `/previous-submissions` ("Previous submissions"), which lists the
lab's reports for each report type the user holds and, for a user who holds
Animal Health Regulations, its diagnostic tests submissions, newest first,
one line each, under the headings **Period**, **Submitted** (DD/MM/YYYY),
**File name**, **Reference**, **Status** and **Actions**. **File name** is
the uploaded file or, for a web form report or the diagnostic tests, the
workbook built from what was typed in (such as
`ABC-DEF-GHJ-2026-06-animal-health-regulations.xlsx` or
`ABC-DEF-GHJ-diagnostic-tests.xlsx`). "Not known" stands in for a period,
date or file name the API does not give; the period of the diagnostic tests
is the month they were submitted. The tables use 16px text and closer
columns so all the columns fit; only a file name too long for the page
wraps. Submissions of a type the user does not hold are not asked for.

- **Bat rabies only:** a single table.
- **Animal Health Regulations held:** GOV.UK tabs, **All submissions** first
  (the only table with a **Type** column, which reads `BR`, `AHR` or `DT`),
  then **Bat rabies** for a user who also holds it, **Reportable diseases
  monthly** and **Diagnostic tests** last. Without JavaScript, or on a small
  screen, the tabs read as a list of links to each section.
- **More than a page:** each table shows `SUBMISSION_HISTORY_API_PAGE_SIZE`
  reports (10) with GOV.UK pagination under it: previous and next only, as
  the API gives no total, so a full page is taken to have another after
  it. A page link reads
  `?type={all or slug}&page={n}#{all or slug}-submissions`, so only that
  tab moves to the page and the tabs open on it; the other tabs show their
  first page. A `type` or `page` that is not one (page 0, a word, past
  10000, an unknown slug) goes back to `/previous-submissions`; a page past
  the last says "There are no reports on this page." and links back.
- **Nothing submitted:** "You have not submitted any reports yet." in place
  of the tables; a tab of a report type with no reports says so for that
  type, and the diagnostic tests tab says "You have not submitted any
  diagnostic tests yet."
- **API unavailable:** the tab whose reports could not be read says "Your
  submissions cannot be shown at the moment. Try again later." rather than
  that there are none; the failure is logged with the gateway's
  `x-correlation-id`.

The radio's hint on Submission Welcome names the newest report of the
report types the user holds ("Last report submitted: Bat rabies report for
February 2026"), asking the API for the first of them, or says "You have
not submitted any reports yet". The diagnostic tests are not reports, so
they are not named there. When the API cannot be read, the option has no
hint. The option is left out while every report type the user holds is held
back and their lab has not submitted its diagnostic tests (see
[Holding reports back](#holding-reports-back-until-the-tests-are-accepted)).

**Status** is a GOV.UK tag: blue **Processing**, green **Accepted** or red
**Rejected**, read from the API's status (see below). A report the lab has
just submitted shows straight away as **Processing**, before the downstream
process has loaded it into the API (see
[Reports just submitted](#reports-just-submitted)). The page does not
refresh itself: reload it to see a change.

A report that a newer report of the same type for the same month has
replaced shows as a yellow **Resubmitted** tag in place of its own status.
The newer report counts once it is processing or accepted; a rejected one
replaced nothing. A report replaced by one on an earlier page is found by
reading the pages before it, up to `SUBMISSION_HISTORY_MAX_SCAN_PAGES`
(see `resubmittedReferencesOf` in
`src/server/routes/previous-submissions/reported-months.js`). The
diagnostic tests are never shown as resubmitted.

**Actions** offers **Resubmit** on accepted and rejected reports that have
not been resubmitted; a report still processing has nothing to resubmit
yet. It opens
`/{slug}/resubmit/{reference}` (see
[Replacing a report](#replacing-a-report)). The diagnostic tests are only
ever submitted through "Update your diagnostic tests in use", so they are
never offered **Resubmit**, and the **Diagnostic tests** tab has no
**Actions** column.

### Replacing a report

A lab has one report per report type per month, so a report for a month
the lab has already reported replaces it. The user is asked to confirm
that first. Diagnostic tests are not covered here: they have their own
update journey.

**From the report date page.** Once the month is saved, on the upload
journeys and the web form alike, `ReportDatePageController` looks for a
report of the type for that month that is still processing or has been
accepted (a rejected report never replaced anything). If it finds one, the
user goes to `/{journey slug}/replace-report`, before the upload page or
the first entry. That page is headed "You have already submitted a report
for August 2026" and names the report's reference and submission date. It
warns that the data in the new report will replace the data in that
report. The two buttons do the following:

- **Continue** records the confirmation in the journey's state as
  `$$__resubmission` (see `src/server/forms/services/resubmission-state.js`).
  Like `$$__savedAt`, it never reaches `submission.json`. The journey then
  goes on: to the upload page, or for the web form to where the report
  picks up, or back to check your answers after a change link. The month is
  not asked about again unless it changes. A confirmation for another month
  is dropped.

While the confirmation holds for the month, the upload page is headed
"Resubmit your report for August 2026" in place of "Upload your report".
An inset reads "This is a resubmission for August 2026. The data in the
file you upload will replace all the data in report {reference}." Once the
month is changed, the page is an ordinary upload again.

- **Cancel** removes the month from the journey's state, keeping any
  entries, and leaves for Submission Welcome. The journey asks for the
  month, and the confirmation, again.

Check your answers runs the same check on submit. A user who reached it
without confirming, by going straight to a later page, is sent back to
the confirmation.

**From the previous submissions page.** `/{slug}/resubmit/{reference}`
shows the same confirmation for the report. Its Back link returns to the
previous submissions page. The reference has to be in the lab's own
history, accepted or rejected, and not replaced by a newer report for its
month, or the page is not found; a history that cannot be read gives a 503. If only a rejected report covers the month,
the page offers to submit it again, without the replacement warning. On
**Continue**, the report is made again the way it was made before. A web
form report is recognised by its workbook's file name
(`{reference}-YYYY-MM-animal-health-regulations.xlsx`).

- **Uploaded report:** the upload journey starts afresh with the month
  already answered, and opens on the upload page, headed as a resubmission
  for that month (see above).
- **Web form report:** the report's entries are read back from
  `{AZURE_BLOB_PREFIX}/{reference}/submission.json` in the Azure container
  (see `src/server/forms/services/previous-web-form-entries.js`). The record
  has to be the lab's AHR web form report. Each entry is validated against
  the entry pages as if typed in again, so an answer the form would now
  refuse is left out and asked for. The entries replace any saved web form
  report (the confirmation says so) with the month already answered. The
  user then goes through every page of every entry in turn, each filled in,
  and on to the report entries page and check your answers. Back from the
  first entry goes to the previous submissions page, not the month. If the
  record cannot be read, the report starts with no entries and the first
  entry page says so.

**Finding the month's report.** The API cannot be asked for one month or one
reference, so `src/server/routes/previous-submissions/reported-months.js`
reads the lab's history of that report type page by page, newest first,
including the reports just submitted. It stops at a match, at the last page,
or after `SUBMISSION_HISTORY_MAX_SCAN_PAGES` pages (20). A month is matched
on its label ("August 2026"). On the report date page, a history that
cannot be read is logged and taken as no clash, so the journey is not
blocked. A month filter on the API would make this a single call.

### Submission history

`src/server/routes/previous-submissions/submission-history.js` answers "what
has this lab submitted?" for the page, Submission Welcome and the
diagnostic tests gate. What can be asked for are the `submissionTypes` of
`src/server/forms/report-types.js`: the report types (`BR`, `AHR`) and
`diagnosticTestsSubmissionType` (`DT`), which is not a report type (it has
no forms-engine journey and no Submission Welcome radio).
`getAllowedSubmissionTypes(user)` in `src/server/auth/report-access.js` is
those the user holds, the diagnostic tests with Animal Health Regulations.

- `getSubmissionPage(request, reportTypes, { page, pageSize })` resolves to
  one page of the lab's submissions of those types, asked for in one call,
  newest first as the API sorts them, as
  `{ submissions, page, totalPages, hasNextPage }`. Each submission is
  `{ referenceNumber, reportType, reportMonthYear, submittedAt, fileName,
status }`, with `reportType` the entry of `submissionTypes`, `submittedAt` an ISO
  timestamp and `status` one of `SUBMISSION_STATUS` (`processing`,
  `accepted`, `rejected`). `totalPages` is null when the API does not give
  a total; a full page is then taken to have another after it. Each page is
  read once per request (memoised on `request.app`); a failure is logged
  and thrown.
- `getLatestSubmission(request, reportTypes)` asks for the first report of
  those types, in one call, and resolves to it, or null.
- With `SUBMISSION_HISTORY_API_ENABLED` off, for a user without a lab or
  without report types, nothing is asked and the history is empty.

The lab is asked for by its name: the `organisationId` written to
`submission.json` (see [Submission output](#submission-output)), "Test Lab
1" for the Entra role `Lab.TestLab1.*`, or the Customer Identity
organisation name. The history is built downstream from those records, so
every report of the lab is listed, whoever submitted it.

### Reports just submitted

The pipeline takes about a minute to load a delivered report or diagnostic
tests declaration into the API. Until it does,
`src/server/routes/previous-submissions/pending-submissions.js` stands in for
it:

- Once a report is delivered to Azure, the output service calls
  `recordPendingSubmission(request, submission)`, as the diagnostic tests
  page does once it has delivered the tests, which keeps
  `{ referenceNumber, processName, reportMonthYear, submittedAt, fileName }`
  under the lab's name (`organisationId`) in the shared server cache
  (segment `pendingSubmissions`; memory locally, Redis on CDP), so every
  user of the lab sees it, whichever instance serves them. The lab keeps
  its 20 latest. A submission that fails to deliver, or any while Azure
  storage is off, is not kept. Showing the diagnostic tests as processing
  does not let the lab report: only the pipeline's acceptance does (see
  [Holding reports back](#holding-reports-back-until-the-tests-are-accepted)).
- `getSubmissionPage` places the lab's reports just submitted, of the report
  types asked for, among the API's rows on the first page by date, as
  **Processing**, unless the API already returns their reference
  (`UploadReferenceNumber`): from then on only the API's row is shown, with
  its own status. When the first page is full, a report just submitted
  that is older than its last row belongs on a later page, where the API
  has it by then, so it is left out; a lab that submits more than a page
  of reports within the hour would otherwise see the oldest twice. So
  **All submissions**, each tab and the Submission Welcome hint show a
  submission the moment it is made, in its place.
- A report is kept for `SUBMISSION_HISTORY_PENDING_TTL_MS` (1 hour) after
  it was submitted, in case the API never returns it. Later pages, the API
  being unavailable or turned off leave the history as the API has it.
- A failure to keep or read them is logged as a warning and otherwise
  ignored.

**Mapping the response.** Each row is a submission in the format the API
team shared (`ROW_FIELDS`), with null or an empty string for a value it
does not have:

| API field               | Read as           | Example                       |
| ----------------------- | ----------------- | ----------------------------- |
| `UploadReferenceNumber` | `referenceNumber` | `MVK-WBM-TLY`                 |
| `SubmissionProcessName` | `reportType`      | `BR` (the registry entry)     |
| `SubmissionMnthYr`      | `reportMonthYear` | `June 2025`                   |
| `SubmissionDate`        | `submittedAt`     | `2026-11-16 10:55:06.2750000` |
| `FileName`              | `fileName`        | `2026-06 bat rabies.xlsx`     |
| `SubmissionStatus`      | `status`          | `Running`, `Successful`       |

`SubmissionDate` is SQL Server `datetime2` text without a zone and is read
as UTC; `Date` alone would read it as local time, an hour out in summer. A
row of a process that was not asked for (such as `DT` on the Bat rabies
tab) or without a reference is dropped. Statuses map by name (`STATUSES_BY_NAME`): `Running`
is **Processing** and `Successful` **Accepted**; `Failed`, rejected and
error are taken as **Rejected**, and pending, queued and the like as
**Processing**. Any other status shows as **Processing** and is logged as
`Unknown submission status, shown as processing`. The other fields
(`FailureReason`, `LaboratoryID` and the rest) are not used.

The API wraps the rows of a page in a list (`[[row, row]]`), answers
`[{}]` when there are none, and gives no total. The `apiRow` fixture in
`submission-history.test.js` follows its format with made-up values.

### Submission history API

`src/server/services/submission-history-api.js` calls the APHA SDO API
(Boomi, over Azure Synapse) on the Defra API gateway:

```text
GET {SUBMISSION_HISTORY_API_URL}?processName=BR,AHR&laboratoryId=Test%20Lab%201&page=1&pageSize=10
Authorization: Bearer {access token}
```

As agreed with the API team: `laboratoryId` is required, so a lab only sees
its own submissions; `processName` takes one or more of `BR`, `AHR` and
`DT`, comma-separated (this service asks for all three); `page` and
`pageSize` page the results, newest first by `SubmissionDate`. Boomi
defaults them to 1 and 10, but they are always sent. The names are case
sensitive. There is no filter by user: the page lists the whole lab's
submissions. The access token comes from the client credentials grant at
`SUBMISSION_HISTORY_API_TOKEN_URL`, is kept in memory and is requested
again a minute before it expires, or after the gateway refuses it (401).
Requests time out after `SUBMISSION_HISTORY_API_TIMEOUT_MS` (15 seconds):
the token takes well under a second, but the DEV API answers in 3 to 5
(up to 10 for `DT`).
Both go through global `fetch`, which uses the CDP proxy with
`NODE_USE_ENV_PROXY=1`. The API answers an error as
`[{ "message", "code", "errors": [{ "code", "message" }] }]`, at times with
a 200 (an empty `processName` does); the client throws it whatever the
status, with its codes and messages, so the page says the submissions
cannot be shown rather than that there are none.

The gateway allows 300 requests a minute. Submission Welcome makes one call
and the page one per tab (four for a user who holds both report types:
all, Bat rabies, Reportable diseases monthly and Diagnostic tests), for some
18 to 20 Bat rabies users, busiest at the start of the month, so the history
is not cached. The diagnostic tests gate asks once per request for a lab
whose latest tests are not accepted yet, and not at all once they are (see
[Holding reports back](#holding-reports-back-until-the-tests-are-accepted)).

DEV environment variables:

```dotenv
SUBMISSION_HISTORY_API_ENABLED=true
SUBMISSION_HISTORY_API_URL=https://dev-api-gateway.azure.defra.cloud/api/aphasdo/v1.0/db/batchsubmissionmessage
SUBMISSION_HISTORY_API_TOKEN_URL=https://login.microsoftonline.com/6f504113-6b64-43f2-ade9-242e05780007/oauth2/v2.0/token
SUBMISSION_HISTORY_API_CLIENT_ID=0cbbcf16-67e3-4a4b-a955-5727ed851329
SUBMISSION_HISTORY_API_SCOPE=api://762b655a-4a52-4478-922a-e59810b883d4/.default
```

`SUBMISSION_HISTORY_API_CLIENT_SECRET` is a secret (see
[DEV secrets](#dev-secrets)); the current one expires on 20 November 2027.
Locally it goes in `.env`, never in source control.

Check the settings with:

```bash
npm run submissions:check                                # "Test Lab 1", BR, AHR and DT, page 1, 2 per page
npm run submissions:check -- "APHA Weybridge" 5 BR,AHR 2 # another lab, 5 per page, those processes, page 2
```

It asks for one page and prints the status, how long it took, the
`x-correlation-id` and a line per row (`SubmissionID`,
`UploadReferenceNumber`, `SubmissionProcessName`, `SubmissionDate`,
`SubmissionStatus`), or the body as the API returned it when it holds no
rows, whether `SUBMISSION_HISTORY_API_ENABLED` is on or not.

**Open with the API team.**

- Each call takes 3 to 5 seconds, which Submission Welcome and the page
  wait for.
- A submission is listed once per pipeline run, as rows with the same
  `UploadReferenceNumber` and their own `SubmissionID`, and an earlier
  `Running` row stays beside a later `Successful` one, so a report can show
  as both **Processing** and **Accepted**.
- Pages overlap: rows with the same `SubmissionDate` (as those repeated rows
  have) come in a different order from one page to the next, so some show
  on two pages and others on none. The sort needs a unique tiebreaker after
  the date: `ORDER BY SubmissionDate DESC, SubmissionID`.
- The status of a failed submission is not known yet: only `Running` and
  `Successful` have been seen.

## CDP proxy

CDP injects its HTTP proxy settings and `NODE_USE_ENV_PROXY=1`. OIDC
discovery, sign-in and token refresh use the Node proxy support. The future
web-identity STS client is configured to use the same proxy.

No proxy configuration is needed when running against the local OIDC stub.

## Useful commands

```bash
npm run dev              # start the app with file watching
npm run auth:stub        # run only the local OIDC provider
npm run docker:up        # start local dependencies
npm run docker:down      # stop local dependencies
npm run submissions:check # ask the submission history API with the .env settings
npm test                 # run tests with coverage
npm run lint             # run JavaScript and SCSS linting
npm run format:check     # check formatting
npm run build:frontend   # build frontend assets
npm start                # run the production build locally
```

## Docker

`npm run docker:up` starts the dependencies used by an app running on the
host. The local OIDC stub advertises `localhost`, so authentication is tested
with `npm run dev` on the host rather than the `your-frontend` Compose service.

Build the development image with:

```bash
docker build --target development --tag apha-sdo-system:development .
```

Build the production image with:

```bash
docker build --tag apha-sdo-system .
```

## Licence

This project is licensed under the
[Open Government Licence v3](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/).
