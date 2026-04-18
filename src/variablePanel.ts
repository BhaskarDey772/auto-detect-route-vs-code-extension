import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { Variable, VariablePanelMessage } from './types';
import { VariableStore } from './variableStore';

function generateNonce(): string {
  return crypto.randomBytes(16).toString('hex');
}

export class VariablePanelManager {
  private panel: vscode.WebviewPanel | undefined;
  /** Callbacks to call when variables are saved (e.g. to notify request panels) */
  private onChangeCallbacks: Array<(vars: Variable[]) => void> = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: VariableStore
  ) {}

  open(): void {
    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active);
      return;
    }

    this.panel = vscode.window.createWebviewPanel(
      'autoDetectRoute.variables',
      'Variables',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        localResourceRoots: [
          vscode.Uri.joinPath(this.context.extensionUri, 'webview'),
        ],
        retainContextWhenHidden: true,
      }
    );

    this.panel.webview.html = this.buildHtml(this.panel.webview);

    // Send current variables to webview
    setTimeout(() => {
      void this.panel?.webview.postMessage({
        type: 'loadVariables',
        variables: this.store.getAll(),
      } satisfies VariablePanelMessage);
    }, 100);

    this.panel.webview.onDidReceiveMessage(
      async (msg: VariablePanelMessage) => {
        if (msg.type === 'saveVariables') {
          const vars = (msg as { type: 'saveVariables'; variables: Variable[] }).variables;
          await this.store.setAll(vars);
          // Notify all listeners (request panels, etc.)
          for (const cb of this.onChangeCallbacks) cb(vars);
        }
      },
      undefined,
      this.context.subscriptions
    );

    this.panel.onDidDispose(() => {
      this.panel = undefined;
    });
  }

  /** Register a callback that fires whenever variables are saved */
  onChange(cb: (vars: Variable[]) => void): void {
    this.onChangeCallbacks.push(cb);
  }

  private buildHtml(webview: vscode.Webview): string {
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'variables.js')
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'variables.css')
    );
    const nonce = generateNonce();

    const htmlPath = path.join(
      this.context.extensionPath,
      'webview',
      'variables.html'
    );

    let html: string;
    try {
      html = fs.readFileSync(htmlPath, 'utf8');
    } catch {
      return `<html><body><p>Error: webview/variables.html not found.</p></body></html>`;
    }

    return html
      .replace(/\{\{NONCE\}\}/g, nonce)
      .replace(/\{\{SCRIPT_URI\}\}/g, scriptUri.toString())
      .replace(/\{\{STYLE_URI\}\}/g, styleUri.toString());
  }
}
