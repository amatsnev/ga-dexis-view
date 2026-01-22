const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const iconv = require('iconv-lite');

// Глобальные переменные
let mainWindow;
let scanAbortController = null;

// Путь к файлу настроек
const settingsPath = path.join(app.getPath('userData'), 'settings.json');

// Загрузка настроек
function loadSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      // Установка значений по умолчанию, если они отсутствуют
      return {
        scanFolder: settings.scanFolder || '',
        dexViewerPath: settings.dexViewerPath || 'C:\\\\Program Files (x86)\\\\DEXIS\\\\dexview.exe',
        lastScan: settings.lastScan || []
      };
    } else {
      // Создание файла с настройками по умолчанию
      const defaultSettings = {
        scanFolder: '',
        dexViewerPath: 'C:\\\\Program Files (x86)\\\\DEXIS\\\\dexview.exe',
        lastScan: []
      };
      saveSettings(defaultSettings);
      return defaultSettings;
    }
  } catch (error) {
    console.error('Ошибка загрузки настроек:', error);
    return {
      scanFolder: '',
      dexViewerPath: 'C:\\\\Program Files (x86)\\\\DEXIS\\\\dexview.exe',
      lastScan: []
    };
  }
}

// Сохранение настроек
function saveSettings(settings) {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch (error) {
    console.error('Ошибка сохранения настроек:', error);
  }
}

// Функция для создания окна
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow.loadFile('index.html');
  
  // Открытие DevTools для разработки
  // mainWindow.webContents.openDevTools();
}

// Обработчики IPC
ipcMain.handle('load-settings', async () => {
  return loadSettings();
});

ipcMain.handle('save-settings', async (event, settings) => {
  saveSettings(settings);
});

ipcMain.handle('select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  });
  return result.filePaths.length > 0 ? result.filePaths[0] : null;
});

ipcMain.handle('select-executable', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    filters: [{ name: 'Executable', extensions: ['exe'] }],
    properties: ['openFile']
  });
  return result.filePaths.length > 0 ? result.filePaths[0] : null;
});

// Функция рекурсивного сканирования папки
async function scanFolder(folderPath, onProgress) {
  const results = [];
  let totalFiles = 0;
  let scannedFiles = 0;

  // Подсчет общего количества файлов для сканирования
  function countFiles(dir) {
    const items = fs.readdirSync(dir);
    for (const item of items) {
      const fullPath = path.join(dir, item);
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        countFiles(fullPath);
      } else if (path.extname(item).toLowerCase() === '.inf') {
        totalFiles++;
      }
    }
  }

  countFiles(folderPath);

  // Рекурсивная функция сканирования
  async function scanDir(dir) {
    if (scanAbortController && scanAbortController.signal.aborted) {
      throw new Error('Сканирование прервано пользователем');
    }

    const items = fs.readdirSync(dir);
    for (const item of items) {
      const fullPath = path.join(dir, item);
      const stat = fs.statSync(fullPath);

      if (stat.isDirectory()) {
        await scanDir(fullPath);
      } else if (path.extname(item).toLowerCase() === '.inf') {
        // Парсинг .inf файла
        const infContent = fs.readFileSync(fullPath);
        const folderPath = path.dirname(fullPath);
        const parsedData = parseInfFile(infContent, folderPath);

        if (parsedData) {
          results.push(parsedData);
        }

        scannedFiles++;
        if (onProgress) {
          onProgress(Math.round((scannedFiles / totalFiles) * 100));

          // Добавляем небольшую задержку, чтобы интерфейс не подвисал
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
    }
  }

  await scanDir(folderPath);
  return results;
}

// Функция парсинга .inf файла
function parseInfFile(content, folderPath) {
  try {
    // Преобразуем содержимое файла из ANSI в UTF-8
    const ansiContent = iconv.decode(Buffer.from(content, 'binary'), 'win1251');
    const lines = ansiContent.split('\n');

    // Ищем строку с ФИО и датой рождения
    let patientInfo = '';
    for (const line of lines) {
      if (line.trim().length > 0 && !line.includes('=')) {
        patientInfo = line.trim();
        break;
      }
    }

    // Извлекаем данные из строки
    const infoParts = patientInfo.split('*');
    if (infoParts.length < 2) return null;

    const namePart = infoParts[0].trim(); // ФИО
    const dateAndPn = infoParts[1].trim(); // дата и номер

    // Разделяем дату и номер пациента
    const datePnMatch = dateAndPn.match(/(.+)\s*\((.+)\)/);
    if (!datePnMatch) return null;

    const birthDate = datePnMatch[1].trim();
    const patientNumber = datePnMatch[2].trim();

    // Извлекаем остальные поля
    let lastName = '', firstName = '', middleName = '';
    for (const line of lines) {
      const trimmedLine = line.trim();
      if (trimmedLine.startsWith('LN=')) {
        lastName = trimmedLine.substring(3).trim();
      } else if (trimmedLine.startsWith('FN=')) {
        firstName = trimmedLine.substring(3).trim();
      } else if (trimmedLine.startsWith('MI=')) {
        middleName = trimmedLine.substring(3).trim();
      }
    }

    // Собираем полное имя
    const fullName = `${lastName} ${firstName} ${middleName}`.trim();

    // Находим связанные .dex и .dcm файлы в той же папке
    const filesInFolder = fs.readdirSync(folderPath);
    const relatedFiles = filesInFolder.filter(file => {
      const ext = path.extname(file).toLowerCase();
      return ext === '.dex' || ext === '.dcm';
    }).map(file => {
      // Убедимся, что путь к файлу корректно формируется
      const fullPath = path.join(folderPath, file);
      // Очищаем путь от управляющих символов, но оставляем разрешенные символы в путях
      const cleanPath = fullPath.replace(/[^\x20-\x7E\\\/:.-]/g, '');
      return cleanPath;
    });

    return {
      desc: `${fullName} *${birthDate} (${patientNumber})`,
      patientNumber,
      birthDate,
      fullName,
      folderPath,
      files: relatedFiles,
      fileCount: relatedFiles.length
    };
  } catch (error) {
    console.error('Ошибка парсинга .inf файла:', error);
    return null;
  }
}

// Обработчик сканирования
ipcMain.handle('scan-folder', async (event, folderPath) => {
  scanAbortController = new AbortController();

  try {
    const results = await scanFolder(folderPath, (progress) => {
      event.sender.send('scan-progress', progress);
    });

    // Сохраняем результаты в настройках
    const settings = loadSettings();
    settings.lastScan = results;
    saveSettings(settings);

    return results;
  } catch (error) {
    if (error.message === 'Сканирование прервано пользователем') {
      throw error; // Перебрасываем ошибку, чтобы обработать в renderer
    }
    console.error('Ошибка сканирования:', error);
    throw error;
  } finally {
    scanAbortController = null;
  }
});

// Обработчик отмены сканирования
ipcMain.handle('cancel-scan', async () => {
  if (scanAbortController) {
    scanAbortController.abort();
  }
});

// Обработчик открытия файла
ipcMain.handle('open-file', async (event, filePath, viewerPath) => {
  return new Promise((resolve, reject) => {
    try {
      // Нормализуем пути для Windows
      const normalizedFilePath = filePath.replace(/\\\\/g, '\\');
      const normalizedViewerPath = viewerPath.replace(/\\\\/g, '\\');

      // Очищаем путь от потенциальных нулевых байтов и других проблемных символов
      const cleanFilePath = normalizedFilePath.replace(/\0/g, '').trim();
      const cleanViewerPath = normalizedViewerPath.replace(/\0/g, '').trim();

      // Проверяем, что пути не пустые
      if (!cleanFilePath || !cleanViewerPath) {
        throw new Error('Пустой путь к файлу или к просмотчику');
      }

      const process = spawn(cleanViewerPath, [cleanFilePath], {
        detached: true,
        stdio: 'ignore'
      });

      process.on('error', (error) => {
        reject(error);
      });

      process.unref(); // Отсоединяем процесс, чтобы приложение могло закрыться

      resolve(true);
    } catch (error) {
      console.error('Ошибка при открытии файла:', error);
      reject(error);
    }
  });
});

// Обработчик получения последнего сканирования
ipcMain.handle('get-last-scan', async () => {
  const settings = loadSettings();
  return settings.lastScan;
});

// Запуск приложения
app.whenReady().then(() => {
  createWindow();

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', function () {
  if (process.platform !== 'darwin') app.quit();
});