import type { BinaryDownload } from "@family-manager/family-api/client-core";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

import {
  arrayBufferBase64,
  removeCalendarCacheFile,
} from "./calendarNativeFiles";

export async function shareCalendarDownload(
  download: BinaryDownload,
  fallbackName: string,
  isCurrent: () => boolean,
): Promise<void> {
  if (!isCurrent()) return;
  if (!(await Sharing.isAvailableAsync()))
    throw new Error("Sharing is unavailable on this device.");
  const name = (download.filename ?? fallbackName).replace(
    /[^A-Za-z0-9._-]/g,
    "-",
  );
  if (!FileSystem.cacheDirectory)
    throw new Error("Temporary file storage is unavailable.");
  const uri = `${FileSystem.cacheDirectory}${name}`;
  try {
    if (!isCurrent()) return;
    await FileSystem.writeAsStringAsync(
      uri,
      arrayBufferBase64(download.bytes),
      {
        encoding: FileSystem.EncodingType.Base64,
      },
    );
    if (!isCurrent()) return;
    await Sharing.shareAsync(uri, {
      mimeType: "text/calendar",
      dialogTitle: "Export calendar",
    });
  } finally {
    await removeCalendarCacheFile(uri);
  }
}
