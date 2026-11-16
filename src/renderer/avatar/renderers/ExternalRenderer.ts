// ExternalRenderer - placeholder for future external-driver renderers
// (FAY-UE5, Awesome-Digital-Human, etc.). Not implemented this phase.
// Defines the interface contract so external adapters can be plugged in later.

import type {
  AvatarRenderer,
  AvatarStateSnapshot,
  AvatarStateName,
} from "../types";

export class ExternalRenderer implements AvatarRenderer {
  readonly id = "external";
  readonly displayName = "External";

  async init(_container: HTMLElement): Promise<void> {
    throw new Error(
      "ExternalRenderer is not implemented. It is a placeholder for future " +
      "external-driver renderers like FAY-UE5 / Awesome-Digital-Human."
    );
  }

  dispose(): void {
    // no-op
  }

  update(_state: AvatarStateSnapshot, _timeMs: number): void {
    // External renderers receive state via IPC/network; not handled here yet.
  }

  onStateChange(_from: AvatarStateName, _to: AvatarStateName): void {
    // Forward to external process in future implementation.
  }
}
