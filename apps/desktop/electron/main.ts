import { spawn } from 'node:child_process';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { SidecarManager } from './sidecar';

let mainWindow: BrowserWindow | null = null;
let sidecarManager: SidecarManager | null = null;

function buildChineseMenu(): Menu {
  const sendMenuAction = (action: string) => {
    mainWindow?.webContents.send('app:menuAction', action);
  };

  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '添加扫描文件夹...',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuAction('add-folders'),
        },
        {
          label: '一键整理文件夹...',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => sendMenuAction('quick-organize'),
        },
        {
          label: '按规则批量命名...',
          click: () => sendMenuAction('open-rename'),
        },
        { type: 'separator' },
        { label: '退出 文件处理', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新页面', role: 'reload' },
        { label: '强制刷新', role: 'forceReload' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大视图', role: 'zoomIn' },
        { label: '缩小视图', role: 'zoomOut' },
        { type: 'separator' },
        { label: '切换全屏', role: 'togglefullscreen' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '最小化', role: 'minimize' },
        { label: '关闭窗口', role: 'close' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '杂图预审使用指南',
          click: () => sendMenuAction('open-help'),
        },
        {
          label: 'AI 模型配置...',
          click: () => sendMenuAction('open-vlm'),
        },
        { type: 'separator' },
        {
          label: '检查更新与版本说明',
          click: () => sendMenuAction('open-update'),
        },
        {
          label: '打赏作者 ☕',
          click: () => sendMenuAction('open-donate'),
        },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    title: '文件处理',
    backgroundColor: '#f5f5f7',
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

  Menu.setApplicationMenu(buildChineseMenu());
  mainWindow = createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      Menu.setApplicationMenu(buildChineseMenu());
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
