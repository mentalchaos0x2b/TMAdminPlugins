export interface HighlightTargetsOptions {
  detectHostnames?: boolean;
  detectIpAddresses?: boolean;
}

export interface TargetMatch {
  start: number;
  end: number;
  target: string;
  kind: "ip" | "hostname";
}

export interface CaretOffsets {
  start: number;
  end: number;
}

const ALLOWED_TAGS = new Set([
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "STRIKE",
  "DEL",
  "CODE",
  "BR",
  "DIV",
  "P",
]);

const DROP_CONTENT_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "SVG",
  "MATH",
  "NOSCRIPT",
  "TEMPLATE",
  "IMG",
  "VIDEO",
  "AUDIO",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "BUTTON",
]);

const BLOCK_LINE_TAGS = new Set(["DIV", "P"]);

const FILE_EXTENSION_BLACKLIST = new Set([
  "txt",
  "md",
  "log",
  "ini",
  "cfg",
  "conf",
  "json",
  "xml",
  "yml",
  "yaml",
  "csv",
  "tsv",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "js",
  "mjs",
  "cjs",
  "ts",
  "mts",
  "cts",
  "jsx",
  "tsx",
  "vue",
  "py",
  "rb",
  "php",
  "java",
  "kt",
  "cs",
  "cpp",
  "hpp",
  "rs",
  "go",
  "sh",
  "bash",
  "bat",
  "cmd",
  "ps1",
  "psm1",
  "psd1",
  "vbs",
  "wsf",
  "reg",
  "exe",
  "msi",
  "msp",
  "msu",
  "dll",
  "sys",
  "drv",
  "ocx",
  "cpl",
  "msc",
  "lnk",
  "url",
  "rdp",
  "zip",
  "rar",
  "7z",
  "tar",
  "gz",
  "bz2",
  "xz",
  "cab",
  "iso",
  "img",
  "vhd",
  "vhdx",
  "vmdk",
  "ova",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "ods",
  "rtf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "svg",
  "ico",
  "webp",
  "tif",
  "tiff",
  "mp3",
  "mp4",
  "avi",
  "mkv",
  "wav",
  "flac",
  "mov",
  "bak",
  "tmp",
  "temp",
  "old",
  "orig",
  "swp",
  "lock",
  "pid",
  "db",
  "sqlite",
  "sql",
  "mdb",
  "accdb",
  "cer",
  "crt",
  "der",
  "pem",
  "key",
  "pfx",
  "p12",
  "csr",
  "pub",
  "ppk",
  "ovpn",
  "pcap",
  "pcapng",
  "etl",
  "evtx",
  "dmp",
  "bin",
  "dat",
  "inf",
  "cat",
  // Common JS/code property suffixes to prevent false positives
  "config",
  "value",
  "length",
  "style",
  "href",
  "target",
  "prototype",
  "constructor",
  "default",
  "classname",
  "innerhtml",
  "textcontent",
]);

const KNOWN_TLDS = new Set([
  "local",
  "lan",
  "corp",
  "loc",
  "internal",
  "intranet",
  "localdomain",
  "home",
  "office",
  "workgroup",
  "domain",
  "ad",
  "arpa",
  "test",
  "ru",
  "su",
  "by",
  "kz",
  "ua",
  "com",
  "net",
  "org",
  "edu",
  "gov",
  "mil",
  "int",
  "info",
  "biz",
  "pro",
  "io",
  "dev",
  "app",
  "tech",
  "cloud",
  "ai",
  "me",
  "co",
  "de",
  "uk",
  "eu",
  "us",
  "nl",
  "fr",
  "it",
  "es",
  "pl",
  "cz",
  "ch",
  "at",
  "se",
  "no",
  "fi",
  "jp",
  "cn",
  "xyz",
  "online",
  "site",
  "store",
  "space",
  "club",
]);

const NON_HOSTNAME_TOKENS = new Set([
  "utf8",
  "utf-8",
  "utf16",
  "utf-16",
  "base64",
  "sha1",
  "sha256",
  "sha-256",
  "sha512",
  "sha-512",
  "md5",
  "crc32",
  "ipv4",
  "ipv6",
  "http2",
  "http3",
  "tls12",
  "tls13",
  "smb2",
  "smb3",
  "win32",
  "win64",
  "win7",
  "win8",
  "win10",
  "win11",
  "amd64",
  "arm64",
  "system32",
  "syswow64",
  "mp3",
  "mp4",
  "h264",
  "h265",
  "oauth2",
  "ps1",
  "ps2",
  "ntlmv2",
  "pkcs12",
  "x509",
  "rfc1918",
  "alt-f4",
  "ctrl-f4",
  "iso9001",
  "log4j",
]);

const IPV4_EXACT_RE = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const NUMERIC_DOTS_RE = /^\d+(?:\.\d+)+$/;
const DNS_LABEL_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const ALPHA_TLD_RE = /^[a-zA-Z]{2,24}$/;
const SHORT_HOST_RE = /^[a-zA-Z]{2,}[a-zA-Z0-9-]*$/;
const HOST_LIKE_LABEL_RE = /^[a-zA-Z]{2,}[a-zA-Z0-9-]*\d[a-zA-Z0-9-]*$/;
const TOKEN_SCANNER_RE = /[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*/g;
const DISALLOWED_PREV_CHAR_RE = /[a-zA-Zа-яА-ЯёЁ0-9_@.#-]/;
const DISALLOWED_NEXT_CHAR_RE = /[a-zA-Zа-яА-ЯёЁ0-9_@.-]/;
const STORED_HTML_TAG_RE = /<\/?(?:div|p|br|b|strong|i|em|u|s|strike|del|code|span)(?:\s|>|\/)/i;

function parseHtmlFragment(html: string): DocumentFragment {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const frag = document.createDocumentFragment();
  for (const child of Array.from(doc.body.childNodes)) {
    frag.appendChild(document.importNode(child, true));
  }
  return frag;
}

export function isValidIpv4(value: string): boolean {
  return IPV4_EXACT_RE.test(value);
}

export function isValidHostname(value: string): boolean {
  if (!value || value.length > 253) {
    return false;
  }

  // Never treat numeric dotted strings (including invalid IPv4 like 256.1.1.1 or 1.2.3.4.5) as hostnames
  if (NUMERIC_DOTS_RE.test(value) || IPV4_EXACT_RE.test(value)) {
    return false;
  }

  const lower = value.toLowerCase();
  if (NON_HOSTNAME_TOKENS.has(lower)) {
    return false;
  }

  if (value.includes(".")) {
    const labels = value.split(".");
    if (labels.length < 2) {
      return false;
    }

    for (const label of labels) {
      if (!DNS_LABEL_RE.test(label) || label.includes("--")) {
        return false;
      }
    }

    const tld = labels[labels.length - 1]!.toLowerCase();
    if (!ALPHA_TLD_RE.test(tld) || FILE_EXTENSION_BLACKLIST.has(tld)) {
      return false;
    }

    if (labels.length === 2) {
      const first = labels[0]!;
      if (first.length < 2) {
        return false;
      }
      return KNOWN_TLDS.has(tld) || HOST_LIKE_LABEL_RE.test(first) || first.includes("-");
    }

    return true;
  }

  // Single-label short PC / server hostname (e.g. pc1, pc123, nb1, ws-01, srv-dc01)
  if (value.length < 3 || value.length > 24) {
    return false;
  }
  if (!SHORT_HOST_RE.test(value) || value.endsWith("-") || value.includes("--")) {
    return false;
  }
  return /\d/.test(value);
}

export function findTargetMatches(
  text: string,
  options: HighlightTargetsOptions = {},
): TargetMatch[] {
  const detectHostnames = options.detectHostnames ?? true;
  const detectIpAddresses = options.detectIpAddresses ?? true;

  if (!text || (!detectHostnames && !detectIpAddresses)) {
    return [];
  }

  const matches: TargetMatch[] = [];
  TOKEN_SCANNER_RE.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = TOKEN_SCANNER_RE.exec(text)) !== null) {
    const token = m[0];
    const start = m.index;
    const end = start + token.length;

    const prevChar = start > 0 ? text[start - 1]! : "";
    const nextChar = end < text.length ? text[end]! : "";

    if (prevChar && DISALLOWED_PREV_CHAR_RE.test(prevChar)) {
      continue;
    }
    // Allow sentence-ending period (e.g. "192.168.1.10." or "pc123."), reject period followed by token chars
    if (nextChar === ".") {
      const afterDot = end + 1 < text.length ? text[end + 1]! : "";
      if (afterDot && /[a-zA-Zа-яА-ЯёЁ0-9_-]/.test(afterDot)) {
        continue;
      }
    } else if (nextChar && DISALLOWED_NEXT_CHAR_RE.test(nextChar)) {
      continue;
    }

    if (isValidIpv4(token)) {
      if (detectIpAddresses) {
        matches.push({ start, end, target: token, kind: "ip" });
      }
      continue;
    }

    if (detectHostnames && isValidHostname(token)) {
      matches.push({ start, end, target: token, kind: "hostname" });
    }
  }

  return matches;
}

function sanitizeNodeInto(
  sourceNode: Node,
  targetParent: Node,
  insideTargetSpan = false,
): void {
  if (sourceNode.nodeType === Node.TEXT_NODE) {
    const text = sourceNode.textContent ?? "";
    if (text.length > 0) {
      targetParent.appendChild(document.createTextNode(text));
    }
    return;
  }

  if (sourceNode.nodeType !== Node.ELEMENT_NODE) {
    return;
  }

  const el = sourceNode as HTMLElement;
  const tag = el.tagName.toUpperCase();

  if (DROP_CONTENT_TAGS.has(tag)) {
    return;
  }

  if (tag === "SPAN") {
    if (!insideTargetSpan && el.classList.contains("tm-note-target")) {
      const rawTarget = (el.getAttribute("data-target") ?? el.textContent ?? "").trim();
      const textContent = el.textContent ?? "";
      if (rawTarget && textContent.length > 0) {
        const cleanSpan = document.createElement("span");
        cleanSpan.className = "tm-note-target";
        cleanSpan.setAttribute("data-target", rawTarget);
        cleanSpan.setAttribute("title", `Подключиться к ${rawTarget}`);
        for (const child of Array.from(el.childNodes)) {
          sanitizeNodeInto(child, cleanSpan, true);
        }
        targetParent.appendChild(cleanSpan);
        return;
      }
    }
    // Unwrap arbitrary or nested <span> elements while preserving sanitized children
    for (const child of Array.from(el.childNodes)) {
      sanitizeNodeInto(child, targetParent, insideTargetSpan);
    }
    return;
  }

  if (ALLOWED_TAGS.has(tag)) {
    const cleanEl = document.createElement(tag.toLowerCase());
    for (const child of Array.from(el.childNodes)) {
      sanitizeNodeInto(child, cleanEl, insideTargetSpan);
    }
    targetParent.appendChild(cleanEl);
    return;
  }

  // Unwrap other harmless inline/container tags (e.g. a, font, h1, pre, li)
  for (const child of Array.from(el.childNodes)) {
    sanitizeNodeInto(child, targetParent, insideTargetSpan);
  }
}

export function sanitizeNotesHtml(html: string): string {
  if (!html) {
    return "";
  }
  const sourceFrag = parseHtmlFragment(html);
  const container = document.createElement("div");
  for (const child of Array.from(sourceFrag.childNodes)) {
    sanitizeNodeInto(child, container);
  }
  return container.innerHTML;
}

function unwrapTargetSpans(container: HTMLElement): void {
  const spans = Array.from(container.querySelectorAll("span.tm-note-target"));
  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
  }
  container.normalize();
}

export function stripTargetHighlightsInHtml(html: string): string {
  if (!html) {
    return "";
  }
  const container = document.createElement("div");
  container.appendChild(parseHtmlFragment(html));
  unwrapTargetSpans(container);
  return container.innerHTML;
}

export function highlightTargetsInHtml(
  html: string,
  options: HighlightTargetsOptions = {},
): string {
  if (!html) {
    return "";
  }

  const detectHostnames = options.detectHostnames ?? true;
  const detectIpAddresses = options.detectIpAddresses ?? true;

  const container = document.createElement("div");
  container.appendChild(parseHtmlFragment(html));

  // Unwrap existing highlights first to avoid double-wrapping or stale data-target values
  unwrapTargetSpans(container);

  if (!detectHostnames && !detectIpAddresses) {
    return container.innerHTML;
  }

  const textNodes: Text[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      textNodes.push(current as Text);
    }
    current = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const text = textNode.nodeValue ?? "";
    const matches = findTargetMatches(text, { detectHostnames, detectIpAddresses });
    if (matches.length === 0) {
      continue;
    }

    const parent = textNode.parentNode;
    if (!parent) {
      continue;
    }

    const frag = document.createDocumentFragment();
    let cursor = 0;

    for (const match of matches) {
      if (match.start > cursor) {
        frag.appendChild(document.createTextNode(text.slice(cursor, match.start)));
      }
      const span = document.createElement("span");
      span.className = "tm-note-target";
      span.setAttribute("data-target", match.target);
      span.setAttribute("title", `Подключиться к ${match.target}`);
      span.textContent = text.slice(match.start, match.end);
      frag.appendChild(span);
      cursor = match.end;
    }

    if (cursor < text.length) {
      frag.appendChild(document.createTextNode(text.slice(cursor)));
    }

    parent.replaceChild(frag, textNode);
  }

  return container.innerHTML;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function plainTextToNotesHtml(text: string): string {
  if (!text) {
    return "";
  }
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length === 1) {
    return escapeHtmlText(lines[0]!);
  }
  return lines
    .map((line) => (line.length > 0 ? `<div>${escapeHtmlText(line)}</div>` : "<div><br></div>"))
    .join("");
}

function extractLinesFromElement(el: HTMLElement): string[] {
  const lines: string[] = [];
  let currentLine = "";
  let hasContentOnLine = false;

  const flushLine = () => {
    if (hasContentOnLine) {
      lines.push(currentLine);
      currentLine = "";
      hasContentOnLine = false;
    }
  };

  const children = Array.from(el.childNodes);
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.nodeType === Node.TEXT_NODE) {
      const raw = (child.textContent ?? "").replace(/\u00a0/g, " ").replace(/\u200b/g, "");
      if (raw.length === 0) {
        continue;
      }
      const parts = raw.replace(/\r\n?/g, "\n").split("\n");
      currentLine += parts[0] ?? "";
      hasContentOnLine = true;
      for (let p = 1; p < parts.length; p++) {
        lines.push(currentLine);
        currentLine = parts[p] ?? "";
      }
      continue;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) {
      continue;
    }

    const childEl = child as HTMLElement;
    const tag = childEl.tagName.toUpperCase();

    if (tag === "BR") {
      const hasFollowingContent = children.slice(i + 1).some((sib) => {
        if (sib.nodeType === Node.TEXT_NODE) {
          return (sib.textContent ?? "").replace(/\u200b/g, "").length > 0;
        }
        return sib.nodeType === Node.ELEMENT_NODE;
      });
      if (!hasFollowingContent) {
        hasContentOnLine = true;
      } else {
        lines.push(currentLine);
        currentLine = "";
        hasContentOnLine = true;
      }
      continue;
    }

    if (BLOCK_LINE_TAGS.has(tag)) {
      flushLine();
      const childLines = extractLinesFromElement(childEl);
      if (childLines.length === 0) {
        lines.push("");
      } else {
        lines.push(...childLines);
      }
      continue;
    }

    const inlineLines = extractLinesFromElement(childEl);
    if (inlineLines.length === 0) {
      continue;
    }
    currentLine += inlineLines[0] ?? "";
    hasContentOnLine = true;
    for (let j = 1; j < inlineLines.length; j++) {
      lines.push(currentLine);
      currentLine = inlineLines[j] ?? "";
    }
  }

  if (hasContentOnLine) {
    lines.push(currentLine);
  }

  return lines;
}

export function notesHtmlToPlainText(html: string): string {
  if (!html) {
    return "";
  }
  const container = document.createElement("div");
  container.appendChild(parseHtmlFragment(html));
  return extractLinesFromElement(container).join("\n");
}

export function getLineCountFromHtml(html: string): number {
  if (!html) {
    return 1;
  }
  const container = document.createElement("div");
  container.appendChild(parseHtmlFragment(html));
  const lines = extractLinesFromElement(container);
  return Math.max(1, lines.length);
}

export function storedNotesToHtml(raw: string): string {
  if (!raw) {
    return "";
  }
  if (STORED_HTML_TAG_RE.test(raw)) {
    return sanitizeNotesHtml(raw);
  }
  return plainTextToNotesHtml(raw);
}

function measureOffsetToPoint(
  root: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number | null {
  let total = 0;

  function walk(node: Node, isRoot: boolean): number | null {
    if (node.nodeType === Node.TEXT_NODE) {
      const textLen = (node.textContent ?? "").length;
      if (node === targetNode) {
        return total + Math.min(targetOffset, textLen);
      }
      total += textLen;
      return null;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }

    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();

    if (!isRoot && BLOCK_LINE_TAGS.has(tag)) {
      total += 1;
    }

    if (el === targetNode && targetOffset === 0) {
      return total;
    }

    if (tag === "BR") {
      total += 1;
      if (el === targetNode) {
        return total;
      }
      return null;
    }

    const children = Array.from(el.childNodes);
    for (let i = 0; i < children.length; i++) {
      if (el === targetNode && i === targetOffset) {
        return total;
      }
      const found = walk(children[i]!, false);
      if (found !== null) {
        return found;
      }
    }

    if (el === targetNode && targetOffset >= children.length) {
      return total;
    }

    return null;
  }

  return walk(root, true);
}

function resolvePointFromOffset(
  root: HTMLElement,
  targetTotal: number,
  preferOutsideTargetSpan: boolean,
): { node: Node; offset: number } {
  let total = 0;

  function walk(node: Node, isRoot: boolean): { node: Node; offset: number } | null {
    if (node.nodeType === Node.TEXT_NODE) {
      const textLen = (node.textContent ?? "").length;
      if (targetTotal <= total + textLen) {
        const localOffset = Math.max(0, targetTotal - total);
        const parentEl = node.parentElement;
        if (
          preferOutsideTargetSpan &&
          localOffset === textLen &&
          parentEl &&
          parentEl.classList.contains("tm-note-target") &&
          !node.nextSibling &&
          parentEl.parentNode
        ) {
          const parentSiblings = Array.from(parentEl.parentNode.childNodes);
          const spanIdx = parentSiblings.indexOf(parentEl);
          if (spanIdx >= 0) {
            const nextSib = parentEl.nextSibling;
            if (nextSib && nextSib.nodeType === Node.TEXT_NODE) {
              return { node: nextSib, offset: 0 };
            }
            return { node: parentEl.parentNode, offset: spanIdx + 1 };
          }
        }
        return { node, offset: localOffset };
      }
      total += textLen;
      return null;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) {
      return null;
    }

    const el = node as HTMLElement;
    const tag = el.tagName.toUpperCase();

    if (!isRoot && BLOCK_LINE_TAGS.has(tag)) {
      total += 1;
      const firstChild = el.firstChild;
      const isEmptyBlock =
        !firstChild ||
        (firstChild.nodeType === Node.ELEMENT_NODE &&
          (firstChild as HTMLElement).tagName.toUpperCase() === "BR");
      if (targetTotal < total || (targetTotal === total && isEmptyBlock)) {
        return { node: el, offset: 0 };
      }
    }

    if (tag === "BR") {
      total += 1;
      if (targetTotal <= total && el.parentNode) {
        const idx = Array.from(el.parentNode.childNodes).indexOf(el);
        return { node: el.parentNode, offset: Math.max(0, idx) };
      }
      return null;
    }

    const children = Array.from(el.childNodes);
    for (let i = 0; i < children.length; i++) {
      const found = walk(children[i]!, false);
      if (found) {
        return found;
      }
    }

    return null;
  }

  return walk(root, true) ?? { node: root, offset: root.childNodes.length };
}

export function captureEditorSelectionOffsets(root: HTMLElement): CaretOffsets | null {
  if (typeof window === "undefined") {
    return null;
  }
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) {
    return null;
  }
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const start = measureOffsetToPoint(root, range.startContainer, range.startOffset);
  const end = measureOffsetToPoint(root, range.endContainer, range.endOffset);
  if (start === null || end === null) {
    return null;
  }
  return { start, end };
}

export function restoreEditorSelectionOffsets(
  root: HTMLElement,
  offsets: CaretOffsets | null,
): void {
  if (!offsets || typeof window === "undefined") {
    return;
  }
  const sel = window.getSelection();
  if (!sel) {
    return;
  }
  const isCollapsed = offsets.start === offsets.end;
  const startPoint = resolvePointFromOffset(root, offsets.start, isCollapsed);
  const endPoint = isCollapsed
    ? startPoint
    : resolvePointFromOffset(root, offsets.end, false);

  const range = document.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}
