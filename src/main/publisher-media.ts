import fs from "node:fs";
import path from "node:path";
import type { MatchedMediaFiles } from "../shared/publisher";

export const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v", ".webm"]);
export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const IGNORED_EXTENSIONS = new Set([".tmp", ".part", ".crdownload", ".download"]);

function normalizeKey(value: string): string {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\-_.,，。！？!?：:；;、（）()\[\]【】"'“”‘’]+/g, "");
}

function isUsableFile(filePath: string): fs.Stats | null {
  try {
    const base = path.basename(filePath);
    if (!base || base.startsWith(".") || base.startsWith("~$")) return null;
    const ext = path.extname(base).toLowerCase();
    if (IGNORED_EXTENSIONS.has(ext)) return null;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0) return null;
    return stat;
  } catch {
    return null;
  }
}

/**
 * Safely joins a relative path stored in Feishu (always using `/` separators)
 * onto the operator's local share root, blocking any `..` traversal or absolute escape.
 */
export function resolveSafeRelativePath(rootPath: string, relativePath: string): string | null {
  const root = String(rootPath || "").trim();
  const rel = String(relativePath || "").trim();
  if (!root || !rel) return null;
  if (/^[A-Za-z]:[\\/]/.test(rel) || rel.startsWith("/") || rel.startsWith("\\")) {
    return null;
  }
  const normalizedRel = rel.replace(/[\\/]+/g, path.sep);
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(resolvedRoot, normalizedRel);
  const relCheck = path.relative(resolvedRoot, resolvedTarget);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    return null;
  }
  return resolvedTarget;
}

export interface ImageDimensionReader {
  (filePath: string): { width: number; height: number } | null;
}

function classifyCoverKind(
  fileName: string,
  filePath: string,
  readImageSize?: ImageDimensionReader,
): "portrait" | "landscape" | null {
  const lower = fileName.toLowerCase();
  if (/(竖封|竖版|竖图|portrait|vertical|3x4|9x16)/i.test(lower)) return "portrait";
  if (/(横封|横版|横图|landscape|horizontal|4x3|16x9)/i.test(lower)) return "landscape";
  if (readImageSize) {
    const dim = readImageSize(filePath);
    if (dim && dim.width > 0 && dim.height > 0) {
      return dim.height > dim.width ? "portrait" : "landscape";
    }
  }
  return null;
}

function collectFilesFromFolder(folderPath: string): string[] {
  try {
    const entries = fs.readdirSync(folderPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
      .map((entry) => path.join(folderPath, entry.name))
      .filter((full) => isUsableFile(full) !== null);
  } catch {
    return [];
  }
}

function walkDirectories(rootDir: string, maxDepth: number): string[] {
  const result: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0 && result.length < 300) {
    const current = queue.shift()!;
    result.push(current.dir);
    if (current.depth >= maxDepth) continue;
    try {
      const entries = fs.readdirSync(current.dir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        queue.push({ dir: path.join(current.dir, entry.name), depth: current.depth + 1 });
      }
    } catch {
      // Ignore unreadable directories.
    }
  }
  return result;
}

function buildMatchedFromFiles(
  candidates: string[],
  matchedBy: MatchedMediaFiles["matchedBy"],
  folderPath: string,
  readImageSize?: ImageDimensionReader,
): MatchedMediaFiles {
  const out: MatchedMediaFiles = { folderPath, matchedBy };
  const sorted = candidates
    .map((filePath) => ({ filePath, stat: isUsableFile(filePath) }))
    .filter((item): item is { filePath: string; stat: fs.Stats } => item.stat !== null)
    .sort((a, b) => b.stat.size - a.stat.size);

  for (const { filePath, stat } of sorted) {
    const name = path.basename(filePath);
    const ext = path.extname(name).toLowerCase();
    if (VIDEO_EXTENSIONS.has(ext) && !out.videoPath) {
      out.videoPath = filePath;
      out.videoName = name;
      out.videoSize = stat.size;
      continue;
    }
    if (IMAGE_EXTENSIONS.has(ext)) {
      const kind = classifyCoverKind(name, filePath, readImageSize);
      if (kind === "portrait" && !out.portraitCoverPath) {
        out.portraitCoverPath = filePath;
        out.portraitCoverName = name;
      } else if (kind === "landscape" && !out.landscapeCoverPath) {
        out.landscapeCoverPath = filePath;
        out.landscapeCoverName = name;
      } else if (!out.portraitCoverPath) {
        out.portraitCoverPath = filePath;
        out.portraitCoverName = name;
      } else if (!out.landscapeCoverPath) {
        out.landscapeCoverPath = filePath;
        out.landscapeCoverName = name;
      }
    }
  }
  return out;
}

function fileMatchesToken(fileName: string, token: string): boolean {
  if (!token) return false;
  const lowerName = fileName.toLowerCase();
  const lowerToken = token.toLowerCase();
  return lowerName.startsWith(lowerToken) || lowerName.includes(lowerToken);
}

export interface ResolveMediaInput {
  shareRootPath: string;
  relativePathHint?: string;
  contentCode?: string;
  clipUid?: string;
  teacher?: string;
  title?: string;
  publishTimeMs?: number;
  readImageSize?: ImageDimensionReader;
}

/**
 * Resolves the 3 final delivery files (video + portrait cover + landscape cover)
 * from an operator's configured local/SMB share root without relying on any hardcoded drive letter.
 */
export function resolveClipMediaFiles(input: ResolveMediaInput): MatchedMediaFiles {
  const root = String(input.shareRootPath || "").trim();
  if (!root || !fs.existsSync(root)) return {};

  // 1. Try explicit relative path hint first (file or directory).
  if (input.relativePathHint?.trim()) {
    const resolved = resolveSafeRelativePath(root, input.relativePathHint.trim());
    if (resolved && fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        const dir = path.dirname(resolved);
        const siblingFiles = collectFilesFromFolder(dir);
        const stem = path.basename(resolved, path.extname(resolved)).replace(/_成片$/i, "");
        const paired = siblingFiles.filter((fp) => path.basename(fp).startsWith(stem));
        return buildMatchedFromFiles(
          paired.length > 0 ? paired : [resolved],
          "relative_path",
          dir,
          input.readImageSize,
        );
      }
      if (stat.isDirectory()) {
        const files = collectFilesFromFolder(resolved);
        if (files.length > 0) {
          return buildMatchedFromFiles(files, "relative_path", resolved, input.readImageSize);
        }
      }
    }
  }

  const dirs = walkDirectories(root, 4);
  const contentCode = String(input.contentCode || "").trim();
  const clipUid = String(input.clipUid || "").trim();
  const titleKey = normalizeKey(input.title || "");
  const teacherKey = normalizeKey(input.teacher || "");

  // Prefer matching directories containing teacher name first when multiple exist.
  const orderedDirs = [...dirs].sort((a, b) => {
    const aHasTeacher = teacherKey && normalizeKey(a).includes(teacherKey) ? 0 : 1;
    const bHasTeacher = teacherKey && normalizeKey(b).includes(teacherKey) ? 0 : 1;
    return aHasTeacher - bHasTeacher || a.length - b.length;
  });

  // 2. Match by contentCode (e.g. RY-NODATE-b72LPK)
  if (contentCode && contentCode.length >= 6) {
    for (const dir of orderedDirs) {
      const files = collectFilesFromFolder(dir).filter((fp) =>
        fileMatchesToken(path.basename(fp), contentCode),
      );
      if (files.length > 0) {
        return buildMatchedFromFiles(files, "content_code", dir, input.readImageSize);
      }
    }
  }

  // 3. Match by clipUid (e.g. clip_d96ff7b99...)
  if (clipUid && clipUid.length >= 10) {
    for (const dir of orderedDirs) {
      const files = collectFilesFromFolder(dir).filter((fp) =>
        fileMatchesToken(path.basename(fp), clipUid),
      );
      if (files.length > 0) {
        return buildMatchedFromFiles(files, "clip_uid", dir, input.readImageSize);
      }
    }
  }

  // 4. Match by normalized title
  if (titleKey.length >= 4) {
    for (const dir of orderedDirs) {
      const files = collectFilesFromFolder(dir).filter((fp) =>
        normalizeKey(path.basename(fp)).includes(titleKey),
      );
      if (files.length > 0) {
        return buildMatchedFromFiles(files, "title", dir, input.readImageSize);
      }
    }
  }

  return {};
}

export function copyFilesSafelyToDir(
  sourcePaths: string[],
  destinationDir: string,
): string[] {
  fs.mkdirSync(destinationDir, { recursive: true });
  const copied: string[] = [];
  for (const src of sourcePaths) {
    if (!src || !isUsableFile(src)) continue;
    const dest = path.join(destinationDir, path.basename(src));
    const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dest);
    copied.push(dest);
  }
  return copied;
}
