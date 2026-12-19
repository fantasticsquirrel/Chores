import { useCallback, type MutableRefObject } from "react";

export function useDisplayRequestGuards(
  mounted: MutableRefObject<boolean>,
  currentGeneration: MutableRefObject<number>,
  currentDisplayId: MutableRefObject<string | null>,
  pairingRequest: MutableRefObject<AbortController | null>,
) {
  const isFeedCurrent = useCallback(
    (generation: number, id: string, controller: AbortController) =>
      mounted.current &&
      currentGeneration.current === generation &&
      currentDisplayId.current === id &&
      !controller.signal.aborted &&
      document.visibilityState === "visible",
    [currentDisplayId, currentGeneration, mounted],
  );
  const isPairingCurrent = useCallback(
    (generation: number, controller: AbortController) =>
      mounted.current &&
      currentGeneration.current === generation &&
      pairingRequest.current === controller &&
      !controller.signal.aborted,
    [currentGeneration, mounted, pairingRequest],
  );
  return { isFeedCurrent, isPairingCurrent };
}
