import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { AppError } from "../errors.ts";

export type Lookup = (host: string) => Promise<string[]>;
export const systemLookup: Lookup = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

const blocked = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(net, bits, "ipv4");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) blocked.addSubnet(net, bits, "ipv6");

export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return !blocked.check(ip, "ipv4");
  // Only global unicast; this leaves out ::1, fc00::/7, fe80::/10 and IPv4-mapped forms.
  return isIP(ip) === 6 && publicV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

/**
 * For addresses an organization chose on a shared server.
 * shortcut: the caller connects by name afterwards, so DNS could change in between. TLS with a valid certificate for
 * that name and fixed ports leave nothing useful to reach; pin the address if a client library ever allows it.
 */
export async function assertPublicHost(host: string, lookupAll: Lookup): Promise<void> {
  const addresses = isIP(host) ? [host] : await lookupAll(host).catch(() => []);
  if (addresses.length === 0) throw new AppError(400, "HOST_NOT_FOUND");
  if (!addresses.every(isPublicAddress)) throw new AppError(400, "HOST_NOT_PUBLIC");
}
