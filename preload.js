const { contextBridge, ipcRenderer } = require('electron');

// Экспортируем безопасный API в renderer процесс
contextBridge.exposeInMainWorld('electronAPI', {
  // Настройки
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  
  // Выбор папок и файлов
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  selectExecutable: () => ipcRenderer.invoke('select-executable'),
  
  // Сканирование
  scanFolder: (folderPath) => ipcRenderer.invoke('scan-folder', folderPath),
  cancelScan: () => ipcRenderer.invoke('cancel-scan'),
  getLastScan: () => ipcRenderer.invoke('get-last-scan'),
  
  // Открытие файлов
  openFile: (filePath, viewerPath) => ipcRenderer.invoke('open-file', filePath, viewerPath),
  
  // Прогресс сканирования
  onScanProgress: (callback) => ipcRenderer.on('scan-progress', callback),
  removeScanProgressListener: () => ipcRenderer.removeAllListeners('scan-progress')
});