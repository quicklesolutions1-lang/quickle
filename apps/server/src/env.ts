import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.url(),
  DATABASE_URL: z.string().min(1),
  AUTH_SECRET: z.string().min(32, "AUTH_SECRET must be at least 32 characters"),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default("127.0.0.1"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  /** Set to "off" only in automated tests. */
  RATE_LIMIT: z.enum(["on", "off"]).default("on"),
  /**
   * Who sends texts. "fake" pretends (for development and tests: nothing is
   * sent, delivery is simulated). Production always uses "telnyx".
   */
  SMS_PROVIDER: z.enum(["telnyx", "fake"]).optional(),
  /** Telnyx API key (Mission Control > Keys & Credentials > API Keys). */
  TELNYX_API_KEY: z.string().optional(),
  /** Telnyx public key for checking webhook signatures (Keys & Credentials > Public Key). */
  TELNYX_PUBLIC_KEY: z.string().optional(),
  /** Background sender and webhook processor. Off in tests that drive it by hand. */
  WORKER: z.enum(["on", "off"]).default("on"),
});

export type Env = Omit<z.infer<typeof envSchema>, "SMS_PROVIDER"> & { SMS_PROVIDER: "telnyx" | "fake" };

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Quickle cannot start because some settings are missing or wrong:\n${problems}`);
  }
  if (parsed.data.NODE_ENV === "production" && !parsed.data.APP_URL.startsWith("https://")) {
    throw new Error("APP_URL must start with https:// in production");
  }
  const env = { ...parsed.data, SMS_PROVIDER: parsed.data.SMS_PROVIDER ?? (parsed.data.NODE_ENV === "production" ? "telnyx" : "fake") };
  if (env.NODE_ENV === "production" && env.SMS_PROVIDER !== "telnyx") throw new Error("SMS_PROVIDER must be telnyx in production");
  return env;
}
