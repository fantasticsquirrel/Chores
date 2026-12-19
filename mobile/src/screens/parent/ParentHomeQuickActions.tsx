import { View } from "react-native";

import type { FamilyModule } from "../../api/models";
import { ActionButton } from "../../components/ActionButton";
import { SectionCard } from "../../components/SectionCard";
import { hasMobileDashboardCard } from "../../modules/registry";
import type { AppTab } from "../../navigation/types";
import { formStyles } from "../../styles/forms";

export function ParentHomeQuickActions({
  choresEnabled,
  choresReadOnly,
  familyTreeCount,
  modules,
  onNavigate,
}: {
  choresEnabled: boolean;
  choresReadOnly: boolean;
  familyTreeCount: number | null;
  modules: FamilyModule[];
  onNavigate: (tab: AppTab) => void;
}) {
  const enabled = (key: string) => modules.some((module) => module.key === key);
  const action = (label: string, tab: AppTab) => (
    <ActionButton
      label={label}
      variant="secondary"
      onPress={() => onNavigate(tab)}
    />
  );
  return (
    <SectionCard title="Quick Actions">
      <View style={formStyles.inlineButtons}>
        {enabled("calendar") ? action("Open Calendar", "calendar") : null}
        {choresEnabled ? (
          <>
            {action(
              choresReadOnly ? "View Children" : "Manage Children",
              "children",
            )}
            {action("Open Review", "review")}
            {action("Money & History", "money")}
          </>
        ) : null}
        {enabled("homeschool") ? action("Open Homeschool", "homeschool") : null}
        {familyTreeCount !== null &&
        enabled("family-tree") &&
        hasMobileDashboardCard("family-tree")
          ? action(
              familyTreeCount === 0
                ? "Start your family tree"
                : "Open family tree",
              "family-tree",
            )
          : null}
        {enabled("recipes") ? action("Open Cookbook", "recipes") : null}
      </View>
    </SectionCard>
  );
}
