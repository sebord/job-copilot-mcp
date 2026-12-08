import { z } from 'zod';
import { PlatformIdSchema } from './platform.js';

export const GreetingTemplatesSchema = z.object({
  aiAgent: z.string().min(1),
  general: z.string().min(1),
});

export type GreetingTemplates = z.infer<typeof GreetingTemplatesSchema>;

export const UserProfileSchema = z.object({
  targetCities: z.array(z.string().min(1)).min(1),
  expectedSalary: z.string().default('面议'),
  growthPriorities: z.array(z.string()).default(['管理经验', '商业思维', '客户资源']),
  preferredPlatforms: z.array(PlatformIdSchema).default(['boss', 'zhaopin']),
  strictEducationFilter: z.boolean().default(false),
  greetingTemplates: GreetingTemplatesSchema.optional(),
  sanitizedResume: z.string().min(10),
  redactionSummary: z.record(z.number().int().nonnegative()).default({}),
  resumeSource: z.enum(['boss_probe', 'local_file', 'raw_text']),
  updatedAt: z.string().min(1),
});

export type UserProfile = z.infer<typeof UserProfileSchema>;
