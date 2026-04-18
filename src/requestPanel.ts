import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  DetectedRoute,
  PersistedRouteState,
  RequestState,
  Variable,
  WebviewMessage,
} from './types';
import { ConfigManager } from './configManager';
import { sendHttpRequest } from './httpClient';
import { VariableStore } from './variableStore';

const STATE_KEY_PREFIX = 'autoDetectRoute.routeState.';
/** Cap the number of persisted route states so globalState doesn't grow unbounded */
const MAX_PERSISTED_STATES = 200;

function generateNonce(): string {
  return crypto.randomBytes(16).toString('hex');
}

export class RequestPanelManager {
  /**
   * Preview panel — the single shared tab reused when clicking routes.
   * Replaced by new route content on every open() unless pinned.
   */
  private previewPanel: vscode.WebviewPanel | undefined;
  private previewRouteId: string | undefined;

  /**
   * Pinned panels — explicitly locked by the user via the Pin button.
   * These persist across route clicks and are never replaced.
   */
  private pinnedPanels = new Map<string, vscode.WebviewPanel>();

  /**
   * Returns the view column of any already-open panel so new panels open
   * as tabs in the same editor group rather than a new split.
   */
  private activeColumn(): vscode.ViewColumn {
    for (const p of this.pinnedPanels.values()) {
      if (p.viewColumn !== undefined) return p.viewColumn;
    }
    if (this.previewPanel?.viewColumn !== undefined) return this.previewPanel.viewColumn;
    return vscode.ViewColumn.Beside;
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly config: ConfigManager,
    private readonly variableStore: VariableStore
  ) {}

  open(route: DetectedRoute): void {
    // 1. If route is already pinned, just reveal it
    const pinned = this.pinnedPanels.get(route.id);
    if (pinned) {
      pinned.reveal(undefined, true);
      return;
    }

    // 2. If this route is already in the preview panel, reveal it
    if (this.previewPanel && this.previewRouteId === route.id) {
      this.previewPanel.reveal(undefined, true);
      return;
    }

    const saved = this.loadState(route.id);
    const prefilledBody = this.buildPrefilledBody(route, saved);

    // 3. Reuse the existing preview panel — just swap its content
    if (this.previewPanel) {
      this.previewRouteId = route.id;
      this.previewPanel.title = `${route.method} ${route.path}`;
      this.previewPanel.reveal(undefined, true);
      void this.previewPanel.webview.postMessage({
        type: 'loadRoute',
        route,
        baseUrl: '{{BASE_URL}}',
        saved,
        prefilledBody,
      } satisfies WebviewMessage);
      void this.previewPanel.webview.postMessage({
        type: 'variablesChanged',
        variables: this.variableStore.getAll(),
      } satisfies WebviewMessage);
      return;
    }

    // 4. No preview panel exists — create one
    const panel = vscode.window.createWebviewPanel(
      'autoDetectRoute.request',
      `${route.method} ${route.path}`,
      { viewColumn: this.activeColumn(), preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.context.extensionUri, 'webview'),
        ],
        retainContextWhenHidden: true,
      }
    );

    panel.webview.html = this.buildHtml(panel.webview);
    this.previewPanel = panel;
    this.previewRouteId = route.id;

    // Delay slightly so the webview script has time to initialize
    setTimeout(() => {
      void panel.webview.postMessage({
        type: 'loadRoute',
        route,
        baseUrl: '{{BASE_URL}}',
        saved,
        prefilledBody,
      } satisfies WebviewMessage);
      void panel.webview.postMessage({
        type: 'variablesChanged',
        variables: this.variableStore.getAll(),
      } satisfies WebviewMessage);
    }, 150);

    panel.webview.onDidReceiveMessage(
      async (msg: WebviewMessage) => {
        // ── Pin this panel ────────────────────────────────────────────────
        if (msg.type === 'pinPanel') {
          if (this.previewPanel === panel && this.previewRouteId) {
            this.pinnedPanels.set(this.previewRouteId, panel);
            this.previewPanel = undefined;
            this.previewRouteId = undefined;
            // Tell the webview it is now pinned (updates the pin button UI)
            void panel.webview.postMessage({ type: 'pinned' } satisfies WebviewMessage);
          }
          return;
        }

        // ── Persist form state whenever the webview reports a change ──────
        if (msg.type === 'saveState') {
          const { routeId, state } = msg as {
            type: 'saveState';
            routeId: string;
            state: PersistedRouteState;
          };
          this.persistState(routeId, state);
          return;
        }

        // ── Send HTTP request ─────────────────────────────────────────────
        if (msg.type === 'sendRequest') {
          try {
            void panel.webview.postMessage({ type: 'loading' } satisfies WebviewMessage);
            const response = await sendHttpRequest(msg.state as RequestState, this.variableStore);
            void panel.webview.postMessage({ type: 'response', response } satisfies WebviewMessage);
          } catch (err) {
            void panel.webview.postMessage({
              type: 'error',
              message: String(err),
            } satisfies WebviewMessage);
          }
          return;
        }

        // ── Go to source / open variables panel / refresh routes ─────────
        if (msg.type === 'openFile') {
          const m = msg as { type: 'openFile'; file: string; line: number };
          if (m.file === '__openVariables__') {
            void vscode.commands.executeCommand('autoDetectRoute.manageVariables');
          } else if (m.file === '__refreshRoutes__') {
            void vscode.commands.executeCommand('autoDetectRoute.refresh');
          } else {
            void vscode.workspace.openTextDocument(m.file).then((doc) =>
              vscode.window.showTextDocument(doc, {
                selection: new vscode.Range(m.line - 1, 0, m.line - 1, 0),
              })
            );
          }
        }
      },
      undefined,
      this.context.subscriptions
    );

    panel.onDidDispose(() => {
      if (this.previewPanel === panel) {
        this.previewPanel = undefined;
        this.previewRouteId = undefined;
      } else {
        // Remove from pinned map by value
        for (const [id, p] of this.pinnedPanels) {
          if (p === panel) { this.pinnedPanels.delete(id); break; }
        }
      }
    });
  }

  private allPanels(): vscode.WebviewPanel[] {
    const result: vscode.WebviewPanel[] = [...this.pinnedPanels.values()];
    if (this.previewPanel) result.push(this.previewPanel);
    return result;
  }

  /** Broadcast to all open panels that a route scan is starting */
  notifyScanStarted(): void {
    for (const panel of this.allPanels()) {
      void panel.webview.postMessage({ type: 'scanStarted' } satisfies WebviewMessage);
    }
  }

  /** Push updated variables to all open request panels */
  notifyVariablesChanged(variables: Variable[]): void {
    for (const panel of this.allPanels()) {
      void panel.webview.postMessage({ type: 'variablesChanged', variables } satisfies WebviewMessage);
    }
  }

  /** Notify all open panels that routes were rescanned */
  notifyRoutesUpdated(count: number): void {
    for (const panel of this.allPanels()) {
      void panel.webview.postMessage({ type: 'routesUpdated', count } satisfies WebviewMessage);
    }
  }

  // ── State persistence ───────────────────────────────────────────────────

  private stateKey(routeId: string): string {
    return STATE_KEY_PREFIX + routeId;
  }

  private loadState(routeId: string): PersistedRouteState | undefined {
    return this.context.globalState.get<PersistedRouteState>(
      this.stateKey(routeId)
    );
  }

  private persistState(routeId: string, state: PersistedRouteState): void {
    // Enforce max stored states: evict the oldest if over limit
    const allKeys = this.context.globalState.keys();
    const routeKeys = allKeys.filter((k) => k.startsWith(STATE_KEY_PREFIX));
    if (routeKeys.length >= MAX_PERSISTED_STATES) {
      // Remove the first (oldest) key to stay under cap
      void this.context.globalState.update(routeKeys[0], undefined);
    }
    void this.context.globalState.update(this.stateKey(routeId), state);
  }

  // ── Prefilled body ──────────────────────────────────────────────────────

  /**
   * Generate a JSON skeleton from detected req.body fields, but only when
   * no saved state exists yet (first time this route is opened).
   */
  private buildPrefilledBody(
    route: DetectedRoute,
    saved: PersistedRouteState | undefined
  ): string | undefined {
    // Don't overwrite a previously saved body (unless body was never enabled/filled)
    if (saved && (saved.bodyEnabled || saved.body?.trim())) return undefined;
    // Only prefill for methods that typically send a body
    if (route.method === 'GET' || route.method === 'DELETE') return undefined;

    // Filter out file upload fields (not yet supported)
    const bodyOnlyFields = (route.bodyFields ?? []).filter((f) => {
      const lower = f.toLowerCase();
      return (
        !['file', 'files', 'image', 'photo', 'avatar', 'attachment'].includes(lower) &&
        !lower.endsWith('file') &&
        !lower.endsWith('image')
      );
    });

    if (bodyOnlyFields.length > 0) {
      const skeleton = Object.fromEntries(bodyOnlyFields.map((f) => [f, '']));
      return JSON.stringify(skeleton, null, 2);
    }

    // Always provide an empty JSON body for POST/PUT/PATCH even when
    // body fields could not be statically detected (e.g. named handlers).
    return '{\n  \n}';
  }

  // ── HTML builder ────────────────────────────────────────────────────────

  private buildHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'panel.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'panel.css')
    );
    const nonce = generateNonce();

    const htmlPath = path.join(
      this.context.extensionPath,
      'webview',
      'index.html'
    );

    let html: string;
    try {
      html = fs.readFileSync(htmlPath, 'utf8');
    } catch {
      return `<html><body><p>Error: webview/index.html not found.</p></body></html>`;
    }

    return html
      .replace(/\{\{NONCE\}\}/g, nonce)
      .replace(/\{\{SCRIPT_URI\}\}/g, scriptUri.toString())
      .replace(/\{\{STYLE_URI\}\}/g, styleUri.toString());
  }
}
