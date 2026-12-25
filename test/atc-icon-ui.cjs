'use strict';
const {app,BrowserWindow,nativeImage}=require('electron'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const root=path.join(__dirname,'..'),png=path.join(root,'build-res','icon.png'),ico=path.join(root,'build-res','icon.ico');
const config=require('../package.json');
assert.equal(config.build.appId,'fr.lesailestricolores.atc');assert.equal(config.build.win.icon,'build-res/icon.ico');
const source=fs.readFileSync(path.join(root,'src','main.js'),'utf8');
assert(source.includes("app.setAppUserModelId('fr.lesailestricolores.atc')"));
assert(source.includes("icon: path.join(__dirname, '..', 'build-res', 'icon.png')"));
const bytes=fs.readFileSync(ico);assert.equal(bytes.readUInt16LE(0),0);assert.equal(bytes.readUInt16LE(2),1);
const sizes=[];for(let i=0;i<bytes.readUInt16LE(4);i++){
 const off=6+i*16,n=bytes[off]||256,m=bytes[off+1]||256,len=bytes.readUInt32LE(off+8),start=bytes.readUInt32LE(off+12);
 assert.equal(n,m);assert.equal(bytes.readUInt16LE(off+6),32);assert(start+len<=bytes.length);if(n===256){assert.equal(bytes.subarray(start,start+8).toString('hex'),'89504e470d0a1a0a');assert.equal(bytes.readUInt32BE(start+16),n);assert.equal(bytes.readUInt32BE(start+20),n);}
 else{assert.equal(bytes.readUInt32LE(start),40);assert.equal(bytes.readInt32LE(start+4),n);assert.equal(bytes.readInt32LE(start+8),n*2);assert.equal(bytes.readUInt16LE(start+14),32);}sizes.push(n);
}
assert.deepEqual(sizes,[16,20,24,32,40,48,64,96,128,256]);
app.whenReady().then(async()=>{
 app.setAppUserModelId(config.build.appId);
 const icon=nativeImage.createFromPath(png);assert(!icon.isEmpty());assert.deepEqual(icon.getSize(),{width:256,height:256});
 const win=new BrowserWindow({width:700,height:400,show:false,icon:png,webPreferences:{contextIsolation:true}});
 await win.loadURL('data:text/html,<title>LAT ATC Icon test</title><body>Fixture native Windows icon</body>');win.showInactive();
 await new Promise(r=>setTimeout(r,200));
 const h=win.getNativeWindowHandle(),id=process.arch==='x64'?h.readBigUInt64LE(0).toString():String(h.readUInt32LE(0));
 const out=await promisify(execFile)('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'atc-icon-windows.ps1'),'-ExpectedIcon',ico,'-WindowHandle',id,'-CaptureDirectory',path.join(root,'dist','preview-icon')],{encoding:'utf8',timeout:20000});
 console.log(out.stdout);if(out.stderr)console.log(out.stderr);
 win.destroy();app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
