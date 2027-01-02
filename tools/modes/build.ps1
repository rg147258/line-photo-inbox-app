param([string]$Work,[string]$Service,[string]$Payload,[string]$Bundle,[string]$WindowsZip)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path "$PSScriptRoot/../..").Path
if(!$Work){$Work=Join-Path ([IO.Path]::GetTempPath()) ("line-photo-inbox-modes-"+[guid]::NewGuid().ToString('N'))}
if(($Service -or $Payload -or $Bundle) -and !($Service -and $Payload -and $Bundle)){throw 'Specify Service, Payload and Bundle together.'}
if($WindowsZip -and !$Bundle){throw 'WindowsZip requires a complete Bundle.'}
$Work=(New-Item -ItemType Directory -Path $Work -ErrorAction Stop).FullName
$version=(Get-Content -Raw -Encoding utf8 "$repo/package.json"|ConvertFrom-Json).version
$systemFile='fixture.exe'
$systemHash='fixture'
$loginHash='fixture'
$notice='使用前須知.txt'
$guide='LINE拍照收件小幫手_教學.pdf'
$docs=@('LICENSE','LICENSE-SCOPE.md','LICENSE-MIT.txt','NOTICE','THIRD-PARTY.md',$notice)
$csc="$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$common=@('/nologo','/codepage:65001','/platform:x64','/optimize+','/reference:System.IO.Compression.dll','/reference:System.Web.Extensions.dll',"/win32icon:$repo\photo-inbox\assets\app.ico","$Work\Pins.cs","$PSScriptRoot\Choose.cs","$PSScriptRoot\LoginUpdate.cs","$PSScriptRoot\LoginUpdateFiles.cs")
function Write-Pins {
  if($version -cnotmatch '\A(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\z' -or $version.Length -gt 96){throw 'Invalid chooser version.'}
  $pins='internal static class ModePins {internal const string Version="'+$version+'",SystemFile="'+$systemFile+'",SystemHash="'+$systemHash+'",LoginHash="'+$loginHash+'";}'
  [IO.File]::WriteAllText("$Work/Pins.cs",$pins)
}
if($Service){
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $Bundle=(New-Item -ItemType Directory -Path $Bundle -ErrorAction Stop).FullName
  $src=Join-Path $Work 'base'
  [IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path $Payload).Path,$src)
  $entry=(Get-Item -LiteralPath $Service)
  $systemFile=$entry.Name
  if($systemFile -notmatch '^LINEPhotoInbox-\d+\.\d+\.\d+-Setup\.exe$'){throw 'standard service only'}
  $systemHash=(Get-FileHash -LiteralPath $Service).Hash
  Copy-Item -LiteralPath $Service -Destination $Bundle
  $staging=(New-Item -ItemType Directory "$Work/stage").FullName
  $runtime=Join-Path $staging 'Runtime'
  Copy-Item -LiteralPath "$src/electron" -Destination $runtime -Recurse
  Rename-Item -LiteralPath "$runtime/electron.exe" -NewName 'Inbox.exe'
  $app=Join-Path $runtime 'resources/app'
  if(Test-Path $app){throw 'occupied'}
  Copy-Item -LiteralPath "$src/app" -Destination $app -Recurse
  Copy-Item -LiteralPath "$src/cloudflared.exe" -Destination $runtime
  $package=Get-Content -Raw -Encoding utf8 "$app/package.json"|ConvertFrom-Json
  $version=$package.version
  if($package.photoInboxLayout -or $systemFile -ne "LINEPhotoInbox-$version-Setup.exe"){throw 'version or layout'}
  $package | Add-Member -Name main -MemberType NoteProperty -Value 'photo-inbox/desktop/main.mjs' -Force
  $package | Add-Member -Name photoInboxLogin -MemberType NoteProperty -Value $true
  Write-Pins
  & $csc /target:winexe /main:LoginOnlineUpdate "/out:$runtime\LoginUpdate.exe" @common "$PSScriptRoot\LoginOnlineUpdate.cs"
  if($LASTEXITCODE){throw 'login update helper compile failed'}
  $helperHash=(Get-FileHash -LiteralPath "$runtime/LoginUpdate.exe").Hash.ToLowerInvariant()
  $package | Add-Member -Name loginUpdateSha256 -MemberType NoteProperty -Value $helperHash
  [IO.File]::WriteAllText("$app/package.json",($package|ConvertTo-Json -Depth 24),[Text.UTF8Encoding]::new($false))
  $tutorial=(New-Item -ItemType Directory "$app/docs/photo-inbox/tutorial").FullName
  Copy-Item -LiteralPath "$src/$guide" -Destination $tutorial
  foreach($file in ($docs+@('third-party',$guide))){
    $original=if(Test-Path -LiteralPath "$src/$file"){"$src/$file"}elseif($file -eq $notice){"$repo/photo-inbox/installer/$notice"}else{"$repo/$file"}
    Copy-Item -LiteralPath $original -Destination $Bundle -Recurse
    if($file -ne $guide){Copy-Item -LiteralPath $original -Destination "$app/$file" -Recurse}
  }
  Copy-Item -LiteralPath "$Bundle/$notice" -Destination "$app/photo-inbox/installer/$notice" -Force
  [IO.Compression.ZipFile]::CreateFromDirectory($staging,"$Bundle/Login.zip",[IO.Compression.CompressionLevel]::Optimal,$false)
  $loginHash=(Get-FileHash "$Bundle/Login.zip").Hash
  $releaseFile="LINEPhotoInbox-$version-Login.zip"
  [IO.File]::Copy("$Bundle/Login.zip","$Bundle/$releaseFile",$false)
  $tree=@(Get-ChildItem -LiteralPath $runtime -Recurse -Force)
  $expanded=($tree | Where-Object {!$_.PSIsContainer} | Measure-Object -Property Length -Sum).Sum
  $receipt=[ordered]@{kind='login';version=$version;filename=$releaseFile;size=(Get-Item -LiteralPath "$Bundle/$releaseFile").Length;sha256=$loginHash.ToLowerInvariant();expandedBytes=[long]$expanded;entries=$tree.Count+1}
  [IO.File]::WriteAllText("$Bundle/login-build-$version.json",($receipt|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
}
Write-Pins
if(!$Service){
  & $csc /target:winexe /main:LoginOnlineUpdate "/out:$Work\LoginUpdate.exe" @common "$PSScriptRoot\LoginOnlineUpdate.cs"
  if($LASTEXITCODE){throw 'login update helper compile failed'}
}
& $csc /target:exe /main:ModeTests "/out:$Work\Verify.exe" @common "$PSScriptRoot\Verify.cs"
if($LASTEXITCODE){throw 'verification compile failed'}
if($Service){
  & $csc /target:winexe /main:Choose "/out:$Bundle\Choose.exe" @common
  if($LASTEXITCODE){throw 'chooser compile failed'}
  & "$Work\Verify.exe" $Work $Bundle
}else{
  & "$Work\Verify.exe" $Work
}
if($LASTEXITCODE){throw 'verification failed'}
if($Service){
  $licenses=@(Get-ChildItem -LiteralPath "$staging/Runtime/resources/app/third-party" -File -Recurse)
  foreach($pattern in @('node-v*-LICENSE.txt','cloudflared-*-LICENSE.txt')){
    if(!($licenses|Where-Object Name -Like $pattern)){throw "Missing third-party license: $pattern"}
  }
  $licensePaths=@($licenses|ForEach-Object {'third-party/'+$_.FullName.Substring("$app\third-party\".Length).Replace('\','/')})
  foreach($file in ($docs+$licensePaths+@($guide,'Login.zip','Choose.exe',$systemFile,$releaseFile,"login-build-$version.json"))){
    if(!(Test-Path -LiteralPath "$Bundle/$file" -PathType Leaf)){throw "Missing bundle file: $file"}
  }
  $required=@('Runtime/Inbox.exe','Runtime/LoginUpdate.exe','Runtime/cloudflared.exe','Runtime/resources/app/package.json',
    'Runtime/resources/app/photo-inbox/desktop/main.mjs','Runtime/resources/app/photo-inbox/desktop/login-update-ready.mjs',
    'Runtime/resources/app/photo-inbox/desktop/index.html','Runtime/resources/app/photo-inbox/desktop/preload.cjs',
    'Runtime/resources/app/photo-inbox/version.mjs',"Runtime/resources/app/photo-inbox/installer/$notice",
    "Runtime/resources/app/docs/photo-inbox/tutorial/$guide")
  $required+=@(($docs+$licensePaths)|ForEach-Object {"Runtime/resources/app/$_"})
  $zip=[IO.Compression.ZipFile]::OpenRead("$Bundle/Login.zip")
  try{
    $entries=@($zip.Entries|ForEach-Object {$_.FullName.Replace('\','/')})
    foreach($file in $required){
      if($entries -cnotcontains $file){throw "Missing Login.zip file: $file"}
    }
  }finally{$zip.Dispose()}
  Write-Output "Verified bundle and Login.zip: $Bundle"
  if($WindowsZip){
    . "$PSScriptRoot/windows-release-zip.ps1"
    $requiredFiles=$docs+$licensePaths+@($guide,'Login.zip','Choose.exe',$systemFile)
    New-WindowsReleaseZip -Archive $WindowsZip -Bundle $Bundle -UpdateName $releaseFile `
      -ReceiptName "login-build-$version.json" -RequiredFiles $requiredFiles
    Write-Output "Verified Windows ZIP: $WindowsZip"
  }
}
Write-Output "Verification files: $Work"
