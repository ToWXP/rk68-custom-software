const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const HID = require('node-hid');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000, height: 680, minWidth: 900, minHeight: 600,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
    titleBarStyle: 'hidden', backgroundColor: '#0a0a0f', show: false
  });
  mainWindow.loadFile('index.html');
  mainWindow.once('ready-to-show', () => mainWindow.show());
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

let hidDevice = null;
let rkCandidates = [];
let rkRgbCandidates = [];
let rkOtherCandidates = [];
let currentPath = null;
let usb = null;
let usbDevice = null;
let usbInterface = null;
let usbInterfaceNumber = null;
let connectionMode = null; // 'usb' | 'hid'

function formatUsagePage(value) {
  return value == null ? '??' : value.toString(16);
}

function logInterface(prefix, dev) {
  console.log(`${prefix}: ${dev.path} (interface=${dev.interface}, usagePage=0x${formatUsagePage(dev.usagePage)})`);
}

function deviceScore(d) {
  let score = 2;
  if (d.usagePage === 0xFFFF || d.usagePage === 0xFF00) score = 0;
  else if (d.interface === 0) score = 1;
  if (d.path && d.path.endsWith('\\KBD')) score += 1;
  return score;
}

function isRgbInterface(d) {
  return d.usagePage === 0xFFFF || d.usagePage === 0xFF00;
}

function getUsb() {
  if (usb) return usb;
  usb = require('usb');
  return usb;
}

async function openUsbDevice() {
  if (usbDevice) return { device: usbDevice, interfaceNumber: usbInterfaceNumber };
  const usbLib = getUsb();
  const devices = usbLib.getDeviceList()
    .filter(d => d.deviceDescriptor?.idVendor === 0x0c45 && d.deviceDescriptor?.idProduct === 0x8008);
  console.log(`USB devices found: ${devices.length} (0c45:8008)`);
  if (devices.length === 0) throw new Error('USB device not found (0c45:8008)');
  const device = devices[0];
  try {
    device.open();
  } catch (e) {
    console.log('USB open error:', e.message);
    throw new Error(`USB open failed: ${e.message}`);
  }
  if (typeof device.setAutoDetachKernelDriver === 'function') {
    try {
      device.setAutoDetachKernelDriver(true);
    } catch (e) {
      console.log('USB auto-detach error:', e.message);
    }
  }
  console.log(`USB interfaces: ${device.interfaces.map(i => i.interfaceNumber).join(', ') || 'none'}`);
  const iface = device.interfaces.find(i => i.interfaceNumber === 0) || device.interfaces[0];
  if (!iface) throw new Error('No USB interfaces found');
  try { iface.claim(); } catch (e) {
    console.log('USB claim error:', e.message);
    throw new Error('Failed to claim USB interface. Install WinUSB/libusbK for Interface 0.');
  }
  usbDevice = device;
  usbInterface = iface;
  usbInterfaceNumber = iface.interfaceNumber;
  console.log(`Using USB interface: ${usbInterfaceNumber}`);
  return { device: usbDevice, interfaceNumber: usbInterfaceNumber };
}

function closeUsbDevice() {
  if (!usbDevice) return;
  try { if (usbInterface) usbInterface.release(true, () => {}); } catch (e) {}
  try { usbDevice.close(); } catch (e) {}
  usbDevice = null;
  usbInterface = null;
  usbInterfaceNumber = null;
}

function openDevice(dev, label = 'Using interface') {
  if (hidDevice && currentPath === dev.path) return;
  if (hidDevice) { try { hidDevice.close(); } catch (e) {} }
  hidDevice = new HID.HID(dev.path);
  currentPath = dev.path;
  logInterface(label, dev);
}

ipcMain.handle('connect-keyboard', async () => {
  try {
    const devices = HID.devices();
    const rkDevices = devices.filter(d => d.vendorId === 0x0c45 && d.productId === 0x8008);
    if (rkDevices.length === 0) return { success: false, error: 'RK68 not found.' };
    console.log('RK68 interfaces found:');
    rkDevices.forEach((d,i) => console.log(`  [${i}] usage=0x${d.usage?.toString(16)} usagePage=0x${d.usagePage?.toString(16)} interface=${d.interface} path=${d.path}`));
    rkCandidates = [...rkDevices].sort((a, b) => deviceScore(a) - deviceScore(b));
    rkRgbCandidates = rkCandidates.filter(isRgbInterface);
    rkOtherCandidates = rkCandidates.filter(d => !isRgbInterface(d));
    try {
      await openUsbDevice();
      connectionMode = 'usb';
      return { success: true };
    } catch (e) {
      console.log('USB connect error:', e.message);
      if (rkRgbCandidates.length > 0) {
        openDevice(rkRgbCandidates[0]);
        connectionMode = 'hid';
        return { success: true };
      }
      if (rkCandidates.length > 0) {
        openDevice(rkCandidates[0]);
        connectionMode = 'hid';
        return { success: true };
      }
      return { success: false, error: e.message };
    }
  } catch (e) { return { success: false, error: e.message }; }
});

ipcMain.handle('disconnect-keyboard', async () => {
  if (hidDevice) { try { hidDevice.close(); } catch(e){} hidDevice = null; }
  rkCandidates = [];
  rkRgbCandidates = [];
  rkOtherCandidates = [];
  currentPath = null;
  closeUsbDevice();
  connectionMode = null;
  return { success: true };
});

ipcMain.handle('send-rgb', async (event, payload) => {
  const keyColors = payload && payload.keyColors ? payload.keyColors : payload;
  const totalKeys = payload && payload.totalKeys != null ? Number(payload.totalKeys) : null;
  const errors = [];
  const preferUsb = connectionMode === 'usb' || connectionMode == null;
  if (preferUsb) {
    try {
      const { device, interfaceNumber } = await openUsbDevice();
      await sendRGBProtocol((buf) => sendSetReportUsb(device, interfaceNumber, buf), keyColors, totalKeys);
      connectionMode = 'usb';
      return { success: true };
    } catch (e) {
      errors.push(`usb: ${e.message}`);
    }
  }
  if (rkRgbCandidates.length > 0 || rkCandidates.length > 0) {
    const candidates = [...rkRgbCandidates, ...rkOtherCandidates, ...rkCandidates];
    for (let i = 0; i < candidates.length; i++) {
      const dev = candidates[i];
      try {
        openDevice(dev, i === 0 ? 'Using interface' : 'Retrying interface');
        await sendRGBProtocol((buf) => sendSetReportHid(hidDevice, buf), keyColors, totalKeys);
        connectionMode = 'hid';
        return { success: true };
      } catch (e) {
        errors.push(`${dev.path}: ${e.message}`);
      }
    }
  }
  return { success: false, error: `All interfaces failed: ${errors.join(' | ')}` };
});

function sendSetReportHid(device, data64) {
  // Setup: 21 09 00 03 00 00 40 00 => feature report (type 3), report ID 0x00
  const data = Buffer.isBuffer(data64) ? data64 : Buffer.from(data64);
  const shifted = Buffer.alloc(64, 0);
  data.copy(shifted, 0, 1, 64); // treat data[0] as report ID and shift left
  const variants = [
    { label: 'id0+prefix', buf: Buffer.concat([Buffer.from([0x00]), data]) },
    { label: 'id0-noprefix', buf: data },
    { label: 'id3+prefix', buf: Buffer.concat([Buffer.from([0x03]), data]) },
    { label: 'id4+prefix+shift', buf: Buffer.concat([Buffer.from([0x04]), shifted]) },
  ];
  let lastError = null;
  for (const v of variants) {
    try { device.sendFeatureReport(v.buf); return; } catch (e1) { lastError = e1; console.log(`sendFeatureReport(${v.label}):`, e1.message); }
    try { device.write(v.buf); return; } catch (e2) { lastError = e2; console.log(`write(${v.label}):`, e2.message); }
  }
  throw new Error(lastError ? lastError.message : 'Unknown HID write error');
}

function controlTransferAsync(device, bmRequestType, bRequest, wValue, wIndex, data) {
  return new Promise((resolve, reject) => {
    device.controlTransfer(bmRequestType, bRequest, wValue, wIndex, data, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

async function sendSetReportUsb(device, interfaceNumber, data64) {
  const data = Buffer.isBuffer(data64) ? data64 : Buffer.from(data64);
  try {
    await controlTransferAsync(device, 0x21, 0x09, 0x0300, 0, data);
  } catch (e) {
    console.log('controlTransfer(if0,rid0):', e.message);
    throw e;
  }
}

async function sendRGBProtocol(sendReport, keyColors, totalKeys) {
  const init = Buffer.alloc(64, 0);
  init[0] = 0x04; init[1] = 0x20; init[7] = 0x08;
  await sendReport(init);

  const entries = Object.entries(keyColors || {})
    .map(([kc, c]) => ({ kc: parseInt(kc, 10), r: c.r, g: c.g, b: c.b }))
    .sort((a, b) => a.kc - b.kc);
  const entriesPerPacket = 16;
  let targetEntries = entries.length;
  if (Number.isFinite(totalKeys) && totalKeys > 0) {
    targetEntries = Math.ceil(totalKeys / entriesPerPacket) * entriesPerPacket;
  } else if (entries.length > 0) {
    targetEntries = Math.ceil(entries.length / entriesPerPacket) * entriesPerPacket;
  }
  while (entries.length < targetEntries) entries.push({ kc: 0, r: 0, g: 0, b: 0 });

  for (let i = 0; i < entries.length; i += entriesPerPacket) {
    const chunk = entries.slice(i, i + entriesPerPacket);
    const pkt = Buffer.alloc(64, 0);
    for (let j = 0; j < chunk.length; j++) {
      const off = j * 4;
      pkt[off] = chunk[j].kc; pkt[off+1] = chunk[j].r;
      pkt[off+2] = chunk[j].g; pkt[off+3] = chunk[j].b;
    }
    await sendReport(pkt);
  }

  for (let i = 0; i < 3; i++) await sendReport(Buffer.alloc(64, 0));

  const commit = Buffer.alloc(64, 0);
  commit[0] = 0x04; commit[1] = 0x02;
  await sendReport(commit);
}
