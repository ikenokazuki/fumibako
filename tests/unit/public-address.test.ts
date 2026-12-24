import { expect, test } from "bun:test";
import { assertPublicHost, isPublicAddress } from "../../src/net/public-address.ts";

test("only public unicast addresses pass", () => {
  for (const ip of ["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2a00:1450:4001::1"]) expect([ip, isPublicAddress(ip)]).toEqual([ip, true]);
  for (const ip of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2001:db8::1", "2002:7f00:1::", "not-an-ip", ""]) expect([ip, isPublicAddress(ip)]).toEqual([ip, false]);
});
test("one internal answer among public ones refuses the name", async () => {
  await assertPublicHost("ok.example", async () => ["8.8.8.8", "2606:4700:4700::1111"]);
  await expect(assertPublicHost("mixed.example", async () => ["8.8.8.8", "10.0.0.1"])).rejects.toThrow("HOST_NOT_PUBLIC");
  await expect(assertPublicHost("none.example", async () => { throw new Error("NXDOMAIN"); })).rejects.toThrow("HOST_NOT_FOUND");
  await expect(assertPublicHost("127.0.0.1", async () => ["8.8.8.8"])).rejects.toThrow("HOST_NOT_PUBLIC");
});
