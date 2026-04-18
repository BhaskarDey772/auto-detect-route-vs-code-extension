# Technical Documentation — Auto Detect Route

## Architecture overview

```
VS Code Extension Host (Node.js)
│
├── extension.ts          Activation, command registration, wiring
├── routeScanner.ts       AST parsing + cross-file prefix resolution
├── routeProvider.ts      VS Code TreeDataProvider (sidebar)
├── requestPanel.ts       Webview panel manager (request/response UI)
├── variablePanel.ts      Webview panel manager (variable editor)
├── variableStore.ts      Variable persistence + {{}} substitution
├── httpClient.ts         HTTP request sender (Node http/https)
├── fileWatcher.ts        FileSystemWatcher + debounce
└── configManager.ts      VS Code settings wrapper

Webview sandbox (browser context, sandboxed)
├── webview/index.html    Request panel HTML template
├── webview/panel.js      Request panel logic (vanilla JS)
├── webview/panel.css     Request panel styles
├── webview/variables.html  Variable editor HTML template
├── webview/variables.js    Variable editor logic
└── webview/variables.css   Variable editor styles
```

The extension host and each webview communicate exclusively via `postMessage` / `onDidReceiveMessage`. The webview has no direct access to the filesystem, Node.js APIs, or VS Code internals.

---

## Route scanning

### Overview

Route detection runs in three passes over the workspace source files.

```
Pass 1: analyzeFile()     — AST parse each .js/.ts file → FileAnalysis
Pass 2: buildModuleGraph  — find which files are mounted into others
Pass 3: DFS               — walk from root files, accumulate prefix stack
```

### Pass 1: Per-file AST analysis (`analyzeFile`)

Uses `@typescript-eslint/typescript-estree` to parse each file into an ESTree-compatible AST. The visitor extracts six patterns:

| Pattern | Code example | Extracted as |
|---|---|---|
| A — HTTP route | `app.get('/path', h)` | `RawRoute` |
| B — Router creation | `const r = express.Router()` | adds `r` to `routerVars` |
| C — Mount with prefix | `app.use('/api', r)` | `MountPoint` |
| D — CJS import | `const x = require('./routes/x')` | `localVarToRequirePath` |
| E — CJS export | `module.exports = router` | `exportedVar` |
| F — Chained route | `router.route('/p').get(h).post(h)` | two `RawRoute`s |

ES module variants (`import`/`export default`) are handled alongside their CJS equivalents.

Dynamic paths (template literals, variables) are intentionally skipped — only static string literals are extracted.

**`FileAnalysis` structure:**
```typescript
interface FileAnalysis {
  routerVars: Set<string>;              // vars bound to express.Router()
  rawRoutes: RawRoute[];                // route calls found in this file
  mountPoints: MountPoint[];            // .use() calls found in this file
  localVarToRequirePath: Map<string, string>; // require/import mappings
  exportedVar: string | null;           // module.exports / export default
}
```

### Pass 2: Module graph

After all files are analysed, the scanner identifies which files are **mounted** by other files. A file with no incoming mount edges is a **root file** (entry point).

Root detection heuristics (in order):
1. Files not mounted by any other file in the scanned set
2. Named `app.js`, `app.ts`, `server.js`, `server.ts`, `index.js`, `index.ts` at workspace root

### Pass 3: DFS with prefix accumulation

Starting from each root file, the scanner walks the mount graph depth-first, accumulating a prefix stack:

```
resolveFromFile(file, prefixStack, visited):
  for each rawRoute in file:
    emit DetectedRoute { fullPath = normalize(prefixStack + rawRoute.path) }
  for each mountPoint in file:
    childFile = resolve(mountPoint)
    resolveFromFile(childFile, prefixStack + mountPoint.prefix, visited)
  visited.delete(file)   // backtrack — allows same file from different roots
```

**Path normalisation** collapses duplicate slashes and ensures a single leading slash:
```
normalize(["/v1", "/auth", "/login"]) → "/v1/auth/login"
normalize(["", "/health"])            → "/health"
```

**Cycle guard**: the `visited` set prevents infinite loops in circular `require()` graphs. It uses backtracking (add on enter, delete on exit) rather than copying, so it costs O(depth) not O(depth²).

### Incremental scanning (mtime cache)

Every `FileAnalysis` result is cached alongside the file's `mtime`. On subsequent scans triggered by `FileSystemWatcher`, only files whose `mtime` has changed are re-parsed. Unchanged files reuse the cached result, making repeated scans fast on large codebases.

```
if (mtime === cachedMtime) → skip re-parse, reuse FileAnalysis
else                       → readFile + analyzeFile + update cache
```

### Safety guards

| Guard | Value | Purpose |
|---|---|---|
| Max file size | 512 KB | Skip minified/bundled files |
| Max files | 500 | Cap scan time on large monorepos |
| Sensitive file check | see below | Never read secret files |
| Minified filename patterns | `.min.js`, `.bundle.js`, etc. | Skip generated output |

**Sensitive file exclusion** — two layers:

1. **Glob exclusion** in `vscode.workspace.findFiles` (never returned by VS Code)
2. **`isSensitiveFile()` check** before any `fs.readFile` call (defence-in-depth)

`isSensitiveFile` rejects files if:
- Basename exactly matches a known sensitive name (`.env`, `id_rsa`, `credentials.json`, …)
- File extension matches a known key/cert extension (`.pem`, `.key`, `.p12`, `.crt`, …)
- Any directory segment in the path matches a sensitive folder (`.ssh`, `.aws`, `.secrets`, …)

---

## Webview architecture

### Security model

Each webview is created with a strict Content Security Policy:

```
default-src 'none';
style-src   'nonce-{random}';
script-src  'nonce-{random}';
```

- No inline scripts or styles without the per-panel nonce
- No external network access from the webview
- No `eval`, no `data:` URIs
- `localResourceRoots` restricted to the `webview/` directory only

### Message protocol

All communication between the extension host and webview uses typed messages defined in `types.ts`:

**Extension → Request panel webview:**

| Message type | Payload | Trigger |
|---|---|---|
| `loadRoute` | `DetectedRoute`, `baseUrl`, saved state | User clicks a route |
| `response` | `HttpResponse` | HTTP request completes |
| `error` | `string` | HTTP request fails |
| `loading` | — | Request in flight |
| `routesUpdated` | `count: number` | File watcher rescanned routes |
| `variablesChanged` | `Variable[]` | Variable editor saved changes |

**Request panel webview → Extension:**

| Message type | Payload | Trigger |
|---|---|---|
| `sendRequest` | `RequestState` | User clicks Send |
| `saveState` | `routeId`, `PersistedRouteState` | Any form field changes (debounced 400ms) |
| `openFile` | `file`, `line` | User clicks Go to Source |

**Extension → Variable editor webview:**

| Message type | Payload |
|---|---|
| `loadVariables` | `Variable[]` |

**Variable editor webview → Extension:**

| Message type | Payload |
|---|---|
| `saveVariables` | `Variable[]` |

---

## Variable substitution

### Storage

Variables are stored in `vscode.ExtensionContext.globalState` under the key `autoDetectRoute.variables` as a `Variable[]` array:

```typescript
interface Variable {
  name: string;    // e.g. "AUTH_TOKEN"
  value: string;   // e.g. "Bearer eyJ..."
  enabled: boolean;
}
```

Maximum 200 stored variables (enforced in `requestPanel.ts`).

### Substitution engine (`variableStore.ts`)

`VariableStore.substitute(text)` replaces all `{{VAR_NAME}}` occurrences in a string:

```typescript
// Pattern: /\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g
substitute("Bearer {{AUTH_TOKEN}}")
// → "Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."
```

Unresolved variables (not defined or disabled) are left as-is.

### Substitution points in `httpClient.ts`

Before building the URL or sending the request, variables are substituted in:
1. `baseUrl` — `{{BASE_URL}}` → `http://localhost:3000`
2. Path param values — `:id` filled with `{{USER_ID}}`
3. Query param keys and values
4. Header keys and values
5. Request body string

Substitution happens **in the extension host**, not the webview, so actual secret values never need to be stored in the webview context.

### Client-side preview substitution

The request panel webview also performs `{{}}` substitution locally (using the variable list sent via `variablesChanged`) to show the resolved URL in real-time. This is preview-only — the actual request always uses the extension host substitution as the source of truth.

---

## HTTP client

### Why in the extension host, not the webview

Webview `fetch()` is subject to CORS restrictions and cannot reliably reach `localhost` in all VS Code configurations. The extension host has unrestricted Node.js `http`/`https` access, making it the correct layer for sending requests.

### Request flow

```
User clicks Send
  → webview collects RequestState
  → postMessage { type: 'sendRequest', state }
  → extension host receives message
  → variableStore.substitute() applied to all fields
  → sendHttpRequest(state, variableStore)
      → build URL (validate protocol = http|https only)
      → strip \r\n from header names/values (injection guard)
      → stream response, cap at 10 MB
      → parse JSON if Content-Type: application/json
  → postMessage { type: 'response', response }
  → webview renders status + body
```

### Security controls in `httpClient.ts`

| Control | Detail |
|---|---|
| Protocol allowlist | Only `http:` and `https:` — rejects `file://`, `ftp://`, etc. |
| Header injection guard | Strip `\r` and `\n` from all header names and values |
| Response size cap | Buffer limit 10 MB — response is truncated, not crashed |
| Request timeout | 30 seconds, then `req.destroy()` |
| Param count cap | Max 50 headers and 50 query params (guards malformed webview messages) |

---

## State persistence

### Route form state

Each route's form state (headers, body, query params, `bodyEnabled`) is saved to `globalState` with key `autoDetectRoute.routeState.{routeId}`. The `routeId` is a SHA-1 hash of `method + path + sourceFile`, making it stable across restarts as long as the route doesn't move.

Save is debounced 400ms after any field change to avoid excessive `globalState` writes.

Maximum 200 persisted route states. When the limit is reached, the oldest entry is evicted (FIFO).

### Variable state

Variables are persisted to `globalState` under `autoDetectRoute.variables`. They are loaded once at startup, cached in `VariableStore`, and written on every save from the variable editor.

---

## File watcher

`FileWatcher` wraps `vscode.workspace.createFileSystemWatcher` watching `**/*.{js,ts,mjs,cjs}`. Events are debounced 800ms before triggering a rescan. VS Code's built-in watcher automatically respects `files.watcherExclude` workspace settings, so it cooperates with existing developer tooling without extra configuration.

After each rescan:
1. `RouteProvider.refresh()` fires `onDidChangeTreeData` → sidebar re-renders
2. `RequestPanelManager.notifyRoutesUpdated(count)` sends `routesUpdated` to any open request panel → banner appears

---

## Build system

### TypeScript compilation

```
tsc -p ./
```

`tsconfig.json` targets ES2020, CommonJS modules, outputs to `out/`. No bundler (webpack/esbuild) is used. The webview scripts are vanilla ES5-compatible JavaScript and do not require compilation.

### Packaging

```
vsce package
```

Produces `auto-detect-route-{version}.vsix` containing:
- `out/` — compiled extension host JS
- `webview/` — HTML, JS, CSS for both panels
- `node_modules/` — runtime dependency (`@typescript-eslint/typescript-estree` and its transitive deps)
- `media/` — sidebar icon SVG

The `typescript` package (a transitive dependency of `typescript-estree`) contributes ~22 MB to the bundle. This is the primary size driver.

---

## Key design decisions

### Single active request panel (not one per route)

The request panel behaves like VS Code's Markdown Preview — a single panel is reused. When a new route is clicked, `panel.reveal()` is called and a `loadRoute` message is sent. This avoids panel sprawl in editors where developers click through many routes quickly.

### AST library choice: `@typescript-eslint/typescript-estree`

Chosen over `@babel/parser` because:
- Handles both JS and TS natively without preset switching
- ESTree-compatible AST works with standard tooling
- `tolerant: true` continues parsing past syntax errors
- Better TypeScript type coverage for AST node types

### HTTP in extension host, not webview

All HTTP requests run in the extension host (Node.js) to avoid CORS restrictions. The webview sends `RequestState` to the host, the host sends back `HttpResponse`. Secret variable values are substituted in the host and never appear in the webview DOM.
