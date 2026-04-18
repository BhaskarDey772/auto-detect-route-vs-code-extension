# Auto Detect Route

A VS Code extension that automatically discovers Express.js API routes from your Node.js codebase and lets you test them directly in the editor — like an embedded Postman, with zero manual setup.

---

## Features

### Automatic route discovery
- Scans your workspace for Express routes (`app.get`, `router.post`, etc.)
- Resolves nested router prefixes across files: `app.use('/api', router)` → `/api/users`
- Supports `GET`, `POST`, `PUT`, `PATCH`, `DELETE`
- Handles CommonJS (`require`) and ES Modules (`import`)
- Auto-refreshes when you save a file — new routes appear instantly

### In-editor request panel
- Click any route in the sidebar → a request panel opens beside your code
- Fill in path params, query params, custom headers, and JSON body
- Bearer token quick-set field — no need to type `Authorization: Bearer ...` manually
- Hit **Send** — response appears with status, timing, size, and syntax-highlighted JSON
- Jump to the route definition with **Go to Source**
- **Pin** a panel to keep it open while browsing other routes

### Environment variables
- Define variables like `{{BASE_URL}}`, `{{AUTH_TOKEN}}`, `{{API_KEY}}`
- Use them anywhere: URL bar, headers, body, query params, path params
- Variables resolve live in the URL preview
- Unresolved variables show an amber ⚠ warning
- Persisted globally across all workspaces and VS Code restarts

### Body pre-fill
- `req.body` fields are detected from your route handler source code
- Works cross-file: named controller handlers (e.g. `userController.createUser`) are followed to their definition
- The body editor is pre-populated with a JSON skeleton for `POST`, `PUT`, `PATCH` routes

### Persistent request state
- Headers, body, params, and auth tokens are saved per route
- Reopening a route restores exactly what you last typed
- Survives VS Code restarts

---

## Getting started

### Install

Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=BhaskarDey.auto-detect-route), or from a `.vsix` file:

```
Extensions panel → ··· → Install from VSIX…
```

### Use

1. Open any Node.js / Express project folder in VS Code
2. Click the **◇** icon in the Activity Bar (left sidebar)
3. Routes are detected automatically — click one to open the request panel
4. Click the **◇** button in the URL bar to open the variable editor

---

## Environment variables

Open the variable editor from:
- The **◇** button in the URL bar of any request panel, or
- The **◇ Variables** icon in the Routes sidebar toolbar

### Syntax

Use double curly braces anywhere in your request:

| Field | Example |
|---|---|
| Base URL | `{{BASE_URL}}/api/users` |
| Header value | `Bearer {{AUTH_TOKEN}}` |
| Body | `{ "key": "{{API_KEY}}" }` |
| Query param | `token={{ACCESS_TOKEN}}` |
| Path param | `{{USER_ID}}` |

### Tips
- **Disable** a variable with its checkbox to temporarily exclude it without deleting it
- `BASE_URL` is automatically created from the `autoDetectRoute.baseUrl` setting
- Variables resolve in real-time in the URL preview bar

---

## Configuration

Open VS Code settings (`Ctrl+,`) and search for **Auto Detect Route**:

| Setting | Default | Description |
|---|---|---|
| `autoDetectRoute.baseUrl` | `http://localhost:3000` | Base URL used for all requests |
| `autoDetectRoute.groupBy` | `file` | Group sidebar routes by `file` or `method` |
| `autoDetectRoute.exclude` | see below | Glob patterns excluded from scanning |
| `autoDetectRoute.scanOnSave` | `true` | Re-scan when a JS/TS file is saved |

### Default excluded paths

```
**/node_modules/**   **/dist/**     **/build/**
**/out/**            **/.git/**     **/.env*
**/*.pem             **/*.key       **/*.p12
**/*.pfx             **/*.crt       **/.ssh/**
**/.aws/**           **/secrets/**
```

> Sensitive files (`.env`, private keys, certificates) are **always** excluded from scanning, even if not listed in your settings.

---

## Supported route patterns

```js
// Direct method calls
app.get('/users', handler)
router.post('/login', handler)

// Nested routers with prefixes
app.use('/api', apiRouter)          // → /api/...
router.use('/v1', v1Router)         // → /api/v1/...

// Chained route handlers
router.route('/users/:id').get(list).put(update).delete(remove)

// Named controller handlers (body fields detected cross-file)
router.post('/users', userController.createUser)

// CommonJS
const users = require('./routes/users')
app.use('/users', users)

// ES Modules
import usersRouter from './routes/users'
app.use('/users', usersRouter)

// Inline require
app.use('/auth', require('./routes/auth'))
```

---

## How it works

The extension uses AST parsing (`@typescript-eslint/typescript-estree`) to analyze your source files — no runtime execution needed:

1. **Parse** — every JS/TS file in the workspace is parsed into an AST and analyzed for route registrations and `app.use()` mount points.
2. **Root detection** — the entry file is located via `package.json` (`main`, `scripts.start`) or by name (`app.js`, `server.js`, `index.js`).
3. **DFS resolution** — starting from the entry file, the scanner follows `require()`/`import` chains and accumulates path prefixes so every route gets its fully-qualified path (e.g. `/api/v1/users/:id`).

`req.body` fields are extracted from handler functions, including **cross-file named handlers**, so the body editor is pre-filled automatically.

HTTP requests are sent from the **VS Code extension host** (Node.js process), not the webview — so there are no CORS issues regardless of which origin your API is on.

---

## Security

- The extension **never reads** `.env`, private keys, certificates, or credential files
- HTTP requests run in the extension host process, not the browser — no CORS issues
- Response bodies are capped at **10 MB** to prevent memory exhaustion
- Only `http://` and `https://` protocols are allowed in the base URL
- Header values are sanitized to strip `\r\n` (header injection prevention)
- Webview content is protected with a per-session nonce Content Security Policy

---

## Keyboard shortcuts

| Action | How |
|---|---|
| Refresh routes | Click ↺ in the sidebar toolbar |
| Open request panel | Click any route in the sidebar |
| Pin request panel | Click 📌 in the URL bar |
| Go to source | Click **Go to Source ↗** in the request panel |
| Manage variables | Click ◇ in the sidebar toolbar or in the URL bar |
| Set base URL | `Ctrl+Shift+P` → Auto Detect Route: Set Base URL |

---

## Requirements

- VS Code `1.85` or later
- A workspace containing Node.js / Express.js source files

---

## Limitations

- Static routes only — dynamically constructed paths (e.g. `` `/${prefix}` ``) are shown with the raw expression
- Express.js only — Fastify, Koa, Hapi not yet supported
- Maximum 500 JS/TS files scanned per workspace (use `autoDetectRoute.exclude` to narrow the scope on large projects)

---

## License

MIT
# auto-detect-route-vs-code-extension
