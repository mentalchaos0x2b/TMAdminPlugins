<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import {
  defineBlock,
  usePluginStore,
  useMessage,
  connectTarget,
  type BlockSettingsSchemaDef,
} from "@tmadmin/sdk";
import { NButton, NIcon, NTag, NTooltip } from "naive-ui";
import {
  CopyOutline,
  CheckmarkOutline,
  TrashOutline,
  CodeSlashOutline,
} from "@vicons/ionicons5";
import {
  highlightTargetsInHtml,
  stripTargetHighlightsInHtml,
  sanitizeNotesHtml,
  plainTextToNotesHtml,
  notesHtmlToPlainText,
  getLineCountFromHtml,
  storedNotesToHtml,
  captureEditorSelectionOffsets,
  restoreEditorSelectionOffsets,
} from "../lib/notesUtils";

const settingsSchema: BlockSettingsSchemaDef = {
  detectHostnames: {
    type: "boolean",
    label: "Выделять имена ПК и домены",
    description:
      "Подсвечивать имена узлов (pc1, pc123, nb1, srv-01, host.local) для подключения по клику",
    default: true,
  },
  detectIpAddresses: {
    type: "boolean",
    label: "Выделять IP-адреса",
    description: "Подсвечивать IPv4-адреса для подключения по клику",
    default: true,
  },
  showLineNumbers: {
    type: "boolean",
    label: "Номера строк (VS Code)",
    description: "Показывать нумерацию строк слева от текста",
    default: true,
  },
};

defineBlock({
  title: "Заметки",
  description:
    "Компактный блок заметок с форматированием текста, нумерацией строк и подключением к ПК/IP по клику",
  icon: "DocumentTextOutline",
  defaultSize: { w: 24, h: 10 },
  minSize: { w: 6, h: 4 },
  settingsSchema,
});

const props = defineProps<{
  block?: {
    id?: string;
    config?: Record<string, unknown>;
  };
}>();

const store = usePluginStore();
const message = useMessage();

const blockId = computed<string>(() => props.block?.id?.trim() || "");
const storeContentKey = computed<string>(() =>
  blockId.value ? `notes_content_${blockId.value}` : "notes_content",
);
const localContentKey = computed<string>(() =>
  blockId.value ? `tmadmin_notes_content_${blockId.value}` : "tmadmin_notes_content",
);

const detectHostnames = computed<boolean>(() => {
  const val = props.block?.config?.detectHostnames;
  return typeof val === "boolean" ? val : true;
});

const detectIpAddresses = computed<boolean>(() => {
  const val = props.block?.config?.detectIpAddresses;
  return typeof val === "boolean" ? val : true;
});

const showLineNumbers = computed<boolean>(() => {
  const val = props.block?.config?.showLineNumbers;
  return typeof val === "boolean" ? val : true;
});

const editorRef = ref<HTMLElement | null>(null);
const gutterRef = ref<HTMLElement | null>(null);

const currentHtml = ref<string>("");
const isSaved = ref<boolean>(true);
const copied = ref<boolean>(false);
const isComposing = ref<boolean>(false);

const activeFormats = ref({
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
});

const lineCount = computed<number>(() => getLineCountFromHtml(currentHtml.value));
const plainText = computed<string>(() => notesHtmlToPlainText(currentHtml.value));
const isEditorEmpty = computed<boolean>(() => {
  if (plainText.value.length > 0) return false;
  return lineCount.value <= 1;
});

const FORMAT_TAG_SET = new Set(["B", "STRONG", "I", "EM", "U", "S", "STRIKE", "DEL", "CODE"]);

let isLoading = false;
let isSaving = false;
let lastSavedPayload: string | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

function highlightOptions() {
  return {
    detectHostnames: detectHostnames.value,
    detectIpAddresses: detectIpAddresses.value,
  };
}

function buildPersistPayload(html: string): string {
  return stripTargetHighlightsInHtml(sanitizeNotesHtml(html));
}

function setEditorDomHtml(html: string): void {
  if (editorRef.value && editorRef.value.innerHTML !== html) {
    editorRef.value.innerHTML = html;
  }
}

function loadNotes(): void {
  isLoading = true;
  let rawSaved = store.get<string>(storeContentKey.value);
  if (typeof rawSaved !== "string" || rawSaved.length === 0) {
    try {
      const fromLocal = window.localStorage?.getItem(localContentKey.value);
      if (typeof fromLocal === "string") {
        rawSaved = fromLocal;
      }
    } catch {
      /* ignore */
    }
  }

  const baseHtml = typeof rawSaved === "string" ? storedNotesToHtml(rawSaved) : "";
  const highlighted = highlightTargetsInHtml(baseHtml, highlightOptions());

  lastSavedPayload = buildPersistPayload(highlighted);
  currentHtml.value = highlighted;
  setEditorDomHtml(highlighted);
  isSaved.value = true;

  setTimeout(() => {
    isLoading = false;
  }, 0);
}

async function doSave(): Promise<void> {
  const payload = buildPersistPayload(currentHtml.value);
  isSaving = true;
  lastSavedPayload = payload;
  try {
    await store.set(storeContentKey.value, payload, { persist: "permanent" });
    try {
      window.localStorage?.setItem(localContentKey.value, payload);
    } catch {
      /* ignore */
    }
    isSaved.value = true;
  } finally {
    isSaving = false;
  }
}

function scheduleSave(): void {
  if (isLoading) return;
  isSaved.value = false;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void doSave();
  }, 300);
}

function applyHighlighting(preserveCaret: boolean): void {
  const editorEl = editorRef.value;
  if (!editorEl || isComposing.value) {
    const highlighted = highlightTargetsInHtml(
      sanitizeNotesHtml(currentHtml.value),
      highlightOptions(),
    );
    currentHtml.value = highlighted;
    return;
  }

  const isEditorFocused =
    typeof document !== "undefined" &&
    (document.activeElement === editorEl || editorEl.contains(document.activeElement));

  const savedCaret =
    preserveCaret && isEditorFocused ? captureEditorSelectionOffsets(editorEl) : null;

  const clean = sanitizeNotesHtml(editorEl.innerHTML);
  const highlighted = highlightTargetsInHtml(clean, highlightOptions());

  if (editorEl.innerHTML !== highlighted) {
    editorEl.innerHTML = highlighted;
    if (savedCaret) {
      restoreEditorSelectionOffsets(editorEl, savedCaret);
    }
  }

  currentHtml.value = highlighted;
  updateActiveFormats();
}

function scheduleHighlight(): void {
  if (highlightTimer) clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => {
    applyHighlighting(true);
  }, 280);
}

function handleEditorInput(): void {
  const editorEl = editorRef.value;
  if (!editorEl) return;
  currentHtml.value = editorEl.innerHTML;
  updateActiveFormats();
  scheduleSave();
  if (!isComposing.value) {
    scheduleHighlight();
  }
}

function handleCompositionEnd(): void {
  isComposing.value = false;
  handleEditorInput();
}

function handleEditorBlur(): void {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  applyHighlighting(false);
  if (!isSaved.value && !isLoading) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    void doSave();
  }
  activeFormats.value = {
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    code: false,
  };
}

function syncGutterScroll(): void {
  if (gutterRef.value && editorRef.value) {
    gutterRef.value.scrollTop = editorRef.value.scrollTop;
  }
}

function handleGutterWheel(event: WheelEvent): void {
  if (editorRef.value) {
    editorRef.value.scrollTop += event.deltaY;
    syncGutterScroll();
  }
}

function hasAncestorTag(node: Node | null, root: HTMLElement, tags: readonly string[]): boolean {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      if (tags.includes((cur as HTMLElement).tagName.toUpperCase())) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function findClosestAncestorTag(
  node: Node | null,
  root: HTMLElement,
  tags: readonly string[],
): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      if (tags.includes(el.tagName.toUpperCase())) {
        return el;
      }
    }
    cur = cur.parentNode;
  }
  return null;
}

function queryExecState(cmd: string): boolean {
  try {
    return typeof document.queryCommandState === "function" && document.queryCommandState(cmd);
  } catch {
    return false;
  }
}

function updateActiveFormats(): void {
  const editorEl = editorRef.value;
  if (!editorEl || typeof window === "undefined") return;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) {
    activeFormats.value = {
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      code: false,
    };
    return;
  }
  const range = sel.getRangeAt(0);
  if (!editorEl.contains(range.commonAncestorContainer)) return;

  const anchor = range.commonAncestorContainer;
  activeFormats.value = {
    bold: queryExecState("bold") || hasAncestorTag(anchor, editorEl, ["B", "STRONG"]),
    italic: queryExecState("italic") || hasAncestorTag(anchor, editorEl, ["I", "EM"]),
    underline: queryExecState("underline") || hasAncestorTag(anchor, editorEl, ["U"]),
    strike:
      queryExecState("strikeThrough") || hasAncestorTag(anchor, editorEl, ["S", "STRIKE", "DEL"]),
    code: hasAncestorTag(anchor, editorEl, ["CODE"]),
  };
}

function unwrapElement(el: HTMLElement): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) {
    parent.insertBefore(el.firstChild, el);
  }
  parent.removeChild(el);
}

function stripFormatTagsInside(container: Node, tagsToStrip: Set<string>): void {
  if (container.nodeType !== Node.ELEMENT_NODE && container.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return;
  }
  const children = Array.from(container.childNodes);
  for (const child of children) {
    stripFormatTagsInside(child, tagsToStrip);
    if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement;
      if (tagsToStrip.has(el.tagName.toUpperCase())) {
        unwrapElement(el);
      }
    }
  }
}

type InlineFormat = "bold" | "italic" | "underline" | "strike" | "code";

const FORMAT_CONFIG: Record<
  InlineFormat,
  { tag: "b" | "i" | "u" | "s" | "code"; matchTags: string[]; execCmd?: string }
> = {
  bold: { tag: "b", matchTags: ["B", "STRONG"], execCmd: "bold" },
  italic: { tag: "i", matchTags: ["I", "EM"], execCmd: "italic" },
  underline: { tag: "u", matchTags: ["U"], execCmd: "underline" },
  strike: { tag: "s", matchTags: ["S", "STRIKE", "DEL"], execCmd: "strikeThrough" },
  code: { tag: "code", matchTags: ["CODE"] },
};

function focusEditorPreservingSelection(editorEl: HTMLElement): void {
  const sel = window.getSelection();
  const savedRange =
    sel && sel.rangeCount > 0 && editorEl.contains(sel.getRangeAt(0).commonAncestorContainer)
      ? sel.getRangeAt(0).cloneRange()
      : null;

  if (document.activeElement !== editorEl && !editorEl.contains(document.activeElement)) {
    editorEl.focus();
  }

  if (savedRange && sel) {
    sel.removeAllRanges();
    sel.addRange(savedRange);
  }
}

function applyFormat(format: InlineFormat): void {
  const editorEl = editorRef.value;
  if (!editorEl) return;
  focusEditorPreservingSelection(editorEl);

  const cfg = FORMAT_CONFIG[format];
  const sel = window.getSelection();
  const hasRangeInEditor =
    sel && sel.rangeCount > 0 && editorEl.contains(sel.getRangeAt(0).commonAncestorContainer);

  // Native execCommand works cleanly in WebView/Chromium for B/I/U/S
  if (cfg.execCmd && typeof document.execCommand === "function") {
    try {
      const ok = document.execCommand(cfg.execCmd, false);
      if (ok) {
        applyHighlighting(true);
        scheduleSave();
        return;
      }
    } catch {
      /* fallback below */
    }
  }

  if (!hasRangeInEditor || !sel) return;
  const range = sel.getRangeAt(0);
  const existingAncestor = findClosestAncestorTag(
    range.commonAncestorContainer,
    editorEl,
    cfg.matchTags,
  );

  if (range.collapsed) {
    if (existingAncestor) {
      const saved = captureEditorSelectionOffsets(editorEl);
      unwrapElement(existingAncestor);
      restoreEditorSelectionOffsets(editorEl, saved);
    }
    applyHighlighting(true);
    scheduleSave();
    return;
  }

  if (existingAncestor && existingAncestor.textContent === range.toString()) {
    const saved = captureEditorSelectionOffsets(editorEl);
    unwrapElement(existingAncestor);
    restoreEditorSelectionOffsets(editorEl, saved);
  } else {
    const enclosingTargetSpan = findClosestAncestorTag(
      range.commonAncestorContainer,
      editorEl,
      ["SPAN"],
    );
    if (
      enclosingTargetSpan &&
      enclosingTargetSpan.classList.contains("tm-note-target") &&
      enclosingTargetSpan.textContent === range.toString()
    ) {
      range.selectNode(enclosingTargetSpan);
    }
    const frag = range.extractContents();
    stripFormatTagsInside(frag, new Set(cfg.matchTags));
    const wrapperEl = document.createElement(cfg.tag);
    wrapperEl.appendChild(frag);
    range.insertNode(wrapperEl);

    const newRange = document.createRange();
    newRange.selectNodeContents(wrapperEl);
    sel.removeAllRanges();
    sel.addRange(newRange);
  }

  applyHighlighting(true);
  scheduleSave();
}

function findOutermostFormattingAncestor(node: Node, root: HTMLElement): HTMLElement | null {
  let cur: Node | null = node;
  let outermost: HTMLElement | null = null;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as HTMLElement;
      const tag = el.tagName.toUpperCase();
      if (tag === "DIV" || tag === "P") {
        break;
      }
      if (FORMAT_TAG_SET.has(tag)) {
        outermost = el;
      }
    }
    cur = cur.parentNode;
  }
  return outermost;
}

function clearFormatting(): void {
  const editorEl = editorRef.value;
  if (!editorEl) return;
  focusEditorPreservingSelection(editorEl);

  const sel = window.getSelection();
  const hasRangeInEditor =
    sel && sel.rangeCount > 0 && editorEl.contains(sel.getRangeAt(0).commonAncestorContainer);

  if (hasRangeInEditor && sel) {
    const range = sel.getRangeAt(0);
    if (!range.collapsed) {
      if (typeof document.execCommand === "function") {
        try {
          document.execCommand("removeFormat", false);
        } catch {
          /* ignore */
        }
      }
      if (sel.rangeCount > 0) {
        const updatedRange = sel.getRangeAt(0);
        if (!updatedRange.collapsed) {
          const outerFmt = findOutermostFormattingAncestor(
            updatedRange.commonAncestorContainer,
            editorEl,
          );

          if (outerFmt && outerFmt.parentNode) {
            const parent = outerFmt.parentNode;
            const rAfter = document.createRange();
            rAfter.setStart(updatedRange.endContainer, updatedRange.endOffset);
            rAfter.setEndAfter(outerFmt);
            const afterFrag = rAfter.extractContents();

            const selectedFrag = updatedRange.extractContents();
            stripFormatTagsInside(selectedFrag, FORMAT_TAG_SET);
            const selFirst = selectedFrag.firstChild;
            const selLast = selectedFrag.lastChild;

            const insertAnchor = outerFmt.nextSibling;
            parent.insertBefore(selectedFrag, insertAnchor);
            if ((afterFrag.textContent ?? "").length > 0) {
              parent.insertBefore(afterFrag, insertAnchor);
            }
            if ((outerFmt.textContent ?? "").length === 0) {
              parent.removeChild(outerFmt);
            }

            if (selFirst && selLast) {
              const newRange = document.createRange();
              newRange.setStartBefore(selFirst);
              newRange.setEndAfter(selLast);
              sel.removeAllRanges();
              sel.addRange(newRange);
            }
          } else {
            const frag = updatedRange.extractContents();
            stripFormatTagsInside(frag, FORMAT_TAG_SET);
            const firstChild = frag.firstChild;
            const lastChild = frag.lastChild;
            updatedRange.insertNode(frag);
            if (firstChild && lastChild) {
              const newRange = document.createRange();
              newRange.setStartBefore(firstChild);
              newRange.setEndAfter(lastChild);
              sel.removeAllRanges();
              sel.addRange(newRange);
            }
          }
        }
      }
      applyHighlighting(true);
      scheduleSave();
      return;
    }

    const ancestorFmt = findClosestAncestorTag(
      range.commonAncestorContainer,
      editorEl,
      Array.from(FORMAT_TAG_SET),
    );
    if (ancestorFmt) {
      const saved = captureEditorSelectionOffsets(editorEl);
      let current: HTMLElement | null = ancestorFmt;
      while (current && editorEl.contains(current)) {
        const nextParent = findClosestAncestorTag(
          current.parentNode,
          editorEl,
          Array.from(FORMAT_TAG_SET),
        );
        unwrapElement(current);
        current = nextParent;
      }
      restoreEditorSelectionOffsets(editorEl, saved);
      applyHighlighting(true);
      scheduleSave();
      return;
    }
  }

  // Fallback when collapsed outside formatting tags or no selection: clear all inline formatting
  const saved = captureEditorSelectionOffsets(editorEl);
  stripFormatTagsInside(editorEl, FORMAT_TAG_SET);
  if (saved) {
    restoreEditorSelectionOffsets(editorEl, saved);
  }
  applyHighlighting(true);
  scheduleSave();
}

function handleEditorKeydown(event: KeyboardEvent): void {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;

  const keyLower = event.key.toLowerCase();
  const code = event.code;

  if (!event.shiftKey && (code === "KeyB" || keyLower === "b")) {
    event.preventDefault();
    applyFormat("bold");
    return;
  }
  if (!event.shiftKey && (code === "KeyI" || keyLower === "i")) {
    event.preventDefault();
    applyFormat("italic");
    return;
  }
  if (!event.shiftKey && (code === "KeyU" || keyLower === "u")) {
    event.preventDefault();
    applyFormat("underline");
    return;
  }
  if (event.shiftKey && (code === "KeyX" || keyLower === "x")) {
    event.preventDefault();
    applyFormat("strike");
  }
}

function handleEditorPaste(event: ClipboardEvent): void {
  const editorEl = editorRef.value;
  if (!editorEl) return;

  const clipboardData = event.clipboardData;
  if (!clipboardData) return;

  const rawHtml = clipboardData.getData("text/html");
  const rawPlain = clipboardData.getData("text/plain");
  if (!rawHtml && !rawPlain) return;

  event.preventDefault();

  const sanitizedHtml = rawHtml ? sanitizeNotesHtml(rawHtml) : plainTextToNotesHtml(rawPlain);
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !editorEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    editorEl.innerHTML = `${editorEl.innerHTML}${sanitizedHtml}`;
  } else {
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const template = document.createElement("template");
    template.innerHTML = sanitizedHtml;
    const frag = template.content;
    const lastInserted = frag.lastChild;
    range.insertNode(frag);
    if (lastInserted) {
      const nextRange = document.createRange();
      nextRange.setStartAfter(lastInserted);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
    }
  }

  applyHighlighting(true);
  scheduleSave();
}

async function handleEditorClick(event: MouseEvent): Promise<void> {
  const rawTarget = event.target;
  if (!(rawTarget instanceof Element)) return;

  const targetSpan = rawTarget.closest(".tm-note-target");
  if (!targetSpan) return;

  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
    return;
  }

  const targetValue = (
    targetSpan.getAttribute("data-target") ??
    targetSpan.textContent ??
    ""
  ).trim();
  if (!targetValue) return;

  event.preventDefault();
  try {
    await connectTarget(targetValue);
    message.info(`Подключение к ${targetValue}`);
  } catch (err) {
    message.error(err instanceof Error ? err.message : `Ошибка подключения к ${targetValue}`);
  }
}

async function handleCopy(): Promise<void> {
  const textToCopy = notesHtmlToPlainText(currentHtml.value);
  try {
    await navigator?.clipboard?.writeText?.(textToCopy);
  } catch {
    /* ignore clipboard fallback */
  }
  copied.value = true;
  if (copiedTimer) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1800);
}

function handleClear(): void {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = null;
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  currentHtml.value = "";
  setEditorDomHtml("");
  void doSave();
}

function handleSelectionChange(): void {
  const editorEl = editorRef.value;
  if (!editorEl) return;
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && editorEl.contains(sel.getRangeAt(0).commonAncestorContainer)) {
    updateActiveFormats();
  }
}

onMounted(() => {
  loadNotes();
  if (typeof document !== "undefined") {
    document.addEventListener("selectionchange", handleSelectionChange);
  }
});

onUnmounted(() => {
  if (typeof document !== "undefined") {
    document.removeEventListener("selectionchange", handleSelectionChange);
  }
  if (saveTimer) clearTimeout(saveTimer);
  if (highlightTimer) clearTimeout(highlightTimer);
  if (copiedTimer) clearTimeout(copiedTimer);
});

watch(
  () => props.block?.id,
  (newId, oldId) => {
    if (newId !== oldId) {
      loadNotes();
    }
  },
);

watch([detectHostnames, detectIpAddresses], () => {
  const isFocused =
    typeof document !== "undefined" &&
    Boolean(editorRef.value) &&
    (document.activeElement === editorRef.value ||
      Boolean(editorRef.value?.contains(document.activeElement)));
  applyHighlighting(isFocused);
});

watch(
  () => store.get<string>(storeContentKey.value),
  (newVal) => {
    if (isSaving || isLoading || typeof newVal !== "string") return;
    if (newVal === lastSavedPayload) return;
    if (newVal === buildPersistPayload(currentHtml.value)) return;
    loadNotes();
  },
);
</script>

<template>
  <div class="notes-root" data-testid="notes-block">
    <!-- Компактная однострочная микро-панель -->
    <div class="notes-toolbar" data-testid="notes-toolbar">
      <div class="toolbar-fmt-group">
        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              :type="activeFormats.bold ? 'primary' : 'default'"
              class="fmt-btn"
              :class="{ 'is-active': activeFormats.bold }"
              data-testid="notes-fmt-bold"
              @mousedown.prevent
              @click="applyFormat('bold')"
            >
              <span class="fmt-glyph fmt-bold">B</span>
            </n-button>
          </template>
          <span>Жирный (Ctrl+B)</span>
        </n-tooltip>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              :type="activeFormats.italic ? 'primary' : 'default'"
              class="fmt-btn"
              :class="{ 'is-active': activeFormats.italic }"
              data-testid="notes-fmt-italic"
              @mousedown.prevent
              @click="applyFormat('italic')"
            >
              <span class="fmt-glyph fmt-italic">I</span>
            </n-button>
          </template>
          <span>Курсив (Ctrl+I)</span>
        </n-tooltip>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              :type="activeFormats.underline ? 'primary' : 'default'"
              class="fmt-btn"
              :class="{ 'is-active': activeFormats.underline }"
              data-testid="notes-fmt-underline"
              @mousedown.prevent
              @click="applyFormat('underline')"
            >
              <span class="fmt-glyph fmt-underline">U</span>
            </n-button>
          </template>
          <span>Подчёркнутый (Ctrl+U)</span>
        </n-tooltip>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              :type="activeFormats.strike ? 'primary' : 'default'"
              class="fmt-btn"
              :class="{ 'is-active': activeFormats.strike }"
              data-testid="notes-fmt-strike"
              @mousedown.prevent
              @click="applyFormat('strike')"
            >
              <span class="fmt-glyph fmt-strike">S</span>
            </n-button>
          </template>
          <span>Зачёркнутый (Ctrl+Shift+X)</span>
        </n-tooltip>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              :type="activeFormats.code ? 'primary' : 'default'"
              class="fmt-btn"
              :class="{ 'is-active': activeFormats.code }"
              data-testid="notes-fmt-code"
              @mousedown.prevent
              @click="applyFormat('code')"
            >
              <template #icon>
                <n-icon :component="CodeSlashOutline" />
              </template>
            </n-button>
          </template>
          <span>Моноширинный код</span>
        </n-tooltip>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              class="fmt-btn"
              data-testid="notes-fmt-clear"
              @mousedown.prevent
              @click="clearFormatting"
            >
              <span class="fmt-glyph fmt-tx">T<sub>×</sub></span>
            </n-button>
          </template>
          <span>Очистить форматирование</span>
        </n-tooltip>
      </div>

      <div class="toolbar-actions-group">
        <n-tag
          :type="isSaved ? 'success' : 'warning'"
          size="tiny"
          round
          :bordered="false"
          class="save-indicator"
          data-testid="notes-save-status"
        >
          {{ isSaved ? "Сохранено" : "Изменено" }}
        </n-tag>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              class="action-icon-btn"
              data-testid="notes-copy-btn"
              @click="handleCopy"
            >
              <template #icon>
                <n-icon :component="copied ? CheckmarkOutline : CopyOutline" />
              </template>
            </n-button>
          </template>
          <span>{{ copied ? "Скопировано" : "Копировать заметку" }}</span>
        </n-tooltip>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="tiny"
              quaternary
              class="action-icon-btn"
              data-testid="notes-clear-btn"
              @click="handleClear"
            >
              <template #icon>
                <n-icon :component="TrashOutline" />
              </template>
            </n-button>
          </template>
          <span>Очистить заметку</span>
        </n-tooltip>
      </div>
    </div>

    <!-- Рабочая область: номера строк VS Code + contenteditable редактор -->
    <div class="notes-workspace">
      <div
        v-if="showLineNumbers"
        ref="gutterRef"
        class="notes-gutter"
        data-testid="notes-line-numbers"
        aria-hidden="true"
        @wheel.passive="handleGutterWheel"
      >
        <div
          v-for="n in lineCount"
          :key="n"
          class="notes-line-number"
          data-testid="notes-line-number"
        >
          {{ n }}
        </div>
      </div>

      <div
        ref="editorRef"
        class="notes-editor"
        contenteditable="true"
        spellcheck="false"
        role="textbox"
        aria-multiline="true"
        data-testid="notes-editor"
        :data-empty="isEditorEmpty ? 'true' : 'false'"
        data-placeholder="Рабочие заметки... (pc123, nb1, 192.168.1.10 — клик для подключения)"
        @input="handleEditorInput"
        @blur="handleEditorBlur"
        @keydown="handleEditorKeydown"
        @keyup="updateActiveFormats"
        @mouseup="updateActiveFormats"
        @focus="updateActiveFormats"
        @click="handleEditorClick"
        @paste="handleEditorPaste"
        @scroll="syncGutterScroll"
        @compositionstart="isComposing = true"
        @compositionend="handleCompositionEnd"
      ></div>
    </div>
  </div>
</template>

<style scoped>
.notes-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  box-sizing: border-box;
  padding: 2px;
  gap: 4px;
  overflow: hidden;
  background: transparent;
  color: var(--tm-tx, #e6ebf5);
}

.notes-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: nowrap;
  gap: 4px;
  flex-shrink: 0;
  min-height: 26px;
  padding: 2px 4px;
  border-radius: 6px;
  background: var(--tm-panel-subtle, #141c2c);
  border: 1px solid var(--tm-line, #243049);
  overflow-x: auto;
  scrollbar-width: none;
}

.notes-toolbar::-webkit-scrollbar {
  display: none;
}

.toolbar-fmt-group,
.toolbar-actions-group {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 2px;
  flex-shrink: 0;
}

.fmt-btn,
.action-icon-btn {
  min-width: 22px;
  height: 22px;
  padding: 0 4px;
}

.fmt-btn.is-active {
  background: var(--tm-active-bg, rgba(91, 140, 255, 0.16));
}

.fmt-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  line-height: 1;
  font-family: ui-serif, Georgia, "Times New Roman", serif;
}

.fmt-bold {
  font-weight: 700;
  font-family: inherit;
}

.fmt-italic {
  font-style: italic;
}

.fmt-underline {
  text-decoration: underline;
  font-family: inherit;
}

.fmt-strike {
  text-decoration: line-through;
  font-family: inherit;
}

.fmt-tx {
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 600;
}

.fmt-tx sub {
  font-size: 9px;
  line-height: 0;
  margin-left: 1px;
}

.save-indicator {
  font-size: 10.5px;
  white-space: nowrap;
  flex-shrink: 0;
  margin-right: 2px;
}

.notes-workspace {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
  border-radius: 6px;
  border: 1px solid var(--tm-line, #243049);
  background: var(--tm-panel-subtle, #141c2c);
}

.notes-gutter {
  flex-shrink: 0;
  min-width: 34px;
  padding: 8px 8px 8px 6px;
  box-sizing: border-box;
  overflow: hidden;
  user-select: none;
  text-align: right;
  font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 12px;
  line-height: 21px;
  color: var(--tm-mut, #8b97b1);
  border-right: 1px solid var(--tm-line, #243049);
  background: var(--tm-panel-subtle, #141c2c);
}

.notes-line-number {
  height: 21px;
  line-height: 21px;
  font-variant-numeric: tabular-nums;
}

.notes-editor {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  overflow-y: auto;
  overflow-x: auto;
  outline: none;
  font-family: "Rubik Variable", "Rubik", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 21px;
  color: var(--tm-tx, #e6ebf5);
  white-space: pre-wrap;
  overflow-wrap: break-word;
  word-break: break-word;
  cursor: text;
}

.notes-editor[data-empty="true"]::before {
  content: attr(data-placeholder);
  color: var(--tm-mut, #8b97b1);
  pointer-events: none;
  position: absolute;
  top: 8px;
  left: 10px;
  right: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.notes-editor :deep(div),
.notes-editor :deep(p) {
  margin: 0;
  min-height: 21px;
  line-height: 21px;
}

.notes-editor :deep(code) {
  font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 12px;
  line-height: inherit;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--tm-panel2, #182033);
  border: 1px solid var(--tm-line, #243049);
}

.notes-editor :deep(.tm-note-target) {
  color: var(--tm-accent, #5b8cff);
  background: var(--tm-accent-alpha, rgba(91, 140, 255, 0.16));
  border-bottom: 1px dashed var(--tm-accent, #5b8cff);
  border-radius: 3px;
  padding: 0 3px;
  cursor: pointer;
  line-height: inherit;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.notes-editor :deep(.tm-note-target:hover) {
  background: var(--tm-hover-bg, rgba(255, 255, 255, 0.08));
  border-bottom-style: solid;
}
</style>
