import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createRequire } from 'node:module';
import mammoth from 'mammoth';

const require = createRequire(import.meta.url);

/**
 * 解析本地简历文件（支持 .txt / .md / .docx / .pdf）。
 */
export async function parseResumeFile(filePath: string): Promise<string> {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.txt' || ext === '.md') {
    const text = await readFile(filePath, 'utf8');
    return text.trim();
  }
  if (ext === '.docx') {
    const buffer = await readFile(filePath);
    const result = await mammoth.extractRawText({ buffer });
    return result.value.trim();
  }
  if (ext === '.pdf') {
    const buffer = await readFile(filePath);
    // 直接引用 lib/pdf-parse.js，避开 pdf-parse@1.1.1 入口调试代码读取测试 PDF 的已知缺陷
    const pdfParse = require('pdf-parse/lib/pdf-parse.js') as (
      buf: Buffer,
    ) => Promise<{ text: string }>;
    const result = await pdfParse(buffer);
    return (result.text ?? '').trim();
  }
  throw new Error(`不支持的简历文件格式: ${ext || '(无扩展名)'}，仅支持 .txt / .md / .pdf / .docx`);
}
