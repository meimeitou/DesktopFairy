let MacOCR = null;
let loadError = null;

const loadMacOCR = () => {
  if (MacOCR || loadError) return MacOCR;
  if (process.platform !== 'darwin') {
    loadError = new Error('macOS OCR is only available on darwin');
    return null;
  }
  try {
    MacOCR = require('@cherrystudio/mac-system-ocr');
  } catch (error) {
    loadError = error;
    console.warn('[ocr] mac-system-ocr not available:', error.message);
  }
  return MacOCR;
};

function windowsPowerShell() {
  return require('node:path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

async function recognizeWindows(filePath) {
  const { windowsEnvironment } = require('./windowsEnvironment.cjs');
  const exec = require('node:util').promisify(require('node:child_process').execFile);
  const script = require('node:fs').readFileSync(require('node:path').join(__dirname, 'windowsOcr.ps1'), 'utf8');
  try {
    const { stdout } = await exec(windowsPowerShell(), ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...windowsEnvironment(process.env), DF_OCR_FILE: filePath },
      windowsHide: true, timeout: 20000, encoding: 'utf8',
    });
    return { text: stdout, confidence: 0 };
  } catch (err) {
    if (err.stderr?.includes('DF_OCR_LANGUAGE')) throw Error('请在 Windows 语言设置中安装 OCR 语言包');
    if (err.stderr?.includes('DF_OCR_DIMENSION')) throw Error('截图尺寸过大，请选择较小的区域');
    throw Error('Windows 文字识别失败，请检查系统 OCR 语言包和 PowerShell');
  }
}

const isOcrAvailable = () => {
  if (process.platform === 'win32') return require('node:fs').existsSync(windowsPowerShell());
  if (process.platform !== 'darwin') return false;
  return !!loadMacOCR();
};

const recognizeImagePath = async (filePath) => {
  if (process.platform === 'win32') return recognizeWindows(filePath);
  const ocr = loadMacOCR();
  if (!ocr) {
    throw new Error('macOS OCR module is not available');
  }

  const result = await ocr.recognizeFromPath(filePath, {
    languages: 'zh-Hans, en-US',
    recognitionLevel: ocr.RECOGNITION_LEVEL_ACCURATE,
  });

  return {
    text: String(result?.text || ''),
    confidence: Number(result?.confidence) || 0,
  };
};

module.exports = {
  isOcrAvailable,
  recognizeImagePath,
};
