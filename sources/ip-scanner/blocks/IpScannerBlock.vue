<script setup lang="ts">
import { computed, h, onMounted, onUnmounted, ref } from "vue";
import {
  defineBlock,
  useExec,
  useFs,
  useMessage,
  usePluginStore,
} from "@tmadmin/sdk";
import {
  NButton,
  NCard,
  NDataTable,
  NEmpty,
  NIcon,
  NInput,
  NInputNumber,
  NProgress,
  NSelect,
  NSwitch,
  NTag,
  NTooltip,
  type DataTableColumns,
} from "naive-ui";
import {
  CopyOutline,
  DownloadOutline,
  GlobeOutline,
  PlayOutline,
  SearchOutline,
  StopOutline,
} from "@vicons/ionicons5";
import {
  chunkArray,
  DEFAULT_IP_RANGE,
  exportHostsToCsv,
  getDisplayHostName,
  parseIpRange,
  parseIpv4ToInt,
  parsePortsInput,
  PORT_PRESETS,
  type ScannedHost,
} from "../lib/ipRange";

defineBlock({
  title: "IP Scanner",
  description: "Сканер диапазона IP-адресов, открытых портов, DNS/NetBIOS имён и MAC-адресов",
  icon: "SearchOutline",
  defaultSize: { w: 16, h: 10 },
  minSize: { w: 10, h: 6 },
});

const execApi = useExec();
const fsApi = useFs();
const store = usePluginStore();
const message = useMessage();

const STORE_KEYS = {
  RANGE: "ip_scanner.range",
  PRESET: "ip_scanner.port_preset",
  PORTS: "ip_scanner.custom_ports",
  TIMEOUT: "ip_scanner.timeout_ms",
  ONLY_ALIVE: "ip_scanner.only_alive",
} as const;

const rangeInput = ref<string>(DEFAULT_IP_RANGE);
const selectedPreset = ref<string>("basic");
const portsInput = ref<string>(PORT_PRESETS[0]?.ports ?? "21,22,23,80,135,139,443,445,3389,5900,8080,9100");
const timeoutMs = ref<number>(200);
const onlyAlive = ref<boolean>(true);
const searchFilter = ref<string>("");

const isScanning = ref<boolean>(false);
const isDetectingSubnets = ref<boolean>(false);
const detectedSubnets = ref<string[]>([]);
const subnetCycleIdx = ref<number>(0);

const totalTargets = ref<number>(0);
const scannedCount = ref<number>(0);
const elapsedMs = ref<number>(0);
const results = ref<ScannedHost[]>([]);

let stopRequested = false;
let scanGeneration = 0;

const presetOptions = computed(() => [
  ...PORT_PRESETS.map((p) => ({ label: p.label, value: p.id })),
  { label: "Свои порты", value: "custom" },
]);

const progressPercent = computed<number>(() => {
  if (totalTargets.value <= 0) return 0;
  return Math.min(100, Math.round((scannedCount.value / totalTargets.value) * 100));
});

const aliveCount = computed<number>(() => results.value.filter((h) => h.alive).length);

const filteredResults = computed<ScannedHost[]>(() => {
  const query = searchFilter.value.trim().toLowerCase();
  return results.value.filter((host) => {
    if (onlyAlive.value && !host.alive) return false;
    if (!query) return true;
    const portsText = host.openPorts.map((p) => `${p.port} ${p.service}`).join(" ").toLowerCase();
    return (
      host.ip.toLowerCase().includes(query) ||
      (host.hostname ?? "").toLowerCase().includes(query) ||
      (host.netbiosName ?? "").toLowerCase().includes(query) ||
      (host.mac ?? "").toLowerCase().includes(query) ||
      portsText.includes(query)
    );
  });
});

function savePreferences(): void {
  store.set(STORE_KEYS.RANGE, rangeInput.value, "permanent");
  store.set(STORE_KEYS.PRESET, selectedPreset.value, "permanent");
  store.set(STORE_KEYS.PORTS, portsInput.value, "permanent");
  store.set(STORE_KEYS.TIMEOUT, timeoutMs.value, "permanent");
  store.set(STORE_KEYS.ONLY_ALIVE, onlyAlive.value, "permanent");
}

function handlePresetChange(val: string): void {
  selectedPreset.value = val;
  const preset = PORT_PRESETS.find((p) => p.id === val);
  if (preset) {
    portsInput.value = preset.ports;
  }
  savePreferences();
}

function handlePortsChange(val: string): void {
  portsInput.value = val;
  const matched = PORT_PRESETS.find((p) => p.ports === val.trim());
  selectedPreset.value = matched ? matched.id : "custom";
  savePreferences();
}

async function copyToClipboard(text: string, label: string): Promise<void> {
  if (!text || text === "—") return;
  try {
    await navigator?.clipboard?.writeText?.(text);
    message.success(`${label} скопировано`);
  } catch {
    message.error("Не удалось скопировать в буфер обмена");
  }
}

async function detectLocalSubnet(): Promise<void> {
  if (isScanning.value || isDetectingSubnets.value) return;

  if (detectedSubnets.value.length > 1) {
    subnetCycleIdx.value = (subnetCycleIdx.value + 1) % detectedSubnets.value.length;
    const nextSubnet = detectedSubnets.value[subnetCycleIdx.value];
    if (nextSubnet) {
      rangeInput.value = nextSubnet;
      savePreferences();
      return;
    }
  }

  isDetectingSubnets.value = true;
  try {
    const res = await execApi.pluginExec("external/ip-scanner.exe", ["--local-subnets"]);
    if (!res.success) {
      message.error(res.stderr.trim() || "Не удалось определить локальные подсети");
      return;
    }
    const parsed = JSON.parse(res.stdout) as { subnets?: string[] };
    const list = Array.isArray(parsed.subnets) ? parsed.subnets : [];
    if (list.length === 0) {
      message.warning("Активные IPv4-подсети не найдены");
      return;
    }
    detectedSubnets.value = list;
    subnetCycleIdx.value = 0;
    rangeInput.value = list[0]!;
    savePreferences();
    if (list.length > 1) {
      message.info(`Найдено подсетей: ${list.length}. Повторный клик переключает подсеть.`);
    }
  } catch (err: unknown) {
    message.error(`Ошибка определения подсети: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    isDetectingSubnets.value = false;
  }
}

function stopScan(): void {
  if (!isScanning.value) return;
  stopRequested = true;
  message.info("Остановка сканирования...");
}

async function startScan(): Promise<void> {
  if (isScanning.value) {
    stopScan();
    return;
  }

  const parsedRange = parseIpRange(rangeInput.value);
  if (parsedRange.error || parsedRange.ips.length === 0) {
    message.error(parsedRange.error ?? "Некорректный диапазон IP");
    return;
  }

  savePreferences();

  const ports = parsePortsInput(portsInput.value);
  const portsArg = ports.length > 0 ? ports.join(",") : "none";
  const chunks = chunkArray(parsedRange.ips, 64);

  const gen = ++scanGeneration;
  stopRequested = false;
  isScanning.value = true;
  results.value = [];
  totalTargets.value = parsedRange.ips.length;
  scannedCount.value = 0;
  elapsedMs.value = 0;

  const startedAt = performance.now();

  try {
    for (const chunk of chunks) {
      if (stopRequested || gen !== scanGeneration) {
        break;
      }

      const res = await execApi.pluginExec("external/ip-scanner.exe", [
        "--targets",
        chunk.join(","),
        "--ports",
        portsArg,
        "--timeout-ms",
        String(Math.max(80, Math.min(3000, Math.floor(timeoutMs.value || 200)))),
        "--concurrency",
        "128",
      ]);

      if (gen !== scanGeneration) {
        return;
      }

      if (!res.success) {
        message.error(res.stderr.trim() || `Ошибка сканера (код ${res.exit_code ?? "?"})`);
        break;
      }

      const parsed = JSON.parse(res.stdout) as { hosts?: ScannedHost[] };
      if (Array.isArray(parsed.hosts) && parsed.hosts.length > 0) {
        results.value = [...results.value, ...parsed.hosts];
      }

      scannedCount.value += chunk.length;
      elapsedMs.value = Math.round(performance.now() - startedAt);
    }

    if (gen === scanGeneration) {
      elapsedMs.value = Math.round(performance.now() - startedAt);
      if (!stopRequested) {
        message.success(`Сканирование завершено: найдено ${aliveCount.value} из ${totalTargets.value}`);
      }
    }
  } catch (err: unknown) {
    if (gen === scanGeneration) {
      message.error(`Ошибка сканирования: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    if (gen === scanGeneration) {
      isScanning.value = false;
      stopRequested = false;
    }
  }
}

async function handleExportCsv(): Promise<void> {
  const rows = filteredResults.value;
  if (rows.length === 0) {
    message.warning("Нет данных для экспорта");
    return;
  }

  const csvContent = "\uFEFF" + exportHostsToCsv(rows);
  const defaultName = `ip-scan-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.csv`;

  try {
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      const pickRes = await execApi.pluginExec("external/ip-scanner.exe", ["--pick-save-csv", defaultName]);
      if (!pickRes.success) {
        throw new Error(pickRes.stderr.trim() || "Не удалось открыть диалог сохранения CSV");
      }
      const parsed = JSON.parse(pickRes.stdout) as { path?: string | null };
      if (!parsed.path) {
        return;
      }
      await fsApi.fs.write(parsed.path, csvContent);
      message.success(`CSV сохранён: ${parsed.path}`);
      return;
    }

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = defaultName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    message.success(`Экспортировано записей: ${rows.length}`);
  } catch (err: unknown) {
    message.error(`Ошибка экспорта CSV: ${err instanceof Error ? err.message : String(err)}`);
  }
}

const columns: DataTableColumns<ScannedHost> = [
  {
    title: "Статус",
    key: "alive",
    width: 82,
    sorter: (a, b) => Number(b.alive) - Number(a.alive) || (a.rttMs ?? 99999) - (b.rttMs ?? 99999),
    render: (row) =>
      h(
        NTag,
        {
          size: "small",
          round: true,
          bordered: false,
          type: row.alive ? "success" : "default",
          class: "ips-status-tag",
        },
        {
          default: () => (row.alive ? (row.rttMs !== null ? `${row.rttMs} мс` : "В сети") : "Нет"),
        },
      ),
  },
  {
    title: "IP-адрес",
    key: "ip",
    width: 130,
    sorter: (a, b) => (parseIpv4ToInt(a.ip) ?? 0) - (parseIpv4ToInt(b.ip) ?? 0),
    render: (row) =>
      h("div", { class: "ips-cell-copy" }, [
        h("span", { class: "ips-mono ips-ip-text" }, row.ip),
        h(
          NButton,
          {
            size: "tiny",
            quaternary: true,
            circle: true,
            class: "ips-copy-btn",
            title: "Копировать IP",
            onClick: () => void copyToClipboard(row.ip, "IP-адрес"),
          },
          {
            icon: () => h(NIcon, { size: 11 }, { default: () => h(CopyOutline) }),
          },
        ),
      ]),
  },
  {
    title: "Имя узла",
    key: "name",
    minWidth: 130,
    ellipsis: { tooltip: true },
    sorter: (a, b) => getDisplayHostName(a).localeCompare(getDisplayHostName(b)),
    render: (row) => {
      const primary = getDisplayHostName(row);
      const secondary =
        row.netbiosName && row.hostname && row.netbiosName.toLowerCase() !== row.hostname.toLowerCase()
          ? row.hostname
          : null;
      const titleText = secondary ? `${primary} (${secondary})` : primary !== "—" ? primary : undefined;
      return h(
        "span",
        {
          class: primary === "—" ? "ips-muted ips-name-primary" : "ips-name-primary",
          title: titleText,
        },
        primary,
      );
    },
  },
  {
    title: "MAC-адрес",
    key: "mac",
    width: 132,
    sorter: (a, b) => (a.mac ?? "").localeCompare(b.mac ?? ""),
    render: (row) =>
      row.mac
        ? h("span", {
            class: "ips-mono ips-mac",
            title: "Нажмите, чтобы скопировать MAC",
            onClick: () => void copyToClipboard(row.mac ?? "", "MAC-адрес"),
          }, row.mac)
        : h("span", { class: "ips-muted" }, "—"),
  },
  {
    title: "Открытые порты",
    key: "openPorts",
    minWidth: 180,
    sorter: (a, b) => a.openPorts.length - b.openPorts.length,
    render: (row) => {
      if (row.openPorts.length === 0) {
        return h("span", { class: "ips-muted" }, "—");
      }
      return h(
        "div",
        { class: "ips-ports-wrap" },
        row.openPorts.map((p) =>
          h(
            NTag,
            {
              key: p.port,
              size: "tiny",
              bordered: false,
              type: p.port === 3389 || p.port === 5900 || p.port === 22 ? "info" : p.port === 445 ? "warning" : "default",
              class: "ips-port-tag",
              onClick: () => {
                const proto = p.port === 443 || p.port === 8443 ? "https" : p.port === 80 || p.port === 8080 ? "http" : null;
                if (proto) {
                  void copyToClipboard(`${proto}://${row.ip}:${p.port}`, "URL");
                } else {
                  void copyToClipboard(`${row.ip}:${p.port}`, "Адрес:порт");
                }
              },
            },
            {
              default: () => `${p.port} ${p.service}`,
            },
          ),
        ),
      );
    },
  },
];

onMounted(() => {
  const savedRange = store.get<string>(STORE_KEYS.RANGE);
  if (typeof savedRange === "string" && savedRange.trim()) rangeInput.value = savedRange;

  const savedPreset = store.get<string>(STORE_KEYS.PRESET);
  if (typeof savedPreset === "string" && savedPreset.trim()) selectedPreset.value = savedPreset;

  const savedPorts = store.get<string>(STORE_KEYS.PORTS);
  if (typeof savedPorts === "string") portsInput.value = savedPorts;

  const savedTimeout = store.get<number>(STORE_KEYS.TIMEOUT);
  if (typeof savedTimeout === "number" && savedTimeout >= 80) timeoutMs.value = savedTimeout;

  const savedOnlyAlive = store.get<boolean>(STORE_KEYS.ONLY_ALIVE);
  if (typeof savedOnlyAlive === "boolean") onlyAlive.value = savedOnlyAlive;
});

onUnmounted(() => {
  scanGeneration++;
  stopRequested = true;
});
</script>

<template>
  <n-card
    size="small"
    :bordered="false"
    :content-style="{ padding: '0' }"
    class="ips-card"
    data-testid="ip-scanner-block"
  >
    <div class="ips-toolbar">
      <div class="ips-row-main">
        <n-input
          v-model:value="rangeInput"
          size="small"
          clearable
          :disabled="isScanning"
          placeholder="192.168.1.1-254 или 192.168.1.0/24"
          class="ips-range-input"
          data-testid="ips-range-input"
          @keydown.enter="startScan"
        >
          <template #prefix>
            <n-icon :component="SearchOutline" />
          </template>
        </n-input>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="small"
              secondary
              :loading="isDetectingSubnets"
              :disabled="isScanning"
              data-testid="ips-detect-subnet-btn"
              @click="detectLocalSubnet"
            >
              <template #icon>
                <n-icon :component="GlobeOutline" />
              </template>
              Моя сеть
            </n-button>
          </template>
          <span>Подставить локальную подсеть ПК</span>
        </n-tooltip>

        <n-button
          size="small"
          :type="isScanning ? 'error' : 'primary'"
          data-testid="ips-scan-btn"
          @click="startScan"
        >
          <template #icon>
            <n-icon :component="isScanning ? StopOutline : PlayOutline" />
          </template>
          {{ isScanning ? "Стоп" : "Сканировать" }}
        </n-button>

        <n-tooltip trigger="hover">
          <template #trigger>
            <n-button
              size="small"
              secondary
              :disabled="filteredResults.length === 0"
              data-testid="ips-export-btn"
              @click="handleExportCsv"
            >
              <template #icon>
                <n-icon :component="DownloadOutline" />
              </template>
              CSV
            </n-button>
          </template>
          <span>Экспортировать таблицу в CSV</span>
        </n-tooltip>
      </div>

      <div class="ips-row-options">
        <n-select
          :value="selectedPreset"
          :options="presetOptions"
          size="tiny"
          :disabled="isScanning"
          class="ips-preset-select"
          data-testid="ips-preset-select"
          @update:value="handlePresetChange"
        />

        <n-input
          :value="portsInput"
          size="tiny"
          :disabled="isScanning"
          placeholder="Порты через запятую (напр. 22,80,445,3389)"
          class="ips-ports-input"
          data-testid="ips-ports-input"
          @update:value="handlePortsChange"
        />

        <div class="ips-timeout-wrap" title="Таймаут опроса (мс)">
          <span class="ips-opt-label">Таймаут:</span>
          <n-input-number
            v-model:value="timeoutMs"
            size="tiny"
            :min="80"
            :max="3000"
            :step="50"
            :disabled="isScanning"
            class="ips-timeout-input"
            data-testid="ips-timeout-input"
            @update:value="savePreferences"
          />
          <span class="ips-opt-label">мс</span>
        </div>

        <div class="ips-alive-wrap">
          <n-switch
            v-model:value="onlyAlive"
            size="small"
            data-testid="ips-only-alive-switch"
            @update:value="savePreferences"
          />
          <span class="ips-opt-label">Только активные</span>
        </div>

        <n-input
          v-model:value="searchFilter"
          size="tiny"
          clearable
          placeholder="Фильтр (IP, имя, MAC, порт)..."
          class="ips-filter-input"
          data-testid="ips-filter-input"
        />
      </div>
    </div>

    <div v-if="isScanning || totalTargets > 0" class="ips-status-bar" data-testid="ips-status-bar">
      <n-progress
        type="line"
        :percentage="progressPercent"
        :processing="isScanning"
        :show-indicator="false"
        :height="6"
        class="ips-progress"
      />
      <div class="ips-stats-text">
        <span>Проверено: <b>{{ scannedCount }}</b> / {{ totalTargets }}</span>
        <span>Активных: <b class="ips-ok">{{ aliveCount }}</b></span>
        <span>Время: <b>{{ (elapsedMs / 1000).toFixed(1) }} с</b></span>
      </div>
    </div>

    <div class="ips-table-wrap">
      <n-data-table
        v-if="filteredResults.length > 0"
        size="small"
        :columns="columns"
        :data="filteredResults"
        :row-key="(row: ScannedHost) => row.ip"
        :bordered="false"
        :single-line="false"
        class="ips-table"
        data-testid="ips-results-table"
      />
      <div v-else class="ips-empty-wrap">
        <n-empty
          size="small"
          :description="
            isScanning
              ? 'Идёт сканирование диапазона...'
              : totalTargets > 0
                ? 'Активных узлов по текущему фильтру не найдено'
                : 'Введите диапазон IP или нажмите «Моя сеть» и запустите сканирование'
          "
        />
      </div>
    </div>
  </n-card>
</template>

<style scoped>
.ips-card {
  height: 100%;
  min-height: 100%;
  padding: 0;
  display: flex;
  flex-direction: column;
  background: transparent;
  color: var(--tm-tx);
}

.ips-card :deep(.n-card__content) {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 5px;
  padding: 0;
  min-height: 0;
  box-sizing: border-box;
}

.ips-toolbar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex-shrink: 0;
}

.ips-row-main {
  display: flex;
  align-items: center;
  gap: 5px;
}

.ips-range-input {
  flex: 1;
  min-width: 180px;
  font-family: Consolas, "Fira Code", monospace;
}

.ips-row-options {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.ips-preset-select {
  width: 155px;
  flex-shrink: 0;
}

.ips-ports-input {
  flex: 1;
  min-width: 150px;
  font-family: Consolas, "Fira Code", monospace;
}

.ips-timeout-wrap,
.ips-alive-wrap {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.ips-timeout-input {
  width: 78px;
}

.ips-opt-label {
  font-size: 11.5px;
  color: var(--tm-mut);
  white-space: nowrap;
}

.ips-filter-input {
  width: 190px;
  flex-shrink: 0;
}

.ips-status-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}

.ips-progress {
  flex: 1;
}

.ips-stats-text {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 11.5px;
  color: var(--tm-mut);
  white-space: nowrap;
}

.ips-ok {
  color: var(--tm-ok, #37d399);
}

.ips-table-wrap {
  flex: 1;
  min-height: 200px;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--tm-line);
  border-radius: 6px;
  overflow: auto;
}

.ips-table {
  width: 100%;
}

.ips-table :deep(.n-data-table-th) {
  padding: 4px 8px;
  font-size: 11.5px;
}

.ips-table :deep(.n-data-table-td) {
  padding: 3px 8px;
  font-size: 12px;
  line-height: 1.25;
}

.ips-empty-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}

.ips-mono {
  font-family: Consolas, "Fira Code", monospace;
}

.ips-status-tag {
  height: 18px;
  line-height: 18px;
  font-size: 10.5px;
  padding: 0 6px;
}

.ips-cell-copy {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.ips-copy-btn {
  width: 18px;
  height: 18px;
}

.ips-ip-text {
  font-weight: 600;
  font-size: 12px;
}

.ips-name-primary {
  display: block;
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ips-mac {
  font-size: 11.5px;
  cursor: pointer;
}

.ips-mac:hover {
  color: var(--tm-accent);
}

.ips-ports-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.ips-port-tag {
  height: 18px;
  line-height: 18px;
  font-size: 10.5px;
  padding: 0 5px;
  cursor: pointer;
  font-family: Consolas, "Fira Code", monospace;
}

.ips-muted {
  color: var(--tm-mut);
}
</style>
