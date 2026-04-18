import * as vscode from 'vscode';
import { Variable } from './types';

const STORAGE_KEY = 'autoDetectRoute.variables';

/** Matches {{VARIABLE_NAME}} — same syntax as Postman */
const VAR_PATTERN = /\{\{([a-zA-Z_][a-zA-Z0-9_]*)\}\}/g;

export class VariableStore {
  private cache: Variable[] | undefined;

  constructor(private readonly globalState: vscode.Memento) {}

  getAll(): Variable[] {
    if (!this.cache) {
      this.cache = this.globalState.get<Variable[]>(STORAGE_KEY, []);
    }
    return this.cache;
  }

  async setAll(variables: Variable[]): Promise<void> {
    this.cache = variables;
    await this.globalState.update(STORAGE_KEY, variables);
  }

  /**
   * Ensure BASE_URL variable exists. Called once at activation with the
   * configured baseUrl as the default. Does nothing if already present.
   */
  async ensureBaseUrl(defaultValue: string): Promise<void> {
    const vars = this.getAll();
    if (!vars.some((v) => v.name === 'BASE_URL')) {
      vars.unshift({ name: 'BASE_URL', value: defaultValue, enabled: true });
      await this.setAll(vars);
    }
  }

  /**
   * Replace all {{VAR_NAME}} occurrences in text with stored variable values.
   * Unresolved variables are left as-is.
   */
  substitute(text: string): string {
    if (!text || !text.includes('{{')) return text;
    const vars = this.getAll();
    const map = new Map(
      vars.filter((v) => v.enabled).map((v) => [v.name, v.value])
    );
    return text.replace(VAR_PATTERN, (_match, name) => map.get(name) ?? _match);
  }

  /**
   * Returns variable names referenced in text that are not defined/enabled.
   * Useful for showing warnings in the UI.
   */
  findUnresolved(text: string): string[] {
    if (!text || !text.includes('{{')) return [];
    const vars = this.getAll();
    const defined = new Set(
      vars.filter((v) => v.enabled).map((v) => v.name)
    );
    const unresolved: string[] = [];
    const regex = new RegExp(VAR_PATTERN.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      if (!defined.has(match[1])) unresolved.push(match[1]);
    }
    return unresolved;
  }
}
