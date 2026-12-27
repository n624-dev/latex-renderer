import type { Channel, DeliverySettings } from "./notification-settings.mjs";
import type { Readable } from "node:stream";
export type DeliveryReview = Record<Channel, string[]> & {
  kinds: string[];
  versions: Record<Channel, string>;
  saved: Record<Channel, string | null>;
  fields: Record<Channel, string[]>;
};
export function changeDelivery(
  settings: DeliverySettings,
  input: unknown,
): DeliverySettings;
export function deliveryReview(settings: DeliverySettings): DeliveryReview;
export function setupNotifications(input: unknown): Promise<DeliveryReview>;
export function notificationCommand(
  args: string[],
  input?: Readable,
  run?: typeof setupNotifications,
): Promise<number>;
