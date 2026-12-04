import type { ActivityEntry, Me, UpdateWorkspaceInput, Workspace } from "@quickle/shared";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const FRIENDLY: Record<number, string> = {
  401: "Please sign in.",
  403: "You don't have access to that.",
  429: "Too many attempts. Please wait a minute and try again.",
};

/** Every call to Quickle's server goes through here. */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach Quickle. Check your internet connection and try again.");
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = {};
  }
  if (!res.ok) {
    const message =
      (typeof data.error === "string" && data.error) ||
      (typeof data.message === "string" && data.message) ||
      FRIENDLY[res.status] ||
      "Something went wrong. Please try again.";
    const ref = typeof data.reference === "string" ? ` (reference ${data.reference.slice(0, 8)})` : "";
    throw new ApiError(res.status, message + ref, data);
  }
  return data as T;
}

export const api = {
  setupStatus: () => request<{ needsSetup: boolean }>("GET", "/api/setup-status"),
  me: () => request<Me>("GET", "/api/me"),
  updateWorkspace: (input: UpdateWorkspaceInput) => request<Workspace>("PATCH", "/api/workspace", input),
  activity: (before?: string) =>
    request<{ entries: ActivityEntry[] }>("GET", `/api/activity?limit=50${before ? `&before=${encodeURIComponent(before)}` : ""}`),
  regenerateRecoveryCodes: (password: string) => request<{ codes: string[] }>("POST", "/api/account/recovery-codes", { password }),
  recover: (input: { email: string; code: string; newPassword: string }) =>
    request<{ ok: true; recoveryCodesRemaining: number }>("POST", "/api/account/recover", input),

  // Login system
  signUp: (input: { name: string; email: string; password: string }) => request<unknown>("POST", "/api/auth/sign-up/email", input),
  signIn: (input: { email: string; password: string }) =>
    request<{ twoFactorRedirect?: boolean }>("POST", "/api/auth/sign-in/email", { ...input, rememberMe: true }),
  verifyTotp: (code: string, trustDevice: boolean) => request<unknown>("POST", "/api/auth/two-factor/verify-totp", { code, trustDevice }),
  signOut: () => request<unknown>("POST", "/api/auth/sign-out", {}),
  signOutEverywhere: () => request<unknown>("POST", "/api/auth/revoke-sessions", {}),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<unknown>("POST", "/api/auth/change-password", { currentPassword, newPassword, revokeOtherSessions: true }),
  updateName: (name: string) => request<unknown>("POST", "/api/auth/update-user", { name }),
  enableTwoFactor: (password: string) => request<{ totpURI: string }>("POST", "/api/auth/two-factor/enable", { password }),
  disableTwoFactor: (password: string) => request<unknown>("POST", "/api/auth/two-factor/disable", { password }),
};
