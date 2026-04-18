import * as vscode from 'vscode';
import { RouteScanner } from './routeScanner';
import { RouteProvider } from './routeProvider';
import { RequestPanelManager } from './requestPanel';
import { ConfigManager } from './configManager';
import { FileWatcher } from './fileWatcher';
import { VariableStore } from './variableStore';
import { VariablePanelManager } from './variablePanel';
import { DetectedRoute } from './types';

let statusBarItem: vscode.StatusBarItem | undefined;

function updateStatusBar(routes: DetectedRoute[]): void {
  if (!statusBarItem) return;
  const count = routes.length;
  statusBarItem.text = `$(broadcast) ${count} route${count !== 1 ? 's' : ''}`;
  statusBarItem.tooltip = `Auto Detect Route: ${count} Express route${count !== 1 ? 's' : ''} found`;
}

export function activate(context: vscode.ExtensionContext): void {
  const config        = new ConfigManager();
  const scanner       = new RouteScanner();
  const provider      = new RouteProvider(scanner);
  const varStore      = new VariableStore(context.globalState);
  const panel         = new RequestPanelManager(context, config, varStore);
  const varPanel      = new VariablePanelManager(context, varStore);
  const watcher       = new FileWatcher();

  // When variables are saved in the variable editor → push to open request panel
  varPanel.onChange((vars) => panel.notifyVariablesChanged(vars));

  // Register sidebar TreeDataProvider
  const treeView = vscode.window.createTreeView('autoDetectRoute.routeView', {
    treeDataProvider: provider,
    showCollapseAll: true,
  });

  // Status bar item
  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    100
  );
  statusBarItem.command = 'autoDetectRoute.refresh';
  statusBarItem.show();
  context.subscriptions.push(statusBarItem, treeView);

  // ── Commands ─────────────────────────────────────────────────────────────

  context.subscriptions.push(
    vscode.commands.registerCommand('autoDetectRoute.refresh', async () => {
      provider.setLoading(true);
      panel.notifyScanStarted();
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Auto Detect Route: scanning…' },
        async () => {
          const routes = await scanner.scanWorkspace();
          provider.setLoading(false);
          updateStatusBar(routes);
        }
      );
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoDetectRoute.openRoute', (route: DetectedRoute) => {
      panel.open(route);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoDetectRoute.goToSource', async (route: DetectedRoute) => {
      if (!route) return;
      const doc = await vscode.workspace.openTextDocument(route.sourceFile);
      await vscode.window.showTextDocument(doc, {
        selection: new vscode.Range(route.sourceLine - 1, 0, route.sourceLine - 1, 0),
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoDetectRoute.setBaseUrl', async () => {
      await config.promptSetBaseUrl();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoDetectRoute.manageVariables', () => {
      varPanel.open();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('autoDetectRoute.filterRoutes', async () => {
      const current = provider.getFilter();
      const query = await vscode.window.showInputBox({
        prompt: 'Filter routes by path or method',
        placeHolder: 'e.g. /login  or  POST',
        value: current,
      });
      // undefined = user pressed Escape (keep current filter)
      if (query !== undefined) {
        provider.setFilter(query);
      }
    })
  );

  // ── Initial scan ──────────────────────────────────────────────────────────
  void (async () => {
    // Seed BASE_URL variable from configured baseUrl (first run only)
    await varStore.ensureBaseUrl(config.baseUrl);

    provider.setLoading(true);
    const routes = await scanner.scanWorkspace();
    provider.setLoading(false);
    updateStatusBar(routes);

    watcher.start(context, scanner, provider);
    provider.onDidChangeTreeData(() => {
      const currentRoutes = scanner.getRoutes();
      updateStatusBar(currentRoutes);
      panel.notifyRoutesUpdated(currentRoutes.length);
    });
  })();
}

export function deactivate(): void {
  statusBarItem?.dispose();
}
