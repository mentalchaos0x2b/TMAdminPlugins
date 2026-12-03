import { describe, expect, it } from "vitest";
import {
  chunkArray,
  exportHostsToCsv,
  getDisplayHostName,
  intToIpv4,
  parseIpRange,
  parseIpv4ToInt,
  parsePortsInput,
  type ScannedHost,
} from "./ipRange";

describe("ipRange", () => {
  it("converts IPv4 to int and back", () => {
    const val = parseIpv4ToInt("192.168.1.42");
    expect(val).not.toBeNull();
    expect(intToIpv4(val!)).toBe("192.168.1.42");
    expect(parseIpv4ToInt("256.1.1.1")).toBeNull();
    expect(parseIpv4ToInt("not-an-ip")).toBeNull();
  });

  it("parses CIDR /24 excluding network and broadcast addresses", () => {
    const res = parseIpRange("192.168.10.0/24");
    expect(res.error).toBeUndefined();
    expect(res.ips.length).toBe(254);
    expect(res.ips[0]).toBe("192.168.10.1");
    expect(res.ips[253]).toBe("192.168.10.254");
  });

  it("parses short and full IP ranges and deduplicates lists", () => {
    const res = parseIpRange("10.0.0.1-3, 10.0.0.2-10.0.0.4, 10.0.0.10");
    expect(res.error).toBeUndefined();
    expect(res.ips).toEqual([
      "10.0.0.1",
      "10.0.0.2",
      "10.0.0.3",
      "10.0.0.4",
      "10.0.0.10",
    ]);
  });

  it("rejects inverted or oversized ranges", () => {
    expect(parseIpRange("192.168.1.20-10").error).toBeDefined();
    expect(parseIpRange("10.0.0.0/16").error).toBeDefined();
    expect(parseIpRange("").error).toBeDefined();
  });

  it("parses ports with ranges and deduplicates", () => {
    expect(parsePortsInput("443, 80, 8000-8002, 80")).toEqual([80, 443, 8000, 8001, 8002]);
    expect(parsePortsInput("")).toEqual([]);
  });

  it("chunks array evenly", () => {
    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("exports hosts to semicolon CSV", () => {
    const hosts: ScannedHost[] = [
      {
        ip: "192.168.1.10",
        alive: true,
        rttMs: 2,
        hostname: "pc01.corp.local",
        netbiosName: "PC01",
        mac: "AA:BB:CC:DD:EE:FF",
        openPorts: [
          { port: 135, service: "RPC" },
          { port: 445, service: "SMB" },
        ],
      },
    ];
    expect(getDisplayHostName(hosts[0]!)).toBe("PC01");
    const csv = exportHostsToCsv(hosts);
    expect(csv).toContain('192.168.1.10;В сети;2;PC01;pc01.corp.local;PC01;AA:BB:CC:DD:EE:FF;"135 (RPC), 445 (SMB)"');
  });
});
