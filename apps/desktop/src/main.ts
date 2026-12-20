import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  session,
  shell,
  type MenuItemConstructorOptions,
} from 'electron';
import { startAiolusServer, type RunningAiolusServer } from '@aiolus/api/embedded';

const APP_NAME = 'Aiolus';
const APP_ID = 'com.aiolus.desktop';
const GITHUB_URL = 'https://github.com/ItsAeschyli/Aiolus-NextGen';

/**
 * Fixed loopback port so the browser storage origin (IndexedDB / localStorage)
 * stays identical across app restarts and updates — changing this would make
 * existing user profiles and saved places disappear.
 */
const DESKTOP_HOST = '127.0.0.1';
const DESKTOP_PORT = 41730;
const APP_ORIGIN = `http://${DESKTOP_HOST}:${DESKTOP_PORT}`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;
let runningServer: RunningAiolusServer | null = null;
let shuttingDown = false;

interface AppPaths {
  webDistDir: string;
  dataDir: string;
  iconPath: string;
}

function resolveAppPaths(): AppPaths {
  if (app.isPackaged) {
    return {
      webDistDir: path.join(process.resourcesPath, 'web'),
      dataDir: path.join(process.resourcesPath, 'data'),
      iconPath: path.join(process.resourcesPath, 'icon.png'),
    };
  }

  const repoRoot = path.resolve(__dirname, '../../..');
  return {
    webDistDir: path.join(repoRoot, 'apps', 'web', 'dist'),
    dataDir: path.join(repoRoot, 'data', 'generated'),
    iconPath: path.join(repoRoot, 'apps', 'desktop', 'resources', 'icon.png'),
  };
}

/**
 * Loads optional server-side provider keys (OWM, OpenAQ, FIRMS, CDSE).
 * Dev: repository-root `.env`. Packaged: `.env` beside the executable or in the
 * per-user app data folder.
 */
function loadOptionalEnv(): void {
  const candidates: string[] = [];
  if (app.isPackaged) {
    candidates.push(path.join(path.dirname(app.getPath('exe')), '.env'));
    candidates.push(path.join(app.getPath('userData'), '.env'));
  } else {
    candidates.push(path.resolve(__dirname, '../../..', '.env'));
  }

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) {
      continue;
    }
    try {
      process.loadEnvFile(envPath);
    } catch (error) {
      console.warn(`[aiolus] Failed to load ${envPath}:`, error);
    }
  }
}

function configureSessionPermissions(): void {
  const allowedPermissions = new Set(['geolocation', 'fullscreen', 'clipboard-sanitized-write']);

  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback, details) => {
      const requestingUrl = details.requestingUrl ?? '';
      callback(requestingUrl.startsWith(APP_ORIGIN) && allowedPermissions.has(permission));
    },
  );

  session.defaultSession.setPermissionCheckHandler(
    (_webContents, permission, requestingOrigin) => {
      return requestingOrigin.startsWith(APP_ORIGIN) && allowedPermissions.has(permission);
    },
  );
}

function setupMenu(): void {
  const macMenu: MenuItemConstructorOptions = {
    label: APP_NAME,
    submenu: [
      { role: 'about' },
      { type: 'separator' },
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit' },
    ],
  };

  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [macMenu] : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Aiolus on GitHub',
          click: () => {
            void shell.openExternal(GITHUB_URL);
          },
        },
        {
          label: 'Open App Data Folder',
          click: () => {
            void shell.openPath(app.getPath('userData'));
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  const { iconPath } = resolveAppPaths();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b1220' : '#f4f7fa',
    autoHideMenuBar: process.platform !== 'darwin',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      devTools: !app.isPackaged,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const webContents = mainWindow.webContents;

  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  webContents.on('will-navigate', (event, url) => {
    if (url === APP_ORIGIN || url.startsWith(`${APP_ORIGIN}/`)) {
      return;
    }
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });

  webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    dialog.showErrorBox(
      'Aiolus failed to load',
      `The local Aiolus interface could not be loaded (${errorDescription || errorCode}).`,
    );
  });

  void mainWindow.loadURL(`${APP_ORIGIN}/`);
}

async function bootstrap(): Promise<void> {
  const paths = resolveAppPaths();
  loadOptionalEnv();

  try {
    runningServer = await startAiolusServer({
      port: DESKTOP_PORT,
      host: DESKTOP_HOST,
      webDistDir: paths.webDistDir,
      dataDir: paths.dataDir,
      env: {
        ...process.env,
        NODE_ENV: app.isPackaged ? 'production' : (process.env.NODE_ENV ?? 'development'),
        LOG_LEVEL: process.env.LOG_LEVEL ?? 'warn',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isPortInUse = /EADDRINUSE/i.test(message);
    dialog.showErrorBox(
      'Aiolus could not start',
      isPortInUse
        ? `Aiolus needs local port ${DESKTOP_PORT}, but another program is already using it. Close that program and reopen Aiolus.`
        : `Aiolus could not start its local server.\n\n${message}`,
    );
    app.quit();
    return;
  }

  configureSessionPermissions();
  setupMenu();
  createWindow();
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.setName(APP_NAME);
  app.setAppUserModelId(APP_ID);

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      dialog.showErrorBox(
        'Aiolus could not start',
        error instanceof Error ? error.message : String(error),
      );
      app.quit();
    });

  app.on('activate', () => {
    if (runningServer && BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (shuttingDown || !runningServer) {
      return;
    }
    shuttingDown = true;
    event.preventDefault();
    const server = runningServer;
    runningServer = null;
    void server
      .close()
      .catch(() => undefined)
      .finally(() => {
        app.quit();
      });
  });
}
