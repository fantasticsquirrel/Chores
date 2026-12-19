import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import esbuild from "esbuild";

export type NativeCalendarClientModule =
  typeof import("../../mobile/src/api/client");

type LoadNativeCalendarClientOptions = {
  smokeDirectory: string;
  runNonce: string;
};

function privateSmokeDirectory(directory: string): string {
  if (!path.isAbsolute(directory)) {
    throw new Error(
      "Native client loading requires the wrapper-owned smoke directory.",
    );
  }
  const resolved = realpathSync(directory);
  if (
    !existsSync(path.join(resolved, ".family-manager-smoke")) ||
    (statSync(resolved).mode & 0o077) !== 0
  ) {
    throw new Error(
      "Native client loading requires a private wrapper-owned smoke directory.",
    );
  }
  return resolved;
}

/**
 * Playwright runs the frontend suite as ESM while the Expo package is CommonJS.
 * Bundle the checked native source into the disposable smoke directory so the
 * suite executes that implementation without copying or mocking its behavior.
 */
export async function loadNativeCalendarClient(
  options: LoadNativeCalendarClientOptions,
): Promise<NativeCalendarClientModule> {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(options.runNonce)) {
    throw new Error("Native client loading requires the wrapper-issued nonce.");
  }
  const smokeDirectory = privateSmokeDirectory(options.smokeDirectory);
  const source = realpathSync(
    path.resolve(import.meta.dirname, "../../mobile/src/api/client.ts"),
  );
  const output = path.join(smokeDirectory, "calendar-native-client.mjs");
  await esbuild.build({
    entryPoints: [source],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    external: ["expo-secure-store"],
    legalComments: "none",
    logLevel: "silent",
    sourcemap: false,
  });
  const loaded: unknown = await import(pathToFileURL(output).href);
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    typeof (loaded as Record<string, unknown>).ApiClient !== "function" ||
    typeof (loaded as Record<string, unknown>).ApiClientError !== "function"
  ) {
    throw new Error(
      "The checked native client did not expose its API classes.",
    );
  }
  return loaded as NativeCalendarClientModule;
}
