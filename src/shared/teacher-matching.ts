export interface TeacherAccountIdentity {
  id?: string;
  name: string;
  aliases?: string[];
}

/**
 * Normalize a teacher display name for safe matching:
 * - trims and NFC-normalizes Unicode
 * - converts full-width parentheses to ASCII parentheses
 * - collapses whitespace and removes spaces around parentheses
 * - lowercases ASCII letters
 */
export function normalizeTeacherKey(name?: string): string {
  if (!name) return "";
  return name
    .trim()
    .normalize("NFC")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/\s+/g, " ")
    .replace(/\s*\(\s*/g, "(")
    .replace(/\s*\)\s*/g, ")")
    .toLowerCase();
}

/**
 * Safely strip a trailing parenthetical tag like "胡老师(文科)" -> "胡老师",
 * ONLY when the base name ends with "老师" (so single surnames are never guessed).
 */
export function stripSafeTeacherAnnotation(normalizedKey: string): string {
  const match = /^(.+?老师)\([^()]+\)$/u.exec(normalizedKey);
  return match ? match[1].trim() : normalizedKey;
}

export function findMatchingTeacherAccount<T extends TeacherAccountIdentity>(
  teacherName: string | undefined,
  accounts: T[],
): T | undefined {
  const key = normalizeTeacherKey(teacherName);
  if (!key || !accounts.length) return undefined;

  // Tier 1: exact normalized account name
  const exact = accounts.filter((account) => normalizeTeacherKey(account.name) === key);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;

  // Tier 2: explicit alias match
  const byAlias = accounts.filter((account) =>
    (account.aliases ?? []).some((alias) => normalizeTeacherKey(alias) === key),
  );
  if (byAlias.length === 1) return byAlias[0];
  if (byAlias.length > 1) return undefined;

  // Tier 3: safe parenthetical suffix compatibility ("胡老师(文科)" <-> "胡老师")
  const strippedTarget = stripSafeTeacherAnnotation(key);
  const byBase = accounts.filter((account) => {
    const accountBase = stripSafeTeacherAnnotation(normalizeTeacherKey(account.name));
    if (accountBase === strippedTarget) return true;
    return (account.aliases ?? []).some(
      (alias) => stripSafeTeacherAnnotation(normalizeTeacherKey(alias)) === strippedTarget,
    );
  });
  return byBase.length === 1 ? byBase[0] : undefined;
}

export function canonicalTeacherKey(
  teacherName: string | undefined,
  accounts: TeacherAccountIdentity[] = [],
): string {
  const key = normalizeTeacherKey(teacherName);
  if (!key) return "";
  const matched = findMatchingTeacherAccount(teacherName, accounts);
  if (matched) return normalizeTeacherKey(matched.name);
  return stripSafeTeacherAnnotation(key);
}

export function teacherNamesMatch(
  left: string | undefined,
  right: string | undefined,
  accounts: TeacherAccountIdentity[] = [],
): boolean {
  const leftKey = canonicalTeacherKey(left, accounts);
  const rightKey = canonicalTeacherKey(right, accounts);
  return Boolean(leftKey && rightKey && leftKey === rightKey);
}
