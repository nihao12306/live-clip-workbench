import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrateLegacyUserDataIfNeeded } from "../src/main/user-data-migration";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("legacy community userData migration", () => {
  it("copies sqlite and credential files from legacy community folder when target is empty", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "user-data-migrate-"));
    tempDirs.push(root);
    const legacyDir = path.join(root, "直播切片工作台社区版");
    const targetDir = path.join(root, "live-clip-workbench");
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "workbench.sqlite"), "SQLITE_CONTENT");
    fs.writeFileSync(path.join(legacyDir, "deepseek.key"), "KEY_BYTES");
    fs.writeFileSync(path.join(legacyDir, "feishu-auth.bin"), "AUTH_BYTES");

    const result = migrateLegacyUserDataIfNeeded(targetDir);

    expect(result.migrated).toBe(true);
    expect(result.sourceDir).toBe(legacyDir);
    expect(result.copiedFiles).toEqual(["workbench.sqlite", "deepseek.key", "feishu-auth.bin"]);
    expect(fs.readFileSync(path.join(targetDir, "workbench.sqlite"), "utf8")).toBe("SQLITE_CONTENT");
    // Original legacy folder must remain intact as backup.
    expect(fs.existsSync(path.join(legacyDir, "workbench.sqlite"))).toBe(true);
  });

  it("never overwrites existing data in target userData directory", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "user-data-keep-"));
    tempDirs.push(root);
    const legacyDir = path.join(root, "直播切片工作台社区版");
    const targetDir = path.join(root, "live-clip-workbench");
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "workbench.sqlite"), "OLD_DB");
    fs.writeFileSync(path.join(targetDir, "workbench.sqlite"), "EXISTING_DB");

    const result = migrateLegacyUserDataIfNeeded(targetDir);

    expect(result.migrated).toBe(false);
    expect(result.copiedFiles).toEqual([]);
    expect(fs.readFileSync(path.join(targetDir, "workbench.sqlite"), "utf8")).toBe("EXISTING_DB");
  });
});
