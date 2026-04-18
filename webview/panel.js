// @ts-nocheck
// Webview-side script — vanilla JS, no imports, runs in VS Code webview sandbox

(function () {
  'use strict';

  const vscodeApi = acquireVsCodeApi();

  // ── State ───────────────────────────────────────────────────────────────
  let currentRoute = null;
  let currentBaseUrl = 'http://localhost:3000';
  let queryParams = [];   // [{key, value, enabled}]
  let headers = [];       // [{key, value, enabled}]
  let variables = [];     // [{name, value, enabled}] — from extension globalState
  /** When user manually edits the URL bar, we store the override here */
  let manualUrl = null;
  /** Debounce timer for saveState messages */
  let saveTimer = null;

  // ── DOM refs ────────────────────────────────────────────────────────────
  const methodBadge     = document.getElementById('method-badge');
  const urlPreview      = document.getElementById('url-preview');
  const sendBtn         = document.getElementById('send-btn');
  const sourceLink      = document.getElementById('source-link');
  const sourceText      = document.getElementById('source-text');
  const gotoSourceBtn   = document.getElementById('goto-source-btn');
  const pathParamsSect  = document.getElementById('path-params-section');
  const pathParamsList  = document.getElementById('path-params-list');
  const queryParamsList = document.getElementById('query-params-list');
  const addQueryBtn     = document.getElementById('add-query-btn');
  const headersList     = document.getElementById('headers-list');
  const addHeaderBtn    = document.getElementById('add-header-btn');
  const bodyEnabled     = document.getElementById('body-enabled');
  const bodyEditor      = document.getElementById('body-editor');
  const bodyError       = document.getElementById('body-error');
  const bearerTokenInput = document.getElementById('bearer-token');
  const routesUpdatedBanner = document.getElementById('routes-updated-banner');

  // Response
  const respLoading   = document.getElementById('resp-loading');
  const respEmpty     = document.getElementById('resp-empty');
  const respError     = document.getElementById('resp-error');
  const respErrorText = document.getElementById('resp-error-text');
  const respMeta      = document.getElementById('response-meta');
  const respPretty    = document.getElementById('resp-pretty');
  const respRaw       = document.getElementById('resp-raw');
  const respHeadersList = document.getElementById('resp-headers-list');

  // ── Tabs ────────────────────────────────────────────────────────────────
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.remove('hidden');
    });
  });

  document.querySelectorAll('.resp-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.resp-tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.resp-panel').forEach(p => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById('resp-tab-' + btn.dataset.respTab).classList.remove('hidden');
    });
  });

  // ── Variable substitution (client-side, for preview only) ────────────────
  function substituteVars(text) {
    if (!text || !text.includes('{{')) return text;
    const map = new Map(
      variables.filter(v => v.enabled).map(v => [v.name, v.value])
    );
    return text.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g, (_m, name) =>
      map.has(name) ? map.get(name) : _m
    );
  }

  /** Return list of unresolved {{VAR}} names in text */
  function unresolvedVars(text) {
    if (!text || !text.includes('{{')) return [];
    const map = new Map(
      variables.filter(v => v.enabled).map(v => [v.name, v.value])
    );
    const found = [];
    const re = /\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (!map.has(m[1])) found.push(m[1]);
    }
    return found;
  }

  // ── URL preview ─────────────────────────────────────────────────────────
  function buildUrl(resolve) {
    if (!currentRoute) return '';
    let p = currentRoute.path;
    if (currentRoute.params) {
      for (const param of currentRoute.params) {
        if (param.type === 'path' || param.type === 'template') {
          const input = document.getElementById(paramInputId(param));
          let val = input ? input.value.trim() : '';
          if (resolve) val = substituteVars(val);
          const placeholder = paramPlaceholder(param);
          p = p.replace(placeholder, val || placeholder);
        }
      }
    }
    const base = resolve
      ? substituteVars(currentBaseUrl).replace(/\/$/, '')
      : currentBaseUrl.replace(/\/$/, '');
    const url = base + p;
    const qp = queryParams.filter(q => q.enabled && q.key.trim());
    if (qp.length > 0) {
      const qs = qp.map(q => {
        const k = resolve ? substituteVars(q.key) : q.key;
        const v = resolve ? substituteVars(q.value) : q.value;
        return encodeURIComponent(k) + '=' + encodeURIComponent(v);
      }).join('&');
      return url + '?' + qs;
    }
    return url;
  }

  function refreshUrlPreview() {
    if (manualUrl !== null) {
      // User has manually typed a URL — show it as-is, don't overwrite
      urlPreview.value = manualUrl;
      urlPreview.title = '';
    } else {
      // Auto-build from base URL + route path + params
      const resolved = buildUrl(true);
      const raw = buildUrl(false);
      urlPreview.value = resolved;
      urlPreview.title = resolved !== raw ? 'Raw: ' + raw : '';
    }

    // Warn about unresolved {{VAR}} references across all fields
    const varWarning = document.getElementById('var-warning');
    if (varWarning) {
      const allText = [
        manualUrl !== null ? manualUrl : currentBaseUrl,
        bearerTokenInput.value,
        ...queryParams.map(q => q.key + q.value),
        ...headers.map(h => h.value),
        bodyEditor.value,
      ].join(' ');
      const unresolved = unresolvedVars(allText);
      if (unresolved.length > 0) {
        varWarning.textContent = '⚠ Unresolved: ' + unresolved.map(n => '{{' + n + '}}').join(', ');
        varWarning.classList.remove('hidden');
      } else {
        varWarning.classList.add('hidden');
      }
    }
  }

  // ── Persist state ─────────────────────────────────────────────────────────
  function saveNow() {
    if (!currentRoute) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    vscodeApi.postMessage({
      type: 'saveState',
      routeId: currentRoute.id,
      state: collectPersistedState(),
    });
  }

  function scheduleSave() {
    if (!currentRoute) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }

  // ── Ctrl+S / Cmd+S → immediate save ─────────────────────────────────────
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      saveNow();
      flashSaved();
    }
  });

  function flashSaved() {
    const el = document.getElementById('save-flash');
    if (!el) return;
    el.classList.remove('hidden');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.add('hidden'), 1500);
  }

  function collectPersistedState() {
    // Collect path param values from the rendered inputs
    const pathParamValues = {};
    if (currentRoute && currentRoute.params) {
      for (const param of currentRoute.params) {
        if (param.type === 'path' || param.type === 'template') {
          const input = document.getElementById(paramInputId(param));
          if (input) pathParamValues[param.name] = input.value;
        }
      }
    }
    return {
      queryParams: queryParams.slice(),
      headers: headers.slice(),
      body: bodyEditor.value,
      bodyEnabled: bodyEnabled.checked,
      pathParamValues,
      manualUrl: manualUrl !== null ? manualUrl : undefined,
      bearerToken: bearerTokenInput.value || undefined,
    };
  }

  // ── Path param helpers ────────────────────────────────────────────────────
  /** Stable HTML input id for a param (sanitize dots, brackets, etc.) */
  function paramInputId(param) {
    return 'pathparam-' + param.name.replace(/[^a-zA-Z0-9_]/g, '_');
  }

  /** Display label: `:name` for Express params, `${expr}` for template exprs */
  function paramLabel(param) {
    if (param.type === 'template') return '${' + param.name + '}';
    return ':' + param.name;
  }

  /** In-path placeholder string that needs to be replaced when building the URL */
  function paramPlaceholder(param) {
    if (param.type === 'template') return '${' + param.name + '}';
    return ':' + param.name;
  }

  // ── Path params ─────────────────────────────────────────────────────────
  function renderPathParams() {
    if (!currentRoute || !currentRoute.params ||
        currentRoute.params.filter(p => p.type === 'path' || p.type === 'template').length === 0) {
      pathParamsSect.classList.add('hidden');
      return;
    }
    pathParamsSect.classList.remove('hidden');
    pathParamsList.innerHTML = '';
    for (const param of currentRoute.params) {
      if (param.type !== 'path' && param.type !== 'template') continue;
      const row = document.createElement('div');
      row.className = 'param-row';
      row.innerHTML =
        '<span class="param-label">' + escHtml(paramLabel(param)) + '</span>' +
        '<input id="' + escHtml(paramInputId(param)) + '" class="param-value" type="text" placeholder="value" />';
      pathParamsList.appendChild(row);
      row.querySelector('input').addEventListener('input', () => {
        refreshUrlPreview();
        scheduleSave();
      });
    }
  }

  // ── Query params ────────────────────────────────────────────────────────
  function renderQueryParams() {
    queryParamsList.innerHTML = '';
    if (queryParams.length === 0) {
      queryParamsList.innerHTML = '<div class="empty-hint">No query parameters yet.</div>';
      return;
    }
    queryParams.forEach((qp, i) => {
      const row = document.createElement('div');
      row.className = 'param-row';
      row.innerHTML =
        '<input type="checkbox" ' + (qp.enabled ? 'checked' : '') + ' data-qi="' + i + '" />' +
        '<input class="param-key" type="text" placeholder="key" value="' + escHtml(qp.key) + '" data-qi="' + i + '" />' +
        '<input class="param-value" type="text" placeholder="value" value="' + escHtml(qp.value) + '" data-qi="' + i + '" />' +
        '<button class="remove-btn" data-qi="' + i + '" title="Remove">×</button>';
      queryParamsList.appendChild(row);

      row.querySelector('input[type=checkbox]').addEventListener('change', e => {
        queryParams[+e.target.dataset.qi].enabled = e.target.checked;
        refreshUrlPreview(); scheduleSave();
      });
      row.querySelectorAll('input.param-key, input.param-value').forEach(inp => {
        inp.addEventListener('input', e => {
          const idx = +e.target.dataset.qi;
          if (e.target.classList.contains('param-key')) queryParams[idx].key = e.target.value;
          else queryParams[idx].value = e.target.value;
          refreshUrlPreview(); scheduleSave();
        });
      });
      row.querySelector('.remove-btn').addEventListener('click', e => {
        queryParams.splice(+e.target.dataset.qi, 1);
        renderQueryParams(); refreshUrlPreview(); scheduleSave();
      });
    });
  }

  addQueryBtn.addEventListener('click', () => {
    queryParams.push({ key: '', value: '', enabled: true });
    renderQueryParams(); scheduleSave();
  });

  // ── Headers ─────────────────────────────────────────────────────────────
  function renderHeaders() {
    headersList.innerHTML = '';
    if (headers.length === 0) {
      headersList.innerHTML = '<div class="empty-hint">No custom headers yet.</div>';
      return;
    }
    headers.forEach((h, i) => {
      const row = document.createElement('div');
      row.className = 'param-row';
      row.innerHTML =
        '<input type="checkbox" ' + (h.enabled ? 'checked' : '') + ' data-hi="' + i + '" />' +
        '<input class="param-key" type="text" placeholder="key" value="' + escHtml(h.key) + '" data-hi="' + i + '" />' +
        '<input class="param-value" type="text" placeholder="value" value="' + escHtml(h.value) + '" data-hi="' + i + '" />' +
        '<button class="remove-btn" data-hi="' + i + '" title="Remove">×</button>';
      headersList.appendChild(row);

      row.querySelector('input[type=checkbox]').addEventListener('change', e => {
        headers[+e.target.dataset.hi].enabled = e.target.checked; scheduleSave();
      });
      row.querySelectorAll('input.param-key, input.param-value').forEach(inp => {
        inp.addEventListener('input', e => {
          const idx = +e.target.dataset.hi;
          if (e.target.classList.contains('param-key')) headers[idx].key = e.target.value;
          else headers[idx].value = e.target.value;
          scheduleSave();
        });
      });
      row.querySelector('.remove-btn').addEventListener('click', e => {
        headers.splice(+e.target.dataset.hi, 1);
        renderHeaders(); scheduleSave();
      });
    });
  }

  addHeaderBtn.addEventListener('click', () => {
    headers.push({ key: '', value: '', enabled: true });
    renderHeaders(); scheduleSave();
  });

  // ── Bearer token ─────────────────────────────────────────────────────────
  bearerTokenInput.addEventListener('input', () => {
    scheduleSave();
  });
  document.getElementById('clear-bearer-btn')?.addEventListener('click', () => {
    bearerTokenInput.value = '';
    scheduleSave();
  });

  // ── Body ────────────────────────────────────────────────────────────────
  bodyEnabled.addEventListener('change', () => {
    bodyEditor.disabled = !bodyEnabled.checked;
    scheduleSave();
  });

  bodyEditor.addEventListener('input', scheduleSave);

  // ── Send ─────────────────────────────────────────────────────────────────
  sendBtn.addEventListener('click', () => {
    if (!currentRoute) return;
    if (bodyEnabled.checked && bodyEditor.value.trim()) {
      try {
        JSON.parse(bodyEditor.value);
        bodyError.classList.add('hidden');
      } catch (e) {
        bodyError.textContent = 'Invalid JSON: ' + e.message;
        bodyError.classList.remove('hidden');
        return;
      }
    }
    const pathParamValues = {};
    if (currentRoute.params) {
      for (const param of currentRoute.params) {
        if (param.type === 'path' || param.type === 'template') {
          const input = document.getElementById(paramInputId(param));
          pathParamValues[param.name] = input ? input.value : '';
        }
      }
    }

    // Build effective headers — inject Authorization if bearer token is set
    // and the user hasn't already added an Authorization header manually.
    const effectiveHeaders = headers.slice();
    const bearerVal = bearerTokenInput.value.trim();
    if (bearerVal) {
      const hasAuth = effectiveHeaders.some(
        h => h.enabled && h.key.trim().toLowerCase() === 'authorization'
      );
      if (!hasAuth) {
        effectiveHeaders.unshift({
          key: 'Authorization',
          value: 'Bearer ' + bearerVal,
          enabled: true,
        });
      }
    }

    const state = {
      route: currentRoute,
      baseUrl: currentBaseUrl,
      pathParamValues,
      queryParams: queryParams.slice(),
      headers: effectiveHeaders,
      body: bodyEditor.value,
      bodyEnabled: bodyEnabled.checked,
    };

    // If user manually typed in the URL bar, send that exact URL.
    // The httpClient will use it directly and still append query params.
    if (manualUrl !== null) {
      state.overrideFullUrl = manualUrl;
    }

    vscodeApi.postMessage({ type: 'sendRequest', state });
  });

  // ── URL bar: editable (user can modify base URL inline) ─────────────────
  urlPreview.addEventListener('input', () => {
    manualUrl = urlPreview.value;
    scheduleSave();
  });
  // When user clears the manual override (empties the field), resume auto-build
  urlPreview.addEventListener('change', () => {
    if (!urlPreview.value.trim()) {
      manualUrl = null;
      refreshUrlPreview();
    }
  });
  // Allow pressing Escape to reset to auto-built URL
  urlPreview.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      manualUrl = null;
      refreshUrlPreview();
      urlPreview.blur();
    }
  });

  // ── Reload routes button ─────────────────────────────────────────────────
  document.getElementById('reload-routes-btn')?.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'openFile', file: '__refreshRoutes__', line: 0 });
  });

  // ── Pin button ───────────────────────────────────────────────────────────
  let isPinned = false;
  const pinBtn = document.getElementById('pin-btn');
  if (pinBtn) {
    pinBtn.addEventListener('click', () => {
      if (!isPinned) {
        vscodeApi.postMessage({ type: 'pinPanel' });
      }
    });
  }

  // ── Variables button ─────────────────────────────────────────────────────
  document.getElementById('open-vars-btn')?.addEventListener('click', () => {
    vscodeApi.postMessage({ type: 'openFile', file: '__openVariables__', line: 0 });
  });

  // ── Source link ──────────────────────────────────────────────────────────
  gotoSourceBtn.addEventListener('click', () => {
    if (!currentRoute) return;
    vscodeApi.postMessage({ type: 'openFile', file: currentRoute.sourceFile, line: currentRoute.sourceLine });
  });

  // ── Reload routes button spinner ─────────────────────────────────────────
  function setScanLoading(loading) {
    const btn = document.getElementById('reload-routes-btn');
    if (!btn) return;
    if (loading) {
      btn.classList.add('spinning');
      btn.disabled = true;
    } else {
      btn.classList.remove('spinning');
      btn.disabled = false;
    }
  }

  // ── Routes updated banner ────────────────────────────────────────────────
  if (routesUpdatedBanner) {
    document.getElementById('dismiss-banner-btn')?.addEventListener('click', () => {
      routesUpdatedBanner.classList.add('hidden');
    });
  }

  // ── Message handler ──────────────────────────────────────────────────────
  window.addEventListener('message', event => {
    const msg = event.data;
    switch (msg.type) {
      case 'loadRoute':   loadRoute(msg.route, msg.baseUrl, msg.saved, msg.prefilledBody); break;
      case 'loading':     showLoading(); break;
      case 'response':    showResponse(msg.response); break;
      case 'error':       showError(msg.message); break;
      case 'scanStarted': setScanLoading(true); break;
      case 'pinned':
        isPinned = true;
        if (pinBtn) {
          pinBtn.title = 'Tab is pinned';
          pinBtn.classList.add('pinned');
          pinBtn.disabled = true;
        }
        break;
      case 'variablesChanged':
        variables = msg.variables || [];
        refreshUrlPreview();
        break;
      case 'routesUpdated':
        setScanLoading(false);
        if (routesUpdatedBanner) {
          routesUpdatedBanner.querySelector('#routes-updated-count').textContent =
            msg.count + ' route' + (msg.count !== 1 ? 's' : '') + ' detected';
          routesUpdatedBanner.classList.remove('hidden');
        }
        break;
    }
  });

  function loadRoute(route, baseUrl, saved, prefilledBody) {
    // Flush any pending debounced save for the PREVIOUS route before switching
    saveNow();

    currentRoute = route;
    currentBaseUrl = baseUrl;
    manualUrl = null;  // reset; will be restored from saved state if present

    // Restore persisted state if available, otherwise reset
    if (saved) {
      queryParams = saved.queryParams || [];
      headers     = saved.headers || [];
      bearerTokenInput.value = saved.bearerToken || '';
      if (saved.manualUrl) {
        manualUrl = saved.manualUrl;
      }
      // If body was never filled in the saved state, apply the prefill instead
      if (prefilledBody && !saved.bodyEnabled && !(saved.body && saved.body.trim())) {
        bodyEditor.value    = prefilledBody;
        bodyEnabled.checked = true;
        bodyEditor.disabled = false;
      } else {
        bodyEditor.value   = saved.body || '';
        bodyEnabled.checked = !!saved.bodyEnabled;
        bodyEditor.disabled = !bodyEnabled.checked;
      }
    } else {
      queryParams = [];
      headers = [];
      bearerTokenInput.value = '';
      // Use pre-populated body from detected req.body fields if available
      if (prefilledBody) {
        bodyEditor.value = prefilledBody;
        bodyEnabled.checked = true;
        bodyEditor.disabled = false;
      } else {
        bodyEnabled.checked = false;
        bodyEditor.disabled = true;
        bodyEditor.value = '';
      }
    }

    bodyError.classList.add('hidden');
    methodBadge.textContent = route.method;
    methodBadge.className = 'method-badge method-' + route.method;

    const fileName = route.sourceFile.split('/').pop();
    sourceText.textContent = fileName + ':' + route.sourceLine;
    sourceLink.classList.remove('hidden');
    sendBtn.disabled = false;

    // Render path params first, then restore saved values into the inputs
    renderPathParams();
    if (saved && saved.pathParamValues) {
      for (const param of route.params || []) {
        if (param.type === 'path' || param.type === 'template') {
          const input = document.getElementById(paramInputId(param));
          if (input && saved.pathParamValues[param.name] !== undefined) {
            input.value = saved.pathParamValues[param.name];
          }
        }
      }
    }

    renderQueryParams();
    renderHeaders();
    refreshUrlPreview();   // respects manualUrl if restored from saved state

    // Always clear the previous response when switching routes
    clearResponse();

    // Hide the routes-updated banner when a new route is loaded
    if (routesUpdatedBanner) routesUpdatedBanner.classList.add('hidden');
  }

  function clearResponse() {
    respLoading.classList.add('hidden');
    respEmpty.classList.remove('hidden');
    respError.classList.add('hidden');
    respMeta.classList.add('hidden');
    document.querySelectorAll('.resp-panel').forEach(p => p.classList.add('hidden'));
  }

  function showLoading() {
    respEmpty.classList.add('hidden');
    respError.classList.add('hidden');
    document.querySelectorAll('.resp-panel').forEach(p => p.classList.add('hidden'));
    respLoading.classList.remove('hidden');
  }

  function showResponse(response) {
    respLoading.classList.add('hidden');
    respEmpty.classList.add('hidden');
    respError.classList.add('hidden');

    const statusClass = response.status >= 500 ? 'status-5xx'
      : response.status >= 400 ? 'status-4xx'
      : response.status >= 300 ? 'status-3xx'
      : 'status-2xx';

    respMeta.innerHTML =
      '<span class="status-badge ' + statusClass + '">' + response.status + ' ' + escHtml(response.statusText) + '</span>' +
      '<span>' + response.durationMs + 'ms</span>' +
      '<span>' + formatBytes(response.size) + '</span>';
    respMeta.classList.remove('hidden');

    if (response.bodyParsed !== null && response.bodyParsed !== undefined) {
      respPretty.innerHTML = syntaxHighlight(JSON.stringify(response.bodyParsed, null, 2));
    } else {
      respPretty.textContent = response.body;
    }
    respRaw.textContent = response.body;

    respHeadersList.innerHTML = '';
    for (const [key, val] of Object.entries(response.headers)) {
      const row = document.createElement('div');
      row.className = 'resp-header-row';
      row.innerHTML =
        '<span class="resp-header-key">' + escHtml(key) + '</span>' +
        '<span class="resp-header-value">' + escHtml(val) + '</span>';
      respHeadersList.appendChild(row);
    }

    document.querySelectorAll('.resp-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.resp-panel').forEach(p => p.classList.add('hidden'));
    document.querySelector('.resp-tab[data-resp-tab="pretty"]').classList.add('active');
    document.getElementById('resp-tab-pretty').classList.remove('hidden');
  }

  function showError(message) {
    respLoading.classList.add('hidden');
    respEmpty.classList.add('hidden');
    respErrorText.textContent = message;
    respError.classList.remove('hidden');
    document.querySelectorAll('.resp-panel').forEach(p => p.classList.add('hidden'));
  }

  // ── Helpers ──────────────────────────────────────────────────────────────
  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function syntaxHighlight(json) {
    return escHtml(json).replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      function (match) {
        let cls = 'json-number';
        if (/^"/.test(match)) {
          cls = /:$/.test(match) ? 'json-key' : 'json-string';
        } else if (/true|false/.test(match)) {
          cls = 'json-bool';
        } else if (/null/.test(match)) {
          cls = 'json-null';
        }
        return '<span class="' + cls + '">' + match + '</span>';
      }
    );
  }
}());
