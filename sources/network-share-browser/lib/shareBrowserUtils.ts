export const DEFAULT_SHARE_PATH = "\\\\pc5700\\_WORK";

export interface ShareEntry {
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  modified?: string | number | null;
}

export interface RawDirEntry {
  name: string;
  path: string;
  isDir?: boolean;
  isFile?: boolean;
  size?: number;
  modifiedMs?: number | null;
  modifiedAt?: string | null;
  modified?: string | number | null;
}

export interface ShareBookmark {
  id: string;
  label: string;
  path: string;
}

/**
 * Сортирует список папок и файлов по правилам Проводника Windows:
 * сначала папки (isDir === true), затем файлы (isDir === false);
 * внутри каждой группы — естественная регистронезависимая сортировка (A–Z, А–Я, числа).
 */
export function sortEntriesWindowsStyle<T extends { name: string; isDir: boolean }>(
  entries: readonly T[],
): T[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) {
      return a.isDir ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, {
      numeric: true,
      sensitivity: "base",
    });
  });
}

/**
 * Преобразует сырые записи `dir.read` (включая `modifiedMs` из Rust) и сортирует их.
 */
export function mapAndSortDirEntries(rawEntries: readonly RawDirEntry[]): ShareEntry[] {
  const mapped: ShareEntry[] = rawEntries.map((entry) => ({
    name: entry.name,
    path: entry.path,
    isDir: Boolean(entry.isDir),
    size: typeof entry.size === "number" ? entry.size : undefined,
    modified: entry.modifiedMs ?? entry.modifiedAt ?? entry.modified ?? null,
  }));
  return sortEntriesWindowsStyle(mapped);
}

/**
 * Нормализует путь Windows/UNC/POSIX (убирает пробелы по краям и завершающие слеши, сохраняя корень).
 */
export function normalizeSharePath(path: string): string {
  const trimmed = path.trim();
  if (!trimmed) return "";

  if (/^[/\\]+$/.test(trimmed)) {
    return trimmed.startsWith("\\\\") ? "\\\\" : "/";
  }

  if (/^[a-zA-Z]:[/\\]*$/.test(trimmed)) {
    const sep = trimmed.includes("/") && !trimmed.includes("\\") ? "/" : "\\";
    return `${trimmed[0]}:${sep}`;
  }

  return trimmed.replace(/[/\\]+$/, "");
}

/**
 * Сравнивает два пути без учёта регистра и завершающих слешей.
 */
export function isSameSharePath(a: string, b: string): boolean {
  const normA = normalizeSharePath(a);
  const normB = normalizeSharePath(b);
  if (!normA || !normB) return false;
  return normA.toLowerCase() === normB.toLowerCase();
}

/**
 * Возвращает родительский каталог или `null`, если текущий путь является корневым/пустым.
 */
export function getParentPath(path: string): string | null {
  const raw = path.trim();
  if (!raw) return null;

  if (/^[/\\]+$/.test(raw)) return null;
  if (/^[a-zA-Z]:[/\\]*$/.test(raw)) return null;

  const normalized = raw.replace(/[/\\]+$/, "");
  if (!normalized) return null;

  const isUnc = normalized.startsWith("\\\\") || normalized.startsWith("//");
  const lastSlash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));

  if (isUnc) {
    if (lastSlash <= 1) return null;
    return normalized.substring(0, lastSlash);
  }

  if (lastSlash === -1) {
    return null;
  }

  if (lastSlash === 0 && normalized.startsWith("/")) {
    return "/";
  }

  let parent = normalized.substring(0, lastSlash);
  if (parent.endsWith(":")) {
    const sep = normalized.includes("/") && !normalized.includes("\\") ? "/" : "\\";
    parent += sep;
  }
  return parent || null;
}

/**
 * Форматирует размер файла в человекочитаемый вид (B, KB, MB, GB, TB).
 */
export function formatFileSize(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes === 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  const k = 1024;
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  if (idx === 0) {
    return `${Math.round(bytes)} B`;
  }
  const scaled = bytes / Math.pow(k, idx);
  const formatted = scaled >= 100 ? Math.round(scaled).toString() : Number(scaled.toFixed(1)).toString();
  return `${formatted} ${units[idx]}`;
}

/**
 * Форматирует дату изменения (timestamp в мс, ISO-строку или Date) в формат `DD.MM.YYYY HH:mm`.
 */
export function formatModifiedDate(val?: string | number | Date | null): string {
  if (val === undefined || val === null || val === "") {
    return "—";
  }

  let date: Date;
  if (val instanceof Date) {
    date = val;
  } else if (typeof val === "number") {
    if (!Number.isFinite(val) || val <= 0) return "—";
    date = new Date(val);
  } else {
    const trimmed = val.trim();
    if (!trimmed) return "—";
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (!Number.isFinite(numeric) || numeric <= 0) return "—";
      date = new Date(numeric);
    } else {
      date = new Date(trimmed);
    }
  }

  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  const pad = (n: number): string => String(n).padStart(2, "0");
  const day = pad(date.getDate());
  const month = pad(date.getMonth() + 1);
  const year = date.getFullYear();
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  return `${day}.${month}.${year} ${hours}:${minutes}`;
}

/**
 * Извлекает компактное имя закладки из пути (последний сегмент пути).
 */
export function getFolderLabelFromPath(path: string): string {
  const normalized = normalizeSharePath(path);
  if (!normalized) return "Папка";
  if (/^[a-zA-Z]:[/\\]$/.test(normalized) || normalized === "/") {
    return normalized;
  }
  const cleanForSplit = normalized.replace(/^\\\\|^\/\//, "");
  const parts = cleanForSplit.split(/[/\\]+/).filter(Boolean);
  return parts[parts.length - 1] ?? normalized;
}

/**
 * Генерирует уникальный идентификатор закладки.
 */
export function createBookmarkId(): string {
  return `bm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Безопасно нормализует массив закладок из хранилища или конфигурации блока.
 */
export function normalizeBookmarks(raw: unknown): ShareBookmark[] {
  if (!Array.isArray(raw)) return [];
  const result: ShareBookmark[] = [];
  const seenPaths = new Set<string>();

  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.path !== "string") continue;

    const cleanPath = normalizeSharePath(rec.path);
    if (!cleanPath) continue;

    const dedupeKey = cleanPath.toLowerCase();
    if (seenPaths.has(dedupeKey)) continue;
    seenPaths.add(dedupeKey);

    const rawLabel = typeof rec.label === "string" ? rec.label.trim() : "";
    const rawId = typeof rec.id === "string" ? rec.id.trim() : "";

    result.push({
      id: rawId || `bm-${idx}-${dedupeKey.slice(0, 12)}`,
      label: rawLabel || getFolderLabelFromPath(cleanPath),
      path: cleanPath,
    });
  }

  return result;
}
