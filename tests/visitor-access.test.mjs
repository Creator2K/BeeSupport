import assert from "node:assert/strict";
import { test } from "node:test";
import { loadModule } from "./load-module.mjs";

const { visitorAccessDenied } = loadModule("src/server/visitor-access.ts");
const { createClientIpResolver } = loadModule("src/server/client-ip.ts");
const resolve = createClientIpResolver("10.12.0.2/32");
const browser = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile";

test("visitor filtering respects the verified proxy chain and both address families", () => {
  const saved = process.env.WIDGET_BLOCK_PRIVATE_IP;
  try {
    process.env.WIDGET_BLOCK_PRIVATE_IP = "true";
    for (const ip of ["::1", "::ffff:192.168.3.4", "172.16.1.2", "10.2.3.4", "fc00::1", "fe80::1"])
      assert.equal(visitorAccessDenied(ip, browser), true, ip);
    assert.equal(visitorAccessDenied(resolve("10.12.0.2", "203.0.113.8"), browser), false);
    assert.equal(visitorAccessDenied(resolve("10.12.0.3", "203.0.113.8"), browser), true);
    process.env.WIDGET_BLOCK_PRIVATE_IP = "false";
    assert.equal(visitorAccessDenied("::1", browser), false);
  } finally {
    if (saved === undefined) delete process.env.WIDGET_BLOCK_PRIVATE_IP;
    else process.env.WIDGET_BLOCK_PRIVATE_IP = saved;
  }
});

test("abnormal UA rules accept browsers and reject empty, oversized and scanner identifiers", () => {
  for (const ua of [null, " ", "x".repeat(2049), "Nikto/2.5"])
    assert.equal(visitorAccessDenied("203.0.113.2", ua), true);
  assert.equal(visitorAccessDenied("203.0.113.2", browser), false);
});
