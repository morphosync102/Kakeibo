---
name: kakeibo-gas
description: Use when changing or deploying the kakeibo Google Apps Script, spreadsheet schema, expense API actions, email imports, fixed costs, or monthly LINE reports.
---

# kakeibo GAS Automation

Use this skill when editing the kakeibo Google Apps Script stored in `gas/コード.js`.
Read `docs/SPECIFICATION.md` before changing an API action, sheet schema, cache behavior,
or deployment flow. That specification is the design source of truth.

## Required Workflow

1. Update `gas/コード.js`; never treat the deployed Apps Script editor as the only source.
2. Preserve source separation (`main` / `yahoo` / `yuki`). Resolve every per-source value through the
   `SOURCES` registry (`getTargetSheets` / `getSourceConfig`); never add an `if (source === 'yahoo') … else main`
   style fallback. An unknown or missing source must throw.
3. Add or update a `test/gas-*.test.mjs` regression test.
4. Clear the affected GAS cache after every successful write.
5. Run `npm test`, `npm run lint`, and `npm run build`.
6. Keep the GAS change backward compatible with the currently deployed UI (old UI + new GAS
   must work). Pushing to `main` (after the user approves the push) runs
   `.github/workflows/deploy.yml`: test → GAS deploy when `gas/` differs from the build the
   live Web App reports (`?action=version`) → verify the new build → Vercel deploy
   (no reviewer on the `production` environment: the push itself is the only approval gate). GAS and UI changes may go in the same push.
7. Keep the line `const GAS_BUILD = 'dev';` exactly as is: the workflow replaces it with the
   commit SHA before `clasp push`.

Manual fallback: `npm run gas:push` / `npm run gas:deploy` (requires `npx clasp login`
and a local `.clasp.json`; the script id is stored only in GitHub Secrets and local
`.clasp.json`, never in the repository). Rollback: `npx clasp deploy -V <previous version>
-i <deploymentId>` (see `docs/SPECIFICATION.md`).

## Sources

Registry: `SOURCES` in `gas/コード.js` (sheets, label, LINE destination property, `requiresActor`).

- `main`: 家庭用 kakeibo
- `yahoo`: 個人用 kakeibo
- `yuki`: Yuki 用 kakeibo. `requiresActor: true`: the Web App serves it only to a verified actor
  (`{ error: 'Forbidden' }` without one, whatever `AUTHZ_ENFORCE` says). Time-driven functions
  (fixed costs, monthly report) and `backfillRowIds` include it.

Adding a source: add a `SOURCES` entry and its own `CATEGORY_GROUPS` group, run `setupSourceSheets()` from the
editor (idempotent; creates only missing sheets with the headers below), and update `docs/SPECIFICATION.md`.

## Actor verification (doGet / doPost)

Order: `key` check → `normalizeSource` → `authorizeDataRequest(params, source)` → action. Nothing is read or
written before all three pass. The proxy sends `actorUserId` / `actorEpoch`; any actor field is trusted only
with a valid `authKey` (`isAuthProxyRequest`: equals Script Property `AUTH_PROXY_SECRET`, PROXY_SECRET also
set), otherwise `Unauthorized`. `key` alone never vouches for an actor: the production `/api/expenses`
proxy forwards browser bodies and re-adds `key`. Errors: `Invalid actor`, `Forbidden` (no actor where one is
required, or source not in the user's `sources`), `SessionRevoked` (unknown / not active / epoch mismatch),
`AuthUnavailable` (`Auth_Users` missing or unreadable: fail closed). `AUTHZ_ENFORCE=1` requires an actor on
every data request; while unset, requests without actor keep working for main / yahoo (current UI).

- The user table is read from `Auth_Users` (columns found by header name; a userId on several rows, valid or
  not, is ignored entirely) through the Script Cache with a generation token like the data lists
  (`kakeibo_auth_users_gen`, table `kakeibo_auth_users_v1_<gen>`, 10 min).
- Contract for every `Auth_Users` write (G3): write under the script lock, then call `clearAuthUsersCache()`
  before releasing it. It flushes, then rotates the generation (never throws; on rotation failure it removes
  the current table), so the next request sees the new epoch / status / sources immediately.
- `updateCategory` writes only `getCategoryUpdateSources(source, actor)` = the source's `CATEGORY_GROUPS`
  group ∩ the actor's sources (no actor: the whole group, i.e. main + yahoo as before), and clears only
  those sources' caches. Never add a write that crosses groups.
- New data actions must take the `actor` passed to `handleWriteAction` into account when they touch more
  than the requested source.

`normalizeSource` maps an absent / empty Web App `source` to `main` for old clients only (doGet/doPost);
internal functions (`getTargetSheets`, `getCacheSourceKey` / `clearCache`, `processFixedCostsForSource`,
`sendMonthlyKakeiboReportForSource`) require an exact registry id and throw otherwise.
`processFixedCosts` / `sendMonthlyKakeiboReports` loop over the registry with a try/catch per source and rethrow
the failed sources at the end. Fixed costs skip a source whose sheets do not exist before taking the lock.

## Auth (users, passkeys, invites)

Contract and error codes: `docs/SPECIFICATION.md` §4 「認証API」. Rules when changing it:

- GAS never verifies WebAuthn signatures; Next.js sends verified results. GAS enforces one-time invites,
  one-time challenges (`recordChallengeOnce`, Script Cache 5 min, inside the lock), epochs and user status.
- Auth actions (`AUTH_ACTIONS`) are dispatched in `doPost` before source validation and need `key` AND
  `authKey` (`isAuthProxyRequest`); otherwise `Unauthorized` without reading anything. Only the new
  `/api/auth/*` routes send `authKey`. Unexpected exceptions return only `AuthError`. Never log `authKey`.
- `addUser` is idempotent (same name, role, sources, homeSource -> existing userId).
- No Web action may act on another user. Invites, user changes and other users' passkeys are editor
  functions (`setupAuthSheets`, `addUser`, `disableUser`, `bumpEpoch`, `createInvite`, `revokeCredential`,
  `listUsers`, plus argument-free wrappers such as `addYukiUser` / `createAdminRecoveryInvite`).
- Every auth write runs under the script lock and re-reads the sheets inside it. After writing
  `Auth_Users` call `clearAuthUsersCache()` before the lock is released. Changing a user's access
  (revocation, disable) must bump the epoch.
- After a passkey was added (invite or `authAddCredential`), `notifyPasskeyAdded` pushes a notice to the user's own linked
  LINE destination: outside the script lock, never throwing, never changing the response, logging fixed words only.
- Store only the SHA-256 of invite tokens; the invite URL goes to the execution log only (`APP_ORIGIN`).
  Never log tokens, token hashes, the proxy key or public keys.
- Nothing written to `Auth_*` may start with `= + - @`: validate free text (`validateSheetText`) and store
  base64url values with the `b64u:` prefix (`toSheetBase64Url`).
- Random values come from `newRandomBytes()` (SHA-256 over 4 UUIDs + time + Math.random), because
  `Utilities.getUuid()` is not documented as cryptographically secure.
- LINE linking (`authCreateLineLinkCode` / `authLinkLine` / `authGetLineLinkCandidate` / `authConfirmLineLink`,
  sheet `Auth_LineLinks`): only a `lineOptional` source the actor owns can be linked (checked at code creation
  and again at confirmation), so main / yahoo destinations can never be set from the Web. Only the user's
  `confirm` writes the destination property. Failures are counted per LINE userId (3 in 10 min blocks that
  LINE user only); rate limits 5 per LINE user and 20 overall per 10 min (Script Cache, fail closed). Never
  log or store the code, LINE userId (cache keys use its hash), display name or channel token.

## Spreadsheet

The spreadsheet ID is configured through the GAS Script Property `SHEET_ID`. Do not store the real ID in this skill; use `<SPREADSHEET_ID>` in documentation.

### main sheets

- `Data`
- `Config`
- `Fixed`

### yahoo sheets

- `Yahoo_Data`
- `Yahoo_Config`
- `Yahoo_Fixed`

### yuki sheets

- `Yuki_Data`
- `Yuki_Config`
- `Yuki_Fixed`

Created by `setupSourceSheets()` / `setupSourceSheets('yuki')` (Yuki_Data already has the H1 `RowId` header).

### Config / Yahoo_Config / Yuki_Config columns

- A: 支払い先
- B: 分類

### Fixed / Yahoo_Fixed / Yuki_Fixed columns

- A: Type
- B: Name
- C: Amount
- D: Day
- E: Category
- F: Months (optional, plain text such as `6,12`; read only when F1 is `Months`; empty = every month).
  `addFixedCost` writes the F1 header itself when needed. A fixed-cost name must be unique per source
  (`Duplicate name`), because the id `fixed_<YYYYMM>_<name>_<source>` is derived from it and is kept as is.

### Data / Yahoo_Data / Yuki_Data columns

- A: Date
- B: Merchant
- C: Amount
- D: Category
- E: MessageId
- F: Timestamp
- G: Type
- H: RowId (UUID value, unique per row; assigned on every insert path; `backfillRowIds()` fills old rows).
  Only UUID-shaped values count as RowIds; anything else in H (e.g. a manual note) is ignored and the
  row is matched the legacy way.

RowId maintenance:

- After adding rows to Data / Yahoo_Data by hand, run `backfillRowIds()` again from the editor.
- When copying/pasting rows in the sheet, clear column H of the pasted rows first (a duplicated RowId makes
  the copies uneditable), then run `backfillRowIds()` again.
- If column H is already used for something else, `backfillRowIds()` aborts without writing to either
  sheet (the error names the sheet and the count only). Move the existing H contents to another column,
  then run it again.

For aggregation, treat `Type === "Income"` as income and all other rows as expenses. If `Category` is empty, use `未分類`.

MessageId is not guaranteed to be unique because one email can produce multiple transaction
rows. Single-row mutations (`updateTransactionDate`, `updateTransaction`, `deleteTransaction`)
therefore match date, merchant, and amount in addition to the id. `deleteTransaction` keeps a
legacy id-only first-match fallback for old clients; new callers must send the strict fields.
When the request also carries `rowId`, the row with that RowId is used only if the strict fields
match too (otherwise `Transaction not found`); an unknown rowId falls back to rows without a RowId.
Never insert columns before H: code depends on column numbers (G = Type).

## API Actions

- GET default: read transactions
- GET `getFixedCosts`: read fixed costs
- GET `version`: `{ build }` only (commit SHA stamped by the deploy workflow, `dev` otherwise); authenticated
- POST `addTransaction`
- POST `deleteTransaction` (strict match with date/merchant/amount; id-only falls back to legacy first match)
- POST `updateTransactionDate`
- POST `updateTransaction` (strict match; updates amount/merchant/category on one row)
- POST `updateCategory` (category group of the source ∩ the actor's sources; see Actor verification)
- POST `addFixedCost`
- POST `deleteFixedCost`
- POST auth actions (no source): `authGetAdminUser`, `authPeekInvite`, `authConsumeInviteAndAddCredential`,
  `authAddCredential`, `authGetCredential`, `authRecordCredentialUse`, `authListCredentials`,
  `authRevokeCredential`, `authBumpEpoch`, `authCreateLineLinkCode`, `authLinkLine`,
  `authGetLineLinkCandidate`, `authConfirmLineLink` (see Auth)
- POST `ingestEmail` (relay script only; `INGEST_SECRET`, not `key`; see Email Imports)

When adding or changing an action, update the caller, GAS implementation, tests, and
`docs/SPECIFICATION.md` together.

## Monthly LINE Reports

GAS sends previous-month reports for every registry source on a monthly Apps Script trigger:

- Trigger function: `sendMonthlyKakeiboReports`
- Schedule: every month on the 10th at 09:00
- Period: previous calendar month
- Manual test functions:
  - `testSendMonthlyKakeiboReports()`
  - `testSendMonthlyKakeiboReportMain()`
  - `testSendMonthlyKakeiboReportYahoo()`

Report content:

- Target month
- Income total and previous-month difference
- Expense total and previous-month difference
- Balance and previous-month difference
- Expense totals by category and category previous-month difference
- Top 5 high expense rows, expense only, sorted by amount descending

## Email Imports

`runEmailExtraction()` imports card notification emails into the spreadsheet:

- Rakuten card emails go to `Data`.
- Vpass / Olive emails go to `Yahoo_Data`.
- JCB shopping notification emails from `mail@qa.jcb.co.jp` go to `Yahoo_Data`.
- Dedupe (`appendImportedRowsLocked`): MessageId in column E of the target sheet OR recorded for the same source in
  `Import_Log` (source, id, processedAt; created on first use under the lock). Every id that became a row is
  logged (after the Data write succeeds), so a row the user deleted is not re-imported (IMPROVEMENTS 4-3). The Vpass
  re-import and its preview skip logged ids too. Fixed costs log their uniqueId there too and keep the last processed
  day in Script Property `FIXED_COSTS_DONE_<SOURCE>` (a run handles only the days after it, up to today).
  `ingestEmail` passes `{skipImportLog: true}` (its record is `Ingest_Log`).

Vpass (三井住友カード / Olive, `statement@vpass.ne.jp`) parser: `parseVpassEmail(body)` = the 2025-03+ format
(`parseVpassBody`, pure: "ご利用日時：" blocks, any line layout, `|` / tag leftovers / NBSP / full-width spaces and
digits tolerated, several transactions per mail, date part only as `YYYY/MM/DD`, usage-type suffix such as `（買物）`
removed so merchants match the old format) falling back to the old format (`parseOliveBody`, "◇利用日："). Keep
`parseVpassBody` / `parseVpassBodyDetailed` (same items plus the layout as counts/flags) free of Apps Script services
(every parser may be selected by `ingestEmail`). Editor functions, in this order:
`debugRecentVpassParse()` (newest 20 threads, totals only; "nothing read" and "to CHECK" must be 0;
`debugLatestVpassParse()` shows the layout of the newest mail) → `previewVpassReimport202503()` (dry run, no lock,
no write) → `reimportVpassSince202503()` (= `reimportVpassSince('2025/03/01')`: page by page under the lock;
MessageId dedup, so re-running adds nothing; a transaction whose date and amount equal a row NOT imported from a
mail (MessageId neither a Gmail hex id nor `gm_…`: `manual_…`, `fixed_…`, empty; income rows excluded) is skipped, one to one,
merchant ignored; stops after ~4.5 min, run again to continue). Never log mail bodies, merchants or amounts.
Routing is by sender only and every notice in the admin's Gmail goes to the admin's kakeibo: never forward
another person's card notices to the admin's Gmail (they arrive through `ingestEmail` instead).

JCB parser fields:

- `【ご利用日時(日本時間)】` -> Date
- `【ご利用金額】` -> Amount
- `【ご利用先】` -> Merchant

### Card notices from the relay script (`ingestEmail`)

Contract: `docs/SPECIFICATION.md` §5 「カード通知の受け付け」; design `docs/design/2026-11-yuki-phase2-card-import.md` §5.

- `doPost` dispatches `action: 'ingestEmail'` right after the LINE webhook check and BEFORE the `key` check
  (`handleIngestEmail`). It is authenticated only by `ingestKey` == Script Property `INGEST_SECRET` (unset -> always
  `Unauthorized`); `key` / `authKey` never open it and `ingestKey` never opens anything else. Never add it to
  `WRITE_ACTIONS` (the browser proxy must not be able to forward it).
- Sources: `INGEST_SOURCES` (`yuki` only). The parser is a setting, not code: Script Property
  `INGEST_PARSER_<SOURCE>` names a key of `INGEST_PARSERS` (`rakuten` / `vpass` / `jcb`); unset or unknown ->
  `Forbidden`. Never write which card issuer a user has (or their sender address / subject) in the repository.
- Append only, under the script lock: `Ingest_Log` (`setupIngestSheet()`) is checked first so a deleted row is never
  revived (an id logged as `noItems` is read again and its log row rewritten in place; never delete `added` rows); rows get MessageId `gm_` + the first 32 hex digits of the id and a RowId; only the target source's
  cache is cleared. `dryRun` writes nothing.
- Matching against hand-entered rows is off unless Script Property `INGEST_MANUAL_MATCH_UNTIL_<SOURCE>` (`YYYY/MM/DD`) is set;
  then transactions up to that date are matched one to one (date and amount) and the used RowIds kept in `Ingest_Log.matchedRowIds`.
- Rate limit 60 per 10 min per source (Script Cache).
- Logs: result codes and counts only (never subject, body, merchant, amount, id or secret).
- The relay itself (`relay/`) is a separate Apps Script in the user's account, deployed with clasp by the setup guide
  `docs/guides/card-import-setup.md`; the deploy workflow never touches it.

## LINE Messaging API

Use the LINE Messaging API Push endpoint:

- URL: `https://api.line.me/v2/bot/message/push`
- `main` destination: `LINE_DESTINATION_MAIN` groupId
- `yahoo` destination: `LINE_DESTINATION_YAHOO` userId
- `yuki` destination: `LINE_DESTINATION_YUKI` userId (optional; set by LINE linking, design G4)

An unset destination is a failure for `main` / `yahoo` (`Missing Script Property`; the other sources are
still sent, then the run throws naming the failed source). Only a `lineOptional` source (`yuki`) is skipped
with a warning while its property is unset. A report is never sent to another source's destination.

Script Properties required:

- `SHEET_ID`
- `LINE_CHANNEL_ACCESS_TOKEN`
- `LINE_DESTINATION_MAIN`
- `LINE_DESTINATION_YAHOO`
- `LINE_DESTINATION_YUKI` (optional until Yuki links LINE)
- `PROXY_SECRET` (required: shared secret checked as `key`; must equal Vercel `GAS_PROXY_SECRET`. Unset -> every
  Web App request except the LINE webhook and `ingestEmail` is `Unauthorized`, including `?action=version`)
- `AUTH_PROXY_SECRET` (a different value from `PROXY_SECRET`; checked as `authKey`; must equal Vercel
  `GAS_AUTH_PROXY_SECRET`; required for auth actions and any request carrying an actor; set it after the
  GAS push, old proxies never send `authKey`)
- `AUTHZ_ENFORCE` (optional, not secret: `1` requires an actor on every data request)
- `APP_ORIGIN` (not secret: `https://<domain>` without a path; required by `createInvite`)
- `INGEST_SECRET` (random letters/digits, 32-128; a different value from the proxy secrets; the user types the same
  value into the relay's settings form; unset -> `ingestEmail` refused)
- `INGEST_PARSER_YUKI` / `INGEST_SUBJECT_INCLUDES_YUKI` (user-specific values: never in the repository)
- `INGEST_MANUAL_MATCH_UNTIL_YUKI` (optional, not secret: last transaction date matched against hand-entered rows; unset = off)

Never store these values in the repository, project skills, tests, or documentation:

- Spreadsheet ID actual value
- LINE Channel Access Token
- LINE userId / groupId actual values
- Real transaction details
- App password
