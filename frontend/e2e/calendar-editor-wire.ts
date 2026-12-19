import { existsSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import esbuild from "esbuild";

export type NativeCalendarEditorWireModule = {
  draftFromEvent: typeof import("../../mobile/src/features/calendar/editor/editorState").draftFromEvent;
  stableDraftKey: typeof import("../../mobile/src/features/calendar/editor/editorState").stableDraftKey;
  validateDraft: typeof import("../../mobile/src/features/calendar/editor/editorState").validateDraft;
  requestCreateInput: typeof import("../../mobile/src/features/calendar/editor/editorSupport").requestCreateInput;
};

type LoadNativeCalendarEditorWireOptions = {
  smokeDirectory: string;
  runNonce: string;
};

function privateSmokeDirectory(directory: string): string {
  if (!path.isAbsolute(directory)) {
    throw new Error(
      "Native editor wiring requires the wrapper-owned smoke directory.",
    );
  }
  const resolved = realpathSync(directory);
  if (
    !existsSync(path.join(resolved, ".family-manager-smoke")) ||
    (statSync(resolved).mode & 0o077) !== 0
  ) {
    throw new Error(
      "Native editor wiring requires a private wrapper-owned smoke directory.",
    );
  }
  return resolved;
}

/** Bundles the checked mobile editor helpers into the disposable smoke area. */
export async function loadNativeCalendarEditorWire(
  options: LoadNativeCalendarEditorWireOptions,
): Promise<NativeCalendarEditorWireModule> {
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(options.runNonce)) {
    throw new Error("Native editor wiring requires the wrapper-issued nonce.");
  }
  const smokeDirectory = privateSmokeDirectory(options.smokeDirectory);
  const output = path.join(smokeDirectory, "calendar-editor-wire.mjs");
  await esbuild.build({
    stdin: {
      contents: [
        'export { draftFromEvent, stableDraftKey, validateDraft } from "../../mobile/src/features/calendar/editor/editorState";',
        'export { requestCreateInput } from "../../mobile/src/features/calendar/editor/editorSupport";',
      ].join("\n"),
      loader: "ts",
      resolveDir: import.meta.dirname,
      sourcefile: "calendar-editor-wire-entry.ts",
    },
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
    typeof (loaded as Record<string, unknown>).draftFromEvent !== "function" ||
    typeof (loaded as Record<string, unknown>).stableDraftKey !== "function" ||
    typeof (loaded as Record<string, unknown>).validateDraft !== "function" ||
    typeof (loaded as Record<string, unknown>).requestCreateInput !== "function"
  ) {
    throw new Error(
      "The checked native editor did not expose its payload helpers.",
    );
  }
  return loaded as NativeCalendarEditorWireModule;
}
