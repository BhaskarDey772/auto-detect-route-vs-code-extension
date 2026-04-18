import * as http from 'http';
import * as https from 'https';
import { URL } from 'url';
import { HttpResponse, RequestState } from './types';
import { VariableStore } from './variableStore';

// ── Safety limits ────────────────────────────────────────────────────────────
/** Maximum response body to buffer (10 MB) */
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
/** Allowed protocols — block file://, ftp://, etc. */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
/** Maximum number of headers or query params accepted from webview */
const MAX_PARAM_COUNT = 50;
// ─────────────────────────────────────────────────────────────────────────────

function substitutePathParams(
  routePath: string,
  values: Record<string, string>
): string {
  // Replace Express :param style
  let result = routePath.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, (_match, name) => {
    return encodeURIComponent(values[name] ?? `:${name}`);
  });
  // Replace ${expr} style from template literal mount prefixes
  result = result.replace(/\$\{([^}]+)\}/g, (_match, expr) => {
    const val = values[expr];
    return val !== undefined && val !== ''
      ? encodeURIComponent(val)
      : encodeURIComponent(`\${${expr}}`);
  });
  return result;
}

/**
 * Send an HTTP request from the extension host (Node.js).
 * Running here instead of in the webview avoids all CORS issues.
 * The variableStore is used to substitute {{VAR_NAME}} in all fields.
 */
export function sendHttpRequest(state: RequestState, variableStore?: VariableStore): Promise<HttpResponse> {
  const sub = (text: string) => variableStore ? variableStore.substitute(text) : text;
  return new Promise((resolve, reject) => {
    // ── Input validation ──────────────────────────────────────────────────

    // Build the request URL
    let url: URL;
    try {
      if (state.overrideFullUrl) {
        // User manually typed the full URL in the URL bar — use it directly
        // (still substitute {{vars}} in case they used variable placeholders)
        url = new URL(sub(state.overrideFullUrl));
      } else {
        const resolvedPath = substitutePathParams(
          state.route.path,
          Object.fromEntries(
            Object.entries(state.pathParamValues).map(([k, v]) => [k, sub(v)])
          )
        );
        url = new URL(sub(state.baseUrl).replace(/\/$/, '') + resolvedPath);
      }
    } catch {
      return reject(new Error('Invalid request URL'));
    }

    if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
      return reject(
        new Error(`Protocol "${url.protocol}" is not allowed. Use http or https.`)
      );
    }

    // Enforce param/header count limits (guards against malformed webview messages)
    const queryParams = (state.queryParams ?? []).slice(0, MAX_PARAM_COUNT);
    const headers = (state.headers ?? []).slice(0, MAX_PARAM_COUNT);

    // Append enabled query params (with variable substitution)
    for (const q of queryParams) {
      if (q.enabled && q.key.trim()) {
        url.searchParams.append(sub(q.key), sub(q.value));
      }
    }

    // Build headers map (sanitize + substitute variables)
    const reqHeaders: Record<string, string> = {};
    for (const h of headers) {
      if (!h.enabled || !h.key.trim()) continue;
      const safeKey = sub(h.key).replace(/[\r\n]/g, '');
      const safeVal = sub(h.value).replace(/[\r\n]/g, '');
      reqHeaders[safeKey] = safeVal;
    }

    // Body handling (with variable substitution)
    let bodyBuffer: Buffer | undefined;
    if (
      state.bodyEnabled &&
      state.body?.trim() &&
      state.route.method !== 'GET'
    ) {
      bodyBuffer = Buffer.from(sub(state.body), 'utf8');
      if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
      reqHeaders['Content-Length'] = String(bodyBuffer.length);
    }

    const lib = url.protocol === 'https:' ? https : http;
    const start = Date.now();

    const options: http.RequestOptions = {
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      method: state.route.method,
      headers: reqHeaders,
    };

    const req = lib.request(options, (res) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;

      res.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          // Stop buffering — response is too large
          truncated = true;
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        const body = truncated
          ? Buffer.concat(chunks).toString('utf8') +
            `\n\n[Response truncated: exceeded ${MAX_RESPONSE_BYTES / (1024 * 1024)} MB limit]`
          : Buffer.concat(chunks).toString('utf8');

        const durationMs = Date.now() - start;

        let bodyParsed: unknown = null;
        if (!truncated) {
          try {
            bodyParsed = JSON.parse(body);
          } catch {
            // not JSON — leave as null
          }
        }

        const responseHeaders: Record<string, string> = {};
        for (const [key, value] of Object.entries(res.headers)) {
          if (value !== undefined) {
            responseHeaders[key] = Array.isArray(value)
              ? value.join(', ')
              : value;
          }
        }

        resolve({
          status: res.statusCode ?? 0,
          statusText: res.statusMessage ?? '',
          headers: responseHeaders,
          body,
          bodyParsed,
          durationMs,
          size: totalBytes,
        });
      });

      res.on('error', (err: Error) => {
        if (!truncated) reject(err);
      });
    });

    req.on('error', (err: Error) => {
      // Ignore destroy errors caused by the truncation path
      if (!err.message.includes('socket hang up') || !req.destroyed) {
        reject(err);
      }
    });

    // 30 second timeout
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error('Request timed out after 30 seconds'));
    });

    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}
