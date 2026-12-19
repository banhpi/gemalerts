const { app, BrowserWindow, Tray, nativeImage, Menu, ipcMain, dialog, Notification, shell } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs').promises;
const fsSync = require('fs');
const { WindowsToaster } = require('node-notifier');

// Set AppUserModelId for Windows notifications
app.setAppUserModelId('com.gem.alerts');

let mainWindow;
let tray;

// ----- Single-instance lock: prevent duplicate trays / toasts -----
if (!app.requestSingleInstanceLock()) {
  // Another instance already owns the lock - exit this second launch.
  process.exit(0);
}
app.on('second-instance', () => {
  // A second launch was attempted; raise the existing window instead.
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

const userDataPath = app.getPath('userData');
const timersFilePath = path.join(userDataPath, 'timers.json');
const imagesDir = path.join(userDataPath, 'images');
const bossesFilePath = path.join(__dirname, 'gem_boss_timers.json');

// Debug: Log the resolved path
console.log('Resolved bosses file path:', bossesFilePath);

// Create images directory if it doesn't exist
async function createImagesDir() {
  try {
    await fs.access(imagesDir);
  } catch {
    await fs.mkdir(imagesDir, { recursive: true });
  }
}

// Resolve an OS-readable asset path (icon.ico / tray-icon.png live in extraResources when packaged)
function getAssetPath(filename) {
  return app.isPackaged ? path.join(process.resourcesPath, filename) : path.join(__dirname, filename);
}

// Resolve the on-disk snoretoast binary. child_process cannot exec from inside app.asar,
// so for packaged builds we point at the asarUnpack'd copy under app.asar.unpacked.
function getSnoretoastPath() {
  const arch = (os.arch() === 'x64') ? '64' : '86';
  const pkgRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'node-notifier')
    : path.join(__dirname, 'node_modules', 'node-notifier');
  const p = path.join(pkgRoot, 'vendor', 'snoreToast', `snoretoast-x${arch}.exe`);
  return fsSync.existsSync(p) ? p : undefined; // undefined → node-notifier default (works in dev)
}
function createWindow() {
  // Window icon: prefer icon.ico, fall back to tray-icon.png
  let winIcon = nativeImage.createFromPath(getAssetPath('icon.ico'));
  if (winIcon.isEmpty()) {
    const png = nativeImage.createFromPath(getAssetPath('tray-icon.png'));
    if (!png.isEmpty()) winIcon = png;
  }

  mainWindow = new BrowserWindow({
    width: 960,
    height: 700,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js')
    },
    autoHideMenuBar: true,
    icon: winIcon
  });
  mainWindow.setIcon(winIcon); // Explicit Win11 taskbar icon

  // Load the index.html file
  mainWindow.loadFile('index.html');

  // Stop the taskbar pulse once the user gives the window focus
  mainWindow.on('focus', () => {
    if (!mainWindow.isDestroyed()) mainWindow.flashFrame(false);
  });
}

function createTray() {
  // Create tray icon from file
  const trayIcon = nativeImage.createFromPath(getAssetPath('icon.ico'));
  
  tray = new Tray(trayIcon);
  
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show GEM Alerts',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    {
      type: 'separator'
    },
    {
      label: 'Quit',
      click: () => {
        app.isQuiting = true;
        tray.destroy();
        app.quit();
      }
    }
  ]);
  
  tray.setContextMenu(contextMenu);
  tray.setImage(trayIcon); // Explicitly set the image
  
  // Clicking the tray icon should show/focus window
  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// Load data from file or create default structure
async function loadData() {
  try {
    const data = await fs.readFile(timersFilePath, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    // If file doesn't exist or is invalid, return default structure
    const defaultData = {
      settings: {
        startMinimized: false
      },
      timers: []
    };
    await saveData(defaultData);
    return defaultData;
  }
}

// Save data to file
async function saveData(data) {
  try {
    await fs.writeFile(timersFilePath, JSON.stringify(data, null, 2));
    return true;
  } catch (error) {
    console.error('Error saving data:', error);
    return false;
  }
}

// Pick image from dialog and copy to images directory
async function pickImage() {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      filters: [
        { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }
      ],
      properties: ['openFile']
    });
    
    if (result.canceled || result.filePaths.length === 0) {
      return '';
    }
    
    const sourcePath = result.filePaths[0];
    const filename = `${Date.now()}-${path.basename(sourcePath)}`;
    const destPath = path.join(imagesDir, filename);
    
    await fs.copyFile(sourcePath, destPath);
    return `file://${destPath}`;
  } catch (error) {
    console.error('Error picking image:', error);
    return '';
  }
}

// Show native notification (icon + click-to-focus, guarded)
function showNotification(title, body) {
  try {
    // Pulse the taskbar icon so alerts are visible even when
    // Windows Focus Assist / Do Not Disturb suppresses toast banners
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(true);

    // Windows 10/11: native toast via bundled snoretoast (node-notifier).
    // The app plays its own audio, so sound is disabled on the toast.
    if (process.platform === 'win32') {
      new WindowsToaster({ withFallback: false }).notify({
        title: title,
        message: body,
        appID: 'com.gem.alerts',
        icon: getAssetPath('icon.ico'),
        sound: false,
        customPath: getSnoretoastPath()
      }, (err) => {
        if (err) console.error('Windows toast failed:', err);
      });
      return;
    }

    // Non-Windows fallback (Electron Notification)
    if (!Notification.isSupported()) {
      console.warn('Desktop notifications are not supported on this system');
      return;
    }
    const options = { title: title, body: body };
    const icoPath = getAssetPath('icon.ico');
    const pngPath = getAssetPath('tray-icon.png');
    options.icon = fsSync.existsSync(icoPath) ? icoPath : pngPath;
    const notification = new Notification(options);
    notification.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
    notification.show();
  } catch (error) {
    console.error('Failed to show notification:', error);
  }
}

// Load boss data from file
async function loadBossData() {
  try {
    console.log('Attempting to read boss data file at:', bossesFilePath);
    const data = await fs.readFile(bossesFilePath, 'utf8');
    console.log('Successfully read boss data file');
    return JSON.parse(data);
  } catch (error) {
    console.error('Error loading boss data:', error);
    throw error;
  }
}

app.whenReady().then(async () => {
  await createImagesDir();
  createWindow();
  createTray();
  
  // Handle window close event
  mainWindow.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
});

// IPC handlers
ipcMain.handle('load-data', loadData);
ipcMain.handle('save-data', (_, data) => saveData(data));
ipcMain.handle('pick-image', pickImage);
ipcMain.handle('show-notification', (_, title, body) => showNotification(title, body));
ipcMain.handle('load-boss-data', loadBossData);
ipcMain.handle('open-external', (_, url) => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false;
    return shell.openExternal(parsed.toString());
  } catch (error) {
    console.error('Refused to open invalid external URL:', error);
    return false;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
