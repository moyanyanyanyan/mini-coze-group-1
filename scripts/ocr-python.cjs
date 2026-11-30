const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { spawnSync } = require('node:child_process');

const root = resolve(__dirname, '..');
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const python = process.env.OCR_PYTHON || resolve(root, '.venv-ocr', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
if (!existsSync(python)) {
  console.error('OCR 独立环境不存在，请按 apps/ocr-worker/README.md 安装 .venv-ocr，或设置 OCR_PYTHON。');
  process.exit(1);
}
if (!process.env.OCR_WORKER_TOKEN?.trim()) {
  console.error('请在根目录 .env 配置非空 OCR_WORKER_TOKEN，供 Backend 与 OCR Worker 共用。');
  process.exit(1);
}
const result = spawnSync(python, ['-m', 'uvicorn', 'ocr_worker.main:app', '--host', '127.0.0.1', '--port', '8001', '--workers', '1'], {
  cwd: resolve(root, 'apps/ocr-worker'),
  stdio: 'inherit',
  env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK: 'True' },
});
if (result.error) console.error(`OCR Worker 启动失败：${result.error.message}`);
process.exit(result.status ?? 1);
