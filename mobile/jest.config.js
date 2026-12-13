// Jest 29's missing-module hints and coverage reporter access default.sync.
// Glob 14 exports sync by name. Keep this adapter in the test process only.
const glob = require("glob");
if (glob.__esModule && !glob.default) {
  Object.defineProperty(glob, "default", { value: { sync: glob.sync } });
}

module.exports = {
  preset: "jest-expo",
  setupFiles: ["<rootDir>/jest.setup.js"],
  testMatch: ["<rootDir>/src/**/*.test.tsx"],
  testTimeout: 15000,
};
