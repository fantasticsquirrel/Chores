import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("Expo audio is playback-only without background privileges", async () => {
  const app = JSON.parse(
    await readFile(new URL("mobile/app.json", root), "utf8"),
  );
  const plugin = app.expo.plugins.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-audio",
  );
  assert.deepEqual(plugin, [
    "expo-audio",
    {
      microphonePermission: false,
      recordAudioAndroid: false,
      enableBackgroundRecording: false,
      enableBackgroundPlayback: false,
    },
  ]);
});

test("the bundled chime is a short mono PCM wave", async () => {
  const wave = await readFile(
    new URL("mobile/assets/calendar-display-chime.wav", root),
  );
  assert.equal(wave.toString("ascii", 0, 4), "RIFF");
  assert.equal(wave.toString("ascii", 8, 12), "WAVE");
  const formatOffset = wave.indexOf(Buffer.from("fmt "));
  const dataOffset = wave.indexOf(Buffer.from("data"));
  assert.ok(formatOffset >= 0 && dataOffset >= 0);
  assert.equal(wave.readUInt16LE(formatOffset + 8), 1, "PCM format");
  assert.equal(wave.readUInt16LE(formatOffset + 10), 1, "mono channel");
  assert.equal(wave.readUInt32LE(formatOffset + 12), 16_000, "sample rate");
  const byteRate = wave.readUInt32LE(formatOffset + 16);
  const dataBytes = wave.readUInt32LE(dataOffset + 4);
  assert.ok(dataBytes / byteRate <= 0.35, "chime remains brief");
});
