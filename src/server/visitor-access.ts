import { BlockList, isIP } from "node:net";

const privateNetworks = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16],
] as const) privateNetworks.addSubnet(address, prefix, "ipv4");
privateNetworks.addAddress("::", "ipv6");
privateNetworks.addAddress("::1", "ipv6");
privateNetworks.addSubnet("fc00::", 7, "ipv6");
privateNetworks.addSubnet("fe80::", 10, "ipv6");

const scanner = /\b(?:sqlmap|nikto|nuclei|masscan|zgrab2?|acunetix|nessus|wpscan|nmap scripting engine|burpsuite)\b/i;

export function visitorAccessDenied(ip: string, ua: string | undefined | null): boolean {
  if (process.env.WIDGET_BLOCK_ABNORMAL_UA !== "false" &&
      (!ua?.trim() || ua.length > 2048 || scanner.test(ua))) return true;
  if (process.env.WIDGET_BLOCK_PRIVATE_IP !== "true") return false;
  const family = isIP(ip);
  return !family || privateNetworks.check(ip, family === 4 ? "ipv4" : "ipv6");
}
