import { contextBridge, ipcRenderer } from 'electron';

export interface SidecarConnectionInfo {
  baseUrl: string;
  token: string;
  port: number;
}

contextBridge.exposeInMainWorld('organizerBridge', {
  getConnectionInfo: (): Promise<SidecarConnectionInfo> =>
    ipcRenderer.invoke('sidecar:getConnectionInfo'),
  pickFolders: (): Promise<string[]> => ipcRenderer.invoke('dialog:pickFolders'),
  pickTargetRoot: (): Promise<string | null> => ipcRenderer.invoke('dialog:pickTargetRoot'),
  revealInExplorer: (targetPath: string): Promise<boolean> =>
    ipcRenderer.invoke('shell:revealInExplorer', targetPath),
  openExternal: (url: string): Promise<boolean> =>
    ipcRenderer.invoke('shell:openExternal', url),
  installUpdate: (installerPath: string): Promise<boolean> =>
    ipcRenderer.invoke('system:installUpdate', installerPath),
  onSidecarStatus: (cb: (status: { state: string; message?: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, status: { state: string; message?: string }) =>
      cb(status);
    ipcRenderer.on('sidecar:status', listener);
    return () => ipcRenderer.removeListener('sidecar:status', listener);
  },
  onMenuAction: (cb: (action: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on('app:menuAction', listener);
    return () => ipcRenderer.removeListener('app:menuAction', listener);
  },
});
