import * as vscode from 'vscode';

export class ConfigManager {
  get baseUrl(): string {
    return vscode.workspace
      .getConfiguration('autoDetectRoute')
      .get<string>('baseUrl', 'http://localhost:3000');
  }

  get groupBy(): 'file' | 'method' {
    return vscode.workspace
      .getConfiguration('autoDetectRoute')
      .get<'file' | 'method'>('groupBy', 'file');
  }

  get scanOnSave(): boolean {
    return vscode.workspace
      .getConfiguration('autoDetectRoute')
      .get<boolean>('scanOnSave', true);
  }

  async promptSetBaseUrl(): Promise<void> {
    const current = this.baseUrl;
    const input = await vscode.window.showInputBox({
      prompt: 'Enter the base URL for requests',
      value: current,
      placeHolder: 'http://localhost:3000',
      validateInput: (value) => {
        try {
          new URL(value);
          return null;
        } catch {
          return 'Please enter a valid URL (e.g. http://localhost:3000)';
        }
      },
    });
    if (input !== undefined) {
      await vscode.workspace
        .getConfiguration('autoDetectRoute')
        .update('baseUrl', input, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(
        `Auto Detect Route: base URL set to ${input}`
      );
    }
  }
}
