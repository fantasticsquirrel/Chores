import * as FileSystem from "expo-file-system/legacy";
import { Alert } from "react-native";

export function arrayBufferBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  if (typeof btoa === "function") return btoa(binary);
  throw new Error("This device cannot encode the calendar export.");
}

export async function removeCalendarCacheFile(uri: string): Promise<void> {
  if (FileSystem.cacheDirectory && uri.startsWith(FileSystem.cacheDirectory))
    await FileSystem.deleteAsync(uri, { idempotent: true }).catch(
      () => undefined,
    );
}

export function appendNativeCalendarFile(
  body: FormData,
  file: { uri: string; name: string; type: string },
): void {
  // React Native accepts its documented URI file part although DOM's FormData type omits it.
  Reflect.apply(body.append, body, ["file", file]);
}

export function confirmCalendarExport(): Promise<boolean> {
  return new Promise((resolve) =>
    Alert.alert(
      "Export calendar?",
      "This uses the visible range and exact current filters. A shared file cannot be revoked.",
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Export", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
}
