# Stitchcall

Chain API calls without writing scripts. Stitchcall Studio runs requests in order, saves values from one response and uses them in the next, and checks the results. It also turns a Postman collection's scripts into no-code steps and lists every line it could not convert.

![The flow editor after a passing run](docs/flow-editor.png)

## Try it

You need Node.js 18 or later. Run these from this folder:

```powershell
npm.cmd --prefix converter ci
npm.cmd --prefix engine ci
npm.cmd --prefix engine run demo
```

On macOS or Linux, use `npm` in place of `npm.cmd`. Studio opens at http://127.0.0.1:3737 with a small sample API beside it. Choose **Import a Postman collection** and pick `messy.postman_collection.json` and `local.postman_environment.json` from `studio/fixtures`.

Studio runs on your own computer and loads nothing from the internet. Your flow is stored in the browser, including any passwords or tokens you type into it.

## Run a flow in CI

```powershell
node engine/bin/stitchcall.js flow.json --ci --junit results.xml --html results.html
```

The exit code is 0 when every step passes, 1 when a step fails, and 2 for invalid input or a report that could not be written.

## What is inside

| Folder | Contents |
|---|---|
| `engine/` | Command line tool, local server and Start screen |
| `converter/` | Postman script converter and the flow editor |
| `studio/` | Import screen, step templates, sample API and end-to-end tests |

## Tests

The browser tests need Microsoft Edge.

```powershell
npm.cmd --prefix studio ci
npm.cmd --prefix converter test
npm.cmd --prefix engine test
npm.cmd --prefix studio test
```

## Credits

The engine is based on [FlowSphere](https://github.com/ymoud/flowsphere) by ymoud, used under the [MIT license](LICENSE). Inter, JetBrains Mono and Space Grotesk are included under the SIL Open Font License; their license files are in `converter/studio/fonts`.
