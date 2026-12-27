'use strict';

const { execFile } = require('child_process');
const path = require('path');

const REPO_DIR = path.join(__dirname, '..');

function runGit(args) {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: REPO_DIR, timeout: 20000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      resolve((stdout || '').trim());
    });
  });
}

async function checkAndApplyOta({ allowRestart = false } = {}) {
  if (process.env.OTA_ENABLED === 'false') {
    return { updated: false, message: 'OTA desativado por OTA_ENABLED=false' };
  }

  try {
    const before = await runGit(['rev-parse', '--short', 'HEAD']);
    await runGit(['fetch', 'origin', 'main', '--quiet']);
    const remote = await runGit(['rev-parse', '--short', 'origin/main']);

    if (before === remote) {
      return { updated: false, commit: before, message: `Ja esta na versao mais recente (${before})` };
    }

    await runGit(['pull', '--ff-only', 'origin', 'main']);
    const after = await runGit(['rev-parse', '--short', 'HEAD']);

    if (allowRestart && after !== before) {
      // Exit cleanly so systemd (Restart=always) brings up the updated code
      setTimeout(() => process.exit(0), 600);
    }

    return {
      updated: true,
      from: before,
      to: after,
      message: `Atualizado de ${before} para ${after}. Reiniciando servico...`
    };
  } catch (err) {
    return { updated: false, error: err.message, message: `Falha no OTA: ${err.message}` };
  }
}

if (require.main === module) {
  checkAndApplyOta({ allowRestart: false }).then((r) => {
    console.log(JSON.stringify(r, null, 2));
  });
}

module.exports = { checkAndApplyOta };
