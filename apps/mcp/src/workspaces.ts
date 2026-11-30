/**
 * Which Plunk workspace a tool call acts on.
 *
 * With one workspace nothing here is visible: every call uses its key. With
 * several, each tool gains a required `workspace` argument, and `register()` runs
 * the handler inside that workspace's scope. The client reads its key from the
 * scope at request time, so the tool modules never handle workspace selection
 * themselves — and cannot get it wrong.
 *
 * The scope is deliberately per call, never a "current workspace" the agent sets
 * once: that kind of state outlives the agent's memory of having set it (a
 * summarised context, say), and the next send would go to whichever workspace was
 * selected last. An explicit argument puts the target in every call.
 */

import {AsyncLocalStorage} from 'node:async_hooks';

import type {PlunkMcpConfig, WorkspaceKeys} from './config.js';

export interface WorkspaceCredentials extends WorkspaceKeys {
  /** The configured workspace name. Absent for a plain `PLUNK_API_KEY` setup. */
  name?: string;
}

const scope = new AsyncLocalStorage<WorkspaceCredentials>();

/** The workspace the current tool call targets, when the server spans several. */
export function activeWorkspace(): WorkspaceCredentials | undefined {
  return scope.getStore();
}

export class WorkspaceRouter {
  private readonly workspaces: Map<string, WorkspaceCredentials>;
  private readonly fallback?: WorkspaceCredentials;

  constructor(config: PlunkMcpConfig) {
    this.workspaces = new Map(Object.entries(config.workspaces ?? {}).map(([name, keys]) => [name, {...keys, name}]));

    if (this.workspaces.size === 1) {
      this.fallback = [...this.workspaces.values()][0];
    } else if (this.workspaces.size === 0) {
      if (!config.apiKey) {
        throw new Error('Plunk MCP config needs either an apiKey or at least one entry in workspaces.');
      }

      this.fallback = {apiKey: config.apiKey, publicKey: config.publicKey};
    }
  }

  /** Workspace names the agent chooses between. Empty unless there are at least two. */
  get names(): string[] {
    return this.fallback ? [] : [...this.workspaces.keys()].sort();
  }

  /** Runs `fn` with the named workspace's credentials active. */
  run<T>(name: string, fn: () => T): T {
    const workspace = this.workspaces.get(name);

    // The `workspace` schema is an enum of configured names, so the SDK rejects
    // anything else before it gets here. This guards direct callers.
    if (!workspace) {
      throw new Error(`Unknown Plunk workspace "${name}". Configured workspaces: ${this.names.join(', ')}.`);
    }

    return scope.run(workspace, fn);
  }

  /** Credentials for the request being made right now. */
  current(): WorkspaceCredentials {
    const workspace = this.fallback ?? scope.getStore();

    if (!workspace) {
      throw new Error('No Plunk workspace is active. Requests must be made from inside a registered tool.');
    }

    return workspace;
  }
}
