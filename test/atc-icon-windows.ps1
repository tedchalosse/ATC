param(
  [Parameter(Mandatory=$true)][string]$ExpectedIcon,
  [string]$Installer,
  [string]$InstalledExe,
  [string]$OldExe,
  [string]$Uninstaller,
  [long]$WindowHandle = 0,
  [string]$CaptureDirectory
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class LatIconNative {
  [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern uint ExtractIconEx(string file, int index, IntPtr[] large, IntPtr[] small, uint count);
  [DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr hIcon);
  [DllImport("user32.dll", EntryPoint="PrivateExtractIconsW", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern uint PrivateExtractIcons(string file,int index,int x,int y,IntPtr[] icons,uint[] ids,uint count,uint flags);
  public delegate bool EnumNames(IntPtr module,IntPtr type,IntPtr name,IntPtr param);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] public static extern IntPtr LoadLibraryEx(string file,IntPtr reserved,uint flags);
  [DllImport("kernel32.dll")] public static extern bool FreeLibrary(IntPtr module);
  [DllImport("kernel32.dll",EntryPoint="EnumResourceNamesW")] public static extern bool EnumResourceNames(IntPtr module,IntPtr type,EnumNames callback,IntPtr param);
  [DllImport("kernel32.dll",EntryPoint="FindResourceW")] public static extern IntPtr FindResource(IntPtr module,IntPtr name,IntPtr type);
  [DllImport("kernel32.dll")] public static extern IntPtr LoadResource(IntPtr module,IntPtr resource);
  [DllImport("kernel32.dll")] public static extern IntPtr LockResource(IntPtr resource);
  [DllImport("kernel32.dll")] public static extern uint SizeofResource(IntPtr module,IntPtr resource);
  [DllImport("user32.dll")] public static extern int LookupIconIdFromDirectoryEx(IntPtr bits,bool icon,int width,int height,uint flags);
  [DllImport("user32.dll")] public static extern IntPtr CreateIconFromResourceEx(IntPtr bits,uint size,bool icon,uint version,int width,int height,uint flags);
  public static IntPtr ReadPEIcon(string file,int size) {
    IntPtr result=IntPtr.Zero,module=LoadLibraryEx(file,IntPtr.Zero,0x22);
    if(module==IntPtr.Zero)return result;
    try {
      EnumNames cb=(m,t,n,p)=>{
        IntPtr g=FindResource(m,n,(IntPtr)14);
        if(g==IntPtr.Zero)return true;
        IntPtr group=LockResource(LoadResource(m,g));
        if(group==IntPtr.Zero)return true;
        int id=LookupIconIdFromDirectoryEx(group,true,size,size,0);
        if(id<=0)return true;
        IntPtr r=FindResource(m,(IntPtr)id,(IntPtr)3);
        if(r==IntPtr.Zero)return true;
        IntPtr data=LockResource(LoadResource(m,r));uint len=SizeofResource(m,r);
        if(data==IntPtr.Zero||len==0)return true;
        result=CreateIconFromResourceEx(data,len,true,0x30000,size,size,0);
        return result==IntPtr.Zero;
      };
      EnumResourceNames(module,(IntPtr)14,cb,IntPtr.Zero);GC.KeepAlive(cb);return result;
    }finally{FreeLibrary(module);}
  }
  [DllImport("user32.dll", EntryPoint="SendMessageW")] public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", EntryPoint="GetClassLongPtrW")] public static extern IntPtr GetClassLongPtr(IntPtr hwnd, int index);
}
"@
function Copy-Icon([IntPtr]$h) {
  if ($h -eq [IntPtr]::Zero) { throw 'Windows returned no icon handle' }
  $icon = [System.Drawing.Icon]::FromHandle($h)
  try { return $icon.ToBitmap() } finally { $icon.Dispose() }
}
function Read-Icons([string]$Path) {
  $resolved=(Resolve-Path $Path).Path
  $large = New-Object IntPtr[] 1
  $small = New-Object IntPtr[] 1
  $got = [LatIconNative]::ExtractIconEx($resolved,0,$large,$small,1)
  $method='ExtractIconEx'
  if ($got -ne 1 -or $large[0] -eq [IntPtr]::Zero -or $small[0] -eq [IntPtr]::Zero) {
    foreach($h in @($large[0],$small[0])){if($h -ne [IntPtr]::Zero){[void][LatIconNative]::DestroyIcon($h)}}
    $large[0]=[IntPtr]::Zero;$small[0]=[IntPtr]::Zero
    $ids=New-Object UInt32[] 1
    [void][LatIconNative]::PrivateExtractIcons($resolved,0,32,32,$large,$ids,1,0)
    [void][LatIconNative]::PrivateExtractIcons($resolved,0,16,16,$small,$ids,1,0)
    $method='PrivateExtractIcons 32/16'
  }
  if($large[0] -eq [IntPtr]::Zero -or $small[0] -eq [IntPtr]::Zero){
    foreach($h in @($large[0],$small[0])){if($h -ne [IntPtr]::Zero){[void][LatIconNative]::DestroyIcon($h)}}
    # Read actual RT_GROUP_ICON / RT_ICON data, never a generic file-type icon.
    $large[0]=[LatIconNative]::ReadPEIcon($resolved,32)
    $small[0]=[LatIconNative]::ReadPEIcon($resolved,16)
    $method='direct PE RT_GROUP_ICON / RT_ICON'
  }
  if($large[0] -eq [IntPtr]::Zero -or $small[0] -eq [IntPtr]::Zero){throw "Windows cannot extract both sizes: $Path (method $method)"}
  Write-Host "Extracted $Path via $method"
  try { return @{large=(Copy-Icon $large[0]);small=(Copy-Icon $small[0])} }
  finally { [void][LatIconNative]::DestroyIcon($large[0]);[void][LatIconNative]::DestroyIcon($small[0]) }
}
function Compare-Icons($actual,$expected,[string]$label,[double]$limit) {
  $ref = $expected
  if ($actual.Width -ne $expected.Width -or $actual.Height -ne $expected.Height) {
    $ref = [System.Drawing.Bitmap]::new($expected,$actual.Width,$actual.Height)
  }
  $sum = 0.0
  $cyan=0;$red=0;$white=0
  for($y=0;$y -lt $actual.Height;$y++){
    for($x=0;$x -lt $actual.Width;$x++){
      $a=$actual.GetPixel($x,$y);$b=$ref.GetPixel($x,$y)
      # Transparency-aware comparison against a dark taskbar.
      $aa=$a.A/255.0;$ba=$b.A/255.0
      $sum += [Math]::Abs(($a.R*$aa+20*(1-$aa))-($b.R*$ba+20*(1-$ba)))
      $sum += [Math]::Abs(($a.G*$aa+30*(1-$aa))-($b.G*$ba+30*(1-$ba)))
      $sum += [Math]::Abs(($a.B*$aa+44*(1-$aa))-($b.B*$ba+44*(1-$ba)))
      if($a.A -gt 100 -and $a.R -gt 180 -and $a.G -lt 145 -and $a.B -lt 180){$red++}
      if($a.A -gt 100 -and $a.G -gt 125 -and $a.B -gt 145 -and $a.R -lt 150){$cyan++}
      if($a.A -gt 100 -and $a.R -gt 185 -and $a.G -gt 185 -and $a.B -gt 185){$white++}
    }
  }
  $mae=$sum/($actual.Width*$actual.Height*3)
  if($ref -ne $expected){$ref.Dispose()}
  Write-Host ("{0}: {1}x{2}, pixel MAE {3:N2}, red={4} cyan={5} white={6}" -f $label,$actual.Width,$actual.Height,$mae,$red,$cyan,$white)
  if($mae -gt $limit -or $red -lt 1 -or $cyan -lt 1 -or $white -lt 1){throw "Icon mismatch: $label"}
  if($CaptureDirectory){New-Item -ItemType Directory -Force $CaptureDirectory | Out-Null;$actual.Save((Join-Path $CaptureDirectory "$label.png"),[System.Drawing.Imaging.ImageFormat]::Png)}
}
$expected=Read-Icons $ExpectedIcon
if($WindowHandle -ne 0){
  $hwnd=[IntPtr]$WindowHandle
  $big=[LatIconNative]::SendMessage($hwnd,0x7f,[IntPtr]1,[IntPtr]::Zero)
  if($big -eq [IntPtr]::Zero){$big=[LatIconNative]::GetClassLongPtr($hwnd,-14)}
  $small=[LatIconNative]::SendMessage($hwnd,0x7f,[IntPtr]0,[IntPtr]::Zero)
  if($small -eq [IntPtr]::Zero){$small=[LatIconNative]::SendMessage($hwnd,0x7f,[IntPtr]2,[IntPtr]::Zero)}
  if($small -eq [IntPtr]::Zero){$small=[LatIconNative]::GetClassLongPtr($hwnd,-34)}
  Compare-Icons (Copy-Icon $big) $expected.large 'window-large' 35
  if($small -eq [IntPtr]::Zero){Compare-Icons (Copy-Icon $big) $expected.small 'window-icon-small-fallback' 35}else{Compare-Icons (Copy-Icon $small) $expected.small 'window-small' 35}
}
foreach($entry in @(@{path=$Installer;label='installer'},@{path=$InstalledExe;label='installed-exe'},@{path=$Uninstaller;label='uninstaller'})){
  if(!$entry.path){continue}
  $icons=Read-Icons $entry.path
  Compare-Icons $icons.large $expected.large ($entry.label+'-large') 12
  Compare-Icons $icons.small $expected.small ($entry.label+'-small') 12
}
if($OldExe){
  $old=Read-Icons $OldExe
  # The old image must not match the new icon at taskbar sizes.
  $different=$false
  try { Compare-Icons $old.large $expected.large 'old-exe' 12 } catch {$different=$true;Write-Host 'Old executable visibly differs from new ATC icon'}
  if(!$different){throw 'Old icon unexpectedly identical'}
}
