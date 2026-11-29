<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, h, nextTick } from "vue";
import {
  defineBlock,
  useTarget,
  useFs,
  useExec,
  useMessage,
  usePluginStore,
  type WorkspaceBlock,
  type BlockSettingsSchemaDef,
} from "@tmadmin/sdk";
import {
  NInput,
  NButton,
  NTable,
  NIcon,
  NEmpty,
  NSpin,
  NDropdown,
  NSpace,
  NTooltip,
  NTag,
  type DropdownOption,
} from "naive-ui";
import {
  FolderOpenOutline,
  FolderOutline,
  DocumentOutline,
  DocumentTextOutline,
  RefreshOutline,
  ArrowUpOutline,
  CopyOutline,
  TerminalOutline,
} from "@vicons/ionicons5";
import {
  DEFAULT_SHARE_PATH,
  mapAndSortDirEntries,
  normalizeSharePath,
  isSameSharePath,
  getParentPath,
  formatFileSize,
  formatModifiedDate,
  normalizeBookmarks,
  type ShareEntry,
  type RawDirEntry,
  type ShareBookmark,
} from "../lib/shareBrowserUtils";

const settingsSchema: BlockSettingsSchemaDef = {
  defaultPath: {
    type: "string",
    format: "directory",
    label: "Стандартный путь",
    description: "Папка, открываемая по умолчанию при запуске блока",
    placeholder: "\\\\pc5700\\_WORK",
    default: "\\\\pc5700\\_WORK",
  },
  rememberLastPath: {
    type: "boolean",
    label: "Сохранять последний путь",
    description: "Запоминать последнюю открытую папку между перезапусками",
    default: true,
  },
  bookmarks: {
    type: "array",
    label: "Закладки",
    description: "Быстрые переходы к часто используемым сетевым папкам",
    addButtonLabel: "Добавить закладку",
    maxItems: 20,
    default: [],
    itemFields: {
      label: {
        type: "string",
        label: "Название",
        placeholder: "Например: _WORK",
      },
      path: {
        type: "string",
        format: "directory",
        label: "Путь",
        placeholder: "\\\\server\\share",
      },
    },
  },
};

defineBlock({
  title: "Easy SMB",
  description:
    "Проводник сетевых и локальных папок с закладками, сортировкой Windows Explorer, контекстным меню и PSExec запуском",
  icon: "FolderOpenOutline",
  defaultSize: { w: 12, h: 6 },
  minSize: { w: 8, h: 4 },
  settingsSchema,
});

const props = defineProps<{
  block?: WorkspaceBlock;
}>();

const target = useTarget();
const fsApi = useFs();
const execApi = useExec();
const message = useMessage();
const store = usePluginStore();

const defaultPath = computed<string>(() => {
  const fromBlock = props.block?.config?.defaultPath;
  if (typeof fromBlock === "string" && fromBlock.trim().length > 0) {
    return normalizeSharePath(fromBlock) || DEFAULT_SHARE_PATH;
  }
  return DEFAULT_SHARE_PATH;
});

const rememberLastPath = computed<boolean>(() => {
  const fromBlock = props.block?.config?.rememberLastPath;
  if (typeof fromBlock === "boolean") {
    return fromBlock;
  }
  return true;
});

const bookmarks = computed<ShareBookmark[]>(() => {
  const fromBlock = props.block?.config?.bookmarks;
  if (Array.isArray(fromBlock)) {
    return normalizeBookmarks(fromBlock);
  }
  return [];
});

function getSavedLastPath(): string {
  const storedLast = store.get<string>("lastPath");
  if (typeof storedLast === "string") {
    const clean = normalizeSharePath(storedLast);
    if (clean) return clean;
  }
  const blockLast = props.block?.config?.lastPath;
  if (typeof blockLast === "string") {
    const clean = normalizeSharePath(blockLast);
    if (clean) return clean;
  }
  return "";
}

function resolveInitialPath(): string {
  if (rememberLastPath.value) {
    const savedLast = getSavedLastPath();
    if (savedLast) {
      return savedLast;
    }
  }
  return defaultPath.value;
}

const currentPath = ref<string>(resolveInitialPath());
const pathInput = ref<string>(currentPath.value);
const isLoading = ref<boolean>(false);
const isTruncated = ref<boolean>(false);
const items = ref<ShareEntry[]>([]);
const selectedPath = ref<string | null>(null);

let loadGeneration = 0;
let lastAppliedDefaultPath = defaultPath.value;

// Context menu state
const showDropdown = ref<boolean>(false);
const dropdownX = ref<number>(0);
const dropdownY = ref<number>(0);
const selectedItem = ref<ShareEntry | null>(null);

const canGoUp = computed<boolean>(() => getParentPath(currentPath.value) !== null);

const folderCount = computed<number>(() => items.value.filter((item) => item.isDir).length);
const fileCount = computed<number>(() => items.value.filter((item) => !item.isDir).length);

const dropdownOptions = computed<DropdownOption[]>(() => {
  const isDirSelected = Boolean(selectedItem.value?.isDir);
  return [
    {
      label: "Копировать путь",
      key: "copy",
      icon: () => h(NIcon, null, { default: () => h(CopyOutline) }),
      props: {
        "data-testid": "share-ctx-copy",
      } as Record<string, unknown>,
    },
    {
      label: "Запустить на удалённом ПК (PSExec — скопировать и запустить)",
      key: "psexec-copy",
      disabled: isDirSelected,
      icon: () => h(NIcon, null, { default: () => h(TerminalOutline) }),
      props: {
        "data-testid": "share-ctx-psexec-copy",
      } as Record<string, unknown>,
    },
    {
      label: "Запустить с сетевого пути (PSExec — без копирования)",
      key: "psexec-share",
      disabled: isDirSelected,
      icon: () => h(NIcon, null, { default: () => h(TerminalOutline) }),
      props: {
        "data-testid": "share-ctx-psexec-share",
      } as Record<string, unknown>,
    },
  ];
});

function isTextOrScriptFile(name: string): boolean {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  return ["txt", "log", "ps1", "bat", "cmd", "json", "ini", "cfg", "md", "xml"].includes(ext);
}

async function loadDirectory(
  pathVal: string,
  options?: { persistLast?: boolean },
): Promise<void> {
  const cleanPath = normalizeSharePath(pathVal);
  if (!cleanPath) return;

  const gen = ++loadGeneration;
  isLoading.value = true;
  selectedPath.value = null;

  try {
    const res = await fsApi.dir.read(cleanPath);
    if (gen !== loadGeneration) return;

    const list = (res.entries || []) as RawDirEntry[];
    items.value = mapAndSortDirEntries(list);
    isTruncated.value = Boolean(res.truncated);

    if (options?.persistLast && rememberLastPath.value) {
      await store.set("lastPath", cleanPath, { persist: "permanent" });
    }
  } catch (err: unknown) {
    if (gen !== loadGeneration) return;
    const errorMsg = err instanceof Error ? err.message : String(err);
    message.error(`Не удалось прочитать директорию: ${errorMsg}`);
    items.value = [];
    isTruncated.value = false;
  } finally {
    if (gen === loadGeneration) {
      isLoading.value = false;
    }
  }
}

async function navigateTo(rawPath: string): Promise<void> {
  const cleanPath = normalizeSharePath(rawPath);
  if (!cleanPath) {
    message.warning("Укажите сетевой или локальный путь");
    return;
  }
  currentPath.value = cleanPath;
  pathInput.value = cleanPath;
  await loadDirectory(cleanPath, { persistLast: true });
}

async function handleRefresh(): Promise<void> {
  const targetPath = normalizeSharePath(pathInput.value) || currentPath.value;
  if (!targetPath) return;
  const changed = !isSameSharePath(targetPath, currentPath.value);
  currentPath.value = targetPath;
  pathInput.value = targetPath;
  await loadDirectory(targetPath, { persistLast: changed });
}

async function handleGoUp(): Promise<void> {
  const parent = getParentPath(currentPath.value);
  if (!parent) return;
  await navigateTo(parent);
}

function handleRowClick(item: ShareEntry): void {
  selectedPath.value = item.path;
  if (!item.isDir) return;
  if (isSameSharePath(currentPath.value, item.path)) return;
  void navigateTo(item.path);
}

function handleOpenItem(item: ShareEntry): void {
  if (!item.isDir) return;
  if (isSameSharePath(currentPath.value, item.path)) return;
  void navigateTo(item.path);
}

watch(
  () => props.block?.config,
  () => {
    const nextDefault = defaultPath.value;
    const defaultPathChanged = !isSameSharePath(nextDefault, lastAppliedDefaultPath);
    lastAppliedDefaultPath = nextDefault;

    const noCurrentPath = !normalizeSharePath(currentPath.value);
    const shouldApplyDefault =
      !rememberLastPath.value ||
      noCurrentPath ||
      (defaultPathChanged && !getSavedLastPath());

    if (shouldApplyDefault && !isSameSharePath(currentPath.value, nextDefault)) {
      currentPath.value = nextDefault;
      pathInput.value = nextDefault;
      void loadDirectory(nextDefault, { persistLast: false });
    }
  },
  { deep: true },
);

function handleContextMenu(e: MouseEvent, item: ShareEntry): void {
  e.preventDefault();
  selectedItem.value = item;
  selectedPath.value = item.path;
  showDropdown.value = false;
  void nextTick(() => {
    dropdownX.value = e.clientX;
    dropdownY.value = e.clientY;
    showDropdown.value = true;
  });
}

function onClickOutside(): void {
  showDropdown.value = false;
}

onMounted(() => {
  const initial = resolveInitialPath();
  currentPath.value = initial;
  pathInput.value = initial;
  lastAppliedDefaultPath = defaultPath.value;
  void loadDirectory(initial, { persistLast: false });
  document.addEventListener("click", onClickOutside);
});

onUnmounted(() => {
  loadGeneration++;
  document.removeEventListener("click", onClickOutside);
});

async function handleSelectDropdown(key: string): Promise<void> {
  showDropdown.value = false;
  if (!selectedItem.value) return;

  const fullPath = selectedItem.value.path;

  if (key === "copy") {
    try {
      await navigator?.clipboard?.writeText?.(fullPath);
      message.success(`Путь скопирован: ${fullPath}`);
    } catch {
      message.error("Не удалось скопировать в буфер обмена");
    }
  } else if (key === "psexec-copy" || key === "psexec-share") {
    if (selectedItem.value.isDir) {
      message.warning("Выберите файл, а не папку");
      return;
    }
    const host = target.value?.host?.trim();
    if (!host) {
      message.warning("Узел (Target) не выбран. Укажите целевой хост в панели управления.");
      return;
    }
    try {
      message.info(`Запуск через PSExec на хосте ${host}...`);
      const dotIdx = fullPath.lastIndexOf(".");
      const ext = dotIdx >= 0 ? fullPath.substring(dotIdx).toLowerCase() : "";
      let args: string[] = [];

      if (key === "psexec-copy") {
        if (ext === ".msi") {
          args = [`\\\\${host}`, "-accepteula", "-i", "-d", "-s", "msiexec.exe", "/i", fullPath];
        } else {
          args = [`\\\\${host}`, "-accepteula", "-i", "-d", "-s", "-c", "-f", fullPath];
        }
      } else {
        if (ext === ".msi") {
          args = [`\\\\${host}`, "-accepteula", "-i", "-d", "-s", "msiexec.exe", "/i", fullPath];
        } else if (ext === ".bat" || ext === ".cmd") {
          args = [`\\\\${host}`, "-accepteula", "-i", "-d", "-s", "cmd.exe", "/c", fullPath];
        } else {
          args = [`\\\\${host}`, "-accepteula", "-i", "-d", "-s", fullPath];
        }
      }

      const res = await execApi.pluginSpawn("external/PSX.exe", args);
      if (res && typeof res.pid === "number") {
        message.success(`PSExec запущен на ${host} (PID: ${res.pid})`);
      } else {
        message.success(`PSExec запущен на ${host}`);
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      message.error(`Ошибка запуска PSExec: ${errorMsg}`);
    }
  }
}
</script>

<template>
  <div class="share-browser-root" data-testid="share-browser-block">
    <!-- Компактная панель навигации -->
    <div class="share-toolbar">
      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button
            size="small"
            secondary
            :disabled="!canGoUp || isLoading"
            title="Наверх"
            data-testid="share-up-btn"
            @click="handleGoUp"
          >
            <template #icon>
              <n-icon><ArrowUpOutline /></n-icon>
            </template>
          </n-button>
        </template>
        <span>Наверх</span>
      </n-tooltip>

      <n-input
        v-model:value="pathInput"
        size="small"
        placeholder="Введите UNC или локальный путь (например, \\\\pc5700\\_WORK)"
        class="share-path-input"
        :input-props="({ 'data-testid': 'share-path-input' } as Record<string, unknown>)"
        @keyup.enter="navigateTo(pathInput)"
      >
        <template #prefix>
          <n-icon :component="FolderOpenOutline" class="path-prefix-icon" />
        </template>
      </n-input>

      <n-tooltip trigger="hover">
        <template #trigger>
          <n-button
            size="small"
            type="primary"
            secondary
            :loading="isLoading"
            title="Обновить"
            data-testid="share-refresh-btn"
            @click="handleRefresh"
          >
            <template #icon>
              <n-icon><RefreshOutline /></n-icon>
            </template>
          </n-button>
        </template>
        <span>Обновить каталог</span>
      </n-tooltip>
    </div>

    <!-- Компактная полоса закладок -->
    <div
      v-if="bookmarks.length > 0"
      class="bookmarks-bar"
      data-testid="share-bookmarks-bar"
    >
      <n-tooltip v-for="bm in bookmarks" :key="bm.id" trigger="hover">
        <template #trigger>
          <n-button
            size="tiny"
            :type="isSameSharePath(currentPath, bm.path) ? 'primary' : 'default'"
            secondary
            class="bookmark-chip"
            data-testid="share-bookmark-chip"
            :data-bookmark-path="bm.path"
            @click="navigateTo(bm.path)"
          >
            <template #icon>
              <n-icon :size="12"><FolderOutline /></n-icon>
            </template>
            <span class="bookmark-chip-label">{{ bm.label }}</span>
          </n-button>
        </template>
        <span>{{ bm.path }}</span>
      </n-tooltip>
    </div>

    <!-- Таблица содержимого каталога -->
    <div class="table-container">
      <n-spin :show="isLoading" size="small" class="share-spin">
        <div v-if="items.length > 0" class="table-scroll">
          <n-table
            :single-line="false"
            :bordered="false"
            size="small"
            class="share-table"
            data-testid="share-entries-table"
          >
            <thead>
              <tr>
                <th class="col-icon"></th>
                <th class="col-name">Имя</th>
                <th class="col-size">Размер</th>
                <th class="col-date">Изменён</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="item in items"
                :key="item.path"
                class="browser-row"
                :class="{
                  'is-dir': item.isDir,
                  'is-selected': selectedPath === item.path,
                }"
                data-testid="share-entry-row"
                :data-entry-name="item.name"
                :data-entry-dir="item.isDir ? 'true' : 'false'"
                @click="handleRowClick(item)"
                @dblclick="handleOpenItem(item)"
                @contextmenu="(e) => handleContextMenu(e, item)"
              >
                <td class="col-icon">
                  <n-icon :size="16" :class="item.isDir ? 'icon-dir' : 'icon-file'">
                    <FolderOutline v-if="item.isDir" />
                    <DocumentTextOutline v-else-if="isTextOrScriptFile(item.name)" />
                    <DocumentOutline v-else />
                  </n-icon>
                </td>
                <td class="col-name">
                  <span
                    class="entry-name"
                    :class="{ 'is-dir': item.isDir }"
                    :title="item.path"
                  >
                    {{ item.name }}
                  </span>
                </td>
                <td class="col-size">
                  {{ item.isDir ? "—" : formatFileSize(item.size) }}
                </td>
                <td class="col-date">
                  {{ formatModifiedDate(item.modified) }}
                </td>
              </tr>
            </tbody>
          </n-table>
        </div>

        <div v-else-if="!isLoading" class="empty-wrap">
          <n-empty
            size="small"
            description="Папка пуста или недоступна"
            data-testid="share-empty-state"
          />
        </div>
      </n-spin>
    </div>

    <!-- Компактный футер со счётчиком элементов -->
    <div class="share-footer">
      <div class="footer-stats" data-testid="share-items-counter">
        <span>Элементов: <b>{{ items.length }}</b></span>
        <span class="footer-sep">·</span>
        <span>Папок: <b>{{ folderCount }}</b></span>
        <span class="footer-sep">·</span>
        <span>Файлов: <b>{{ fileCount }}</b></span>
      </div>

      <n-space align="center" :size="6" :wrap="false">
        <n-tag v-if="isTruncated" size="tiny" type="warning" :bordered="false">
          Список обрезан
        </n-tag>
        <span
          v-if="target?.host"
          class="footer-target"
          data-testid="share-target-indicator"
        >
          Target: {{ target.host }}
        </span>
      </n-space>
    </div>

    <!-- Контекстное меню -->
    <n-dropdown
      placement="bottom-start"
      trigger="manual"
      :x="dropdownX"
      :y="dropdownY"
      :show="showDropdown"
      :options="dropdownOptions"
      @select="handleSelectDropdown"
      @clickoutside="showDropdown = false"
    />
  </div>
</template>

<style scoped>
.share-browser-root {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  min-height: 0;
  min-width: 0;
  gap: 6px;
  padding: 2px;
  box-sizing: border-box;
  color: var(--tm-tx);
  background: transparent;
}

.share-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  flex-shrink: 0;
  min-width: 0;
}

.share-path-input {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
}

.path-prefix-icon {
  color: var(--tm-mut);
}

.bookmarks-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  flex-shrink: 0;
  padding: 2px 4px;
  border-radius: 6px;
  background: var(--tm-panel-subtle);
  border: 1px solid var(--tm-line);
}

.bookmark-chip {
  max-width: 180px;
}

.bookmark-chip-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.table-container {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--tm-line);
  border-radius: 6px;
  background: var(--tm-panel-subtle);
  overflow: hidden;
}

.share-spin {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.share-spin :deep(.n-spin-content) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.table-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: auto;
}

.share-table {
  width: 100%;
  background: transparent;
  --n-color: transparent;
  --n-td-color: transparent;
  --n-th-color: var(--tm-panel-subtle);
  --n-border-color: var(--tm-line);
}

.share-table :deep(th) {
  background: var(--tm-panel-subtle) !important;
  color: var(--tm-mut) !important;
  border-color: var(--tm-line) !important;
  font-size: 11px;
  font-weight: 600;
  padding: 5px 8px;
  position: sticky;
  top: 0;
  z-index: 2;
  user-select: none;
}

.share-table :deep(td) {
  background: transparent !important;
  color: var(--tm-tx) !important;
  border-color: var(--tm-line) !important;
  padding: 5px 8px;
  font-size: 12px;
  transition: background-color 0.14s ease, color 0.14s ease;
}

.browser-row {
  cursor: default;
  transition: background-color 0.14s ease;
}

.browser-row.is-dir {
  cursor: pointer;
}

.browser-row:hover {
  background: var(--tm-hover-bg);
}

.share-table :deep(tbody tr.browser-row:hover > td) {
  background: var(--tm-hover-bg) !important;
}

.share-table :deep(tbody tr.browser-row.is-selected > td) {
  background: var(--tm-active-bg) !important;
}

.browser-row.is-dir:hover .entry-name {
  color: var(--tm-accent);
}

.col-icon {
  width: 34px;
  text-align: center;
}

.col-name {
  min-width: 140px;
}

.col-size {
  width: 92px;
  text-align: right;
  color: var(--tm-mut) !important;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.col-date {
  width: 132px;
  color: var(--tm-mut) !important;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.icon-dir {
  color: var(--tm-warn, #f5b84b);
  vertical-align: middle;
}

.icon-file {
  color: var(--tm-accent);
  vertical-align: middle;
}

.entry-name {
  color: var(--tm-tx);
  word-break: break-word;
  transition: color 0.14s ease;
}

.entry-name.is-dir {
  font-weight: 500;
}

.empty-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  padding: 16px;
}

.share-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
  font-size: 11px;
  color: var(--tm-mut);
  padding: 2px 4px 0;
}

.footer-stats {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.footer-stats b {
  color: var(--tm-tx);
  font-weight: 600;
}

.footer-sep {
  opacity: 0.6;
}

.footer-target {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10.5px;
  color: var(--tm-mut);
  white-space: nowrap;
}
</style>
