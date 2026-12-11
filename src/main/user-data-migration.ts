import fs from "node:fs";
import path from "node:path";

const LEGACY_USER_DATA_DIR_NAMES = [
  "直播切片工作台社区版",
  "live-clip-workbench-community",
  "直播切片工作台",
];

const CORE_USER_DATA_FILES = [
  "workbench.sqlite",
  "deepseek.key",
  "feishu-app.secret",
  "feishu-auth.bin",
];

export interface UserDataMigrationResult {
  migrated: boolean;
  sourceDir?: string;
  copiedFiles: string[];
}

function fileSize(filePath: string): number {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

function fileMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * When upgrading from the legacy community edition ("直播切片工作台社区版") to the
 * unified "直播切片工作台", copy the core SQLite database and encrypted credential
 * files into the new userData folder if the new folder has not been initialized yet.
 *
 * Existing data in `currentUserDataDir` is NEVER overwritten, and the legacy folder
 * is NEVER deleted (it remains as a safe backup).
 */
export function migrateLegacyUserDataIfNeeded(
  currentUserDataDir: string,
  legacyDirNames: string[] = LEGACY_USER_DATA_DIR_NAMES,
): UserDataMigrationResult {
  const targetDb = path.join(currentUserDataDir, "workbench.sqlite");
  if (fileSize(targetDb) > 0) {
    return { migrated: false, copiedFiles: [] };
  }

  const parentDir = path.dirname(currentUserDataDir);
  const currentResolved = path.resolve(currentUserDataDir);

  const candidates = legacyDirNames
    .map((name) => path.resolve(parentDir, name))
    .filter((candidate) => candidate !== currentResolved)
    .map((candidate) => ({
      dir: candidate,
      dbPath: path.join(candidate, "workbench.sqlite"),
    }))
    .filter((item) => fileSize(item.dbPath) > 0)
    .sort((left, right) => fileMtime(right.dbPath) - fileMtime(left.dbPath));

  const best = candidates[0];
  if (!best) {
    return { migrated: false, copiedFiles: [] };
  }

  fs.mkdirSync(currentUserDataDir, { recursive: true });
  const copiedFiles: string[] = [];
  for (const fileName of CORE_USER_DATA_FILES) {
    const sourcePath = path.join(best.dir, fileName);
    const destPath = path.join(currentUserDataDir, fileName);
    if (fileSize(sourcePath) <= 0 || fs.existsSync(destPath)) continue;
    fs.copyFileSync(sourcePath, destPath);
    copiedFiles.push(fileName);
  }

  return {
    migrated: copiedFiles.length > 0,
    sourceDir: best.dir,
    copiedFiles,
  };
}
