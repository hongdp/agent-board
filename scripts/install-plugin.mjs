import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pluginSrcDir = path.join(repoRoot, 'plugin');
const pluginDestDir = process.env.AGENT_BOARD_PLUGIN_DIR
  ? path.resolve(process.env.AGENT_BOARD_PLUGIN_DIR)
  : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agent-board');

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

async function bundleEntry(entryFile, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  await build({
    entryPoints: [entryFile],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    packages: 'bundle',
    banner: {
      // Allow bundled CommonJS dependencies (if any) to call require() inside ESM output
      js: "import { createRequire as __abCreateRequire } from 'node:module'; const require = __abCreateRequire(import.meta.url);",
    },
    logLevel: 'warning',
  });
}

async function main() {
  const uiHtmlPath = path.join(repoRoot, 'dist', 'ui', 'index.html');
  if (!fs.existsSync(uiHtmlPath)) {
    throw new Error('dist/ui/index.html missing — run npm run build first');
  }

  const dataDir = path.resolve(
    process.env.AGENT_BOARD_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'agent-board'),
  );
  const boardUrl = (process.env.AGENT_BOARD_URL || 'http://127.0.0.1:8788').trim();
  const nodeId = (process.env.AGENT_BOARD_NODE_ID || '').trim();
  const locale = (process.env.AGENT_BOARD_LOCALE || '').trim();

  // Clean destination directory cleanly
  if (fs.existsSync(pluginDestDir)) {
    fs.rmSync(pluginDestDir, { recursive: true, force: true });
  }
  copyDirRecursive(pluginSrcDir, pluginDestDir);

  // Patch ONLY the installed copies (never mutate repo plugin/ templates)
  const mcpConfigPath = path.join(pluginDestDir, 'mcp_config.json');
  const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf-8'));
  mcpConfig.mcpServers ??= {};
  mcpConfig.mcpServers.board ??= {};
  mcpConfig.mcpServers.board.env = {
    ...(mcpConfig.mcpServers.board.env ?? {}),
    AGENT_BOARD_URL: boardUrl,
    AGENT_BOARD_DATA_DIR: dataDir,
  };
  if (nodeId) {
    mcpConfig.mcpServers.board.env.AGENT_BOARD_NODE_ID = nodeId;
  } else {
    delete mcpConfig.mcpServers.board.env.AGENT_BOARD_NODE_ID;
  }
  if (locale) {
    mcpConfig.mcpServers.board.env.AGENT_BOARD_LOCALE = locale;
  } else {
    delete mcpConfig.mcpServers.board.env.AGENT_BOARD_LOCALE;
  }
  fs.writeFileSync(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, 'utf-8');

  const sidecarConfigPath = path.join(pluginDestDir, 'sidecars', 'dispatcher', 'sidecar.json');
  const sidecarConfig = JSON.parse(fs.readFileSync(sidecarConfigPath, 'utf-8'));
  sidecarConfig.env = {
    ...(sidecarConfig.env ?? {}),
    AGENT_BOARD_URL: boardUrl,
    AGENT_BOARD_DATA_DIR: dataDir,
  };
  if (nodeId) {
    sidecarConfig.env.AGENT_BOARD_NODE_ID = nodeId;
  } else {
    delete sidecarConfig.env.AGENT_BOARD_NODE_ID;
  }
  if (locale) {
    sidecarConfig.env.AGENT_BOARD_LOCALE = locale;
  } else {
    delete sidecarConfig.env.AGENT_BOARD_LOCALE;
  }
  sidecarConfig.sandbox = {
    ...(sidecarConfig.sandbox ?? {}),
    read_only_paths: [dataDir],
  };
  fs.writeFileSync(sidecarConfigPath, `${JSON.stringify(sidecarConfig, null, 2)}\n`, 'utf-8');

  // Copy single-file MCP App UI HTML
  const destUiDir = path.join(pluginDestDir, 'dist', 'ui');
  fs.mkdirSync(destUiDir, { recursive: true });
  fs.copyFileSync(uiHtmlPath, path.join(destUiDir, 'index.html'));

  // Bundle MCP server, sidecar dispatcher, and hooks as self-contained ESM .mjs files
  await Promise.all([
    bundleEntry(path.join(repoRoot, 'src/mcp/server.ts'), path.join(pluginDestDir, 'dist/mcp/server.mjs')),
    bundleEntry(path.join(repoRoot, 'src/sidecar/dispatcher.ts'), path.join(pluginDestDir, 'dist/sidecar/dispatcher.mjs')),
    bundleEntry(path.join(repoRoot, 'src/hooks/session-start.ts'), path.join(pluginDestDir, 'dist/hooks/session-start.mjs')),
    bundleEntry(path.join(repoRoot, 'src/hooks/pre-invocation.ts'), path.join(pluginDestDir, 'dist/hooks/pre-invocation.mjs')),
  ]);

  console.log(`Installed agent-board plugin to ${pluginDestDir}`);
  console.log(`Configured AGENT_BOARD_URL=${boardUrl}, AGENT_BOARD_DATA_DIR=${dataDir}${nodeId ? `, AGENT_BOARD_NODE_ID=${nodeId}` : ''}${locale ? `, AGENT_BOARD_LOCALE=${locale}` : ''}`);
}

main().catch((err) => {
  console.error('install-plugin failed:', err);
  process.exit(1);
});
