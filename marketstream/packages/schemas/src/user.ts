import { z } from "zod";

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  displayName: z.string().min(1),
  createdAt: z.string().datetime(),
});

export const LoginInputSchema = z.object({
  email: z.string().email(),
});

export const AuthSessionSchema = z.object({
  token: z.string().min(1),
  expiresIn: z.number().int().positive(),
  activeSessions: z.number().int().positive().optional(),
  user: UserSchema,
});

export const AuthMeSchema = z.object({
  user: UserSchema,
  expiresIn: z.number().int().nonnegative(),
  activeSessions: z.number().int().nonnegative().optional(),
});

/** Seeded demo accounts (auth-lite, email-only login). */
export const DEMO_USER_ID = "11111111-1111-1111-1111-111111111111";
export const DEMO_USER_EMAIL = "demo@marketstream.local";
export const TRADER_USER_ID = "33333333-3333-3333-3333-333333333333";
export const TRADER_USER_EMAIL = "trader@marketstream.local";
export const OBSERVER_USER_ID = "44444444-4444-4444-4444-444444444444";
export const OBSERVER_USER_EMAIL = "observer@marketstream.local";

export type User = z.infer<typeof UserSchema>;
export type LoginInput = z.infer<typeof LoginInputSchema>;
export type AuthSession = z.infer<typeof AuthSessionSchema>;
export type AuthMe = z.infer<typeof AuthMeSchema>;
