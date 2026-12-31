const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);
config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.disableHierarchicalLookup = false;
config.resolver.unstable_enablePackageExports = true;

// Hermes has no WebAssembly, so the kit's Falcon goes through this app's version of the same functions.
const falconRef = path.resolve(workspaceRoot, "packages/kit/src/falcon_ref.ts");
const phoneFalcon = path.resolve(projectRoot, "src/crypto/falcon.ts");

const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const found = find(context, moduleName, platform);
  if (found.type === "sourceFile" && found.filePath === falconRef && context.originModulePath !== phoneFalcon) return { ...found, filePath: phoneFalcon };
  return found;
};

function find(context, moduleName, platform) {
  const resolve = defaultResolve ?? context.resolveRequest;
  const fromWorkspace = (context.originModulePath || "").includes("/packages/") && !(context.originModulePath || "").includes("/node_modules/");
  if (fromWorkspace && moduleName.startsWith(".") && moduleName.endsWith(".js")) {
    const tsName = moduleName.slice(0, -3) + ".ts";
    try {
      return resolve(context, tsName, platform);
    } catch {
      /* fall through to the original specifier */
    }
    const tsxName = moduleName.slice(0, -3) + ".tsx";
    try {
      return resolve(context, tsxName, platform);
    } catch {
      /* fall through */
    }
  }
  return resolve(context, moduleName, platform);
}

module.exports = config;
