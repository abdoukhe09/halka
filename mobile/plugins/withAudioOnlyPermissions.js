const { withInfoPlist } = require("expo/config-plugins");

module.exports = function withAudioOnlyPermissions(config) {
  return withInfoPlist(config, (mod) => {
    delete mod.modResults.NSCameraUsageDescription;
    return mod;
  });
};
