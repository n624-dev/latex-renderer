export const adminPageRoutes = {
  "/admin/": "dashboard",
  "/admin/notifications/": "notifications",
  "/admin/users/": "users",
  "/admin/service-accounts/": "accounts",
  "/admin/api-keys/": "keys",
  "/admin/jobs/": "jobs",
  "/admin/sources/": "sources",
  "/admin/tex-environment/": "tex",
  "/admin/fonts/": "fonts",
  "/admin/updates/": "updates",
  "/admin/system/": "system",
  "/admin/settings/": "settings",
  "/admin/backups/": "backups",
  "/admin/audit-logs/": "audit",
} as const;

export type AdminBrowserPage =
  (typeof adminPageRoutes)[keyof typeof adminPageRoutes];
export const adminBrowserPages = Object.values(adminPageRoutes);

export const appBrowserPages = [
  "render",
  "history",
  "source",
  "projects",
  "storage",
  "fonts",
  "environment",
  "editor",
] as const;
export type AppBrowserPage = (typeof appBrowserPages)[number];
