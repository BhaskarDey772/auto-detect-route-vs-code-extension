import * as vscode from 'vscode';
import * as path from 'path';
import { DetectedRoute, HttpMethod } from './types';
import { RouteScanner } from './routeScanner';

const METHOD_COLORS: Record<HttpMethod, string> = {
  GET: '#61affe',
  POST: '#49cc90',
  PUT: '#fca130',
  PATCH: '#50e3c2',
  DELETE: '#f93e3e',
};

/** A single item in the sidebar tree */
export class RouteTreeItem extends vscode.TreeItem {
  public readonly route?: DetectedRoute;
  public children: RouteTreeItem[] = [];

  constructor(
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    route?: DetectedRoute
  ) {
    super(label, collapsibleState);
    this.route = route;

    if (route) {
      this.contextValue = 'route';
      this.description = path.basename(route.sourceFile);
      this.tooltip = `${route.sourceFile}:${route.sourceLine}`;
      this.iconPath = new vscode.ThemeIcon(
        'circle-filled',
        new vscode.ThemeColor(methodThemeColor(route.method))
      );
      this.command = {
        command: 'autoDetectRoute.openRoute',
        title: 'Open in Request Panel',
        arguments: [route],
      };
    } else {
      // Group header
      this.contextValue = 'routeGroup';
      this.iconPath = new vscode.ThemeIcon('folder');
    }
  }
}

function methodThemeColor(method: HttpMethod): string {
  // VS Code theme colors for tree items (these are recognized colors)
  const map: Record<HttpMethod, string> = {
    GET: 'charts.blue',
    POST: 'charts.green',
    PUT: 'charts.orange',
    PATCH: 'charts.yellow',
    DELETE: 'charts.red',
  };
  return map[method] ?? 'foreground';
}

export class RouteProvider implements vscode.TreeDataProvider<RouteTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<
    RouteTreeItem | undefined | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private _loading = false;
  private _filter = '';

  constructor(private readonly scanner: RouteScanner) {}

  getFilter(): string { return this._filter; }

  setFilter(query: string): void {
    this._filter = query.trim().toLowerCase();
    this._onDidChangeTreeData.fire();
  }

  /** Show/hide a loading indicator in the sidebar tree */
  setLoading(loading: boolean): void {
    this._loading = loading;
    this._onDidChangeTreeData.fire();
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: RouteTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: RouteTreeItem): RouteTreeItem[] {
    if (element) {
      return element.children;
    }
    if (this._loading) {
      const item = new RouteTreeItem(
        'Scanning routes…',
        vscode.TreeItemCollapsibleState.None
      );
      item.iconPath = new vscode.ThemeIcon('loading~spin');
      return [item];
    }
    return this.buildTopLevel();
  }

  private buildTopLevel(): RouteTreeItem[] {
    let routes = this.scanner.getRoutes();

    if (this._filter) {
      routes = routes.filter(
        (r) =>
          r.path.toLowerCase().includes(this._filter) ||
          r.method.toLowerCase().includes(this._filter)
      );
    }

    if (routes.length === 0) {
      const msg = this._filter
        ? `No routes match "${this._filter}"`
        : 'No routes found. Open a Node.js/Express workspace.';
      const empty = new RouteTreeItem(msg, vscode.TreeItemCollapsibleState.None);
      empty.iconPath = new vscode.ThemeIcon(this._filter ? 'search' : 'info');
      return [empty];
    }

    const groupBy = vscode.workspace
      .getConfiguration('autoDetectRoute')
      .get<string>('groupBy', 'file');

    if (groupBy === 'method') {
      return this.groupByMethod(routes);
    }
    return this.groupByFile(routes);
  }

  private groupByFile(routes: DetectedRoute[]): RouteTreeItem[] {
    const map = new Map<string, DetectedRoute[]>();
    for (const route of routes) {
      const key = route.sourceFile;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(route);
    }

    return [...map.entries()].map(([filePath, fileRoutes]) => {
      const label = path.basename(filePath);
      const group = new RouteTreeItem(
        label,
        vscode.TreeItemCollapsibleState.Expanded
      );
      group.description = vscode.workspace.asRelativePath(
        path.dirname(filePath)
      );
      group.tooltip = filePath;
      group.children = fileRoutes.map((r) =>
        new RouteTreeItem(
          `${r.method}  ${r.path}`,
          vscode.TreeItemCollapsibleState.None,
          r
        )
      );
      return group;
    });
  }

  private groupByMethod(routes: DetectedRoute[]): RouteTreeItem[] {
    const order: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
    const map = new Map<HttpMethod, DetectedRoute[]>();
    for (const method of order) map.set(method, []);

    for (const route of routes) {
      if (map.has(route.method)) {
        map.get(route.method)!.push(route);
      }
    }

    const items: RouteTreeItem[] = [];
    for (const method of order) {
      const methodRoutes = map.get(method)!;
      if (methodRoutes.length === 0) continue;

      const group = new RouteTreeItem(
        method,
        vscode.TreeItemCollapsibleState.Expanded
      );
      group.description = `${methodRoutes.length} route${methodRoutes.length > 1 ? 's' : ''}`;
      group.iconPath = new vscode.ThemeIcon(
        'circle-filled',
        new vscode.ThemeColor(methodThemeColor(method))
      );
      group.children = methodRoutes.map(
        (r) =>
          new RouteTreeItem(
            r.path,
            vscode.TreeItemCollapsibleState.None,
            r
          )
      );
      items.push(group);
    }
    return items;
  }
}

// Keep METHOD_COLORS exported in case we use it in webview generation
export { METHOD_COLORS };
