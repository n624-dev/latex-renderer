import type {
  ApiKeyService,
  BrowserAuthenticationService,
  DeploymentMode,
} from "@latex-renderer/auth";
import type {
  RendererDatabase,
  RenderStorageLimits,
} from "@latex-renderer/database";
import type { TicketService } from "@latex-renderer/ticket";
import type { WaitingWork } from "../../../deploy/scripts/management-work.mjs";
import type {
  HealthComponents,
  WorkerHealth,
} from "../../../deploy/scripts/worker-health.mjs";
import type { ImageManagerClient } from "./services/image-manager.js";
import type { createOidcRecoveryClient } from "./services/oidc-recovery.js";
import type { createBackupControls } from "./routes/backups.js";
import type { UpdateManagerClient } from "./services/update-manager.js";

export interface AppActor {
  type: "user" | "admin_key";
  id: string;
  role: "owner" | "admin" | "user";
  userId: string;
  // Scopes of the authenticating API key; browser sessions have none.
  scopes?: readonly string[];
}

export interface AdminActor extends AppActor {
  role: "owner" | "admin";
}

export interface HttpServices {
  managed: boolean;
  services: { service: string; state: string; operational: boolean }[];
}

export interface AdminDependencies extends RenderStorageLimits {
  httpsStatusSource?: import("./services/https-management.js").HttpsStatusSource;
  hostnameEvidence?: ReturnType<
    typeof import("./services/hostname-evidence.js").hostnameEvidence
  >;
  // Trusted service wiring only. Saving a policy never activates intake.
  fontFamilyIntake?: {
    service?: ReturnType<
      typeof import("./services/font-fetch-service.js").fontFetchService
    >;
    hold?: () => () => void;
    current?: () => boolean;
    debian?:
      import("@latex-renderer/renderer-core").DebianFetchPolicy | undefined;
  };
  fontInspection?: { workerUid: number };
  backupControls?: ReturnType<typeof createBackupControls>;
  // Read-only scheduler observation for this exact target and policy.
  // No reader means no scheduler. A reader without a current answer returns null.
  fontUpdateActivity?: (target: {
    ownerId: string;
    targetId: number;
    revision: number;
    fontId: string;
    provider: import("@latex-renderer/contracts/font-supply").FontProvider;
    scope: "shared" | "private";
    policyRevision: number;
  }) => boolean | null;
  fontNotificationEvidence?: () => readonly import("./services/font-notifications.js").FontEvidence[];
  notificationDelivery?: import("./services/notification-delivery.js").NotificationDelivery;
  refreshNotifications?: () => Promise<void>;
  workerStatus?: () => WorkerHealth | Promise<WorkerHealth>;
  healthComponents?: () => Promise<HealthComponents | null>;
  httpServices?: () => HttpServices | Promise<HttpServices>;
  /** Scheduled management tasks that wait for the host load to fall. */
  managementWork?: () => WaitingWork[];
  database: RendererDatabase;
  apiKeys: ApiKeyService;
  browserAuth: BrowserAuthenticationService;
  oidcRecovery?: ReturnType<typeof createOidcRecoveryClient>;
  deploymentMode: DeploymentMode;
  publicOrigin: string;
  allowedOrigins: ReadonlySet<string>;
  writeEnabled: boolean;
  storageRoot: string;
  rendererVersion: string;
  imageManager?: ImageManagerClient;
  updateManager?: UpdateManagerClient;
  maxUploadBytes?: number;
  maxExtractedBytes?: number;
  maxFileCount?: number;
  maxZipEntries?: number;
  maxOutputBytes: number;
  maxQueueLength: number;
  maxUserStorageBytes: number;
  minFreeStorageBytes: number;
  artifactRetentionHours?: number;
  environmentRoot?: string;
  activeTicketKid: string;
  verificationTicketKids: readonly string[];
  renderTickets?: {
    tickets: TicketService;
    rendererPublicUrl: string;
  };
}
