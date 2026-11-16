// Skill type definition
export interface Skill {
  id: string;
  name: string;
  description: string;
  enabled: boolean;       // Whether visible in popover
  isOfficial: boolean;    // "官方" badge
  isBuiltIn: boolean;     // Bundled with app, cannot be deleted
  updatedAt: number;      // Timestamp
  prompt: string;         // System prompt content
  skillPath: string;      // Absolute path to SKILL.md
  version?: string;       // Skill version from SKILL.md frontmatter
  isAppInstalled?: boolean;  // Located in app userData SKILLs root (installable → syncable to CLI)
  syncedToClaude?: boolean;  // Already synced to ~/.claude/skills/<id> (app-installed only)
  syncedToCodex?: boolean;   // Already synced to ~/.codex/skills/<id> (app-installed only)
}
