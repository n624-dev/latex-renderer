// Forwarding tests exercise the HTTP proxy without a storage fixture.
export const normalDatabase = () =>
  ({
    settings: {
      value: (key: string, fallback: unknown) =>
        key === "maintenance_mode" ? "normal" : fallback,
    },
  }) as never;
