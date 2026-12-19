import { apiClient } from "../../api/client";
import type { FamilyModule } from "../../api/models";

export async function refreshCalendarAccess(
  expectManageGrant: boolean,
  synchronizeLoss?: () => Promise<FamilyModule[]>,
): Promise<FamilyModule[]> {
  const { modules } = await apiClient.getMyModules();
  const grant = modules.find(({ key }) => key === "calendar");
  const lost = !grant || (expectManageGrant && grant.can_manage !== true);
  if (!lost) return modules;
  void synchronizeLoss?.().catch(() => undefined);
  return modules.filter(({ key }) => key !== "calendar");
}
