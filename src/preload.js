'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  radioBackground: () => ipcRenderer.invoke('radio-background'),
  weatherRadar: (range) => ipcRenderer.invoke('weather-radar', range),
  state: () => ipcRenderer.invoke('state'),
  airportMap: icao => ipcRenderer.invoke('airport-map', icao),
  airportPhoto: icao => ipcRenderer.invoke('airport-photo', icao),
  loadPlan: () => ipcRenderer.invoke('load-plan'),
  resendMap: () => ipcRenderer.invoke('map-resend'),
  setRunwayChoice: (role, flight, choice) => ipcRenderer.invoke('runway-choice', role, flight, choice),
  setSid: (id, rwy) => ipcRenderer.invoke('departure-sid', id, rwy),
  say: (text, intent, byVoice, scope) => ipcRenderer.invoke('say', text, intent, !!byVoice, scope),
  listen: (wav,scope) => ipcRenderer.invoke('listen', wav,scope),
  resync: () => ipcRenderer.invoke('resync'),
  cancelFlight: () => ipcRenderer.invoke('cancel-flight'),
  atis: (which) => ipcRenderer.invoke('atis', which),
  models: () => ipcRenderer.invoke('models'),
  importSchedule: () => ipcRenderer.invoke('import-schedule'),
  fetchSchedule: args => ipcRenderer.invoke('fetch-schedule', args),
  browse: () => ipcRenderer.invoke('browse'),
  openLog: () => ipcRenderer.invoke('open-log'),
  save: (s) => ipcRenderer.invoke('save', s),
  terminalBurst: activate => ipcRenderer.invoke('terminal-burst',activate),
  aeroDataBoxTest: icao => ipcRenderer.invoke('aerodatabox-test', icao),
  voiceTest: () => ipcRenderer.invoke('voice-test'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onTx: (cb) => ipcRenderer.on('tx', (_e, s) => cb(s)),
  clearanceAudioEnd: (id, result) => ipcRenderer.send('clearance-audio-end', id, result),
  onUpdate: (cb) => ipcRenderer.on('update', (_e, s) => cb(s))
});
