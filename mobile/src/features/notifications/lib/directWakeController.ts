import type { AuthSessionResponse } from "../../../api/models";

export type DirectWakeModule = "calendar" | "chores";

export type DirectWakeServerStatus = { origin: string | null; registered: boolean };
export type DirectWakeRegistration = {
  endpoint: string;
  p256dh: string;
  auth: string;
  binding: string;
  modules: readonly DirectWakeModule[];
};
export type DirectWakeNativeStatus = { supported: boolean; active: boolean; binding: string | null };

export interface DirectWakeApi {
  readonly authenticationGeneration: number;
  withAuthentication<T>(generation: number, operation: () => Promise<T>, current?: () => boolean): Promise<T>;
  subscribeAuthentication(listener: () => void): () => void;
  directWakeStatus(): Promise<DirectWakeServerStatus>;
  registerDirectWake(registration: DirectWakeRegistration): Promise<DirectWakeServerStatus>;
  deleteDirectWake(): Promise<void>;
}

export interface DirectWakeNative {
  status(): Promise<DirectWakeNativeStatus>;
  pendingRegistration(): Promise<DirectWakeRegistration | null>;
  enable(origin: string): Promise<DirectWakeRegistration>;
  confirm(endpoint: string, binding: string): Promise<void>;
  disable(): Promise<void>;
  addRegistrationListener(listener: (registration: DirectWakeRegistration) => void): () => void;
}

export type DirectWakeState = {
  visible: boolean;
  status: "checking" | "off" | "on" | "error";
  busy: boolean;
  message: string;
};

type Options = {
  api: DirectWakeApi;
  native: DirectWakeNative;
  session: AuthSessionResponse;
  enabled: boolean;
  onState: (state: DirectWakeState) => void;
};

const hiddenState: DirectWakeState = { visible: false, status: "off", busy: false, message: "Faster syncing is unavailable." };

export class DirectWakeController {
  private readonly api: DirectWakeApi;
  private readonly native: DirectWakeNative;
  private readonly session: AuthSessionResponse;
  private readonly enabled: boolean;
  private readonly onState: (state: DirectWakeState) => void;
  private readonly authenticationGeneration: number;
  private current = true;
  private registrationRevision = 0;
  private revoking = false;
  private origin: string | null = null;
  private removeAuthListener: (() => void) | null = null;
  private removeRegistrationListener: (() => void) | null = null;
  private publishing: { key: string; promise: Promise<void> } | null = null;
  private registrationKey: string | null = null;
  state: DirectWakeState = hiddenState;

  constructor(options: Options) {
    this.api = options.api;
    this.native = options.native;
    this.session = options.session;
    this.enabled = options.enabled;
    this.onState = options.onState;
    this.authenticationGeneration = options.api.authenticationGeneration;
  }

  async start(): Promise<void> {
    if (!this.enabled || !this.isCurrent()) return;
    this.setState({ visible: false, status: "checking", busy: false, message: "Checking faster syncing..." });
    const nativeStatus = await this.native.status().catch(() => null);
    if (!this.isCurrent()) return;
    if (nativeStatus?.supported !== true) {
      this.setState(hiddenState);
      return;
    }
    const server = await this.api.withAuthentication(this.authenticationGeneration, () => this.api.directWakeStatus(), () => this.isCurrent()).catch(() => null);
    if (!this.isCurrent()) return;
    if (server?.origin == null || !validHttpsOrigin(server.origin)) {
      this.setState(hiddenState);
      return;
    }
    this.origin = server.origin;
    this.removeAuthListener = this.api.subscribeAuthentication(() => this.invalidateForAuthentication());
    if (!this.isCurrent()) {
      this.dispose();
      return;
    }
    this.removeRegistrationListener = this.native.addRegistrationListener(registration => {
      this.publishInBackground(registration);
    });
    const active = nativeStatus.active && nativeStatus.binding !== null &&
      /^[0-9a-f]{64}$/.test(nativeStatus.binding) && server.registered;
    this.setState({ visible: true, status: active ? "on" : "off", busy: false, message: active
      ? "Faster syncing is on while online. Offline reminders use the last local sync."
      : "Faster syncing is off. Phone reminders still use periodic sync." });
    const pending = await this.native.pendingRegistration().catch(() => null);
    if (pending !== null && this.isCurrent()) {
      this.publishInBackground(pending);
    }
  }

  async enable(): Promise<void> {
    if (!this.isCurrent() || !this.enabled || this.origin === null || this.state.busy) return;
    this.revoking = false;
    const revision = this.registrationRevision;
    let registration: DirectWakeRegistration | null = null;
    this.setState({ ...this.state, busy: true, message: "Enabling faster syncing..." });
    try {
      registration = await this.native.enable(this.origin);
      if (!this.isCurrent() || (revision !== this.registrationRevision && registrationKey(registration) !== this.registrationKey)) return;
      await this.publish(registration);
    } catch {
      const key = registration === null ? null : registrationKey(registration);
      if (!this.isCurrent() || (key === null ? revision !== this.registrationRevision : key !== this.registrationKey)) return;
      this.revoking = true;
      this.registrationRevision += 1;
      await this.native.disable().catch(() => undefined);
      if (this.isCurrent()) this.setState({ visible: true, status: "error", busy: false, message: "Could not enable faster syncing." });
    }
  }

  async disable(): Promise<void> {
    if (!this.isCurrent() || this.state.busy) return;
    this.revoking = true;
    this.registrationKey = null;
    const revision = ++this.registrationRevision;
    this.setState({ ...this.state, busy: true, message: "Turning off faster syncing..." });
    try {
      await this.native.disable();
    } catch {
      if (this.isCurrent() && revision === this.registrationRevision) {
        this.revoking = false;
        this.setState({ visible: true, status: "error", busy: false, message: "Could not turn off faster syncing." });
      }
      return;
    }
    if (!this.isCurrent() || revision !== this.registrationRevision) return;
    this.setState({ visible: true, status: "off", busy: false, message: "Faster syncing is off on this device." });
    await this.api.withAuthentication(
      this.authenticationGeneration,
      () => this.api.deleteDirectWake(),
      () => this.isCurrent() && revision === this.registrationRevision,
    ).catch(() => undefined);
  }

  dispose(): void {
    this.current = false;
    this.revoking = true;
    this.registrationRevision += 1;
    this.removeAuthListener?.();
    this.removeRegistrationListener?.();
    this.removeAuthListener = null;
    this.removeRegistrationListener = null;
  }

  private publish(registration: DirectWakeRegistration): Promise<void> {
    if (!this.isCurrent() || this.revoking) return Promise.reject(new Error("Wake registration is no longer current."));
    const key = registrationKey(registration);
    if (this.publishing?.key === key) return this.publishing.promise;
    this.registrationKey = key;
    const revision = ++this.registrationRevision;
    let promise: Promise<void>;
    promise = this.publishOnce(registration, revision).finally(() => {
      if (this.publishing?.promise === promise) this.publishing = null;
    });
    this.publishing = { key, promise };
    return promise;
  }

  private publishInBackground(registration: DirectWakeRegistration): void {
    const key = registrationKey(registration);
    void this.publish(registration).catch(() => {
      if (this.isCurrent() && !this.revoking && this.registrationKey === key) {
        this.setState({ visible: true, status: "error", busy: false, message: "Could not update faster syncing." });
      }
    });
  }

  private async publishOnce(registration: DirectWakeRegistration, revision: number): Promise<void> {
    if (!this.isRegistrationCurrent(revision) || this.origin === null || !registrationMatches(registration, this.origin)) throw new Error("Invalid wake registration.");
    const result = await this.api.withAuthentication(
      this.authenticationGeneration,
      () => this.api.registerDirectWake(registration),
      () => this.isRegistrationCurrent(revision),
    );
    if (!this.isRegistrationCurrent(revision) || result.origin !== this.origin || !result.registered) throw new Error("Wake registration was not accepted.");
    await this.native.confirm(registration.endpoint, registration.binding);
    if (this.isRegistrationCurrent(revision)) this.setState({ visible: true, status: "on", busy: false, message: "Faster syncing is on while online. Offline reminders use the last local sync." });
  }

  private invalidateForAuthentication(): void {
    if (!this.current) return;
    this.current = false;
    this.revoking = true;
    this.registrationRevision += 1;
    this.removeAuthListener?.();
    this.removeRegistrationListener?.();
    this.setState(hiddenState);
    void this.native.disable().catch(() => undefined);
  }

  private isCurrent(): boolean {
    return this.current && this.api.authenticationGeneration === this.authenticationGeneration && this.session.user.id > 0;
  }

  private isRegistrationCurrent(revision: number): boolean {
    return this.isCurrent() && !this.revoking && revision === this.registrationRevision;
  }

  private setState(state: DirectWakeState): void {
    this.state = state;
    this.onState(state);
  }
}

function validHttpsOrigin(value: string): boolean {
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([1-9][0-9]{0,4}))?$/.exec(value);
  if (match === null || match[1].endsWith(".") || match[1] === "ntfy.sh") return false;
  if (match[2] === undefined) return true;
  const port = Number(match[2]);
  return port <= 65_535 && port !== 443 && String(port) === match[2];
}

function registrationMatches(registration: DirectWakeRegistration, origin: string): boolean {
  return validHttpsOrigin(origin) && new RegExp(`^${escapeRegExp(origin)}\\/up[A-Za-z0-9]{12}\\?up=1$`).test(registration.endpoint) &&
    /^[0-9a-f]{64}$/.test(registration.binding) && registration.p256dh.length > 0 && registration.auth.length > 0 &&
    registration.modules.length > 0 && registration.modules.every(module => module === "calendar" || module === "chores");
}

function registrationKey(registration: DirectWakeRegistration): string {
  return `${registration.binding}:${registration.endpoint}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
