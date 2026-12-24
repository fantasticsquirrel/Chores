import { FamilySupportApiEndpoints } from "./support";

export type DirectWakeStatus = {
  origin: string | null;
  registered: boolean;
};

export type DirectWakeModule = "calendar" | "chores";

export type DirectWakeRegistration = {
  endpoint: string;
  p256dh: string;
  auth: string;
  binding: string;
  modules: DirectWakeModule[] | readonly DirectWakeModule[];
};

export abstract class FamilyDirectWakeApiEndpoints extends FamilySupportApiEndpoints {
  async directWakeStatus(): Promise<DirectWakeStatus> {
    return this.get<DirectWakeStatus>("/push/direct/wake");
  }

  async registerDirectWake(
    payload: DirectWakeRegistration,
  ): Promise<DirectWakeStatus> {
    return this.put<DirectWakeStatus, DirectWakeRegistration>(
      "/push/direct/wake",
      payload,
    );
  }

  async deleteDirectWake(): Promise<void> {
    await this.delete("/push/direct/wake");
  }
}
