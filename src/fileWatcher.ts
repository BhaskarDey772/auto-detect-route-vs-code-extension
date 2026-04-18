import * as vscode from 'vscode';
import { RouteScanner } from './routeScanner';
import { RouteProvider } from './routeProvider';

function debounce<T extends (...args: unknown[]) => unknown>(
  fn: T,
  delayMs: number
): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

export class FileWatcher {
  private watcher: vscode.FileSystemWatcher | undefined;

  start(
    context: vscode.ExtensionContext,
    scanner: RouteScanner,
    provider: RouteProvider
  ): void {
    this.watcher = vscode.workspace.createFileSystemWatcher(
      '**/*.{js,ts,mjs,cjs}',
      false, // create
      false, // change
      false  // delete
    );

    const rescan = debounce(async () => {
      const scanOnSave = vscode.workspace
        .getConfiguration('autoDetectRoute')
        .get<boolean>('scanOnSave', true);
      if (!scanOnSave) return;

      await scanner.scanWorkspace();
      provider.refresh();
    }, 800);

    this.watcher.onDidChange(rescan);
    this.watcher.onDidCreate(rescan);
    this.watcher.onDidDelete(rescan);

    context.subscriptions.push(this.watcher);
  }

  dispose(): void {
    this.watcher?.dispose();
  }
}
