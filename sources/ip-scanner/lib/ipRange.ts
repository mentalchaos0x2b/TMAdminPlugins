export interface ScannedPort {
  port: number;
  service: string;
}

export interface ScannedHost {
  ip: string;
  alive: boolean;
  rttMs: number | null;
  hostname: string | null;
  netbiosName: string | null;
  mac: string | null;
  openPorts: ScannedPort[];
}

export interface ParsedIpRangeResult {
  ips: string[];
  error?: string;
}

export interface PortPreset {
  id: string;
  label: string;
  ports: string;
}

export const PORT_PRESETS: readonly PortPreset[] = [
  {
    id: "basic",
    label: "Базовые (12)",
    ports: "21,22,23,80,135,139,443,445,3389,5900,8080,9100",
  },
  {
    id: "windows",
    label: "Windows / AD",
    ports: "53,88,135,139,389,445,636,3389,5900,5985",
  },
  {
    id: "web",
    label: "Веб и БД",
    ports: "80,443,3306,5432,8000,8080,8443",
  },
  {
    id: "none",
    label: "Только Ping / ARP",
    ports: "",
  },
];

export const DEFAULT_IP_RANGE = "192.168.1.1-254";
export const MAX_SCAN_HOSTS = 4096;

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function parseIpv4ToInt(ip: string): number | null {
  const match = IPV4_REGEX.exec(ip.trim());
  if (!match) return null;
  const o1 = Number(match[1]);
  const o2 = Number(match[2]);
  const o3 = Number(match[3]);
  const o4 = Number(match[4]);
  if (o1 > 255 || o2 > 255 || o3 > 255 || o4 > 255) return null;
  return (((o1 << 24) | (o2 << 16) | (o3 << 8) | o4) >>> 0);
}

export function intToIpv4(num: number): string {
  const n = num >>> 0;
  return [
    (n >>> 24) & 0xff,
    (n >>> 16) & 0xff,
    (n >>> 8) & 0xff,
    n & 0xff,
  ].join(".");
}

function expandSegment(segment: string, maxRemaining: number): { ips: string[]; error?: string } {
  const clean = segment.trim();
  if (!clean) return { ips: [] };

  // 1. CIDR: 192.168.1.0/24
  if (clean.includes("/")) {
    const parts = clean.split("/");
    if (parts.length !== 2) {
      return { ips: [], error: `Некорректный CIDR: "${clean}"` };
    }
    const baseIp = parseIpv4ToInt(parts[0] ?? "");
    const prefix = Number(parts[1]?.trim());
    if (baseIp === null || !Number.isInteger(prefix) || prefix < 16 || prefix > 32) {
      return { ips: [], error: `Некорректная маска CIDR (допустимо /16–/32): "${clean}"` };
    }
    const hostBits = 32 - prefix;
    const totalCount = 2 ** hostBits;
    const mask = prefix === 0 ? 0 : ((0xffffffff << hostBits) >>> 0);
    const network = (baseIp & mask) >>> 0;

    const start = prefix <= 30 ? network + 1 : network;
    const end = prefix <= 30 ? network + totalCount - 2 : network + totalCount - 1;
    const count = end - start + 1;
    if (count > maxRemaining) {
      return {
        ips: [],
        error: `Слишком большой диапазон (${count} адресов, максимум ${maxRemaining})`,
      };
    }

    const ips: string[] = [];
    for (let cur = start; cur <= end; cur++) {
      ips.push(intToIpv4(cur));
    }
    return { ips };
  }

  // 2. Range: 192.168.1.1-192.168.1.254 or 192.168.1.1-50
  if (clean.includes("-")) {
    const dashIdx = clean.indexOf("-");
    const leftRaw = clean.slice(0, dashIdx).trim();
    const rightRaw = clean.slice(dashIdx + 1).trim();
    const startInt = parseIpv4ToInt(leftRaw);
    if (startInt === null) {
      return { ips: [], error: `Некорректный начальный IP: "${clean}"` };
    }

    let endInt: number | null = null;
    if (/^\d{1,3}$/.test(rightRaw)) {
      const endOctet = Number(rightRaw);
      if (endOctet <= 255) {
        endInt = ((startInt & 0xffffff00) | endOctet) >>> 0;
      }
    } else {
      endInt = parseIpv4ToInt(rightRaw);
    }

    if (endInt === null) {
      return { ips: [], error: `Некорректный конечный IP: "${clean}"` };
    }
    if (endInt < startInt) {
      return { ips: [], error: `Конец диапазона меньше начала: "${clean}"` };
    }
    const count = endInt - startInt + 1;
    if (count > maxRemaining) {
      return {
        ips: [],
        error: `Слишком большой диапазон (${count} адресов, максимум ${maxRemaining})`,
      };
    }

    const ips: string[] = [];
    for (let cur = startInt; cur <= endInt; cur++) {
      ips.push(intToIpv4(cur));
    }
    return { ips };
  }

  // 3. Single IP
  const single = parseIpv4ToInt(clean);
  if (single === null) {
    return { ips: [], error: `Некорректный IP-адрес: "${clean}"` };
  }
  return { ips: [intToIpv4(single)] };
}

export function parseIpRange(input: string, maxHosts: number = MAX_SCAN_HOSTS): ParsedIpRangeResult {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ips: [], error: "Введите IP-адрес, диапазон или CIDR" };
  }

  const segments = trimmed
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return { ips: [], error: "Введите IP-адрес, диапазон или CIDR" };
  }

  const seen = new Set<string>();
  const ips: string[] = [];

  for (const seg of segments) {
    const remaining = maxHosts - ips.length;
    if (remaining <= 0) {
      return { ips: [], error: `Превышен лимит в ${maxHosts} адресов` };
    }
    const res = expandSegment(seg, remaining);
    if (res.error) {
      return { ips: [], error: res.error };
    }
    for (const ip of res.ips) {
      if (!seen.has(ip)) {
        seen.add(ip);
        ips.push(ip);
      }
    }
  }

  return { ips };
}

export function parsePortsInput(input: string): number[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  const ports = new Set<number>();
  for (const part of trimmed.split(/[\s,;]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    if (clean.includes("-")) {
      const [aRaw, bRaw] = clean.split("-");
      const a = Number(aRaw);
      const b = Number(bRaw);
      if (Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b <= 65535 && a <= b) {
        for (let p = a; p <= b && ports.size < 256; p++) {
          ports.add(p);
        }
      }
    } else {
      const p = Number(clean);
      if (Number.isInteger(p) && p >= 1 && p <= 65535 && ports.size < 256) {
        ports.add(p);
      }
    }
  }
  return Array.from(ports).sort((a, b) => a - b);
}

export function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function getDisplayHostName(host: ScannedHost): string {
  return host.netbiosName || host.hostname || "—";
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r;]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function exportHostsToCsv(hosts: readonly ScannedHost[]): string {
  const header = ["IP", "Статус", "RTT (мс)", "Имя", "DNS", "NetBIOS", "MAC", "Открытые порты"];
  const lines = [header.map(escapeCsvCell).join(";")];

  for (const h of hosts) {
    const portsStr = h.openPorts.map((p) => `${p.port} (${p.service})`).join(", ");
    lines.push(
      [
        h.ip,
        h.alive ? "В сети" : "Не отвечает",
        h.rttMs !== null ? String(h.rttMs) : "",
        getDisplayHostName(h),
        h.hostname ?? "",
        h.netbiosName ?? "",
        h.mac ?? "",
        portsStr,
      ]
        .map(escapeCsvCell)
        .join(";"),
    );
  }

  return lines.join("\r\n");
}
