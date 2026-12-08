import { z } from 'zod';

/**
 * 支持的招聘平台枚举；扩展新平台时在此增加标识并注册对应 Chrome Adapter 即可。
 */
export const PlatformIdSchema = z.enum([
  'boss',
  'zhaopin',
  'liepin',
  'lagou',
  '51job',
  'other',
]);

export type PlatformId = z.infer<typeof PlatformIdSchema>;

export const PLATFORM_DISPLAY_NAMES: Record<PlatformId, string> = {
  boss: 'BOSS直聘',
  zhaopin: '智联招聘',
  liepin: '猎聘',
  lagou: '拉勾招聘',
  '51job': '前程无忧',
  other: '其他平台',
};

export function getPlatformDisplayName(platform: PlatformId): string {
  return PLATFORM_DISPLAY_NAMES[platform] ?? platform;
}
