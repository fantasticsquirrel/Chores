import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import type { AuthSessionResponse } from "../../../api/models";
import { ActionButton } from "../../../components/ActionButton";
import { formStyles } from "../../../styles/forms";
import {
  DirectWakeController,
  type DirectWakeApi,
  type DirectWakeState,
} from "../lib/directWakeController";
import { loadUnifiedWakeRuntime } from "../lib/unifiedWakeRuntime";

const hidden: DirectWakeState = {
  visible: false,
  status: "off",
  busy: false,
  message: "Faster syncing is unavailable.",
};

export function DirectWakeControl({
  api,
  enabled,
  session,
}: {
  api: DirectWakeApi;
  enabled: boolean;
  session: AuthSessionResponse;
}) {
  const [state, setState] = useState<DirectWakeState>(hidden);
  const [controller, setController] = useState<DirectWakeController | null>(null);

  useEffect(() => {
    if (!enabled) {
      setState(hidden);
      setController(null);
      return;
    }
    const native = loadUnifiedWakeRuntime();
    if (native === null) return;
    const owner = new DirectWakeController({ api, native, session, enabled, onState: setState });
    setController(owner);
    void owner.start();
    return () => owner.dispose();
  }, [api, enabled, session]);

  if (!enabled || !state.visible || controller === null) return null;

  return (
    <View>
      <Text style={formStyles.rowMeta}>{state.message}</Text>
      <View style={formStyles.inlineButtons}>
        {state.status === "on" ? (
          <ActionButton
            label="Disable faster syncing"
            variant="secondary"
            disabled={state.busy}
            onPress={() => { void controller.disable(); }}
          />
        ) : (
          <ActionButton
            label={state.busy ? "Enabling faster syncing..." : "Enable faster syncing"}
            variant="secondary"
            disabled={state.busy}
            onPress={() => { void controller.enable(); }}
          />
        )}
      </View>
    </View>
  );
}
