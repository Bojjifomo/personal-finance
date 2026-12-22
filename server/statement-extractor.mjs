import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const MAX_STATEMENT_BYTES = 8 * 1024 * 1024;
const swift = fileURLToPath(new URL('../scripts/macos-pdf.swift', import.meta.url));

export function validatePassword(value) {
  // Count Unicode code points. Preserve spaces in custom passphrases.
  return typeof value === 'string' && value.trim().length > 0 &&
    value.length <= 128 && Array.from(value).length <= 64 &&
    !/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
}

// Both PDF helpers use a single private pipe: UTF-8 password + LF + document.
// Never pass document bytes or passwords through arguments, files or environment.
const python = String.raw`
import io, sys
try:
    from pypdf import PdfReader
except ImportError:
    sys.exit(11)
password = sys.stdin.buffer.readline().rstrip(b"\n").decode("utf-8")
reader = PdfReader(io.BytesIO(sys.stdin.buffer.read()))
if reader.is_encrypted:
    ok = False
    if password:
        ok = bool(reader.decrypt(password))
    else:
        try:
            ok = bool(reader.decrypt(""))
        except Exception:
            ok = False
    if not ok:
        sys.exit(10)
extracted = 0
for page in reader.pages:
    text = page.extract_text() or ""
    if text.strip():
        sys.stdout.buffer.write(text.encode("utf-8") + b"\f")
        extracted += 1
if extracted == 0:
    sys.exit(12)
`;

function runHelper(command, args, bytes, password) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('unsupported_pdf'));
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });
    const parts = [];
    let length = 0;
    child.on('error', fail);
    child.stdin.on('error', () => {}); // An unavailable helper can exit before consuming input.
    child.stdout.on('error', fail);
    child.stdout.on('data', (chunk) => {
      length += chunk.length;
      if (length > MAX_STATEMENT_BYTES) child.kill('SIGKILL');
      else parts.push(chunk);
    });
    child.on('close', (code) => {
      if (code === 10) return reject(new Error('needs_password'));
      if (code !== 0 || !length || length > MAX_STATEMENT_BYTES) return fail();
      const text = Buffer.concat(parts).toString('utf8');
      if (!text.replace(/\f/g, '').trim()) return fail();
      resolve(text);
    });
    if (password !== undefined) child.stdin.write(password + '\n', 'utf8');
    child.stdin.end(bytes);
  });
}

async function extractPdfOnce(bytes, password) {
  if (process.platform === 'darwin') {
    return runHelper('swift', [swift], bytes, password ?? '');
  }

  // Poppler password flags would expose secrets in the process list.
  if (password === undefined) {
    try {
      return await runHelper('pdftotext', ['-layout', '-enc', 'UTF-8', '-', '-'], bytes);
    } catch {
      if (/\/Encrypt\b/.test(bytes.toString('latin1'))) throw new Error('needs_password');
    }
  }
  return runHelper('python3', ['-I', '-c', python], bytes, password ?? '');
}

export async function extractStatement(bytes, password) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('invalid_statement');
  if (bytes.length > MAX_STATEMENT_BYTES) throw new Error('file_too_large');
  if (password !== undefined && !validatePassword(password)) throw new Error('invalid_password');

  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    // CSV and page-separated extracted text fixtures work offline on any platform.
    if (bytes.includes(0)) throw new Error('invalid_statement');
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error('invalid_statement');
    }
  }

  try {
    return await extractPdfOnce(bytes, password);
  } catch (err) {
    // Optional private Mac mini .env fallback password for auto-unlocking personal CC e-Statements
    // without ever storing passwords in SQLite or Git.
    const envPw = password === undefined ? process.env.SAKU_STATEMENT_PASSWORD : undefined;
    if (err.message === 'needs_password' && envPw && validatePassword(envPw)) {
      return extractPdfOnce(bytes, envPw);
    }
    throw err;
  }
}
