# Stitchcall engine and CLI

Based on FlowSphere by ymoud (MIT). The original copyright and license are in [LICENSE](LICENSE). This engine extends upstream commit `fbeb724`.

## Start the offline demo

From the repository root, install each component's dependencies once. The command below starts Studio on port 3737 and the ticket API on port 4381.

```powershell
npm.cmd --prefix converter ci
npm.cmd --prefix studio ci
npm.cmd --prefix engine ci
npm.cmd --prefix engine run demo
```

In Studio, import `studio/fixtures/messy.postman_collection.json` with `local.postman_environment.json` from the same folder. Review the warnings, then run the two requests. The first creates ticket 42. The second must send its ID and the returned X-Trace header to read the open ticket. Stop both servers with Ctrl+C.

## Run the engine independently

Use Node.js 18 or later. Run these PowerShell commands from the repository root. The tests start temporary HTTP servers on loopback and close them after each test.

```powershell
Set-Location engine
npm.cmd ci
npm.cmd test
node .\bin\stitchcall.js .\examples\config-simple.json --validate
```

Run a flow file from this directory with the following command.

```powershell
node .\bin\stitchcall.js flow.json --ci --junit results.xml --html results.html
```

CI skips browser launches and rejects interactive prompts. Exit code 0 means success, 1 means a step failed, and 2 means invalid input or a report write error. The engine stops at the first failed step. Reports include steps reached before stopping, including skipped steps. Use separate output paths in existing directories.

## Capture a value

This example expects a local service on port 4000. The first request returns HTTP 201 with a JSON body such as `{"data":{"id":17}}`. The second request uses that ID and expects HTTP 200.

```json
{
  "defaults": { "baseUrl": "http://127.0.0.1:4000" },
  "nodes": [
    {
      "id": "create",
      "method": "POST",
      "url": "/items",
      "validations": [
        { "httpStatusCodeIn": [200, 201] },
        { "jsonpath": ".data.id", "type": "number" }
      ],
      "captures": [{ "name": "itemId", "from": "body", "path": ".data.id" }]
    },
    {
      "id": "read",
      "method": "GET",
      "url": "/items/{{ .captures.itemId }}",
      "validations": [
        { "httpStatusCode": 200 },
        { "header": "content-type", "contains": "application/json" },
        { "responseTimeLessThan": 500 }
      ]
    }
  ]
}
```

Captures commit together after checks pass. Use `from: "header"` with a header name in `header`, or `from: "status"` for the status code. An absent optional capture or unmatched `whenStatus` preserves the previous value. Referencing an unset capture fails the step. Node headers override inherited headers case-insensitively before substitution.

## Connect the converter and Studio

Studio listens on 127.0.0.1. Report destinations are checked before the first request. A JSON null is a present capture value and substitutes as the text `null`. URL substitutions preserve the supplied text. Existing `equals` checks compare text, so use a `type` check alongside them to distinguish numbers and booleans from strings.

Install the converter dependencies in the sibling `converter` directory. Its package entry point must export `convert(collection, { environment })`. Studio loads from `ui/index.html`.

```powershell
node .\bin\stitchcall.js convert collection.json --env environment.json
node .\bin\stitchcall.js studio --no-open --port 3737
```

The convert command prints the complete result. Save its `config` property as the flow file. Open http://127.0.0.1:3737/ for Studio. POST JSON containing `collection` and optional `environment` to `/api/import/postman`. Success returns the complete conversion result. Invalid input returns HTTP 400 with an `error` message.

For single-step execution, send the last successful response's `captures` object with the next `/api/execute-step` request alongside `responses`. Start each run with empty captures. Streaming execution manages captures internally. The offline tests use a substitute converter for the import contract.
