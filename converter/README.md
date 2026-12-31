# Stitchcall converter

Turns a Postman collection into a Stitchcall flow. Script lines become no-code steps. Every line that could not be converted is listed with a plain-English reason. Nothing is dropped silently.

Used by the engine and Studio, or on its own.

Scripts are only parsed into a syntax tree (with `acorn`). They are never executed.

## Run it

Use Node.js 18 or later. From the repository root in PowerShell:

```powershell
Set-Location converter
npm.cmd ci
npm.cmd test
node .\bin\convert.js .\test\fixtures\shop.postman_collection.json --env .\test\fixtures\shop.postman_environment.json --out flow.json --report report.json
```

- `--env` reads variable values from a Postman environment file.
- `--out` writes the flow config. `--report` writes the conversion report.
- With neither, the full result is printed.
- Exit code 0 means converted, even when some lines were not. Exit code 2 means the input was not a Postman v2.x collection or a file could not be read.

## Use it from code

```js
const { convert } = require('../converter');
const result = convert(collection, { environment }); // environment is optional
```

`convert` throws only when the input is not a Postman v2.x collection. The error has `code === 'INVALID_COLLECTION'` and a message that can be shown to the user. A script it cannot read is reported, not thrown.

## What the result contains

| Field | Meaning |
|---|---|
| `config` | The flow: `variables` and `nodes`. |
| `report.summary` | Counts: `statements`, `converted`, `partial`, `notConverted`, `ignored`, `notices`. |
| `report.items` | One entry per script statement, with its line, original text, status, kind, target and reason. |
| `report.notices` | Findings that do not come from one script line: auth, request body, variables, missing status check. |
| `report.variables` | Each Postman variable: which steps set it, which use it, and how it was resolved. |

Every `partial` and `notConverted` item, and every notice, is also copied into that step's `importNotes`.

### Additions to Contract 2

These fields are extra. Nothing in the contract was removed or renamed.

- `report.notices[]`: `{ nodeId, requestName, status, kind, source, reason }`.
- `report.summary.notices`: the number of notices.
- Items from collection or folder scripts have `nodeId: null` and `requestName: null`, plus `scopeName` and `appliesTo` (the list of step ids the script runs for). They are reported once, not once per request.
- `report.variables[].flowName`: the name used in the flow. It differs from `name` when the Postman name has characters the engine does not allow.
- `report.variables[].usedBeforeSet`: `true` when a step uses a saved value before any step saves it.
- `importNotes[]` entries also carry `kind`, `scope`, `scriptType` and `line`.

## Rules the converter follows

- A saved value inside `if (pm.response.code === 201)` becomes a capture with `whenStatus: 201`.
- Anything inside any other condition, loop or try block is `notConverted`. It never runs unconditionally and never creates a capture. This includes `if (json.token) { ... }`: Postman skips zero, false and empty values there, and a capture cannot.
- The step that saves a token never inherits a shared auth header that needs that token.
- Basic authorization is encoded at import time, so it only works with fixed values. If the username or password is saved from a response, the step gets no Authorization header and a note says so.
- A request with no checks at all is flagged, because the engine then expects status 200. With any check present the status is unconstrained, as in Postman.
- A check that a field equals a number or true/false also checks the type, because the engine compares "equals" as text and would otherwise accept "7" for 7.
- A fixed value set by a script becomes a flow variable only when it is set to one value and is not also saved from a response.

## Known limits

- Multipart form bodies and file uploads are not converted.
- OAuth 2, AWS, Digest, Hawk and NTLM authorization are not converted.
- Postman generated data such as `{{$randomInt}}` is left as written and flagged. Only `{{$guid}}`, `{{$randomUUID}}` and `{{$timestamp}}` map to engine features.
- Checks on values worked out by JavaScript (sums, dates, signatures, regular expressions) are flagged.
- Body field names that contain a dot cannot be addressed by the engine, so checks on them are flagged.

## Tests

`npm.cmd test` runs 132 tests. Four of them run converted flows on the real engine in `../engine` against a local test server; they are skipped when that folder or its dependencies are missing.

## Flow editor

`studio/` holds the Stitchcall Studio flow editor (`flow.js`), its logic without page code (`model.js`) and the kit every screen shares (`ui.js`, `ui.css`, `fonts/`). The server in `engine` serves it at `/flow/`. It needs no internet. `npm test` includes a browser test that drives the editor in Microsoft Edge and uses `playwright-core` from `studio/node_modules`.
