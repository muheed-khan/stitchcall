# Stitchcall Studio

Adapted from [FlowSphere by ymoud](https://github.com/ymoud/flowsphere) under the [MIT license](LICENSE).

## Local demo

From the repository root, install the three packages once and start both servers.

~~~powershell
npm.cmd --prefix converter ci
npm.cmd --prefix studio ci
npm.cmd --prefix engine ci
npm.cmd --prefix engine run demo
~~~

Open http://127.0.0.1:3737 and choose Import a Postman collection. Select fixtures/messy.postman_collection.json and fixtures/local.postman_environment.json from this folder. Use the sample environment because Studio saves the resulting configuration in browser storage.

Choose Review scripts and acknowledge both warnings. The response-time condition and extra scripted request stay out of the flow. Inspect the ticketId and trace fields and confirm the import. Capture names and source types are fixed to preserve downstream links. Body paths and header names remain editable. Run both requests. The second reads ticket 42 using the ID and trace header returned by the first. Check the warning in the flow for the original text and reason.

The clean fixture has no unsupported statements. The saved sample-result.json is a conversion snapshot for tests. Shared scripts list their affected requests. Edit shared checks on the individual nodes after import.

## Verification

From studio, run npm.cmd test with Microsoft Edge installed. For server and CLI checks alone run node --test e2e/chain.test.js. The tests allocate temporary local ports. The browser test blocks HTTPS, uploads both files, checks literal script text, edits a capture and verifies retained warnings. The CLI test compares JUnit case counts with requests received by the mock. Timings measure local import separately from building and laying out the review panel.

For browser checks when localhost is blocked, run `$env:STITCHCALL_OFFLINE="1"; node --test e2e/browser.test.js` in PowerShell. This loads the local screens and converter through Playwright and skips HTTP server verification.
