export {};

declare global {
  interface Window {
    organizerBridge?: {
      getConnectionInfo: () => Promise<{ baseUrl: string; token: string; port: number }>;
      pickFolders: () => Promise<string[]>;
      pickTargetRoot: () => Promise<string | null>;
      revealInExplorer: (targetPath: string) => Promise<boolean>;
      openExternal: (url: string) => Promise<boolean>;
      installUpdate: (installerPath: string) => Promise<boolean>;
      onSidecarStatus: (
        cb: (status: { state: string; message?: string }) => void,
      ) => () => void;
      onMenuAction?: (cb: (action: string) => void) => () => void;
    };
  }
}
