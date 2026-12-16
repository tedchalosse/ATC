'use strict';
// Horaires bloc publiés pour décembre 2026. Heures converties en UTC.
const fs = require('node:fs');
const path = require('node:path');
const { importCsv, mergeFlights } = require('../real-schedule');
const everyDay = Array.from({length:31}, (_, i) => i+1);
const rows = [
  ['AFR1680','LFPG','EGLL','06:25','07:55','BCS3',everyDay],
  ['AFR1280','LFPG','EGLL','15:10','16:35','BCS3',everyDay],
  ['AFR1380','LFPG','EGLL','20:00','21:25','BCS3',everyDay],
  ['AFR1281','EGLL','LFPG','17:35','18:55','BCS3',everyDay],
  ['BAW300','EGLL','LFPG','06:20','07:45','A20N',[6,13,27]],
  ['BAW300','EGLL','LFPG','06:20','07:45','A320',[20]],
  ['BAW302','EGLL','LFPG','06:55','08:20','A320',[2,5,9,12,16,19,23,26]],
  ['BAW322','EGLL','LFPG','21:00','22:15','A21N',[6,11,13,18]],
  ['BAW322','EGLL','LFPG','20:25','21:40','A21N',[7,14,21,28]],
  ['AFR7400','LFPG','LFBO','06:20','07:45','A321',[10,15,16,17]],
  ['AFR7400','LFPG','LFBO','06:20','07:45','A320',[11,14,18,19]],
  ['AFR7406','LFPG','LFBO','09:50','11:10','A320',[6,13,20,24,27]],
  ['AFR7406','LFPG','LFBO','09:50','11:10','BCS3',[1,2,3,4,5,7,8,9,10,11,12,14,15,16,17,19,21,22,23,25,26,28,29,30,31]],
  ['AFR7408','LFPG','LFBO','11:45','13:00','A320',[6,13]],
  ['AFR7408','LFPG','LFBO','11:20','12:35','A320',[9,14,16,21]],
  ['AFR7405','LFBO','LFPG','10:30','12:05','A321',[6,7,13,14]],
  ['AFR7405','LFBO','LFPG','10:30','12:05','A320',[4,8,11,15,18]],
  ['AFR7417','LFBO','LFPG','19:45','21:10','A320',[7,8,13,14,16,20,21,22,23,25,27,28,29,30,31]],
  ['AFR7417','LFBO','LFPG','19:45','21:10','A321',[10,11,17,18]],
  ['TOM1172','EGPF','GCTS','09:35','14:20','B38M',[7,14,21,28]],
  ['TOM1173','GCTS','EGPF','15:20','19:55','B38M',[7,14,21,28]],
  ['TOM1572','EGPF','GCTS','09:15','14:00','B38M',[4,11,18,25]],
  ['TOM1573','GCTS','EGPF','15:10','19:45','B38M',[11,18,25]],
  ['EXS175','EGPF','GCTS','08:55','13:40','A21N',[6,13,20]],
  ['EXS175','EGPF','GCTS','08:45','13:30','A21N',[1,4,8,11,15,18,22,27,29]],
  ['EXS176','GCTS','EGPF','14:30','19:20','A21N',[1,4,6,8,11,13,15,18,20,22,27,29]],
  ['EXS180','GCTS','EGPF','14:30','19:20','A21N',[2,9,16,23,30]],
  ['EZY3113','EGPF','GCTS','11:35','16:30','A320',[2,9,16,23,30]],
  ['EZY3113','EGPF','GCTS','15:15','20:10','A320',[5,12,19,26]]
];
const date = day => '2026-12-' + String(day).padStart(2,'0');
const csv = ['callsign,origin,destination,departure_utc,arrival_utc,aircraft_type', ...rows.flatMap(
  ([cs,from,to,dep,arr,type,days]) => days.map(day => [cs,from,to,`${date(day)}T${dep}:00Z`,`${date(day)}T${arr}:00Z`,type].join(','))
)].join('\n');
const manchester = fs.readFileSync(path.join(__dirname, 'horaires-manchester.csv'), 'utf8');
module.exports = mergeFlights(importCsv(csv), importCsv(manchester));
