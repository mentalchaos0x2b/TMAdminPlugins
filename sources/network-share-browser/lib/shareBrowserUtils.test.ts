import { describe, it, expect } from "vitest";
import {
  DEFAULT_SHARE_PATH,
  sortEntriesWindowsStyle,
  mapAndSortDirEntries,
  normalizeSharePath,
  isSameSharePath,
  getParentPath,
  formatFileSize,
  formatModifiedDate,
  getFolderLabelFromPath,
  normalizeBookmarks,
} from "./shareBrowserUtils";

describe("shareBrowserUtils", () => {
  describe("sortEntriesWindowsStyle", () => {
    it("places all directories before files and uses case-insensitive natural A-Z and А-Я sorting", () => {
      const input = [
        { name: "readme.txt", path: "\\\\pc\\_WORK\\readme.txt", isDir: false },
        { name: "file10.exe", path: "\\\\pc\\_WORK\\file10.exe", isDir: false },
        { name: "File2.exe", path: "\\\\pc\\_WORK\\File2.exe", isDir: false },
        { name: "Яндекс.exe", path: "\\\\pc\\_WORK\\Яндекс.exe", isDir: false },
        { name: "архив.zip", path: "\\\\pc\\_WORK\\архив.zip", isDir: false },
        { name: "zeta", path: "\\\\pc\\_WORK\\zeta", isDir: true },
        { name: "Alpha", path: "\\\\pc\\_WORK\\Alpha", isDir: true },
        { name: "папка10", path: "\\\\pc\\_WORK\\папка10", isDir: true },
        { name: "Папка2", path: "\\\\pc\\_WORK\\Папка2", isDir: true },
        { name: "База", path: "\\\\pc\\_WORK\\База", isDir: true },
      ];

      const sorted = sortEntriesWindowsStyle(input);

      // Directories first
      const dirs = sorted.filter((i) => i.isDir).map((i) => i.name);
      const files = sorted.filter((i) => !i.isDir).map((i) => i.name);
      expect(sorted.slice(0, dirs.length).every((i) => i.isDir)).toBe(true);
      expect(sorted.slice(dirs.length).every((i) => !i.isDir)).toBe(true);

      // Natural & case-insensitive within each group (Папка2 before папка10, File2 before file10)
      expect(dirs.indexOf("Папка2")).toBeLessThan(dirs.indexOf("папка10"));
      expect(dirs.indexOf("База")).toBeLessThan(dirs.indexOf("Папка2"));
      expect(dirs.indexOf("Alpha")).toBeLessThan(dirs.indexOf("zeta"));

      expect(files.indexOf("File2.exe")).toBeLessThan(files.indexOf("file10.exe"));
      expect(files.indexOf("file10.exe")).toBeLessThan(files.indexOf("readme.txt"));
      expect(files.indexOf("архив.zip")).toBeLessThan(files.indexOf("Яндекс.exe"));

      // Original array must not be mutated
      expect(input[0]?.name).toBe("readme.txt");
    });

    it("maps Rust DirEntry modifiedMs and sorts entries cleanly", () => {
      const sorted = mapAndSortDirEntries([
        { name: "setup.msi", path: "\\\\s\\w\\setup.msi", isDir: false, size: 2048, modifiedMs: 1700000000000 },
        { name: "Tools", path: "\\\\s\\w\\Tools", isDir: true, size: 0, modifiedMs: 1700000000000 },
      ]);

      expect(sorted.map((x) => x.name)).toEqual(["Tools", "setup.msi"]);
      expect(sorted[1]?.modified).toBe(1700000000000);
    });
  });

  describe("getParentPath", () => {
    it("resolves parent paths for UNC shares, Windows drives, and POSIX paths", () => {
      expect(getParentPath("\\\\pc5700\\_WORK\\Drivers\\Printer")).toBe("\\\\pc5700\\_WORK\\Drivers");
      expect(getParentPath("\\\\pc5700\\_WORK\\Drivers\\")).toBe("\\\\pc5700\\_WORK");
      expect(getParentPath("\\\\pc5700\\_WORK")).toBe("\\\\pc5700");
      expect(getParentPath("\\\\pc5700")).toBeNull();
      expect(getParentPath("\\\\")).toBeNull();

      expect(getParentPath("C:\\Users\\Admin\\Desktop")).toBe("C:\\Users\\Admin");
      expect(getParentPath("C:\\Users")).toBe("C:\\");
      expect(getParentPath("C:\\")).toBeNull();
      expect(getParentPath("C:")).toBeNull();

      expect(getParentPath("/var/log/app")).toBe("/var/log");
      expect(getParentPath("/var")).toBe("/");
      expect(getParentPath("/")).toBeNull();

      expect(getParentPath("")).toBeNull();
      expect(getParentPath("   ")).toBeNull();
    });
  });

  describe("formatFileSize", () => {
    it("formats byte sizes into human-readable units", () => {
      expect(formatFileSize(undefined)).toBe("—");
      expect(formatFileSize(null)).toBe("—");
      expect(formatFileSize(-5)).toBe("—");
      expect(formatFileSize(Number.NaN)).toBe("—");
      expect(formatFileSize(0)).toBe("0 B");
      expect(formatFileSize(512)).toBe("512 B");
      expect(formatFileSize(1024)).toBe("1 KB");
      expect(formatFileSize(1536)).toBe("1.5 KB");
      expect(formatFileSize(1024 * 1024)).toBe("1 MB");
      expect(formatFileSize(2.5 * 1024 * 1024 * 1024)).toBe("2.5 GB");
    });
  });

  describe("formatModifiedDate", () => {
    it("formats numeric ms timestamps, ISO strings, and Date instances as DD.MM.YYYY HH:mm", () => {
      const localDate = new Date(2026, 10, 24, 9, 5);
      expect(formatModifiedDate(localDate)).toBe("24.11.2026 09:05");
      expect(formatModifiedDate(localDate.getTime())).toBe("24.11.2026 09:05");
      expect(formatModifiedDate(String(localDate.getTime()))).toBe("24.11.2026 09:05");
      expect(formatModifiedDate(localDate.toISOString())).toBe("24.11.2026 09:05");

      expect(formatModifiedDate(null)).toBe("—");
      expect(formatModifiedDate(undefined)).toBe("—");
      expect(formatModifiedDate("")).toBe("—");
      expect(formatModifiedDate(0)).toBe("—");
      expect(formatModifiedDate("not-a-date")).toBe("—");
    });
  });

  describe("path & bookmark helpers", () => {
    it("normalizes and compares share paths case-insensitively", () => {
      expect(DEFAULT_SHARE_PATH).toBe("\\\\pc5700\\_WORK");
      expect(normalizeSharePath("  \\\\pc5700\\_WORK\\  ")).toBe("\\\\pc5700\\_WORK");
      expect(normalizeSharePath("C:\\")).toBe("C:\\");
      expect(isSameSharePath("\\\\PC5700\\_work\\", "\\\\pc5700\\_WORK")).toBe(true);
      expect(isSameSharePath("\\\\pc5700\\a", "\\\\pc5700\\b")).toBe(false);
    });

    it("extracts folder labels and deduplicates bookmarks", () => {
      expect(getFolderLabelFromPath("\\\\pc5700\\_WORK\\Install")).toBe("Install");
      expect(getFolderLabelFromPath("\\\\pc5700\\_WORK")).toBe("_WORK");
      expect(getFolderLabelFromPath("C:\\")).toBe("C:\\");

      const normalized = normalizeBookmarks([
        { id: "1", label: "Work", path: "\\\\pc5700\\_WORK\\" },
        { id: "2", label: "Duplicate", path: "\\\\PC5700\\_work" },
        { path: "\\\\pc5700\\_WORK\\Soft" },
        { label: "Invalid" },
        null,
      ]);

      expect(normalized).toHaveLength(2);
      expect(normalized[0]).toEqual({ id: "1", label: "Work", path: "\\\\pc5700\\_WORK" });
      expect(normalized[1]?.label).toBe("Soft");
      expect(normalized[1]?.path).toBe("\\\\pc5700\\_WORK\\Soft");
    });
  });
});
