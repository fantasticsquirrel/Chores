import { useEffect, useRef, useState } from "react";

import { apiClient } from "../../../api/client";
import type { AuthSessionResponse, FamilyModule } from "../../../api/models";
import type { AppTab } from "../../../navigation/types";
import { DirectAlertController } from "./directAlertController";
import { loadNativePushRuntime } from "./nativePushRuntime.android";
import type { NativePushBinding } from "./useNativePush";
import { revokeDirectWake } from "./directWakeCleanup";
import { loadUnifiedWakeRuntime } from "./unifiedWakeRuntime";

const initial: NativePushBinding["state"] = { status: "loading", busy: false, hasRegistration: false, message: "Checking phone reminders..." };

export function useNativePush(session: AuthSessionResponse | null, modules: FamilyModule[], onNavigate: (tab: AppTab) => void, bootstrapping = false): NativePushBinding {
  const latest = useRef({session, modules, onNavigate, bootstrapping});
  latest.current = {session, modules, onNavigate, bootstrapping};
  const controller = useRef<DirectAlertController | null>(null);
  const [snapshot, setSnapshot] = useState<{actor: AuthSessionResponse; state: NativePushBinding["state"]} | null>(null);

  useEffect(() => {
    let mounted = true;
    if (!session || bootstrapping) return () => { mounted = false; };
    const current = () => mounted && latest.current.session === session && !latest.current.bootstrapping;
    void loadNativePushRuntime().then((runtime) => {
      if (!current()) return;
      if (runtime === null) {
        setSnapshot({actor: session, state: {status: "unavailable", busy: false, hasRegistration: false, message: "Phone reminders are unavailable in this Android build."}});
        return;
      }
      const owner = new DirectAlertController({
        api: apiClient,
        session,
        modules: () => latest.current.modules,
        runtime,
        onState: (state) => { if (current()) setSnapshot({actor: session, state}); },
        onNavigate: (tab) => { if (current()) latest.current.onNavigate(tab); },
      });
      controller.current = owner;
      void owner.start();
    }).catch(() => {
      if (current()) setSnapshot({actor: session, state: {status: "error", busy: false, hasRegistration: false, message: "Could not check phone reminders. Try again."}});
    });
    return () => {
      mounted = false;
      const owner = controller.current;
      owner?.dispose();
      if (controller.current === owner) controller.current = null;
    };
  }, [bootstrapping, session]);

  useEffect(() => {
    let current = true;
    if (session === null && !bootstrapping) {
      void loadUnifiedWakeRuntime()?.disable().catch(() => undefined);
      void loadNativePushRuntime().then((runtime) => {
        if (current && latest.current.session === null) return runtime?.disable();
      }).catch(() => undefined);
    }
    return () => { current = false; };
  }, [bootstrapping, session]);

  useEffect(() => {
    if (!bootstrapping && latest.current.session === session) controller.current?.refresh();
  }, [bootstrapping, modules, session]);
  return {
    state: snapshot?.actor === session ? snapshot.state : initial,
    enable: (moduleKey) => { void controller.current?.enable(moduleKey); },
    disable: () => {
      // The optional wake relay must never delay core reminder cleanup.
      void revokeDirectWake(apiClient, loadUnifiedWakeRuntime());
      void controller.current?.disable();
    },
    refresh: () => { controller.current?.refresh(); },
  };
}
