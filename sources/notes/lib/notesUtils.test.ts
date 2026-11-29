// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  isValidIpv4,
  isValidHostname,
  findTargetMatches,
  highlightTargetsInHtml,
  stripTargetHighlightsInHtml,
  sanitizeNotesHtml,
  plainTextToNotesHtml,
  notesHtmlToPlainText,
  getLineCountFromHtml,
  storedNotesToHtml,
  captureEditorSelectionOffsets,
  restoreEditorSelectionOffsets,
} from "./notesUtils";

describe("notesUtils", () => {
  describe("isValidIpv4", () => {
    it("accepts valid IPv4 addresses and rejects invalid ones", () => {
      expect(isValidIpv4("192.168.1.10")).toBe(true);
      expect(isValidIpv4("10.0.0.1")).toBe(true);
      expect(isValidIpv4("0.0.0.0")).toBe(true);
      expect(isValidIpv4("255.255.255.255")).toBe(true);

      expect(isValidIpv4("256.1.1.1")).toBe(false);
      expect(isValidIpv4("192.168.1.999")).toBe(false);
      expect(isValidIpv4("192.168.1")).toBe(false);
      expect(isValidIpv4("1.2.3.4.5")).toBe(false);
      expect(isValidIpv4("192.168.01.1")).toBe(false);
    });
  });

  describe("isValidHostname & findTargetMatches", () => {
    it("detects short PC names and FQDNs accurately", () => {
      const text =
        "Проверить pc1, pc123, pc1234, nb1, nb1234, ws-01, srv-dc01, \\\\fs2\\share, pc123.corp.local и fs2.domain.ru (host.local)";
      const matches = findTargetMatches(text, {
        detectHostnames: true,
        detectIpAddresses: true,
      });

      expect(matches.map((m) => m.target)).toEqual([
        "pc1",
        "pc123",
        "pc1234",
        "nb1",
        "nb1234",
        "ws-01",
        "srv-dc01",
        "fs2",
        "pc123.corp.local",
        "fs2.domain.ru",
        "host.local",
      ]);
      expect(matches.every((m) => m.kind === "hostname")).toBe(true);
    });

    it("detects IPv4 addresses without false positives on malformed IPs", () => {
      const text =
        "Узлы: 192.168.1.10, \\\\10.0.0.5\\c$, http://172.16.0.2:8080, конец 10.12.4.87. Битые: 256.1.1.1, 192.168.1.999, 1.2.3.4.5";
      const matches = findTargetMatches(text, {
        detectHostnames: true,
        detectIpAddresses: true,
      });

      expect(matches.map((m) => m.target)).toEqual([
        "192.168.1.10",
        "10.0.0.5",
        "172.16.0.2",
        "10.12.4.87",
      ]);
      expect(matches.every((m) => m.kind === "ip")).toBe(true);
    });

    it("avoids false positives on regular words, files, emails, hex colors, and common tech tokens", () => {
      const text = [
        "Обычные слова: server admin notes password local check ping привет мир",
        "С дефисами: read-only auto-save e-mail wi-fi line-height",
        "Файлы: readme.txt install.bat config.json PSX.exe NotesBlock.vue archive.tar.gz",
        "Техтокены: utf-8 utf8 base64 sha256 win10 win11 system32 x64 v1 v2",
        "Почта и цвета: admin@corp.local support@example.com #ff6b81 notes_pc1",
        "Свойства кода: props.block.config window.localStorage console.log",
      ].join("\n");

      const matches = findTargetMatches(text, {
        detectHostnames: true,
        detectIpAddresses: true,
      });

      expect(matches).toEqual([]);
      expect(isValidHostname("server")).toBe(false);
      expect(isValidHostname("read-only")).toBe(false);
      expect(isValidHostname("install.bat")).toBe(false);
      expect(isValidHostname("192.168.1.10")).toBe(false);
    });

    it("respects detectHostnames and detectIpAddresses flags independently", () => {
      const text = "Хост pc123 и домен fs2.domain.ru на IP 192.168.1.10 и 256.1.1.1";

      expect(
        findTargetMatches(text, { detectHostnames: false, detectIpAddresses: true }).map(
          (m) => m.target,
        ),
      ).toEqual(["192.168.1.10"]);

      expect(
        findTargetMatches(text, { detectHostnames: true, detectIpAddresses: false }).map(
          (m) => m.target,
        ),
      ).toEqual(["pc123", "fs2.domain.ru"]);

      expect(
        findTargetMatches(text, { detectHostnames: false, detectIpAddresses: false }),
      ).toEqual([]);
    });
  });

  describe("highlightTargetsInHtml", () => {
    it("wraps targets only inside text nodes without breaking tags or attributes", () => {
      const input = '<div title="pc123">Подключиться к <b>pc123</b> (192.168.1.10)</div>';
      const output = highlightTargetsInHtml(input, {
        detectHostnames: true,
        detectIpAddresses: true,
      });

      expect(output).toContain('title="pc123"');
      expect(output).toContain(
        '<b><span class="tm-note-target" data-target="pc123" title="Подключиться к pc123">pc123</span></b>',
      );
      expect(output).toContain(
        '<span class="tm-note-target" data-target="192.168.1.10" title="Подключиться к 192.168.1.10">192.168.1.10</span>',
      );
    });

    it("does not double-wrap already highlighted targets and refreshes edited/disabled spans", () => {
      const once = highlightTargetsInHtml("Проверить pc123 и 10.0.0.1");
      const twice = highlightTargetsInHtml(once);
      expect(twice).toBe(once);

      // Re-evaluates edited token text
      const edited =
        '<span class="tm-note-target" data-target="pc123" title="Подключиться к pc123">pc1234</span>';
      const refreshed = highlightTargetsInHtml(edited);
      expect(refreshed).toBe(
        '<span class="tm-note-target" data-target="pc1234" title="Подключиться к pc1234">pc1234</span>',
      );

      // Strips hostname spans when detectHostnames is turned off
      const ipOnly = highlightTargetsInHtml(once, {
        detectHostnames: false,
        detectIpAddresses: true,
      });
      expect(ipOnly).toContain("Проверить pc123 и ");
      expect(ipOnly).not.toContain('data-target="pc123"');
      expect(ipOnly).toContain('data-target="10.0.0.1"');

      // Strips all highlights cleanly
      expect(stripTargetHighlightsInHtml(once)).toBe("Проверить pc123 и 10.0.0.1");
    });
  });

  describe("sanitizeNotesHtml", () => {
    it("keeps safe formatting tags and span.tm-note-target while stripping unsafe tags and attributes", () => {
      const dirty = [
        '<div onclick="alert(1)" style="color:red">',
        "<b>Жирный</b> <strong>Стронг</strong> <i>Курсив</i> <em>Em</em> ",
        "<u>Подч</u> <s>Зач</s> <strike>Str</strike> <del>Del</del> <code>ipconfig</code><br>",
        '<p class="bad">Параграф</p>',
        '<span class="tm-note-target extra" data-target="pc123" onmouseover="hack()">pc123</span>',
        '<span style="font-size:24px">обычный спан</span>',
        '<a href="javascript:evil()">ссылка</a>',
        "<script>window.pwn=1</script>",
        '<img src="x" onerror="evil()">',
        "</div>",
      ].join("");

      const clean = sanitizeNotesHtml(dirty);

      expect(clean).toContain("<b>Жирный</b>");
      expect(clean).toContain("<strong>Стронг</strong>");
      expect(clean).toContain("<i>Курсив</i>");
      expect(clean).toContain("<em>Em</em>");
      expect(clean).toContain("<u>Подч</u>");
      expect(clean).toContain("<s>Зач</s>");
      expect(clean).toContain("<strike>Str</strike>");
      expect(clean).toContain("<del>Del</del>");
      expect(clean).toContain("<code>ipconfig</code><br>");
      expect(clean).toContain("<p>Параграф</p>");
      expect(clean).toContain(
        '<span class="tm-note-target" data-target="pc123" title="Подключиться к pc123">pc123</span>',
      );
      expect(clean).toContain("обычный спан");
      expect(clean).toContain("ссылка");

      expect(clean).not.toContain("onclick");
      expect(clean).not.toContain("onmouseover");
      expect(clean).not.toContain("onerror");
      expect(clean).not.toContain("style=");
      expect(clean).not.toContain("<script");
      expect(clean).not.toContain("window.pwn");
      expect(clean).not.toContain("<img");
      expect(clean).not.toContain("<a ");
    });
  });

  describe("plainTextToNotesHtml, notesHtmlToPlainText, getLineCountFromHtml, storedNotesToHtml", () => {
    it("round-trips plain text and HTML lines accurately", () => {
      expect(plainTextToNotesHtml("")).toBe("");
      expect(plainTextToNotesHtml("одна строка")).toBe("одна строка");
      expect(plainTextToNotesHtml("a < b")).toBe("a &lt; b");

      const multiHtml = plainTextToNotesHtml("строка 1\n\nстрока 3\n");
      expect(multiHtml).toBe("<div>строка 1</div><div><br></div><div>строка 3</div><div><br></div>");
      expect(notesHtmlToPlainText(multiHtml)).toBe("строка 1\n\nстрока 3\n");
      expect(getLineCountFromHtml(multiHtml)).toBe(4);
    });

    it("handles contenteditable quirks like sentinel <br>, &nbsp;, and mixed inline/block nodes", () => {
      expect(getLineCountFromHtml("")).toBe(1);
      expect(getLineCountFromHtml("<br>")).toBe(1);
      expect(notesHtmlToPlainText("<br>")).toBe("");

      expect(getLineCountFromHtml("<div><br></div>")).toBe(1);
      expect(notesHtmlToPlainText("<div><br></div>")).toBe("");

      expect(getLineCountFromHtml("первая<div>вторая</div><div><br></div>")).toBe(3);
      expect(notesHtmlToPlainText("первая<div>вторая</div><div><br></div>")).toBe("первая\nвторая\n");

      expect(notesHtmlToPlainText("ping&nbsp;pc123<br>ipconfig")).toBe("ping pc123\nipconfig");
      expect(getLineCountFromHtml("ping&nbsp;pc123<br>ipconfig")).toBe(2);
    });

    it("deserializes legacy plain-text notes and formatted HTML notes safely", () => {
      expect(storedNotesToHtml("Проверить pc123\nЗаменить кабель")).toBe(
        "<div>Проверить pc123</div><div>Заменить кабель</div>",
      );
      expect(storedNotesToHtml("Проверить <host>")).toBe("Проверить &lt;host&gt;");
      expect(storedNotesToHtml("<div><b>pc123</b></div><script>bad()</script>")).toBe(
        "<div><b>pc123</b></div>",
      );
    });
  });

  describe("caret offset preservation", () => {
    it("restores collapsed caret position inside highlighted text across DOM updates", () => {
      const editor = document.createElement("div");
      editor.contentEditable = "true";
      editor.innerHTML = "<div>Проверить pc123 срочно</div><div>nb1</div>";
      document.body.appendChild(editor);

      try {
        const firstText = editor.firstChild!.firstChild as Text;
        const sel = window.getSelection()!;
        const range = document.createRange();
        // Place caret inside "pc123" after "pc1" (index 13 in "Проверить pc123 срочно")
        range.setStart(firstText, 13);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);

        const saved = captureEditorSelectionOffsets(editor);
        expect(saved).toEqual({ start: 14, end: 14 });

        editor.innerHTML = highlightTargetsInHtml(editor.innerHTML);
        restoreEditorSelectionOffsets(editor, saved);

        const restored = window.getSelection()!;
        expect(restored.rangeCount).toBe(1);
        const restoredRange = restored.getRangeAt(0);
        expect(restoredRange.collapsed).toBe(true);
        expect(restoredRange.startContainer.textContent).toBe("pc123");
        expect(restoredRange.startOffset).toBe(3);
      } finally {
        editor.remove();
      }
    });
  });
});
