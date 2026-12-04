import assert from "node:assert/strict";
import { test } from "node:test";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { loadModule } from "./load-module.mjs";

test("chat keeps punctuation outside links and untrusted markup as text", () => {
  const { MessageText } = loadModule("src/components/message-text.tsx", { "react/jsx-runtime": jsx });
  const html = renderToStaticMarkup(jsx.jsx(MessageText, {
    text: "参考：https://example.test/a(b)。 (www.example.test). <b>javascript:noop</b>",
  }));
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]), [
    "https://example.test/a(b)", "https://www.example.test/",
  ]);
  assert.match(html, /<\/a>。/);
  assert.match(html, /<\/a>\)\./);
  assert.match(html, /&lt;b&gt;javascript:noop&lt;\/b&gt;/);
});

test("all five sounds use double master gain and both mute controls remain silent", () => {
  const masterGains = [];
  const destination = {};
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class AudioContext {
    state = "running";
    currentTime = 0;
    destination = destination;
    createGain() {
      return {
        gain: { ...param },
        connect(node) { if (node === destination) masterGains.push(this.gain.value); },
        disconnect() {},
      };
    }
    createOscillator() {
      return { frequency: param, connect() {}, start() {}, stop() {} };
    }
  }
  const { playSound } = loadModule("src/lib/notify.ts", { "./preferences": {} });
  const saved = globalThis.window;
  try {
    globalThis.window = { AudioContext, setTimeout(callback) { callback(); } };
    for (const preset of ["chime", "glass", "marimba", "drop", "triple"]) playSound(preset, 0.5);
    playSound("none", 1);
    playSound("chime", 0);
    assert.deepEqual(masterGains, [2, 2, 2, 2, 2]);
  } finally {
    if (saved === undefined) delete globalThis.window;
    else globalThis.window = saved;
  }
});
