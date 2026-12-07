import { z } from 'zod';

export const ConfigSchema = z.object({
  shortcut: z.string().default('Alt+Space'),
  handsFreeLongPauseMs: z.number().int().positive().default(3000),
  microphone: z.string().default('default'),
  modelPath: z.string().default('./models/streaming-zipformer'),
  noiseCleanerEnabled: z.boolean().default(false),
  voiceLockEnabled: z.boolean().default(false),
  punctuationModelEnabled: z.boolean().default(false),
});

export type Config = z.infer<typeof ConfigSchema>;

export function validateConfig(raw: unknown): { success: boolean; data?: Config; error?: string } {
  const result = ConfigSchema.safeParse(raw);
  if (result.success) {
    return { success: true, data: result.data };
  } else {
    return { success: false, error: result.error.message };
  }
}
