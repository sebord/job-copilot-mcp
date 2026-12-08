export interface SanitizeResult {
  sanitizedText: string;
  redactions: Record<string, number>;
  totalRedacted: number;
}

export interface SanitizeOptions {
  candidateName?: string;
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 本地简历 PII 脱敏器：在送入任何大模型或落盘共享前，抹去身份证、手机号、邮箱、社交账号与指定姓名。
 */
export function sanitizeResumeText(
  rawText: string,
  options: SanitizeOptions = {},
): SanitizeResult {
  let text = rawText ?? '';
  const redactions: Record<string, number> = {
    idCard: 0,
    phone: 0,
    email: 0,
    socialAccount: 0,
    name: 0,
  };

  // 18位身份证号（先于手机号处理，防止子串误匹配）
  text = text.replace(
    /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g,
    () => {
      redactions.idCard += 1;
      return '[已脱敏证件号]';
    },
  );

  // 中国大陆手机号（含可选 +86 / 86 与连字符/空格）
  text = text.replace(
    /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}(?!\d)/g,
    () => {
      redactions.phone += 1;
      return '[已脱敏手机]';
    },
  );

  // 电子邮箱
  text = text.replace(
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    () => {
      redactions.email += 1;
      return '[已脱敏邮箱]';
    },
  );

  // 显式标注的微信号 / WeChat / QQ
  text = text.replace(
    /((?:微信号?|WeChat|VX|vx|QQ号?)\s*[:：]?\s*)([A-Za-z0-9_-]{5,20})/gi,
    (_m, prefix: string) => {
      redactions.socialAccount += 1;
      return `${prefix}[已脱敏社交账号]`;
    },
  );

  // 明确声明或传入的姓名脱敏
  if (options.candidateName && options.candidateName.trim().length >= 2) {
    const nameRegex = new RegExp(escapeRegExp(options.candidateName.trim()), 'g');
    text = text.replace(nameRegex, () => {
      redactions.name += 1;
      return '[候选人]';
    });
  }
  text = text.replace(
    /((?:姓\s*名|Name)\s*[:：]\s*)([^\s\n\r,，;；]{2,16})/gi,
    (_m, prefix: string) => {
      redactions.name += 1;
      return `${prefix}[候选人]`;
    },
  );

  const totalRedacted = Object.values(redactions).reduce((acc, n) => acc + n, 0);
  return {
    sanitizedText: text.trim(),
    redactions,
    totalRedacted,
  };
}
