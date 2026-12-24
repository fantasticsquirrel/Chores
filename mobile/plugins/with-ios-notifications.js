const path = require("node:path");

const packageRoot = path.dirname(require.resolve("expo-notifications/package.json"));
const { withNotificationsIOS } = require(path.join(
  packageRoot,
  "plugin/build/withNotificationsIOS",
));

// Keep the established APNs entitlement/plugin behavior without applying the
// expo-notifications Android config plugin.
module.exports = function withIosNotifications(config, props = {}) {
  return withNotificationsIOS(config, props);
};
