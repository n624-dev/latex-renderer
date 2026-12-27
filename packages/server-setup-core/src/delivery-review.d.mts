type Channel = "smtp" | "webhook";
export type DeliveryRequest = {
  action: "set" | "test" | "disable";
  channel: Channel;
  expectedId: string | null;
  expectedVersion: string;
  locale: string;
  kinds?: string[];
  destination?: Record<string, unknown>;
};
export function deliveryConfirmation(
  review: Record<Channel, string[]> & { saved: Record<Channel, string | null> },
  request: DeliveryRequest,
  t: (key: string, values?: Record<string, string>) => string,
): { question: string; rows: [string, string][]; help?: string } | undefined;
export function deliveryFeedback(
  channel: Channel,
  action: DeliveryRequest["action"],
  outcome: "accepted" | "rejected" | "unknown",
  t: (key: string, values?: Record<string, string>) => string,
): string;
