param([Parameter(Mandatory)][string]$Work,[string]$Service,[string]$Payload,[string]$Bundle)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path "$PSScriptRoot/../..").Path
$Work=(New-Item -ItemType Directory -Path $Work -ErrorAction Stop).FullName
$systemFile='fixture.exe'
$systemHash='fixture'
$loginHash='fixture'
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
  if($package.photoInboxLayout -or $systemFile -ne "LINEPhotoInbox-$($package.version)-Setup.exe"){throw 'version or layout'}
  $package | Add-Member -Name main -MemberType NoteProperty -Value 'photo-inbox/desktop/main.mjs' -Force
  $package | Add-Member -Name photoInboxLogin -MemberType NoteProperty -Value $true
  [IO.File]::WriteAllText("$app/package.json",($package|ConvertTo-Json -Depth 24),[Text.UTF8Encoding]::new($false))
  $tutorial=(New-Item -ItemType Directory "$app/docs/photo-inbox/tutorial").FullName
  $guide='LINE拍照收件小幫手_教學.pdf'
  Copy-Item -LiteralPath "$src/$guide" -Destination $tutorial
  foreach($file in @('LICENSE','LICENSE-SCOPE.md','third-party','使用前須知.txt','LICENSE-MIT.txt','NOTICE','THIRD-PARTY.md',$guide)){
    $original=if(Test-Path -LiteralPath "$src/$file"){"$src/$file"}else{"$repo/$file"}
    Copy-Item -LiteralPath $original -Destination $Bundle -Recurse
    if($file -ne $guide){Copy-Item -LiteralPath $original -Destination "$app/$file" -Recurse}
  }
  [IO.Compression.ZipFile]::CreateFromDirectory($staging,"$Bundle/Login.zip",[IO.Compression.CompressionLevel]::Optimal,$false)
  $loginHash=(Get-FileHash "$Bundle/Login.zip").Hash
}
$pins='internal static class ModePins {internal const string SystemFile="'+$systemFile+'",SystemHash="'+$systemHash+'",LoginHash="'+$loginHash+'";}'
[IO.File]::WriteAllText("$Work/Pins.cs",$pins)
$csc="$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$common=@('/nologo','/codepage:65001','/platform:x64','/optimize+','/reference:System.IO.Compression.dll',"/win32icon:$repo\photo-inbox\assets\app.ico","$Work\Pins.cs","$PSScriptRoot\Choose.cs")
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
