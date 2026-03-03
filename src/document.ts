import * as vscode from "vscode";
import * as path from "path";
import { logDebug } from "./log";

export class ExcalidrawDocument implements vscode.CustomDocument {
  uri: vscode.Uri;
  content: Uint8Array;

  private _onDidContentChange = new vscode.EventEmitter<void>();
  public onDidContentChange = this._onDidContentChange.event;

  private _onDidExternalChange = new vscode.EventEmitter<Uint8Array>();
  public onDidExternalChange = this._onDidExternalChange.event;

  private _isSaving = false;
  private _isHandlingExternalChange = false;
  private _pendingExternalChangeCheck = false;
  private _lastObservedMtime: number | undefined;
  private _lastObservedSize: number | undefined;

  public readonly contentType;

  getContentType(): string {
    switch (path.parse(this.uri.fsPath).ext) {
      case ".svg":
        return "image/svg+xml";
      case ".png":
        return "image/png";
      default:
        return "application/json";
    }
  }

  constructor(uri: vscode.Uri, content: Uint8Array) {
    this.uri = uri;
    this.content = content;
    this.contentType = this.getContentType();
  }

  async revert() {
    const content = await vscode.workspace.fs.readFile(this.uri);
    this.content = content;
  }

  async backup(destination: vscode.Uri): Promise<vscode.CustomDocumentBackup> {
    await this.saveAs(destination);
    return {
      id: destination.toString(),
      delete: async () => {
        try {
          await vscode.workspace.fs.delete(destination);
        } catch (e) {}
      },
    };
  }

  async save() {
    this._isSaving = true;
    await this.saveAs(this.uri);
    await this.updateObservedStat();
    logDebug(`save() completed uri=${this.uri.toString()}`);
    // Delay clearing the flag to avoid racing with the file watcher
    setTimeout(() => { this._isSaving = false; }, 500);
  }

  async update(content: Uint8Array) {
    this._isSaving = true;
    this.content = content;
    logDebug(`update() in-memory content updated bytes=${content.byteLength}`);
    this._onDidContentChange.fire();
    setTimeout(() => { this._isSaving = false; }, 500);
  }

  async handleExternalChange(source: "watcher" | "poller" = "poller") {
    if (this._isHandlingExternalChange) {
      this._pendingExternalChangeCheck = true;
      logDebug(`handleExternalChange queued: source=${source}`);
      return;
    }
    this._isHandlingExternalChange = true;
    try {
      do {
        this._pendingExternalChangeCheck = false;
        const stat = await this.readStat();
        const statChanged = this.hasStatChanged(stat);
        if (!statChanged && source !== "watcher") {
          logDebug("handleExternalChange no-op: stat unchanged");
          continue;
        }

        let newContent: Uint8Array;
      try {
        newContent = await vscode.workspace.fs.readFile(this.uri);
      } catch (e) {
          // Some remote file systems save atomically via delete+create.
          // During that short window the file can be unreadable.
          logDebug(`handleExternalChange read failed: ${String(e)}`);
          continue;
      }
      if (uint8ArrayEquals(newContent, this.content)) {
        this.updateObservedStatFrom(stat);
        logDebug("handleExternalChange no-op: content unchanged");
        continue;
      }
        this.content = newContent;
        this.updateObservedStatFrom(stat);
        logDebug(
          `handleExternalChange changed: newBytes=${newContent.byteLength}`
        );
        this._onDidExternalChange.fire(newContent);
      } while (this._pendingExternalChangeCheck);
    } finally {
      this._isHandlingExternalChange = false;
    }
  }

  async saveAs(destination: vscode.Uri) {
    return vscode.workspace.fs.writeFile(destination, this.content);
  }

  private async readStat() {
    const stat = await vscode.workspace.fs.stat(this.uri);
    return { mtime: stat.mtime, size: stat.size };
  }

  private hasStatChanged(stat: { mtime: number; size: number }) {
    return (
      this._lastObservedMtime !== stat.mtime ||
      this._lastObservedSize !== stat.size
    );
  }

  private updateObservedStatFrom(stat: { mtime: number; size: number }) {
    this._lastObservedMtime = stat.mtime;
    this._lastObservedSize = stat.size;
  }

  private async updateObservedStat() {
    try {
      const stat = await this.readStat();
      this.updateObservedStatFrom(stat);
    } catch (e) {
      logDebug(`updateObservedStat failed: ${String(e)}`);
    }
  }

  private readonly _onDidDispose = new vscode.EventEmitter<void>();
  /**
   * Fired when the document is disposed of.
   */
  public readonly onDidDispose = this._onDidDispose.event;

  dispose(): void {
    this._onDidDispose.fire();
    this._onDidContentChange.dispose();
    this._onDidExternalChange.dispose();
  }
}

function uint8ArrayEquals(a: Uint8Array, b: Uint8Array) {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}
