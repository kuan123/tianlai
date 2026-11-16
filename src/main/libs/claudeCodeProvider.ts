import fs from 'fs';
import type { CcHookInstaller, HookInstallResult, HookStatus } from './ccHookInstaller';
import { isCurlAvailable, getCcSettingsPath } from './ccHookInstaller';
import type { WebhookServer, ParsedCcHookEvent } from '../webhookServer';
import type { ToolMonitorProvider, ToolMonitorProviderStatus, ToolMonitorSource } from './toolMonitorTypes';
import type { CcAnnounceEffectKey } from './ccExternalAnnouncer';

export interface ClaudeCodeProviderDeps {
  createInstaller(): CcHookInstaller;
  createWebhookServer(): WebhookServer;
  onCcEvent: (event: ParsedCcHookEvent) => void;
  /** webhook 路由 token getter（运行时读取，token 轮换即时生效） */
  getToken(): string;
  getPrivacy(): boolean;
}

/**
 * ClaudeCodeProvider — wraps the existing hook-injection chain behind the
 * ToolMonitorProvider interface. Pure adapter: behavior identical to the
 * previous inline startCcMonitor/stopCcMonitor in main.ts.
 */
export class ClaudeCodeProvider implements ToolMonitorProvider {
  readonly id: ToolMonitorSource = 'claude';
  readonly supportedEvents: readonly CcAnnounceEffectKey[] =
    ['accepted', 'permission', 'complete', 'sessionStart', 'toolProgress'];

  private installer: CcHookInstaller | null = null;
  private server: WebhookServer | null = null;
  private deps: ClaudeCodeProviderDeps;

  constructor(deps: ClaudeCodeProviderDeps) {
    this.deps = deps;
  }

  start(getEnabled: () => boolean): void {
    if (!this.installer) this.installer = this.deps.createInstaller();
    if (!this.server) {
      // Static port: hook commands embed 127.0.0.1:<port> literally — no drift.
      // The constructor's default cubic route stays inert on this dedicated
      // instance (no-op onEvent) and cannot collide with /webhook/cc.
      const server = this.deps.createWebhookServer();
      const added = server.addRoute(server.createCcRoute({
        // Getters, not snapshots: token/privacy flips at runtime take effect
        // without recreating the server (port is static, so no restart needed).
        token: () => this.deps.getToken(),
        privacyMode: () => this.deps.getPrivacy(),
        onCcEvent: (e) => { void this.deps.onCcEvent(e); },
      }));
      if (!added) {
        // Defensive only. Log and keep the server null instead of throwing —
        // start() runs on the app-ready path where a throw would crash startup.
        console.error('[ClaudeCodeProvider] Failed to register /webhook/cc route (path conflict)');
        server.stop();
        return;
      }
      this.server = server;
      server.start().catch((err: any) => {
        console.error('[ClaudeCodeProvider] webhook server failed:', err?.message || err);
        if (this.server === server) this.server = null;
      });
    }
    this.installer.startWatching(getEnabled);
  }

  /** Reconcile hooks against the switch (ex-ccHookInstaller.reconcile callers). */
  reconcile(enabled: boolean): HookInstallResult {
    if (!this.installer) this.installer = this.deps.createInstaller();
    return this.installer.reconcile(enabled);
  }

  updateInstallerDeps(deps: Parameters<CcHookInstaller['updateDeps']>[0]): void {
    // Lazily create so the first startCcMonitor call applies full deps
    // (port/token/privacyMode) before reconcile — matches the previous inline
    // "new CcHookInstaller({port, token, privacyMode})" first-run behavior.
    if (!this.installer) this.installer = this.deps.createInstaller();
    this.installer.updateDeps(deps);
  }

  /** Installer-only status — feeds the settings UI "check hooks" IPC shape. */
  getInstallerStatus(): HookStatus | null {
    return this.installer ? this.installer.getStatus() : null;
  }

  stop(): void {
    this.installer?.reconcile(false); // switch off -> remove our hooks
    this.installer?.stopWatching();
    if (this.server) {
      this.server.stop();
      this.server = null;
    }
  }

  /** App-quit cleanup: remove hooks, dispose the installer, stop the server. */
  dispose(): void {
    if (this.installer) {
      try { this.installer.reconcile(false); } catch (error) { console.warn('[ClaudeCodeProvider] cleanup reconcile failed:', error); }
      this.installer.dispose();
      this.installer = null;
    }
    if (this.server) {
      this.server.stop();
      this.server = null;
    }
  }

  getStatus(): ToolMonitorProviderStatus {
    const settingsPath = getCcSettingsPath();
    const exists = fs.existsSync(settingsPath);
    const status = this.installer?.getStatus();
    return {
      available: exists,
      running: !!this.server?.isRunning(),
      detail: this.server
        ? `http://127.0.0.1:${this.server.getActualPort()}/webhook/cc · ${settingsPath}`
        : settingsPath,
      ...(status?.parseError ? { detail: `parse error: ${status.parseError}` } : {}),
    };
  }

  async check(): Promise<ToolMonitorProviderStatus> {
    return this.getStatus();
  }

  static isCurlOk(): boolean {
    return isCurlAvailable();
  }
}
