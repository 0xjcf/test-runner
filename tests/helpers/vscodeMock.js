const Module = require('node:module');
const path = require('node:path');

function installVscodeMock(overrides = {}) {
  const originalLoad = Module._load;

  const state = {
    visibleTextEditors: [],
    statusBarItems: [],
    warningMessages: [],
    infoMessages: [],
    errorMessages: [],
    executedCommands: [],
    decorationTypes: [],
    activeEditorListeners: [],
    visibleEditorsListeners: [],
    configurationOverrides: new Map(),
    configChangeListeners: new Set(),
    outputChannels: [],
  };

  class Range {
    constructor(startLine, startCharacter, endLine, endCharacter) {
      this.start = { line: startLine, character: startCharacter };
      this.end = { line: endLine, character: endCharacter };
    }
  }

  class ThemeIcon {
    constructor(id, color) {
      this.id = id;
      this.color = color;
    }
  }

  class ThemeColor {
    constructor(id) {
      this.id = id;
    }
  }

  class EventEmitter {
    constructor() {
      this.listeners = new Set();
    }

    event(listener) {
      this.listeners.add(listener);
      return {
        dispose: () => {
          this.listeners.delete(listener);
        },
      };
    }

    fire(data) {
      for (const listener of Array.from(this.listeners)) {
        listener(data);
      }
    }

    dispose() {
      this.listeners.clear();
    }
  }

  class TreeItem {
    constructor(label, collapsibleState) {
      this.label = label;
      this.collapsibleState = collapsibleState;
      this.description = undefined;
      this.iconPath = undefined;
      this.command = undefined;
      this.tooltip = undefined;
      this.contextValue = undefined;
      this.resourceUri = undefined;
    }
  }

  class StatusBarItem {
    constructor(alignment, priority) {
      this.alignment = alignment;
      this.priority = priority;
      this.text = '';
      this.tooltip = undefined;
      this.command = undefined;
      this.name = undefined;
      this.accessibilityInformation = undefined;
      this.backgroundColor = undefined;
      this.shown = false;
    }

    show() {
      this.shown = true;
    }

    dispose() {
      this.disposed = true;
    }
  }

  const vscode = {
    Range,
    ThemeIcon,
    ThemeColor,
    TreeItem,
    EventEmitter,
    StatusBarAlignment: {
      Left: 1,
      Right: 2,
    },
    TreeItemCollapsibleState: {
      None: 0,
      Collapsed: 1,
      Expanded: 2,
    },
    OverviewRulerLane: {
      Right: 4,
    },
    window: {
      get visibleTextEditors() {
        return state.visibleTextEditors;
      },
      set visibleTextEditors(value) {
        state.visibleTextEditors = value;
      },
      createTextEditorDecorationType(options) {
        const type = {
          options,
          disposed: false,
          dispose() {
            this.disposed = true;
          },
        };
        state.decorationTypes.push(type);
        return type;
      },
      createOutputChannel(name) {
        const channel = {
          name,
          lines: [],
          visible: false,
          disposed: false,
          appendLine(line) {
            this.lines.push(line);
          },
          show(preserveFocus) {
            this.visible = true;
            this.preserveFocus = preserveFocus;
          },
          hide() {
            this.visible = false;
          },
          clear() {
            this.lines.length = 0;
          },
          dispose() {
            this.disposed = true;
          },
        };
        state.outputChannels.push(channel);
        return channel;
      },
      onDidChangeActiveTextEditor(listener) {
        state.activeEditorListeners.push(listener);
        return { dispose: () => {} };
      },
      onDidChangeVisibleTextEditors(listener) {
        state.visibleEditorsListeners.push(listener);
        return { dispose: () => {} };
      },
      createStatusBarItem(alignment, priority) {
        const item = new StatusBarItem(alignment, priority);
        state.statusBarItems.push(item);
        return item;
      },
      showWarningMessage(message) {
        state.warningMessages.push(message);
        return Promise.resolve(undefined);
      },
      showErrorMessage(message, ...actions) {
        let resolve;
        const promise = new Promise((res) => {
          resolve = res;
        });
        state.errorMessages.push({ message, actions, resolve });
        return promise;
      },
      showInformationMessage(message, ...actions) {
        let resolve;
        const promise = new Promise((res) => {
          resolve = res;
        });
        state.infoMessages.push({ message, actions, resolve });
        return promise;
      },
    },
    workspace: {
      asRelativePath(fsPath) {
        if (!fsPath) {
          return '';
        }
        const absolute = path.isAbsolute(fsPath)
          ? fsPath
          : path.join(process.cwd(), fsPath);
        const relative = path.relative(process.cwd(), absolute);
        return relative && !relative.startsWith('..')
          ? relative || absolute
          : absolute;
      },
      get workspaceFolders() {
        return state.workspaceFolders || [];
      },
      set workspaceFolders(folders) {
        state.workspaceFolders = folders;
      },
      getConfiguration(section) {
        const override = state.configurationOverrides.get(section);
        if (override) {
          return override;
        }
        return {
          get: (_key, fallback) => fallback,
          inspect: () => ({})
        };
      },
      onDidChangeConfiguration(listener) {
        state.configChangeListeners.add(listener);
        return {
          dispose: () => state.configChangeListeners.delete(listener)
        };
      },
    },
    commands: {
      executeCommand(command, ...args) {
        state.executedCommands.push({ command, args });
        return Promise.resolve(undefined);
      },
    },
    Uri: {
      file(fsPath) {
        const absolute = path.isAbsolute(fsPath)
          ? fsPath
          : path.join(process.cwd(), fsPath);
        return {
          fsPath: absolute,
          toString() {
            return absolute;
          },
        };
      },
    },
  };

  Object.assign(vscode, overrides);

  state.fireConfigurationChange = (event) => {
    for (const listener of Array.from(state.configChangeListeners)) {
      listener(event);
    }
  };

  Module._load = function patched(request, parent, isMain) {
    if (request === 'vscode') {
      return vscode;
    }
    return originalLoad(request, parent, isMain);
  };

  return {
    vscode,
    state,
    restore() {
      Module._load = originalLoad;
    },
  };
}

module.exports = { installVscodeMock };
