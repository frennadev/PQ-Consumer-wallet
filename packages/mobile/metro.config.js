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

const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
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
};

module.exports = config;
