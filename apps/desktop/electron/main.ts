import { spawn } from 'node:child_process';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { SidecarManager } from './sidecar';

let mainWindow: BrowserWindow | null = null;
let sidecarManager: SidecarManager | null = null;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    title: '文件处理',
    backgroundColor: '#f3f6fb',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  win.on('closed', () => {
    mainWindow = null;
  });
  return win;
}

app.whenReady().then(async () => {
  sidecarManager = new SidecarManager((status) => {
    mainWindow?.webContents.send('sidecar:status', status);
  });

  ipcMain.handle('sidecar:getConnectionInfo', () => {
    return sidecarManager?.getConnectionInfo();
  });

  ipcMain.handle('dialog:pickFolders', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择要扫描整理的本地文件夹（可多选）',
      properties: ['openDirectory', 'multiSelections'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle('dialog:pickTargetRoot', async () => {
    const options: Electron.OpenDialogOptions = {
      title: '选择整理输出目标根目录',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });

  ipcMain.handle('shell:revealInExplorer', (_event, targetPath: string) => {
    if (!targetPath) return false;
    shell.showItemInFolder(targetPath);
    return true;
  });

  ipcMain.handle('shell:openExternal', async (_event, url: string) => {
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return false;
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('system:installUpdate', async (_event, installerPath: string) => {
    if (!installerPath) return false;
    const child = spawn(installerPath, [], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    setTimeout(() => {
      app.quit();
    }, 300);
    return true;
  });

  try {
    await sidecarManager.start();
  } catch (err) {
    console.error('Failed to start sidecar:', err);
  }

  mainWindow = createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
});

let isQuitting = false;
app.on('before-quit', async (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  if (sidecarManager) {
    await sidecarManager.stop();
  }
  app.exit(0);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
