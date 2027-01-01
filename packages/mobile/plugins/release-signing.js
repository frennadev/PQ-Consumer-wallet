// Signs release builds with the Aetherbase upload key when this machine has it.
//
// The key never lives in the repo. Put these four lines in ~/.gradle/gradle.properties:
//   AETHERBASE_UPLOAD_STORE_FILE=/absolute/path/to/aetherbase-upload.keystore
//   AETHERBASE_UPLOAD_STORE_PASSWORD=...
//   AETHERBASE_UPLOAD_KEY_ALIAS=aetherbase
//   AETHERBASE_UPLOAD_KEY_PASSWORD=...
//
// Without them a release build falls back to the debug key, which is fine for testing
// and is refused by the Solana dApp Store. Every store update must use the same key.
const { withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// aetherbase-release-signing";

const signingConfig = `
        release { ${MARK}
            if (project.hasProperty("AETHERBASE_UPLOAD_STORE_FILE")) {
                storeFile file(AETHERBASE_UPLOAD_STORE_FILE)
                storePassword AETHERBASE_UPLOAD_STORE_PASSWORD
                keyAlias AETHERBASE_UPLOAD_KEY_ALIAS
                keyPassword AETHERBASE_UPLOAD_KEY_PASSWORD
            }
        }`;

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    let gradle = mod.modResults.contents;
    if (gradle.includes(MARK)) return mod;
    const debugBlock = /(signingConfigs \{\n\s+debug \{[^}]*\})/;
    const releaseUse = /(release \{\n(?:\s*\/\/[^\n]*\n)*\s*)signingConfig signingConfigs\.debug/;
    if (!debugBlock.test(gradle) || !releaseUse.test(gradle)) {
      throw new Error("release-signing: app/build.gradle no longer has the expected signing blocks.");
    }
    gradle = gradle.replace(debugBlock, `$1${signingConfig}`);
    gradle = gradle.replace(
      releaseUse,
      `$1signingConfig project.hasProperty("AETHERBASE_UPLOAD_STORE_FILE") ? signingConfigs.release : signingConfigs.debug`,
    );
    mod.modResults.contents = gradle;
    return mod;
  });
};
