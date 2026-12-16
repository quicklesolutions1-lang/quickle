import type { AudiencePreview, CampaignAudience, CampaignDetail, CampaignInput, CampaignSummary, RecipientEntry, RecipientView, SendSchedule } from "@quickle/shared";
import { request } from "./api";

export const campaignsApi = {
  list: () => request<CampaignSummary[]>("GET", "/api/campaigns"),
  get: (id: string) => request<CampaignDetail>("GET", `/api/campaigns/${id}`),
  preview: (audience: CampaignAudience) => request<AudiencePreview>("POST", "/api/campaigns/preview", { audience }),
  create: (input: CampaignInput) => request<{ id: string }>("POST", "/api/campaigns", input),
  update: (id: string, input: Partial<CampaignInput>) => request<unknown>("PATCH", `/api/campaigns/${id}`, input),
  remove: (id: string) => request<unknown>("DELETE", `/api/campaigns/${id}`),
  launch: (id: string, scheduledAt: string | null) => request<unknown>("POST", `/api/campaigns/${id}/launch`, { scheduledAt }),
  pause: (id: string) => request<unknown>("POST", `/api/campaigns/${id}/pause`, {}),
  resume: (id: string) => request<unknown>("POST", `/api/campaigns/${id}/resume`, {}),
  cancel: (id: string) => request<unknown>("POST", `/api/campaigns/${id}/cancel`, {}),
  recipients: (id: string, status: RecipientView, page: number) =>
    request<{ recipients: RecipientEntry[]; total: number; pageSize: number }>("GET", `/api/campaigns/${id}/recipients?status=${status}&page=${page}`),
  schedule: () => request<{ schedule: SendSchedule; timeZone: string; openNow: boolean; nextOpenAt: string | null }>("GET", "/api/send-schedule"),
  saveSchedule: (schedule: SendSchedule) => request<unknown>("PUT", "/api/send-schedule", schedule),
};
