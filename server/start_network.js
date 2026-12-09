'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process'); // <--- ДОБАВЛЕН execSync

const ROOT = path.join(__dirname, '..'); 
const DATA_DIR = path.join(ROOT, 'data');
const LOG_DIR = path.join(ROOT, 'logs');
const FRONTEND_DIR = path.join(ROOT, 'frontend');

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); }

function buildNodeConfigs(nodesCount) {
  const quorum = Math.floor(nodesCount / 2) + 1;
  const configs = [];

  for (let i = 1; i <= nodesCount; i++) {
    const nodeId = `node-${i}`;
    const envNodeId = `node${i}`; 
    const port = 6000 + i; 
    const isLeader = i === 1;

    const nodeDir = path.join(DATA_DIR, nodeId);
    ensureDir(nodeDir);

    const chainFileRelative = `data/${envNodeId}.json`;
    const chainFileAbsolute = path.join(ROOT, chainFileRelative);

    const peers = Array.from({ length: nodesCount }, (_, j) => {
      const peerPort = 6000 + (j + 1);
      return peerPort === port ? null : `http://localhost:${peerPort}`;
    }).filter(Boolean);

    // --- ГЕНЕРИРУЕМ CONFIG.JSON ---
    const configJson = {
      nodeId: nodeId,
      role: isLeader ? 'leader' : 'validator',
      port: port,
      quorum: quorum,
      nodes: isLeader ? peers.map((url, idx) => ({ id: `node-${idx + 2}`, url })) : undefined,
      leaderUrl: !isLeader ? `http://localhost:6001` : undefined
    };
    fs.writeFileSync(path.join(nodeDir, 'config.json'), JSON.stringify(configJson, null, 2), 'utf8');
    // ------------------------------

    console.log(`[DEBUG] Запускаю ${nodeId} на порту: ${port}`);
    const envVars = {
      NODE_ID: envNodeId, 
      PORT: String(port),
      BLOCKCHAIN_FILE: chainFileRelative,
      PEERS: peers.join(','),
      ROLE: isLeader ? 'leader' : 'validator',
      QUORUM: String(quorum),
      LEADER_URL: `http://localhost:6001`,
      NETWORK_TOKEN: 'secret-token'
    };

    const envContent = Object.entries(envVars).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
    fs.writeFileSync(path.join(ROOT, `.env.${envNodeId}`), envContent, 'utf8');

    configs.push({ nodeId, port, isLeader, envVars });
  }
  return configs;
}

const children = [];
function spawnProcess(name, command, args, options = {}) {
  const logFd = fs.openSync(path.join(LOG_DIR, `${name}.log`), 'a');
  const child = spawn(command, args, { cwd: options.cwd || __dirname, env: { ...process.env, ...options.env }, stdio: ['ignore', logFd, logFd], shell: options.shell || false });
  child.on('error', (err) => console.error(`[start] ${name} error:`, err.message));
  child.on('exit', (code) => console.log(`[start] ${name} exited with code ${code}`));
  children.push({ name, child });
}

function shutdown() {
  console.log('\n[start] stopping all services...');
  
  for (const { child } of children) {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/f', '/t'], { stdio: 'ignore' });
    else try { child.kill('SIGTERM'); } catch (_) {}
  }

  if (process.platform === 'win32') {
    for (let port = 6001; port <= 6010; port++) {
        try {
            const stdout = execSync(`netstat -ano | findstr :${port}`).toString();
            const pids = new Set(stdout.trim().split('\n').map(line => line.trim().split(/\s+/).pop()).filter(pid => pid && pid !== '0'));
            pids.forEach(pid => execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' }));
        } catch (e) {} // Игнорируем, если порт пуст
    }
  }

  setTimeout(() => process.exit(0), 1000);
}

function main() {
  const args = process.argv.slice(2);
  const nodesArg = args.find((a) => a.startsWith('--nodes=')) || args.find((a) => a === '--nodes');
  let nodesCount = 3;
  if (nodesArg) nodesCount = parseInt(nodesArg.includes('=') ? nodesArg.split('=')[1] : args[args.indexOf('--nodes') + 1], 10);

  ensureDir(DATA_DIR); ensureDir(LOG_DIR);

  console.log(`[start] generating configs for ${nodesCount} node(s)...`);
  const configs = buildNodeConfigs(nodesCount);
  console.table(configs.map((c) => ({ nodeId: c.nodeId, port: c.port, role: c.isLeader ? 'leader' : 'validator' })));

  for (const cfg of configs) {
    spawnProcess(cfg.nodeId, process.execPath, [path.join(__dirname, 'server.js')], { env: cfg.envVars });
  }

  spawnProcess('frontend', 'npm', ['run', 'dev', '--', '--port', '3000'], { cwd: FRONTEND_DIR, shell: process.platform === 'win32' });

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  console.log('[start] all services launched. Press Ctrl+C to stop.');
}
main();